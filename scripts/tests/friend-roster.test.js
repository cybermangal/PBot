const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { readRelationships, relationshipFilters, summarizeRoster, createRosterReader } = require("../lib/friend-roster");
const { emptyDirectory, asCollected, mergePlayer, openPersonalFiles, refreshPlayerFiles, collectPlayerDirectory } = require("../lib/player-directory");
const { runInviteBatch } = require("../lib/friend-invites");
const { parseDirectoryIds } = require("../lib/player-directory");
const { __test: service } = require("../lib/ui-service");

const ok = (data) => ({ status: 200, ok: true, data });
const now = new Date().toISOString();
async function temp(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-friends-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function friendClient() {
  let reads = 0;
  const pages = [
    [{ userId: 2, isIncoming: true, talentsCount: 950 }, { fromUserId: 1, toUserId: 3 }],
    [{ fromUserId: 4, toUserId: 1 }, { userId: 7, isIncoming: false }],
    [{ userId: 5, isIncoming: true }, { userId: 1 }],
  ];
  return {
    friends: {
      list: async () => { reads++; return ok({ data: { friendIds: ["5", 6] } }); },
      requests: async ({ page }) => ok({ data: { requests: pages[page] || [] } }),
    },
    weekly: { top: async () => ok({ top: [{ userId: 5, damage: 900 }, { userId: 8, damage: 850 }] }) },
    reads: () => reads,
  };
}

test("actual roster and both request directions override discovery filters and ledger history", async () => {
  const client = friendClient();
  const roster = await readRelationships(client, "1");
  const ledger = { sent: { 1: {}, 2: {}, 3: {}, 5: {}, 9: {} } };
  const directory = emptyDirectory();
  for (let id = 1; id <= 11; id++) mergePlayer(directory, { userId: id }, "weekly-damage", now);
  const filters = relationshipFilters(roster, ledger);
  const ids = (scope, options = {}) => asCollected(directory, {
    ...filters, selfUserId: "1", scope, ...options,
  }).uniqueIds.ids.sort();
  assert.equal(roster.incoming.get("2").talentsCount, 950);
  assert.deepEqual(ids("friends", { sources: "" }), ["5", "6"]);
  assert.deepEqual(ids("incoming", { sources: "" }), ["2", "4"]);
  assert.deepEqual(ids("sent", { sources: "" }), ["3", "7", "9"]);
  assert.deepEqual(ids("new"), ["10", "11", "8"]);
  assert.deepEqual(ids("new", { sources: "" }), []);
  assert.equal(summarizeRoster(roster, new Map([["6", { weeklyDamage: 0 }]]), { sent: { 9: {}, 2: {} } }).friendsInTop, 1);
});

test("a failed request feed can be shown as unavailable but never enables invitation writes", async () => {
  const client = friendClient();
  client.friends.requests = async () => ok({ data: { success: false, requests: [] } });
  await assert.rejects(readRelationships(client, "1"), /заявки/);
  const roster = await readRelationships(client, "1", { requireRequests: false });
  assert.equal(summarizeRoster(roster, null, {}).incomingTotal, null);
  client.friends.requests = async () => ok({ items: [{}] });
  await assert.rejects(readRelationships(client, "1"), /игрока/);
  client.friends.list = async () => ok([{ missing: 1 }]);
  await assert.rejects(readRelationships(client, "1"), /неполный/);
});

test("roster snapshots coalesce browsing but have account boundaries, forced refresh and failure recovery", async () => {
  const client = friendClient();
  const cache = createRosterReader();
  await Promise.all([cache.read(client, "1"), cache.read(client, "1")]);
  await cache.read(client, "1");
  assert.equal(client.reads(), 1);
  await cache.read(client, "1", true);
  await cache.read(client, "8");
  assert.equal(client.reads(), 3);
  cache.clear();
  await assert.rejects(cache.read({ friends: { list: async () => ({ status: 500 }) } }, "8"));
  await cache.read(client, "8");
  assert.equal(client.reads(), 4);
});

test("catalog ranking is numeric, puts unknowns last and pages never escape the filtered set", () => {
  const directory = emptyDirectory();
  for (const id of ["1", "2", "3"]) mergePlayer(directory, { userId: id, authority: +id * 200,
    talentPointsTotal: id === "1" ? 800 : null, bossWins: { 1: id === "2" ? 99 : 1 } }, "personal-file", now);
  const weekly = new Map([["2", { weeklyDamage: 0 }], ["3", { weeklyDamage: 56 }]]);
  const rows = (sort, options = {}) => asCollected(directory, { sort, weekly, ...options }).uniqueIds.values;
  assert.equal(rows("talents")[0].userId, "1");
  assert.equal(rows("wins")[0].userId, "2");
  assert.equal(rows("authority")[0].userId, "3");
  assert.deepEqual(rows("damage").map((row) => row.weeklyDamage), [56, 0, null]);
  assert.deepEqual(rows("damage", { page: 900, pageSize: 2 }).map((row) => row.userId), ["1"]);
});

test("personal file cache respects age, low-value rechecks, force and real zero values", async (t) => {
  const filePath = path.join(await temp(t), "players.json");
  let reads = 0;
  const client = { friends: { achievementSummary: async () => { reads++; return ok({ data: { overview: {
    talentPointsTotal: 0, bossWins: { 1: 20 }, initData: "not-saved",
  } } }); } } };
  const first = await openPersonalFiles(client, { filePath });
  assert.deepEqual(await Promise.all([first.get("1"), first.get("1")]), [0, 0]);
  const directory = await first.flush();
  assert.equal(reads, 1);
  assert.equal(JSON.stringify(directory).includes("not-saved"), false);
  assert.equal(directory.players["1"].bossWins, undefined);
  assert.equal((await openPersonalFiles(client, { filePath })).stats.cached, 0);
  const second = await openPersonalFiles(client, { filePath, recheckBelow: 100 });
  assert.equal(await second.get("1"), 0);
  assert.equal(reads, 1);
  directory.players["1"].metrics.talentPointsTotal.observedAt = new Date(Date.now() - 301_000).toISOString();
  await (await openPersonalFiles(client, { filePath, directory, recheckBelow: 100 })).get("1");
  assert.equal(reads, 2);
  await (await openPersonalFiles(client, { filePath, force: true })).get("1");
  assert.equal(reads, 3);
  directory.players["1"].metrics.talentPointsTotal.observedAt = new Date(Date.now() - 86_400_000).toISOString();
  await (await openPersonalFiles(client, { filePath, directory })).get("1");
  assert.equal(reads, 4);
});

test("429 does not erase the successful personal files preceding it", async (t) => {
  const filePath = path.join(await temp(t), "players.json");
  const client = {
    players: { brief: async (id) => ok({ userId: id, nickname: "A", authority: 90 }) },
    friends: { achievementSummary: async (id) => id === "2" ? { status: 429 }
      : ok({ overview: { talentPointsTotal: 990 } }) },
  };
  await assert.rejects(refreshPlayerFiles(client, [{ userId: 1 }, { userId: 2 }, { userId: 3 }], { filePath }), /429/);
  const result = JSON.parse(await fs.readFile(filePath, "utf8"));
  assert.equal(result.players["1"].talentPointsTotal, 990);
  assert.equal(result.players["1"].authority, 90);
  assert.equal(result.players["3"], undefined);
});

test("observed victories compare known counters for at most a week, including a real zero and missing rankings", () => {
  const directory = emptyDirectory();
  const time = Date.now() - 10_000;
  const at = (hours) => new Date(time - hours * 3_600_000).toISOString();
  const observe = (userId, hours, wins) =>
    mergePlayer(directory, { userId, bossWins: wins }, "personal-file", at(hours));
  const rows = () => asCollected(directory, { sort: "recentWins" }).uniqueIds.values;
  const gain = (id) => rows().find((player) => player.userId === String(id)).observedWins;
  observe(1, 142, { 5: 31, 8: 10 });
  assert.equal(gain(1), null);
  observe(1, 2, { 5: 33, 8: 11 });
  observe(1, 1, { 5: 34, 8: 11, 12: 2 });
  observe(1, 20, { 5: 1 }); // A late response cannot overwrite a newer sample.
  mergePlayer(directory, { userId: 1, authority: 5000 }, "friend-profiles", at(0));
  assert.deepEqual(gain(1), { delta: 6, from: at(142), to: at(1) });
  observe(2, 4, { 1: 300 });
  observe(2, 0, { 1: 300 });
  assert.equal(gain(2).delta, 0);
  observe(3, 170, { 1: 800 });
  observe(3, 0, { 1: 900 });
  assert.equal(gain(3), null);
  assert.deepEqual(rows().map((p) => p.userId), ["1", "2", "3"]);
  assert.equal(rows()[0].weeklyDamage, null);
  assert.equal(rows()[0].winHistory, undefined);
  observe(1, 0, { 5: 80 }); // Counters disappeared, so the baseline is invalid.
  assert.equal(gain(1), null);
  observe(2, 0.1, { 1: 299 });
  assert.equal(gain(2).delta, 0);
});

test("victory history stays bounded, and a reset cannot turn into a negative count", () => {
  const d = emptyDirectory(), time = Date.now() - 2_000;
  for (let i = 0; i <= 250; i++) mergePlayer(d, { userId: 1, bossWins: { 3: 10 + i } }, "personal-file",
    new Date(time - (250 - i) * 3_600_000).toISOString());
  assert.ok(d.players[1].winHistory.length <= 8);
  const current = () => asCollected(d).uniqueIds.values[0].observedWins;
  assert.ok(current().delta <= 168 && current().delta >= 144);
  mergePlayer(d, { userId: 1, bossWins: { 3: 1 } }, "personal-file", new Date(time + 1000).toISOString());
  assert.equal(current(), null);
});

test("pasted ID lists reject arbitrary text, unsafe values and oversized lists without silently truncating", () => {
  assert.deepEqual(parseDirectoryIds(" 02,2; 99\n33\t44, "), ["2", "99", "33", "44"]);
  for (const invalid of ["4 and 5", "1.5", "-6", "0", "1e10", "9007199254740992"]) {
    assert.throws(() => parseDirectoryIds(invalid), /числовые ID/);
  }
  assert.throws(() => parseDirectoryIds(Array.from({ length: 101 }, (_, i) => i + 1)), /100/);
});

test("a custom list only includes game-confirmed profiles and still applies the current invitation filters", async (t) => {
  const file = path.join(await temp(t), "players.json");
  const requested = [];
  const client = {
    players: { brief: async (id) => id === "7" ? { status: 404, ok: false }
      : ok({ userId: id === "5" ? 9 : id, nickname: "A", authority: Number(id) * 10 }) },
    friends: { achievementSummary: async (id) => {
      requested.push(id);
      return ok({ overview: { talentPointsTotal: Number(id) * 100 } });
    } },
  };
  const players = [4, 5, 6, 7, 8].map((userId) => ({ userId }));
  const result = await refreshPlayerFiles(client, players, { filePath: file, verifyProfiles: true });
  assert.deepEqual(result.verifiedIds, ["4", "6", "8"]);
  assert.deepEqual(requested, result.verifiedIds);
  assert.deepEqual(Object.keys(result.directory.players), result.verifiedIds);
  const options = { scope: "ids", ids: "4,6", sources: [], friendIds: new Set(["4"]), pageSize: 100 };
  const rows = asCollected(result.directory, options).uniqueIds.values;
  assert.deepEqual(rows.map((p) => [p.userId, p.isFriend]), [["6", false], ["4", true]]);
  assert.deepEqual(asCollected(result.directory, { ...options, minTalents: 500 }).uniqueIds.values.map((p) => p.userId), ["6"]);
  assert.equal(asCollected(result.directory, { ...options, ids: "" }).uniqueIds.total, 0);
});

test("roster sync retains loaded profiles on 429 and excludes self before saving", async (t) => {
  const file = path.join(await temp(t), "players.json");
  const client = { friends: { profiles: async (page) => page === 0
    ? ok([{ userId: 2, authority: 90, nickname: "A" }, { userId: 1 }]) : { status: 429, ok: false } } };
  await assert.rejects(collectPlayerDirectory(client, {
    sources: "friend-profiles", selfUserId: "1", enrichLimit: 0,
  }, file), /429/);
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(Object.keys(saved.players), ["2"]);
  assert.equal(saved.players["2"].nickname, "A");
  assert.equal(saved.players["2"].authority, 90);
});

test("ranking rotates guilds between scans and distinguishes guild ids from player ids", async (t) => {
  const filePath = path.join(await temp(t), "players.json");
  const calls = [];
  const client = {
    shodnyak: { top: async () => ok({ entries: [{ guildId: 34 }, { guildId: 22 }] }) },
    get: async (route) => {
      calls.push(route);
      return ok({ items: [{ userId: 200 + calls.length }] });
    },
  };
  const options = { sources: "shodnyak-top", enrichLimit: 0, maxGuilds: 1 };
  await collectPlayerDirectory(client, options, filePath);
  const result = await collectPlayerDirectory(client, options, filePath);
  assert.equal(result.statuses["shodnyak-top"].total, 1);
  assert.deepEqual(calls, ["/api/guild/34/members", "/api/guild/22/members"]);
  assert.deepEqual(asCollected(result.directory, options).uniqueIds.ids.sort(), ["201", "202"]);
});

test("invitation previews never sleep, and a business failure stops the write batch without recording success", async (t) => {
  const directory = await temp(t);
  const opts = { accountId: "12", directory, delayMs: 200, batch: { wait: assert.fail } };
  const targets = [{ userId: "2" }, { userId: "3" }];
  const client = { friends: { sendRequest: async () => ok({ data: { success: false } }) } };
  assert.equal((await runInviteBatch(client, targets, { ...opts, dryRun: true })).length, 2);
  const result = await runInviteBatch(client, targets, opts);
  assert.equal(result.length, 1);
  assert.equal(result[0].ok, false);
  assert.deepEqual(await fs.readdir(directory), []);
});

test("Harknut and TossDroj share their daily cap, while Fight and biceps remain independent", () => {
  const progress = service.normalizeInteractionProgress({});
  progress.completedByType.Harknut.push("2");
  progress.completedByType.TossDroj.push("3");
  const targets = [{ userId: "2", authority: 1 }, { userId: "3", authority: 2 }];
  const count = (type) => service.selectFriendInteractionTargets(targets, {}, "1", type, progress).targets.length;
  assert.deepEqual([count("Harknut"), count("TossDroj"), count("Fight"), count("UpgradeBiceps")], [0, 0, 2, 2]);
});

test("a page cap of 100 and a self profile do not inflate the roster or scan every page", async () => {
  const friends = Array.from({ length: 3465 }, (_, i) => ({ userId: String(i + 2), authority: 3465 - i }));
  const rows = [{ userId: "1", authority: 8000 }, ...friends];
  const pages = [];
  const client = { friends: {
    list: async () => ok(friends.map((row) => row.userId)),
    profiles: async (page) => { pages.push(page); return ok(rows.slice(page * 100, page * 100 + 100)); },
  } };
  const batch = { update() {} };
  const pager = await service.openFriendCleanupProfilePages(client, batch, 1000, "1");
  assert.equal(pager.friendsTotal, 3465);
  assert.deepEqual(pages, [0, 34]);
  pages.length = 0;
  const low = await service.loadFriendAuthorityProfiles(client, "1", batch, { type: "Fight", max: 10 });
  assert.equal(Math.min(...low.map((row) => row.authority)), 1);
  assert.deepEqual(pages, [0, 34]);
  pages.length = 0;
  const high = await service.loadFriendAuthorityProfiles(client, "1", batch, { type: "UpgradeBiceps", max: 10 });
  assert.equal(high[0].userId, "2");
  assert.deepEqual(pages, [0]);
});

test("reviews only apply the selected action to the original player and reject stale accounts and invalid caps", () => {
  const approved = [{ userId: "2", action: "accept" }, { userId: "4", action: "decline" }];
  const rows = [{ userId: 2, action: "decline" }, { userId: 3, action: "accept" }, { userId: 4, action: "decline" }];
  assert.deepEqual(service.restrictFriendPlan(rows, approved, (row) => row.action, (row) => row.userId), rows.slice(2));
  assert.throws(() => service.checkFriendAccount({ expectedAccountId: "1" }, "2"));
  for (const max of ["oops", "1.5", 0, -1]) assert.throws(() => service.checkFriendAccount({ max }, "2"));
});

test("first list sets an account baseline, additions survive reopening and are cleared on leaving", async t => {
  const { trackFriendAdditions } = require("../lib/friend-roster");
  const dir = await temp(t);
  const stamp = Date.now();
  const update = (account, ids, diff) => trackFriendAdditions(dir, account, new Set(ids.split(",")), stamp + diff);
  assert.deepEqual(await update("7", "1,2", -10), {});
  assert.deepEqual(await update("7", "2,1", -8), {});
  assert.deepEqual(await update("7", "2,3", -6), { "3": stamp - 6 });
  assert.deepEqual(await update("7", "2,3", -4), { "3": stamp - 6 });
  assert.deepEqual(await update("8", "2,3", -3), {});
  assert.deepEqual(await update("7", "2", -2), {});
  assert.deepEqual(await update("7", "2,3", -1), { "3": stamp - 1 });
  assert.deepEqual(await update("7", "1", -9), { "3": stamp - 1 });
});

test("UI catalogue distinguishes relationship, discovery date and partial battle damage without per-boss statistics", () => {
  const directory = emptyDirectory();
  const old = new Date(Date.now() - 9 * 86400000).toISOString();
  for (const id of ["1","2","3","4","5","6"]) mergePlayer(directory,
    { userId: id, talentPointsTotal: 10, bossWins: { 1: 2 } }, "personal-file", id === "1" || id === "6" ? old : now);
  const opts = {
    compact: true, friendIds: new Set(["1","2"]), incomingIds: new Set(["3"]), fullIds: new Set(["5"]),
    additions: { 1: Date.now() - 60, 2: Date.parse(old) },
    contributions: new Map([["1",{ damage: 22, battles: 1 }],["2",{ damage: 16, battles: 3 }]]),
    weekly: new Map([["2",{weeklyDamage: 80}]]),
  };
  const rows = (scope, extra) => asCollected(directory, { ...opts, scope, ...extra }).uniqueIds.values;
  const ids = (scope, extra) => rows(scope, extra).map(r => r.userId);
  assert.deepEqual(ids("friends", {subset:"added"}), ["1"]);
  assert.deepEqual(ids("new", {subset:"fresh"}), ["4"]);
  assert.deepEqual(ids("all", {sources:["prison-tops"],maxAgeDays:1}).sort(), ["1","2","3","4","5","6"]);
  assert.deepEqual(ids("friends", {sort:"damage"}), ["2","1"]);
  assert.deepEqual(ids("friends", {sort:"damage",subset:"battles"}), ["1","2"]);
  const [friend] = rows("friends",{subset:"added"});
  assert.equal(friend.isNewFriend, true);
  assert.equal(friend.isNewPlayer, false);
  assert.equal(friend.weeklyDamage, null);
  assert.doesNotMatch(JSON.stringify(friend), /wins|winHistory/i);
  assert.equal(rows("all").find(row=>row.userId === "5").friendsFull, true);
});

test("cleanup coverage counts only friends with verified totals, including zero, independently of the visible page", () => {
  const roster = { friendIds: new Set(["5", "6", "7", "8"]), incoming: new Map(), outgoing: new Map() };
  const top = new Map([
    ["5", { weeklyDamage: 45 }], ["6", { weeklyDamage: 0 }], ["7", { weeklyDamage: null }],
    ["10", { weeklyDamage: 3 }],
  ]);
  const summary = summarizeRoster(roster, top, {});
  assert.equal(summary.friendsInTop, 2);
  assert.equal(summary.friendsTotal, 4);
  assert.deepEqual(summary.friendWeeklyTotals, [0, 45]);
  assert.deepEqual(summarizeRoster(roster, new Map(), {}).friendWeeklyTotals, []);
  assert.equal(summarizeRoster(roster, null, {}).friendWeeklyTotals, null);
});

test("incoming request timestamps and per-hit weapons sort before paging, without turning into damage history", async () => {
  const base = [
    { userId: 7, createdAt: "2026-12-24T02:10:01.1234567Z", weaponDamage: { poison: 500, gunshot: 80, knife: 30, unexpected: 90000 } },
    { userId: 4, createdAt: "2026-12-24T02:11:01.123Z", WeaponDamage: { Knife: 600, Gunshot: -1, Poison: null } },
    { userId: 6, createdAt: "not a date", weaponDamage: { poison: "unknown", knife: false } },
    { userId: 8, createdAt: "2026-12-24T02:13:01Z", weaponDamage: { poison: 0 } },
  ].map((item) => ({ ...item, isIncoming: true }));
  const rows = [...base, { userId: 9, isIncoming: false, weaponDamage: { poison: 900 } }];
  const client = { friends: { list: async () => ok([]), requests: async ({ page }) => ok(page ? [] : rows) } };
  const roster = await readRelationships(client, "1");
  const directory = emptyDirectory();
  for (const row of rows) mergePlayer(directory, row, "incoming-requests", now);
  const weekly = new Map([["4", { weeklyDamage: 98000 }]]);
  const options = { ...relationshipFilters(roster, {}), weekly, requestRows: roster.incoming, compact: true };
  const summary = summarizeRoster(roster, weekly, {});
  assert.equal(summary.incomingWithWeapons, 3);
  assert.equal(summary.incomingRanked, 1);
  assert.equal(roster.outgoing.get("9").weaponDamage, undefined);
  const list = (sort, extra) => asCollected(directory, { ...options, scope: "incoming", sort, ...extra }).uniqueIds.values;
  const byHit = list("weapon");
  assert.deepEqual(byHit.map((p) => p.userId), ["4", "7", "8", "6"]);
  assert.deepEqual(list("weapon", { order: "asc" }).map((p) => p.userId), ["8", "7", "4", "6"]);
  assert.deepEqual(list("requested").map((p) => p.userId), ["8", "4", "7", "6"]);
  assert.deepEqual(list("weapon", { pageSize: 1, page: 1 })[0].weaponDamage, { poison: 500, gunshot: 80, knife: 30 });
  assert.equal(byHit[1].requestCreatedAt, "2026-12-24T02:10:01.123Z");
  assert.deepEqual(byHit[0].weaponDamage, { knife: 600 });
  assert.equal(byHit[0].weeklyDamage, 98000);
  assert.equal(byHit[1].weeklyDamage, null);
  assert.equal(byHit[2].battleDamage, null);
  assert.equal(byHit[3].weaponDamage, null);
  assert.equal(byHit[3].requestCreatedAt, null);
  assert.equal(list("weapon", { subset: "top" }).length, 1);
  assert.ok(list("weapon", { scope: "all" }).every((p) => !p.weaponDamage && !p.requestCreatedAt));
  assert.doesNotMatch(JSON.stringify(directory), /weaponDamage|requestCreatedAt/);
});
