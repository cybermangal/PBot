"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-misc-sections-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith("pbot-misc-sections-")) {
    fs.rmSync(root, { force: true, recursive: true });
  }
});
const api = require("../lib/api-client");
let userId = "3311";
const requests = [];
const ok = data => ({ ok: true, data });
const client = {
  collection: { full: async id => { requests.push("inventory-" + id); return ok({ collections: [] }); } },
  players: { init: async () => { requests.push("init"); return ok({ currencies: {} }); } },
  get: async path => {
    requests.push(path);
    if (path === "/api/monthly/state") return ok({ active: false });
    if (path === "/api/dice/state") throw new Error("unavailable");
    return ok({ state: { available: true } });
  },
};
api.loadSessionSnapshot = async () => ({ telegram: { initDataUnsafe: { user: { id: userId } } } });
api.createApiClient = async () => ({ ...client, accountId: userId });
const svc = require("../lib/ui-service");
for (const id of ["3311", "4455"]) {
  const name = svc.__test.getAccountArtifactPath(id, "misc-automation-latest.json");
  assert.ok(path.resolve(name).startsWith(path.resolve(root) + path.sep));
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, JSON.stringify({ enabled: false }));
}
const view = (section, refresh = false) => svc.getMiscDashboard({ section, refresh });
test.beforeEach(() => { requests.length = 0; userId = "3311"; });

test("simultaneous stash views need one inventory and zero game or wallet reads", async () => {
  const [a, b] = await Promise.all([view("stashes"), view("stashes")]);
  assert.deepEqual(requests, ["inventory-3311"]);
  assert.equal(a.selfUserId, "3311");
  assert.equal(b.stashes.totals.readyCollections, 0);
  assert.equal(a.monthly, undefined);
  assert.equal(a.miniGames, undefined);
});

test("section cache separates users sharing a session file", async () => {
  await view("stashes", true);
  userId = "4455";
  assert.equal((await view("stashes")).selfUserId, "4455");
  assert.equal((await view("stashes")).selfUserId, "4455");
  assert.deepEqual(requests, ["inventory-3311", "inventory-4455"]);
});

test("inactive calendar does not request collections, games or energy estimates", async () => {
  const result = await view("deals", true);
  assert.equal(result.monthly.active, false);
  assert.equal(result.stashes, undefined);
  assert.deepEqual(requests, ["/api/monthly/state"]);
});

test("failed game has no effect on other games or independent screens", async () => {
  const result = await view("games", true);
  assert.equal(result.miniGames.dice.available, false);
  assert.equal(result.miniGames.fartovy.available, true);
  assert.equal(result.stashes, undefined);
  assert.equal(result.monthly, undefined);
  assert.ok(requests.every(path => !path.includes("inventory") && !path.includes("/monthly/")));
  assert.equal(requests.filter(path => path === "init").length, 1);
});

test("legacy dashboard combines panels and shares a single wallet request", async () => {
  const result = await view("all", true);
  assert.ok(result.stashes && result.monthly && result.miniGames);
  assert.equal(requests.filter(path => path === "init").length, 1);
  await assert.rejects(view("other"), /раздел/);
});

test("stale monthly and stash actions fail before any game requests", async () => {
  const draft = { expectedAccountId: "4455" };
  for (const method of ["claimMonthlyTier", "buyMonthlyDay", "runStashAction", "runMiscAutomationTick", "updateMiscAutomation"]) {
    await assert.rejects(svc[method](draft), /аккаунт/i);
  }
  assert.deepEqual(requests, []);
});

test("focused game refresh returns the affected panel and avoids unrelated reads", async () => {
  const panel = await svc.getMiscDashboard({ section: "games", game: "wheel" });
  assert.equal(panel.refreshedGame, "wheel");
  assert.equal(panel.miniGames.wheel.available, true);
  assert.equal(panel.miniGames.poker, undefined);
  assert.equal(panel.miniGames.dice, undefined);
  assert.deepEqual(requests, ["/api/wheel/state"]);
  await svc.getMiscDashboard({ section: "games", game: "dice" });
  assert.deepEqual(requests.slice(1), ["/api/dice/state", "/api/dice/bets"]);
  await assert.rejects(svc.getMiscDashboard({ section: "games", game: "fake" }), /игра/);
});

test("dice chests always send the specified ID and verify its current price and stock", async () => {
  const read = client.get;
  const calls = [];
  const state = { balances: { blackMatches: 1600 }, chests: [
    { chestId: 1, costBlackMatches: 1000 }, { chestId: 2, costBlackMatches: 1500 },
  ] };
  client.get = async () => ok(state);
  client.post = async (target, options) => {
    calls.push({ target, options });
    return ok({ success: true });
  };
  try {
    const action = { action: "dice-chest", chestId: 2, expectedPrice: 1500 };
    await assert.rejects(svc.runMiniGameAction({ ...action, chestId: 8 }), /измени/);
    await assert.rejects(svc.runMiniGameAction({ ...action, expectedPrice: 1000 }), /измени/);
    const plan = await svc.runMiniGameAction({ ...action, dryRun: true });
    assert.deepEqual(plan.payload, { chestId: 2 });
    assert.deepEqual(calls, []);
    assert.equal((await svc.runMiniGameAction(action)).ok, true);
    assert.equal(calls[0].target, "/api/dice/chest/open");
    assert.deepEqual(calls[0].options.json, { chestId: 2 });
    assert.ok(calls[0].options.headers["Idempotency-Key"]);
    state.balances.blackMatches = 1499;
    await assert.rejects(svc.runMiniGameAction(action), /Не хватает/);
    assert.equal(calls.length, 1);
  } finally { client.get = read; delete client.post; }
});

test("dice cannot charge a different entry or act on a different roll", async () => {
  const read = client.get;
  const state = { balances: { rubles: 25 }, activeGame: null };
  client.get = async path => path.endsWith("bets") ? ok({ bets: [{ betId: 7, priceRubles: 10 }] }) : ok(state);
  try {
    const action = { action: "dice-start", betId: 7, expectedPrice: 10, dryRun: true };
    assert.deepEqual((await svc.runMiniGameAction(action)).payload, { betId: 7 });
    await assert.rejects(svc.runMiniGameAction({ ...action, expectedPrice: 9 }), /измени/);
    await assert.rejects(svc.runMiniGameAction({ ...action, betId: 8 }), /недоступна/);
    state.tutorialDone = false;
    await assert.rejects(svc.runMiniGameAction(action), /обучение/);
    state.tutorialDone = true;
    state.activeGame = { gameId: "test", seq: 4, dicesDropped: true, field: { 1: 1, 2: 1, 3: 1 } };
    await assert.rejects(svc.runMiniGameAction(action), /уже идёт/);
    const save = { action: "dice-bank", diceIds: [1,2,3], expectedGame: { gameId: "test", seq: 3 }, dryRun: true };
    await assert.rejects(svc.runMiniGameAction(save), /Бросок изменился/);
    save.expectedGame.seq = 4;
    assert.deepEqual((await svc.runMiniGameAction(save)).payload, { gameId: "test", seq: 4, savedDices: [1,2,3], endRound: true });
    await assert.rejects(svc.runMiniGameAction({ ...save, action: "dice-risk" }), /недоступно/);
    Object.assign(state.activeGame, { currentRound: 7, canFinish: true, dicesDropped: false });
    assert.deepEqual((await svc.runMiniGameAction({ ...save, action: "dice-risk" })).payload, { gameId: "test" });
  } finally { client.get = read; }
});
