const assert = require("node:assert/strict");
const test = require("node:test");
const seed = require("../data/boss-catalog-seed.json");
const { CATEGORY_BY_ID, __test: catalog } = require("../lib/boss-catalog");
const { buildBossQueueView } = require("../lib/boss-runner");
const { getRequiredKeysForAttack, resolveKeySourceBoss } = require("../lib/boss-keys");
const { matchComboDirectoryToQueue } = require("../lib/combo-directory");
const { __test: service } = require("../lib/ui-service");

const sources = catalog.buildKeySourceCatalog([], seed.bosses);
const view = {
  ...seed,
  bosses: seed.bosses.map((boss) => ({
    ...boss,
    keys: {
      requiredForAttack: getRequiredKeysForAttack(boss.id, sources),
      sourceBossId: resolveKeySourceBoss(boss.id, sources).sourceBossId,
      ownedAttackKeys: 0,
    },
  })),
};
const queue = buildBossQueueView(view);
const candidate = (id) => queue.bosses.find((boss) => boss.id === id);

test("current seed has four categories and upgrades saved counters without restoring the retired chain", () => {
  const account = { example: true };
  const old = { account, bosses: [{ id: 1 }, { id: 2, keys: { sourceBossId: 1, requiredForAttack: 3 },
    attacks: { usedToday: 2 } }, { id: 12, comboModeKeys: [] }] };
  const updated = catalog.upgradeOldBossCatalog(old, seed);
  assert.equal(updated.account, account);
  assert.equal(updated.bosses.find((b) => b.id === 2).attacks.usedToday, 2);
  assert.equal(updated.bosses.find((b) => b.id === 12).combos.pacansky.allowedSet, "free");
  assert.equal(CATEGORY_BY_ID[4], "secret");
  assert.equal(new Set(updated.bosses.map((b) => b.id)).size, 63);
  assert.equal(updated.bosses.some((b) => b.id === 1), false);
  assert.deepEqual([...new Set(updated.bosses.map((b) => b.categoryId))].sort(), [1, 2, 3, 4]);
  for (const id of [2, 59]) {
    const keys = catalog.buildKeySourceCatalog([], updated.bosses);
    assert.equal(getRequiredKeysForAttack(id, keys), 0);
    assert.equal(resolveKeySourceBoss(id, keys).sourceBossId, null);
    assert.equal(candidate(id).canBuyKeys, false);
  }
});

test("a live free entry and an explicit new source each outrank legacy chains", () => {
  const live = catalog.buildKeySourceCatalog([
    { item: { boss: { id: 3 }, keyRequirement: null } },
    { item: { boss: { id: 2 }, keyRequirement: { requiredFromBossId: 33, requiredKeyCount: 7 } } },
  ], seed.bosses);
  assert.equal(getRequiredKeysForAttack(3, live), 0);
  assert.equal(resolveKeySourceBoss(3, live).sourceBossId, null);
  assert.equal(getRequiredKeysForAttack(2, live), 7);
  assert.equal(resolveKeySourceBoss(2, live).sourceBossId, 33);
  assert.deepEqual(catalog.normalizeKeyOffer({ keyPrice: null }), { keyPrice: null });
  assert.deepEqual(catalog.normalizeKeyOffer({}), {});
});

test("key prices and currencies come from the current game and special armbands are excluded from purchases", () => {
  const cache = { sources: { 2: { priceRubles: 1, currency: "paper" }, 9: { priceRubles: 42, currency: "rubles" } } };
  const prices = service.buildBossKeyPriceView(view, cache).sources;
  for (const [id, price, currency] of [[3, 6, "rubles"], [4, 18, "rubles"], [10, 3, "paper"], [11, 6, "paper"], [12, 18, "paper"]]) {
    const boss = candidate(id);
    const decision = service.evaluateAutoBuyKeyForBoss(view, boss, null, 98, "outdated");
    assert.equal(boss.canBuyKeys, true);
    assert.equal(decision.canBuy, true);
    assert.equal(decision.keyPriceSource, "game");
    assert.equal(decision.buyCost, price * boss.requiredKeys);
    assert.equal(decision.keyCurrency, currency);
    const visible = prices.find((row) => row.sourceBossId === boss.keySourceBossId);
    assert.deepEqual([visible.priceSource, visible.priceRubles, visible.currency], ["game", price, currency]);
  }
  assert.equal(candidate(58).canBuyKeys, false);
  assert.equal(service.evaluateAutoBuyKeyForBoss(view, candidate(58)).canBuy, false);
  assert.equal(service.evaluateAutoBuyKeyForBoss(view, { ...candidate(3), keyPrice: null }).canBuy, false);
});

test("secret encounter retains its separate damage threshold and brigade is an explicit mode", () => {
  const secret = buildBossQueueView(view, { categoryId: 4 }).bosses;
  assert.deepEqual(secret.map((boss) => boss.id), [59]);
  assert.equal(secret[0].title, "Кирпич");
  assert.equal(secret[0].baseHp, 10_000_000_000);
  for (const mode of secret[0].availableModes) {
    assert.deepEqual(secret[0].friendDamageCutByMode[mode], { threshold: 150_000_000, percent: 60 });
  }
  const live = catalog.resolveBossBattleModes({ battleModes: { pacansky: {} } }, seed.bosses.find((b) => b.id === 59));
  assert.equal(live.modes[0].friendDamageCut, undefined);
  assert.ok(candidate(18).availableModes.includes("brigade"));
  assert.notEqual(candidate(18).selectedMode, "brigade");
});

test("combo library respects actual lengths and melee requirements independently of battle modes and leaves the cache intact", () => {
  assert.deepEqual(candidate(12).availableModes, ["pacansky", "odin"]);
  assert.deepEqual(candidate(12).comboRules.blotnoy, { length: 12, allowedSet: "free" });
  const sequence = Array(8).fill("kneeEar");
  const valid = { bossId: 12, comboMode: "pacansky", sequence };
  const other = { bossId: 8, comboMode: "blotnoy", sequence: Array(15).fill("knife") };
  const library = { combos: [
    valid, other,
    { ...valid, comboMode: "avtoritetny" },
    { ...valid, sequence: [...sequence.slice(1), "knife"] },
    { ...valid, bossId: 59 },
  ] };
  const filtered = matchComboDirectoryToQueue(library, queue);
  assert.deepEqual(filtered.combos, [valid, other]);
  assert.equal(filtered.skipped, 3);
  assert.equal(library.combos.length, 5);
  assert.equal(matchComboDirectoryToQueue(library, { bosses: [] }).combos.length, 5);
});

test("catalog displays the base payout and possible stash items separately, without mixing key bonuses", () => {
  const boss = id => seed.bosses.find(item => item.id === id);
  const payouts = seed.bosses.map(service.bossVictoryLoot);
  assert.equal(payouts.filter(p => p.balances.authority > 0).length, seed.bosses.length);
  assert.equal(payouts.filter(p => p.drops.some(drop => drop.type !== "vbox")).length, 27);
  assert.deepEqual(payouts.flatMap(p => p.drops.filter(drop => drop.type === "vbox")),
    [{ mode: "avtoritetny", names: ["Ящик Воркуты"], type: "vbox" }]);
  assert.equal(service.bossVictoryLoot({ ...boss(39), modes: [] }).drops.some(drop => drop.type === "vbox"), false);
  assert.equal(service.bossVictoryLoot({ ...boss(60), modes: [{ key: "blotnoy", rewards: { byType: { vbox: 1 } } }] })
    .drops.find(drop => drop.type === "vbox").mode, "blotnoy");
  assert.deepEqual(service.bossVictoryLoot(boss(2)).balances, { authority: 30, cigarettes: 200 });
  assert.equal(service.bossVictoryLoot(boss(6)).balances.sprats, 2);
  assert.ok(service.bossVictoryLoot(boss(13)).drops.some(drop => drop.mode === "all" && drop.names.includes("Шуруп")));
  assert.deepEqual(service.bossVictoryLoot({}), { balances: {}, drops: [] });
  const [preview] = service.enrichBossRewardItems([{type: "tattoo", id: 5, previewUrl: "assets/body/превью.webp"}], []);
  assert.match(preview.previewUrl, /^https:\/\/[^/]+\.luckygem\.online\/assets\/body\//);
});

test("the December update connects every new boss to its real keys, modes and loot", () => {
  for (const [id, title, source, count, hp, authority] of [
    [63, "Шахматисты", 45, 1, 50e9, 4_800_000],
    [66, "Эмигрант", 31, 1, 200e9, 8_350_000],
    [64, "Барин", 63, 2, 270e9, 9_400_000],
  ]) {
    const boss = candidate(id);
    const raw = seed.bosses.find(row => row.id === id);
    assert.deepEqual([boss.title, boss.baseHp, raw.battleTimeSec], [title, hp, 28_800]);
    assert.deepEqual([boss.keySourceBossId, boss.requiredKeys], [source, count]);
    assert.equal(seed.bosses.find(row => row.id === source).globalReward.keys, 1);
    assert.equal(service.bossVictoryLoot(raw).balances.authority, authority);
    assert.equal(boss.canBuyKeys, false);
    assert.deepEqual(boss.availableModes, ["pacansky", "blotnoy", "avtoritetny", "odin"]);
    assert.deepEqual(boss.availableComboModes, []);
    assert.deepEqual(raw.modes.map(row => row.rewards.count), [id === 64 ? 4 : 3, 42, 42, 1]);
    assert.ok(raw.modes.every(row => row.rewards.preview.some(item => item.previewUrl)));
    assert.equal(raw.globalReward.itemDrop.items.length, 42);
  }
  const barin = seed.bosses.find(row => row.id === 64);
  assert.ok(barin.modes[0].rewards.items.some(item => item.type === "camera" && item.id === 55));
  assert.ok(candidate(55).availableModes.includes("vorovskoy"));
  const mode = seed.bosses.find(row => row.id === 55).modes.find(row => row.key === "vorovskoy");
  assert.deepEqual(mode.rewards.byType, { tattoo: 42, clothing: 1 });
  assert.equal(seed.bosses.filter(boss => boss.comboModeKeys.length).length, 11);
});

test("a stale four-category cache upgrades during a fight without overruling fresher lists", () => {
  const before = Date.parse(seed.generatedAt) - 1000;
  const after = before + 2000;
  const old = {
    generatedAt: new Date(after).toISOString(),
    categoryCheckedAt: { 1: before, 2: after, 3: before, 4: before },
    categories: seed.categories,
    bosses: seed.bosses.filter(b => b.id < 63 && b.id !== 55)
      .map(b => b.id === 45 ? { ...b, attacks: { usedToday: 2 }, globalReward: { keys: 0 } } : b),
  };
  old.bosses.push({ id: 66, title: "Перемещён", categoryId: 2, combos: {} });
  const result = catalog.upgradeOldBossCatalog(old, seed);
  const byId = id => result.bosses.find(b => b.id === id);
  assert.equal(byId(45).attacks.usedToday, 2);
  assert.equal(byId(45).globalReward.keys, 1);
  assert.equal(byId(63).title, "Шахматисты");
  assert.equal(byId(64).keyRequirement.requiredKeyCount, 2);
  assert.equal(byId(66).title, "Перемещён");
  assert.equal(byId(55), undefined);
  assert.equal(result.bosses.length, new Set(result.bosses.map(b => b.id)).size);
  assert.deepEqual(result.categories.map(c => c.count), [28, 20, 13, 1]);
  assert.deepEqual(result.categoryCheckedAt, { 2: after });
  assert.equal(catalog.upgradeOldBossCatalog(result, seed), result);
  const fresh = { ...old, categoryCheckedAt: { 1: after, 2: after, 3: after, 4: after } };
  assert.equal(catalog.upgradeOldBossCatalog(fresh, seed), fresh);
  const legacy = { ...old, categoryCheckedAt: undefined, generatedAt: new Date(before).toISOString() };
  assert.deepEqual(catalog.upgradeOldBossCatalog(legacy, seed).bosses.map(b => b.id), seed.bosses.map(b => b.id));
});
