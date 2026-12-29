const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createBossHistoryObserver, readBattleContributions, readBossHistory } = require("../lib/boss-history");
const { asCollected, emptyDirectory, mergePlayer } = require("../lib/player-directory");
const { battleWeek } = require("../lib/battle-participants");

const at = "2026-12-23T12:00:00Z";
const current = Date.parse(at) + 3600000;
async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-battles-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let request = 0;
  let observer = createBossHistoryObserver({ accountId: "100", directory });
  return {
    directory,
    restart: () => { observer = createBossHistoryObserver({ accountId: "100", directory }); },
    send: (action, data, extra = {}) => observer({ requestId: String(++request), pathname: "/api/boss/" + action, at,
      method: ["use-weapon", "claim", "start-attack"].includes(action) ? "POST" : "GET",
      result: { ok: true, status: 200, data: { success: true, ...data } }, ...extra }),
    read: (id = "100", time = current) => readBattleContributions(id, directory, time),
  };
}
const item = (userId, totalDamage) => ({ userId, totalDamage, nickname: "Иван", photoUrl: "private" });
const session = { sessionId: "abc", bossId: 7, mode: "blotnoy", currentHp: 1200, maxHp: 2600 };

test("bootstrap, hits, the live leaderboard and the victory panel share one contribution per player and battle", async t => {
  const f = await setup(t);
  const payload = { session, friendDamage: { items: [item(101, 12), item(102, 500), item(100, 400)] } };
  await f.send("bootstrap", payload);
  const file = path.join(f.directory, "100", "participants-2026-12-21.jsonl");
  const saved = await fs.readFile(file, "utf8");
  assert.doesNotMatch(saved, /Иван|private/);
  await f.send("bootstrap", payload);
  assert.equal(await fs.readFile(file, "utf8"), saved);
  assert.deepEqual((await f.read()).get("101"), { damage: 12, battles: 1, lastAt: Date.parse(at) });
  await f.send("use-weapon", { damage: 1, friendDamageItems: [item(101, 42)] });
  await f.send("friend-damage", { sessionId: "abc", currentHp: 800, items: [item(101, 40), item("102", "600")] });
  await f.send("rewards", { rewards: { bossId: 7, sessionId: "abc", topDamage: [{ userId: 102, damage: 920 }] } });
  await f.send("claim", { rewards: { bossId: 7, topDamage: [{ userId: 101, damage: 50 }, { userId: 102, damage: 810 }] } });
  f.restart();
  await f.send("bootstrap", payload);
  await f.send("bootstrap", { session: { ...session, sessionId: "def" }, friendDamage: { items: [item(101, 100)] } });
  const result = await f.read();
  assert.equal(result.size, 2);
  assert.deepEqual(result.get("101"), { damage: 150, battles: 2, lastAt: Date.parse(at) });
  assert.equal(result.get("102").damage, 920);
  assert.equal((await f.read("200")).size, 0);
  assert.equal((await f.read("100", Date.parse("2026-12-27T21:00:00Z"))).size, 0);
  const report = await readBossHistory("100", { to: new Date(current).toISOString() }, f.directory);
  assert.equal(report.summary.damage, 1);
  assert.equal(report.summary.bossDamage, 400);
});

test("incomplete responses, other sessions, non-id rows and a stale previous week cannot inflate the numbers", async t => {
  const f = await setup(t);
  const items = [item(101, 5555)];
  await f.send("claim", { topDamage: [{ userId: 101, damage: 1 }] });
  await f.send("bootstrap", { session, friendDamage: { sessionId: "older", items } });
  await f.send("friend-damage", { items, currentHp: 1 });
  await f.send("friend-damage", { sessionId: "older", items });
  await f.send("friend-damage", { sessionId: "abc", items: [item(0, 100), item(null, 300), item(102, true), item(103, -10)] });
  await f.send("friend-damage", { sessionId: "abc", success: false, items });
  await f.send("bootstrap", { session, friendDamage: { items } }, { result: { ok: false } });
  await f.send("rewards", { rewards: { bossId: 9, topDamage: [{ userId: 101, damage: 200 }] } });
  assert.equal((await f.read()).size, 0);
  await f.send("bootstrap", { session, friendDamage: { items } }, { at: "2026-12-27T21:00:01Z" });
  assert.equal((await f.read("100", Date.parse("2026-12-27T21:01:00Z"))).size, 0);
  assert.equal(battleWeek(Date.parse("2026-12-27T20:59:59Z")), "2026-12-21");
  assert.equal(battleWeek(Date.parse("2026-12-27T21:00:00Z")), "2026-12-28");
});

test("late victory stats match the exact server start even after the session disappears", async t => {
  const f = await setup(t);
  const startedAt = "2026-12-23T11:58:19Z";
  const topDamage = [{ userId: 101, damage: 300 }, { userId: 102, damage: 77 }];
  await f.send("bootstrap", { data: { session: { ...session, startedAt } }, friendDamage: { items: [item(101, 100)] } });
  assert.equal((await f.read()).get("101").damage, 100);
  await f.send("rewards", { rewards: { bossId: 7, topDamage } });
  await f.send("rewards", { rewards: { bossId: 7, startedAt: "2026-12-23T11:57:10Z", topDamage } });
  assert.equal((await f.read()).size, 1);
  await f.send("check-session", { hasSession: false });
  await f.send("rewards", { rewards: { bossId: 7, startedAt, topDamage } });
  await f.send("rewards", { bossId: 7, startedAt, reward: [{ type: "rubles", amount: 1 }],
    topDamage: [{ userId: 103, damage: 123 }] });
  await f.send("claim", { data: { sessionId: "abc", bossId: 7 }, topDamage: [{ userId: 102, damage: 85 }] });
  assert.equal((await f.read()).get("101").damage, 300);
  assert.equal((await f.read()).get("101").battles, 1);
  assert.equal((await f.read()).get("102").damage, 85);
  assert.equal((await f.read()).get("103").damage, 123);
});

test("pending rewards and confirmed claim count the same players once and ignore unrelated sessions", async t => {
  const f = await setup(t);
  const reward = { sessionId: "test-reward", bossId: 7, startedAt: "2026-12-23T11:40:00Z",
    topDamage: [{ userId: 100, damage: 1 }, { userId: 101, damage: 77 }] };
  const pending = { state: "reward", hasReward: true, claimId: "test-reward", reward };
  await f.send("bootstrap", pending);
  await f.send("bootstrap", pending);
  await f.send("claim", { success: true, status: "not_ready", rewards: { ...reward, topDamage: [{ userId: 101, damage: 800 }] } });
  assert.equal((await f.read()).get("101").damage, 77);
  f.restart();
  await f.send("claim", { status: "claimed", rewards: { ...reward, topDamage: [{ userId: 101, damage: 85 }] } });
  await f.send("bootstrap", pending);
  assert.equal((await f.read()).get("101").damage, 85);
  assert.equal((await f.read()).get("101").battles, 1);
  assert.equal((await f.read()).size, 1);
});

test("battle values are separate from weekly totals even in filtering and sorting", () => {
  const directory = emptyDirectory();
  for (const id of ["1", "2", "3", "4"]) mergePlayer(directory, { userId: id }, "friend-profiles", at);
  const weekly = new Map([["1", { weeklyDamage: 140 }], ["4", { weeklyDamage: 0 }]]);
  const contributions = new Map([["1", { damage: 25, battles: 1 }], ["2", { damage: 120, battles: 2 }]]);
  const get = (subset, sort = "damage") => asCollected(directory, { scope: "friends",
    friendIds: new Set(Object.keys(directory.players)), sort, weekly, contributions, subset }).uniqueIds;
  assert.deepEqual(get().ids, ["1", "2", "4", "3"]);
  assert.deepEqual(get("top").ids, ["1", "4"]);
  assert.deepEqual(get("battles", "battles").ids, ["2", "1"]);
  assert.deepEqual(get("damage").ids, ["1", "2", "4"]);
  assert.equal(get().values[1].weeklyDamage, null);
  assert.equal(get().values[1].battleDamage.damage, 120);
});

test("former friends do not get ranked for invites by partial damage from earlier battles", () => {
  const directory = emptyDirectory();
  for (const id of ["1", "2", "3"]) mergePlayer(directory, { userId: id }, "friend-profiles", at);
  const weekly = new Map([["2", { weeklyDamage: 40 }]]);
  const contributions = new Map([["1", { damage: 90, battles: 1 }], ["3", { damage: 333, battles: 2 }]]);
  const rows = (scope, subset) => asCollected(directory, { scope, compact: true, friendIds: new Set(["1"]),
    weekly, contributions, sort: "damage", subset }).uniqueIds;
  assert.deepEqual(rows("new").ids, ["2", "3"]);
  assert.equal(rows("new").values[1].battleDamage, null);
  assert.deepEqual(rows("new", "top").ids, ["2"]);
  assert.deepEqual(rows("new", "battles").ids, []);
  assert.equal(rows("friends").values[0].battleDamage.damage, 90);
  assert.equal(rows("all").values.find(row => row.userId === "3").battleDamage.damage, 333);
});
