const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-friend-lists-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => fs.rmSync(root, { force: true, recursive: true }));

const api = require("../lib/api-client");
const realClient = api.createApiClient;
const session = { telegram: { initDataUnsafe: { user: { id: 700 } } }, game: { accessToken: "test" } };
let interval = 0;
api.loadSessionSnapshot = async () => session;
api.createApiClient = options => realClient({
  ...options, persistSession: false, minRequestIntervalMs: interval, baseUrl: "https://lists.test",
});
const service = require("../lib/ui-service");
const { DIRECTORY_PATH, collectPlayerDirectory, saveObservations, friendListSources } = require("../lib/player-directory");

function fixture(t, response) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts) => {
    assert.equal(url.host, "lists.test");
    calls.push([opts.method, url.pathname, url.search]);
    const { data = [], status = 200, headers } = await response(url.pathname, url.searchParams);
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
  };
  t.after(() => { global.fetch = original; interval = 0; });
  return calls;
}

const scan = (listGroup, extra = {}) => service.collectIds({ listGroup, expectedAccountId: "700", ...extra });
const ok = data => ({ ok: true, data, status: 200 });
const directory = () => JSON.parse(fs.readFileSync(DIRECTORY_PATH, "utf8"));

test("a fresh installation starts empty, scans only the public lists, and refreshes the table without rereading contacts", async t => {
  let weekly = 51;
  const lists = {
    "/api/friendship/list": [3],
    "/api/friendship/requests": [],
    "/api/friend/top100": [{ userId: 700 }, { userId: 1, nickname: "One", authority: 90 }, { userId: "001" }],
    "/api/weekly-top/achievements": { data: { top: [{ userId: 2, nickname: "Two" }] } },
    "/api/prisons/tops-all": { tops: [{ dayTop: { userId: 3 }, nightTop: { userId: 1 } }] },
    "/api/guild/status": { inGuild: true, guild: { guildId: 42 }, members: [{ userId: 4 }] },
    "/api/guild/recruitment/list": [{ guildId: 42 }, { guildId: 43 }, { guildId: "043" }],
    "/api/shodnyak/top": { entries: [{ guildId: 43 }, { guildId: 44 }] },
    "/api/guild/43/members": { members: [{ userId: 1 }, { userId: 5 }] },
    "/api/guild/44/members": { items: [{ userId: 6 }, { userId: 700 }] },
    "/api/pobeg/top": { top: [{ userId: 7, nickname: "Seven", photoUrl: "private" }, { userId: "0002" }] },
    "/api/lets-cook/top": { top: [] },
    "/api/lets-cook/candidates": { candidates: [] },
  };
  const calls = fixture(t, name => name === "/api/weekly-top/top"
    ? { data: { top: [{ userId: 1, damage: weekly }] } } : { data: lists[name] });
  const browse = () => service.getLocalPlayerDirectory({ scope: "new", sort: "damage" });
  assert.equal((await service.getLocalPlayerDirectory({ scope: "new", cachedOnly: true })).needsRefresh, true);
  assert.equal(calls.length, 0);
  assert.equal((await browse()).collected.available, 0);
  assert.equal(fs.existsSync(DIRECTORY_PATH), false);
  calls.length = 0;
  weekly = 234;
  const result = await scan("main", {
    limit: 1, enrichLimit: 100, search: "Not present", minTalents: 500,
    maxGuilds: 0, sources: "all", autoInvite: true,
  });
  const { changes, collectionStatuses: statuses } = result.collected;
  assert.deepEqual(changes, { added: 7, updated: 0, unchanged: 0 });
  assert.equal(statuses["authority-top"].total, 1);
  assert.equal(statuses["weekly-damage"].added, 0);
  assert.equal(statuses["prison-tops"].added, 1);
  assert.equal(statuses["guild-members"].total, 2);
  assert.equal(statuses["shodnyak-top"].added, 1);
  assert.equal(statuses["shodnyak-top"].duplicateGuilds, 1);
  assert.equal(statuses["pobeg-top"].total, 2);
  assert.equal(statuses["cooking-top"].total, 0);
  assert.equal(statuses["cooking-top"].ok, true);
  assert.equal(Object.values(statuses).reduce((n, item) => n + item.added, 0), 7);
  assert.deepEqual(Object.keys(statuses), friendListSources("main"));
  assert.doesNotMatch(JSON.stringify(result), /guild:|photoUrl|private|nickname|userId|One|Seven|imports/);
  const saved = directory();
  assert.deepEqual(Object.keys(saved.players), ["1", "2", "3", "4", "5", "6", "7"]);
  assert.doesNotMatch(JSON.stringify(saved), /photoUrl|private|token|initData|weeklyDamage/);
  const table = await browse();
  assert.equal(table.collected.available, 6);
  assert.equal(table.collected.skippedExisting, 1);
  assert.equal(table.collected.uniqueIds.values[0].weeklyDamage, 234);
  assert.equal(calls.length, 12);
  assert.ok(calls.every(([method, name]) => method === "GET" && !name.startsWith("/api/friendship/")));
  assert.ok(calls.some(([, name, query]) => name === "/api/weekly-top/top" && query === "?limit=100"));
  assert.equal(calls.filter(([, name]) => name === "/api/guild/43/members").length, 1);
  assert.deepEqual((await scan("main")).collected.changes, { added: 0, updated: 0, unchanged: 7 });
  const progress = service.getFriendsBatchProgress().last;
  assert.equal(progress.displayTotal, 10);
  assert.equal(progress.displayCompleted, 10);
});

test("unknown groups and missing or stale accounts stop before touching the API", async t => {
  const calls = fixture(t, () => ({}));
  for (const group of ["", "all", "__proto__", "constructor", "historical-archive"]) {
    await assert.rejects(scan(group), /список/);
  }
  await assert.rejects(scan("ratings", { expectedAccountId: "701" }), /Аккаунт/);
  await assert.rejects(scan("ratings", { expectedAccountId: "" }), /обновите/);
  assert.equal(calls.length, 0);
});

test("the directory still opens when the ranking is limited, and a request limit prevents later game reads", async t => {
  let blocked = "/api/weekly-top/top";
  const calls = fixture(t, name => name === blocked ? { status: 429, headers: { "retry-after": "0" } } : {});
  const table = await service.getLocalPlayerDirectory({ scope: "new", refresh: true });
  assert.equal(table.summary.weeklyTotal, null);
  assert.equal(table.summary.incomingTotal, 0);
  assert.equal(calls.filter(([, name]) => name === blocked).length, 1);
  blocked = "/api/friendship/requests";
  calls.length = 0;
  const unavailable = await service.getLocalPlayerDirectory({ scope: "new", refresh: true });
  assert.equal(unavailable.summary.incomingTotal, null);
  assert.equal(unavailable.summary.weeklyTotal, null);
  assert.deepEqual(calls.map(([, name]) => name), ["/api/friendship/list", "/api/friendship/requests"]);
});

test("lists that are empty, malformed and unavailable have distinct results, and healthy IDs persist", async t => {
  const calls = fixture(t, endpoint => {
    if (endpoint === "/api/lets-cook/candidates") return { status: 503, data: { token: "hidden" } };
    if (endpoint === "/api/lets-cook/top") return { data: { unexpected: [] } };
    return { data: { top: [{ userId: 8 }] } };
  });
  const result = await scan("events");
  const statuses = result.collected.collectionStatuses;
  assert.equal(calls.length, 3);
  assert.equal(statuses["pobeg-top"].added, 1);
  assert.equal(statuses["cooking-candidates"].ok, false);
  assert.equal(statuses["cooking-candidates"].status, 503);
  assert.equal(statuses["cooking-top"].ok, false);
  assert.equal(statuses["cooking-top"].status, undefined);
  assert.doesNotMatch(JSON.stringify(result), /token|hidden/);
  assert.ok(directory().players["8"]);
});

test("the optional list collects winners without an individual profile or a friend request", async t => {
  const calls = fixture(t, endpoint => ({ data: ({
    "/api/boss/bootstrap": { lastKillers: { 6: { userId: 100 }, 10: { userId: "00100" } } },
    "/api/weekly-top/overview": { jackpot: { userId: 101 }, keysLast: { userId: 100 } },
    "/api/masters/1/top": { userId: 102 },
  })[endpoint] }));
  const result = await scan("extra");
  assert.equal(calls.length, 3);
  assert.equal(result.collected.changes.added, 3);
  assert.equal(result.collected.collectionStatuses["boss-last-killers"].total, 1);
  assert.equal(directory().players[100].nickname, null);
});

test("a 429 cancels queued reads, keeps successful lists and does not retry or report an empty list", async t => {
  let limited = false;
  const calls = fixture(t, endpoint => !limited ? {} : endpoint === "/api/friend/top100"
    ? { data: [{ userId: 914 }] } : { status: 429, headers: { "retry-after": "120" } });
  await service.getLocalPlayerDirectory({ scope: "new", refresh: true });
  calls.length = 0;
  interval = 60;
  limited = true;
  const result = await scan("main");
  assert.equal(calls.length, 2);
  assert.equal(result.stoppedStatus, 429);
  assert.equal(result.retryAfterMs, 120000);
  assert.equal(result.collected.changes.added, 1);
  assert.equal(result.collected.collectionStatuses["weekly-damage"].status, 429);
  assert.deepEqual(Object.keys(result.collected.collectionStatuses), ["authority-top", "weekly-damage"]);
  assert.ok(directory().players[914]);
  const cached = await service.getLocalPlayerDirectory({ scope: "new", cachedOnly: true, search: "ID 914" });
  assert.equal(cached.collected.uniqueIds.total, 1);
  assert.equal(calls.length, 2);
});

test("cancelling a scan during a read saves the current list and suppresses queued game calls", async t => {
  interval = 30;
  const calls = fixture(t, () => {
    service.cancelFriendsBatch(service.getFriendsBatchProgress().active.id);
    return { data: [{ userId: 915 }] };
  });
  const result = await scan("main");
  assert.equal(result.cancelled, true);
  assert.equal(calls.length, 1);
  assert.equal(result.collected.changes.added, 1);
  assert.equal(result.collected.collectionStatuses["weekly-damage"], undefined);
  assert.ok(directory().players[915]);
});

test("guild rotation advances after empty and unavailable rosters without adding phantom players", async () => {
  const file = path.join(root, "guild-rotation.json");
  const seen = [];
  const client = { get: async endpoint => {
    if (endpoint.endsWith("/list")) return ok([1, 2, 3].map(guildId => ({ guildId })));
    const id = Number(endpoint.split("/")[3]);
    seen.push(id);
    return id === 1 ? ok([]) : id === 2 ? { status: 503 } : ok([{ userId: 97 }]);
  } };
  for (const added of [0, 0, 1]) {
    const result = await collectPlayerDirectory(client, { sources: "guild-members", maxGuilds: 1 }, file);
    assert.equal(result.changes.added, added);
    assert.equal(result.statuses["guild-members"].ok, seen.length !== 2);
  }
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).players), ["97"]);
});

test("leaderboards distinguish valid empty arrays from failed or unrecognized responses", async t => {
  fixture(t, name => ({ data: ({
    "/api/friend/top100": { error: "hidden" },
    "/api/weekly-top/top": { success: false, top: [{ userId: 991 }] },
    "/api/weekly-top/achievements": { top: [] },
    "/api/prisons/tops-all": { tops: [] },
  })[name] }));
  const result = await scan("ratings");
  const statuses = result.collected.collectionStatuses;
  assert.equal(statuses["authority-top"].ok, false);
  assert.equal(statuses["weekly-damage"].ok, false);
  assert.equal(statuses["weekly-achievements"].ok, true);
  assert.equal(statuses["prison-tops"].ok, true);
  assert.equal(directory().players[991], undefined);
});

test("bounded reads preserve the declared merge order and track partial guild results", async () => {
  let active = 0, peak = 0;
  const file = path.join(root, "guilds.json");
  const api = { get: async endpoint => {
    if (endpoint.endsWith("/list")) return ok([1, 2, 3, 4].map(guildId => ({ guildId })));
    const id = Number(endpoint.split("/")[3]);
    peak = Math.max(peak, ++active);
    await delay(id === 1 ? 30 : 1);
    active--;
    if (id === 3) return { status: 503 };
    if (id === 4) return ok({ wrong: [] });
    return ok([{ userId: 1, nickname: "From " + id }, { userId: "001" }]);
  } };
  const result = await collectPlayerDirectory(api, { sources: ["guild-members"], parallelLists: true, listGroup: "guilds" }, file);
  assert.equal(peak, 2);
  assert.deepEqual(result.directory.players[1].sources, ["guild:1", "guild:2"]);
  assert.equal(result.directory.players[1].nickname, "From 2");
  const status = result.statuses["guild-members"];
  assert.equal(status.total, 1);
  assert.equal(status.guilds, 2);
  assert.equal(status.plannedGuilds, 4);
  assert.equal(status.ok, false);
  assert.equal(status.added, 1);
});

test("a roster scan skips known profile pages only in insert-only mode and stops after the last missing ID", async () => {
  const file = path.join(root, "profiles.json");
  let ids = [20, 21], pages = [];
  const client = { friends: {
    list: () => ok(ids),
    profiles: page => {
      pages.push(page);
      return ok(page ? [{ userId: 20 }] : [{ userId: 21, nickname: "Old" }, { userId: 22, nickname: "New" }]);
    },
  } };
  const run = newOnly => collectPlayerDirectory(client, { sources: ["friend-list", "friend-profiles"], newOnly }, file);
  await saveObservations(ids.map(userId => ({ player: { userId }, source: "friend-list", at: new Date().toISOString() })), file);
  assert.equal((await run(true)).statuses["friend-profiles"].skippedKnown, true);
  assert.deepEqual(pages, []);
  ids = [20, 21, 22];
  const next = await run(true);
  assert.deepEqual(pages, [0]);
  assert.equal(next.directory.players[22].nickname, "New");
  assert.equal(next.directory.players[21].nickname, null);
  pages = [];
  assert.equal((await run(false)).directory.players[21].nickname, "Old");
  assert.deepEqual(pages, [0, 1]);
});

test("cached guild history does not overwrite another panel's update during collection", async () => {
  const file = path.join(root, "parallel.json");
  const save = id => saveObservations([{ source: "own-guild", player: { userId: id }, at: new Date().toISOString() }], file);
  await save(1);
  const result = await collectPlayerDirectory({ get: async endpoint => {
    if (endpoint.endsWith("/list")) return ok([{ guildId: 5 }]);
    await save(2);
    return ok([{ userId: 2 }, { userId: 3 }]);
  } }, { sources: ["guild-members"] }, file);
  assert.deepEqual(Object.keys(result.directory.players), ["1", "2", "3"]);
  assert.deepEqual(result.changes, { added: 1, updated: 1, unchanged: 0 });
});
