const test = require("node:test");
const assert = require("node:assert/strict");
const { readShodnyak, actShodnyak } = require("../lib/shodnyak");

const ok = (data) => ({ ok: true, status: 200, data });
const origin = { expectedAccountId: "7", guildId: 12, runId: 43 };
function fixture() {
  const calls = [];
  const task = {
    taskId: 42, goalType: "biceps", target: 10, title: "Качни бицуху", state: "available",
    isMine: false, category: "simple", actions: { canTake: true }, holder: { private: "omit" },
  };
  const state = {
    runId: 43, phase: "work", guild: { guildId: 12, name: "Тест", place: 2, points: 170 },
    me: { cells: { free: 1, total: 3 }, contribution: 23 }, myTasks: [],
    board: { available: 30 }, filters: [
      { key: "state", options: [{ key: "available" }, { key: "all" }, { key: "submitted" }] },
      { key: "tab", options: [{ key: "boss" }, { key: "friends" }] },
      { key: "category", options: [{ key: "simple" }] },
    ],
  };
  const page = (q) => ({
    runId: 43, phase: "work", page: q.page, pageSize: q.pageSize, totalCount: 29,
    items: q.page <= 3 ? [task] : [],
  });
  const api = {
    state: async () => { calls.push("state"); return ok(state); },
    board: async (q) => { calls.push({ ...q }); return ok(page(q)); },
  };
  for (const action of ["take", "submit", "claim"]) {
    api[action] = async (...args) => { calls.push([action, ...args]); return ok({ success: true }); };
  }
  return { client: { shodnyak: api }, state, api, task, calls };
}

test("board validates game filters, omits holder details and recovers when the last page disappears", async () => {
  const { client, calls } = fixture();
  const b = await readShodnyak(client, "7", { page: 4, tab: "friends", category: "typo", extra: "unused" });
  assert.equal(b.pages, 3);
  assert.equal(b.page, 3);
  assert.equal(b.items[0].canTake, true);
  assert.equal(b.items[0].holder, undefined);
  assert.equal(b.guild.name, "Тест");
  assert.deepEqual(calls, ["state", { page: 4, pageSize: 12, tab: "friends", state: "available" },
    { page: 3, pageSize: 12, tab: "friends", state: "available" }]);
  assert.equal((await readShodnyak(client, "7", { state: "all", page: -1 })).query.state, undefined);
});

test("board does not read or reserve tasks for inactive events or accounts without a guild", async () => {
  const { client, calls, state, api } = fixture();
  state.guild = null;
  assert.equal((await readShodnyak(client, "7")).guild, null);
  assert.deepEqual(calls, ["state"]);
  api.state = async () => ({ status: 404, data: { code: "no_event" } });
  assert.equal((await readShodnyak(client, "7")).phase, "inactive");
  api.state = async () => ({ status: 503, data: { error: "offline" } });
  await assert.rejects(readShodnyak(client, "7"), /offline/);
});

test("take rechecks the exact run, account, guild, task, available cell and permission before one write", async () => {
  const { client, calls, state, task } = fixture();
  const action = { ...origin, action: "take", taskId: 42 };
  const preview = await actShodnyak(client, "7", { ...action, dryRun: "true" });
  assert.equal(preview.task.taskId, 42);
  await assert.rejects(actShodnyak(client, "8", action), /Аккаунт/);
  for (const change of [{ runId: 1 }, { taskId: 2 }, { guildId: 87 }, { action: "refuse" }]) {
    await assert.rejects(actShodnyak(client, "7", { ...action, ...change }));
  }
  state.me.cells.free = 0;
  await assert.rejects(actShodnyak(client, "7", action), /недоступна/);
  state.me.cells.free = 1;
  task.actions.canTake = false;
  await assert.rejects(actShodnyak(client, "7", action), /недоступна/);
  task.actions.canTake = true;
  await actShodnyak(client, "7", action);
  assert.deepEqual(calls.filter(Array.isArray), [["take", 43, 42]]);
});

test("only the holder can submit, and place rewards require the game's claim flag", async () => {
  const { client, calls, state, task } = fixture();
  const submit = { ...origin, action: "submit", taskId: 42 };
  state.myTasks = [{ ...task, state: "completed", actions: { canSubmit: true } }];
  await assert.rejects(actShodnyak(client, "7", submit), /сдать/);
  state.myTasks[0].isMine = true;
  await actShodnyak(client, "7", submit);
  state.phase = "reward";
  state.placeReward = { claimed: false, canClaim: true, place: 4 };
  const claim = { ...origin, action: "claim" };
  await actShodnyak(client, "7", claim);
  state.placeReward.claimed = true;
  await assert.rejects(actShodnyak(client, "7", claim), /Награда/);
  assert.deepEqual(calls.filter(Array.isArray), [["submit", 43, 42], ["claim", 43]]);
  assert.ok(calls.every((v) => v === "state" || Array.isArray(v)));
});

test("a stale board or duplicate click never replays a mutation, including a rejected HTTP 200", async () => {
  const { client, api, calls } = fixture();
  const take = { ...origin, action: "take", taskId: 42 };
  const action = actShodnyak(client, "7", take);
  await assert.rejects(actShodnyak(client, "7", take), /Дождитесь/);
  await action;
  api.take = async () => ok({ data: { success: false } });
  await assert.rejects(actShodnyak(client, "7", take), /не приняла/);
  api.board = async () => ok({ runId: 44, phase: "work", items: [] });
  await assert.rejects(actShodnyak(client, "7", take), /изменился/);
  assert.equal(calls.filter(Array.isArray).length, 1);
});

test("mine resets an impossible available-only search and keeps an explicit status on later pages", async () => {
  const { client, calls, state, task } = fixture();
  state.filters.push({ key: "owner", options: [{ key: "mine" }] });
  task.goal = { bossId: 7, mode: "solo", personalData: "omit" };
  const b = await readShodnyak(client, "7", { owner: "mine", state: "available", pageSize: "30" });
  assert.deepEqual(calls[1], { owner: "mine", page: 1, pageSize: 30 });
  assert.deepEqual(b.items[0].goal, { bossId: 7, mode: "solo", prisonId: null, masterId: null });
  const filtered = await readShodnyak(client, "7", { owner: "mine", state: "submitted", pageSize: 999 });
  assert.equal(filtered.query.state, "submitted");
  assert.equal(filtered.query.pageSize, 12);
});

test("buying one extra board cell requires a sold-out board, unchanged count, fresh price and funds", async () => {
  const { client, state, api } = fixture();
  Object.assign(state.me.cells, { free: 0, canBuy: true, priceSoap: 4, max: 50 });
  state.me.soap = 10;
  let bought = 0;
  api.buyCell = async runId => { assert.equal(runId, 43); bought++; return ok({ success: true }); };
  const purchase = { ...origin, action: "buyCell", expectedSlots: 3, expectedSoap: 4 };
  assert.equal((await actShodnyak(client, "7", { ...purchase, dryRun: true })).dryRun, true);
  await assert.rejects(actShodnyak(client, "7", { ...purchase, expectedSoap: 2 }), /Цена/);
  await assert.rejects(actShodnyak(client, "7", { ...purchase, expectedSlots: 4 }), /мест/);
  state.me.soap = 3;
  await assert.rejects(actShodnyak(client, "7", purchase), /мыла/);
  state.me.soap = 4;
  state.me.cells.free = 1;
  await assert.rejects(actShodnyak(client, "7", purchase), /мест/);
  state.me.cells.free = 0;
  assert.equal(bought, 0);
  await actShodnyak(client, "7", purchase);
  assert.equal(bought, 1);
});

test("refusal is limited to the exact owned active task at the agreed price", async () => {
  const { client, api, state, task } = fixture();
  state.me.refusePriceSoap = 8;
  state.me.soap = 10;
  const mine = { ...task, isMine: true, state: "in_progress", actions: { canRefuse: true } };
  state.myTasks = [mine];
  const action = { ...origin, action: "refuse", taskId: 42, expectedSoap: 8 };
  let attempts = 0;
  api.refuse = async (id, taskId) => { attempts++; assert.equal(id, 43); assert.equal(taskId, 42); return ok({ success: true }); };
  await assert.rejects(actShodnyak(client, "7", { ...action, expectedSoap: 4 }), /Цена/);
  await assert.rejects(actShodnyak(client, "7", { ...action, taskId: 44 }), /Отказ/);
  mine.state = "completed";
  await assert.rejects(actShodnyak(client, "7", action), /Отказ/);
  mine.state = "in_progress";
  assert.equal(attempts, 0);
  await actShodnyak(client, "7", action);
  assert.equal(attempts, 1);
});
