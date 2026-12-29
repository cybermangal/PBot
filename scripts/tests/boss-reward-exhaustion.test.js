const test = require("node:test");
const assert = require("node:assert/strict");
const { __test } = require("../lib/ui-service");
const fs = require("node:fs");
const vm = require("node:vm");

test("exhausted missing reward stops recreating settlement for the same fight", () => {
  const started = { item: { bossId: 25, queueItemId: "old" },
    snapshot: { sessionId: "old-session", hasSession: true } };
  const task = { sessionId: "old-session", item: started.item };
  const summary = { stateReliable: true, hasSession: false, hasReward: false, rewardReady: false };
  const response = { ok: true, status: 200, data: { success: false, message: "Награда ещё не готова" } };
  assert.ok(__test.getBossAutomationSessionLossRewardContext(started, summary));
  for (const override of [{ stateReliable: false }, { hasSession: true }, { rewardReady: true }]) {
    assert.equal(__test.markBossAutomationRewardSettlementExhausted(started, task,
      { summary: { ...summary, ...override } }, response), false);
  }
  assert.equal(__test.markBossAutomationRewardSettlementExhausted(started,
    { sessionId: "other", item: { queueItemId: "other" } }, { summary }, response), false);
  assert.equal(__test.markBossAutomationRewardSettlementExhausted(started, task,
    { summary }, { ok: false, status: 503 }), false);
  assert.equal(__test.markBossAutomationRewardSettlementExhausted(started, task, { summary }, response), true);
  assert.equal(__test.getBossAutomationSessionLossRewardContext(started, summary), null);
  assert.equal(started.rewardSettledAt, undefined);
});

test("an orphaned or expired reward flag cannot block the queue indefinitely", () => {
  const runtime = { pendingReward: { key: "missing" } };
  const tasks = new Map();
  assert.equal(__test.reconcileBossRewardSettlementPending(runtime, tasks), null);
  assert.equal(runtime.pendingReward, null);
  runtime.pendingReward = { key: "live" };
  tasks.set("live", { startedAt: new Date(1000000).toISOString() });
  assert.equal(__test.reconcileBossRewardSettlementPending(runtime, tasks, 1000001), runtime.pendingReward);
  assert.equal(__test.reconcileBossRewardSettlementPending(runtime, tasks, 2000000), null);
  assert.equal(tasks.size, 0);
});

test("a cancelled reward worker cannot resurrect pending state after an in-flight GET or POST", async () => {
  const source = fs.readFileSync(require.resolve("../lib/ui-service"), "utf8");
  const worker = source.slice(source.indexOf("async function runBossRewardSettlementTask("), source.indexOf("\nfunction markBossAutomationRewardSettlementExhausted("));
  for (const phase of ["get", "get-error", "claim"]) {
    let release, entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const pending = new Promise((resolve, reject) => { release = phase === "get-error" ? reject : resolve; });
    const task = { key: "cancelled", bossId: 10, client: { bosses: { claim: async () => { entered(); return pending; } } } };
    const tasks = new Map([[task.key, task]]);
    const runtime = { pendingReward: { key: task.key } };
    const context = vm.createContext({
      bossRewardSettlementTasks: tasks, bossAutomationRuntime: runtime,
      BOSS_REWARD_BACKGROUND_RETRY_DELAYS_MS: [0], sleep: async () => {}, appendBossAutomationEvent: async () => {},
      summarizeBossAutomationItem: (value) => value, getBossAutomationSummaryFrom: (value) => value.summary,
      loadBossRuntimeSnapshot: async () => { if (phase === "claim") return { summary: { hasReward: true } }; entered(); return pending; },
      buildBossRewardSettlementTaskView: () => assert.fail("A cancelled task must not restore pendingReward"),
      recordBossAutomationClaimActivity: () => assert.fail("A cancelled task must not record a new reward"),
      getErrorMessage: (error) => error.message,
    });
    vm.runInContext(worker, context);
    const run = context.runBossRewardSettlementTask(task);
    await started;
    tasks.delete(task.key);
    runtime.pendingReward = null;
    release(phase === "get-error" ? new Error("transport") : { summary: { hasReward: true }, ok: true });
    await run;
    assert.equal(runtime.pendingReward, null);
  }
});

test("an empty bootstrap after retries frees the queue without crediting a reward", async () => {
  const started = { item: { bossId: 25, queueItemId: "old" }, snapshot: { sessionId: "s1", hasSession: true } };
  const task = { sessionId: "s1", item: started.item };
  const summary = { stateReliable: true, hasSession: false, hasReward: false, rewardReady: false };
  const { createBossClaimApi } = require("../lib/boss-claim");
  const api = createBossClaimApi(async method => {
    assert.equal(method, "GET");
    return { ok: true, status: 200, data: { success: true, state: "idle", unclaimedRewards: [] } };
  }, "exhaustion");
  const response = await api.claim();
  assert.equal(response.data.status, "no_reward");
  const mark = __test.markBossAutomationRewardSettlementExhausted;
  for (const status of ["changed", "busy", "not_ready"]) {
    assert.equal(mark(started, task, { summary }, { ...response, data: { status } }), false);
  }
  assert.equal(mark(started, task, { summary: { ...summary, rewardStatus: "not_ready" } }, response), false);
  assert.equal(mark(started, task, { summary: { ...summary, stateUnknown: true } }, response), false);
  assert.equal(mark(started, task, { summary }, response), true);
  assert.equal(__test.getBossAutomationSessionLossRewardContext(started, summary), null);
  assert.equal(started.rewardSettledAt, undefined);
});

test("processing and unreliable rewards hold the queue without a claim attempt", async () => {
  const closed = { ok: true, status: 200, data: { success: true, hasSession: false } };
  const client = { bosses: {
    checkSession: async () => closed,
    rewards: async () => ({ ok: true, status: 200, data: { success: true, status: "not_ready", retryAfterMs: 1250 } }),
    claim: async () => assert.fail("not ready"),
  } };
  const snapshot = await __test.loadBossRuntimeSnapshot(client, null);
  assert.equal(snapshot.summary.rewardStatus, "not_ready");
  assert.equal(snapshot.summary.rewardRetryAfterMs, 1250);
  assert.equal(snapshot.summary.rewardReady, false);
  assert.equal(snapshot.summary.hasReward, true);
  const pending = await __test.settleBossRewardClaim(client, 25, snapshot, {
    retryDelaysMs: [0, 0], loadSnapshot: async () => snapshot,
  });
  assert.equal(pending.pending, true);
  assert.equal(pending.attempts, 0);
  client.bosses.rewards = async () => ({ ok: false, status: 503, data: null });
  const uncertain = await __test.loadBossRuntimeSnapshot(client, null);
  assert.equal(uncertain.summary.stateReliable, false);
  assert.equal(uncertain.summary.stateUnknown, true);
});
