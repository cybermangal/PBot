"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const seed = require("../data/boss-catalog-seed.json");
const { __test: catalog } = require("../lib/boss-catalog");
const { buildBossRewards, resolveCameraOwnership } = require("../lib/boss-rewards");
const { bossDropIndex, collectionSource } = require("../lib/collection-sources");

const empty = { ownedClothing: [], ownedTattoos: [] };
const tattoo = id => ({ type: "tattoo", id });
const reference = id => seed.bosses.find(b => b.id === id);
const eligible = boss => boss.modes.filter(m => m.damageScaling?.allStepsGuaranteeDrop);
const catalogView = (bosses, wearables = [], inventory = empty) =>
  buildBossRewards({ bosses }, inventory, wearables, [], new Map());

test("catalog keeps common, personal and conditional drops separate from the mode pool", () => {
  const boss = reference(60);
  assert.equal(eligible(boss).length, 2);
  assert.deepEqual(eligible(boss).map(m => [m.key, m.damageScaling.thresholds]), [
    ["blotnoy", [28_000_000, 55_000_000]], ["avtoritetny", [36_000_000, 72_000_000]],
  ]);
  assert.equal(seed.bosses.flatMap(eligible).length, 14);
  assert.equal(seed.bosses.flatMap(b => b.globalReward?.itemDrop?.items || []).length, 294);
  assert.equal(seed.bosses.filter(b => b.soloSetReward?.requiredDamageSharePercent === 95).length, 42);
  const piece = boss.globalReward.itemDrop.items[0];
  const rewards = catalogView([boss], [{ ...piece, setName: "Гиперион" }], { ...empty, ownedTattoos: [piece.id] });
  const result = rewards.bosses[0];
  assert.deepEqual([result.total, result.collected, result.missing], [129, 1, 128]);
  assert.equal(result.globalDrop.byChance, true);
  assert.equal(result.globalDrop.items[0].setName, "Гиперион");
  assert.deepEqual([result.globalDrop.total, result.globalDrop.collected], [42, 1]);
  assert.equal(result.battleModes.some(mode => mode.items.some(item => item.id === piece.id)), false);
  assert.equal(result.comboModes.length, 0);
  assert.equal(reference(45).modes.find(m => m.key === "blotnoy").damageScaling.rublesByDamage.amount, 1000);
  assert.equal(catalogView([boss]).collected, 0, "a different account has its own progress");
});

test("global and solo rules retain public IDs and thresholds only, ignoring user state and invalid records", () => {
  const reward = { tattooId: 7, requiredDamageSharePercent: 95, setName: "Из набора", owned: true, setOwned: 3, player: {} };
  assert.deepEqual(catalog.normalizeSoloDrop(reward), {
    soloSetReward: { tattooId: 7, requiredDamageSharePercent: 95, setName: "Из набора" },
  });
  assert.deepEqual(catalog.normalizeSoloDrop({ tattooId: 1, requiredDamageSharePercent: 101 }),
    { soloSetReward: { tattooId: 1 } });
  assert.deepEqual(catalog.normalizeSoloDrop({ tattooId: -7 }), {});
  assert.deepEqual(catalog.normalizeGlobalDrop({
    byChance: true, rewards: [{ type: "tattoo", ...reward }, tattoo(-2), { type: "vbox" }, null],
  }), { itemDrop: { byChance: true, items: [tattoo(7)] } });
  assert.deepEqual(catalog.normalizeGlobalDrop({ rewards: [] }), {});
  const rule = catalog.normalizeModeRewards({
    rewardByChance: true, damageScaling: {
      enabled: true, thresholds: [0, "1000", 2000, Infinity], allStepsGuaranteeDrop: true, private: "secret",
      rublesByDamage: { amount: 10, threshold: 1000, reached: true },
    },
  });
  assert.deepEqual(rule.damageScaling.thresholds, [1000, 2000]);
  assert.deepEqual(rule.damageScaling.rublesByDamage, { amount: 10, threshold: 1000 });
  assert.equal(rule.damageScaling.allStepsGuaranteeDrop, true);
  assert.equal(rule.damageScaling.private, undefined);
  const changed = catalog.resolveBossBattleModes({ battleModes: { blotnoy: { rewards: [] } } }, reference(60));
  assert.equal(changed.modes[0].damageScaling, undefined);
  assert.equal(changed.modes[0].rewardByChance, undefined);
});

test("solo tattoos require a live solo mode and global tattoos never fill in the mode from a description", () => {
  const boss = reference(2);
  const piece = tattoo(boss.soloSetReward.tattooId);
  const solo = catalogView([boss]).bosses[0].battleModes.find(m => m.key === "odin");
  assert.equal(solo.items.find(item => item.id === piece.id).requiredDamageSharePercent, 95);
  const index = bossDropIndex(seed);
  const current = collectionSource({ ...piece, sources: [{ source: "boss", subId: "2" }] }, {}, index);
  assert.equal(current.target.battleMode, "odin");
  assert.match(current.sourceLabel, /95%/);
  const common = collectionSource({
    ...reference(60).globalReward.itemDrop.items[0],
    sources: [{ source: "boss", subId: "60" }], description: "В блатном режиме",
  }, {}, index);
  assert.equal(common.target.id, 60);
  assert.equal(common.target.battleMode, undefined);
  assert.match(common.sourceLabel, /случайная награда/);
  const noSolo = { ...boss, modes: boss.modes.filter(mode => mode.key !== "odin") };
  assert.equal(bossDropIndex({ bosses: [noSolo] }).victories.has("tattoo:" + piece.id), false);
});

test("box references follow boss IDs and active modes even with a declined name, never a similar title", () => {
  const boss = reference(39);
  const piece = { ...tattoo(300000), description: "За убийство Воркуты в авторитетном режиме",
    setName: "Беспредел", sources: [{ source: "boss", subId: "39" }] };
  const wearables = [
    piece, { ...piece, id: 300001, sources: [{ source: "boss", subId: "59" }] },
    { ...piece, id: 300002, sources: [{ source: "combo", subId: "39" }] },
    { ...piece, id: 300003, description: "В соло-режиме" },
  ];
  const box = b => catalogView([b], wearables).bosses[0].battleModes.find(mode => mode.key === "avtoritetny");
  assert.deepEqual(box(boss).items.map(item => item.id), [300000]);
  assert.equal(box(boss).items[0].viaBox, true);
  assert.equal(box({ ...boss, modes: [{ key: "avtoritetny", rewards: { items: [] } }] }).total, 0);
  const shifted = { ...boss, modes: [...boss.modes, { key: "brigade", rewards: { items: [tattoo(piece.id)] } }] };
  assert.equal(box(shifted).total, 0);
});

test("camera flags, inventory and the fallback lookup are used in order, and only unknown IDs need a request", async () => {
  const bosses = [{ id: 3, modes: [{ key: "pacansky", rewards: { items: [2,3,4].map(id => ({ type: "camera", id })) } }] }];
  const calls = [];
  const client = { post: async (url, opts) => {
    calls.push([url, opts.json.camera]);
    return { ok: true, data: { success: true, result: { camera: { 3: true } } } };
  } };
  const flags = await resolveCameraOwnership(client, { bosses }, [{ id: 2, owned: true }], { ownedCameras: [4] });
  assert.equal(calls.length, 0);
  assert.equal(flags.get(2), true);
  assert.equal(flags.get(3), false);
  assert.equal(flags.get(4), true);
  const partial = await resolveCameraOwnership(client, { bosses }, [{ id: 2, owned: false }], {});
  assert.deepEqual(calls, [["/api/player/has-items-multi", [3,4]]]);
  assert.equal(partial.get(3), true);
  const rewards = buildBossRewards({ bosses }, empty, [], [], partial);
  assert.deepEqual([rewards.total, rewards.collected], [2, 1], "unknown flags must not become missing items");
  await assert.rejects(resolveCameraOwnership({ async post() { throw Object.assign(new Error(), { code: "AUTH_SESSION_CHANGED" }); } },
    { bosses }, [], {}), { code: "AUTH_SESSION_CHANGED" });
});
