const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  normalizeZarubaState, normalizeZarubaTasks, describeZarubaRound, createProPrisonFeatureService,
} = require("../lib/pro-prison-features");

const ok = data => ({ ok: true, status: 200, data });
const settings = () => ({
  progress: { level: 46, xp: 495, need: 500 },
  balances: { signet: 22, ore_signet: 8 },
  skipSoapCost: 7,
  limits: {
    vorovskoy: { used: 0, max: 15, left: 15 },
    blat: { used: 12, max: 15, left: 3 },
    avtoritet: { used: 1, max: 15, left: 14 },
  },
  modes: [
    { mode: 2, unlocked: true, unlockLevel: 30, rewardSignet: 20 },
    { mode: 1, unlocked: true, unlockLevel: 1, rewardSignet: 10 },
    { mode: 4, unlocked: false, unlockLevel: 120, rewardSignet: 54 },
    { mode: 3, unlocked: false, unlockLevel: 60, rewardSignet: 35 },
  ],
  active: null, pendingReward: null,
});
const active = () => ({ mode: 2, startUnix: Math.floor(Date.now() / 1000) - 100, endUnix: Math.floor(Date.now() / 1000) + 60,
  participants: [{ userId: 9526, nickname: "private-name" }],
  tasks: [
    { taskId: "money", type: 10, title: "Заработай 2 200 папирос", currentAmount: 2200, requiredAmount: 2200, status: 1 },
    { taskId: "fight", type: 6, title: "Нанеси урон боссу", bossId: 13, currentAmount: 1000, requiredAmount: 2000, status: 0 },
  ] });

async function fixture(t) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-zaruba-state-"));
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));
  const state = settings();
  const calls = [];
  const client = {
    bosses: {
      bootstrap: async () => {
        calls.push("bootstrap");
        return ok({ state: "active", session: { bossId: 60, title: "Ява", private: "private-info" },
          weaponStatsEffective: { counts: { knife: 1 }, damage: { knife: 2000 } } });
      },
    },
    zaruba: {
      state: async () => ok(structuredClone(state)),
      skip: async id => { calls.push("skip " + id); state.active.tasks[1].status = 2; return ok({ success: true }); },
      start: async () => { calls.push("start"); return ok({ success: true }); },
      claim: async () => { calls.push("claim"); state.active = state.pendingReward = null; return ok({ success: true }); },
    },
  };
  const service = createProPrisonFeatureService({
    stateDir,
    withContext: async (_, cb) => cb({ client, selfUserId: "25" }),
    enqueueZarubaTask: async () => { calls.push("enqueue"); return { queued: true }; },
    reconcileZarubaQueues: async tasks => { calls.push("reconcile " + tasks.length); },
    executeZarubaDirectTask: async () => { calls.push("direct"); },
  });
  return { service, state, calls, client };
}

test("a non-confirmed skip blocks that round only, even when the game reuses task numbers", async t => {
  const { service, state, client, calls } = await fixture(t);
  state.active = active();
  client.zaruba.skip = async () => { calls.push("sent"); throw new Error("timeout"); };
  const skip = async () => {
    const snapshot = await service.getZarubaDashboard();
    return service.runZarubaAction({ action: "skip", dryRun: false, confirmed: true, taskId: "fight",
      maxSoap: 7, expectedStateVersion: snapshot.stateVersion });
  };
  await assert.rejects(skip(), /timeout/);
  state.active.endUnix += 60;
  const pending = (await service.getZarubaDashboard()).task;
  assert.equal(pending.skipPending, true);
  assert.equal(pending.automationPolicy.allowed, false);
  await assert.rejects(skip(), /уже отправлен/);
  state.active.startUnix += 10;
  assert.equal((await service.getZarubaDashboard()).task.skipPending, false);
  await assert.rejects(skip(), /timeout/);
  assert.equal(calls.filter(item => item === "sent").length, 2);
});

test("numeric modes resolve named quotas in any response order and keep real levels and rewards", () => {
  const data = settings();
  const result = normalizeZarubaState(ok(data));
  assert.deepEqual(result.modes.map(m => [m.name, m.reward, m.remaining, m.unlockLevel]), [
    ["Блатной", 20, 3, 30], ["Пацанский", 10, null, 1],
    ["Воровской", 54, 15, 120], ["Авторитетный", 35, 14, 60],
  ]);
  assert.match(result.modes[2].lockReason, /120/);
  data.limits.blat = { max: 10, used: 10 };
  assert.equal(normalizeZarubaState(ok(data)).modes[0].exhausted, true);
  data.limits.blat = { left: 0, max: 5 };
  assert.equal(normalizeZarubaState(ok(data)).modes[0].used, 5);
});

test("active round matches game partial progress, marks skipped tasks closed and strips unrelated participants", async t => {
  const { service, state } = await fixture(t);
  state.active = active();
  const d = await service.getZarubaDashboard();
  assert.equal(d.selfUserId, "25");
  assert.deepEqual([d.round.done, d.round.total, d.round.percent], [1, 2, 75]);
  assert.equal(d.round.active, true);
  assert.equal(d.round.canClaim, false);
  assert.equal(d.task.skipCostSoap, 7);
  assert.deepEqual(d.task.execution.currentBoss, { id: 60, title: "Ява" });
  assert.equal(d.tasks[0].knowledge.source, "built-in");
  assert.equal(d.tasks[0].objective, "cigarettes");
  assert.doesNotMatch(JSON.stringify(d), /private-name|private-info/);
  state.active.participants = [];
  assert.equal((await service.getZarubaDashboard()).stateVersion, d.stateVersion);
  state.active.tasks[1].status = 2;
  const complete = await service.getZarubaDashboard();
  assert.equal(complete.round.claimReady, true);
  assert.equal(complete.round.canClaim, true);
  assert.equal(complete.round.percent, 100);
  assert.equal(complete.round.active, false);
});

test("skip uses the actual root price, checks changes and cannot spend with an unknown price", async t => {
  const { service, state, calls } = await fixture(t);
  state.active = active();
  const skip = { action: "skip", taskId: "fight" };
  const { plan } = await service.runZarubaAction(skip);
  assert.equal(plan.expectedCost.soap, 7);
  assert.deepEqual(calls, [], "preview only needs the Zaruba state");
  const submit = { ...skip, confirmed: true, dryRun: false, maxSoap: 7, expectedStateVersion: plan.stateVersion };
  state.skipSoapCost = 8;
  await assert.rejects(service.runZarubaAction(submit), { code: "state_version_mismatch" });
  for (const value of [undefined, "", false, 0, "4.5", null, -1]) {
    state.skipSoapCost = value;
    await assert.rejects(service.runZarubaAction(skip), /цену/);
  }
  state.skipSoapCost = 7;
  state.active.tasks[1].skipCostSoap = 5;
  assert.equal((await service.runZarubaAction(skip)).plan.expectedCost.soap, 5);
  delete state.active.tasks[1].skipCostSoap;
  const result = await service.runZarubaAction(submit);
  assert.equal(result.dashboard.round.canClaim, true);
  assert.deepEqual(calls, ["skip fight"]);
});

test("expired tasks cannot enqueue, spend or skip while the game prepares the result", async t => {
  const { service, state, calls } = await fixture(t);
  state.active = active();
  state.active.endUnix = Math.floor(Date.now() / 1000) - 1;
  await service.updateZarubaAutomation({ enabled: true, queueBosses: true });
  const result = await service.runZarubaAutomationTick({ dryRun: false });
  assert.equal(result.action.reason, "round_settling");
  await assert.rejects(service.runZarubaAction({ action: "skip", taskId: "fight" }), /недоступно/);
  await assert.rejects(service.runZarubaAction({ action: "claim" }), /не готова/);
  assert.deepEqual(calls, ["reconcile 0"]);
  state.active.finishedFail = true;
  const finished = await service.getZarubaDashboard();
  assert.equal(finished.round.expired, false);
  assert.equal(finished.round.canClaim, true);
});

test("empty or incomplete state does not purge the queue", async t => {
  const { service, state, client, calls } = await fixture(t);
  state.active = { ...active(), tasks: [] };
  await service.updateZarubaAutomation({ enabled: true, queueBosses: true });
  assert.equal((await service.runZarubaAutomationTick({ dryRun: false })).action.reason, "tasks_unavailable");
  client.zaruba.state = async () => ok({});
  await assert.rejects(service.getZarubaDashboard(), /состояние Зарубы/);
  client.zaruba.state = async () => ok({ success: false, data: state });
  await assert.rejects(service.getZarubaDashboard(), /состояние Зарубы/);
  assert.deepEqual(calls, []);
});

test("no start over pending rewards or depleted attempts, including the immediate restart after claiming", async t => {
  const { service, state, calls } = await fixture(t);
  state.pendingReward = { signetReward: 20, xpReward: 5, oreEarned: 8 };
  const start = { action: "start", mode: 2, confirmed: true, dryRun: false };
  await assert.rejects(service.runZarubaAction(start), /награду/);
  await service.updateZarubaAutomation({ enabled: true, autoStart: true, selectedMode: 2 });
  state.limits.blat = { max: 15, used: 15, left: 0 };
  const result = await service.runZarubaAutomationTick({ dryRun: false });
  assert.equal(result.action.type, "claim");
  assert.equal(result.action.nextStart, null);
  assert.equal((await service.runZarubaAutomationTick({ dryRun: false })).action.reason, "mode_limit_reached");
  await assert.rejects(service.runZarubaAction(start), /закончились попытки/);
  assert.deepEqual(calls.filter(s => s === "start" || s === "claim"), ["claim"]);
});

test("a claim requires a ready result with a confirmed free cost", async t => {
  const { service, state, calls } = await fixture(t);
  const claim = { action: "claim", dryRun: false, confirmed: true };
  for (const cost of [{ soap: null }, { soap: 2 }, { soap: "?" }, { soap: false }, 5, true]) {
    state.pendingReward = { cost };
    await assert.rejects(service.runZarubaAction(claim), /бесплатное/);
  }
  state.active = active();
  state.pendingReward = { cost: 0 };
  await assert.rejects(service.runZarubaAction(claim), /не готова/);
  assert.equal(describeZarubaRound(state, normalizeZarubaTasks(state.active)).canClaim, false);
  assert.deepEqual(calls, []);
});

test("Zaruba checks one battle snapshot for damage or kill tasks and exposes no claim handles", async (t) => {
  const { state, client, service } = await fixture(t);
  state.active = active();
  const base = state.active.tasks[1];
  state.active.tasks.push({ ...base, taskId: "kill", type: 5, bossId: 25, title: "Убей босса", currentAmount: 0, requiredAmount: 1 });
  let calls = 0;
  let mode = "reward";
  client.bosses.bootstrap = async () => {
    calls++;
    return ok({
      state: mode, claimId: "private-claim", unclaimedRewards: ["private-claim", "second-private"],
      session: { bossId: 60, title: "Ява" },
      reward: { bossId: 60, title: "Ява", sessionId: "private-session" },
    });
  };
  const page = await service.getZarubaDashboard();
  assert.equal(calls, 1);
  for (const task of page.tasks.filter((item) => item.kind === "boss")) {
    assert.equal(task.execution.currentBoss, null);
    assert.deepEqual(task.execution.bossReward, { ready: true, count: 2, bossId: 60, title: "Ява" });
  }
  assert.doesNotMatch(JSON.stringify(page), /private-claim|private-session|second-private/);
  mode = "reward_processing";
  state.active.tasks[1].status = 1;
  const kill = await service.getZarubaDashboard();
  assert.equal(kill.task.execution.bossReward.ready, false);
  assert.equal(calls, 2);
  state.active.tasks[2].status = 1;
  await service.getZarubaDashboard();
  assert.equal(calls, 2);
});
