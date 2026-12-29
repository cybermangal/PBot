const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-friend-service-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => fs.rmSync(root, { force: true, recursive: true }));
const api = require("../lib/api-client");
const realClient = api.createApiClient;
let account = 100;
const session = () => ({ telegram: { initDataUnsafe: { user: { id: account } } }, game: { accessToken: "test" } });
api.loadSessionSnapshot = async () => session();
api.createApiClient = options => realClient({
  ...options, persistSession: false, minRequestIntervalMs: 0, baseUrl: "https://friends.test",
});
const service = require("../lib/ui-service");
const { DIRECTORY_PATH, saveObservations } = require("../lib/player-directory");

function intercept(t, handle) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, opts) => {
    const endpoint = new URL(url).pathname;
    calls.push([opts.method, endpoint]);
    const { data = [], status = 200, headers = {} } = handle(endpoint, opts);
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
  };
  t.after(() => { global.fetch = original; });
  return calls;
}

test("the server tick belongs to the active account, skips a busy queue and never invites or opens personal files", async t => {
  const calls = intercept(t, endpoint => {
    if (endpoint.startsWith("/api/friend/top")) return { data: [{ userId: 10, nickname: "A" }, { userId: 100 }] };
    if (endpoint.includes("weekly-top/top")) return { data: { top: [{ userId: 10 }, { userId: 11 }] } };
    return {};
  });
  const update = { enabled: true, intervalMinutes: 45, expectedAccountId: "100", expectedVersion: 0 };
  await assert.rejects(service.updateFriendDiscovery({ ...update, expectedAccountId: "200" }), /Аккаунт/);
  await assert.rejects(service.updateFriendDiscovery({ ...update, expectedAccountId: undefined }), /список/);
  await service.updateFriendDiscovery({ ...update, autoInvite: true, autoAccept: true });
  await service.__test.runFriendsBatchSerialized("talents", async () => {
    await service.__test.tickFriendDiscovery();
    assert.equal(calls.length, 0);
    return {};
  });
  account = 200;
  assert.equal((await service.getFriendDiscovery()).enabled, false);
  await service.__test.tickFriendDiscovery();
  assert.equal(calls.length, 0);
  account = 100;
  await service.__test.tickFriendDiscovery();
  const state = await service.getFriendDiscovery({ expectedAccountId: "100" });
  assert.ok(calls.length >= 10);
  assert.ok(calls.every(([method, endpoint]) => method === "GET" && !endpoint.startsWith("/api/summary/")));
  assert.equal(state.added, 2);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(DIRECTORY_PATH)).players), ["10", "11"]);
  const seen = calls.length;
  await service.__test.tickFriendDiscovery();
  assert.equal(calls.length, seen);
  assert.equal(fs.existsSync(path.join(root, "artifacts", "accounts", "100", "friends-automation-latest.json")), false);
});

test("a manual read interrupts background discovery after its current page has been saved", async t => {
  account = 202;
  let manual;
  const calls = intercept(t, () => {
    manual ||= service.__test.runFriendsBatchSerialized("talents", async () => ({
      found: !!JSON.parse(fs.readFileSync(DIRECTORY_PATH)).players[203],
    }));
    return { data: [{ userId: 203 }] };
  });
  await service.updateFriendDiscovery({ enabled: true, intervalMinutes: 45, expectedAccountId: "202" });
  await service.__test.tickFriendDiscovery();
  assert.equal((await manual).found, true);
  assert.equal(calls.length, 1);
  const result = await service.getFriendDiscovery();
  assert.equal(result.added, 1);
  assert.match(result.lastError, /остановлен/);
  assert.equal(result.enabled, true);
  assert.ok(Date.parse(result.nextRunAt) > Date.now());
});

test("cancelling a paced scan releases its pending delay and skips later waits", async () => {
  const result = await service.__test.runFriendsBatchSerialized("talents", async batch => {
    const pending = batch.wait(60_000);
    service.cancelFriendsBatch(service.getFriendsBatchProgress().active.id);
    await pending;
    await batch.wait(60_000);
    return {};
  });
  assert.equal(result.cancelled, true);
});

test("a rate-limited leaderboard is not replayed during a scan and propagates the server retry time", async t => {
  account = 201;
  const calls = intercept(t, () => ({ status: 429, headers: { "retry-after": "1200" } }));
  await service.updateFriendDiscovery({ enabled: true, intervalMinutes: 5, expectedAccountId: "201" });
  await service.__test.tickFriendDiscovery();
  const result = await service.getFriendDiscovery();
  assert.equal(calls.length, 1);
  assert.match(result.lastError, /429/);
  assert.ok(Date.parse(result.nextRunAt) >= Date.parse(result.lastRunAt) + 1199_000);
});

test("a fresh client observes the account's summary Retry-After, other accounts and endpoints still work", async t => {
  account = 301;
  const calls = intercept(t, () => calls.length === 1 ? { status: 429, headers: { "Retry-After": "9" } } : {});
  const make = () => api.createApiClient({ session: session() });
  const first = await (await make()).friends.achievementSummary(1);
  assert.equal(first.status, 429);
  assert.equal(first.retryAfterMs, 9000);
  const second = await make();
  await assert.rejects(second.friends.achievementSummary(2), e => e.status === 429 && e.retryAfterMs > 0);
  assert.equal(calls.length, 1);
  assert.equal((await second.friends.list()).ok, true);
  account = 302;
  assert.equal((await (await make()).friends.achievementSummary(2)).ok, true);
  assert.equal(calls.length, 3);
  const timestamp = new Date(Date.now() + 120_000).toUTCString();
  assert.ok(api.parseRetryAfterMs(new Headers({ "retry-after": timestamp })) > 115_000);
});

test("a catalog CLI preview is local, capped after excluding self, and resumes from stored personal files", async t => {
  account = 400;
  await saveObservations([400, 401, 402].map(userId => ({
    player: { userId, talentsCount: 6 }, source: "friend-profiles", at: new Date().toISOString(),
  })));
  const calls = intercept(t, () => ({ data: { overview: { talentPointsTotal: 7 }, unlockedAchievements: ["rubles_100"] } }));
  const cli = require("../api-cli").__test;
  const run = (...args) => cli.handleFriendTalents(cli.parseArgs(["--scope", "catalog", "--achievements", ...args]), "400");
  await assert.rejects(run("--limit", "3oops"));
  await assert.rejects(run("--interval-ms", "120"));
  const preview = await run("--dry-run", "--limit", "1");
  assert.equal(preview.total, 1);
  assert.equal(preview.skippedSelf, true);
  assert.equal(preview.intervalMs, 1000);
  assert.equal(calls.length, 0);
  const one = await run("--limit", "1");
  assert.equal(one.achievementsRead, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0][1], /^\/api\/summary\//);
  const next = await run("--dry-run");
  assert.equal(next.total, preview.remainingAfterLimit);
  assert.equal(next.skippedKnown, 1);
  assert.equal(calls.length, 1);
});

test("the beard command previews locally, checks only full views and respects the account's endpoint cooldown", async t => {
  account = 501;
  const cli = require("../api-cli").__test;
  const run = (...args) => cli.handleFriendProfileRead(cli.parseArgs(args), "501", { beardOnly: true });
  const calls = intercept(t, endpoint => {
    if (endpoint === "/api/player/view/504") return { status: 429, headers: { "Retry-After": "30" } };
    return { data: { userId: endpoint.split("/").at(-1), beardPhase: 5, beardStartTime: new Date().toISOString() } };
  });
  await saveObservations([501, 502, 503].map(userId => ({
    player: { userId, authority: 42, talentsCount: 123 }, source: "friend-profiles", at: new Date().toISOString(),
  })));
  const preview = await run("--scope", "catalog", "--limit", "2", "--dry-run");
  assert.equal(preview.total, 2);
  assert.equal(preview.intervalMs, 1000);
  assert.equal(preview.beardOnly, true);
  assert.equal(preview.skippedSelf, true);
  await assert.rejects(run("--scope", "catalog", "--achievements"), /достижений/);
  await assert.rejects(run("--scope", "catalog", "--refresh-stale", "invalid"), /refresh-stale/);
  await assert.rejects(service.refreshDirectoryPlayers({ expectedAccountId: "502", ids: [503], beardOnly: true }), /Аккаунт/);
  assert.equal(calls.length, 0);
  const first = await run("--ids", "501,502,502,503", "--limit", "1");
  assert.deepEqual(first.checkedBeards, ["502"]);
  assert.equal(first.skippedSelf, true);
  assert.deepEqual(calls, [["GET", "/api/player/view/502"]]);
  const next = await run("--ids", "502,503", "--refresh-stale");
  assert.equal(next.skippedKnown, 1);
  assert.deepEqual(next.checkedBeards, ["503"]);
  assert.equal(calls.length, 2);
  assert.equal(service.getFriendsBatchProgress().last.kind, "beard");
  await assert.rejects(run("--ids", "504"), e => e.status === 429 && e.retryAfterMs === 30000);
  await assert.rejects(run("--ids", "505"), e => e.status === 429 && e.retryAfterMs > 0);
  assert.equal(calls.length, 3);
  const client = await api.createApiClient({ session: session() });
  assert.equal((await client.friends.achievementSummary(505)).status, 200);
  account = 502;
  assert.equal((await (await api.createApiClient({ session: session() })).players.view(505)).status, 200);
  assert.equal(calls.length, 5);
});
