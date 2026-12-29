"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { __test } = require("../lib/ui-service");
const { normalizePrisonAutomationState, normalizeBusinessDashboard } = require("../lib/prison-dashboard");
const { loadPrisonDetail } = require("../lib/prison-runner");
const { applyPrisonQueueEdit, mergePrisonEnergyPolicy, freeEnergyBudget, getRecoveryDecision } = require("../lib/prison-controls");
const view = require("../../ui/prison");

const energy = () => ({ energy: 2, maxEnergy: 213, energyRestoreIntervalSeconds: 300, energySoapRefillCost: 5,
  energyChefirRefillCost: 1, currencies: { chefir: 2, soap: 19 } });
const fresh = () => normalizePrisonAutomationState({
  energyPolicy: { order: "soap_chefir", allowSoap: true, soapCostConfirmed: 5, soapDailyLimit: 9,
    allowChefir: true, chefirDailyLimit: 2, chefirReserve: 1 },
});
const ok = data => ({ ok: true, status: 200, data });
const item = id => ({ queueItemId: id, goalType: "runs", targetId: 2, targetType: "prison", isDay: false, runTarget: 5 });

test("one queue edit keeps the fresh progress, supports empty start and never brings a finished entry back", () => {
  const head = { ...item("a"), completedRuns: 2, observedRuns: 27 };
  const existing = [head, item("b")];
  const queue = applyPrisonQueueEdit(existing, { type: "append", item: item("c") });
  assert.equal(queue.length, 3);
  assert.deepEqual(queue[0], head);
  assert.equal(applyPrisonQueueEdit(queue, { type: "append", item: item("c") }).length, 3);
  const next = applyPrisonQueueEdit(queue, { type: "up", queueItemId: "c", adjacentId: "b" });
  assert.deepEqual(next.map(v => v.queueItemId), ["a", "c", "b"]);
  assert.throws(() => applyPrisonQueueEdit(next, { type: "up", queueItemId: "c", adjacentId: "b" }), /изменился/);
  const removed = applyPrisonQueueEdit(next, { type: "remove", queueItemId: "a" });
  assert.throws(() => applyPrisonQueueEdit(removed, { type: "remove", queueItemId: "a" }), /изменился/);
  assert.throws(() => applyPrisonQueueEdit(queue, { type: "start", item: item("d") }), /изменился/);
  const started = applyPrisonQueueEdit([], { type: "start", item: { ...item("d"), goalType: "collection" } });
  assert.equal(started[0].goalType, "collection");
  assert.throws(() => applyPrisonQueueEdit([], { type: "append", item: { ...item("e"), runTarget: -2 } }), /Проверьте/);
  assert.equal(__test.getPrisonAutomationUpdatedQueue({queue:[]}, {keepQueue:true, targetId:5}).length, 0);
});

test("old settings and stale forms never silently enable soap or reset active day totals", () => {
  const old = normalizePrisonAutomationState({ energyPolicy: { allowSoap: true, soapDailyLimit: 99 } });
  assert.equal(old.energyPolicy.allowSoap, false);
  const saved = { dayKey: "2026-12-24", soapSpentToday: 5, chefirSpentToday: 3 };
  const edit = { dayKey: "2026-12-23", chefirSpentToday: 0, soapSpentToday: 0 };
  assert.deepEqual(mergePrisonEnergyPolicy(saved, edit, "2026-12-24"), saved);
  assert.equal(mergePrisonEnergyPolicy(saved, {}, "2026-12-25").soapSpentToday, 0);
  assert.throws(() => mergePrisonEnergyPolicy(saved, { allowSoap: true }), /стоимость/);
});

test("refill reserves the exact quoted price, honors priority and never spends a second resource in one step", async () => {
  const order = [];
  const state = fresh();
  const client = { players: {
    useSoap: async () => { order.push("soap"); return ok({ success: true, energy: 213, currencies: { soap: 14 } }); },
    useChefir: async () => { order.push("chefir"); return ok({ success: true, energy: 213 }); },
  } };
  const refill = () => __test.restorePrisonAutomationEnergyIfNeeded(client, state, energy(), 10,
    async s => order.push([s.energyPolicy.soapSpentToday, s.energyPolicy.chefirSpentToday]));
  const first = await refill();
  assert.equal(first.reason, "soap_used");
  assert.equal(first.afterEnergy, 213);
  assert.equal(first.initData.currencies.soap, 14);
  assert.equal(first.initData.currencies.chefir, 2);
  assert.deepEqual(order, [[5, 0], "soap"]);
  assert.equal((await refill()).reason, "chefir_used");
  assert.deepEqual(order, [[5, 0], "soap", [5, 1], "chefir"]);
});

test("unknown or increased costs, low balance, exhausted budgets and impossible steps cannot trigger a refill", () => {
  const p = fresh().energyPolicy;
  const decision = (data, policy = p, needed = 10) => getRecoveryDecision("soap", policy, { ...energy(), ...data }, needed);
  assert.equal(decision({ energySoapRefillCost: undefined }).reason, "soap_price_changed");
  assert.equal(decision({ energySoapRefillCost: 7 }).canUse, false);
  assert.equal(decision({ energySoapRefillCost: 7 }, { ...p, soapCostConfirmed: 7 }).price, 7);
  assert.equal(decision({ currencies: { soap: 4 } }).canUse, false);
  assert.equal(decision({}, { ...p, soapSpentToday: 5 }).canUse, false);
  assert.equal(decision({}, p, 300).reason, "required_energy_above_max");
  assert.equal(decision({ energy: 213 }).canUse, false);
  assert.equal(decision({ energy: null }).canUse, false);
  assert.equal(decision({ maxEnergy: null }).canUse, false);
  assert.equal(getRecoveryDecision("chefir", p, { ...energy(), energyChefirRefillCost: 2 }, 10).canUse, false);
});

test("unknown outcomes keep the daily reservation, explicit game refusal releases it", async () => {
  let calls = 0;
  const state = fresh();
  const client = { players: { useSoap: async () => { calls++; throw new Error("timeout"); } } };
  const refill = () => __test.restorePrisonAutomationEnergyIfNeeded(client, state, energy(), 5);
  await assert.rejects(refill(), /timeout/);
  assert.equal(calls, 1);
  assert.equal(state.energyPolicy.soapSpentToday, 5);
  state.energyPolicy.soapDailyLimit = 12;
  client.players.useSoap = async () => ok({ success: false });
  assert.equal((await refill()).used, false);
  assert.equal(state.energyPolicy.soapSpentToday, 5);
});

test("energy estimates use the account interval and overlap natural restoration with running time", () => {
  assert.deepEqual(freeEnergyBudget(energy(), { collectableEnergy: 10, dailyEnergyLimit: 50 }, 3600000),
    { todayFreeEnergy: 24, fullDayFreeEnergy: 551 });
  assert.equal(view.estimateTime(2, 5, 12, 300, 10000), 900000);
  assert.equal(view.estimateTime(2, 3, 60, 300, 10000), 590000);
  assert.equal(view.estimateTime(2, 3, 60, null, 10000), null);
  assert.equal(view.estimateTime(99, 3, 60, null, 10000), 590000);
  assert.equal(view.price({ ...energy(), stale: true }, "soap"), null);
});

test("business and queued game images resolve the game asset path", () => {
  const imageUrl = "assets/PrisonV3/Prisons/Biss/12.png";
  const business = normalizeBusinessDashboard({ businesses: [{ imageUrl, businessId: 1, prisonId: 1 }] });
  assert.match(business.items[0].imageUrl, /^https:.*\/assets\/PrisonV3/);
  const queued = normalizePrisonAutomationState({ queue: [{ ...item("a"), imageUrl }] });
  assert.equal(queued.queue[0].imageUrl, business.items[0].imageUrl);
});

test("a missing or mismatched prison response cannot be interpreted as the start of a new walk", async () => {
  const players = { prisonDetail: async () => ok({ prisonId: 3 }), prisonCheckpoints: async () => ok([]) };
  await assert.rejects(loadPrisonDetail({ players }, 1), /сверить прогресс/);
  players.prisonDetail = async () => ok({ prisonId: 1 });
  players.prisonCheckpoints = async () => ({ ok: false, status: 503, data: {} });
  await assert.rejects(loadPrisonDetail({ players }, 1), { status: 503 });
});

test("the master item receipt uses the same item and price as the confirmation", async () => {
  const entry = { itemIndex: 0, currency: "sugar", price: 5300 };
  let paid = false;
  const client = { masters: {
    enter: async () => ok({ data: { masterId: 16, itemsOwned: [paid] }, itemsCatalog: [entry] }),
    buyItem: async () => { paid = true; return ok({ success: true }); },
  }, players: { init: async () => ok({ currencies: { sugar: 5300 } }) } };
  await assert.rejects(__test.buyMissingMasterItemsWithClient(client, 16, { expectedItems: [{ ...entry, price: 500 }] }), /цена/);
  assert.equal(paid, false);
  assert.equal((await __test.buyMissingMasterItemsWithClient(client, 16, { expectedItems: [entry] })).ok, true);
  assert.equal(paid, true);
});

test("completed steps update the previous zone, preserve the next target and only carry progress", () => {
  const { prisonStepProgress } = require("../lib/prison-controls");
  const walked = item("a");
  const progress = { runs: 18, currentCheckpointIndex: 1, clicksInCheckpoint: 3 };
  const action = { type: "run", ...prisonStepProgress(walked, { ...progress, reward: 9, unrelated: true }) };
  assert.deepEqual(action.progress, progress);
  const checkpoints = [{ clicksRequired: 5 }, { clicksRequired: 8 }];
  const current = { day: { runs: 3 }, night: { runs: 17 }, checkpoints: { night: checkpoints } };
  const cost = { prisonId: 2, night: { run: {}, checkpoints } };
  const training = { checkpoints, completed: [true, false], runs: 1 };
  const state = {
    prisonAutomation: { targetId: 3, isDay: true },
    prisonDashboard: { prisons: [{ id: 2 }, { id: 3 }], masters: [{ id: 2, training }] },
    prisonDetail: { prisonId: 2, view: current }, prisonCosts: { prisons: [cost] },
  };
  assert.equal(view.applyStepProgress(state, action).id, 2);
  assert.equal(current.night.remainingClicks, 5);
  assert.equal(current.night.runs, 18);
  assert.deepEqual(current.night, cost.night.run);
  assert.deepEqual(current.day, { runs: 3 });
  assert.equal(training.runs, 1);
  assert.equal(state.prisonAutomation.targetId, 3);
  view.applyStepProgress(state, { ...action, targetType: "master" });
  assert.equal(training.runs, 18);
  assert.deepEqual(training.completed, [true, false]);
  assert.equal(view.applyStepProgress(state, { ...action, progress: { runs: 0 } }), null);
  assert.equal(view.applyStepProgress(state, { ...action, type: "wait" }), null);
  assert.equal(prisonStepProgress(walked, null).progress, null);
});
