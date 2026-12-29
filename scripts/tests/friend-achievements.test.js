const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  achievementThresholds, emptyDirectory, mergePlayer, saveObservations, asCollected, createDirectoryBrowser, readTalentBatch,
} = require("../lib/player-directory");

async function localFile(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-badges-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, "players.json");
}
const now = new Date().toISOString();
const ok = (overview, unlockedAchievements) => ({
  ok: true, status: 200, data: { success: true, data: { overview, unlockedAchievements } },
});
const progress = () => ({ setPlan() {}, update() {}, wait() {}, completeTarget() {} });

test("the public file yields only the highest numeric damage, three weapons and rubles thresholds", () => {
  assert.deepEqual(achievementThresholds([
    "damage_13000000000", "damage_500000", "damage_9000000000", "rubles_1000", "rubles_8",
    "gunshot_180000", "gunshot_10", "knife_36000", "knife_36000", "poison_25000",
    "combo_b12_60", "other_damage_20000000000", "rubles_5000_today", "knife_-7", "poison_1.5",
    "gunshot_9007199254740992", "rubles_0", true, null, {}, 99,
  ]), { damage: 13_000_000_000, gunshot: 180000, knife: 36000, poison: 25000, rubles: 1000 });
  assert.deepEqual(achievementThresholds([]), {});
  assert.deepEqual(achievementThresholds(["boss_solo_1"]), {});
  for (const value of [undefined, null, {}, [null, 9], "damage_1000"]) assert.equal(achievementThresholds(value), null);
});

test("one summary supplies both fields, the catalog never stores raw achievements or mixes them into weekly or per-hit damage", async t => {
  const filePath = await localFile(t);
  const calls = [];
  const client = { friends: { achievementSummary(id, opts) {
    calls.push(id);
    assert.equal(opts.retryOnRateLimit, false);
    return ok({ userId: id, talentPointsTotal: 0, achievementsUnlockedReward: "129", achievementsTotalReward: 850,
      newField: "secret", bossWins: { 4: 99 } }, ["damage_10000000", "knife_200", "guild_name_private"]);
  } } };
  const result = await readTalentBatch(client, [9, "9"], { filePath, reportTotals: true });
  assert.equal(result.achievementsRead, 1);
  assert.deepEqual(result.checkedAchievements, ["9"]);
  const read = createDirectoryBrowser(filePath);
  const saved = await read();
  assert.doesNotMatch(JSON.stringify(saved), /secret|guild_name_private|unlockedAchievements|bossWins/);
  const opts = { compact: true, scope: "incoming", incomingIds: new Set(["9"]),
    requestRows: new Map([["9", { weaponDamage: { knife: 7 } }]]) };
  const page = asCollected(saved, opts).uniqueIds;
  assert.equal(page.missingAchievements, 0);
  assert.equal(page.missingTalents, 0);
  const [row] = page.values;
  assert.equal(row.talentPointsTotal, 0);
  assert.equal(row.achievementsUnlockedReward, 129);
  assert.equal(row.achievementsTotalReward, 850);
  assert.equal(row.achievements.damage, 10_000_000);
  assert.equal(row.achievements.knife, 200);
  assert.ok(Date.parse(row.achievements.observedAt));
  assert.equal(row.weeklyDamage, null);
  assert.equal(row.weaponDamage.knife, 7);
  assert.equal(asCollected(saved, { ...opts, subset: "top" }).uniqueIds.total, 0);
  await readTalentBatch(client, [9], { filePath, achievements: true });
  assert.deepEqual(calls, ["9"]);
});

test("backfill includes known talents, distinguishes checked empty lists and ignores another player's summary", async t => {
  const filePath = await localFile(t);
  await saveObservations([1, 2, 3, 4, 5, 6].map(userId => ({
    player: { userId, talentsCount: 123 }, source: "incoming-requests", at: now,
  })), filePath);
  const replies = [
    ok({ talentPointsTotal: 202 }, []),
    ok({ talentPointsTotal: 211 }, undefined),
    ok({ talentPointsTotal: 222, userId: 99 }, ["damage_1000000"]),
    ok({}, ["knife_50"]),
    { ok: true, data: { success: false, data: { overview: { talentPointsTotal: 1 }, unlockedAchievements: [] } } },
    ok({ talentPointsTotal: 255 }, ["knife_3000"]),
  ];
  const client = { friends: { achievementSummary: async id => replies[+id - 1] } };
  const ids = ["1", "2", "3", "4", "5", "6"];
  const normal = await readTalentBatch(client, ids, { filePath });
  assert.equal(normal.requested, 0);
  const result = await readTalentBatch(client, ids, { filePath, achievements: true, batch: progress() });
  assert.equal(result.requested, 6);
  assert.equal(result.achievementsRead, 3);
  const read = createDirectoryBrowser(filePath);
  const dir = await read();
  assert.equal(dir.players[1].talentPointsTotal, 202);
  assert.deepEqual(Object.keys(dir.players[1].achievements), ["observedAt"]);
  assert.equal(dir.players[2].talentPointsTotal, 211);
  assert.equal(dir.players[3].talentPointsTotal, 123);
  assert.equal(dir.players[4].talentPointsTotal, 123);
  assert.equal(dir.players[4].achievements.knife, 50);
  assert.equal(dir.players[5].talentPointsTotal, 123);
  const options = { scope: "all", page: 1, pageSize: 1, sort: "achievement-knife" };
  const page = asCollected(dir, options).uniqueIds;
  assert.equal(page.missingAchievements, 3);
  assert.equal(page.values[0].userId, "4");
  assert.deepEqual(asCollected(dir, { ...options, order: "asc" }).uniqueIds.values.map(row => row.userId), ["6"]);
  assert.deepEqual(asCollected(dir, options, { talentTargets: true, achievements: true }), ["2", "3", "5"]);
  assert.deepEqual(asCollected(dir, { ...options, subset: "noAchievements", pageSize: null }).uniqueIds.ids, ["2", "3", "5"]);
  const later = new Date(Date.now() + 1000).toISOString();
  mergePlayer(dir, { userId: 4, achievements: { knife: 10, poison: 200, token: "secret" } }, "personal-file", later);
  mergePlayer(dir, { userId: 4, achievements: { rubles: 500 } }, "personal-file", now);
  assert.deepEqual(dir.players[4].achievements, { observedAt: later, knife: 50, poison: 200 });
});

test("paced 429 preserves successes, exposes the server pause, and resumes only unchecked profiles", async t => {
  const filePath = await localFile(t);
  const ids = [1, 2, 3, 4];
  const calls = [];
  let limited = true;
  const client = { friends: { achievementSummary: async id => {
    calls.push(id);
    if (limited && id === "2") return { ok: false, status: 429, headers: { "retry-after": "13" } };
    return ok({ talentPointsTotal: 0 }, ["rubles_8"]);
  } } };
  const options = { filePath, achievements: true, intervalMs: 1000, batch: progress() };
  await assert.rejects(readTalentBatch(client, ids, options), error =>
    error.status === 429 && error.retryAfterMs === 13000 && /13 сек/.test(error.message));
  assert.deepEqual(calls, ["1", "2"]);
  assert.equal((await createDirectoryBrowser(filePath)()).players[1].achievements.rubles, 8);
  limited = false;
  const resumed = await readTalentBatch(client, ids, { ...options, limit: 2 });
  assert.deepEqual(calls, ["1", "2", "2", "3"]);
  assert.equal(resumed.remainingAfterLimit, 1);
  assert.equal(resumed.skippedKnown, 1);
  assert.equal(resumed.achievementsRead, 2);
  const preview = await readTalentBatch(client, ids, { ...options, dryRun: true });
  assert.equal(preview.requested, 0);
  assert.equal(preview.total, 1);
  for (const invalid of [{ intervalMs: 100 }, { intervalMs: 0 }, { intervalMs: Infinity }, { limit: 0 }, { limit: 0.1 }]) {
    await assert.rejects(readTalentBatch(client, ids, { ...options, ...invalid }));
  }
});

test("20k target plan is not paginated, a stop during the interval blocks the next call", async t => {
  const filePath = await localFile(t);
  const dir = emptyDirectory();
  for (let id = 1; id <= 20000; id++) mergePlayer(dir, { userId: id, talentsCount: 0 }, "friend-profiles", now);
  const ids = asCollected(dir, { scope: "all", pageSize: 50 }, { talentTargets: true, achievements: true });
  assert.equal(ids.length, 20000);
  let cancelled = false;
  const batch = { ...progress(), isCancelled: () => cancelled, wait(ms) { assert.ok(ms > 0 && ms <= 1000); cancelled = true; } };
  const client = { friends: { achievementSummary: () => ok({ talentPointsTotal: 0 }, []) } };
  const result = await readTalentBatch(client, ids, { directory: dir, filePath, achievements: true, batch });
  assert.equal(result.total, 20000);
  assert.equal(result.requested, 1);
  assert.equal(result.intervalMs, 1000);
  assert.equal(result.achievementsRead, 1);
});

test("a second instance changing the catalog between checkpoints keeps its records and fresher stats", async t => {
  const filePath = await localFile(t);
  const ids = Array.from({ length: 205 }, (_, i) => String(i + 1));
  const client = { friends: { achievementSummary: async id => {
    if (id === "105") {
      const later = new Date(Date.now() + 60_000).toISOString();
      await saveObservations([
        { source: "pobeg-top", at: now, player: { userId: 9999, nickname: "Second" } },
        { source: "personal-file", at: later, player: { userId: 109, talentsCount: 42, achievements: { knife: 200 } } },
      ], filePath);
    }
    return ok({ talentPointsTotal: 7 }, ["knife_50"]);
  } } };
  await readTalentBatch(client, ids, { filePath, achievements: true, intervalMs: 1000, batch: progress() });
  const saved = await createDirectoryBrowser(filePath)();
  assert.equal(Object.keys(saved.players).length, 206);
  assert.equal(saved.players[9999].nickname, "Second");
  assert.equal(saved.players[109].talentPointsTotal, 42);
  assert.equal(saved.players[109].achievements.knife, 200);
  assert.equal(saved.players[205].achievements.knife, 50);
});
