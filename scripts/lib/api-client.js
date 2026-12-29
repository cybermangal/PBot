const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createBossClaimApi } = require("./boss-claim");

const { ARTIFACTS_DIR } = require("./pbot");
const { VERBOSE_LOGGING, logEvent } = require("./logger");

const DEFAULT_SESSION_PATH = path.join(ARTIFACTS_DIR, "session-latest.json");
const DEFAULT_BASE_URL = "https://oldprison-prod.luckygem.online";
const DEFAULT_REQUEST_INTERVAL_MS = 250;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const SLOW_GAME_REQUEST_MS = 1_000;
const SLOW_GAME_QUEUE_MS = 2_000;

let globalRequestQueue = Promise.resolve();
let globalNextRequestAt = 0;
let gameRequestSequence = 0;
const authRefreshPromises = new Map();
const authRefreshFailures = new Map();
const AUTH_FAILURE_RETRY_MS = 60_000;
const MASTER_PREVIEW_TTL_MS = 60_000;
const masterPreviews = new Map();
const profileRetryAt = new Map();

function nextGameRequestId() {
  gameRequestSequence += 1;
  return `game-${process.pid}-${Date.now()}-${gameRequestSequence}`;
}

function resolveSessionPath(sessionPath) {
  return path.resolve(sessionPath || DEFAULT_SESSION_PATH);
}

async function loadSessionSnapshot(sessionPath) {
  const resolvedPath = resolveSessionPath(sessionPath);
  try {
    const body = await fs.readFile(resolvedPath, "utf8");
    return JSON.parse(body);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function buildBaseUrl(session) {
  const frameUrl = session && session.frameUrl ? session.frameUrl : session && session.game ? session.game.frameUrl : null;

  if (!frameUrl) {
    return DEFAULT_BASE_URL;
  }

  try {
    return new URL(frameUrl).origin;
  } catch (error) {
    void error;
    return DEFAULT_BASE_URL;
  }
}

function normalizeQuery(query) {
  if (!query) {
    return null;
  }

  const searchParams = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) {
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        searchParams.append(key, String(item));
      }
      continue;
    }

    searchParams.set(key, String(value));
  }

  return searchParams;
}

function withQuery(pathname, query) {
  const searchParams = normalizeQuery(query);
  if (!searchParams || [...searchParams.keys()].length === 0) {
    return pathname;
  }

  const separator = pathname.includes("?") ? "&" : "?";
  return `${pathname}${separator}${searchParams.toString()}`;
}

function parseMaybeJson(text, contentType) {
  if (!text) {
    return null;
  }

  if (contentType && contentType.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch (error) {
      void error;
    }
  }

  return text;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headers) {
  if (!headers || typeof headers !== "object") {
    return null;
  }

  const value = headers["retry-after"] ?? headers["Retry-After"] ?? headers.get?.("retry-after");
  if (!value) {
    return null;
  }

  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    const ms = Math.ceil(seconds * 1000);
    return seconds >= 0 && Number.isSafeInteger(ms) && ms < 8.64e15 - Date.now() ? ms : null;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return null;
  }

  const delayMs = timestamp - Date.now();
  return delayMs > 0 ? delayMs : null;
}

function getRateLimitDelayMs(result, attemptIndex) {
  const fromHeader = parseRetryAfterMs(result && result.headers ? result.headers : null);
  if (fromHeader !== null) {
    return fromHeader;
  }

  const fallbackDelaysMs = [800, 1600, 3000, 5000];
  return fallbackDelaysMs[Math.min(attemptIndex, fallbackDelaysMs.length - 1)];
}

async function waitForRequestSlot(intervalMs) {
  const normalizedIntervalMs = Math.max(0, Number(intervalMs) || 0);
  if (normalizedIntervalMs === 0) {
    return;
  }

  const run = globalRequestQueue
    .catch(() => undefined)
    .then(async () => {
      const waitMs = Math.max(0, globalNextRequestAt - Date.now());
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      globalNextRequestAt = Date.now() + normalizedIntervalMs;
    });

  globalRequestQueue = run.catch(() => undefined);
  await run;
}

function extractTokens(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const sources = [payload, payload.data, payload.result].filter(Boolean);

  for (const source of sources) {
    if (!source || typeof source !== "object") {
      continue;
    }

    const accessToken = source.accessToken || source.access_token || source.token || null;
    const refreshToken = source.refreshToken || source.refresh_token || null;

    if (accessToken || refreshToken) {
      return { accessToken, refreshToken };
    }
  }

  return null;
}

function getGameResponseMessage(data) {
  if (!data || typeof data !== "object") {
    return "";
  }
  return String(data.message || data.error || data.code || "").trim();
}

function isExpectedGameState(endpoint, status, data) {
  const message = getGameResponseMessage(data).toLowerCase();
  if (
    /prison is closed|master is closed|not enough energy|cooldown|session in progress|reward (?:is )?not ready|тюрьма ещё закрыта|не хватает энергии|недостаточно энергии|перезарядка|награда ещё не готова|пока закрыт/.test(message)
  ) {
    return true;
  }
  if (
    Number(status) === 403
    && String(endpoint || "") === "/api/zaruba/state"
    && !/unauthor|forbidden|token|auth|jwt|expired|сесси/i.test(message)
  ) {
    return true;
  }
  return Number(status) === 200
    && /\/api\/player\/(?:masters\/\d+|prison\/\d+)\/work$/.test(String(endpoint || ""));
}

function isAuthenticationFailure(result, endpoint) {
  if (!result || isExpectedGameState(endpoint, result.status, result.data)) {
    return false;
  }
  if (Number(result.status) === 401) {
    return true;
  }
  if (Number(result.status) !== 403) {
    return false;
  }
  return /unauthor|forbidden|token|auth|jwt|expired|сесси/i.test(getGameResponseMessage(result.data));
}

function shouldLogGameResponse({ endpoint, status, ok, data, elapsedMs, queueWaitMs }) {
  const applicationError = data
    && typeof data === "object"
    && data.success === false
    && Boolean(getGameResponseMessage(data));
  const expectedState = isExpectedGameState(endpoint, status, data);
  return VERBOSE_LOGGING
    || (!ok && !expectedState)
    || (applicationError && !expectedState)
    || elapsedMs >= SLOW_GAME_REQUEST_MS
    || queueWaitMs >= SLOW_GAME_QUEUE_MS;
}

async function writeSessionSnapshot(sessionPath, session) {
  const resolvedPath = resolveSessionPath(sessionPath);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  await fs.writeFile(resolvedPath, `${JSON.stringify(session, null, 2)}\n`, "utf8");
}

async function createApiClient(options = {}) {
  const sessionPath = resolveSessionPath(options.sessionPath);
  const session = options.session || (await loadSessionSnapshot(sessionPath));
  const baseUrl = options.baseUrl || buildBaseUrl(session);
  let accessToken = options.accessToken || (session && session.game && session.game.accessToken);
  let refreshToken = options.refreshToken || (session && session.game && session.game.refreshToken);
  const persistSession = options.persistSession !== false;
  const defaultRateLimitRetries = options.retryOnRateLimit === false ? 0 : 3;
  const isCancelled = options.isCancelled;
  const historyAccountId = session?.telegram?.initDataUnsafe?.user?.id;
  const historyObserver = options.trackBossHistory && historyAccountId
    ? require("./boss-history").createBossHistoryObserver({ accountId: String(historyAccountId) })
    : null;
  const responseObserver = options.onResponse || historyObserver;
  const minRequestIntervalMs = options.minRequestIntervalMs === undefined
    ? DEFAULT_REQUEST_INTERVAL_MS
    : Math.max(0, Number(options.minRequestIntervalMs) || 0);

  if (!accessToken) {
    throw new Error("Missing accessToken. Open the UI and sign in with InitData first.");
  }

  async function persistTokens(expectedAccessToken) {
    if (!persistSession || !session || !session.game) {
      return;
    }

    const latestSession = await loadSessionSnapshot(sessionPath);
    const latestAccessToken = latestSession && latestSession.game && latestSession.game.accessToken;
    if (latestAccessToken && latestAccessToken !== expectedAccessToken) {
      const error = new Error("Active account changed while refreshing tokens.");
      error.code = "AUTH_SESSION_CHANGED";
      throw error;
    }
    const targetSession = latestSession && latestSession.game ? latestSession : session;
    targetSession.game.accessToken = accessToken;
    targetSession.game.refreshToken = refreshToken;
    targetSession.generatedAt = new Date().toISOString();
    session.game.accessToken = accessToken;
    session.game.refreshToken = refreshToken;
    session.generatedAt = targetSession.generatedAt;
    await writeSessionSnapshot(sessionPath, targetSession);
    authRefreshFailures.delete(`${sessionPath}|${baseUrl}`);
  }

  async function reusePersistedTokensIfChanged() {
    if (!persistSession) {
      return null;
    }
    const latestSession = await loadSessionSnapshot(sessionPath);
    const latestAccessToken = latestSession && latestSession.game && latestSession.game.accessToken;
    const latestRefreshToken = latestSession && latestSession.game && latestSession.game.refreshToken;
    if (!latestAccessToken || latestAccessToken === accessToken) {
      if (latestRefreshToken) {
        refreshToken = latestRefreshToken;
      }
      return null;
    }
    accessToken = latestAccessToken;
    refreshToken = latestRefreshToken || null;
    authRefreshFailures.delete(`${sessionPath}|${baseUrl}`);
    return {
      ok: true,
      status: 0,
      data: null,
      reusedPersistedTokens: true,
      tokens: { accessToken, refreshToken },
    };
  }

  async function performRefreshAuth() {
    if (!refreshToken) {
      throw new Error("Cannot refresh auth without refreshToken.");
    }

    // The game client sends the refresh credential in the `refresh` body field.
    // Its endpoint rejects the old refreshToken/Authorization variants with 401.
    const previousAccessToken = accessToken;
    const requestId = nextGameRequestId();
    const startedAt = Date.now();
    if (VERBOSE_LOGGING) {
      logEvent("game.auth.refresh.request", {
        requestId,
        origin: new URL(baseUrl).origin,
        endpoint: "/api/auth/refresh",
      });
    }

    try {
      const response = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ refresh: refreshToken }),
        signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
      });

      const text = await response.text();
      const payload = parseMaybeJson(text, response.headers.get("content-type"));
      const responseBytes = Buffer.byteLength(text);
      const applicationError = payload && typeof payload === "object" && payload.success === false;
      const elapsedMs = Date.now() - startedAt;
      if (VERBOSE_LOGGING || !response.ok || applicationError || elapsedMs >= SLOW_GAME_REQUEST_MS) {
        logEvent("game.auth.refresh.response", {
          requestId,
          status: response.status,
          ok: response.ok,
          elapsedMs,
          retryAfter: response.headers.get("retry-after"),
          responseBytes,
          data: VERBOSE_LOGGING || !response.ok || applicationError ? payload : undefined,
        });
      }

      const nextTokens = extractTokens(payload);
      if (!response.ok || payload && payload.success === false || !nextTokens || !nextTokens.accessToken) {
        const error = new Error(`Refresh failed: ${getGameResponseMessage(payload) || `HTTP ${response.status}`}`);
        error.status = response.status;
        error.authRejected = response.status === 401 || getGameResponseMessage(payload).toLowerCase() === "invalid_token";
        throw error;
      }
      accessToken = nextTokens.accessToken;
      refreshToken = nextTokens.refreshToken || refreshToken;
      await persistTokens(previousAccessToken);

      return {
        ok: true,
        status: response.status,
        data: payload,
        tokens: { accessToken, refreshToken },
      };
    } catch (error) {
      logEvent("game.auth.refresh.error", {
        requestId,
        elapsedMs: Date.now() - startedAt,
        error,
      });
      throw error;
    }
  }

  async function loginWithStoredInitData() {
    const initData = session && session.telegram && session.telegram.initData;
    if (!persistSession || !initData) {
      throw new Error("Stored InitData is unavailable. Sign in again with fresh InitData.");
    }
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData }),
      signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
    });
    const payload = parseMaybeJson(await response.text(), response.headers.get("content-type"));
    const tokens = extractTokens(payload);
    if (!response.ok || payload && payload.success === false || !tokens || !tokens.accessToken) {
      const error = new Error(`Stored InitData login failed: ${getGameResponseMessage(payload) || `HTTP ${response.status}`}`);
      error.status = response.status;
      logEvent("game.auth.login.error", { status: response.status, error });
      throw error;
    }
    const previousAccessToken = accessToken;
    accessToken = tokens.accessToken;
    refreshToken = tokens.refreshToken || null;
    await persistTokens(previousAccessToken);
    logEvent("game.auth.login.recovered", { status: response.status });
    return { ok: true, status: response.status, data: payload, tokens: { accessToken, refreshToken } };
  }

  async function refreshAuth() {
    const reused = await reusePersistedTokensIfChanged();
    if (reused) {
      return reused;
    }

    if (!persistSession) {
      return performRefreshAuth();
    }

    const refreshKey = `${sessionPath}|${baseUrl}`;
    const previousFailure = authRefreshFailures.get(refreshKey);
    if (previousFailure && previousFailure.accessToken === accessToken
      && previousFailure.refreshToken === refreshToken && previousFailure.until > Date.now()) {
      throw previousFailure.error;
    }
    authRefreshFailures.delete(refreshKey);
    let refreshPromise = authRefreshPromises.get(refreshKey);
    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          if (!refreshToken && session && session.telegram && session.telegram.initData) {
            return await loginWithStoredInitData();
          }
          return await performRefreshAuth();
        } catch (error) {
          if (error.authRejected && refreshToken && session && session.telegram && session.telegram.initData) {
            try {
              return await loginWithStoredInitData();
            } catch (loginError) {
              error = loginError;
            }
          }
          if (error.authRejected || error.status === 401 || error.status === 429) {
            authRefreshFailures.set(refreshKey, {
              error,
              until: Date.now() + AUTH_FAILURE_RETRY_MS,
              accessToken,
              refreshToken,
            });
          }
          throw error;
        } finally {
          authRefreshPromises.delete(refreshKey);
        }
      })();
      authRefreshPromises.set(refreshKey, refreshPromise);
    }
    const result = await refreshPromise;
    if (result && result.tokens) {
      accessToken = result.tokens.accessToken || accessToken;
      refreshToken = result.tokens.refreshToken || refreshToken;
    }
    return result;
  }

  async function request(method, pathname, options = {}) {
    const url = new URL(withQuery(pathname, options.query), baseUrl);
    const requestId = nextGameRequestId();
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Connection: "keep-alive",
      ...options.headers,
    };

    let body;

    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.json);
    } else if (options.body !== undefined) {
      body = options.body;
    }

    const logPayload = options.json !== undefined ? options.json : body;
    let requestAttempt = 0;

    const doFetch = async () => {
      requestAttempt += 1;
      const queuedAt = Date.now();
      if (VERBOSE_LOGGING) {
        logEvent("game.request", {
          requestId,
          attempt: requestAttempt,
          method,
          origin: url.origin,
          endpoint: url.pathname,
          query: Object.fromEntries(url.searchParams.entries()),
          payload: logPayload,
        });
      }

      if (options.throttle !== false) {
        await waitForRequestSlot(minRequestIntervalMs);
      }
      // Another read may have hit a rate limit while this one was queued.
      if (isCancelled?.()) throw new DOMException("Запрос отменён.", "AbortError");

      const fetchStartedAt = Date.now();
      try {
        const response = await fetch(url, {
          method,
          headers,
          body,
          signal: options.signal
            ? AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, Number(options.timeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS))])
            : AbortSignal.timeout(Math.max(1, Number(options.timeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS)),
        });

        const text = await response.text();
        const data = parseMaybeJson(text, response.headers.get("content-type"));
        const responseBytes = Buffer.byteLength(text);
        const applicationError = data
          && typeof data === "object"
          && data.success === false
          && Boolean(getGameResponseMessage(data));
        const queueWaitMs = fetchStartedAt - queuedAt;
        const elapsedMs = Date.now() - fetchStartedAt;
        const result = {
          ok: response.ok,
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          data,
        };
        if (shouldLogGameResponse({
          endpoint: url.pathname,
          status: response.status,
          ok: response.ok,
          data,
          elapsedMs,
          queueWaitMs,
        })) {
          logEvent("game.response", {
            requestId,
            attempt: requestAttempt,
            method,
            endpoint: url.pathname,
            status: response.status,
            ok: response.ok,
            queueWaitMs,
            elapsedMs,
            retryAfter: response.headers.get("retry-after"),
            responseBytes,
            query: Object.fromEntries(url.searchParams.entries()),
            data: VERBOSE_LOGGING || !response.ok || applicationError ? data : undefined,
          });
        }
        return result;
      } catch (error) {
        logEvent("game.request.error", {
          requestId,
          attempt: requestAttempt,
          method,
          endpoint: url.pathname,
          queueWaitMs: fetchStartedAt - queuedAt,
          elapsedMs: Date.now() - fetchStartedAt,
          error,
        });
        throw error;
      }
    };

    const rateLimitRetries = options.rateLimitRetries === undefined
      ? method === "GET" ? defaultRateLimitRetries : 0
      : Math.max(0, Number(options.rateLimitRetries) || 0);
    let authRetried = false;
    let rateLimitAttempt = 0;
    let result;

    while (true) {
      if (persistSession) {
        const refreshKey = `${sessionPath}|${baseUrl}`;
        const previousFailure = authRefreshFailures.get(refreshKey);
        if (previousFailure && previousFailure.accessToken === accessToken
          && previousFailure.refreshToken === refreshToken && previousFailure.until > Date.now()) {
          const reused = await reusePersistedTokensIfChanged();
          if (!reused) {
            throw previousFailure.error;
          }
          headers.Authorization = `Bearer ${accessToken}`;
        }
      }
      result = await doFetch();

      if (!result.ok && isAuthenticationFailure(result, url.pathname) && options.retryOnAuth !== false && !authRetried) {
        if (VERBOSE_LOGGING) {
          logEvent("game.retry", {
            requestId,
            reason: "auth",
            status: result.status,
            nextAction: "refresh_auth",
          });
        }
        try {
          await refreshAuth();
        } catch (error) {
          if (error.authRejected || error.status === 401 || /cannot refresh auth|stored initdata.*invalid/i.test(error.message || "")) {
            error.code = "AUTH_REQUIRED";
          }
          throw error;
        }
        headers.Authorization = `Bearer ${accessToken}`;
        authRetried = true;
        continue;
      }

      if (!result.ok && result.status === 429 && options.retryOnRateLimit !== false && rateLimitAttempt < rateLimitRetries) {
        const delayMs = Math.max(getRateLimitDelayMs(result, rateLimitAttempt), Number(options.minRetryDelayMs) || 0);
        rateLimitAttempt += 1;
        if (VERBOSE_LOGGING) {
          logEvent("game.retry", {
            requestId,
            reason: "rate_limit",
            status: result.status,
            retryAttempt: rateLimitAttempt,
            delayMs,
          });
        }
        if (delayMs > 0) {
          await sleep(delayMs);
        }
        continue;
      }

      break;
    }

    result.requestAttempts = requestAttempt;
    result.rateLimitRetries = rateLimitAttempt;
    result.authRetried = authRetried;
    if (result.status === 429) result.retryAfterMs = parseRetryAfterMs(result.headers);

    if (!result.ok && isAuthenticationFailure(result, url.pathname) && options.retryOnAuth !== false) {
      const error = new Error(`Game authorization failed: HTTP ${result.status}`);
      error.code = "AUTH_REQUIRED";
      error.status = result.status;
      throw error;
    }

    if (!result.ok && options.throwOnHttpError) {
      throw new Error(`${method} ${url.pathname} failed: HTTP ${result.status}`);
    }

    if (responseObserver && /^(?:\/api\/boss\/(?:start-attack|use-weapon|check-session|friend-damage|bootstrap|claim|rewards|surrender)|\/api\/vpi\/spend-damage)$/.test(url.pathname)) {
      try {
        await responseObserver({ method, pathname: url.pathname, json: options.json, result,
          requestId: `${process.pid}:${Date.now()}:${requestId}` });
      } catch (error) {
        logEvent("boss.history_error", { error: error.message });
      }
    }

    return result;
  }

  // A new button press creates a new client. Honor an explicit server pause
  // across clients of this account, separately for each profile endpoint.
  async function readPlayerProfile(endpoint, userId, requestOptions) {
    const key = JSON.stringify([baseUrl, historyAccountId ?? sessionPath, endpoint]);
    const remaining = (profileRetryAt.get(key) || 0) - Date.now();
    if (remaining > 0) {
      throw Object.assign(new Error("Игра ограничила чтение профилей (HTTP 429)."), { status: 429, retryAfterMs: remaining });
    }
    profileRetryAt.delete(key);
    const response = await request("GET", endpoint + "/" + encodeURIComponent(userId),
      { ...requestOptions, retryOnRateLimit: false });
    if (response.status === 429 && response.retryAfterMs > 0) {
      profileRetryAt.set(key, Math.max(profileRetryAt.get(key) || 0, Date.now() + response.retryAfterMs));
    }
    return response;
  }

  // Only passive previews share reads. Training, purchases and the runner
  // continue to enter the master directly before choosing an action.
  const masterKey = (id) => JSON.stringify([baseUrl, sessionPath, String(historyAccountId), String(id)]);
  async function previewMaster(id) {
    const read = () => request("GET", `/api/player/masters/${id}/enter`);
    if (!historyAccountId) return read();
    const key = masterKey(id);
    const now = Date.now();
    for (const [otherKey, item] of masterPreviews) {
      if (item.expiresAt <= now) masterPreviews.delete(otherKey);
    }
    let entry = masterPreviews.get(key);
    if (!entry) {
      entry = { expiresAt: Infinity };
      entry.promise = read().then((result) => {
        const data = result.data;
        const masterId = data?.data?.masterId ?? data?.masterId;
        const valid = result.ok && data?.success !== false && data?.data?.success !== false
          && (masterId == null || Number(masterId) === Number(id))
          && !data?.locked && Array.isArray(data?.checkpoints) && data.checkpoints.length > 0;
        if (valid) entry.expiresAt = Date.now() + MASTER_PREVIEW_TTL_MS;
        else if (masterPreviews.get(key) === entry) masterPreviews.delete(key);
        return { ok: result.ok, status: result.status, data };
      }, (error) => {
        if (masterPreviews.get(key) === entry) masterPreviews.delete(key);
        throw error;
      });
      masterPreviews.set(key, entry);
    }
    return structuredClone(await entry.promise);
  }

  async function changeMaster(id, endpoint) {
    const key = masterKey(id);
    masterPreviews.delete(key);
    try {
      return await request("POST", endpoint, { json: {} });
    } finally {
      masterPreviews.delete(key);
    }
  }

  return {
    get accountId() {
      return historyAccountId == null ? null : String(historyAccountId);
    },
    get baseUrl() {
      return baseUrl;
    },
    get accessToken() {
      return accessToken;
    },
    get refreshToken() {
      return refreshToken;
    },
    refreshAuth,
    request,
    get(pathname, options) {
      return request("GET", pathname, options);
    },
    post(pathname, options) {
      return request("POST", pathname, options);
    },
    // The visiting merchant is independent of the permanent /menyala bag shop.
    smuggling: {
      state() {
        return request("GET", "/api/smuggling/state");
      },
      exchange({ to, amountFrom }) {
        if (!["rubles", "paper"].includes(to) || !Number.isSafeInteger(amountFrom) || amountFrom < 1) {
          throw new Error("Проверьте валюту и сумму обмена.");
        }
        return request("POST", "/api/smuggling/exchange", {
          retryOnRateLimit: false, retryOnAuth: false, json: { to, amountFrom },
        });
      },
      buy({ code }) {
        if (!["P", "B", "A"].includes(code)) throw new Error("Неизвестный набор Менялы.");
        return request("POST", "/api/smuggling/buy", {
          retryOnRateLimit: false, retryOnAuth: false, json: { code },
        });
      },
      claim() {
        return request("POST", "/api/smuggling/claim", { retryOnRateLimit: false, retryOnAuth: false });
      },
    },
    eventOffers: {
      read(type) {
        const paths = {
          huckster_offer: "/api/events/huckster-offer",
          global_limited_offer: "/api/events/limited-offer",
          opt_wholesale: "/api/OptWholesale/stats",
          opt_wholesale2: "/api/OptWholesale2/stats",
          raid: "/api/raid/offer",
        };
        if (!Object.hasOwn(paths, type)) throw new Error("Неизвестная акция.");
        return request("GET", paths[type]);
      },
      buy(type, { tabId, stepIndex, packageId, weapon }) {
        const once = { retryOnRateLimit: false, retryOnAuth: false };
        const paid = { ...once, headers: { "Idempotency-Key": randomUUID() } };
        switch (type) {
          case "huckster_offer":
            return request("POST", "/api/events/huckster-offer/buy", { ...paid, json: { tabId, stepIndex } });
          case "global_limited_offer":
            return request("POST", "/api/events/limited-offer/buy", { ...paid, json: { packageId } });
          case "opt_wholesale":
            return request("POST", "/api/OptWholesale/buy", { ...once, json: { stepIndex, txId: randomUUID() } });
          case "opt_wholesale2":
            return request("POST", "/api/OptWholesale2/buy", { ...once, json: { stepIndex } });
          case "raid":
            return request("POST", "/api/raid/choose", { ...once, json: { weapon } });
          default: throw new Error("Неизвестная акция.");
        }
      },
    },
    pobeg: {
      config: () => request("GET", "/api/pobeg/config"),
      state: () => request("GET", "/api/pobeg/state"),
      top: () => request("GET", "/api/pobeg/top"),
      perform(action, json) {
        const paths = {
          squad: "squad", recruit: "heroes/buy", train: "heroes/upgrade",
          specialize: "specs/select", unlock: "specs/tier/unlock", skill: "specs/skill",
          pack: "shop/buy", chest: "chest/open", start: "run/start", finish: "run/finish",
          claim: "run/node/claim", hit: "run/battle/hit", mission: "run/mission",
          search: "run/stash/open", route: "run/cross/select", boss: "run/boss/choice",
          heal: "run/camp/heal", stamina: "run/camp/stamina", buff: "run/camp/buff", revive: "run/camp/revive",
        };
        if (!Object.hasOwn(paths, action)) throw new Error("Неизвестное действие побега.");
        const paid = ["recruit", "specialize", "pack", "chest", "start", "search"].includes(action);
        return request("POST", "/api/pobeg/" + paths[action], {
          json, ...(paid ? { headers: { "Idempotency-Key": randomUUID() } } : {}),
          retryOnRateLimit: false, retryOnAuth: false,
        });
      },
    },
    shodnyak: {
      state() {
        return request("GET", "/api/shodnyak/state");
      },
      board(query) {
        return request("GET", "/api/shodnyak/board", { query });
      },
      top() {
        return request("GET", "/api/shodnyak/top");
      },
      take(runId, taskId) {
        return request("POST", `/api/shodnyak/tasks/${encodeURIComponent(taskId)}/take`, {
          json: { runId }, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      submit(runId, taskId) {
        return request("POST", `/api/shodnyak/tasks/${encodeURIComponent(taskId)}/submit`, {
          json: { runId }, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      refuse(runId, taskId) {
        return request("POST", `/api/shodnyak/tasks/${encodeURIComponent(taskId)}/refuse`, {
          json: { runId }, headers: { "Idempotency-Key": randomUUID() }, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      buyCell(runId) {
        return request("POST", "/api/shodnyak/cells/buy", {
          json: { runId }, headers: { "Idempotency-Key": randomUUID() }, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      buffs() {
        return request("GET", "/api/shodnyak/buffs");
      },
      claim(runId) {
        return request("POST", "/api/shodnyak/place-reward/claim", {
          json: { runId }, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
    },
    friends: {
      achievementSummary(userId, requestOptions = {}) {
        return readPlayerProfile("/api/summary", userId, requestOptions);
      },
      list() {
        return request("GET", "/api/friendship/list");
      },
      top100(options = {}) {
        return request("GET", "/api/friend/top100", {
          query: options.type ? { type: options.type } : undefined,
        });
      },
      profiles(page = 0, options = {}) {
        return request("GET", "/api/friendship/profiles", {
          query: {
            page,
            pageSize: options.pageSize ?? 64,
          },
        });
      },
      requests(options = {}) {
        return request("GET", "/api/friendship/requests", {
          query: {
            page: options.page ?? 0,
            pageSize: options.pageSize ?? 30,
          },
        });
      },
      sendRequest(toUserId) {
        return request("POST", "/api/friendship/send-request", {
          retryOnAuth: false, retryOnRateLimit: false,
          query: { toUserId },
        });
      },
      remove(friendUserId) {
        return request("POST", "/api/friendship/remove-friend", {
          retryOnAuth: false, retryOnRateLimit: false,
          query: { friendUserId },
        });
      },
      acceptRequest(fromUserId) {
        return request("POST", "/api/friendship/accept-request", {
          retryOnAuth: false, retryOnRateLimit: false,
          query: { fromUserId },
        });
      },
      declineRequest(fromUserId) {
        return request("POST", "/api/friendship/decline-request", {
          retryOnAuth: false, retryOnRateLimit: false,
          query: { fromUserId },
        });
      },
      findRequest(fromUserId) {
        return request("GET", "/api/friendship/find-request", {
          query: { fromUserId },
        });
      },
    },
    weekly: {
      top(limit = 100) {
        return request("GET", "/api/weekly-top/top", {
          query: { limit },
        });
      },
      achievements(limit = 100) {
        return request("GET", "/api/weekly-top/achievements", {
          query: { limit },
        });
      },
      overview() {
        return request("GET", "/api/weekly-top/overview");
      },
      claimInfo(userId) {
        return request("GET", "/api/weekly-top/claim-info", {
          query: { userId },
        });
      },
    },
    guild: {
      status() {
        return request("GET", "/api/guild/status");
      },
    },
    players: {
      init(options = {}) {
        return request("POST", "/api/player/init", { ...options, json: {} });
      },
      useChefir(requestOptions = {}) {
        return request("POST", "/api/player/energy/use-chefir", {
          ...requestOptions,
          retryOnAuth: false,
          rateLimitRetries: 0,
          json: requestOptions.json === undefined ? {} : requestOptions.json,
        });
      },
      useSoap(requestOptions = {}) {
        return request("POST", "/api/player/energy/use-soap", { ...requestOptions, json: {}, retryOnAuth: false, rateLimitRetries: 0 });
      },
      me() {
        return request("GET", "/api/player/me");
      },
      view(userId, requestOptions = {}) {
        return readPlayerProfile("/api/player/view", userId, requestOptions);
      },
      brief(userId, requestOptions = {}) {
        return request("GET", `/api/player/brief/${encodeURIComponent(userId)}`, requestOptions);
      },
      prisonDetail(prisonId, requestOptions = {}) {
        return request("GET", `/api/player/prison/${prisonId}`, requestOptions);
      },
      prisonCheckpoints(prisonId, options = {}) {
        return request("GET", `/api/player/prison/${prisonId}/checkpoints`, {
          ...options,
          query: { isDay: options.isDay ?? true },
        });
      },
      prisonWork(prisonId, options = {}) {
        return request("POST", `/api/player/prison/${prisonId}/work`, {
          query: { isDay: options.isDay ?? true },
          json: options.payload === undefined ? {} : options.payload,
        });
      },
    },
    beard: {
      update() {
        return request("POST", "/api/beard/update", { retryOnRateLimit: false, retryOnAuth: false });
      },
      start() {
        return request("POST", "/api/beard/start", { retryOnRateLimit: false, retryOnAuth: false });
      },
      shave() {
        return request("POST", "/api/beard/shave", { json: {}, retryOnRateLimit: false, retryOnAuth: false });
      },
    },
    talents: {
      status(options = {}) {
        return request("GET", "/api/talent/status", options);
      },
      upgrade(talentId) {
        return request("POST", "/api/talent/upgrade", {
          json: { talentId }, retryOnRateLimit: false, retryOnAuth: false, rateLimitRetries: 0,
        });
      },
    },
    interactions: {
      notifications(userId) {
        return request("GET", "/api/interaction/notifications", {
          query: { userId },
        });
      },
      perform(payload) {
        return request("POST", "/api/interaction/perform", {
          retryOnAuth: false, retryOnRateLimit: false,
          json: payload,
        });
      },
    },
    prisons: {
      all(options = {}) {
        return request("GET", "/api/prisons/all", options);
      },
      topsAll(options = {}) {
        return request("GET", "/api/prisons/tops-all", options);
      },
    },
    masters: {
      all(options = {}) {
        return request("GET", "/api/masters", options);
      },
      enter(masterId, options = {}) {
        return request("GET", `/api/player/masters/${masterId}/enter`, options);
      },
      preview: previewMaster,
      work(masterId) {
        return changeMaster(masterId, `/api/player/masters/${masterId}/work`);
      },
      buyItem(masterId, itemIndex) {
        return changeMaster(masterId, `/api/master-items/${masterId}/buy/${itemIndex}`);
      },
      top(masterId) {
        return request("GET", `/api/masters/${masterId}/top`);
      },
    },
    mobile: {
      progress() {
        return request("GET", "/api/mobile/progress");
      },
      collect(payload) {
        return request("POST", "/api/mobile/collect", {
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      escapeProgress() {
        return request("GET", "/api/mobile/escape-progress");
      },
      escapeCollect(payload) {
        return request("POST", "/api/mobile/escape-collect", {
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
    },
    bosses: {
      ...createBossClaimApi(request, JSON.stringify([baseUrl, historyAccountId || sessionPath])),
      weapons(options = {}) {
        return request("GET", "/api/boss/weapons", options);
      },
      list(categoryId) {
        return request("GET", "/api/boss/list", {
          query: { categoryId },
        });
      },
      arrivals(ids) {
        return request("GET", "/api/boss/arrivals", {
          query: { ids: Array.isArray(ids) ? ids.join(",") : ids },
        });
      },
      checkSession(query, requestOptions = {}) {
        return request("GET", "/api/boss/check-session", {
          query,
          ...requestOptions,
        });
      },
      startAttack(payload, requestOptions = {}) {
        return request("POST", "/api/boss/start-attack", {
          json: payload,
          ...requestOptions,
        });
      },
      friendDamage(query) {
        return request("GET", "/api/boss/friend-damage", {
          query,
        });
      },
      useWeapon(payload, requestOptions = {}) {
        return request("POST", "/api/boss/use-weapon", {
          json: payload,
          ...requestOptions,
        });
      },
      surrender(payload) {
        return request("POST", "/api/boss/surrender", {
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      restoreFreeHit(payload, requestOptions = {}) {
        return request("POST", "/api/boss/restore-free-hit", {
          json: payload,
          ...requestOptions,
        });
      },
      saveEquippedWeapons(payload) {
        return request("POST", "/api/boss/save-equipped-weapons", {
          json: payload,
        });
      },
      buyKeys(payload) {
        return request("POST", "/api/boss/buy-keys", {
          json: payload,
        });
      },
      buyWeapon(payload, requestOptions = {}) {
        return request("POST", "/api/boss/weapon/buy", {
          json: payload,
          ...requestOptions,
        });
      },
    },
    collection: {
      full(userId, options = {}) {
        return request("GET", "/api/collection/player/full", {
          ...options,
          query: { userId },
        });
      },
      give(payload) {
        return request("POST", "/api/collection/player/give", {
          json: payload, retryOnAuth: false, retryOnRateLimit: false,
        });
      },
      vparit(payload, options = {}) {
        return request("POST", "/api/collection/player/vparit", {
          ...options,
          json: payload,
        });
      },
      wishlistAdd(payload) {
        return request("POST", "/api/collection/player/wishlist/add", {
          json: payload, retryOnAuth: false, retryOnRateLimit: false,
        });
      },
      wishlistRemove(payload) {
        return request("POST", "/api/collection/player/wishlist/remove", {
          json: payload, retryOnAuth: false, retryOnRateLimit: false,
        });
      },
    },
    parcels: {
      status(options = {}) {
        const { rebuild = false, ...requestOptions } = options;
        return request("GET", "/api/achievement/stew/status", {
          ...requestOptions,
          query: {
            ...(requestOptions.query || {}),
            rebuild,
          },
        });
      },
      open(requestOptions = {}) {
        return request("POST", "/api/stew/open", {
          ...requestOptions,
          json: requestOptions.json === undefined ? {} : requestOptions.json,
        });
      },
    },
    bauls: {
      status(options = {}) {
        return request("GET", "/api/bauls/stat", options);
      },
      open(baulId = "baul_basic", requestOptions = {}) {
        return request("POST", "/api/bauls/buy", {
          ...requestOptions,
          json: {
            ...(requestOptions.json || {}),
            baulId,
          },
        });
      },
    },
    vbox: {
      open(options = {}) {
        return request("POST", "/api/player/vbox/open", {
          ...options,
          json: {}, retryOnAuth: false, retryOnRateLimit: false,
        });
      },
    },
    business: {
      all(options = {}) {
        return request("GET", "/api/player/business/all", options);
      },
      upgrade(businessId, prisonId, options = {}) {
        return request("POST", "/api/player/business/upgrade", {
          ...options,
          query: { businessId, prisonId },
          rateLimitRetries: 0,
        });
      },
      collect(options = {}) {
        return request("POST", "/api/player/business/collect", {
          ...options,
          json: {},
        });
      },
    },
    podogrev: {
      status(options = {}) {
        return request("GET", "/api/podogrev/status", options);
      },
      send({ type, sendToAll = false, recipientIds = [] }) {
        if (sendToAll !== true && (!Array.isArray(recipientIds) || !recipientIds.length)) {
          throw new Error("Выберите получателей подогрева.");
        }
        return request("POST", "/api/podogrev/send", {
          retryOnAuth: false, retryOnRateLimit: false,
          json: sendToAll === true ? { type, sendToAll: true } : { type, sendToAll: false, recipientIds },
        });
      },
      collectAll() {
        return request("POST", "/api/podogrev/collect/all", {
          retryOnAuth: false, retryOnRateLimit: false,
          json: {},
        });
      },
      collectSelected(tokens) {
        const selectedTokens = (Array.isArray(tokens) ? tokens : [tokens])
          .map((token) => String(token || "").trim())
          .filter(Boolean);
        if (selectedTokens.length === 0) {
          throw new Error("At least one podogrev token is required.");
        }
        return request("POST", "/api/podogrev/collect/selected", {
          retryOnAuth: false, retryOnRateLimit: false,
          json: { tokens: selectedTokens },
        });
      },
    },
    vpi: {
      state(options = {}) {
        return request("GET", "/api/vpi/state", options);
      },
      claim(options = {}) {
        return request("POST", "/api/vpi/claim", {
          ...options,
          json: {},
        });
      },
      damageLeft(options = {}) {
        return request("GET", "/api/vpi/damage-left", options);
      },
      spendDamage(payload, options = {}) {
        return request("POST", "/api/vpi/spend-damage", {
          ...options,
          json: payload,
        });
      },
    },
    zaruba: {
      skip(taskId) {
        return request("POST", "/api/zaruba/skip", { json: { TaskId: taskId }, retryOnRateLimit: false, retryOnAuth: false });
      },
      state(options = {}) {
        return request("GET", "/api/zaruba/state", options);
      },
      wellState(options = {}) {
        return request("GET", "/api/zaruba/well/state", options);
      },
      bag(mode, bagId) {
        return request("GET", "/api/zaruba/bag", {
          query: { mode, bagId },
        });
      },
      start(payload) {
        return request("POST", "/api/zaruba/start", {
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      claim() {
        return request("POST", "/api/zaruba/claim", {
          json: {}, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      openBag(payload = {}, options = {}) {
        return request("POST", "/api/zaruba/open-bag", {
          ...options,
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
      exchangeOre(payload = {}, options = {}) {
        return request("POST", "/api/zaruba/exchange-ore", {
          ...options,
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
    },
    menyala: {
      state(options = {}) {
        return request("GET", "/api/menyala/state", options);
      },
      bag(bagId) {
        return request("GET", `/api/menyala/bag/${encodeURIComponent(bagId)}`);
      },
      openBag(payload, options = {}) {
        return request("POST", "/api/menyala/open-bag", {
          ...options,
          json: payload, retryOnRateLimit: false, retryOnAuth: false,
        });
      },
    },
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_SESSION_PATH,
  createApiClient,
  loadSessionSnapshot,
  parseRetryAfterMs,
  resolveSessionPath,
};
