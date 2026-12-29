const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createBossHistoryObserver, readBossHistory, buildBossHistoryReport, buildBossDamageWindows,
  readBossDamageWindows } = require("../lib/boss-history");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-boss-history-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const observer = createBossHistoryObserver({ accountId: "100", directory });
  let id = 0;
  const call = (pathname, data, extra = {}) => observer({ pathname, method: pathname.includes("check-session") ? "GET" : "POST",
    result: { ok: true, data: { success: true, ...data } }, requestId: String(++id), at: "2026-10-01T14:00:00Z", ...extra });
  const report = (options = {}) => readBossHistory("100", { period: "daily", to: "2026-10-01T15:00:00Z", ...options }, directory);
  return { directory, observer, call, report };
}

test("personal counter baselines, direct damage, restarts and repeated responses do not double count", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "s1" }, { json: { bossId: 4, mode: "pacansky" } });
  await f.call("/api/boss/use-weapon", { personalDamage: 150, damage: 150, currentHp: 800 }, { requestId: "hit1" });
  await f.call("/api/boss/check-session", { session: { sessionId: "s1", personalDamage: 350, currentHp: 600 } });
  const restarted = createBossHistoryObserver({ accountId: "100", directory: f.directory });
  await restarted({ method: "POST", pathname: "/api/boss/use-weapon", requestId: "hit2", at: "2026-10-01T14:10:00Z",
    result: { ok: true, data: { personalDamage: 400, currentHp: 550 } } });
  await f.call("/api/boss/use-weapon", { damage: 150, personalDamage: 150 }, { requestId: "hit1" });
  const r = await f.report();
  assert.equal(r.summary.damage, 400);
  assert.equal(r.summary.personalCounterIntervals, 1);
  assert.equal(r.summary.hits, 2);
  assert.equal(r.summary.started, 1);
  assert.equal(r.bosses[0].bossId, 4);
});

test("failed requests, shared HP changes and expired sessions never become personal damage or kills", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/check-session", { session: { sessionId: "outside", bossId: 3, personalDamage: 500, currentHp: 1000 } });
  await f.call("/api/boss/use-weapon", { currentHp: 200 });
  await f.call("/api/boss/use-weapon", { damage: 900 }, { result: { ok: false, status: 429, data: { success: false, damage: 900 } } });
  await f.call("/api/boss/check-session", { hasSession: false });
  const r = await f.report();
  assert.equal(r.summary.damage, 0);
  assert.equal(r.summary.started, 0);
  assert.equal(r.summary.completed, 0);
  assert.equal(r.summary.unknownDamageHits, 1);
});

test("needle and finishing response are counted once, rewards do not add a second completion", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "needle", bossId: 7 });
  await f.call("/api/vpi/spend-damage", { actualSpent: 600, currentHp: 0 });
  await f.call("/api/boss/check-session", { session: { sessionId: "needle", bossId: 7, currentHp: 0 } });
  await f.call("/api/boss/claim", { reward: {} });
  const r = await f.report();
  assert.equal(r.summary.damage, 600);
  assert.equal(r.summary.completed, 1);
  assert.equal(r.timeline.filter((event) => event.kind === "completed").length, 1);
});

test("pending starts acquire a session ID without duplicating starts; accounts stay isolated", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", {}, { requestId: "start", json: { bossId: 9 } });
  await f.call("/api/boss/check-session", { session: { sessionId: "real-session", bossId: 9, personalDamage: 0 } });
  await f.call("/api/boss/use-weapon", { damage: 50 });
  assert.equal((await f.report()).summary.started, 1);
  assert.equal((await readBossHistory("200", {}, f.directory)).summary.damage, 0);
  await assert.rejects(readBossHistory("../100", {}, f.directory));
});

test("period windows, boss filtering, cumulative bins and all-time totals use independent events", () => {
  const events = [
    { id: "old", kind: "hit", damage: 50, bossId: 1, at: "2026-09-20T00:00:00Z" },
    { id: "a", kind: "hit", damage: 100, bossId: 1, at: "2026-10-01T14:00:00Z" },
    { id: "a", kind: "hit", damage: 100, bossId: 1, at: "2026-10-01T14:00:00Z" },
    { id: "b", kind: "hit", damage: 20, bossId: 2, at: "2026-10-01T14:30:00Z" },
    { id: "future", kind: "hit", damage: 999, bossId: 1, at: "2026-10-02T00:00:00Z" },
  ];
  for (const period of ["hourly", "daily", "weekly"]) {
    const r = buildBossHistoryReport(events, { period, to: "2026-10-01T15:00:00Z" });
    assert.equal(r.summary.damage, 120);
    assert.equal(r.summary.allTimeDamage, 170);
    assert.equal(r.buckets.at(-1).cumulativeDamage, 120);
  }
  assert.equal(buildBossHistoryReport(events, { boss: "2:", to: "2026-10-01T15:00:00Z" }).summary.damage, 20);
});

test("five Press completions count 350 million HP independently of two million personal damage", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 5; i++) {
    await f.call("/api/boss/start-attack", { sessionId: "press-" + i, bossId: 25, mode: "pacansky", maxHp: 70_000_000 });
    await f.call("/api/boss/use-weapon", { damage: 400_000 });
    await f.call("/api/boss/check-session", { session: { sessionId: "press-" + i, bossId: 25, isCompleted: true, currentHp: 0 } });
    await f.call("/api/boss/claim", { reward: {} });
  }
  const r = await f.report();
  assert.equal(r.summary.damage, 2_000_000);
  assert.equal(r.summary.defeatedBossHp, 350_000_000);
  assert.equal(r.summary.allTimeDefeatedBossHp, 350_000_000);
  assert.equal(r.summary.completed, 5);
  assert.equal(r.summary.estimatedHpCompletions, 0);
  assert.equal(r.bosses[0].defeatedBossHp, 350_000_000);
  assert.equal(r.buckets.at(-1).cumulativeDefeatedBossHp, 350_000_000);
});

test("server session health is authoritative even when mode differs from catalog assumptions", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "mode", bossId: 5, mode: "avtoritetny", baseHp: 500_000 });
  await f.call("/api/boss/check-session", { session: { sessionId: "mode", currentHp: 0 } });
  const r = await f.report({ bossCatalog: { bosses: [{ id: 5, baseHp: 500_000 }] } });
  assert.equal(r.summary.defeatedBossHp, 500_000);
  assert.equal(r.summary.estimatedHpCompletions, 0);
});

test("old battles use explicit estimates, unknown HP stay unknown, surrenders and duplicate completions add no HP", () => {
  const events = [
    { id: "old", kind: "completed", sessionId: "old", bossId: 25, mode: "pacansky", at: "2026-09-20T00:00:00Z" },
    { id: "a", kind: "completed", sessionId: "one", bossId: 25, mode: "pacansky", at: "2026-10-01T14:00:00Z" },
    { id: "b", kind: "completed", sessionId: "one", bossId: 25, mode: "pacansky", at: "2026-10-01T14:05:00Z" },
    { id: "c", kind: "completed", sessionId: "unknown", bossId: 99, mode: "unknown", at: "2026-10-01T14:10:00Z" },
    { id: "d", kind: "surrendered", sessionId: "surrender", bossId: 25, mode: "pacansky", maxHp: 70_000_000, at: "2026-10-01T14:15:00Z" },
  ];
  const r = buildBossHistoryReport(events, { period: "daily", to: "2026-10-01T15:00:00Z", bossCatalog: { bosses: [{ id: 25, baseHp: 70_000_000 }] } });
  assert.equal(r.summary.completed, 2);
  assert.equal(r.summary.defeatedBossHp, 70_000_000);
  assert.equal(r.summary.allTimeDefeatedBossHp, 140_000_000);
  assert.equal(r.summary.estimatedHpCompletions, 1);
  assert.equal(r.summary.unknownHpCompletions, 1);
  assert.equal(r.summary.surrendered, 1);
});

test("old HP are recovered from the same account's snapshots and survive journal rotation", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "saved", bossId: 5, mode: "avtoritetny" });
  await f.call("/api/boss/check-session", { session: { sessionId: "saved", currentHp: 0 } });
  // readBossHistory resolves journals relative to its history directory's parent.
  const root = path.join(f.directory, "artifacts");
  const history = path.join(root, "personal-boss-history");
  await fs.mkdir(history, { recursive: true });
  await fs.cp(path.join(f.directory, "100"), path.join(history, "100"), { recursive: true });
  const account = path.join(root, "accounts", "100");
  await fs.mkdir(account, { recursive: true });
  const journal = path.join(account, "boss-automation-events-latest.json");
  await fs.writeFile(journal, JSON.stringify({ events: [{ details: { result: { finalSnapshot: { sessionId: "saved", bossId: 5, maxHp: 500_000 } } } }] }));
  const options = { to: "2026-10-01T15:00:00Z", bossCatalog: { bosses: [{ id: 5, baseHp: 500_000 }] } };
  assert.equal((await readBossHistory("100", options, history)).summary.defeatedBossHp, 500_000);
  await fs.writeFile(journal, JSON.stringify({ events: [] }));
  const r = await readBossHistory("100", options, history);
  assert.equal(r.summary.defeatedBossHp, 500_000);
  assert.equal(r.summary.estimatedHpCompletions, 0);
});

test("total damage includes friends during an unfinished fight and is spread over observed intervals", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "gradual", bossId: 25, maxHp: 1000 }, { at: "2026-10-01T13:00:00Z" });
  await f.call("/api/boss/check-session", { session: { sessionId: "gradual", currentHp: 800 } }, { at: "2026-10-01T13:30:00Z" });
  await f.call("/api/boss/use-weapon", { damage: 50, currentHp: 200 }, { at: "2026-10-01T14:30:00Z" });
  const r = await f.report();
  assert.equal(r.summary.bossDamage, 800);
  assert.equal(r.summary.damage, 50);
  assert.equal(r.summary.completed, 0);
  assert.equal(r.bosses[0].bossDamage, 800);
  const nonzero = r.buckets.filter((bucket) => bucket.bossDamage);
  assert.deepEqual(nonzero.map((bucket) => bucket.bossDamage), [500, 300]);
  assert.equal(r.buckets.at(-1).cumulativeBossDamage, 800);
  await f.call("/api/boss/check-session", { session: { sessionId: "gradual", currentHp: 0 } }, { at: "2026-10-01T14:45:00Z" });
  await f.call("/api/boss/claim", {}, { at: "2026-10-01T14:50:00Z" });
  const completed = await f.report();
  assert.equal(completed.summary.bossDamage, 1000);
  assert.equal(completed.summary.completed, 1);
});

test("joining an existing fight records only later losses; stale HP responses cannot inflate damage", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/check-session", { session: { sessionId: "joined", bossId: 1, maxHp: 1000, currentHp: 700 } });
  await f.call("/api/boss/check-session", { session: { sessionId: "joined", currentHp: 400 } }, { at: "2026-10-01T14:10:00Z" });
  await f.call("/api/boss/check-session", { session: { sessionId: "joined", currentHp: 600 } }, { at: "2026-10-01T14:05:00Z" });
  await f.call("/api/boss/check-session", { session: { sessionId: "joined", currentHp: 400 } }, { at: "2026-10-01T14:15:00Z" });
  await f.call("/api/boss/check-session", { hasSession: false }, { at: "2026-10-01T14:20:00Z" });
  const r = await f.report();
  assert.equal(r.summary.bossDamage, 300);
  assert.equal(r.summary.completed, 0);
  assert.equal(r.summary.damage, 0);
});

test("interval clipping preserves only damage within the window; duplicate observations and old kills add no total damage", () => {
  const events = [
    { id: "old", kind: "completed", maxHp: 1000000, bossId: 1, at: "2026-10-01T14:01:00Z" },
    { id: "p", kind: "boss_progress", damage: 120, bossId: 2, fromAt: "2026-10-01T13:30:00Z", at: "2026-10-01T14:30:00Z" },
    { id: "p", kind: "boss_progress", damage: 120, bossId: 2, fromAt: "2026-10-01T13:30:00Z", at: "2026-10-01T14:30:00Z" },
  ];
  const r = buildBossHistoryReport(events, { period: "hourly", to: "2026-10-01T15:00:00Z" });
  assert.equal(r.summary.bossDamage, 60);
  assert.equal(r.summary.allTimeBossDamage, 120);
  assert.equal(r.buckets.reduce((sum, bucket) => sum + bucket.bossDamage, 0), 60);
  assert.equal(r.buckets.at(-1).cumulativeBossDamage, 60);
  assert.equal(buildBossHistoryReport(events, { boss: "1:", to: "2026-10-01T15:00:00Z" }).summary.bossDamage, 0);
});

test("late personal counters reconcile previously credited direct hits without duplicates", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "reconcile", bossId: 1 });
  await f.call("/api/boss/use-weapon", { damage: 100 });
  await f.call("/api/boss/use-weapon", { damage: 200 });
  await f.call("/api/boss/check-session", { session: { sessionId: "reconcile", personalDamage: 300 } });
  await f.call("/api/boss/check-session", { session: { sessionId: "reconcile", personalDamage: 500 } });
  await f.call("/api/boss/use-weapon", { personalDamage: 600 });
  const r = await f.report();
  assert.equal(r.summary.damage, 600);
  assert.equal(r.summary.hits, 3);
});

test("an observation spanning both window edges contributes only its share, including the previous period", () => {
  const events = ["boss_progress", "personal_progress"].map((kind) => ({
    kind, sessionId: "s", id: kind, bossId: 2, fromAt: "2026-10-01T12:30:00Z", at: "2026-10-01T15:30:00Z", damage: 180,
  }));
  const r = buildBossHistoryReport(events, { period: "hourly", to: "2026-10-01T15:00:00Z" });
  assert.equal(r.summary.bossDamage, 60);
  assert.equal(r.summary.damage, 60);
  assert.equal(r.summary.allTimeBossDamage, 150);
  assert.equal(r.summary.allTimeDamage, 150);
  assert.equal(r.previous.bossDamage, 60);
  assert.equal(r.previous.damage, 60);
  assert.equal(r.fights.length, 1);
  assert.equal(r.fights[0].bossDamage, 60);
  assert.equal(r.summary.measuredBattles, 1);
  assert.ok(r.buckets.every((bucket) => bucket.damage === 2 && bucket.bossDamage === 2));
});

test("calendar days use the viewer zone, keep a global boss list and do not count midnight twice", () => {
  const events = [
    null, {}, { at: "not-a-date", kind: "started" },
    { kind: "started", at: "2026-10-01T19:40:00Z", bossId: 1, sessionId: "pending:x" },
    { kind: "hit", at: "2026-10-01T20:00:00Z", bossId: 1, sessionId: "s", damage: 200 },
    { kind: "completed", at: "2026-10-01T20:05:00Z", bossId: 1, sessionId: "s" },
    { kind: "completed", at: "2026-10-01T20:05:01Z", bossId: 1, sessionId: "s" },
    { kind: "hit", at: "2026-10-07T21:40:00Z", bossId: 2, sessionId: "t", damage: 100 },
  ];
  const options = { timeZone: "Asia/Dubai", boss: "1:odin", sessions: { s: { sessionId: "s", bossId: 1, mode: "odin", aliases: ["pending:x"] } } };
  const day = buildBossHistoryReport(events, { ...options, to: "2026-10-01T20:00:00Z" });
  assert.equal(day.summary.hits, 0);
  assert.equal(day.summary.started, 1);
  assert.equal(day.availableBosses.length, 2);
  assert.deepEqual(day.activityDays.map((row) => row.day), ["2026-10-02", "2026-10-01"]);
  assert.equal(day.activityDays[0].completed, 1);
  const next = buildBossHistoryReport(events, { ...options, to: "2026-10-02T20:00:00Z" });
  assert.equal(next.previous.started, 1);
  assert.equal(next.summary.hits, 1);
  assert.equal(next.summary.damage, 200);
  assert.equal(next.summary.measuredBattles, 0);
  const both = buildBossHistoryReport(events, { ...options, period: "weekly", to: "2026-10-02T20:00:00Z" });
  assert.equal(both.fights.length, 1);
  assert.equal(both.fights[0].startedAt, events[3].at);
  assert.equal(both.fights[0].finishedAt, events[5].at);
});

test("an archived clock-change day supports 23 or 25 hours and rejects arbitrary intervals", () => {
  for (const hours of [23, 25]) {
    const from = "2026-10-01T00:00:00Z";
    const to = new Date(Date.parse(from) + hours * 3600000).toISOString();
    assert.equal(buildBossHistoryReport([], { period: "daily", from, to }).buckets.length, hours);
  }
  assert.throws(() => buildBossHistoryReport([], { from: "2026-10-01T00:00Z", to: "2026-10-03T00:00Z" }), /дата/);
  assert.equal(buildBossHistoryReport([], { period: "constructor" }).period, "daily");
});

test("a measured interval exposes exactly the local calendar days that received damage", () => {
  const events = [{ kind: "boss_progress", sessionId: "01", bossId: 1, mode: "odin",
    fromAt: "2026-03-28T22:30:00Z", at: "2026-03-30T22:00:00Z", damage: 4750 }];
  const options = { timeZone: "Europe/Berlin", period: "daily" };
  const last = buildBossHistoryReport(events, { ...options, to: "2026-03-30T22:00:00Z" });
  assert.deepEqual(last.activityDays.map(row => row.day), ["2026-03-30", "2026-03-29", "2026-03-28"]);
  assert.equal(last.activityDays[0].lastAt, "2026-03-30T21:59:59.999Z");
  assert.ok(last.activityDays.every(row => row.hasBossDamage));
  const middle = buildBossHistoryReport(events, { ...options, from: "2026-03-28T23:00:00Z", to: "2026-03-29T22:00:00Z" });
  const first = buildBossHistoryReport(events, { ...options, to: "2026-03-28T23:00:00Z" });
  assert.equal(first.summary.bossDamage + middle.summary.bossDamage + last.summary.bossDamage, 4750);
  assert.equal(middle.summary.bossDamage, 2300);
  assert.equal(buildBossHistoryReport(events, { ...options, to: "2026-03-31T22:00:00Z" }).summary.battles, 0);
});

test("missing final health is opt-in, clipped at both edges and never changes personal damage", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "a", bossId: 7, mode: "odin", maxHp: 1200 }, { at: "2026-10-01T13:00:00Z" });
  await f.call("/api/boss/use-weapon", { currentHp: 900, damage: 90 }, { at: "2026-10-01T13:30:00Z" });
  await f.call("/api/boss/check-session", { session: { sessionId: "a", currentHp: 900 } }, { at: "2026-10-01T13:45:00Z" });
  await f.call("/api/boss/claim", { reward: {} }, { at: "2026-10-01T14:30:00Z" });
  await f.call("/api/boss/claim", { reward: {} }, { at: "2026-10-01T14:33:00Z" });
  const strict = await f.report();
  assert.equal(strict.summary.bossDamage, 300);
  assert.equal(strict.summary.damage, 90);
  assert.deepEqual(strict.finishEstimates, { included: false, battles: 1, damage: 900, previous: 0, allTime: 900 });
  const combined = await f.report({ includeFinishes: "true" });
  assert.equal(combined.summary.bossDamage, 1200);
  assert.equal(combined.summary.estimatedFinishDamage, 900);
  assert.equal(combined.summary.damage, strict.summary.damage);
  assert.equal(combined.summary.completed, 1);
  assert.equal(combined.summary.measuredBattles, 1);
  assert.equal(combined.summary.coveredBattles, 1);
  assert.equal(combined.bosses[0].bossDamage, 1200);
  assert.equal(combined.fights[0].estimatedFinishDamage, 900);
  assert.equal(combined.buckets.at(-1).cumulativeEstimatedFinishDamage, 900);
  assert.deepEqual(combined.buckets.slice(-2).map(row => row.estimatedFinishDamage), [300, 600]);
  const early = await f.report({ includeFinishes: true, to: "2026-10-01T14:00:00Z" });
  assert.equal(early.summary.bossDamage, 600);
  assert.equal(early.summary.completed, 0);
  assert.equal(early.summary.allTimeBossDamage, 600);
  const hour = await f.report({ includeFinishes: true, period: "hourly" });
  assert.equal(hour.summary.bossDamage, 600);
  assert.equal(hour.previous.bossDamage, 600);
  assert.equal(hour.previous.estimatedFinishDamage, 300);
  assert.equal(hour.summary.measuredBattles, 0);
  assert.equal(hour.summary.coveredBattles, 1);
  assert.equal((await f.report({ includeFinishes: "false" })).summary.bossDamage, 300);
});

test("old finish estimates require the exact claim request and a measured checkpoint after start", () => {
  const data = { sessionId: "a", bossId: 3, mode: "odin", maxHp: 1000 };
  const start = "2026-10-01T11:00:00Z", at = "2026-10-01T11:03:00Z";
  const logs = [
    { ...data, id: "started:s", kind: "started", at: start },
    { ...data, id: "completed:pid:1:reward", kind: "completed", at },
  ];
  const session = { ...data, finished: "completed", startedAt: start, requests: ["s", "pid:1:reward"],
    lastHpAt: "2026-10-01T11:02:50Z", lastHp: 1000 };
  const report = (changes, extra = [], events = logs) => buildBossHistoryReport([...events, ...extra], {
    sessions: { a: { ...session, ...changes } }, includeFinishes: true, to: "2026-10-01T12:00:00Z",
  });
  assert.equal(report({}).summary.bossDamage, 1000);
  assert.equal(report({}, [logs[1]]).summary.bossDamage, 1000);
  for (const changes of [{ lastHpAt: start }, { lastHpAt: at }, { requests: ["different"] }, { lastHp: 1100 },
    { lastHp: 0 }, { lastHp: null }, { finished: "surrendered" }, { bossId: 1 }, { mode: "other" }]) {
    assert.equal(report(changes).summary.bossDamage, 0);
  }
  for (const kind of ["hit", "surrendered", "started"]) {
    assert.equal(report({}, [{ ...data, id: kind + ":pid:1:reward", kind, at }]).summary.bossDamage, 0);
  }
  assert.equal(report({}, [], [logs[0], { ...logs[1], completionSource: "session" }]).summary.bossDamage, 0);
  const finished = report({}, [{ ...data, id: "boss_progress:t", kind: "boss_progress", at, damage: 1000, fromAt: start, toHp: 0 }]);
  assert.equal(finished.summary.bossDamage, 1000);
  assert.equal(finished.finishEstimates.battles, 0);
});

test("only the current session's shared HP counts, even with late responses, rewards or other players", async (t) => {
  const f = await fixture(t);
  await f.call("/api/boss/start-attack", { sessionId: "live", bossId: 8, maxHp: 250 });
  const sample = (data, minutes) => f.call("/api/boss/friend-damage", data, { method: "GET", at: new Date(Date.parse("2026-10-01T14:00:00Z") + minutes * 60000).toISOString() });
  await sample({ currentHp: 0 }, 1);
  await sample({ sessionId: "other", currentHp: 0 }, 2);
  await sample({ sessionId: "live", bossId: 6, currentHp: 0 }, 3);
  await sample({ sessionId: "live", currentHp: 60, personalDamage: 1000 }, 6);
  await sample({ sessionId: "live", currentHp: 0 }, 5);
  await f.call("/api/boss/claim", { sessionId: "live", alreadyClaimed: true }, { at: "2026-10-01T14:07:00Z" });
  const before = await f.report({ includeFinishes: true });
  assert.equal(before.summary.bossDamage, 190);
  assert.equal(before.summary.completed, 0);
  assert.equal(before.summary.damage, 0);
  await sample({ sessionId: "live", currentHp: 0 }, 8);
  await f.call("/api/boss/claim", { sessionId: "live", reward: {} }, { at: "2026-10-01T14:09:00Z" });
  const after = await f.report({ includeFinishes: true });
  assert.equal(after.summary.bossDamage, 250);
  assert.equal(after.summary.estimatedFinishDamage, 0);
  assert.equal(after.summary.completed, 1);
  assert.equal(after.summary.battles, 1);
});

test("scaled HP above base is observed immediately, never multiplied again or rewound by a later stale sample", async (t) => {
  const f = await fixture(t);
  const post = (sessionId, extra) => f.call("/api/boss/start-attack",
    { sessionId, bossId: 5, mode: "blotnoy", baseHp: 500, ...extra });
  const sample = (sessionId, currentHp, extra) => f.call("/api/boss/check-session",
    { session: { sessionId, baseHp: 500, currentHp, ...extra } });
  await post("a", { currentHp: 1500 });
  await sample("a", 900);
  await sample("a", 1700);
  await sample("a", 850);
  assert.equal((await f.report()).summary.bossDamage, 650);
  await sample("a", 0);
  await post("b");
  await sample("b", 1200, { maxHp: 1500 });
  assert.equal((await f.report()).summary.bossDamage, 1800);
  await sample("b", 0);
  await post("c", { currentHp: 500 });
  await sample("c", 1350);
  await sample("c", 1100);
  await sample("c", 0);
  const report = await f.report();
  assert.equal(report.summary.bossDamage, 4350);
  assert.equal(report.summary.completed, 3);
  assert.equal(report.summary.defeatedBossHp, 4350);
});

test("old pending starts merge only with a unique matching request, time, boss and mode", () => {
  const startedAt = "2026-10-07T08:13:00Z";
  const battle = Object.freeze({ sessionId: "game", bossId: 1, mode: "odin", startedAt, started: true, requests: ["a"] });
  const events = [
    { ...battle, kind: "started", id: "started:a", sessionId: "pending:a", at: startedAt },
    { ...battle, kind: "hit", id: "hit:b", damage: 12251, at: "2026-10-07T08:13:01Z" },
    { ...battle, kind: "boss_progress", id: "boss_progress:b", damage: 10000, at: "2026-10-07T08:13:01Z" },
    { ...battle, kind: "completed", id: "completed:b", at: "2026-10-07T08:13:01Z" },
  ];
  const report = sessions => buildBossHistoryReport(events, { sessions, to: "2026-10-08T00:00:00Z" });
  const joined = report({ game: battle });
  assert.equal(joined.summary.battles, 1);
  assert.equal(joined.fights[0].startedAt, startedAt);
  assert.equal(joined.fights[0].completed, 1);
  assert.equal(joined.fights[0].damage, 12251);
  assert.equal(joined.fights[0].bossDamage, 10000);
  assert.equal(events[0].sessionId, "pending:a");
  for (const change of [{ requests: ["b"] }, { startedAt: "2026-10-07T08:13:01Z" }, { bossId: 2 }, { mode: "pacansky" }]) {
    assert.equal(report({ game: { ...battle, ...change } }).summary.battles, 2);
  }
  assert.equal(report({ game: battle, conflict: { ...battle, sessionId: "conflict" } }).summary.battles, 2);
});

test("a busy week has the same totals in the full fight list and all graph buckets", () => {
  const events = Array.from({ length: 525 }, (_, i) => ({
    kind: "hit", at: new Date(Date.parse("2026-10-03T00:00:00Z") + 120000 * i).toISOString(),
    sessionId: String(i + 1), bossId: 1, mode: "odin", damage: 1000 + i,
  }));
  const r = buildBossHistoryReport(events, { to: "2026-10-08T00:00:00Z", period: "weekly" });
  const total = rows => rows.reduce((acc, row) => acc + row.damage, 0);
  assert.equal(r.summary.battles, 525);
  assert.equal(r.fights.length, 525);
  assert.equal(total(r.fights), r.summary.damage);
  assert.equal(total(r.buckets), r.summary.damage);
});

test("calendar comparison stops at the same time yesterday, including clipped shared HP", () => {
  const events = [
    { kind: "hit", at: "2026-10-01T04:30:00Z", damage: 35 },
    { kind: "hit", at: "2026-10-01T06:00:00Z", damage: 100 },
    { kind: "boss_progress", fromAt: "2026-10-01T05:30:00Z", at: "2026-10-01T07:30:00Z", damage: 800 },
    { kind: "hit", at: "2026-10-02T03:45:00Z", damage: 20 },
  ];
  const day = { from: "2026-10-02T00:00:00Z", to: "2026-10-03T00:00:00Z" };
  const full = buildBossHistoryReport(events, day);
  assert.equal(full.previous.damage, 135);
  assert.equal(full.previous.bossDamage, 800);
  const partial = buildBossHistoryReport(events, { ...day, previousFrom: "2026-10-01T00:00:00Z", previousTo: "2026-10-01T06:00:00Z" });
  assert.equal(partial.previous.damage, 35);
  assert.equal(partial.previous.bossDamage, 200);
  assert.equal(partial.comparison.partialDay, true);
  assert.equal(partial.summary.damage, 20);
  assert.equal(partial.summary.allTimeDamage, full.summary.allTimeDamage);
  assert.deepEqual(buildBossHistoryReport(events, { ...day, previousFrom: "2025-01-01", previousTo: "2026-10-02" }).previous, full.previous);
});

test("history reflects appends, replaces and rotation by other instances without mixing accounts or mutating older reads", async t => {
  const f = await fixture(t);
  const dir = path.join(f.directory, "100");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "2026-10-01.jsonl");
  const entry = damage => JSON.stringify({ at: "2026-10-01T14:00:00Z", sessionId: "s", kind: "hit", damage }) + "\n";
  await fs.writeFile(file, entry(5));
  const report = await f.report();
  assert.equal(report.summary.damage, 5);
  await fs.appendFile(file, entry(8));
  assert.equal((await f.report()).summary.damage, 13);
  assert.equal(report.summary.damage, 5);
  await fs.writeFile(file, entry(7) + entry(8));
  const future = new Date(Date.now() + 5000);
  await fs.utimes(file, future, future);
  assert.equal((await f.report()).summary.damage, 15);
  assert.equal((await readBossHistory("99", {}, f.directory)).summary.allTimeDamage, 0);
  await fs.rename(file, file + ".old");
  assert.equal((await f.report()).summary.damage, 0);
});

test("header uses the chart intervals, deduplication and optional finish estimate", () => {
  const end = Date.parse("2026-12-24T05:00:00Z");
  const at = hours => new Date(end + hours * 3600000).toISOString();
  const events = [
    { id: "hit:h", kind: "hit", damage: 49, at: at(-1) },
    { id: "hit:h", kind: "hit", damage: 49, at: at(-1) },
    { id: "hit:out", kind: "hit", damage: 888, at: at(0) },
    { kind: "hit", damage: 78, at: at(-25) },
    { kind: "hit", damage: 1000, at: at(-169) },
    { kind: "personal_progress", damage: 200, at: at(-0.5), fromAt: at(-1.5) },
    { kind: "boss_progress", damage: 900, at: at(-0.5), fromAt: at(-1.5) },
    { kind: "completed", id: "completed:paid", sessionId: "s", completionSource: "claim", at: at(-0.25) },
  ];
  const sessions = { s: { sessionId: "s", lastHpAt: at(-0.5), lastHp: 120, maxHp: 120, startedAt: at(-1), finished: "completed" } };
  const windows = buildBossDamageWindows(events, sessions, end);
  assert.equal(windows.hourly.self.damage, 149);
  assert.deepEqual(windows.hourly.all, { damage: 450, estimatedFinishDamage: 120 });
  for (const [period, w] of Object.entries(windows)) {
    for (const includeFinishes of [true, false]) {
      const report = buildBossHistoryReport(events, { period, to: at(0), includeFinishes, sessions });
      assert.equal(w.all.damage + (includeFinishes ? w.all.estimatedFinishDamage : 0), report.summary.bossDamage);
      assert.equal(w.self.damage, report.summary.damage);
    }
  }
});

test("rollups stay scoped to the current account and do not invent missing damage", async t => {
  const { directory, call } = await fixture(t);
  const end = Date.parse("2026-10-01T14:10:00Z");
  await call("/api/boss/start-attack", { sessionId: "s1" }, { json: { bossId: 4, mode: "pacansky" } });
  assert.equal((await readBossDamageWindows("100", end, directory)).daily.available, true);
  assert.equal((await readBossDamageWindows("101", end, directory)).weekly.available, false);
  assert.equal((await readBossDamageWindows("100", end + 8 * 86400000, directory)).weekly.available, false);
  const missing = buildBossDamageWindows([{ kind: "hit", damage: null, at: "2026-10-01T14:02:00Z" }], {}, end);
  assert.equal(missing.daily.self, null);
  assert.equal(missing.daily.all, null);
});
