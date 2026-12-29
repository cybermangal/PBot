"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-game-bags-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith("pbot-game-bags-")) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const api = require("../lib/api-client");
const { gameBagGroup } = require("../lib/game-bags");
const account = "20901";
const reads = [];
const posts = [];
const ok = data => ({ ok: true, status: 200, data: { success: true, data } });
let states, reply;
api.loadSessionSnapshot = async () => ({ telegram: { initDataUnsafe: { user: { id: account } } } });
api.createApiClient = async () => ({
  accountId: account,
  async get(url, options) {
    reads.push(url);
    assert.equal(options.throttle, false);
    if (!states[url]) throw new Error("offline");
    return ok(states[url]);
  },
  async post(url, options) {
    posts.push({ url, options });
    return reply();
  },
});
const svc = require("../lib/ui-service");
const view = () => svc.getBagsDashboard(undefined, "games");
const request = bag => ({
  family: "games", mode: bag.mode, action: "open", bagId: bag.bagId, confirmed: true,
  expectedAccountId: account, expectedStateVersion: bag.stateVersion,
});
const open = (bag, overrides) => svc.runBagsAction({ ...request(bag), ...overrides });
const getBag = async (mode, id = 1) => (await view()).games.groups.find(group => group.mode === mode)
  .bags.find(bag => bag.bagId === String(id));

test.beforeEach(() => {
  reads.length = posts.length = 0;
  states = {
    "/api/poker/state": { pinkMatches: 2000, royalChampion: { nickname: "private-name" } },
    "/api/wheel/state": { blueMatches: 1250, lastJackpotWinner: { id: "private-id" } },
    "/api/slots-game/info": { state: { slotsRed: 500, slotsOrenge: 305, slotsGrass: 5000 } },
    "/api/dice/state": { balances: { blackMatches: 2500 }, chests: [
      { chestId: 1, costBlackMatches: 1000 }, { chestId: 2, costBlackMatches: 1500 },
    ] },
  };
  reply = () => ok({ rewards: { authority: 750 } });
});

test("game bags list and dry runs cover all cases with the correct currency and game ID", async () => {
  const dashboard = await view();
  assert.equal(dashboard.selfUserId, account);
  assert.deepEqual(reads.sort(), Object.keys(states).sort());
  assert.doesNotMatch(JSON.stringify(dashboard), /private-|slotsGrass|jackpot|royalChampion|\/api\//i);
  const offers = dashboard.games.groups.flatMap(group => group.bags);
  assert.deepEqual(offers.map(bag => [bag.mode, bag.currency, bag.cost]), [
    ["poker", "pink_matches", 500], ["poker", "pink_matches", 1000], ["poker", "pink_matches", 1500],
    ["wheel", "blue_matches", 140], ["wheel", "blue_matches", 300],
    ["wheel", "blue_matches", 600], ["wheel", "blue_matches", 1200],
    ["dice", "black_matches", 1000], ["dice", "black_matches", 1500],
    ["fartovy", "red_matches", 120], ["fartovy", "orange_matches", 300], ["fartovy", "red_matches", 450],
  ]);
  for (const bag of offers) {
    assert.equal(bag.canOpen, true);
    const plan = await open(bag, { confirmed: false, dryRun: true });
    const id = Number(bag.bagId);
    const expected = {
      poker: ["/api/poker/box/open?caseId=" + id, null],
      wheel: ["/api/wheel/open-case", { caseId: id }],
      dice: ["/api/dice/chest/open", { chestId: id }],
      fartovy: ["/api/slots-game/open-chest", { chestId: id }],
    };
    assert.equal(plan.executed, false);
    assert.deepEqual([plan.pathname, plan.payload], expected[bag.mode]);
  }
  assert.deepEqual(posts, []);
});

test("no balance fallback to green matches, other colours or an unavailable game", async () => {
  delete states["/api/poker/state"];
  states["/api/wheel/state"] = { ok: false, blueMatches: 5000 };
  states["/api/slots-game/info"].state = { slotsGrass: 100000, slotsRed: 119, slotsOrange: 300 };
  const { groups } = (await view()).games;
  const [poker, wheel, dice, slots] = groups;
  assert.ok(poker.issue && wheel.issue);
  assert.equal(poker.balances.pink_matches, null);
  assert.ok(dice.bags.every(bag => bag.canOpen));
  assert.deepEqual(slots.bags.map(bag => bag.canOpen), [false, true, false]);
  await assert.rejects(open(slots.bags[0]), /Не хватает/);
  await assert.rejects(open(poker.bags[0]), /получить данные/);
  states["/api/slots-game/info"].state.bonusActive = true;
  await assert.rejects(open(slots.bags[1]), /бонусную игру/);
  const blocked = gameBagGroup("wheel", { blueMatches: 1200 }, true);
  assert.match(blocked.issue, /автоплей/);
  assert.ok(blocked.bags.every(bag => !bag.canOpen));
  assert.equal(gameBagGroup("wheel", { blueMatches: "bad" }, false).bags[0].unlocked, false);
  assert.deepEqual(posts, []);
});

test("a confirmed bag cannot be replaced, replayed for another price or sent for a different account", async () => {
  const chest = await getBag("dice", 2);
  reads.length = 0;
  await assert.rejects(open(chest, { confirmed: false }), /подтвердите/);
  await assert.rejects(open(chest, { expectedStateVersion: "" }), /подтвердите/);
  await assert.rejects(open(chest, { expectedAccountId: null }), /подтвердите/);
  await assert.rejects(open(chest, { expectedAccountId: "123" }), { code: "AUTH_SESSION_CHANGED" });
  await assert.rejects(open(chest, { mode: "__proto__" }), /Неизвестная/);
  await assert.rejects(open(chest, { action: "exchangeOre" }), /Неизвестная/);
  assert.deepEqual(reads, []);
  await assert.rejects(open(chest, { bagId: "1" }), { code: "state_version_mismatch" });
  await assert.rejects(open(chest, { bagId: "1?caseId=8" }), /недоступна/);
  await assert.rejects(open(chest, { mode: "poker" }), { code: "state_version_mismatch" });
  states["/api/dice/state"].chests[1].costBlackMatches = 1401;
  await assert.rejects(open(chest), { code: "state_version_mismatch" });
  states["/api/dice/state"].chests = [];
  await assert.rejects(open(chest), /список сундуков/);
  assert.deepEqual(posts, []);
});

test("manual openings post once, refresh only their own game and log the actual reward", async () => {
  const cases = [
    ["poker", 3, "/api/poker/state", "/api/poker/box/open?caseId=3", undefined],
    ["wheel", 4, "/api/wheel/state", "/api/wheel/open-case", { caseId: 4 }],
    ["fartovy", 2, "/api/slots-game/info", "/api/slots-game/open-chest", { chestId: 2 }],
    ["dice", 2, "/api/dice/state", "/api/dice/chest/open", { chestId: 2 }],
  ];
  for (const [mode, id, path, endpoint, payload] of cases) {
    const bag = await getBag(mode, id);
    reads.length = posts.length = 0;
    reply = () => {
      states[path] = { ...states[path], state: { ...states[path], balances: { [bag.currency]: 5 } } };
      return ok(mode === "dice"
        ? { authority: 25, hides: 3, state: { balances: { blackMatches: 5 } } }
        : { rewards: { authority: 25 }, hidesTotal: 3, tattoo: { id: 45, name: "Пиковый туз", cardPreviewUrl: "/assets/ace.png" } });
    };
    const result = await open(bag);
    assert.deepEqual(reads, [path, path]);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, endpoint);
    assert.deepEqual(posts[0].options.json, payload);
    assert.equal(posts[0].options.retryOnRateLimit, false);
    assert.equal(posts[0].options.retryOnAuth, false);
    if (mode === "dice") assert.match(posts[0].options.headers["Idempotency-Key"], /^[\da-f-]{36}$/);
    assert.equal(result.group.balances[bag.currency], 5);
    assert.equal(result.group.bags.find(entry => entry.bagId === bag.bagId).canOpen, false);
    assert.equal(result.history.bagTitle, bag.title);
    assert.deepEqual(result.history.outcome.reward, { authority: 25, hides: 3 });
    if (mode !== "dice") {
      assert.equal(result.history.outcome.rewardWearables[0].name, "Пиковый туз");
      assert.match(result.history.outcome.rewardWearables[0].imageUrl, /^https:.*\/assets\/ace.png$/);
    }
  }
});

test("the receipt accepts direct dice rewards and keeps a separate typed reward alongside hides", async () => {
  const chest = await getBag("dice");
  reply = () => ({ ok: true, status: 200, data: {} });
  await assert.rejects(open(chest), /не подтвердила/);
  reply = () => ({ ok: true, status: 200, data: { authority: 10, cigarettes: 20, hides: 5 } });
  assert.deepEqual((await open(chest)).history.outcome.reward, { authority: 10, cigarettes: 20, hides: 5 });
  const wheel = await getBag("wheel");
  reply = () => ok({ reward: { type: "sugar", amount: 25 }, hidesTotal: 7 });
  assert.deepEqual((await open(wheel)).history.outcome.reward, [{ type: "sugar", amount: 25 }, { hides: 7 }]);
  assert.equal(posts.length, 3);
});

test("concurrent clicks recheck the balance inside the game queue", async () => {
  const bag = await getBag("poker", 1);
  reply = () => {
    states["/api/poker/state"].pinkMatches -= 500;
    return ok({ rewards: { sugar: 22 } });
  };
  const [first, second] = await Promise.allSettled([open(bag), open(bag)]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.reason.code, "state_version_mismatch");
  assert.equal(posts.length, 1);
});

test("rejection never reports a prize and failed postflight preserves a confirmed opening", async () => {
  const bag = await getBag("wheel");
  reply = () => ok({ success: false, error: "not_enough_currency" });
  await assert.rejects(open(bag), /не подтвердила/);
  assert.equal(posts.length, 1);
  reply = () => {
    delete states["/api/wheel/state"];
    return ok({ rewards: { cigarettes: 200 }, token: "secret", tattooId: 20, tattooNew: false });
  };
  const result = await open(bag);
  assert.equal(posts.length, 2);
  assert.equal(result.executed, true);
  assert.equal(result.history.outcome.reward.cigarettes, 200);
  assert.deepEqual(result.history.outcome.rewardWearables, []);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.ok(result.group.issue);
  assert.ok(result.group.bags.every(b => !b.canOpen));
});

test("a local history error after payment keeps the reward and never sends the opening again", async () => {
  const bag = await getBag("poker");
  const history = svc.__test.getAccountArtifactPath(account, "misc-minigame-history.json");
  assert.ok(path.resolve(history).startsWith(path.resolve(root) + path.sep));
  fs.mkdirSync(path.dirname(history), { recursive: true });
  fs.writeFileSync(history, "invalid fixture");
  try {
    reply = () => ok({ randomRewards: [{ type: "sugar", amount: 25 }], hidesTotal: 7 });
    const result = await open(bag);
    assert.equal(result.executed, true);
    assert.equal(result.history.historyUnavailable, true);
    assert.deepEqual(result.history.outcome.reward, [{ type: "sugar", amount: 25 }, { hides: 7 }]);
    assert.equal(posts.length, 1);
  } finally { fs.writeFileSync(history, "[]"); }
});
