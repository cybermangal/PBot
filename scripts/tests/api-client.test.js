const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createApiClient } = require("../lib/api-client");
const http = require("node:http");

test("stalled request bodies time out, POSTs are not replayed and the next request can proceed", async (t) => {
  let calls = 0;
  const server = http.createServer((request, response) => {
    calls++;
    response.writeHead(200, { "Content-Type": "application/json" });
    if (calls === 1) response.write('{"success":');
    else response.end('{"success":true}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const client = await createApiClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, persistSession: false,
    minRequestIntervalMs: 0, session: { game: { accessToken: "test-token" } } });
  // Under the full parallel suite a cold fetch on Windows can spend >50 ms
  // connecting. The server deliberately never finishes this response body.
  await assert.rejects(client.post("/api/test", { timeoutMs: 500 }), (error) => /abort|timeout/i.test(error.name + error.message));
  assert.equal(calls, 1);
  assert.equal((await client.get("/api/test", { timeoutMs: 1000 })).ok, true);
  assert.equal(calls, 2);
});

test("boss observer sees the final retry once and a storage failure does not replay a hit", async () => {
  const originalFetch = global.fetch;
  let requests = 0;
  const observed = [];
  global.fetch = async () => {
    requests++;
    return new Response(JSON.stringify(requests === 1 ? { success: false } : { success: true, damage: 150 }), {
      status: requests === 1 ? 429 : 200,
      headers: { "content-type": "application/json", "retry-after": "0" },
    });
  };
  try {
    const client = await createApiClient({ baseUrl: "https://pbot.test", persistSession: false, minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token" } },
      onResponse: async (event) => { observed.push(event); throw new Error("test storage failure"); } });
    const result = await client.bosses.useWeapon({ type: "punchChest" }, { rateLimitRetries: 1 });
    assert.equal(result.ok, true);
    assert.equal(requests, 2);
    assert.equal(observed.length, 1);
    assert.equal(observed[0].result.requestAttempts, 2);
    assert.equal(observed[0].result.data.damage, 150);
    await client.bosses.friendDamage({ bossId: 7 });
    assert.equal(requests, 3);
    assert.equal(observed[1].pathname, "/api/boss/friend-damage");
  } finally { global.fetch = originalFetch; }
});

test("manual bag requests bypass queued polling and do not retry a rejected mutation", async () => {
  const originalFetch = global.fetch;
  const endpoints = [];
  const pending = [];
  global.fetch = async (url) => {
    const endpoint = new URL(url).pathname;
    endpoints.push(endpoint);
    return new Response(JSON.stringify({ success: endpoint !== "/api/zaruba/exchange-ore" }), {
      status: endpoint === "/api/zaruba/exchange-ore" ? 429 : 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test", persistSession: false, minRequestIntervalMs: 250,
      session: { game: { accessToken: "test-token" } },
    });
    await client.zaruba.state();
    pending.push(client.zaruba.state(), client.zaruba.state());
    const options = { throttle: false };
    await client.zaruba.wellState(options);
    await client.menyala.state(options);
    await client.zaruba.openBag({ mode: 1, bagId: "p1" }, options);
    await client.menyala.openBag({ bagId: "g1", idempotencyKey: "test-key" }, options);
    const rejected = await client.zaruba.exchangeOre({}, options);
    assert.equal(rejected.status, 429);
    assert.equal(rejected.requestAttempts, 1);
    assert.deepEqual(endpoints.slice(0, 6), [
      "/api/zaruba/state", "/api/zaruba/well/state", "/api/menyala/state",
      "/api/zaruba/open-bag", "/api/menyala/open-bag", "/api/zaruba/exchange-ore",
    ]);
  } finally {
    await Promise.allSettled(pending);
    global.fetch = originalFetch;
  }
});

test("podogrev selected collection sends only the requested inbox tokens", async () => {
  const originalFetch = global.fetch;
  let captured = null;
  global.fetch = async (url, options = {}) => {
    captured = {
      url: String(url),
      method: options.method,
      body: JSON.parse(options.body),
    };
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test",
      persistSession: false,
      minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token" } },
    });
    await client.podogrev.collectSelected(["token-a", "token-b"]);

    assert.deepEqual(captured, {
      url: "https://pbot.test/api/podogrev/collect/selected",
      method: "POST",
      body: { tokens: ["token-a", "token-b"] },
    });
    assert.throws(() => client.podogrev.collectSelected([]), /token is required/i);
  } finally {
    global.fetch = originalFetch;
  }
});

test("vparit retries a rate-limited request when explicitly configured", async () => {
  const originalFetch = global.fetch;
  let requestCount = 0;
  global.fetch = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(JSON.stringify({ success: false, error: "Slow down" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "0" },
      });
    }
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test",
      persistSession: false,
      minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token" } },
    });
    const response = await client.collection.vparit({ userId: 1, prisonId: 1, collectionId: 1 }, {
      rateLimitRetries: 1,
    });

    assert.equal(response.ok, true);
    assert.equal(response.requestAttempts, 2);
    assert.equal(response.rateLimitRetries, 1);
    assert.equal(requestCount, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test("parcel and baul helpers use the confirmed game routes and payloads", async () => {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, options = {}) => {
    requests.push({
      url: String(url),
      method: options.method,
      body: options.body ? JSON.parse(options.body) : null,
    });
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test",
      persistSession: false,
      minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token" } },
    });

    await client.parcels.status({ rebuild: false });
    await client.parcels.open();
    await client.bauls.status();
    await client.bauls.open();

    assert.deepEqual(requests, [
      {
        url: "https://pbot.test/api/achievement/stew/status?rebuild=false",
        method: "GET",
        body: null,
      },
      {
        url: "https://pbot.test/api/stew/open",
        method: "POST",
        body: {},
      },
      {
        url: "https://pbot.test/api/bauls/stat",
        method: "GET",
        body: null,
      },
      {
        url: "https://pbot.test/api/bauls/buy",
        method: "POST",
        body: { baulId: "baul_basic" },
      },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("Vorkuta box helper opens exactly one box with the confirmed empty payload", async () => {
  const originalFetch = global.fetch;
  let captured = null;
  global.fetch = async (url, options = {}) => {
    captured = {
      url: String(url),
      method: options.method,
      body: JSON.parse(options.body),
    };
    return new Response(JSON.stringify({ success: true, spentVBox: 1, vboxLeft: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test",
      persistSession: false,
      minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token" } },
    });
    const response = await client.vbox.open();

    assert.equal(response.ok, true);
    assert.deepEqual(captured, {
      url: "https://pbot.test/api/player/vbox/open",
      method: "POST",
      body: {},
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("a closed game area is not mistaken for an expired session", async () => {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url) => {
    requests.push(String(url));
    return new Response(JSON.stringify({ success: false, message: "Тюрьма ещё закрыта." }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const client = await createApiClient({
      baseUrl: "https://pbot.test",
      persistSession: false,
      minRequestIntervalMs: 0,
      session: { game: { accessToken: "test-token", refreshToken: "refresh-token" } },
    });
    const response = await client.get("/api/player/prison/3");

    assert.equal(response.status, 401);
    assert.equal(response.authRetried, false);
    assert.equal(requests.length, 1);
    assert.equal(requests.some((url) => url.endsWith("/api/auth/refresh")), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("concurrent clients share one token refresh and reuse the persisted result", async () => {
  const originalFetch = global.fetch;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-api-client-"));
  const sessionPath = path.join(tempDir, "session.json");
  await fs.writeFile(sessionPath, JSON.stringify({
    game: {
      frameUrl: "https://pbot.test/game",
      accessToken: "old-token",
      refreshToken: "refresh-token",
    },
  }));
  let refreshCount = 0;

  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/api/auth/refresh")) {
      refreshCount += 1;
      assert.deepEqual(JSON.parse(options.body), { refresh: "refresh-token" });
      assert.equal(options.headers.Authorization, undefined);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({
        success: true,
        accessToken: "new-token",
        refreshToken: "new-refresh-token",
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const authorized = options.headers && options.headers.Authorization === "Bearer new-token";
    return new Response(JSON.stringify(authorized
      ? { success: true }
      : { success: false, message: "unauthorized" }), {
      status: authorized ? 200 : 401,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const [left, right] = await Promise.all([
      createApiClient({ sessionPath, minRequestIntervalMs: 0 }),
      createApiClient({ sessionPath, minRequestIntervalMs: 0 }),
    ]);
    const [leftResult, rightResult] = await Promise.all([
      left.get("/api/test"),
      right.get("/api/test"),
    ]);

    assert.equal(leftResult.ok, true);
    assert.equal(rightResult.ok, true);
    assert.equal(refreshCount, 1);
    const persisted = JSON.parse(await fs.readFile(sessionPath, "utf8"));
    assert.equal(persisted.game.accessToken, "new-token");
  } finally {
    global.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("paid board changes carry distinct idempotency keys and assembly and board POSTs are not retried", async t => {
  const calls = [];
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async (url, options) => {
    calls.push({ path: new URL(url).pathname, key: new Headers(options.headers).get("Idempotency-Key"),
      body: options.body, method: options.method });
    return new Response('{"error":"rate_limited"}', { status: 429, headers: { "content-type": "application/json" } });
  };
  const client = await createApiClient({ minRequestIntervalMs: 0, persistSession: false,
    session: { game: { accessToken: "fake" } } });
  await client.shodnyak.refuse(5, 6);
  await client.shodnyak.buyCell(5);
  await client.shodnyak.take(5, 17);
  await client.shodnyak.submit(5, 17);
  await client.shodnyak.claim(5);
  await client.mobile.collect();
  await client.mobile.escapeCollect();
  assert.deepEqual(calls.map(r => r.path), ["/api/shodnyak/tasks/6/refuse", "/api/shodnyak/cells/buy",
    "/api/shodnyak/tasks/17/take", "/api/shodnyak/tasks/17/submit", "/api/shodnyak/place-reward/claim",
    "/api/mobile/collect", "/api/mobile/escape-collect"]);
  assert.ok(calls.every(r => r.method === "POST"));
  assert.ok(calls[0].key && calls[1].key && calls[0].key !== calls[1].key);
  for (const call of calls.slice(0, 5)) assert.deepEqual(JSON.parse(call.body), { runId: 5 });
  for (const call of calls.slice(5)) assert.ok(!call.body);
});

test("a late refresh cannot overwrite a newly selected account", async () => {
  const originalFetch = global.fetch;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-api-switch-race-"));
  const sessionPath = path.join(tempDir, "session.json");
  let releaseRefresh;
  let refreshStarted;
  const started = new Promise((resolve) => { refreshStarted = resolve; });
  const released = new Promise((resolve) => { releaseRefresh = resolve; });
  try {
    await fs.writeFile(sessionPath, JSON.stringify({ game: { accessToken: "old-token", refreshToken: "old-refresh" } }));
    global.fetch = async () => {
      refreshStarted();
      await released;
      return new Response(JSON.stringify({ success: true, accessToken: "late-token", refreshToken: "late-refresh" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    };
    const client = await createApiClient({ sessionPath, minRequestIntervalMs: 0 });
    const pending = client.refreshAuth();
    await started;
    await fs.writeFile(sessionPath, JSON.stringify({ game: { accessToken: "new-account-token", refreshToken: "new-account-refresh" } }));
    releaseRefresh();
    await assert.rejects(pending, { code: "AUTH_SESSION_CHANGED" });
    assert.equal(JSON.parse(await fs.readFile(sessionPath, "utf8")).game.accessToken, "new-account-token");
  } finally {
    global.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("rejected refresh recovers through stored InitData once for concurrent requests", async () => {
  const originalFetch = global.fetch;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-api-client-"));
  const sessionPath = path.join(tempDir, "session.json");
  await fs.writeFile(sessionPath, JSON.stringify({
    telegram: { initData: "saved-init-data" },
    game: { frameUrl: "https://pbot.test/game", accessToken: "old-token", refreshToken: "invalid-refresh" },
  }));
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const endpoint = new URL(url).pathname;
    calls.push(endpoint);
    if (endpoint === "/api/auth/refresh") {
      return new Response(JSON.stringify({ success: false, message: "invalid_token" }), {
        status: 401, headers: { "content-type": "application/json" },
      });
    }
    if (endpoint === "/api/auth/login") {
      assert.deepEqual(JSON.parse(options.body), { initData: "saved-init-data" });
      return new Response(JSON.stringify({ success: true, accessToken: "new-token", refreshToken: "new-refresh" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    const authorized = options.headers.Authorization === "Bearer new-token";
    return new Response(JSON.stringify({ success: authorized }), {
      status: authorized ? 200 : 401, headers: { "content-type": "application/json" },
    });
  };
  try {
    const clients = await Promise.all([1, 2].map(() => createApiClient({ sessionPath, minRequestIntervalMs: 0 })));
    const responses = await Promise.all(clients.map((client) => client.get("/api/test")));
    assert.ok(responses.every((response) => response.ok));
    assert.equal(calls.filter((endpoint) => endpoint === "/api/auth/refresh").length, 1);
    assert.equal(calls.filter((endpoint) => endpoint === "/api/auth/login").length, 1);
    const persisted = JSON.parse(await fs.readFile(sessionPath, "utf8"));
    assert.equal(persisted.game.accessToken, "new-token");
    assert.equal(persisted.game.refreshToken, "new-refresh");
  } finally {
    global.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("failed stored login pauses requests until credentials change", async () => {
  const originalFetch = global.fetch;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-api-client-"));
  const sessionPath = path.join(tempDir, "session.json");
  await fs.writeFile(sessionPath, JSON.stringify({
    telegram: { initData: "expired-init-data" },
    game: { frameUrl: "https://pbot.test/game", accessToken: "old-token", refreshToken: "invalid-refresh" },
  }));
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const endpoint = new URL(url).pathname;
    calls.push(endpoint);
    if (endpoint === "/api/auth/refresh") {
      return new Response(JSON.stringify({ success: false, message: "invalid_token" }), {
        status: 401, headers: { "content-type": "application/json" },
      });
    }
    if (endpoint === "/api/auth/login") {
      return new Response(JSON.stringify({ success: false, message: "invalid initData" }), {
        status: 401, headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ success: options.headers.Authorization === "Bearer external-token" }), {
      status: options.headers.Authorization === "Bearer external-token" ? 200 : 401,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const client = await createApiClient({ sessionPath, minRequestIntervalMs: 0 });
    await assert.rejects(client.get("/api/test"), /invalid initData/i);
    const attemptsAfterFailure = calls.length;
    await assert.rejects(client.get("/api/test"), /invalid initData/i);
    assert.equal(calls.length, attemptsAfterFailure);
    const session = JSON.parse(await fs.readFile(sessionPath, "utf8"));
    session.game.accessToken = "external-token";
    await fs.writeFile(sessionPath, JSON.stringify(session));
    const freshClient = await createApiClient({ sessionPath, minRequestIntervalMs: 0 });
    assert.equal((await freshClient.get("/api/test")).ok, true);
    const recovered = await client.get("/api/test");
    assert.equal(recovered.ok, true);
  } finally {
    global.fetch = originalFetch;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
