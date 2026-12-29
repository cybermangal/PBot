"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const BossDamagePlan = require("../../ui/boss-damage-plan");

const readUi = file => fs.readFileSync(path.resolve(__dirname, "../../ui", file), "utf8");
const source = readUi("boss-damage-queue.js") + "\n" + readUi("app.js").split("bootstrap().catch")[0]
  + "\nthis.queue = BossDamageQueue; this.state = state;";

function fixture() {
  const elements = new Map();
  const storage = new Map();
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      value: "", checked: false, hidden: false, listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; },
      setAttribute() {}, querySelectorAll: () => [], focus() {}, close() { this.open = false; },
    });
    return elements.get(selector);
  }
  const context = {
    console, URLSearchParams, Set, Map, Intl, BossDamagePlan, window: {},
    document: { querySelector: element },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    setTimeout(fn) { context.scheduled = fn; }, clearTimeout() { context.scheduled = null; },
  };
  vm.runInNewContext(source, context);
  const { queue, state } = context;
  context.apiRequest = async () => ({ accountId: "123", fights: [] });
  const candidate = {
    id: 5, title: "Шайба", baseHp: 500000, remainingToday: 2, canStart: true,
    availableModes: ["pacansky", "odin", "blotnoy", "avtoritetny", "brigade"],
    availableComboModes: ["pacansky", "avtoritetny"],
    ownBossKeysOwned: 0, requiredKeys: 0, baseRewardKeysPerWin: 1, rewardKeysPerWin: 3,
    bonusKeyDamageTiers: [{ personalDamage: 10000, rewardKeys: 2 }, { personalDamage: 70000, rewardKeys: 3 }],
  };
  const drop = (key, id, poison) => ({ key, items: [{ type: "tattoo", id, combatStatsBonus: { poison } }] });
  const drops = {
    id: 5,
    battleModes: [drop("pacansky", 1, 10), drop("odin", 2, 5), drop("blotnoy", 3, 25), drop("brigade", 4, 500)],
    comboModes: [drop("pacansky", 5, 40), drop("avtoritetny", 6, 8)],
  };
  const dashboard = {
    selfUserId: "123", queue: { bosses: [candidate] }, rewards: { bosses: [drops] },
    actions: [{ key: "poison", damage: 12000 }, { key: "gunshot", damage: 5000 }],
  };
  Object.assign(state, {
    activeStorageAccountId: "123", bossDashboard: dashboard,
    bossQueueSettings: { autoQueueUseCombo: true, rulesByBossId: {} },
    bossRunQueue: [{ bossId: 99 }], bossRunQueueServerRevision: 7,
    bossComboTemplates: { "5:pacansky": { bossId: 5, comboMode: "pacansky", sequence: ["poison", "gunshot"] } },
  });
  context.applyBossComboLibrary({ mskDate: context.getMoscowDateKey(), combos: [
    { bossId: 5, comboMode: "avtoritetny", sequence: ["poison", "poison"] },
  ] });
  const input = (settings = {}) => queue.buildInput({ budget: 2000000, combo: true, ...settings });
  const build = settings => BossDamagePlan.buildPlan(input(settings));
  const select = (id, name, value) => element("#boss-damage-mode-list").listeners.change({
    target: { dataset: { damageBoss: String(id), damageRule: name }, value },
  });
  return { context, state, candidate, drops, dashboard, queue, input, build, element, select, storage };
}

test("the budget tab uses actual HP multipliers, saved combo hits and the best remaining combo pool", () => {
  const { queue, build, state, input, select } = fixture();
  const result = build();
  assert.deepEqual(result.entries.map(e => e.hp), [500000, 1500000]);
  assert.deepEqual(result.entries.map(e => e.mode), ["pacansky", "blotnoy"]);
  assert.deepEqual(result.entries.map(e => e.comboMode).sort(), ["avtoritetny", "pacansky"]);
  assert.equal(result.totals.poison, 83);
  const entries = Array.from(queue.queueEntries(result));
  assert.deepEqual(entries.map(e => e.comboSource).sort(), ["daily", "manual"]);
  assert.ok(entries.every(e => e.hitTypes.length === 2 && !e.skipCombo));
  assert.equal(input().bosses[0].choices.find(e => e.mode === "pacansky").rewardKeys, 2);
  assert.equal(input({ combo: false }).bosses[0].choices.find(e => e.mode === "pacansky").rewardKeys, 1);
  queue.bind();
  select(5, "mode", "odin");
  assert.equal(input().bosses[0].choices.find(e => e.mode === "odin").rewardKeys, 3);
  assert.equal(state.bossRunQueue[0].bossId, 99);
});

test("disabling combos suppresses hits, finishers, bonus keys and combo loot without editing the current queue", () => {
  const { queue, build, state } = fixture();
  state.bossComboTemplates["5:pacansky"].finishWithNeedle = true;
  state.bossQueueSettings.rulesByBossId[5] = { combo: "pacansky" };
  const plan = build({ combo: false });
  assert.equal(plan.totals.poison, 35);
  for (const entry of queue.queueEntries(plan)) {
    assert.equal(entry.skipCombo, true);
    assert.equal(entry.comboMode, "");
    assert.equal(entry.hitTypes, undefined);
    assert.equal(entry.finishWithNeedle, undefined);
  }
  assert.equal(state.bossRunQueue[0].bossId, 99);
  state.bossQueueSettings.rulesByBossId[5].combo = "none";
  assert.equal(build().totals.poison, 35);
});

test("only today's usable combos can earn items and a lethal prefix cannot earn a combo reward", () => {
  const { build, candidate, state } = fixture();
  candidate.comboRules = { pacansky: { length: 10 } };
  assert.equal(build().totals.poison, 43);
  state.bossComboLibrary.mskDate = "2001-01-01";
  assert.equal(build().totals.poison, 35);
  delete candidate.comboRules;
  candidate.baseHp = 10000;
  const tiny = build({ budget: 10000 });
  assert.equal(tiny.totals.poison, 10);
  assert.equal(tiny.entries[0].comboEarns, false);
  assert.equal(tiny.entries[0].comboMode, "pacansky");
});

test("a shorter combo that can finish wins a tie with an interrupted template", () => {
  const { build, candidate, state, drops } = fixture();
  candidate.baseHp = 10000;
  drops.comboModes = [];
  state.bossComboTemplates["5:pacansky"].sequence = ["gunshot", "poison"];
  const plan = build({ budget: 10000 });
  assert.equal(plan.entries[0].comboMode, "pacansky");
  assert.equal(plan.entries[0].comboEarns, true);
});

test("personal tattoo thresholds use combo hits instead of the total damage budget", () => {
  const { build, drops, state, queue, select } = fixture();
  state.bossRunQueueModeOverrides = { 5: "pacansky" };
  drops.comboModes = [];
  const group = drops.battleModes[0];
  group.damageScaling = { enabled: true, thresholds: [17000, 24000, 25000] };
  group.items = Array.from({ length: 5 }, (_, i) => ({ ...group.items[0], id: i + 10 }));
  const plan = build({ budget: 500000 });
  assert.equal(plan.entries[0].comboMode, "avtoritetny");
  assert.equal(plan.entries[0].extraTattoos, 2);
  assert.equal(plan.totals.poison, 30);
  queue.bind();
  select(5, "combo", "pacansky");
  assert.equal(build({ budget: 500000 }).totals.poison, 20);
  assert.equal(build({ budget: 500000, combo: false }).totals.poison, 10);
});

test("six battle defaults are independent of HP, absence of a combo and the ordinary queue's global preferences", () => {
  const { state, dashboard, candidate, input, queue, element } = fixture();
  const normal = ["pacansky", "blotnoy", "avtoritetny"];
  state.bossQueueSettings.autoQueueUseCombo = false;
  state.bossQueueSettings.autoQueueComboMode = "avtoritetny";
  state.bossQueueSettings.rulesByBossId[5] = { combo: "avtoritetny" };
  queue.reset();
  assert.equal(element("#boss-damage-combo").checked, true);
  dashboard.queue.bosses = [5, 6, 10, 11, 15, 21, 25].map(id => ({
    ...candidate, id, availableComboModes: id === 11 ? [] : candidate.availableComboModes,
  }));
  assert.deepEqual([...new Set(input().bosses.find(b => b.id === 5).choices.map(f => f.comboMode))].sort(), ["avtoritetny", "pacansky"]);
  const modes = () => Object.fromEntries(input({ combo: false, budget: 1e10 }).bosses.map(row =>
    [row.id, Array.from(row.choices, f => f.mode)]));
  const expected = { 5: normal, 6: normal, 10: ["odin"], 11: ["odin"], 15: normal, 21: ["blotnoy"], 25: normal };
  for (const hp of [300000, 1000000, 1000001, 20000000]) {
    for (const boss of dashboard.queue.bosses) boss.baseHp = hp;
    assert.deepEqual(modes(), expected);
  }
  state.bossRunQueueModeOverrides = { 25: "brigade" };
  assert.deepEqual(modes()[25], ["brigade"]);
  state.bossQueueSettings.rulesByBossId[10] = { autoKillSolo: false };
  assert.equal(input({ budget: 1e10 }).bosses.find(b => b.id === 10).choices[0].autoKillSolo, false);
  assert.equal(state.bossQueueSettings.autoQueueUseCombo, false);
});

test("the solo preview distinguishes manual finishing from auto-kill even without a combo", () => {
  const { queue, element, state, candidate, drops, context, build } = fixture();
  candidate.id = drops.id = 11;
  candidate.title = "Раиса";
  candidate.availableComboModes = [];
  state.bossQueueSettings.rulesByBossId[11] = { autoKillSolo: false };
  queue.bind();
  queue.reset();
  element("#boss-queue-auto-dialog").open = true;
  element("#boss-damage-budget").value = "1 млн";
  queue.select(true);
  context.scheduled();
  assert.match(element("#boss-damage-estimate").innerHTML, /Без автодобивания — Раиса/);
  assert.match(element("#boss-damage-preview").innerHTML, /без комбо · добивание вручную/);
  const [entry] = queue.queueEntries(build());
  assert.equal(entry.autoKillSolo, false);
  assert.equal(entry.skipCombo, true);
  state.bossQueueSettings.rulesByBossId[11].autoKillSolo = true;
  queue.refresh();
  context.scheduled();
  assert.doesNotMatch(element("#boss-damage-estimate").innerHTML, /Без автодобивания/);
  assert.match(element("#boss-damage-preview").innerHTML, /без комбо · автодобивание/);
});

test("manual modes recalculate the budget for every repeat and can bring an excluded boss back", () => {
  const { queue, select, context, element, build, input, state } = fixture();
  queue.bind();
  queue.reset();
  element("#boss-queue-auto-dialog").open = true;
  element("#boss-damage-budget").value = "1 млн";
  queue.select(true);
  context.scheduled();
  const modes = element("#boss-damage-mode-list");
  assert.match(modes.innerHTML, /Режим боя · Шайба/);
  const old = state.bossRunQueue;
  select(5, "mode", "blotnoy");
  assert.equal(element("#boss-damage-apply").disabled, true);
  assert.match(element("#boss-damage-status").textContent, /1\D500\D000/);
  assert.match(modes.innerHTML, /вне плана/);
  select(5, "mode", "odin");
  context.scheduled();
  assert.equal(element("#boss-damage-apply").disabled, false);
  const plan = build({ budget: 1000000 });
  assert.equal(plan.entries.length, 2);
  assert.equal(plan.spent, 1000000);
  assert.ok(plan.entries.every(entry => entry.mode === "odin" && entry.rewardKeys === 3));
  assert.deepEqual(plan.entries.map(e => e.comboMode).sort(), ["avtoritetny", "pacansky"]);
  select(5, "combo", "pacansky");
  assert.ok(input().bosses[0].choices.every(e => e.mode === "odin" && e.comboMode === "pacansky"));
  select(5, "combo", "none");
  const noCombo = Array.from(queue.queueEntries(build()));
  assert.ok(noCombo.length && noCombo.every(e => e.mode === "odin" && e.skipCombo && !e.hitTypes));
  assert.equal(state.bossRunQueue, old);
});

test("per-account damage rules survive reload, allow explicit Auto and reset without changing the ordinary queue", () => {
  const { state, candidate, dashboard, drops, queue, element, select, input, storage } = fixture();
  candidate.id = drops.id = 10;
  state.bossRunQueueModeOverrides = { 10: "blotnoy" };
  const modes = () => [...new Set(input().bosses[0].choices.map(f => f.mode))];
  queue.bind();
  queue.reset();
  assert.deepEqual(modes(), ["odin"]);
  select(10, "mode", "auto");
  queue.reset();
  assert.deepEqual(modes(), ["pacansky", "blotnoy", "avtoritetny"]);
  assert.equal(storage.size, 1);
  assert.equal(state.bossRunQueueModeOverrides[10], "blotnoy");
  state.activeStorageAccountId = dashboard.selfUserId = "456";
  queue.reset();
  assert.deepEqual(modes(), ["odin"]);
  select(10, "mode", "avtoritetny");
  state.activeStorageAccountId = dashboard.selfUserId = "123";
  queue.reset();
  assert.deepEqual(modes(), ["pacansky", "blotnoy", "avtoritetny"]);
  element("#boss-damage-reset").listeners.click();
  assert.deepEqual(modes(), ["odin"]);
  assert.ok([...storage.values()].every(s => !/hitTypes|sequence|token|initData/i.test(s)));
});

test("auto combo prefers a shorter equivalent chain and rejects a lethal prefix even with more keys", () => {
  const { state, candidate, drops, build, queue, select, dashboard } = fixture();
  queue.bind();
  drops.comboModes = [];
  candidate.remainingToday = 1;
  candidate.bonusKeyDamageTiers = [];
  state.bossComboTemplates["5:avtoritetny"] = {
    bossId: 5, comboMode: "avtoritetny", sequence: ["gunshot", "gunshot", "gunshot"],
  };
  const short = build({ budget: 500000 }).entries[0];
  assert.equal(short.comboMode, "pacansky");
  assert.equal(short.comboHits, 2);
  assert.equal(short.headroom, 488000);
  candidate.baseHp = 20000;
  candidate.bonusKeyDamageTiers = [{ personalDamage: 20000, rewardKeys: 3 }];
  dashboard.actions[0].damage = 30000;
  const choice = build({ budget: 20000 }).entries[0];
  assert.equal(choice.comboMode, "avtoritetny");
  assert.equal(choice.headroom, 10000);
  assert.equal(choice.rewardKeys, 1);
  select(5, "combo", "pacansky");
  const manual = build({ budget: 20000 }).entries[0];
  assert.equal(manual.comboMode, "pacansky");
  assert.equal(manual.comboEarns, false);
});

test("combo time notes use matched account, boss and mode, ignore incomplete chains and never change the plan", async () => {
  const { context, element, queue, dashboard, candidate, state } = fixture();
  candidate.remainingToday = 1;
  const data = { item: { comboMode: "pacansky", hitTypes: ["gunshot", "poison"] }, comboRewards: [{}], comboElapsedMs: 2000 };
  dashboard.automation = { recentActivity: [
    data, { ...data, comboRewards: [], comboElapsedMs: 100 }, { ...data, item: { ...data.item, skipCombo: true }, comboElapsedMs: 15000 },
  ] };
  const battle = (ms, fields) => ({
    startedAt: new Date(0).toISOString(), finishedAt: new Date(ms).toISOString(), bossId: 5, mode: "pacansky", completed: 1, ...fields,
  });
  const fights = [battle(1000), battle(5000), battle(0), battle(300, { bossId: 8 }), battle(500, { mode: "blotnoy" }),
    battle(800, { completed: 0 }), battle(300, { surrendered: 1 }), battle(300, { startedAt: null })];
  let owner = "456";
  const timing = { dataset: { damageTiming: 0 } };
  element("#boss-damage-mode-list").querySelectorAll = () => [timing];
  context.apiRequest = async (method, url) => {
    assert.equal(method, "GET");
    assert.equal(url, "/api/bosses/history?period=weekly&view=damage");
    return { accountId: owner, fights };
  };
  queue.bind();
  async function preview() {
    queue.reset();
    element("#boss-queue-auto-dialog").open = true;
    element("#boss-damage-budget").value = "500 тыс";
    queue.select(true);
    context.scheduled();
    await new Promise(resolve => setImmediate(resolve));
    return element("#boss-damage-status").textContent;
  }
  const status = await preview();
  assert.doesNotMatch(timing.innerHTML, /медиана/);
  assert.match(timing.innerHTML, /2 удара ≈ 2 с/);
  owner = "123";
  assert.equal(await preview(), status);
  assert.match(timing.innerHTML, /медиана боя 3 с/);
  assert.match(timing.innerHTML, /<strong>Короче комбо — 1 из 2 боёв<\/strong>/);
  assert.equal(state.bossRunQueue[0].bossId, 99);
});

test("no auto-buy loophole, exhausted or active entries, hidden secret bosses or cross-account rewards", () => {
  const { candidate, dashboard, input, build, state } = fixture();
  candidate.id = 3;
  dashboard.rewards.bosses[0].id = 3;
  Object.assign(candidate, { requiredKeys: 1, keySourceBossId: 2, canBuyKeys: true });
  assert.equal(build().entries.length, 0);
  candidate.keyBypassed = true;
  assert.ok(build().entries.length);
  candidate.currentSession = {};
  assert.ok(input().error);
  candidate.currentSession = null;
  candidate.remainingToday = 0;
  assert.ok(input().error);
  candidate.remainingToday = 1;
  candidate.categoryId = 4;
  assert.ok(input().error);
  state.bossRunQueueSelectedIds = new Set([3]);
  assert.equal(build().entries.length, 1);
  state.activeStorageAccountId = "456";
  assert.ok(input().error);
  state.activeStorageAccountId = "123";
  dashboard.rewards = { pending: true, bosses: [] };
  assert.ok(input().error);
});

test("a partial catalog shares the source stock across targets without duplicating keys", () => {
  const { build, candidate, dashboard, drops } = fixture();
  Object.assign(candidate, { requiredKeys: 2, keySourceBossId: 2, keysOwned: 2 });
  dashboard.queue.bosses.push({ ...candidate, id: 8 });
  dashboard.rewards.bosses.push({ ...drops, id: 8, battleModes: [
    { key: "pacansky", items: [{ type: "tattoo", id: 99, combatStatsBonus: { poison: 90 } }] },
  ] });
  assert.deepEqual(build({ combo: false }).entries.map(f => f.bossId), [8]);
  // An explicit zero on the source itself takes precedence over stale targets.
  dashboard.queue.bosses.push({ id: 2, canStart: false, ownBossKeysOwned: 0 });
  assert.deepEqual(build({ combo: false }).entries, []);
});

test("the preview explains blocked keys, missing collection data and an exhausted pool without allowing a save", async () => {
  const { context, candidate, dashboard, element, queue, drops } = fixture();
  element("#boss-queue-auto-dialog").open = true;
  element("#boss-damage-budget").value = "1 млн";
  Object.assign(candidate, { requiredKeys: 2, keysOwned: 1, keySourceBossId: 2, keySourceBossTitle: "Сизый" });
  queue.bind();
  queue.select(true);
  context.scheduled();
  const status = element("#boss-damage-status");
  assert.match(status.textContent, /ключи «Сизый» · есть 1 из 2/);
  assert.equal(element("#boss-damage-apply").disabled, true);
  dashboard.rewards.pending = true;
  queue.refresh();
  const reload = element("#boss-damage-reload");
  assert.equal(reload.hidden, false);
  context.handleBossDashboard = async () => {
    dashboard.rewards.pending = false;
    for (const group of drops.battleModes) group.items.forEach(item => { item.owned = true; });
  };
  await reload.listeners.click({ currentTarget: reload });
  context.scheduled();
  assert.equal(reload.hidden, true);
  assert.match(status.textContent, /нет недостающих вещей/);
  assert.equal(element("#boss-damage-apply").disabled, true);
  drops.battleModes.find(m => m.key === "blotnoy").items[0].owned = false;
  queue.refresh();
  context.scheduled();
  assert.match(status.textContent, /Нужно хотя бы 1\D500\D000 урона/);
});

test("preview never posts, a changed inventory invalidates it and only a fresh plan is submitted with the account and revision", async () => {
  const { context, element, state, queue, dashboard, drops } = fixture();
  const dialog = element("#boss-queue-auto-dialog");
  dialog.open = true;
  element("#boss-damage-budget").value = "2 млн";
  element("#boss-damage-combo").checked = true;
  const apply = element("#boss-damage-apply");
  const calls = [];
  context.setBossQueueBuildStatus = busy => { state.bossQueueBuilding = busy; };
  context.confirmBossRunQueueSoloWarning = async () => true;
  context.handleBossDashboard = async options => {
    assert.equal(options.fast, undefined);
    assert.equal(options.refreshCombos, true);
    return dashboard;
  };
  context.syncBossAutomationState = async (data, options) => {
    calls.push({ data, options });
    return { queueUpdate: { accepted: true } };
  };
  context.appendLog = () => {};
  state.bossAuto.autoStartNext = false;
  queue.bind();
  queue.select(true);
  context.scheduled();
  assert.equal(apply.disabled, false);
  assert.match(element("#boss-damage-preview").innerHTML, /Не хватает сейчас/);
  assert.match(element("#boss-damage-preview").innerHTML, /За комбо/);
  assert.equal(calls.length, 0);
  drops.battleModes.find(m => m.key === "blotnoy").items[0].owned = true;
  await apply.listeners.click();
  assert.equal(calls.length, 0);
  assert.equal(state.bossRunQueue[0].bossId, 99);
  assert.equal(dialog.open, true);
  context.scheduled();
  await apply.listeners.click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].data.expectedAccountId, "123");
  assert.equal(calls[0].data.queueBaseRevision, 7);
  assert.equal(calls[0].options.includeQueue, false);
  assert.ok(calls[0].data.queue.every(row => row.mode === "pacansky"));
  assert.equal(dialog.open, false);
  assert.equal(state.bossQueueBuilding, false);
});

test("changes during confirmation, an outdated collection and a server conflict never overwrite the local queue", async () => {
  const { context, element, state, queue, dashboard } = fixture();
  const dialog = element("#boss-queue-auto-dialog");
  dialog.open = true;
  element("#boss-damage-budget").value = "2 млн";
  let submissions = 0;
  context.setBossQueueBuildStatus = busy => { state.bossQueueBuilding = busy; };
  context.handleBossDashboard = async () => dashboard;
  context.syncBossAutomationState = async () => {
    submissions++;
    return { queueUpdate: { accepted: false } };
  };
  state.bossAuto.autoStartNext = false;
  queue.bind();
  queue.select(true);
  context.scheduled();
  const apply = element("#boss-damage-apply").listeners.click;
  context.confirmBossRunQueueSoloWarning = async () => { state.bossRunQueueServerRevision++; return true; };
  await apply();
  context.confirmBossRunQueueSoloWarning = async () => { state.bossAuto.autoStartNext = true; return true; };
  await apply();
  context.confirmBossRunQueueSoloWarning = async () => true;
  dashboard.rewards.outdated = true;
  await apply();
  assert.equal(submissions, 0);
  dashboard.rewards.outdated = false;
  await apply();
  assert.equal(submissions, 1);
  assert.equal(state.bossRunQueue[0].bossId, 99);
  assert.equal(dialog.open, true);
  assert.equal(state.bossQueueBuilding, false);
});
