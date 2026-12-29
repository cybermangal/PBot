const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { emptyDirectory, mergePlayer, asCollected, saveObservations, importPlayerArchive, collectPlayerDirectory,
  createDirectoryBrowser, overlayDirectoryPlayer } = require("../lib/player-directory");

test("cached pages isolate account overlays and pick up the next saved directory", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-browse-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "players.json");
  const read = createDirectoryBrowser(file);
  assert.equal(Object.keys((await read()).players).length, 0);
  const row = { player: { userId: "101", authority: 100 }, source: "friends", at: "2026-11-20T13:00:00Z" };
  await saveObservations([row], file);
  const [a, b] = await Promise.all([read(), read()]);
  overlayDirectoryPlayer(a, { userId: "101", authority: 200 }, "incoming-requests", "2026-11-21T13:00:00Z");
  overlayDirectoryPlayer(a, { userId: "102", authority: 200 }, "outgoing-requests", "2026-11-21T13:00:00Z");
  assert.equal(a.players["101"].authority, 200);
  assert.equal(a.players["102"].firstSeenAt, null);
  assert.deepEqual(b.players["101"].sources, ["friends"]);
  assert.equal(b.players["101"].metrics.authority.value, 100);
  assert.equal((await read()).players["102"], undefined);
  await saveObservations([{ ...row, player: { userId: "105", nickname: "C" } }], file);
  assert.equal((await read()).players["105"].nickname, "C");
});

test("allowlisted stats retain individual freshness; stale imports and missing data cannot overwrite them", () => {
  const directory = emptyDirectory();
  mergePlayer(directory, { userId: "8100000000000001", nickname: "Player", authority: 10, talentPointsTotal: 77, initData: "secret", token: "secret" }, "summary", "2026-10-01T12:00:00Z");
  mergePlayer(directory, { userId: "8100000000000001", authority: 500 }, "friends", "2026-10-01T14:00:00Z");
  mergePlayer(directory, { userId: "8100000000000001", nickname: "Old", authority: 5, talentPointsTotal: 2 }, "archive", "2026-03-01T12:00:00Z");
  const p = directory.players["8100000000000001"];
  assert.equal(p.authority, 500);
  assert.equal(p.talentPointsTotal, 77);
  assert.equal(p.nickname, "Player");
  assert.equal(p.metrics.talentPointsTotal.observedAt, "2026-10-01T12:00:00Z");
  assert.equal(JSON.stringify(directory).includes("secret"), false);
});

test("catalog filters current friend relationships per account and excludes unknown talents from thresholds", () => {
  const d = emptyDirectory();
  for (const player of [{ userId: "1", authority: 10, talentPointsTotal: 20 }, { userId: "2", authority: 100 }, { userId: "3", authority: 100, talentPointsTotal: 90 }]) mergePlayer(d, player, "friends", "2026-10-01T14:00:00Z");
  assert.deepEqual(asCollected(d, { friendIds: new Set(["1"]) }).uniqueIds.ids.sort(), ["2", "3"]);
  assert.deepEqual(asCollected(d, { friendIds: new Set(["1"]), scope: "friends" }).uniqueIds.ids, ["1"]);
  assert.deepEqual(asCollected(d, { scope: "all", minTalents: 50 }).uniqueIds.ids, ["3"]);
  assert.deepEqual(asCollected(d, { selfUserId: "3", minAuthority: 50 }).uniqueIds.ids, ["2"]);
});

test("concurrent instances merge rather than overwrite; archive import preserves player identity", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-directory-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, "directory.json");
  await Promise.all(["1", "2"].map((userId) => saveObservations([{ player: { userId, authority: 10 }, source: "friends", at: "2026-10-01T14:00:00Z" }], target)));
  assert.equal(Object.keys(JSON.parse(await fs.readFile(target, "utf8")).players).length, 2);
  const archive = path.join(root, "archive"); await fs.mkdir(archive);
  await fs.writeFile(path.join(archive, "snapshot.json"), JSON.stringify({ generatedAt: "2026-03-01T00:00:00Z", leaderboard: { rows: [{ userId: "3", nickname: "Old", damage: 999 }] } }));
  await importPlayerArchive([archive], target);
  const d = JSON.parse(await fs.readFile(target, "utf8"));
  assert.equal(d.players["3"].nickname, "Old");
  assert.equal(d.players["3"].weeklyDamage, undefined);
  assert.equal(d.imports.archive.players, 1);
});

test("list enrichment paginates capped friends and requests and retains healthy sources after one fails", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-collect-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ok = (data) => Promise.resolve({ ok: true, status: 200, data });
  const client = {
    friends: {
      top100: () => ok([{ userId: 1, authority: 900 }]),
      profiles: (page) => ok(page === 0 ? [{ userId: 2, authority: 20 }, { userId: 3, authority: 30 }] : page === 1 ? [{ userId: 4, authority: 40 }] : []),
      requests: ({ page }) => ok(page === 0 ? [{ fromUserId: 5 }, { fromUserId: 6 }] : page === 1 ? [{ fromUserId: 7 }] : []),
      achievementSummary: () => ok({ success: true, data: { overview: { talentPointsTotal: 70, bossWins: { 1: 3 } } } }),
    },
    weekly: { top: () => { throw new Error("unavailable"); }, achievements: () => ok({ top: [{ userId: 8 }] }), overview: () => ok({}) },
    prisons: { topsAll: () => ok({}) }, bosses: { bootstrap: () => ok({}) },
    guild: { status: () => ok({}) },
    get: (endpoint) => ok(endpoint.endsWith("recruitment/list") ? [{ guildId: 99 }] : endpoint.endsWith("/members") ? [{ userId: 9 }] : {}),
  };
  const { directory, statuses } = await collectPlayerDirectory(client, { enrichLimit: 1 }, path.join(root, "directory.json"));
  assert.equal(statuses["weekly-damage"].ok, false);
  assert.equal(statuses["weekly-achievements"].ok, true);
  assert.equal(statuses["friend-profiles"].total, 3);
  assert.equal(statuses["incoming-requests"].total, 3);
  assert.equal(Object.keys(directory.players).length, 9);
  assert.equal(directory.players[1].authority, 900);
  assert.equal(directory.players[1].talentPointsTotal, 70);
  assert.equal(directory.players[9].guildId, 99);
});

test("candidate selection respects sources, search, freshness and already sent invitations", () => {
  const d = emptyDirectory();
  const now = new Date().toISOString();
  mergePlayer(d, { userId: "1", nickname: "Alpha" }, "weekly-damage", now);
  mergePlayer(d, { userId: "2", nickname: "Bravo" }, "guild:50", now);
  mergePlayer(d, { userId: "3", nickname: "Old" }, "historical-archive", "2020-01-01T00:00:00Z");
  assert.deepEqual(asCollected(d, { sources: ["weekly-damage"] }).uniqueIds.ids, ["1"]);
  assert.deepEqual(asCollected(d, { sources: ["guild-members"], search: "brav" }).uniqueIds.ids, ["2"]);
  assert.equal(asCollected(d, { sources: [] }).uniqueIds.total, 0);
  assert.equal(asCollected(d, { maxAgeDays: 30 }).uniqueIds.total, 2);
  assert.equal(asCollected(d, { sentIds: new Set(["1"]) }).skippedSent, 1);
  assert.equal(asCollected(d, { scope: "all", sentIds: new Set(["1"]) }).uniqueIds.values.find((row) => row.userId === "1").inviteSent, true);
  assert.equal(d.players["1"].sourceSeenAt["weekly-damage"], now);
});

test("selecting only the damage top does not crawl friends, guilds or events", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-source-filter-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const client = { weekly: { top: async (limit) => {
    assert.equal(limit, 7);
    return { ok: true, data: { top: [{ userId: "1", damage: 100 }] } };
  } } };
  const result = await collectPlayerDirectory(client, { sources: ["weekly-damage"], limit: 7, enrichLimit: 0 }, path.join(root, "directory.json"));
  assert.deepEqual(Object.keys(result.statuses), ["weekly-damage"]);
  assert.deepEqual(Object.keys(result.directory.players), ["1"]);
});

test("friend subsets and sort direction work before paging, with real zeroes separate from missing data", () => {
  const d = emptyDirectory();
  for (const [userId, authority, talentPointsTotal, nickname] of [["1", null, 12, "Фёдор"], ["2", 0, 0, "Рома"], ["3", 1100, null, "Олег"]]) {
    mergePlayer(d, { userId, authority, talentPointsTotal, nickname }, "friend-profiles", new Date().toISOString());
  }
  const opts = { scope: "friends", friendIds: new Set(["1", "2", "3"]), sort: "authority" };
  const ids = (options) => asCollected(d, { ...opts, ...options }).uniqueIds.values.map(row => row.userId);
  assert.deepEqual(ids({}), ["3", "2", "1"]);
  assert.deepEqual(ids({ order: "asc" }), ["2", "3", "1"]);
  assert.deepEqual(ids({ order: "asc", pageSize: 1 }), ["2"]);
  assert.deepEqual(ids({ search: "ФЕДОР" }), ["1"]);
  assert.deepEqual(ids({ search: "ID 2" }), ["2"]);
  assert.deepEqual(ids({ search: "№3" }), ["3"]);
  assert.deepEqual(ids({ subset: "noTalents" }), ["3"]);
  assert.deepEqual(ids({ subset: "top", weekly: new Map([["2", { weeklyDamage: 0 }]]) }), ["2"]);
  const sent = { scope: "sent", sentIds: new Set(["2", "3"]), outgoingIds: new Set(["2"]), friendIds: new Set() };
  assert.deepEqual(ids({ ...sent, subset: "pending" }), ["2"]);
  assert.deepEqual(ids({ ...sent, subset: "archive" }), ["3"]);
});

test("old discoveries and established friends are separate from the recent filters", () => {
  const d = emptyDirectory(), now = Date.now(), old = new Date(now - 8 * 86400000).toISOString();
  for (const id of ["1", "2", "3", "4", "5"]) mergePlayer(d, { userId: id }, "friend-profiles",
    ["2", "3"].includes(id) ? old : new Date(now).toISOString());
  d.players["5"].firstSeenAt = null;
  const friendIds = new Set(["1", "2"]);
  const ids = (scope, subset) => asCollected(d, { scope, subset, friendIds, additions: { 2: now } }).uniqueIds.ids;
  assert.deepEqual(ids("friends", "added"), ["2"]);
  assert.deepEqual(ids("friends", "existing"), ["1"]);
  assert.deepEqual(ids("new", "fresh"), ["4"]);
  assert.deepEqual(ids("new", "earlier"), ["3"]);
});

test("repeat scans merge canonical IDs across sources, preserve old fields and enrich new players only", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-repeat-lists-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "players.json");
  const at = "2021-10-19T13:00:00Z";
  await saveObservations([
    { player: { userId: 1, nickname: "Один", talentPointsTotal: 7 }, at, source: "historical-archive" },
    { player: { userId: 4, nickname: "Четыре" }, at, source: "historical-archive" },
  ], file);
  const lookups = [];
  const ok = data => ({ ok: true, status: 200, data });
  const api = {
    friends: {
      top100: () => ok([{ userId: "001", authority: 90 }, { userId: 2, authority: 80 },
        { userId: 3, nickname: "Три", authority: 70 }, { userId: 4, authority: 60 }]),
      achievementSummary(id) {
        lookups.push(id);
        return ok({ overview: { userId: id, talentPointsTotal: 10 } });
      },
    },
    weekly: { top: () => ok({ top: [
      { userId: " 1 ", nickname: "", damage: 100 }, { userId: "02", nickname: "Два", talentPointsTotal: 0 },
      { userId: 3, damage: 300 }, { userId: "4", nickname: "ID 4" }, { userId: 5 }, { userId: 0 },
    ] }) },
  };
  const options = { sources: ["weekly-damage", "authority-top"], selfUserId: "5", enrichLimit: 80 };
  const first = await collectPlayerDirectory(api, options, file);
  assert.deepEqual(first.changes, { added: 2, updated: 2, unchanged: 0 });
  assert.deepEqual(lookups, ["3"]);
  const second = await collectPlayerDirectory(api, options, file);
  assert.deepEqual(second.changes, { added: 0, updated: 0, unchanged: 4 });
  assert.deepEqual(lookups, ["3"]);
  const players = second.directory.players;
  assert.deepEqual(Object.keys(players), ["1", "2", "3", "4"]);
  assert.equal(players[1].firstSeenAt, at);
  assert.equal(players[1].nickname, "Один");
  assert.equal(players[1].authority, 90);
  assert.equal(players[1].talentPointsTotal, 7);
  assert.equal(players[2].talentPointsTotal, 0);
  assert.equal(players[2].authority, 80);
  assert.equal(players[3].talentPointsTotal, 10);
  assert.equal(players[4].nickname, "Четыре");
});

test("invitation pool accounts for every ID once before applying explicit filters and paging", () => {
  const d = emptyDirectory();
  for (let i = 1; i <= 105; i++) mergePlayer(d, { userId: i, authority: i }, "historical-archive", "2019-01-03T00:00:00Z");
  const opts = { selfUserId: "1", friendIds: new Set(["2"]), incomingIds: new Set(["2", "3"]),
    sentIds: new Set(["3", "4"]), outgoingIds: new Set(["3", "4"]),
    fullIds: new Set(["2", "4", "5"]), scope: "new", compact: true, pageSize: 50 };
  const visible = asCollected(d, opts);
  assert.equal(visible.catalogTotal, 104);
  assert.equal(visible.available, 100);
  assert.equal(visible.uniqueIds.total, 100);
  assert.equal(visible.uniqueIds.values.length, 50);
  assert.deepEqual([visible.skippedFull, visible.skippedExisting, visible.skippedIncoming, visible.skippedSent], [1,1,1,1]);
  assert.equal(visible.skippedOutgoing, 1);
  const pastInvite = asCollected(d, { ...opts, outgoingIds: new Set(), sentIds: new Set(["3", "4", "6"]) });
  assert.equal(pastInvite.skippedOutgoing, 0);
  assert.equal(pastInvite.skippedSent - pastInvite.skippedOutgoing, 2);
  assert.equal(pastInvite.available + pastInvite.skippedExisting + pastInvite.skippedIncoming
    + pastInvite.skippedSent + pastInvite.skippedFull, pastInvite.catalogTotal);
  const filtered = asCollected(d, { ...opts, maxAgeDays: 30 });
  assert.equal(filtered.uniqueIds.total, 0);
  assert.equal(filtered.available, 100);
  assert.equal(asCollected(d, { ...opts, minAuthority: 90 }).uniqueIds.total, 16);
  assert.equal(asCollected(d, opts, { talentTargets: true }).length, 100);
});

test("the escape leaderboard refreshes the same IDs without storing photos or looking up old profiles", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-pobeg-top-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "players.json");
  const old = { player: { userId: 7, nickname: "Было", authority: 500, talentPointsTotal: 0 },
    at: "2021-12-01T10:00:00Z", source: "historical-archive" };
  await saveObservations([old], file);
  const api = { pobeg: { top: async () => ({ ok: true, data: { top: [
    { userId: 5, nickname: "Я" }, { userId: "007", nickname: "Стало", photoUrl: "private" },
    { userId: 7, nickname: "" }, { userId: 9, nickname: "Новый", bestKm: 110 },
  ] } }) } };
  const options = { sources: ["pobeg-top"], selfUserId: "5" };
  const a = await collectPlayerDirectory(api, options, file);
  assert.deepEqual(a.changes, { added: 1, updated: 1, unchanged: 0 });
  assert.equal(a.directory.players[7].nickname, "Стало");
  assert.equal(a.directory.players[7].talentPointsTotal, 0);
  assert.equal(a.directory.players[7].authority, 500);
  assert.equal(a.directory.players[7].firstSeenAt, old.at);
  const b = await collectPlayerDirectory(api, options, file);
  assert.deepEqual(b.changes, { added: 0, updated: 0, unchanged: 2 });
  assert.deepEqual(Object.keys(b.directory.players), ["7", "9"]);
  assert.doesNotMatch(JSON.stringify(b.directory), /photoUrl|private|bestKm/);
});
