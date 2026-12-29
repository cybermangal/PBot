const test = require("node:test");
const assert = require("node:assert/strict");
const { createApiClient } = require("../lib/api-client");
const { readFriendHeat, handleFriendHeat } = require("../lib/friend-heat");

function fixture() {
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200, data });
  const reply = (action, data) => {
    calls.push({ action, data });
    return ok({ success: true, appliedEnergy: 8, leftQuota: 0 });
  };
  const raw = {
    friendsTotal: 3, meta: { claimedToday: 42, leftQuota: 8 },
    inbox: [{ token: "A", type: 5 }, { token: "A", type: 5 }, { token: "B", type: 1 }, { token: "C", type: 2 }],
    types: [{ type: 1, energy: 3 }, { type: 2, energy: 5 }, { type: 5, energy: 10 }, { type: 10, energy: 11 }],
  };
  const client = {
    friends: { list: async () => ok([11, "12", 13]) },
    players: { brief: async () => ok({ userId: 7, authority: 1000 }) },
    podogrev: {
      status: async () => ok(raw),
      send: async (data) => reply("send", data),
      collectAll: async () => reply("all"),
      collectSelected: async (data) => reply("selected", data),
    },
  };
  const run = (action, options) => handleFriendHeat(client, "7", action, { expectedAccountId: 7, ...options });
  return { calls, client, raw, run };
}

test("heat shows only unlocked game types and daily counts without exposing inbox tokens", async () => {
  const { client } = fixture();
  const view = await readFriendHeat(client, "7");
  assert.deepEqual(view.types.map((row) => [row.type, row.energy, row.unlocked]), [[1, 3, true], [2, 5, true], [5, 10, false]]);
  assert.equal(view.receivable, 2);
  assert.deepEqual(view.energySteps, [3, 8]);
  assert.equal(view.available, 3);
  assert.equal(view.dailyLimit, 50);
  assert.equal(view.friendsTotal, 3);
  assert.doesNotMatch(JSON.stringify(view), /token|inbox/i);
});

test("heat collection counts unique gifts, validates quota before writes and keeps full collection available", async () => {
  const { calls, client, run } = fixture();
  assert.deepEqual(await run("collect", { count: 2, dryRun: true }), { dryRun: true, count: 2 });
  await assert.rejects(run("collect", { count: 3 }), /квота/i);
  await assert.rejects(run("collect", { count: 0 }), /число/);
  await assert.rejects(run("collect", { count: null }), /число/);
  await assert.rejects(handleFriendHeat(client, 7, "collect", { count: 1 }), /Аккаунт/);
  assert.equal(calls.length, 0);
  assert.equal((await run("collect", { count: 2 })).appliedEnergy, 8);
  assert.deepEqual(calls, [{ action: "selected", data: ["B", "C"] }]);
  await handleFriendHeat(client, "7", "collect");
  assert.equal(calls[1].action, "all");
});

test("heat rechecks recipient membership, profile and authority and never converts an empty selection to all", async () => {
  const { calls, run } = fixture();
  for (const invalid of [
    { type: 5, recipientIds: [11] }, { type: 1, recipientIds: [] }, { type: 1, recipientIds: [11, 999] },
    { type: 1, sendToAll: true, expectedFriendsTotal: 4 }, { type: 2, recipientIds: [11], sendToAll: true },
    { type: 1, recipientIds: [11], expectedAccountId: 8 }, { type: 1, recipientIds: [7] },
    { type: 1, sendToAll: "true", expectedFriendsTotal: 3 },
  ]) await assert.rejects(run("send", invalid));
  const options = { type: 2, recipientIds: ["11", 11, 13] };
  assert.equal((await run("send", { ...options, dryRun: true })).count, 2);
  assert.equal(calls.length, 0);
  assert.equal((await run("send", options)).count, 2);
  assert.equal((await run("send", { type: 2, sendToAll: true, expectedFriendsTotal: 3 })).count, 3);
  assert.deepEqual(calls.map((entry) => entry.data), [
    { type: 2, sendToAll: false, recipientIds: [11, 13] },
    { type: 2, sendToAll: true, recipientIds: [] },
  ]);
});

test("heat rejects simultaneous sends, ambiguous server responses and nested rejections without retrying", async () => {
  const { client, run } = fixture();
  let called = 0;
  client.podogrev.send = async () => ({ ok: true, data: ++called === 1 ? {} : { data: { success: false, message: "лимит" } } });
  const options = { type: 1, recipientIds: [11] };
  const first = assert.rejects(run("send", options), /не подтвердила/);
  await assert.rejects(run("send", options), /уже/);
  await first;
  await assert.rejects(run("send", options), /лимит/);
  assert.equal(called, 2);
});

test("podogrev HTTP payload distinguishes selected players and all friends", async (t) => {
  const recorded = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    recorded.push([new URL(url).pathname, options.method, JSON.parse(options.body)]);
    return Response.json({ success: true });
  });
  const client = await createApiClient({ baseUrl: "https://pbot.test", persistSession: false, minRequestIntervalMs: 0,
    session: { game: { accessToken: "test-token" } } });
  assert.throws(() => client.podogrev.send({ type: 1 }), /получателей/);
  await client.podogrev.send({ type: 3, recipientIds: [11, 12] });
  await client.podogrev.send({ type: 2, sendToAll: true });
  assert.deepEqual(recorded, [
    ["/api/podogrev/send", "POST", { type: 3, sendToAll: false, recipientIds: [11, 12] }],
    ["/api/podogrev/send", "POST", { type: 2, sendToAll: true }],
  ]);
});

test("heat uses player capacity and authoritative types even if thresholds change", async () => {
  const { calls, client, raw, run } = fixture();
  let energy = 208;
  client.players.init = async () => ({ ok: true, data: { userId: 7, authority: 1000, energy, maxEnergy: 213 } });
  client.players.brief = () => { throw new Error("unnecessary profile lookup"); };
  raw.types[0].authority = 2000;
  raw.types[3].authority = 1000;
  const view = await readFriendHeat(client, "7");
  assert.deepEqual(view.types.map((t) => t.unlocked), [false, true, false, true]);
  assert.deepEqual(view.energySteps, [3, 5]);
  assert.equal(view.partial, true);
  assert.equal(view.maxEnergy, 213);
  await assert.rejects(run("send", { type: 1, recipientIds: [11] }), /недоступен/);
  await assert.rejects(run("send", { type: 2, expectedEnergy: 6, recipientIds: [11] }), /изменился/);
  energy = 207;
  await assert.rejects(run("collect", { count: 2, expectedEnergy: 5 }), /Изменился/);
  energy = 213;
  assert.equal((await readFriendHeat(client, "7")).receivable, 0);
  await assert.rejects(run("collect", { count: 1 }), /квота/i);
  assert.deepEqual(calls, []);
  client.podogrev.send = async () => ({ ok: true, data: { success: true, sentCount: 2 } });
  const result = await run("send", { type: 10, sendToAll: true, expectedFriendsTotal: 3, expectedEnergy: 11 });
  assert.equal(result.count, 2);
  assert.equal(result.requested, 3);
});

test("heat blocks ambiguous collection and never reports received energy without confirmation", async () => {
  const { client, run } = fixture();
  client.podogrev.collectSelected = async () => ({ ok: true, data: {} });
  await assert.rejects(run("collect", { count: 1 }), /не подтвердила/);
  client.podogrev.collectSelected = async () => ({ ok: true, data: { appliedEnergy: 3, leftQuota: 5 } });
  assert.equal((await run("collect", { count: 1, expectedEnergy: 3 })).appliedEnergy, 3);
  client.players.init = async () => ({ ok: true, data: { energy: 20, maxEnergy: 213, userId: 9 } });
  await assert.rejects(run("collect", { count: 1 }), /сменился/);
  client.players.init = async () => ({ ok: true, data: {} });
  await assert.rejects(run("collect", { count: 1 }), /энерги/);
});

test("podogrev never repeats a write after a rate limit", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json({ success: false }, { status: 429 });
  });
  const client = await createApiClient({ baseUrl: "https://pbot.test", persistSession: false, minRequestIntervalMs: 0,
    session: { game: { accessToken: "test-token" } } });
  await client.podogrev.send({ type: 1, recipientIds: [11] });
  await client.podogrev.collectSelected(["a"]);
  await client.podogrev.collectAll();
  assert.equal(requests, 3);
});
