const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createRosterReader } = require("../lib/friend-roster");
const {
  emptyDirectory, createDirectoryBrowser, saveObservations, mergePlayer, rememberRosterTalents,
  asCollected, readTalentBatch, refreshPlayerFiles, openPersonalFiles,
} = require("../lib/player-directory");
const { friendCounter } = require("../lib/friends-maintenance");

const ok = data => ({ ok: true, status: 200, data });
const now = new Date().toISOString();
async function tempFile(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-talents-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, "players.json");
}

test("viewing a roster preserves public talent snapshots across membership changes without exposing request metadata", async t => {
  const file = await tempFile(t);
  const read = createDirectoryBrowser(file);
  const roster = createRosterReader(30_000, null, (view, at) => rememberRosterTalents(view, at, read, file));
  const createdAt = new Date(Date.now() - 3_600_000).toISOString();
  let players = [{ userId: 7, profile: { talentsCount: 800, nickname: "N" } }, 8, 9];
  let requests = [
    { userId: 2, isIncoming: true, talentsCount: 400, nickname: "A", createdAt, weaponDamage: { knife: 77 } },
    { userId: 3, isIncoming: false, talentsCount: 0 },
    { userId: 4, isIncoming: true },
    { userId: 9, isIncoming: true, talentsCount: "300" },
  ];
  const client = {
    friends: { list: async () => ok(players), requests: async ({ page }) => ok(page ? [] : requests) },
    weekly: { top: async () => ok([]) },
  };
  const initial = await roster.read(client, "1");
  assert.equal(initial.incoming.has("9"), false);
  assert.equal(initial.incoming.has("2"), true);
  requests = [];
  players = [2, 3, 4, 7, 8, 9];
  const next = await roster.read(client, "1", true);
  const directory = await read();
  const values = asCollected(directory, { scope: "friends", friendIds: next.friendIds }).uniqueIds.values;
  assert.deepEqual(values.map(row => [row.userId, row.talentPointsTotal]), [["7", 800], ["2", 400], ["9", 300], ["3", 0]]);
  assert.equal(directory.players["2"].metrics.talentPointsTotal.observedAt, createdAt);
  assert.doesNotMatch(JSON.stringify(directory), /isIncoming|weaponDamage|isPending|requestCreatedAt|photoUrl/);
  const files = await openPersonalFiles(client, { directory, filePath: null });
  assert.equal(await files.get("2"), 400);
  assert.equal(files.stats.requested, 0);
});

test("an older request cannot replace a newer personal file or make old totals fresh", () => {
  const directory = emptyDirectory();
  const before = "2024-01-02T00:00:00.000Z";
  const after = "2024-01-03T00:00:00.000Z";
  const userId = "22";
  mergePlayer(directory, { userId, talentPointsTotal: 901 }, "personal-file", after);
  for (const requestCreatedAt of [before, null, undefined, "incorrect"]) {
    mergePlayer(directory, { userId, talentsCount: 899, requestCreatedAt }, "incoming-requests", now);
  }
  mergePlayer(directory, { userId, authority: 90 }, "friend-profiles", now);
  assert.equal(directory.players[userId].talentPointsTotal, 901);
  assert.equal(directory.players[userId].metrics.talentPointsTotal.observedAt, after);
  mergePlayer(directory, { userId, talentsCount: 911, requestCreatedAt: now }, "incoming-requests", now);
  assert.equal(directory.players[userId].talentPointsTotal, 911);
});

test("zero and missing talent counts are different, invitation filters can include unknown profiles explicitly", () => {
  const dir = emptyDirectory();
  for (const [i, value] of [0, "50", null, 51, undefined, 49].entries()) {
    mergePlayer(dir, { userId: String(i + 1), talentsCount: value, authority: i * 10 }, "friend-profiles", now);
  }
  const get = options => asCollected(dir, { scope: "new", ...options }).uniqueIds;
  assert.equal(get({ minTalents: 0 }).total, 6);
  assert.equal(get({}).missingTalents, 2);
  assert.deepEqual(get({ minTalents: 50 }).ids, ["4", "2"]);
  assert.deepEqual(get({ minTalents: 50, includeUnknownTalents: "false" }).ids, ["4", "2"]);
  assert.deepEqual(get({ minTalents: 50, includeUnknownTalents: "true" }).ids, ["4", "2", "5", "3"]);
  assert.deepEqual(get({ minTalents: 999, subset: "noTalents", minAuthority: 21 }).ids, ["5"]);
  assert.deepEqual(get({ subset: "noTalents", incomingIds: new Set(["3"]), sentIds: new Set(["5"]) }).ids, []);
  for (const value of ["", " ", false, true, [], null, 2.5, Infinity, -1, "2kids"]) assert.equal(friendCounter(value), null);
  assert.equal(friendCounter(0), 0);
});

test("missing talent job snapshots the active filters on every page, without exporting other records", () => {
  const dir = emptyDirectory();
  const friendIds = new Set();
  for (let i = 1; i <= 5001; i++) {
    friendIds.add(String(i));
    mergePlayer(dir, { userId: i, nickname: i % 2 ? "Герой" : "Друг", authority: i,
      talentsCount: i % 3 ? null : 0 }, "friend-profiles", now);
  }
  const opts = { scope: "friends", friendIds, selfUserId: "5001", page: 2, pageSize: 50, minAuthority: 1000,
    search: "герой", sort: "authority", order: "asc" };
  const page = asCollected(dir, opts);
  const ids = asCollected(dir, opts, { talentTargets: true });
  assert.equal(page.uniqueIds.values.length, 50);
  assert.equal(ids.length, page.uniqueIds.missingTalents);
  assert.ok(ids.length > 1000);
  assert.deepEqual(ids, [...friendIds].filter(id => id >= 1000 && id < 5001 && id % 2 && id % 3));
  assert.deepEqual(asCollected(dir, { scope: "ids", ids: "2,3,4,5", sort: "authority" },
    { talentTargets: true }), ["5", "4", "2"]);
});

test("checking pasted IDs requires only the correct profile, and keeps any already known total", async t => {
  const filePath = await tempFile(t);
  const directory = await saveObservations([{ source: "incoming-requests", player: { userId: 2, talentsCount: 123 }, at: now }], filePath);
  const client = {
    players: { brief: async id => id === "4" ? { ok: false, status: 404 }
      : ok({ userId: id === "5" ? 9 : id, authority: +id, nickname: "A", ...(id === "6" ? { talentsCount: 654 } : {}) }) },
    friends: { achievementSummary: () => { throw new Error("No personal files for ID verification"); } },
  };
  const result = await refreshPlayerFiles(client, [2, 3, 4, 5, 6].map(userId => ({ userId })), {
    filePath, directory, verifyProfiles: true, profilesOnly: true,
  });
  assert.deepEqual(result.verifiedIds, ["2", "3", "6"]);
  assert.equal(result.requested, 0);
  assert.equal(result.directory.players["2"].talentPointsTotal, 123);
  assert.equal(result.directory.players["6"].talentPointsTotal, 654);
  assert.equal(result.directory.players["3"].talentPointsTotal, undefined);
});

test("a talent batch crosses 100, skips duplicates, zeroes and known results and never calls player brief", async t => {
  const filePath = await tempFile(t);
  const read = createDirectoryBrowser(filePath);
  const directory = await saveObservations([{ player: { userId: 1, talentPointsTotal: 0 },
    source: "personal-file", at: "2020-01-01T00:00:00Z" }], filePath);
  const calls = [];
  let active = 0, peak = 0, checkpoint;
  const client = { friends: { achievementSummary: async (id, opts) => {
    calls.push(id);
    peak = Math.max(peak, ++active);
    if (id === "102") checkpoint = Object.keys((await read()).players).length;
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return ok({ overview: { talentPointsTotal: +id, userId: id, ignored: "do not persist" } });
  } } };
  const ids = [...Array.from({ length: 205 }, (_, i) => String(i + 1)), 4, 5];
  const preview = await readTalentBatch(client, ids, { directory, filePath, dryRun: true });
  assert.equal(preview.total, 204);
  assert.equal(calls.length, 0);
  const result = await readTalentBatch(client, ids, { directory, filePath, reportTotals: true });
  assert.equal(result.total, 204);
  assert.equal(result.completed, 204);
  assert.equal(result.skippedKnown, 1);
  assert.equal(Object.keys(result.knownTalents).length, 205);
  assert.equal(result.knownTalents["1"], 0);
  assert.equal(result.refreshed, 204);
  assert.equal(checkpoint, 101);
  assert.equal(calls.length, 204);
  assert.equal(peak, 4);
  assert.equal(calls.includes("1"), false);
  assert.doesNotMatch(JSON.stringify(await read()), /do not persist/);
  const skip = await readTalentBatch(client, ids, { filePath });
  assert.equal(skip.requested, 0);
  await readTalentBatch(client, ["1"], { filePath, force: true });
  assert.equal((await read()).players["1"].talentPointsTotal, 1);
});

test("stopping an in-flight batch saves successes and the next read takes just the remaining IDs", async t => {
  const filePath = await tempFile(t);
  const ids = Array.from({ length: 125 }, (_, i) => String(i + 1));
  let cancelled = false;
  const client = { friends: { achievementSummary: async id => {
    if (+id === 103) cancelled = true;
    return ok({ overview: { talentPointsTotal: +id } });
  } } };
  const done = [];
  const batch = { update() {}, isCancelled: () => cancelled, completeTarget(id) { done.push(id); }, setPlan() {} };
  const result = await readTalentBatch(client, ids, { filePath, batch });
  assert.ok(result.completed >= 103 && result.completed <= 104);
  assert.equal(result.completed, done.length);
  assert.equal(result.refreshed, done.length);
  const resumed = await readTalentBatch(client, ids, { filePath });
  assert.equal(resumed.requested, ids.length - result.completed);
  assert.equal(resumed.catalogTotal, ids.length);
});

test("rate limit and auth stop scheduling new groups, successes survive and invalid totals stay missing", async t => {
  for (const status of [401, 403, 429, 503]) {
    const filePath = await tempFile(t);
    const calls = [];
    const client = { friends: { achievementSummary: async id => {
      calls.push(id);
      if (id === "2") return { status, ok: false };
      if (id === "3") return ok({ overview: { talentPointsTotal: false } });
      if (id === "4") return ok({ overview: { talentPointsTotal: 1, userId: "40" } });
      await new Promise(resolve => setImmediate(resolve));
      return ok({ overview: { talentPointsTotal: 0 } });
    } } };
    await assert.rejects(readTalentBatch(client, [1, 2, 3, 4, 5, 6], { filePath }), new RegExp(String(status)));
    assert.deepEqual(calls, ["1", "2", "3", "4"]);
    const stored = JSON.parse(await fs.readFile(filePath, "utf8"));
    assert.deepEqual(Object.keys(stored.players), ["1"]);
    assert.equal(stored.players["1"].talentPointsTotal, 0);
  }
});

test("offline batches stop even without an HTTP status, single unavailable profiles do not block later reads", async t => {
  const filePath = await tempFile(t);
  const client = { friends: { achievementSummary: async id => {
    if (id === "1") return { status: 404, ok: false };
    if (id === "2") throw new Error("network");
    return ok({ overview: { talentPointsTotal: +id } });
  } } };
  await assert.rejects(readTalentBatch(client, [1, 2, 3, 4, 5], { filePath }), /Связь с игрой/);
  const saved = await createDirectoryBrowser(filePath)();
  assert.deepEqual(Object.keys(saved.players), ["3", "4"]);
  const other = await readTalentBatch(client, [1, 3, 4, 5], { filePath });
  assert.equal(other.refreshed, 1);
  assert.equal(other.unavailable, 1);
  assert.equal(other.skippedKnown, 2);
});
