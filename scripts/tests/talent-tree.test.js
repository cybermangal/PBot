const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { treeFromResponse, investPoint } = require("../lib/talent-tree");
const { normalizeHeaderTalentStatus, calculateTalentProjection } = require("../lib/ui-service").__test;

function fake(t) {
  const d = {
    state: { spentPoints: 1001, unspentPoints: 3, currentDamage: 23, talentLevels: { 0: 1, 2: 5 } },
    config: [
      { id: 0, name: "Оружейник", maxLevel: 3, icon: "knife", params: { critBonusPerLevel: 0.01 } },
      { id: 1, name: "Удар", maxLevel: 2, icon: "../bad", params: { cooldownSecondsPerLevel: 120 } },
      { id: 2, name: "Сила", maxLevel: 5, params: { flatBonusPerLevel: 10 } },
    ],
    unlockedTalentIds: [0,2], maxTotalTalentPoints: 1485, requiredDamage: 121, token: "sensitive",
  };
  const writes = [];
  const client = { talents: {
    status: async () => ({ ok: true, data: { success: true, data: d } }),
    upgrade: async id => {
      writes.push(id);
      d.state.spentPoints++;
      d.state.unspentPoints--;
      d.state.talentLevels[id]++;
      d.unlockedTalentIds.push(1);
      return { ok: true, data: { success: true } };
    },
  }};
  const directory = fs.mkdtemp(path.join(os.tmpdir(), "pbot-talents-"));
  t.after(async () => fs.rm(await directory, { recursive: true, force: true }));
  const run = async (options = {}) => investPoint(client, "42", {
    expectedAccountId: "42", expectedLevel: 1, talentId: 0, dryRun: false, ...options,
  }, await directory);
  return { d, client, writes, run };
}

test("talent tree preserves zero-based IDs, normalizes bonuses and omits unrelated profile fields", async t => {
  const { client } = fake(t);
  const response = await client.talents.status();
  const tree = treeFromResponse(response, "42");
  assert.equal(tree.talents[0].id, 0);
  assert.match(tree.talents[0].icon, /^https:.*\/knife\.webp$/);
  assert.equal(tree.talents[1].icon, null);
  assert.deepEqual(tree.talents.map(n => [n.effect.step, n.effect.unit]), [[1,"%"],[-2,"мин"],[10,""]]);
  assert.equal(tree.talents[1].unlocked, false);
  assert.equal(JSON.stringify(tree).includes("sensitive"), false);
  const status = normalizeHeaderTalentStatus(response);
  assert.equal(status.isMax, false);
  assert.equal(status.maxPoints, 1485);
  assert.equal(status.remainingDamage, 98);
  const projection = calculateTalentProjection(status, { targetPoints: 1005, damage: 98 });
  assert.equal(projection.damageToTarget, 98);
  assert.equal(projection.gainedPoints, 1);
  assert.equal(projection.estimated, false);
  const next = calculateTalentProjection(status, { targetPoints: "", damage: 1e12 });
  assert.equal(next.damageToTarget, 98);
  assert.equal(next.targetPoints, 1005);
  assert.equal(next.estimatedTarget, false);
  assert.equal(next.estimatedGain, true);
  const future = calculateTalentProjection(status, { targetPoints: 1010, damage: 0 });
  assert.equal(future.estimatedTarget, true);
  assert.equal(future.estimatedGain, false);
  assert.equal(calculateTalentProjection(status, { targetPoints: 1500 }).targetPoints, 1485);
  assert.throws(() => treeFromResponse({ ok: false, data: response.data }, 42), /дерево/);
});

test("talent investments require an explicit write, correct account and level, free points and a known unlocked node", async t => {
  const { d, run, writes } = fake(t);
  assert.equal((await run({ dryRun: undefined })).allowed, true);
  await assert.rejects(run({ talentId: false }), /выберите/);
  await assert.rejects(run({ expectedAccountId: 43 }), /Аккаунт/);
  await assert.rejects(run({ expectedLevel: null }), /дерево/);
  assert.match((await run({ talentId: 1, expectedLevel: 0 })).message, /закрыт/);
  assert.match((await run({ talentId: 2, expectedLevel: 5 })).message, /максимальный/);
  assert.match((await run({ talentId: 4 })).message, /недоступен/);
  d.state.unspentPoints = 0;
  assert.match((await run()).message, /Нет свободных/);
  delete d.unlockedTalentIds;
  assert.match((await run()).message, /список/);
  assert.deepEqual(writes, []);
});

test("two simultaneous upgrades spend only one point and refresh newly unlocked nodes", async t => {
  const { writes, run } = fake(t);
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(writes, [0]);
  assert.equal(results.filter(r => r.applied).length, 1);
  assert.match(results.find(r => !r.applied).message, /изменился/);
  for (const { tree } of results) {
    assert.equal(tree.free, 2);
    assert.equal(tree.talents[0].level, 2);
    assert.equal(tree.talents[1].unlocked, true);
  }
});

test("unconfirmed investments are never repeated", async t => {
  const { run, client } = fake(t);
  let attempts = 0;
  client.talents.upgrade = async () => { attempts++; throw new Error("offline"); };
  await assert.rejects(run(), /не получен/);
  assert.equal(attempts, 1);
  client.talents.upgrade = async () => { attempts++; return { ok: true, data: { success: true } }; };
  await assert.rejects(run(), /не подтвердила/);
  assert.equal(attempts, 2);
  client.talents.upgrade = async () => { attempts++; return { ok: false, status: 429 }; };
  await assert.rejects(run(), /подождать/);
  assert.equal(attempts, 3);
});
