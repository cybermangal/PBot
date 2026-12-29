const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  emptyDirectory, mergePlayer, saveObservations, asCollected, createDirectoryBrowser,
  readProfileBatch, refreshPlayerFiles,
} = require("../lib/player-directory");

const day = 86_400_000;
const ago = days => new Date(Date.now() - days * day).toISOString();
const view = (userId, days, extra = {}) => ({ userId, beardPhase: 5, beardStartTime: ago(days), ...extra });
const ok = data => ({ ok: true, status: 200, data });
const progress = () => ({ setPlan() {}, update() {}, wait() {}, completeTarget() {} });
const opts = { compact: true, scope: "all", sort: "beard" };
async function localFile(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-friend-beard-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, "players.json");
}

test("the column uses complete 24-hour periods from the full view, sorts before pagination and keeps unknowns last", () => {
  const dir = emptyDirectory();
  mergePlayer(dir, view(1, 215.25), "player-view", ago(2));
  mergePlayer(dir, view(2, 18.9), "player-view", ago(0));
  mergePlayer(dir, view(3, 0.1, { beardPhase: 0 }), "player-view", ago(0));
  mergePlayer(dir, { userId: 4, beardPhase: 5 }, "player-view", ago(0));
  mergePlayer(dir, { userId: 5, beardPhase: 0, beardStartTime: null }, "player-view", ago(0));
  mergePlayer(dir, view(6, 125, { achievements: { beard_days_60: 60 } }), "personal-file", ago(0));
  const rows = asCollected(dir, opts).uniqueIds;
  assert.equal(rows.missingBeards, 2);
  assert.equal(rows.staleBeards, 1);
  assert.deepEqual(rows.values.map(p => p.beardDays), [215, 18, 0, null, null, null]);
  assert.equal(rows.values[0].beardDaysAtCheck, 213);
  assert.equal(rows.values[4].beard.startedAt, null);
  assert.equal(rows.values[5].beard, undefined);
  const asc = asCollected(dir, { ...opts, order: "asc" }).uniqueIds;
  assert.deepEqual(asc.values.map(p => p.beardDays), [0, 18, 215, null, null, null]);
  const page = { ...opts, page: 1, pageSize: 1 };
  assert.equal(asCollected(dir, page).uniqueIds.values[0].beardDays, 18);
  assert.deepEqual(asCollected(dir, page, { beardOnly: true }), ["4", "6"]);
  assert.deepEqual(asCollected(dir, page, { beardOnly: true, refreshStale: true }), ["1", "4", "6"]);
  assert.deepEqual(asCollected(dir, { ...opts, subset: "noBeard" }).uniqueIds.ids, ["4", "6"]);
});

test("a later shave resets growth, a missing or invalid date and an older reply do not overwrite a known start", () => {
  const dir = emptyDirectory();
  const observe = (row, age) => mergePlayer(dir, row, "player-view", ago(age));
  observe(view(1, 100), 4);
  observe(view(1, 0.25, { beardPhase: 0 }), 0.1);
  const updated = dir.players[1].beard;
  assert.equal(asCollected(dir, opts).uniqueIds.values[0].beardDays, 0);
  observe(view(1, 333), 1);
  for (const beardStartTime of [undefined, false, "unknown", ago(-1), "1970-01-01T00:00:00Z"]) {
    observe({ userId: 1, beardPhase: 0, beardStartTime }, 0);
  }
  assert.deepEqual(dir.players[1].beard, updated);
  observe({ userId: 1, beardPhase: 0, beardStartTime: "" }, 0);
  assert.equal(dir.players[1].beard.startedAt, null);
  assert.equal(asCollected(dir, opts).uniqueIds.values[0].beardDays, null);
});

test("beard-only reads never fetch talents, leak view fields, trust a mismatched user or retry a checked result", async t => {
  const filePath = await localFile(t);
  await saveObservations([1, 2, 3, 4, 5].map(userId => ({
    player: { userId, nickname: "Keep", talentsCount: 141 }, source: "friend-profiles", at: ago(6),
  })), filePath);
  const calls = [];
  const replies = [
    ok(view(1, 21, { nickname: "Unrelated", isFriend: true, wishlist: ["private"], secretToken: "secret" })),
    ok({ data: view(2, 0.01) }), ok(view(44, 99)), ok({ ...view(4, 77), success: false }),
    ok({ userId: 5, beardPhase: 4 }),
  ];
  const client = { players: { view(id, options) {
    calls.push(id);
    assert.equal(options.retryOnRateLimit, false);
    return replies[Number(id) - 1];
  } } };
  const options = { filePath, beardOnly: true, batch: progress(), reportTotals: true };
  const ids = [1, "1", 2, 3, 4, 5];
  const preview = await readProfileBatch(client, ids, { ...options, dryRun: true, limit: 2 });
  assert.equal(preview.total, 2);
  assert.equal(preview.remainingAfterLimit, 3);
  assert.equal(calls.length, 0);
  const batch = await readProfileBatch(client, ids, options);
  assert.deepEqual(calls, ["1", "2", "3", "4", "5"]);
  assert.equal(batch.intervalMs, 1000);
  assert.equal(batch.refreshed, 2);
  assert.equal(batch.unavailable, 3);
  assert.deepEqual(batch.checkedBeards, ["1", "2"]);
  const dir = await createDirectoryBrowser(filePath)();
  assert.doesNotMatch(JSON.stringify(dir), /Unrelated|private|secret|wishlist|isFriend|beardPhase|beardStartTime/);
  assert.equal(dir.players[1].talentPointsTotal, 141);
  assert.equal(dir.players[1].nickname, "Keep");
  assert.equal(dir.players[44], undefined);
  assert.equal(dir.players[3].beard, undefined);
  assert.equal(asCollected(dir, opts).uniqueIds.missingBeards, 3);
  assert.equal((await readProfileBatch(client, [1, 2], options)).requested, 0);
  assert.equal((await readProfileBatch(client, [1], { ...options, force: true })).requested, 1);
});

test("updating one full profile replaces the brief lookup, while talent-only and ID verification keep their original cost", async t => {
  const filePath = await localFile(t);
  const calls = [];
  const client = {
    players: {
      view(id) { calls.push("view"); return ok(view(id, 17.5, { nickname: "Player", authority: 500 })); },
      brief(id) { calls.push("brief"); return ok({ userId: id }); },
    },
    friends: { achievementSummary(id) {
      calls.push("summary");
      return ok({ overview: { userId: id, talentPointsTotal: 20 }, unlockedAchievements: ["beard_days_60", "knife_100"] });
    } },
  };
  await readProfileBatch(client, [1], { filePath, achievements: true });
  assert.deepEqual(calls, ["summary"]);
  const { directory } = await refreshPlayerFiles(client, [{ userId: 1 }], { filePath, force: true });
  assert.deepEqual(calls, ["summary", "view", "summary"]);
  const [row] = asCollected(directory, opts).uniqueIds.values;
  assert.equal(row.nickname, "Player");
  assert.equal(row.authority, 500);
  assert.equal(row.talentPointsTotal, 20);
  assert.equal(row.achievements.knife, 100);
  assert.equal(row.beardDays, 17);
  await refreshPlayerFiles(client, [{ userId: 2 }], { filePath, verifyProfiles: true, profilesOnly: true, force: true });
  assert.deepEqual(calls, ["summary", "view", "summary", "brief"]);
});

test("a cancelled or rate-limited view scan saves completed rows and resumes from the remaining targets", async t => {
  const filePath = await localFile(t);
  const calls = [];
  const client = { players: { view(id) {
    calls.push(id);
    if (calls.length === 2) return { status: 429, headers: { "Retry-After": "11" } };
    return ok(view(id, 4));
  } } };
  const options = { filePath, beardOnly: true, batch: progress() };
  await assert.rejects(readProfileBatch(client, [1, 2, 3], options), error => error.status === 429 && error.retryAfterMs === 11000);
  assert.deepEqual(calls, ["1", "2"]);
  const stopped = await readProfileBatch(client, [1, 2, 3], { ...options,
    batch: { ...progress(), isCancelled: () => calls.length >= 3 } });
  assert.equal(stopped.completed, 1);
  assert.deepEqual(calls, ["1", "2", "2"]);
  const resumed = await readProfileBatch(client, [1, 2, 3], options);
  assert.equal(resumed.requested, 1);
  assert.deepEqual(calls, ["1", "2", "2", "3"]);
});
