const { configureUiInstance, getInstanceInfo, getInstancePaths, listUiInstances, inspectUiInstance, createInstanceLauncher } = require("./lib/ui-instance");
const INSTANCE_PORT = configureUiInstance(process.argv.slice(2));
const APP_VERSION = require("../package.json").version;
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { exec } = require("node:child_process");
const { VERBOSE_LOGGING, flushLogs, logEvent } = require("./lib/logger");
const { getComboDirectory } = require("./lib/combo-directory");
const { createBossAvatarStore } = require("./lib/boss-avatars");
const bossAvatars = createBossAvatarStore({ onError: (details) => logEvent("boss.avatar_error", details) });

const SLOW_UI_REQUEST_MS = Math.max(250, Number(process.env.PBOT_SLOW_UI_REQUEST_MS) || 1_000);

const {
  INTERACTION_TYPES,
  acceptFriendRequests,
  buyBossKey,
  buyBossWeapon,
  buyMissingMasterItems,
  buyMonthlyDay,
  claimMonthlyTier,
  collectBusinessProfit,
  upgradeBusiness,
  cleanupFriends,
  cancelFriendsBatch,
  collectIds,
  collectPodogrev,
  sendPodogrev,
  getBagsDashboard,
  getBusinessStatus,
  getBarygaShop,
  getBaulAutomationState,
  getDamageIntel,
  getDamageReport,
  getPersonalBossHistory,
  getLocalPlayerDirectory,
  refreshDirectoryPlayers,
  getAuthStatus,
  getSavedAuthAccounts,
  keepAliveSavedAuthAccounts,
  getBossAutomationState,
  getBossAutomationLog,
  getEconomyStatus,
  getHeaderExtras,
  getLetsCookAutomationState,
  getLetsCookDashboard,
  getShodnyakDashboard,
  getSeasonDashboard,
  getMerchantDashboard,
  runMerchantAction,
  getEventOffer,
  purchaseEventOffer,
  getPobegDashboard,
  runPobegAction,
  getShodnyakBonuses,
  runShodnyakAction,
  getLootContainersDashboard,
  getFriendsBatchProgress,
  getFriendDiscovery,
  updateFriendDiscovery,
  getFriendStatuses,
  getFriendsList,
  getFriendsAutomationState,
  getFriendsSummary,
  getMiscAutomationState,
  getMiniGameAutomationState,
  getMiscDashboard,
  getGuildDashboard,
  getWearableCollection,
  getVparitStatus,
  getPodogrevStatus,
  getSponsorsDirectory,
  getBossBuffs,
  getBossDashboard,
  getBossState,
  getPrisonDetail,
  getPrisonDashboard,
  getPrisonAutomationState,
  getPrisonEnergyCosts,
  getPrisonStatus,
  getPrisonParts,
  assemblePrisonParts,
  getTalentCalculator,
  getTalentTree,
  upgradeTalent,
  changeBeard,
  getZarubaAutomationState,
  getZarubaDashboard,
  hitBoss,
  inviteCollected,
  inviteUsers,
  initializeBossAutomation,
  initializeDamageHistory,
  initializeLetsCookAutomation,
  initializeMiscAutomation,
  initializeProPrisonAutomations,
  initializePrisonAutomation,
  initializeVpiAutomation,
  initializeDailyToiletPaperAutomation,
  loginByInitData,
  loginByTokens,
  loopBoss,
  openLootContainer,
  openVorkutaBox,
  probeBossKeyPrices,
  runFriendsAction,
  runFriendsAutomationTick,
  runMiniGameAction,
  runLetsCookAutomationTick,
  runMiscAutomationTick,
  runBossAutomationTick,
  runPrison,
  runPrisonAutomationTick,
  runBaulAutomationTick,
  runBagsAction,
  runZarubaAction,
  runZarubaAutomationTick,
  updateFartovyAutoSpin,
  startMiniGameAutomation,
  startVparitAll,
  runStashAction,
  stopVparitAll,
  startBoss,
  startNextBossFromAutomationQueue,
  restoreBossMeleeCooldown,
  spendVpiDamage,
  switchSavedAuthAccount,
  surrenderBoss,
  claimBossReward,
  takeDamageSnapshot,
  updateBossAutomation,
  updateBaulAutomation,
  updateFriendsAutomation,
  updateLetsCookAutomation,
  updateMiscAutomation,
  updatePrisonAutomation,
  updateZarubaAutomation,
  useBossWeaponBatch,
  stopMiniGameAutomation,
} = require("./lib/ui-service");

const ROOT_DIR = path.resolve(__dirname, "..");
const UI_DIR = path.join(ROOT_DIR, "ui");
const INSTANCE_INFO = getInstanceInfo(ROOT_DIR, INSTANCE_PORT);
const openNextInstance = createInstanceLauncher({ rootDir: ROOT_DIR, port: INSTANCE_PORT, version: APP_VERSION });
let uiRequestSequence = 0;
const staticFileCache = new Map();
function nextUiRequestId() {
  uiRequestSequence += 1;
  return `ui-${process.pid}-${Date.now()}-${uiRequestSequence}`;
}

function parseArgs(argv) {
  const args = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      continue;
    }

    const body = token.slice(2);
    const eqIndex = body.indexOf("=");
    if (eqIndex !== -1) {
      args[body.slice(0, eqIndex)] = body.slice(eqIndex + 1);
      continue;
    }

    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[body] = next;
      index += 1;
      continue;
    }

    args[body] = true;
  }

  return args;
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(normalized)) {
    return false;
  }

  return fallback;
}

function sendJson(response, statusCode, payload) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, "utf8");
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": body.length,
  });
  response.end(body);
}

async function readJsonBody(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    // A JSON parse error from Node can quote a part of the submitted credentials.
    throw new Error("Не удалось прочитать данные запроса. Обновите страницу и попробуйте снова.");
  }
  if (!request.url.startsWith("/api/auth/")) request.pbotLogBody = body;
  return body;
}

function sanitizeStaticPath(urlPath) {
  const relative = urlPath === "/" ? "/index.html" : urlPath;
  const resolvedPath = path.normalize(path.join(UI_DIR, relative));

  const inside = path.relative(UI_DIR, resolvedPath);
  if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    return null;
  }

  return resolvedPath;
}

function getContentType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "application/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".svg":
      return "image/svg+xml";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

async function loadStaticFile(filePath) {
  const stat = await fs.stat(filePath);
  const cached = staticFileCache.get(filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }

  const body = await fs.readFile(filePath);
  const entry = {
    body,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    etag: `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`,
  };
  staticFileCache.set(filePath, entry);
  return entry;
}

async function serveStatic(request, requestPath, response) {
  let filePath = sanitizeStaticPath(requestPath);
  if (!filePath) {
    sendJson(response, 404, { ok: false, error: "Not found" });
    return;
  }

  try {
    let contentType = getContentType(filePath);
    const bossAvatarMatch = /^\/assets\/bosses\/([1-9]\d*)\.webp$/.exec(requestPath);
    if (bossAvatarMatch) {
      const avatar = await bossAvatars.getAvatar(bossAvatarMatch[1]);
      if (!avatar) {
        sendJson(response, 404, { ok: false, error: "Boss avatar unavailable" });
        return;
      }
      filePath = avatar.filePath;
      contentType = avatar.contentType;
    }
    const file = await loadStaticFile(filePath);
    if (request.headers["if-none-match"] === file.etag) {
      response.writeHead(304, {
        ETag: file.etag,
        "Cache-Control": "no-cache",
      });
      response.end();
      return;
    }

    response.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "Content-Length": file.body.length,
      ETag: file.etag,
    });
    response.end(file.body);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      sendJson(response, 404, { ok: false, error: "Not found" });
      return;
    }

    sendJson(response, 500, {
      ok: false,
      error: error && error.message ? error.message : "Static file error",
    });
  }
}

function queryToOptions(searchParams) {
  return Object.fromEntries(searchParams.entries());
}

function openUrl(url) {
  const escaped = `"${url}"`;

  if (process.platform === "win32") {
    exec(`start "" ${escaped}`);
    return;
  }

  if (process.platform === "darwin") {
    exec(`open ${escaped}`);
    return;
  }

  exec(`xdg-open ${escaped}`);
}

async function handleApi(request, response, url, requestShutdown) {
  const method = request.method || "GET";
  const pathname = url.pathname;
  const origin = request.headers.origin;
  if (method === "POST" && ((origin && origin !== `http://${request.headers.host}`)
    || request.headers["sec-fetch-site"] === "cross-site")) {
    sendJson(response, 403, { ok: false, error: "Действие доступно только из панели текущего экземпляра Pbot." });
    return;
  }

  if (method === "GET" && pathname === "/api/meta") {
    sendJson(response, 200, {
      ok: true,
      data: {
        interactionTypes: [...INTERACTION_TYPES],
        instance: INSTANCE_INFO,
        appVersion: APP_VERSION,
      },
    });
    return;
  }

  if (method === "GET" && pathname === "/api/system/instances") {
    sendJson(response, 200, { ok: true, data: await listUiInstances(ROOT_DIR, INSTANCE_PORT) });
    return;
  }

  if (method === "POST" && pathname === "/api/system/instances/open") {
    if (!String(request.headers["content-type"] || "").startsWith("application/json")) {
      sendJson(response, 403, { ok: false, error: "Открой экземпляр кнопкой в локальной панели Pbot." });
      return;
    }
    const result = await openNextInstance(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/system/shutdown") {
    const body = await readJsonBody(request);
    if (body?.instanceId && body.instanceId !== INSTANCE_INFO.instanceId) {
      sendJson(response, 409, { ok: false, error: "На этом порту уже другой экземпляр. Обновите страницу." });
      return;
    }
    sendJson(response, 202, {
      ok: true,
      data: { stopping: true },
    });
    requestShutdown();
    return;
  }

  if (method === "GET" && pathname === "/api/auth/status") {
    const result = await getAuthStatus(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: { ...result, appVersion: APP_VERSION } });
    return;
  }

  if (method === "POST" && pathname === "/api/auth/login-initdata") {
    const result = await loginByInitData(await readJsonBody(request));
    await initializeAuthenticatedRuntime();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/auth/login-tokens") {
    const result = await loginByTokens(await readJsonBody(request));
    await initializeAuthenticatedRuntime();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/auth/accounts") {
    const result = await getSavedAuthAccounts();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/auth/switch-account") {
    const result = await switchSavedAuthAccount(await readJsonBody(request));
    await initializeAuthenticatedRuntime();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  const authStatus = await getAuthStatus();
  if (!authStatus.auth || !authStatus.auth.isActive) {
    sendJson(response, 401, {
      ok: false,
      code: "AUTH_REQUIRED",
      error: "Игровая сессия истекла. Войди снова.",
      data: authStatus,
    });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/collect") {
    const result = await collectIds(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/catalog") {
    const result = await getLocalPlayerDirectory(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/discovery") {
    sendJson(response, 200, { ok: true, data: await getFriendDiscovery(queryToOptions(url.searchParams)) });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/discovery") {
    sendJson(response, 200, { ok: true, data: await updateFriendDiscovery(await readJsonBody(request)) });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/refresh-players") {
    const result = await refreshDirectoryPlayers(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/summary") {
    const result = await getFriendsSummary(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/batch-progress") {
    sendJson(response, 200, { ok: true, data: getFriendsBatchProgress() });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/batch-cancel") {
    const options = await readJsonBody(request);
    sendJson(response, 200, { ok: true, data: cancelFriendsBatch(options.id) });
    return;
  }

  if (method === "POST" && pathname === "/api/damage/snapshot") {
    const result = await takeDamageSnapshot(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/damage/intel") {
    const result = await getDamageIntel(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/damage/report") {
    const rawOptions = queryToOptions(url.searchParams);
    const result = await getDamageReport({
      ...rawOptions,
      useLive: rawOptions.live === undefined ? undefined : toBool(rawOptions.live, true),
    });
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/history") {
    const result = await getPersonalBossHistory(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/player/init") {
    const result = await getEconomyStatus();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/player/header-extras") {
    const result = await getHeaderExtras(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/about/sponsors") {
    const result = url.searchParams.get("refresh") === "1"
      ? await getSponsorsDirectory({ refresh: true })
      : await getSponsorsDirectory();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/status") {
    const result = await getFriendStatuses(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/invite-collected") {
    const result = await inviteCollected(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/invite-users") {
    const result = await inviteUsers(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/accept-requests") {
    const result = await acceptFriendRequests(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/cleanup") {
    const result = await cleanupFriends(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/action") {
    const result = await runFriendsAction(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/automation") {
    sendJson(response, 200, { ok: true, data: await getFriendsAutomationState() });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/automation") {
    const result = await updateFriendsAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/friends/automation/tick") {
    const result = await runFriendsAutomationTick(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/guild/dashboard") {
    sendJson(response, 200, { ok: true, data: await getGuildDashboard() });
    return;
  }

  if (method === "GET" && pathname === "/api/zaruba/dashboard") {
    sendJson(response, 200, { ok: true, data: await getZarubaDashboard() });
    return;
  }

  if (method === "GET" && pathname === "/api/zaruba/automation") {
    sendJson(response, 200, { ok: true, data: await getZarubaAutomationState() });
    return;
  }

  if (method === "POST" && pathname === "/api/zaruba/automation") {
    const result = await updateZarubaAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/zaruba/automation/tick") {
    const result = await runZarubaAutomationTick(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/zaruba/action") {
    const result = await runZarubaAction(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/monthly/buy-day") {
    const result = await buyMonthlyDay(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/monthly/claim") {
    const result = await claimMonthlyTier(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/dashboard") {
    const result = await getMiscDashboard(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/loot-containers") {
    const result = await getLootContainersDashboard(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/loot-containers/open") {
    const result = await openLootContainer(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/bags") {
    sendJson(response, 200, { ok: true, data: await getBagsDashboard(undefined, url.searchParams.get("family")) });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/bags/action") {
    const result = await runBagsAction(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/baryga-shop") {
    sendJson(response, 200, { ok: true, data: await getBarygaShop() });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/baul-automation") {
    sendJson(response, 200, { ok: true, data: await getBaulAutomationState() });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/baul-automation") {
    const result = await updateBaulAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/baul-automation/tick") {
    const result = await runBaulAutomationTick(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/collection/dashboard") {
    const result = await getWearableCollection(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/events/pobeg") {
    sendJson(response, 200, { ok: true, data: await getPobegDashboard(queryToOptions(url.searchParams)) });
    return;
  }

  if (method === "POST" && pathname === "/api/events/pobeg/action") {
    sendJson(response, 200, { ok: true, data: await runPobegAction(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/events/season") {
    sendJson(response, 200, { ok: true, data: await getSeasonDashboard() });
    return;
  }

  if (method === "GET" && pathname === "/api/events/merchant") {
    sendJson(response, 200, { ok: true, data: await getMerchantDashboard() });
    return;
  }

  if (method === "POST" && pathname === "/api/events/merchant/action") {
    sendJson(response, 200, { ok: true, data: await runMerchantAction(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/events/offer") {
    sendJson(response, 200, { ok: true, data: await getEventOffer(url.searchParams.get("type")) });
    return;
  }

  if (method === "POST" && pathname === "/api/events/offer/buy") {
    sendJson(response, 200, { ok: true, data: await purchaseEventOffer(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/events/shodnyak/bonuses") {
    sendJson(response, 200, { ok: true, data: await getShodnyakBonuses() });
    return;
  }

  if (method === "GET" && pathname === "/api/events/shodnyak") {
    const result = await getShodnyakDashboard(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/events/shodnyak/action") {
    const result = await runShodnyakAction(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/events/lets-cook") {
    const result = await getLetsCookDashboard();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/events/lets-cook/automation") {
    sendJson(response, 200, { ok: true, data: await getLetsCookAutomationState() });
    return;
  }

  if (method === "POST" && pathname === "/api/events/lets-cook/automation") {
    const result = await updateLetsCookAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/events/lets-cook/tick") {
    const result = await runLetsCookAutomationTick({ ...(await readJsonBody(request)), reason: "manual" });
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/automation") {
    const result = await getMiscAutomationState();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/automation") {
    const result = await updateMiscAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/automation/tick") {
    const result = await runMiscAutomationTick({ ...(await readJsonBody(request)), force: true });
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/stashes/vparit-all") {
    const result = await startVparitAll(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/stashes/action") {
    sendJson(response, 200, { ok: true, data: await runStashAction(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/stashes/vparit-status") {
    sendJson(response, 200, { ok: true, data: getVparitStatus(url.searchParams.get("account")) });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/stashes/vparit-stop") {
    sendJson(response, 200, { ok: true, data: stopVparitAll(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/misc/minigame/automation") {
    sendJson(response, 200, { ok: true, data: getMiniGameAutomationState() });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/minigame/automation/start") {
    const result = await startMiniGameAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/minigame/automation/stop") {
    const result = await stopMiniGameAutomation(undefined, await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/minigame/fartovy/autospin") {
    const result = await updateFartovyAutoSpin(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/misc/minigame") {
    const result = await runMiniGameAction(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/parts") {
    sendJson(response, 200, { ok: true, data: await getPrisonParts() });
    return;
  }

  if (method === "POST" && pathname === "/api/prison/parts/assemble") {
    sendJson(response, 200, { ok: true, data: await assemblePrisonParts(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/status") {
    const result = await getPrisonStatus();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/dashboard") {
    const result = await getPrisonDashboard(undefined, { mastersOnly: url.searchParams.get("mastersOnly") === "1" });
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/automation") {
    const result = await getPrisonAutomationState();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/prison/automation") {
    const result = await updatePrisonAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/prison/automation/tick") {
    const result = await runPrisonAutomationTick({
      ...(await readJsonBody(request)),
      forceMaintenance: true,
    });
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/prison/master/buy-missing") {
    const result = await buyMissingMasterItems(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/costs") {
    const result = await getPrisonEnergyCosts(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/prison/detail") {
    const result = await getPrisonDetail(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/prison/run") {
    const result = await runPrison(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/dashboard") {
    const directory = getComboDirectory({ refresh: url.searchParams.get("refreshCombos") === "1" });
    const result = await getBossDashboard(queryToOptions(url.searchParams), undefined, directory);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/buffs") {
    const result = await getBossBuffs();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/state") {
    const result = await getBossState(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/automation") {
    const result = await getBossAutomationState();
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/bosses/automation/log") {
    const result = await getBossAutomationLog(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/automation") {
    const result = await updateBossAutomation(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/automation/start-next") {
    const result = await startNextBossFromAutomationQueue(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/automation/tick") {
    const result = await runBossAutomationTick(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/start") {
    const result = await startBoss(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/hit") {
    const result = await hitBoss(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/surrender") {
    const result = await surrenderBoss(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/claim") {
    const result = await claimBossReward(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/needle") {
    const result = await spendVpiDamage(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/use-weapon") {
    const result = await useBossWeaponBatch(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/restore-melee") {
    const result = await restoreBossMeleeCooldown(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/loop") {
    const result = await loopBoss(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/buy-key") {
    const result = await buyBossKey(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/buy-weapon") {
    const result = await buyBossWeapon(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/key-prices/probe") {
    const result = await probeBossKeyPrices(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/bosses/vorkuta-box/open") {
    const options = await readJsonBody(request);
    const result = await openVorkutaBox(undefined, options.expectedAccountId, options);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/player/business/all") {
    const result = await getBusinessStatus(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/player/business/collect") {
    const result = await collectBusinessProfit(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/player/business/upgrade") {
    const result = await upgradeBusiness(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/podogrev/status") {
    const result = await getPodogrevStatus(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/player/beard") {
    sendJson(response, 200, { ok: true, data: await changeBeard(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/talents/tree") {
    sendJson(response, 200, { ok: true, data: await getTalentTree() });
    return;
  }

  if (method === "POST" && pathname === "/api/talents/upgrade") {
    sendJson(response, 200, { ok: true, data: await upgradeTalent(await readJsonBody(request)) });
    return;
  }

  if (method === "GET" && pathname === "/api/talents/calculator") {
    const result = await getTalentCalculator(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/podogrev/send") {
    const result = await sendPodogrev(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "POST" && pathname === "/api/podogrev/collect") {
    const result = await collectPodogrev(await readJsonBody(request));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  if (method === "GET" && pathname === "/api/friends/all") {
    const result = await getFriendsList(queryToOptions(url.searchParams));
    sendJson(response, 200, { ok: true, data: result });
    return;
  }

  sendJson(response, 404, { ok: false, error: "Unknown API route" });
}

async function initializeAuthenticatedRuntime() {
  const authStatus = await getAuthStatus();
  const accountId = String(authStatus && authStatus.auth && authStatus.auth.selfUserId || "").trim();
  if (!authStatus.auth || !authStatus.auth.isActive || !/^\d+$/.test(accountId)) {
    logEvent("ui.server.automation_initialization_skipped", {
      reason: authStatus.reason || authStatus.auth && authStatus.auth.reason || "login_required",
    });
    return { initialized: false, reason: "login_required" };
  }

  await initializeBossAutomation();
  await initializePrisonAutomation();
  await initializeMiscAutomation();
  await initializeProPrisonAutomations();
  await initializeLetsCookAutomation();
  await initializeDamageHistory();
  await initializeVpiAutomation();
  initializeDailyToiletPaperAutomation();
  return { initialized: true, accountId };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = INSTANCE_PORT;
  const host = args.host ? String(args.host) : "127.0.0.1";
  const autoOpen = !toBool(args["no-open"], false);

  process.stdout.write(`[Pbot] Starting UI at http://${host}:${port}...\n`);
  logEvent("ui.server.starting", { host, port, autoOpen });
  let server;
  let runtimeReady = false;
  let shutdownRequested = false;
  const requestShutdown = () => {
    if (shutdownRequested) {
      return;
    }

    shutdownRequested = true;
    setImmediate(() => {
      process.stdout.write("Stopping UI server...\n");
      logEvent("ui.server.stopping", { host, port });
      server.close(async () => {
        process.stdout.write("UI server stopped.\n");
        logEvent("ui.server.stopped", { host, port });
        await flushLogs();
        process.exit(0);
      });
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
      setTimeout(async () => {
        process.stdout.write("UI server shutdown timed out; exiting.\n");
        logEvent("ui.server.shutdown_timeout", { host, port, timeoutMs: 2_000 });
        await flushLogs();
        process.exit(0);
      }, 2000).unref();
    });
  };

  server = http.createServer(async (request, response) => {
    let apiRequestId = null;
    let requestUrl = null;
    let apiResponseFinished = false;
    const requestStartedAt = Date.now();
    try {
      const url = new URL(request.url || "/", `http://${host}:${port}`);
      requestUrl = url;

      if (!runtimeReady) {
        sendJson(response, 503, { ok: false, error: "Экземпляр Pbot запускается. Обнови страницу через несколько секунд." });
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        apiRequestId = nextUiRequestId();
        const requestDetails = {
          requestId: apiRequestId,
          method: request.method || "GET",
          pathname: url.pathname,
          query: Object.fromEntries(url.searchParams.entries()),
          remoteAddress: request.socket.remoteAddress || null,
          contentLength: Number(request.headers["content-length"] || 0) || 0,
        };
        if (VERBOSE_LOGGING) {
          logEvent("ui.request", requestDetails);
        }
        response.once("finish", () => {
          apiResponseFinished = true;
          const elapsedMs = Date.now() - requestStartedAt;
          if (VERBOSE_LOGGING || response.statusCode >= 400 || elapsedMs >= SLOW_UI_REQUEST_MS) {
            logEvent("ui.response", {
              ...requestDetails,
              status: response.statusCode,
              elapsedMs,
              requestBody: VERBOSE_LOGGING || response.statusCode >= 400
                ? request.pbotLogBody
                : undefined,
            });
          }
        });
        response.once("close", () => {
          if (apiResponseFinished) {
            return;
          }
          const elapsedMs = Date.now() - requestStartedAt;
          if (VERBOSE_LOGGING || elapsedMs >= SLOW_UI_REQUEST_MS) {
            logEvent("ui.request.aborted", {
              ...requestDetails,
              elapsedMs,
              requestBody: VERBOSE_LOGGING ? request.pbotLogBody : undefined,
            });
          }
        });
        await handleApi(request, response, url, requestShutdown);
        return;
      }

      await serveStatic(request, url.pathname, response);
    } catch (error) {
      if (apiRequestId) {
        logEvent("ui.request.error", {
          requestId: apiRequestId,
          method: request.method || "GET",
          pathname: requestUrl ? requestUrl.pathname : null,
          elapsedMs: Date.now() - requestStartedAt,
          requestBody: request.pbotLogBody,
          error,
        });
      }
      const authError = error && ["AUTH_REQUIRED", "AUTH_SESSION_CHANGED"].includes(error.code);
      sendJson(response, error && error.code === "AUTH_REQUIRED" ? 401 : authError ? 409 : 500, {
        ok: false,
        ...(authError ? { code: error.code } : {}),
        error: error && error.message ? error.message : "Internal server error",
      });
    }
  });

  // Reserve the port before any game requests or automation can run. A second
  // process for an occupied slot must exit without touching that account.
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
  } catch (error) {
    if (error.code !== "EADDRINUSE" || process.send || host !== "127.0.0.1") throw error;
    const running = await inspectUiInstance(INSTANCE_INFO, { version: APP_VERSION });
    if (!running) throw error;
    process.stdout.write(`[Pbot] Already running at ${running.url}. Using the existing instance.\n`);
    if (autoOpen) openUrl(running.url);
    await flushLogs();
    return;
  }
  await fs.mkdir(getInstancePaths(ROOT_DIR, port).artifactsDir, { recursive: true });
  process.stdout.write("[Pbot] Restoring local session and automation settings...\n");
  await initializeAuthenticatedRuntime();
  // The About page loads the directory and resolves game profiles on demand.
  // Neither external service may delay HTTP readiness or opening the browser.
  runtimeReady = true;
  const appUrl = `http://${host}:${port}`;
  process.stdout.write(`UI server listening on ${appUrl}\n`);
  logEvent("ui.server.listening", { host, port, appUrl, autoOpen });

  // Keep saved, inactive credentials renewable so account switching still works.
  let authKeepAliveRunning = false;
  const keepSavedAccountsAlive = async () => {
    if (authKeepAliveRunning) return;
    authKeepAliveRunning = true;
    try {
      await getAuthStatus();
      await keepAliveSavedAuthAccounts();
    } catch (error) {
      logEvent("auth.accounts.keep_alive_error", { error });
    } finally {
      authKeepAliveRunning = false;
    }
  };
  setTimeout(() => {
    void keepSavedAccountsAlive();
    setInterval(() => void keepSavedAccountsAlive(), 5 * 60_000).unref();
  }, 60_000).unref();
  if (process.send) process.send({ type: "pbot-ready", instanceId: INSTANCE_INFO.instanceId });

  if (autoOpen) {
    openUrl(appUrl);
  }
}

main().catch(async (error) => {
  if (process.send) process.send({ type: "pbot-start-error", error: error.message || "Ошибка запуска экземпляра." });
  logEvent("ui.server.start_error", { error });
  await flushLogs();
  console.error(error.stack || String(error));
  process.exit(1);
});
