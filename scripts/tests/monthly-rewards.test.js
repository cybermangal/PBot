"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { claimMonthlyReward, purchaseMonthlyDay } = require("../lib/monthly-purchase");
const { normalizeMonthlyDashboard } = require("../lib/misc-dashboard");
const { __test } = require("../lib/ui-service");
const { destination } = require("../../ui/objectives");

function calendar() {
  const calls = [];
  const data = {
    active: true,
    global: {
      year: 2026, month: 12, daysInMonth: 31,
      days: [
        { dayId: 1, action: "PrisonRun", target: 4, context: { prisonId: 1 } },
        { dayId: 2, action: "MasterSession", target: 2, context: { masterId: 13 } },
        { dayId: 23, action: "PrisonRun", target: 4, context: { prisonId: 11 } },
        { dayId: 24, action: "MasterSession", target: 3, context: { masterId: 1 } },
        { dayId: 25, action: "MasterEarnIntellect", target: 100 },
        { dayId: 26, action: "PrisonEarnAuthority", target: 400 },
      ],
      tierRewards: { 2: { currencies: { rubles: 30 } }, 5: { currencies: { chefir: 2 } } },
    },
    today: { dayId: 24, progress: 1, completed: false, todayEndMsk: "2026-12-25T00:00:00" },
    user: {
      activeDayId: 24, completedCount: 6, claimedTiers: [2, "2"], claimableTiers: [2, 5, "5", -1, "bad", 32],
      days: { 1: { expired: true }, 2: { completed: true }, 24: { progress: 0 } },
    },
    buyPriceSoapByDay: { 1: 64 },
  };
  const client = {
    get: async path => {
      assert.equal(path, "/api/monthly/state");
      return { ok: true, data };
    },
    post: async (...args) => { calls.push(args); return { ok: true, data: { success: true } }; },
  };
  return { data, client, calls, params: { year: 2026, month: 12, tier: 5 } };
}

test("today can supply missing progress and completion without making old days buyable", () => {
  const { data } = calendar();
  let view = normalizeMonthlyDashboard(data);
  assert.equal(view.today.progress, 1);
  assert.equal(view.todayEndMsk, data.today.todayEndMsk);
  assert.deepEqual(view.claimableTiers, [5]);
  assert.deepEqual(view.claimedTiers, [2]);
  assert.equal(view.days[0].evaluation.tone, "missed");
  assert.equal(view.days[2].expired, false);
  assert.equal(destination(view.today).runs, 2);
  data.today.completed = true;
  delete data.user.activeDayId;
  view = normalizeMonthlyDashboard(data);
  assert.equal(view.today.completed, true);
  assert.equal(destination(view.today), null);
  assert.equal(destination({ action: "SendStashToPlayer" }).mode, "stashes");
  assert.equal(destination({ action: "PrisonEarnAuthority", authorityPrisonId: 6 }).id, 6);
  assert.equal(destination({ action: "PrisonEarnAuthority", authorityPrisonId: 6, context: { prisonId: 3 } }).id, 3);
});

test("energy reads are limited to unfinished days from today onward", () => {
  const { data } = calendar();
  const policy = { energyTasks: true, intellectMasterId: 4, authorityPrisonId: 6 };
  const get = () => __test.collectMonthlyEnergyRequirements(data, policy);
  assert.deepEqual(get(), { masterIds: [1, 4], prisonIds: [6] });
  data.today.completed = true;
  assert.deepEqual(get().masterIds, [4]);
  policy.energyTasks = false;
  assert.deepEqual(get(), { masterIds: [], prisonIds: [] });
});

test("claim validates the offer, supports preview and never replays a POST", async () => {
  const { calls, client, params, data } = calendar();
  assert.equal((await claimMonthlyReward(client, { ...params, dryRun: true })).dryRun, true);
  assert.equal(calls.length, 0);
  assert.equal((await claimMonthlyReward(client, params)).tier, 5);
  data.user.claimedTiers.push(5);
  await assert.rejects(claimMonthlyReward(client, params), /недоступна/);
  assert.deepEqual(calls, [["/api/monthly/claim", {
    json: { Tier: 5 }, retryOnAuth: false, retryOnRateLimit: false,
  }]]);
});

test("claim rejects stale tiers, inactive months and races at the game day boundary", async () => {
  const { calls, client, params, data } = calendar();
  for (const patch of [{ tier: -2 }, { tier: 2 }, { tier: "5" }, { month: 11 }, { year: 2025 }, { tier: 3 }]) {
    await assert.rejects(claimMonthlyReward(client, { ...params, ...patch }));
  }
  data.active = false;
  await assert.rejects(claimMonthlyReward(client, params));
  data.active = true;
  data.user.activeDayId = 23;
  await assert.rejects(claimMonthlyReward(client, params));
  await assert.rejects(purchaseMonthlyDay(client, { ...params, dayId: 1, priceSoap: 64 }));
  assert.equal((await __test.executeMonthlyCheapAction({}, "1", normalizeMonthlyDashboard(data))).type, "wait");
  assert.equal(calls.length, 0);
});

test("an unsuccessful claim never looks like a reward", async () => {
  const { client, params } = calendar();
  client.post = async () => ({ ok: true, data: { success: false, message: "Тир недоступен" } });
  await assert.rejects(claimMonthlyReward(client, params), /недоступен/);
});
