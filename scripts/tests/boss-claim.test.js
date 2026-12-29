"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createBossClaimApi, displayBossReward, bossClaimSucceeded } = require("../lib/boss-claim");
const { __test: service } = require("../lib/ui-service");

const ok = data => ({ ok: true, status: 200, data });
const ready = (id = "flight-1") => ({
  success: true, state: "reward", hasReward: true, rewardClaimed: false,
  claimId: id, unclaimedRewards: [id],
  reward: { bossId: 60, mode: "pacansky", sessionId: id, title: "Ява", result: "win",
    globalReward: { authority: 500 }, topDamage: [{ userId: 123, nickname: "private-name", damage: 300 }] },
});
let serial = 0;
function fixture(bootstrap = ready(), claim = { success: true, status: "claimed", rewards: { bossId: 60 } }) {
  const calls = [];
  const account = "test-claim-" + ++serial;
  const server = { bootstrap, claim };
  const make = () => createBossClaimApi(async (method, url, options) => {
    calls.push({ method, url, options });
    if (method === "GET") return ok(server.bootstrap);
    return typeof server.claim === "function" ? server.claim() : ok(server.claim);
  }, account);
  return { calls, server, make, client: { bosses: make() }, posts: () => calls.filter(c => c.method === "POST") };
}

test("bootstrap reward display never publishes claim IDs, the private session or other players", () => {
  const data = ready();
  const view = displayBossReward(data);
  assert.deepEqual(Object.keys(view).sort(), ["bossId", "count", "key", "mode", "ready", "result", "title"]);
  assert.equal(view.bossId, 60);
  assert.equal(view.count, 1);
  assert.equal(view.ready, true);
  assert.doesNotMatch(JSON.stringify(view), /flight-1|private-name|topDamage/);
  assert.equal(displayBossReward({ ...data, rewardClaimed: true }), null);
  assert.equal(displayBossReward({ state: "idle", success: true }), null);
  assert.equal(displayBossReward({ state: "reward_processing" }).ready, false);
  assert.equal(displayBossReward({ ...data, unclaimedRewards: ["a", "a", "", "b"] }).count, 2);
});

test("only confirmed claims count as collected even with HTTP 200 and a top-level success", () => {
  assert.equal(bossClaimSucceeded(ok({ status: "claimed" })), true);
  assert.equal(bossClaimSucceeded(ok({ success: true, rewards: { bossId: 12 } })), true);
  for (const status of ["no_reward", "not_ready", "error", "reward_processing", "unknown"]) {
    assert.equal(bossClaimSucceeded(ok({ success: true, status })), false);
    assert.equal(bossClaimSucceeded(ok({ success: true, data: { status } })), false);
  }
  for (const invalid of [{ claimed: false }, { alreadyClaimed: true }, { ready: false }, { success: false }]) {
    assert.equal(bossClaimSucceeded(ok({ success: true, status: "claimed", ...invalid })), false);
  }
});

test("rewards switched to the supported bootstrap, and one selected claim is sent even for several victories", async () => {
  const snapshot = { ...ready("second"), unclaimedRewards: ["first", "second"] };
  const f = fixture(snapshot);
  const state = await f.client.bosses.rewards();
  assert.equal(state.data.ready, true);
  assert.equal(state.data.rewards.bossId, 60);
  assert.equal(state.data.rewards.sessionId, "second");
  assert.doesNotMatch(JSON.stringify(state.data), /private-name/);
  const result = await f.client.bosses.claim();
  assert.equal(bossClaimSucceeded(result), true);
  assert.deepEqual(f.calls.map(row => row.url), ["/api/boss/bootstrap", "/api/boss/claim"]);
  assert.deepEqual(f.posts()[0].options, {
    json: { claimId: "second" }, retryOnRateLimit: false, retryOnAuth: false,
  });
  assert.equal((await f.client.bosses.claim()).data.status, "no_reward");
  assert.equal(f.posts().length, 1, "an older snapshot cannot redeem the same claim twice");
});

test("manual claims require an exact current reward, reject replacements and never start another fight", async () => {
  const f = fixture();
  const options = { claimKey: displayBossReward(f.server.bootstrap).key };
  await assert.rejects(service.claimPendingBossReward(f.client, {}), /изменилась/);
  const preview = await service.claimPendingBossReward(f.client, { ...options, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(f.posts().length, 0);
  f.server.bootstrap = ready("flight-2");
  await assert.rejects(service.claimPendingBossReward(f.client, options), /изменилась/);
  f.server.bootstrap = { state: "reward_processing", retryAfterMs: 2000 };
  await assert.rejects(service.claimPendingBossReward(f.client, options), /начисляет/);
  f.server.bootstrap = { state: "none", success: true };
  await assert.rejects(service.claimPendingBossReward(f.client, options), /получена/);
  assert.equal(f.posts().length, 0);
  f.server.bootstrap = ready();
  const claimed = await service.claimPendingBossReward(f.client, options);
  assert.equal(claimed.reward.bossId, 60);
  assert.equal(claimed.rewards.bossId, 60);
  assert.equal(f.posts().length, 1);
  assert.equal(f.posts()[0].url, "/api/boss/claim");
});

test("a manual action and a delayed task on separate clients cannot claim the same reward", async () => {
  let release, sent;
  const wait = new Promise(resolve => { release = resolve; });
  const called = new Promise(resolve => { sent = resolve; });
  const f = fixture(ready(), async () => {
    sent();
    await wait;
    return ok({ status: "claimed" });
  });
  const other = f.make();
  await other.bootstrap();
  const first = f.client.bosses.claim();
  await called;
  const duplicate = await other.claim();
  assert.equal(duplicate.data.status, "busy");
  release();
  assert.equal(bossClaimSucceeded(await first), true);
  assert.equal(bossClaimSucceeded(await other.claim()), false);
  assert.equal(f.posts().length, 1);
});

test("a delayed settlement for a previous session never consumes another boss reward", async () => {
  const f = fixture();
  for (const guard of [{ expectedBossId: 5 }, { expectedSessionId: "previous" }, { expectedKey: "wrong" }]) {
    const response = await f.client.bosses.claim(undefined, guard);
    assert.equal(response.data.status, "changed");
  }
  assert.equal(f.posts().length, 0);
});

test("an unready victory does not authorize another attack or record a receipt", async () => {
  const f = fixture(ready(), { status: "not_ready", success: true });
  const r = await f.client.bosses.claim();
  assert.equal(r.data.success, false);
  assert.equal(bossClaimSucceeded(r), false);
  const retry = await service.retryBossStartAfterPendingReward(f.client, { bossId: 2 },
    { ok: false, status: 409, data: { success: false, error: "pending_reward" } });
  assert.equal(retry.recovery?.retriedStart, false);
  assert.equal(f.posts().some(call => call.url.includes("start")), false);
});

test("a live battle does not need a third read to look up pending rewards", async () => {
  const client = {
    bosses: {
      checkSession: async () => ok({ hasSession: true, session: { sessionId: "s", bossId: 3, currentHp: 1200 } }),
      friendDamage: async () => ok({ currentHp: 1180, items: [] }),
      rewards: async () => { throw Error("unnecessary request"); },
    },
  };
  const runtime = await service.loadBossRuntimeSnapshot(client, 3);
  assert.equal(runtime.summary.hasSession, true);
  assert.equal(runtime.summary.rewardReady, false);
});
