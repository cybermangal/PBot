const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const rules = require("../../ui/mini-games");
const { __test } = require("../lib/ui-service");
const source = fs.readFileSync(path.join(__dirname, "../lib/ui-service.js"), "utf8").replace(/\r\n/g, "\n");

// Run the production loops with an in-memory API and clock; no session/history files or live requests.
function runner(name, overrides) {
  const runtime = { processed: 0, successes: 0, spent: {}, bonusRounds: 0 };
  const context = {
    miniGameRules: rules,
    validatePokerEntry: __test.validatePokerEntry,
    getMiniGameAutomationRuntime: () => runtime,
    shouldStopMiniGameAutomation: () => false, sleep: async () => {}, waitMiniGameDelay: async () => true,
    getMiniGameFailureMessage: (r) => r.data?.error || "rejected",
    normalizePokerTargets: __test.normalizePokerTargets,
    evaluatePokerHand: __test.evaluatePokerHand,
    choosePokerReplacementIndexes: __test.choosePokerReplacementIndexes,
    getKatalaAttemptDecision: __test.getKatalaAttemptDecision,
    isSuccessfulGameResponse: (r) => r.ok,
    unwrapMiniGamePayload: (r) => r.data || r,
    ...overrides,
  };
  for (const helper of ["clampMiniGameNumber", "normalizeKatalaRank", "extractKatalaRank", "normalizeKatalaTargets", "katalaCombinationCode", "getKatalaCards", "chooseKatalaRerollIndex", "getPokerCards"]) {
    const begin = source.indexOf(`function ${helper}(`);
    const end = source.indexOf("\n}", begin) + 2;
    vm.runInNewContext(source.slice(begin, end), context);
  }
  context.normalizePokerCard = rules.normalizePokerCard;
  context.getMiniGameState = (r) => r.state || r;
  const begin = source.indexOf(`async function ${name}(`);
  const end = source.indexOf("\n}", begin) + 2;
  vm.runInNewContext(source.slice(begin, end) + `\nthis.run = ${name}`, context);
  return { runtime, run: context.run, context };
}

test("Katala free play flips at precisely 24 hours", () => {
  const last = "2026-10-01T00:00:00Z";
  assert.equal(rules.katalaAvailability({ lastFreePlayTime: last }, Date.parse(last) + 86_399_999).freeAvailable, false);
  assert.equal(rules.katalaAvailability({ lastFreePlayTime: last }, Date.parse(last) + 86_400_000).freeAvailable, true);
  assert.equal(rules.katalaAvailability({}).freeAvailable, true);
});

test("Katala plays a free hand plus the whole budget even when every hand matches", async () => {
  let starts = 0;
  const { runtime, run } = runner("runKatalaAutomation", {
    getKatalaGameState: async () => ({ level: 0, lastFreePlayTime: starts ? new Date().toISOString() : null }),
    performAutomatedMiniGameRequest: async (_, action) => {
      if (action === "katala-start-auto") starts += 1;
      return { ok: true, data: { card1: "A_spades", card2: "A_hearts" } };
    },
  });
  await run({}, { targets: ["AA"], budgetRubles: 100 });
  assert.equal(starts, 101);
  assert.equal(runtime.spent.rubles, 100);
  assert.equal(runtime.spent.freeAttempts, 1);
  assert.equal(runtime.successes, 101);
});

test("Katala free-only never starts a paid game", async () => {
  let posts = 0;
  const { run } = runner("runKatalaAutomation", {
    getKatalaGameState: async () => ({ lastFreePlayTime: new Date().toISOString() }),
    performAutomatedMiniGameRequest: async () => { posts += 1; return { ok: true }; },
  });
  await run({}, { targets: "AA", freeOnly: true });
  assert.equal(posts, 0);
});

test("Poker targeting a flush replaces the off-suit card even if there is a pair", () => {
  assert.deepEqual(__test.choosePokerReplacementIndexes(["A_hearts", "A_clubs", "9_hearts", "6_hearts", "2_hearts"], ["flush"]), [1]);
  assert.deepEqual(__test.choosePokerReplacementIndexes(["A_hearts", "K_hearts", "Q_hearts", "J_hearts", "10_hearts"], ["royal_flush"]), []);
});

test("Poker uses replaceIndexes, respects game limits and completes all allowed hands", async () => {
  let starts = 0;
  const draws = [];
  const { runtime, run } = runner("runPokerAutomation", {
    getPokerGameState: async () => ({}),
    performAutomatedMiniGameRequest: async (_, action, route, payload) => {
      if (action === "poker-chips-auto") starts += 1;
      if (action === "poker-draw-auto") draws.push(payload);
      return { ok: true, data: { cards: action === "poker-draw-auto"
        ? ["A_hearts", "5_hearts", "9_hearts", "6_hearts", "2_hearts"]
        : ["A_hearts", "A_clubs", "9_hearts", "6_hearts", "2_hearts"], rerollsMax: 1 } };
    },
  });
  await run({}, { allowChips: true, chipHands: 3, targets: ["flush"], maxDraws: 5 });
  assert.equal(starts, 3);
  assert.equal(draws.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(draws[0])), { replaceIndexes: [1] });
  assert.equal(runtime.successes, 3);
});

test("Wheel risk resolves prizes and continues spinning; pause leaves the prize untouched", async () => {
  for (const prizeChoice of ["risk", "cash", "pause"]) {
    let pending = false;
    let tickets = 2;
    const actions = [];
    const { run, runtime } = runner("runWheelAutomation", {
      getWheelGameState: async () => ({ tickets, hasPendingPrize: pending }),
      performAutomatedMiniGameRequest: async (_, action, route, payload) => {
        actions.push([action, payload]);
        if (action === "wheel-spin-auto") { tickets -= 1; pending = true; }
        else pending = false;
        return { ok: true, data: {} };
      },
    });
    await run({}, { maxSpins: 2, prizeChoice });
    assert.equal(runtime.processed, prizeChoice === "pause" ? 1 : 2);
    assert.equal(actions.length, prizeChoice === "pause" ? 1 : 4);
    if (prizeChoice !== "pause") assert.equal(actions[1][1].choice, prizeChoice);
  }
});

test("Dice scores the game's combinations and never saves unscoring dice", () => {
  assert.equal(rules.scoreDice([1, 2, 3, 4, 5, 6]), 1000);
  assert.equal(rules.scoreDice([2, 2, 4, 4, 6, 6]), 750);
  assert.equal(rules.scoreDice([1, 1, 1, 1, 1, 1]), 4000);
  assert.equal(rules.scoreDice([5, 5, 5, 5]), 1000);
  assert.equal(rules.scoreDice([1, 2]), 0);
  assert.deepEqual(rules.chooseDice({ 1: 2, 2: 2, 3: 2, 4: 5, 5: 6 }), { ids: [1, 2, 3, 4], points: 250 });
  assert.equal(rules.diceDecision({ dicesDropped: true, currentPoints: 250, field: { 1: 5 } }, 300).endRound, true);
  assert.equal(rules.diceDecision({ dicesDropped: true, field: { 1: 2, 2: 6 } }).action, "stop");
});

test("Dice finishes only budgeted games and sends current gameId/seq", async () => {
  let activeGame = null;
  let seq = 0;
  let rubles = 100;
  const calls = [];
  const { run, runtime } = runner("runDiceAutomation", {
    getDiceGameState: async () => ({ balances: { rubles }, activeGame }),
    performAutomatedMiniGameRequest: async (_, action, route, payload) => {
      calls.push([action, JSON.parse(JSON.stringify(payload))]);
      if (action === "dice-start-auto") { rubles -= 30; activeGame = { gameId: "g", seq: seq++, dicesDropped: false }; }
      if (action === "dice-roll-auto") activeGame = { ...activeGame, seq: seq++, dicesDropped: true, field: { 1: 1, 2: 1, 3: 1 }, currentPoints: 0 };
      if (action === "dice-claim-auto") activeGame = { ...activeGame, seq: seq++, canFinish: true };
      if (action === "dice-finish-auto") activeGame = null;
      return { ok: true, data: { win: true } };
    },
  });
  await run({ get: async () => ({ ok: true, data: { bets: [{ betId: 2, priceRubles: 30 }] } }) }, { betId: 2, budgetRubles: 100, maxGames: 10 });
  assert.equal(runtime.spent.rubles, 90);
  assert.equal(runtime.processed, 3);
  assert.equal(runtime.reason, "budget_reached");
  assert.deepEqual(calls[2][1], { gameId: "g", seq: 1, savedDices: [1, 2, 3], endRound: true });
});

test("Dice business failures do not count a game or spend its budget", async () => {
  const { run, runtime } = runner("runDiceAutomation", {
    getDiceGameState: async () => ({ balances: { rubles: 100 }, activeGame: null }),
    performAutomatedMiniGameRequest: async () => ({ ok: false, data: { error: "not_enough_rubles" } }),
  });
  await run({ get: async () => ({ ok: true, data: { bets: [{ betId: 1, priceRubles: 10 }] } }) }, {});
  assert.equal(runtime.processed, 0);
  assert.equal(runtime.spent.rubles, undefined);
  assert.equal(runtime.reason, "not_enough_rubles");
});

test("autoplay plans validate selections and bound resource usage without POST", async () => {
  const { run } = runner("buildMiniGameAutomationPlan", {
    getKatalaGameState: async () => ({ lastFreePlayTime: null }),
  });
  const plan = await run({}, { kind: "katala", targets: "AA", budgetRubles: 100 });
  assert.equal(plan.planned, 101);
  assert.equal(plan.maxCost.rubles, 100);
  const poker = await run({}, { kind: "poker", allowSoap: true, soapHands: 4, targets: "one_pair" });
  assert.equal(poker.maxCost.soap, 20);
  assert.equal(poker.settings.targets[0], "pair");
  await assert.rejects(() => run({}, { kind: "poker", targets: "unknown" }), /Выберите/);
});

test("dry-run quotes use live poker prices and only complete dice games, including a resumed one", async () => {
  const { run } = runner("buildMiniGameAutomationPlan", {
    getPokerGameState: async () => ({ entry: { soapDailyLimit: 3, soapCost: 7, chipsCost: 2 } }),
    getDiceGameState: async () => ({ activeGame: {} }),
  });
  const poker = { kind: "poker", targets: ["flush"], allowSoap: true, soapHands: 2, allowChips: true, chipHands: 3, dryRun: true };
  assert.deepEqual((await run({}, poker)).maxCost, { chips: 6, soap: 14 });
  await assert.rejects(() => run({}, { ...poker, soapHands: 4 }), /лимит/);
  const client = { get: async () => ({ ok: true, data: { bets: [{ betId: 2, priceRubles: 30 }] } }) };
  const dice = { kind: "dice", betId: 2, budgetRubles: 100, maxGames: 10, resume: true, dryRun: true };
  const plan = await run(client, dice);
  assert.equal(plan.maxCost.rubles, 90);
  assert.equal(plan.planned, 4);
  assert.equal((await run(client, { ...dice, maxGames: 1 })).maxCost.rubles, 0);
  await assert.rejects(() => run(client, { ...dice, expectedPrice: 20 }), /Ставка/);
  await assert.rejects(() => run(client, { ...dice, resume: false }), /Состояние/);
});

test("real mini-game requests include required dice idempotency headers and preserve failures", async () => {
  const captured = [];
  const { run } = runner("performMiniGameRequest", {
    randomUUID: require("node:crypto").randomUUID,
    appendMiniGameHistory: async (result) => ({ outcome: __test.normalizeMiniGameOutcome(result.data) }),
  });
  const client = { post: async (route, options) => {
    captured.push({ route, options });
    return options.headers?.["Idempotency-Key"] ? { ok: true, status: 200, data: { ok: true } }
      : { ok: false, status: 400, data: { error: "idempotency_key_required" } };
  } };
  assert.equal((await run(client, "dice-start", "/api/dice/game/start", { betId: 1 })).ok, true);
  assert.equal((await run(client, "dice-chest", "/api/dice/chest/open", {})).ok, true);
  assert.match(captured[0].options.headers["Idempotency-Key"], /^[\da-f-]{36}$/);
  assert.notEqual(captured[0].options.headers["Idempotency-Key"], captured[1].options.headers["Idempotency-Key"]);
  const rejected = await run(client, "dice-roll", "/api/dice/game/roll", {});
  assert.equal(rejected.ok, false);
  assert.equal(rejected.history.outcome.message, "idempotency_key_required");
});

test("manual controls lock only their game's job when several autoplays run", () => {
  const automation = { running: true, kind: "fartovy", jobs: {
    fartovy: { running: true }, katala: { running: true }, poker: { running: false },
  } };
  assert.equal(__test.isMiniGameActionBlockedByAutomation("fartovy-spin", automation), true);
  assert.equal(__test.isMiniGameActionBlockedByAutomation("katala-start", automation), true);
  assert.equal(__test.isMiniGameActionBlockedByAutomation("poker-soap", automation), false);
  assert.equal(__test.isMiniGameActionBlockedByAutomation("dice-start", automation), false);
  assert.equal(rules.automationFor(automation, "dice").running, false);
});

test("different games launch together and same-game duplicates are rejected", async () => {
  const context = {
    miniGameAutomationContext: new (require("node:async_hooks").AsyncLocalStorage)(),
    miniGameAutomationRuntimes: new Map(),
    invalidateMiscDashboardCache: () => {},
    runMiniGameSerialized: (_, operation) => Promise.resolve().then(operation),
    miscMiniGameAutomationPromise: null,
  };
  for (const name of ["createMiniGameAutomationRuntime", "getMiniGameAutomationRuntime", "clampMiniGameNumber", "buildMiniGameAutomationView", "resetMiniGameAutomationRuntime", "launchMiniGameAutomation"]) {
    const begin = source.indexOf(`function ${name}(`);
    const end = source.indexOf("\n}", begin) + 2;
    vm.runInNewContext(source.slice(begin, end), context);
  }
  context.idleMiniGameAutomationRuntime = context.createMiniGameAutomationRuntime();
  const releases = {};
  const seen = [];
  context.executeMiniGameAutomation = async (_, kind) => {
    const runtime = context.getMiniGameAutomationRuntime();
    seen.push(runtime.kind);
    await new Promise((resolve) => { releases[kind] = resolve; });
    context.getMiniGameAutomationRuntime().processed += 1;
    context.getMiniGameAutomationRuntime().running = false;
  };
  assert.equal(context.launchMiniGameAutomation({}, { kind: "fartovy" }).started, true);
  assert.equal(context.launchMiniGameAutomation({}, { kind: "katala" }).started, true);
  assert.equal(context.launchMiniGameAutomation({}, { kind: "katala" }).started, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, ["fartovy", "katala"]);
  const views = context.buildMiniGameAutomationView();
  assert.equal(views.jobs.fartovy.running, true);
  assert.equal(views.jobs.katala.running, true);
  context.loadFartovyAutoSpinSettings = async () => ({ enabled: true });
  let disabledFartovy = false;
  context.saveFartovyAutoSpinSettings = async (settings) => { disabledFartovy = !settings.enabled; };
  const stopBegin = source.indexOf("async function stopMiniGameAutomation(");
  vm.runInNewContext(source.slice(stopBegin, source.indexOf("\n}", stopBegin) + 2), context);
  await context.stopMiniGameAutomation(undefined, { kind: "katala" });
  assert.equal(context.getMiniGameAutomationRuntime("katala").stopRequested, true);
  assert.equal(context.getMiniGameAutomationRuntime("fartovy").stopRequested, false);
  assert.equal(disabledFartovy, false);
  releases.katala();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(context.getMiniGameAutomationRuntime("katala").processed, 1);
  assert.equal(context.getMiniGameAutomationRuntime("fartovy").processed, 0);
  assert.equal(context.getMiniGameAutomationRuntime("fartovy").running, true);
  await context.stopMiniGameAutomation(undefined, { kind: "fartovy" });
  assert.equal(disabledFartovy, true);
  assert.equal(context.getMiniGameAutomationRuntime("fartovy").stopRequested, true);
  releases.fartovy();
});

test("all five games keep recent results and count only successful rewards in the Moscow day", () => {
  const game = (action, data = {}) => ({ action, at: "2026-12-23T21:30:00Z", ok: true, ...data });
  const entries = [
    ...Array.from({ length: 60 }, () => game("fartovy-spin-auto")),
    game("poker-finish", { outcome: { reward: { pinkMatches: 45 } } }),
    game("poker-draw", { ok: false, outcome: { reward: { pinkMatches: 100 } } }),
    game("wheel-cash", { outcome: { reward: [{ type: "rubles", amount: 500 }] } }),
    game("katala-finish"), ...Array.from({ length: 12 }, () => game("dice-roll")),
    game("other-action"),
  ];
  const summary = __test.buildMiniGameDailyStats(entries);
  assert.equal(summary.length, 5);
  const poker = summary.find(entry => entry.kind === "poker");
  assert.equal(poker.actions, 2);
  assert.equal(poker.successes, 1);
  assert.equal(poker.dayKey, "2026-12-24");
  assert.deepEqual(poker.rewards, { pinkMatches: 45 });
  assert.deepEqual(summary.find(entry => entry.kind === "wheel").rewards, { rubles: 500 });
  const rows = __test.recentGameEntries(entries);
  assert.deepEqual(rows.slice(0, 30), entries.slice(0, 30));
  assert.equal(rows.length, 39);
  assert.equal(rows.filter(row => row.action === "dice-roll").length, 5);
});

test("the app and the runners evaluate the same compact, long and structured playing cards", () => {
  const full = ["10_spades", "J_spades", "Q_spades", "K_spades", "A_spades"];
  const mixed = ["10S", { rank: "J", suit: "spades" }, "Q♠", "K-spades", { code: "AS" }];
  assert.equal(rules.evaluatePokerHand(mixed).code, "royal_flush");
  assert.equal(__test.evaluatePokerHand(full).code, "royal_flush");
  assert.equal(__test.evaluatePokerHand(["AH","2S","3D","4H","5C"]).code, "straight");
  assert.equal(__test.evaluatePokerHand(["1H","2C","3H","4D","5D"]).code, "incomplete");
  assert.equal(rules.normalizePokerCard({ id: 8, rank: "T", suit: "d" }).rank, 10);
  assert.equal(rules.normalizePokerCard("5D").suit, "diamonds");
  assert.deepEqual(__test.choosePokerReplacementIndexes(mixed, ["royal_flush"]), []);
});

test("poker quotes and limits follow the server, including zero remaining hands and changed prices", async () => {
  const game = { entry: { chipsCost: 2, soapCost: 4, soapDailyLimit: 25 }, soapPlaysUsedToday: 22 };
  assert.deepEqual(rules.pokerEntry(game), { chipsCost: 2, soapCost: 4, remaining: 3 });
  assert.deepEqual(rules.costLimit("poker", {chipHands: 5, soapHands: 3}, game), { chips: 10, soap: 12 });
  assert.equal(rules.pokerEntry({}).remaining, null);
  assert.equal(rules.pokerEntry({ ...game, soapPlaysUsedToday: 100 }).remaining, 0);
  assert.throws(() => __test.validatePokerEntry(game, { chipHands: 1, expectedChipsCost: 1 }), /Цена/);
  const { run } = runner("runPokerAutomation", { getPokerGameState: async () => game });
  await assert.rejects(() => run({}, {allowSoap: true, soapHands: 4, targets: ["flush"]}), /лимит/);
});

test("a resumed dice game costs no entry and a budget can pay for whole games only", () => {
  const dice = { bets: [{ betId: 2, priceRubles: 30 }] };
  const input = { betId: 2, maxGames: 10, budgetRubles: 100 };
  assert.deepEqual(rules.costLimit("dice", input, dice), { rubles: 90 });
  assert.deepEqual(rules.costLimit("dice", { ...input, maxGames: 1 }, { ...dice, activeGame: {} }), { rubles: 0 });
  assert.deepEqual(rules.costLimit("fartovy", { bet: 10, maxSpins: 100, freeOnly: true }), { slotsGrass: 0 });
  assert.deepEqual(rules.costLimit("wheel", { maxSpins: 25 }), { tickets: 25 });
  assert.equal(rules.wheelPrize("blue_75"), "Синие спички +75");
  assert.equal(rules.wheelPrize("tattoo_part"), "Часть наколки");
});

test("manual slots recheck the exact bet, open bonus, free spin and balance before POST", () => {
  const slots = { bet: 2, slotsGrass: 100, freeSpins: 0 };
  const request = { expectedBet: 2, freeOnly: true };
  assert.throws(() => __test.validateSlotsSpin(slots, request), /Бесплатные/);
  assert.throws(() => __test.validateSlotsSpin({ ...slots, bet: 3 }, request), /Ставка/);
  assert.throws(() => __test.validateSlotsSpin({ ...slots, bonusActive: true }, {}), /бонус/);
  assert.throws(() => __test.validateSlotsSpin({ ...slots, slotsGrass: 1 }, {}), /Недостаточно/);
  assert.doesNotThrow(() => __test.validateSlotsSpin({ ...slots, freeSpins: 1, slotsGrass: 0 }, request));
});

test("a limited slots run stops immediately for bonus selection and never spends after free spins", async () => {
  for (const freeOnly of [true, false]) {
    const state = { slotsGrass: 99, bet: 2, freeSpins: 1 };
    const calls = [];
    const { run, runtime } = runner("runSlotsAutomation", {
      getSlotsSpinAvailability: __test.getSlotsSpinAvailability,
      shouldSetFartovyBet: __test.shouldSetFartovyBet,
      getSlotsGameState: async () => state,
      performAutomatedMiniGameRequest: async (_, action) => {
        calls.push(action);
        state.freeSpins = 0;
        state.bonusActive = !freeOnly;
        return {ok:true, data:{}};
      },
    });
    await run({}, { bet: 2, freeOnly, maxSpins: 4, autoBonus: false });
    assert.equal(runtime.reason, freeOnly ? "no_free_spins" : "pending_bonus");
    assert.equal(runtime.spent.slotsGrass, undefined);
    assert.deepEqual(calls, ["fartovy-spin-auto"]);
  }
});

test("stopping an autoplay delay leaves the current Poker or Katala hand for the player", async () => {
  for (const name of ["runPokerAutomation", "runKatalaAutomation"]) {
    const posts = [];
    const { run, runtime, context } = runner(name, {
      setTimeout, clearTimeout,
      getPokerGameState: async () => ({}), getKatalaGameState: async () => ({ rerollsMax: 2 }),
      performAutomatedMiniGameRequest: async (_, action) => {
        posts.push(action);
        return { ok: true, data: { cards: ["A_hearts", "A_clubs", "9_hearts", "6_hearts", "2_hearts"], rerollsMax: 2 } };
      },
    });
    const begin = source.indexOf("function waitMiniGameDelay(");
    vm.runInNewContext(source.slice(begin, source.indexOf("\n}", begin) + 2), context);
    const work = run({}, { targets: name === "runPokerAutomation" ? ["flush"] : ["KK"], allowChips: true, chipHands: 2, delayMs: 60000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof runtime.endPause, "function");
    runtime.stopRequested = true;
    runtime.endPause();
    await work;
    assert.equal(runtime.endPause, null);
    assert.deepEqual(posts, [name === "runPokerAutomation" ? "poker-chips-auto" : "katala-start-auto"]);
  }
});

test("the dashboard refreshes a finished game even if a different game keeps running", () => {
  const poker = { running: true, startedAt: "A" };
  const before = { running: true, jobs: { poker, fartovy: { running: true } } };
  assert.equal(rules.gameRunEnded(before, before), false);
  assert.equal(rules.gameRunEnded(before, { ...before, jobs: { ...before.jobs, poker: { running: false } } }), true);
  assert.equal(rules.gameRunEnded(before, { ...before, jobs: { ...before.jobs, poker: { ...poker, startedAt: "B" } } }), true);
  assert.equal(rules.gameRunEnded(before, { running: false, jobs: {} }), true);
  assert.equal(rules.gameRunEnded(null, before), false);
});

test("only paid slots spins count as spending in a mixed run", async () => {
  const state = { slotsGrass: 99, bet: 2, freeSpins: 2 };
  const { run, runtime } = runner("runSlotsAutomation", {
    getSlotsSpinAvailability: __test.getSlotsSpinAvailability,
    shouldSetFartovyBet: __test.shouldSetFartovyBet,
    getSlotsGameState: async () => ({ ...state }),
    performAutomatedMiniGameRequest: async () => {
      if (state.freeSpins) state.freeSpins--;
      else state.slotsGrass -= state.bet;
      return { ok: true, data: {} };
    },
  });
  await run({}, { bet: 2, maxSpins: 3 });
  assert.equal(runtime.processed, 3);
  assert.equal(runtime.spent.slotsGrass, 2);
  assert.equal(state.slotsGrass, 97);
});

test("game history is keyed by account and stale actions cannot apply to the next player", () => {
  const a = __test.miniGameHistoryPath("701");
  assert.equal(path.basename(path.dirname(a)), "701");
  assert.notEqual(a, __test.miniGameHistoryPath(702));
  assert.notEqual(a, __test.miniGameHistoryPath(null));
  assert.throws(() => __test.miniGameHistoryPath("../x"), /numeric/);
  assert.throws(() => __test.checkGameAccount("701", 702), { code: "AUTH_SESSION_CHANGED" });
  assert.doesNotThrow(() => __test.checkGameAccount("701", 701));
});

test("focused game updates keep the other boards and propagate a shared ruble balance", () => {
  const prior = {
    katala: { balances: { rubles: 578 } },
    poker: { balances: { chips: 10 } },
    wheel: { balances: { rubles: 578, fortune_tickets: 4 } },
    fartovy: { balances: { rubles: 578, green_matches: 1 } },
  };
  const update = { dice: { available: true, balances: { rubles: 568, black_matches: 420 } } };
  const next = rules.mergeGameUpdate(prior, update, "dice");
  assert.equal(next.poker, prior.poker);
  assert.equal(next.katala.balances.rubles, 568);
  assert.equal(next.wheel.balances.rubles, 568);
  assert.equal(next.fartovy.balances.green_matches, 1);
  assert.equal(next.dice.balances.black_matches, 420);
  assert.equal(prior.katala.balances.rubles, 578);
  assert.equal(rules.mergeGameUpdate(next, { dice: { available: false, balances: { rubles: 0 } } }, "dice").wheel.balances.rubles, 568);
});

test("current dice chests, score and wheel experience are taken from the game", () => {
  const offers = { chests: [{ chestId: 1, costBlackMatches: 1000 }, { chestId: 2, costBlackMatches: 1500 }, { chestId: 1, costBlackMatches: 1 }, { chestId: 3 }] };
  assert.deepEqual(rules.diceChests(offers), [{ chestId: 1, cost: 1000 }, { chestId: 2, cost: 1500 }]);
  assert.deepEqual(rules.diceChests({}), []);
  assert.equal(rules.wheelProgress({ wheelXpToNext: 620, wheelXp: 590 }).remaining, 30);
  assert.equal(rules.wheelProgress({ wheelXpToNext: 620 }), null);
  const loss = __test.normalizeMiniGameOutcome({ win: false, score: 2250, reward: { blackMatches: 10 } });
  assert.match(loss.message, /2\s250 очков/);
});

test("current dice game can finish without live bet offers or another charge", async () => {
  const commands = [];
  let activeGame = { canFinish: true, gameId: "one", seq: 3 };
  const state = async () => ({ activeGame, balances: { rubles: 0 } });
  const settings = { kind: "dice", resume: true, maxGames: 1, budgetRubles: 0, expectedGame: { gameId: "one", seq: 3 } };
  const plan = runner("buildMiniGameAutomationPlan", { getDiceGameState: state }).run;
  const { run } = runner("runDiceAutomation", {
    getDiceGameState: state,
    performAutomatedMiniGameRequest: async (_, action) => {
      commands.push(action);
      activeGame = null;
      return { ok: true, data: { win: false } };
    },
  });
  const quote = await plan({}, settings);
  assert.equal(quote.maxCost.rubles, 0);
  assert.equal(quote.planned, 1);
  await run({}, quote.settings);
  assert.deepEqual(commands, ["dice-finish-auto"]);
  await assert.rejects(plan({}, settings), /измени/);
  await run({}, settings);
  assert.deepEqual(commands, ["dice-finish-auto"]);
});

test("a complete dice board advances the run without another GET, stale and incomplete replies re-read state", async () => {
  for (const delivery of ["complete", "stale", "partial", "wrong game"]) {
    const base = { gameId: "one", currentRound: 10, seq: 3, currentPoints: 250, savedPoints: 3650, dicesDropped: false, canFinish: false };
    const rolled = { ...base, seq: 4, dicesDropped: true, field: { 1: 1, 2: 2 } };
    const done = { ...base, seq: 5, canFinish: true, savedPoints: 4000 };
    const boards = [base, rolled, done, null];
    const actionNames = ["dice-roll-auto", "dice-claim-auto", "dice-finish-auto"];
    let reads = 0, index = 0;
    const { run, runtime } = runner("runDiceAutomation", {
      getDiceGameState: async () => { reads++; return { activeGame: boards[index] }; },
      performAutomatedMiniGameRequest: async (_, action, _url, body) => {
        assert.equal(action, actionNames[index]);
        if (index < 2) assert.equal(body.seq, boards[index].seq);
        if (index === 1) assert.deepEqual([...body.savedDices], [1]);
        if (++index === 3) return { ok: true, data: { win: true, state: { activeGame: null, balances: { rubles: 50 } } } };
        const game = { ...boards[index] };
        if (index === 1) {
          if (delivery === "partial") delete game.field;
          if (delivery === "stale") game.seq = 3;
          if (delivery === "wrong game") game.gameId = "two";
        }
        return { ok: true, data: { game } };
      },
    });
    await run({}, { resume: true, maxGames: 1, budgetRubles: 0, expectedGame: { gameId: "one", seq: 3 } });
    assert.equal(index, 3);
    assert.equal(reads, delivery === "complete" ? 1 : 2);
    assert.equal(runtime.processed, 1);
    assert.equal(runtime.successes, 1);
    assert.deepEqual(runtime.spent, {});
  }
});

test("rolls, successful requests, completed games and wins mean different things", () => {
  const at = "2026-12-24T00:00:00.000Z";
  const history = [
    { at, action: "dice-roll" }, { at, action: "dice-claim-auto" },
    { at, action: "dice-finish", outcome: __test.normalizeMiniGameOutcome({ win: false, score: 2250, reward: { blackMatches: 10 } }) },
    { at, action: "dice-finish-auto", outcome: __test.normalizeMiniGameOutcome({ win: true }) },
    { at, action: "dice-chest", outcome: __test.normalizeMiniGameOutcome({ randomRewards: [{ hides: 3, chestId: 1 }, { sugar: 2 }] }) },
    { at, action: "dice-finish", ok: false },
  ];
  const [stats] = __test.buildMiniGameDailyStats(history);
  assert.equal(stats.actions, 6);
  assert.equal(stats.successes, 5);
  assert.equal(stats.rounds, 2);
  assert.equal(stats.wins, 1);
  assert.equal(stats.losses, 1);
  assert.deepEqual(stats.rewards, { blackMatches: 10, hides: 3, sugar: 2 });
});

test("monthly and Zaruba wait for Katala and leave an existing game untouched", async () => {
  const monthly = { active: true, today: { action: "ScamGambler", target: 1, progress: 0 } };
  let reads = 0;
  let state = { activeHand: {}, lastFreePlayTime: null };
  const client = {
    get: async () => { reads++; return { ok: true, data: state }; },
    post: async () => assert.fail("another hand at the table"),
  };
  await __test.runMiniGameSerialized("katala", async () => {
    const step = await __test.executeMonthlyCheapAction(client, "1", monthly);
    assert.equal(step.reason, "katala_automation_running");
  });
  assert.equal(reads, 0);
  assert.equal((await __test.executeMonthlyCheapAction(client, "1", monthly)).reason, "active_foreign_hand");
  const task = { execution: { strategy: "katala_cheap" } };
  const response = await __test.executeZarubaDirectTask(task, {}, { withContext: (_, fn) => fn({ client }) });
  assert.equal(response.executed, false);
  assert.equal(response.reason, "active_foreign_hand");
  state = { level: 2 };
  assert.equal((await __test.executeMonthlyCheapAction(client, "1", monthly)).reason, "katala_price_unknown");
});
