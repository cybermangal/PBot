"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildPlan, parseBudget } = require("../../ui/boss-damage-plan");

function item(id, poison = 0, gunshot = 0, knife = 0) {
  return { type: "tattoo", id, combatStatsBonus: { poison, gunshot, knife } };
}
function boss(id, hp, items, options = {}) {
  return {
    id, limit: 1, stock: 0,
    choices: [{ mode: "pacansky", hp, rewardKeys: 1 }],
    rewards: { battleModes: [{ key: "pacansky", missing: items }] },
    ...options,
  };
}

test("damage budget accepts large integers and Russian unit suffixes without rounding or truncating input", () => {
  for (const [raw, number] of [["123 456 789", 123456789], ["1,52 млрд", 1520000000],
    [" 2.5 МЛН ", 2500000], ["1\u202f000 тыс", 1000000], ["3000000000000", 3e12], ["9.5 трлн", 9.5e12]]) {
    assert.equal(parseBudget(raw), number);
  }
  for (const raw of ["", "0", "1.25", "-42", "1e9", "2 млн руб.", "1 00", "0.0000001 млн", "9007199254740992"]) {
    assert.equal(parseBudget(raw), null, raw);
  }
});

test("global optimum beats both the cheapest-first and the best individual poison per HP", () => {
  const bosses = [
    boss(1, 1, [item(1, 1)]), boss(2, 6, [item(2, 13)]),
    boss(3, 5, [item(3, 10)]), boss(4, 5, [item(4, 10)]),
  ];
  const result = buildPlan({ budget: 10, bosses });
  assert.deepEqual(result.entries.map(row => row.bossId), [3, 4]);
  assert.equal(result.spent, 10);
  assert.equal(result.remaining, 0);
  assert.equal(result.totals.poison, 20);
  assert.ok(!bosses[0].choices[0].pools, "preview must leave the catalog intact");
});

test("poison wins first, gunshot breaks ties before knife, a cheaper equal result wins", () => {
  const bosses = [
    boss(1, 900, [item(1, 0, 100000, 100000)]),
    boss(2, 880, [item(2, 1, 1, 900)]), boss(3, 990, [item(3, 1, 2)]),
    boss(4, 960, [item(4, 1, 2)]), boss(5, 800, [item(5, 10000)], { limit: 0 }),
  ];
  const result = buildPlan({ budget: 1000, bosses });
  assert.deepEqual(result.entries.map(row => row.bossId), [4]);
  assert.equal(result.remaining, 40);
  assert.deepEqual(buildPlan({ budget: 799, bosses }).entries, []);
  assert.throws(() => buildPlan({ budget: NaN, bosses }), RangeError);
});

test("the planner spends one key balance across siblings, includes prerequisite costs and rolls back unneeded farms", () => {
  const bosses = [
    boss(1, 10, [], { limit: 2, stock: 1 }),
    boss(2, 30, [item(2, 10)], { required: 2, source: 1 }),
    boss(3, 60, [item(3, 100)], { required: 2, source: 1 }),
    boss(4, 100, [item(4, 1000)], { required: 1, source: 3 }),
  ];
  const ids = budget => buildPlan({ budget, bosses }).entries.map(f => f.bossId);
  assert.deepEqual(ids(39), []);
  assert.deepEqual(ids(69), [1, 2]);
  assert.deepEqual(ids(70), [1, 3]);
  assert.deepEqual(ids(169), [1, 3]);
  assert.deepEqual(ids(170), [1, 3, 4]);
  assert.deepEqual(ids(999), [1, 3, 4]);
  bosses[0].limit = 0;
  assert.deepEqual(ids(999), []);
  bosses[0].stock = 2;
  assert.deepEqual(ids(999), [3, 4], "keys in stock also count for an unselected source");
});

test("the shorter route wins when a direct fight and a key chain have identical costs and rewards", () => {
  const source = boss(1, 4, []);
  source.choices.push({ mode: "blotnoy", hp: 12, rewardKeys: 1 });
  source.rewards.battleModes.push({ key: "blotnoy", missing: [item(10, 2, 3)] });
  const target = boss(2, 8, [item(20, 2, 3)], { source: 1, required: 1 });
  const result = buildPlan({ budget: 25, bosses: [source, target] });
  assert.deepEqual(result.entries.map(e => e.mode), ["blotnoy"]);
});

test("key timing is checked at the actual mode HP, including ties and self-sourced keys", () => {
  const source = boss(9, 60, [item(9, 1)], { choices: [
    { mode: "pacansky", hp: 60, rewardKeys: 1 }, { mode: "blotnoy", hp: 180, rewardKeys: 3 },
  ] });
  const target = boss(2, 60, [item(2, 20)], { required: 2, source: 9 });
  const plan = () => buildPlan({ budget: 1000, bosses: [target, source] });
  assert.deepEqual(plan().entries.map(e => e.bossId), [9]);
  source.stock = 1;
  assert.deepEqual(plan().entries.map(e => e.bossId), [9, 2]);
  assert.deepEqual(plan().entries.map(e => e.hp), [60, 60]);
  source.stock = 0;
  target.choices[0].hp = 200;
  assert.deepEqual(plan().entries.map(e => e.hp), [180, 200]);
  const self = boss(19, 1, [item(7, 1), item(8, 1), item(9, 1)], { source: 19, required: 2, stock: 1, limit: 3 });
  assert.equal(buildPlan({ budget: 10, bosses: [self] }).entries.length, 0);
  self.stock = 3;
  assert.equal(buildPlan({ budget: 10, bosses: [self] }).entries.length, 2);
});

test("a self-funded source cannot spend its own entry fee on an earlier target", () => {
  const source = boss(1, 100, [item(1, 10)], { source: 1, required: 2, stock: 3 });
  const target = boss(2, 60, [item(2, 20)], { source: 1, required: 2 });
  const ids = () => buildPlan({ budget: 300, bosses: [target, source] }).entries.map(f => f.bossId);
  assert.deepEqual(ids(), [2]);
  target.choices[0].hp = 100;
  assert.deepEqual(ids(), [1, 2]);
  target.choices[0].hp = 105;
  assert.deepEqual(ids(), [1, 2]);
});

test("one roll per missing pool, solo tattoo, global and combo are independent and capped", () => {
  const b = boss(5, 50, [], { limit: 7 });
  b.choices = [{ hp: 50, mode: "odin", comboMode: "avtoritetny" }];
  b.rewards = {
    globalDrop: { missing: [item(4, 2)] },
    battleModes: [{ key: "odin", items: [
      item(1, 10), item(2, 20), item(1, 10), { ...item(3, 5), requiredDamageSharePercent: 95 },
      { ...item(10, 1000), owned: true },
    ] }],
    comboModes: [{ key: "avtoritetny", missing: [item(5, 1, 2), item(6, 1, 4)] }],
  };
  const once = buildPlan({ budget: 50, bosses: [b] });
  assert.equal(once.totals.poison, 23);
  assert.equal(once.totals.gunshot, 3);
  const full = buildPlan({ budget: 500, bosses: [b] });
  assert.equal(full.entries.length, 2);
  assert.equal(full.totals.poison, 39);
  assert.equal(full.totals.gunshot, 6);
  b.choices[0].comboEarns = false;
  assert.equal(buildPlan({ budget: 50, bosses: [b] }).totals.poison, 22);
});

test("overlapping rewards across bosses or modes are counted once by type and ID", () => {
  const a = boss(1, 10, [item(42, 30)]);
  const b = boss(2, 20, [item(42, 30)]);
  const c = boss(3, 20, [{ ...item(42, 9), type: "clothing" }]);
  a.rewards.globalDrop = { missing: [item(42, 30)] };
  const result = buildPlan({ budget: 50, bosses: [a, b, c] });
  assert.equal(result.totals.poison, 39);
  assert.deepEqual(result.entries.map(e => e.bossId), [1, 3]);
});

test("damage thresholds only add tattoos, respecting remaining pool sizes and separate box rewards", () => {
  const b = boss(1, 30, [
    item(1, 6), item(2, 12), { ...item(3, 0, 30), type: "clothing" }, { ...item(4, 9), viaBox: true },
  ], { limit: 6 });
  const plan = budget => buildPlan({ budget, bosses: [b] });
  assert.equal(plan(30).totals.poison, 15);
  b.choices[0].extraTattoos = 1;
  assert.equal(plan(30).totals.poison, 24);
  assert.equal(plan(30).totals.gunshot, 10);
  assert.equal(plan(60).totals.poison, 27);
  assert.equal(plan(180).totals.gunshot, 30);
  assert.equal(plan(180).entries.length, 3);
  b.choices[0].extraTattoos = 10;
  assert.equal(plan(30).totals.poison, 27);
  assert.equal(plan(30).totals.gunshot, 10);
});

test("the same daily limit covers different modes and exhausted modes are only replayed for keys", () => {
  const source = boss(1, 10, [item(1, 5)], { limit: 3 });
  source.choices.push({ mode: "blotnoy", hp: 30, rewardKeys: 1 });
  source.rewards.battleModes.push({ key: "blotnoy", missing: [item(2, 7)] });
  const target = boss(2, 100, [item(3, 20)], { required: 3, source: 1 });
  const bosses = [source, target];
  assert.deepEqual(buildPlan({ budget: 129, bosses }).entries.map(e => e.hp), [10, 30]);
  assert.deepEqual(buildPlan({ budget: 130, bosses }).entries.map(e => e.hp), [10, 10, 10, 100]);
  assert.deepEqual(buildPlan({ budget: 150, bosses }).entries.map(e => e.hp), [10, 10, 30, 100]);
  source.limit = 2;
  assert.deepEqual(buildPlan({ budget: 1000, bosses }).entries.map(e => e.hp), [10, 30]);
});

// An independent exhaustive oracle for small catalogs. Each pool has one
// piece, so a second win can pay keys but cannot pay the same bonus again.
function bruteForce(bosses, budget) {
  const choices = bosses.flatMap(b => b.choices.map((choice, index) => ({
    ...choice, b, item: b.rewards.battleModes[index].missing[0],
  }))).sort((a, b) => a.hp - b.hp || a.b.id - b.b.id);
  const keys = bosses.map(b => b.stock);
  const remaining = bosses.map(b => b.limit);
  const used = new Set();
  let best = [0, 0, 0, 0, 0, 0];
  function visit(first, hp, n, poison, gunshot, knife) {
    const next = [poison, gunshot, knife, used.size, -hp || 0, -n || 0];
    const different = next.findIndex((v, i) => v !== best[i]);
    if (different >= 0 && next[different] > best[different]) best = next;
    for (let i = first; i < choices.length; i++) {
      const { b, item, hp: cost, rewardKeys } = choices[i];
      if (hp + cost > budget) break;
      if (!remaining[b.id - 1] || (b.required && keys[b.source - 1] < b.required)) continue;
      const bonus = item && !used.has(item) ? item.combatStatsBonus : null;
      if (bonus) used.add(item);
      remaining[b.id - 1]--;
      if (b.required) keys[b.source - 1] -= b.required;
      keys[b.id - 1] += rewardKeys;
      visit(i, hp + cost, n + 1, poison + (bonus?.poison || 0), gunshot + (bonus?.gunshot || 0), knife + (bonus?.knife || 0));
      keys[b.id - 1] -= rewardKeys;
      if (b.required) keys[b.source - 1] += b.required;
      remaining[b.id - 1]++;
      if (bonus) used.delete(item);
    }
  }
  visit(0, 0, 0, 0, 0, 0);
  return best;
}

test("damage optimizer matches exhaustive legal queues with competing keys, mode HP and daily limits", () => {
  let seed = 127;
  const rand = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  for (let iteration = 0; iteration < 400; iteration++) {
    const budget = 1 + rand(48);
    const bosses = Array.from({ length: 3 + rand(3) }, (_, index) => {
      const id = index + 1;
      const hp = 1 + rand(9);
      const source = index ? 1 + rand(index) : 0;
      const choices = ["pacansky", "blotnoy"].map((mode, j) => ({ mode, hp: hp * (1 + 2 * j), rewardKeys: rand(3) }));
      return {
        id, stock: rand(4), source, required: source ? rand(4) : 0, limit: 1 + rand(2), choices,
        rewards: { battleModes: choices.map(({ mode }, j) => ({
          key: mode, missing: rand(4) ? [item(10 * id + j, rand(4), rand(5), rand(2))] : [],
        })) },
      };
    });
    const plan = buildPlan({ budget, bosses });
    const { poison, gunshot, knife, items } = plan.totals;
    assert.deepEqual([poison, gunshot, knife, items, -plan.spent || 0, -plan.entries.length || 0],
      bruteForce(bosses, budget), "catalog " + iteration + " with budget " + budget);
    assert.ok(plan.entries.every((e, i, all) => i === 0 || e.hp >= all[i - 1].hp));
    assert.equal(plan.entries.reduce((n, e) => n + e.hp, 0), plan.spent);
    assert.ok(plan.remaining >= 0);
  }
});
