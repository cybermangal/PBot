"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const objectives = require("../../ui/objectives");
const games = require("../../ui/mini-games");

test("quest links open the requested interaction and fill only the remaining count", () => {
  assert.deepEqual(objectives.destination({ kind: "friend", objective: "fight", requiredAmount: 12, currentAmount: 10 }), {
    tab: "friends", mode: "Fight", label: "К наезду", id: null, isDay: true, count: 2,
  });
  assert.equal(objectives.destination({ action: "AddYeast", requiredAmount: 5, progress: 2 }).count, 3);
  assert.equal(objectives.destination({ action: "UseHomieHeat" }).mode, "heat");
  assert.equal(objectives.destination({ action: "BicepsTrain", requiredAmount: 999 }).count, 100);
  assert.equal(objectives.destination({ kind: "friend", objective: "send_stash" }).mode, "stashes");
  assert.equal(objectives.destination({ kind: "economy", execution: { strategy: "wait_profit" } }).mode, "profit");
  assert.equal(objectives.destination({ action: "SpitSoup", completed: true }), null);
  assert.equal(objectives.destination({ action: "BicepsTrain", expired: true }), null);
  assert.equal(objectives.destination({ action: "constructor" }), null);
});

test("quest navigation keeps prison, mode and boss IDs distinct", () => {
  const night = objectives.destination({ action: "PrisonRun", context: { prisonId: 31, isDay: false }, targetId: 2 });
  assert.equal(night.id, 31);
  assert.equal(night.isDay, false);
  assert.equal(objectives.destination({ kind: "master", targetId: 2 }).mode, "master");
  assert.equal(objectives.destination({ action: "KillBoss" }), null);
  assert.equal(objectives.destination({ action: "KillBoss", context: { bossId: 12 } }).id, 12);
  assert.equal(objectives.destination({ kind: "wheel" }, { known: false }), null);
});

test("only identified, priced, unfinished active tasks offer a skip", () => {
  const task = { taskId: "test", skipCostSoap: 12 };
  assert.equal(objectives.canSkip(task, {}), true);
  assert.equal(objectives.canSkip(task, null), false);
  assert.equal(objectives.canSkip(task, { finishedFail: true }), false);
  for (const patch of [{ taskId: null }, { skipCostSoap: 0 }, { skipCostSoap: NaN }, { completed: true }]) {
    assert.equal(objectives.canSkip({ ...task, ...patch }, {}), false);
  }
  assert.equal(objectives.taskStatus({ execution: { status: "waiting" } }, { known: true }), "active");
  assert.equal(objectives.taskStatus({ automationPolicy: { allowed: false } }, { known: true }), "active");
  assert.equal(objectives.taskStatus({ execution: { status: "blocked" } }, { known: true }), "blocked");
  assert.equal(objectives.taskStatus({ skipPending: true }, { known: true }), "blocked");
  assert.equal(objectives.canSkip({ ...task, skipPending: true }, {}), false);
  assert.equal(objectives.canSkip(task, { allClosed: true }), false);
  assert.equal(objectives.taskStatus({ completed: true }, { known: false }), "done");
});

test("a card hand survives unrelated actions and rejected finishes in the same or another game", () => {
  const apply = (hands, action, cards, ok = true) => games.updateCardHands(hands, { action, ok, data: { cards } });
  let hands = apply({}, "katala-start", ["K", "K"]);
  hands = apply(hands, "poker-soap", [1, 2, 3, 4, 5]);
  hands = apply(hands, "katala-reroll", ["A", "K"]);
  for (const action of ["wheel-buy", "poker-daily", "dice-finish"]) hands = apply(hands, action);
  hands = apply(hands, "poker-finish", [], false);
  assert.deepEqual(hands.poker.cards, [1, 2, 3, 4, 5]);
  hands = apply(hands, "poker-finish");
  assert.equal(hands.poker, null);
  assert.deepEqual(hands.katala.cards, ["A", "K"]);
});

test("Katala respects explicit server restrictions, seconds, ISO dates and invalid timestamps", () => {
  const now = Date.parse("2026-10-10T00:00:00Z");
  for (const state of [
    { freeAvailable: false }, { available: false }, { nextFreeAt: now / 1000 + 1 },
    { lastFreePlayTime: "invalid" }, { nextFreeAt: "invalid" }, { nextFreeAt: now + 1, freeAvailable: true },
  ]) assert.equal(games.katalaAvailability(state, now).freeAvailable, false);
  assert.equal(games.katalaAvailability({ nextFreeAt: new Date(now).toISOString() }, now).freeAvailable, true);
  assert.equal(games.katalaAvailability({ lastFreePlayTime: null }, now).freeAvailable, true);
});

test("shodnyak links only fill the form for a current personal job", () => {
  const target = { goalType: "prison_night", goal: { prisonId: 6 }, target: 15, progress: 5, isMine: true, state: "in_progress" };
  const path = objectives.shodnyakDestination(target);
  assert.equal(path.tab, "prison");
  assert.equal(path.id, 6);
  assert.equal(path.isDay, false);
  assert.equal(path.runs, 10);
  assert.equal(objectives.shodnyakDestination({ ...target, goalType: "master", goal: { masterId: 3 } }).id, 3);
  assert.equal(objectives.shodnyakDestination({ ...target, goalType: "boss_solo", goal: { bossId: 9, mode: "solo" } }).battleMode, "odin");
  assert.equal(objectives.shodnyakDestination({ ...target, goalType: "boss_win", goal: { bossId: 9, mode: "pacansky" } }).battleMode, "pacansky");
  assert.equal(objectives.shodnyakDestination({ ...target, goalType: "zaruba_win" }).tab, "zaruba");
  for (const change of [{ isMine: false }, { state: "completed" }, { goal: {} }, { progress: 15 }, { canSubmit: true }]) {
    assert.equal(objectives.shodnyakDestination({ ...target, ...change }), null);
  }
});
