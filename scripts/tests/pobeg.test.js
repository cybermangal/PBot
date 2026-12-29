"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { buildPobegView } = require("../lib/pobeg-view");
const { readPobeg, readPobegTop, readPobegPlan, actPobeg } = require("../lib/pobeg");
const { collectionSource, bossDropIndex } = require("../lib/collection-sources");
const { createApiClient } = require("../lib/api-client");

const account = "123";
const ok = data => ({ ok: true, status: 200, data });
const now = Date.parse("2026-12-24T11:00:00Z");
const stats = { attack: 100, health: 100, defense: 25, crit: 5, stamina: 80, speed: 40 };
const skill = (skillId, target, stamina = 0, passive = false) => ({
  skillId, name: "Навык " + skillId, target, cooldown: 0, stamina, passive,
});
const views = (config, state, uid = account) => buildPobegView(config, state, uid, now);
const find = (commands, name) => [...commands.values()].filter(c => c.kind === name);
const bodies = (commands, name) => find(commands, name).map(c => c.body);
const options = (button, extra = {}) => ({ expectedAccountId: account, choice: button.id, ...extra });

function game() {
  const config = {
    run: { squadSize: 3, chunkDurationSeconds: 600, hitCooldownMs: 800 },
    heroes: [1, 2, 3, 4].map(heroId => ({ heroId, name: "Боец " + heroId, specIds: heroId === 1 ? [1, 2] : [],
      price: heroId === 4 ? { resource: "stashes", amount: 5 } : null })),
    enemies: [{ enemyId: 7, name: "Страж" }],
    skillLevelStep: 5, specChangePriceSoap: 4,
    specs: [1, 2].map(specId => ({ specId, name: "Ветка " + specId, tiers: [
      { tierId: 1, skillIds: [2, 3], priceStashes: 10, requiredHeroLevel: 5 },
      { tierId: 2, skillIds: [4], priceStashes: 20, requiredHeroLevel: 10 },
    ] })),
    skills: [skill(1, "enemy"), {
      ...skill(2, "friend", 30), description: "Лечение {heal}, защита {up}",
      descriptionValues: { heal: { type: "stat", stat: "attack", base: 1, perLevel: 0.1 },
        up: { type: "fixed", value: 0.12, format: "percent" } },
    }, skill(3, "deathFriend", 50), skill(4, "enemies", 10), skill(5, "friends", 0, true),
    skill(6, "self", 100), skill(7, "random", 10), skill(8, "unknown")],
    resources: [{ resourceId: 8, key: "food", packs: [{ packId: 9, amount: 4, priceSoap: 2 }] }],
    chest: { chestId: 1, priceStashes: 50, resources: { savings: 20 } },
    sets: { chest: { setName: "А", tattooIds: [7, 8] }, beglets: { setName: "Б", clothingIds: [7, 9] } },
    nodes: [{ nodeId: 1, type: "mission", name: "Дело", winText: "Успех", loseText: "Погоня" }],
    camp: { buff: { priceFood: 1 }, revive: { pricePills: 30 } },
    startPrices: [{ attempt: 1, price: { currency: "cigarettes", amount: 100 } }],
  };
  const state = {
    heroes: config.heroes.map(({ heroId }) => ({
      heroId, access: heroId === 4 ? "purchasable" : "owned", level: 11,
      stats, nextLevel: { level: 12, priceSavings: 10, stats }, activeSkillIds: [1, 2],
      specId: null, unlockedTiers: [], selectedSkills: {},
    })),
    squad: [1, 2, 3], attempts: { used: 0, nextPrice: { currency: "cigarettes", amount: 100 } },
    access: { available: true, requiredAuthority: 10000, escapeParts: { unlocked: 8, required: 8 } },
    run: null, bestKm: 0, ownedTattoos: { chest: [7] }, ownedClothing: [9],
    resources: { stashes: 50, savings: 10, pills: 40, food: 3 },
  };
  const calls = [];
  const client = {
    pobeg: {
      config: async () => ok(config), state: async () => ok({ success: true, data: state }),
      perform: async (kind, body) => { calls.push({ kind, body }); return ok({ success: true }); },
    },
    players: { init: async () => ok({ currencies: { cigarettes: 1000, soap: 100, sugar: 0 } }) },
  };
  const run = (type, extra = {}) => (state.run = {
    runSeq: 30, km: 7, nodeSeq: 5, remainingSeconds: 10, status: "active", node: { nodeId: 1, type, ...extra },
    squad: state.squad.map(heroId => ({ heroId, level: 11, state: "alive", health: 100, maxHealth: 100, stamina: 80, maxStamina: 80 })),
  });
  const battle = () => {
    const current = run("battle");
    return current.battle = {
      battleId: 4, seq: 0, actorId: 0, round: 1, result: null,
      fighters: [
        ...current.squad.map((hero, i) => ({ ...hero, side: "hero", refId: hero.heroId, id: i,
          skillIds: config.skills.map(s => s.skillId), cooldowns: {}, attack: 100 })),
        ...[3, 4].map(id => ({ side: "enemy", id, refId: 7, health: id === 4 ? 25 : 90, maxHealth: 100, state: "alive" })),
      ],
    };
  };
  return { config, state, client, calls, run, battle, read: () => views(config, state) };
}

async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-pobeg-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  return dir;
}

test("entry needs a full distinct team, current access and a quoted attempt", () => {
  const { config, state, read } = game();
  const base = read();
  assert.equal(base.view.secondsPerStage, 600);
  assert.deepEqual(base.view.start.cost, { key: "cigarettes", amount: 100 });
  assert.equal(base.view.start.id, read().view.start.id);
  assert.notEqual(base.view.start.id, views(config, state, "456").view.start.id);
  for (const squad of [[1, 1, 3], [1, 2, 4], [1, 2, null], [1, 2]]) {
    state.squad = squad;
    assert.equal(read().view.start, null);
  }
  state.squad = [1, 2, 3];
  state.access.available = false;
  state.access.escapeParts.unlocked = 1;
  state.access.unavailableReason = "escape_parts_required";
  assert.equal(read().view.start, null);
  assert.equal(read().view.access.unlocked, 1);
  assert.deepEqual(bodies(read().commands, "squad")[0], { slot: 1, heroId: null });
  state.squad[1] = null;
  assert.deepEqual(bodies(read().commands, "squad")[1], { slot: 2, heroId: 2 });
  state.squad[1] = 2;
  state.access.available = true;
  for (const price of [null, { currency: "other", amount: 3 }, { currency: "sugar", amount: -1 }]) {
    state.attempts.nextPrice = price;
    assert.equal(read().view.start, null);
  }
  delete state.run;
  assert.throws(read, /неполные/);
});

test("heroes can only take the next level, choose a real skill and unlock a valid tier", () => {
  const { state, read, run } = game();
  const hero = state.heroes[0];
  const base = read();
  assert.deepEqual(bodies(base.commands, "train")[0], { heroId: 1, toLevel: 12 });
  assert.equal(base.view.heroes[0].skills[1].description, "Лечение 120, защита 12%");
  assert.equal(base.view.heroes[0].specs[0].choose.cost, null);
  assert.deepEqual(bodies(base.commands, "recruit"), [{ heroId: 4 }]);
  assert.deepEqual(bodies(base.commands, "unlock"), []);
  hero.specId = 1;
  hero.nextLevel.level = 13;
  assert.equal(read().view.heroes[0].train, null);
  assert.deepEqual(read().view.heroes[0].specs[1].choose.cost, { key: "soap", amount: 4 });
  assert.deepEqual(bodies(read().commands, "unlock"), [{ heroId: 1, specId: 1, tierId: 1 }]);
  hero.unlockedTiers = [1, 2];
  assert.deepEqual(bodies(read().commands, "skill").map(v => v.skillId), [2, 3]);
  hero.selectedSkills = { 1: 2 };
  assert.deepEqual(bodies(read().commands, "skill").map(v => v.skillId), [3, 4]);
  hero.unlockedTiers = [1];
  hero.level = 9;
  assert.deepEqual(bodies(read().commands, "unlock"), []);
  hero.level = 10;
  state.resources.stashes = 19;
  assert.equal(read().view.heroes[0].specs[0].tiers[1].unlock.id, undefined);
  run("camp");
  const { commands } = read();
  for (const kind of ["squad", "recruit", "train", "specialize", "unlock", "skill", "start"]) {
    assert.equal(find(commands, kind).length, 0);
  }
});

test("chests and Крест keep tattoo and clothing ownership separate and link from the collection", () => {
  const { state, read } = game();
  assert.deepEqual(read().view.store.rewards.map(r => [r.kind, r.source, r.have, r.total]), [
    ["tattoo", "Сундук", 1, 2], ["clothing", "Победа над Крестом", 1, 2],
  ]);
  assert.deepEqual(bodies(read().commands, "pack"), [{ resourceId: 8, packId: 9 }]);
  assert.deepEqual(bodies(read().commands, "chest"), [{ chestId: 1 }]);
  state.resources.stashes = 1;
  assert.equal(read().view.store.chest.id, undefined);
  assert.equal(read().view.heroes[3].hire.id, undefined);
  for (const [description, expected] of [["из сундука", "Побег · сундук"], ["над Крестом", "Побег · победа над Крестом"]]) {
    const source = collectionSource({ type: "tattoo", id: 8, description,
      sources: [{ source: "event", subId: "pobeg" }] }, {}, bossDropIndex({ bosses: [] }));
    assert.equal(source.sourceLabel, expected);
    assert.deepEqual(source.target, { tab: "misc", mode: "events", id: "pobeg", label: "К побегу" });
  }
});

test("a run follows the live node sequence and cannot spend an unknown price or use expired controls", () => {
  const { read, run } = game();
  const route = run("stash", { opens: 0, nextPrice: { amount: 0 } });
  assert.deepEqual(bodies(read().commands, "search"), [{ nodeSeq: 5 }]);
  assert.equal(read().view.run.until, now + 10000);
  route.node.nextPrice = { amount: 10, currency: "other" };
  assert.equal(find(read().commands, "search").length, 0);
  route.node.nextPrice = { amount: 2, resource: "food" };
  route.node.opens = 1;
  assert.deepEqual(find(read().commands, "search")[0].button.cost, { key: "food", amount: 2 });
  route.node.nextPrice = null;
  assert.equal(read().view.run.actions.length, 1);
  const mission = run("mission");
  assert.deepEqual(bodies(read().commands, "mission"), [{ nodeSeq: 5 }]);
  assert.equal(read().view.run.actions.at(-1).label, "Пропустить");
  mission.node.result = "lose";
  assert.equal(read().view.run.actions.at(-1).label, "В бой");
  assert.equal(read().view.run.detail, "Погоня");
  run("cross", { pathIds: [1, 2, -1, null] });
  assert.deepEqual(bodies(read().commands, "route"), [{ nodeSeq: 5, pathId: 1 }, { nodeSeq: 5, pathId: 2 }]);
  const boss = run("boss", { enemyId: 7 });
  assert.equal(read().view.run.title, "Страж");
  assert.equal(find(read().commands, "boss").filter(c => c.button.warning).length, 3);
  boss.squad.splice(1);
  assert.deepEqual(bodies(read().commands, "boss"), [{ nodeSeq: 5, choice: "fight" }]);
  assert.ok(read().view.run.finish.warning);
  boss.remainingSeconds = 0;
  assert.equal(read().view.run.active, false);
  assert.deepEqual(read().view.run.actions, []);
  assert.equal(read().view.run.finish.warning, "");
  assert.deepEqual(bodies(read().commands, "finish"), [{ runSeq: 30 }]);
});

test("camp prices use current supplies and healthy fighters cannot waste pills", () => {
  const { state, run, read } = game();
  const camp = run("camp", { heroes: [1, 2, 3].map(heroId =>
    ({ heroId, healPills: 2, staminaPills: 3, buffAvailable: true, reviveAvailable: true })) });
  camp.squad[1].health--;
  camp.squad[1].stamina--;
  camp.squad[2].state = "fallen";
  assert.deepEqual(bodies(read().commands, "heal"), [{ nodeSeq: 5, heroId: 2 }]);
  assert.deepEqual(bodies(read().commands, "stamina"), [{ nodeSeq: 5, heroId: 2 }]);
  assert.deepEqual(bodies(read().commands, "revive"), [{ nodeSeq: 5, heroId: 3 }]);
  assert.deepEqual(bodies(read().commands, "buff").map(b => b.heroId), [1, 2]);
  state.resources.pills = 29;
  assert.deepEqual(bodies(read().commands, "revive"), []);
});

test("camp shows the actual food benefit and pill rates and identifies who will receive them", () => {
  const { config, run, read } = game();
  config.camp.healPerPill = 40;
  config.camp.staminaPerPill = 20;
  config.camp.buff.skillId = 20;
  config.stats = [{ statId: 1, name: "Атака" }, { statId: 2, name: "Защита" }];
  config.effects = config.stats.map(({ statId }) => ({
    statId, effectId: statId + 10, type: "stats", operation: "percent", durationUnit: "battle",
  }));
  const buff = { ...skill(20, "self", 0, true), description: "Бонус лагеря", effects: [
    { effectId: 11, duration: 2, value: 0.1 }, { effectId: 12, duration: 2, value: 0.1 },
  ] };
  config.skills.push(buff);
  run("camp", { heroes: [{ heroId: 2, buffAvailable: true }] });
  const current = read();
  assert.match(current.view.run.detail, /40 здоровья или 20 выносливости/);
  assert.match(current.view.run.detail, /атака и защита \+10% на 2 боя/);
  assert.equal(find(current.commands, "buff")[0].button.warning, "Боец 2");
  buff.effects[0].duration = 1;
  assert.doesNotMatch(read().view.run.detail, /на 2 боя/);
  assert.match(read().view.run.detail, /Бонус лагеря/);
});

test("only advertised chest and battle drops are shown, never as guaranteed rewards", () => {
  const { state, config, read, battle } = game();
  assert.deepEqual(read().view.store.possibleDrops, []);
  Object.assign(config.chest, { randomCurrencies: ["rubles", "sugar", "rubles", "<script>"],
    randomWeapons: ["gunshot"], hasSetPart: true, hasClothing: true });
  assert.deepEqual(read().view.store.possibleDrops, ["rubles", "sugar", "gunshot", "tattoos", "clothing"]);
  const active = battle();
  assert.equal(read().view.run.detail, "");
  Object.assign(config.nodes[0], { type: "battle", hasSetPart: true });
  assert.match(read().view.run.detail, /может выпасть наколка/);
  Object.assign(state.run.node, { hasSetPart: false, hasClothing: true });
  assert.match(read().view.run.detail, /может выпасть вещь/);
  assert.doesNotMatch(read().view.run.detail, /наколка/);
  active.result = "lose";
  assert.equal(read().view.run.detail, "");
});

test("a timeout during combat leaves no hit or claim and is distinct from a missing clock", () => {
  const { state, read, battle } = game();
  const fight = battle();
  state.run.remainingSeconds = 0;
  assert.equal(read().view.run.title, "Время истекло");
  assert.equal(read().view.run.battle.possible.length, 0);
  assert.equal(read().view.run.finish.warning, "");
  fight.result = "win";
  assert.equal(find(read().commands, "claim").length, 0);
  delete state.run.remainingSeconds;
  assert.equal(read().view.run.title, "Проверьте состояние побега");
  assert.ok(read().view.run.finish.warning);
});

test("battle targets respect control effects, stamina, cooldowns, defeat and the current step", async () => {
  const { battle, read } = game();
  const fight = battle();
  const source = await fs.readFile(path.join(__dirname, "../../ui/pobeg.js"), "utf8");
  const { nextHit } = vm.runInNewContext(source + "\nPobeg", {});
  const current = () => read().view.run.battle;
  assert.equal(current().actorId, 0);
  assert.deepEqual(current().fighters.slice(-2).map(f => f.name), ["Страж №1", "Страж №2"]);
  const hit = use => read().commands.get(nextHit(current(), use)?.id)?.body;
  assert.deepEqual(hit(false), { battleId: 4, seq: 0, actorId: 0, skillId: 1, targetId: 4 });
  assert.equal(hit(true).skillId, 4);
  assert.equal(hit(true).targetId, null);
  const old = nextHit(current(), false).id;
  fight.seq++;
  assert.equal(read().commands.has(old), false);
  fight.fighters[0].tauntedBy = 3;
  assert.equal(hit(false).targetId, 3);
  fight.fighters[1].health = 15;
  assert.equal(hit(true).targetId, 1);
  fight.fighters[2].state = "fallen";
  assert.equal(hit(true).targetId, 2);
  assert.equal(hit(true).skillId, 3);
  fight.fighters[0].cooldowns[3] = 2;
  assert.equal(hit(true).skillId, 2);
  fight.fighters[0].stamina = 0;
  assert.equal(hit(true).skillId, 1);
  assert.deepEqual(bodies(read().commands, "hit").map(b => b.skillId), [1]);
  fight.actorId = 4;
  assert.equal(nextHit(current(), true), null);
  fight.result = "win";
  assert.equal(read().view.run.actions.length, 1);
  assert.equal(nextHit(current(), true), null);
  fight.result = "lose";
  assert.equal(read().view.run.active, false);
  assert.equal(read().view.run.actions.length, 0);
});

test("actions are bound to account, state, level, balance, confirmed costs and the server's own parameters", async t => {
  const { client, config, state, read, calls } = game();
  const dir = await folder(t);
  const screen = await readPobeg(client, account);
  const start = options(screen.start);
  assert.equal((await actPobeg(client, account, start, dir)).dryRun, true);
  await assert.rejects(actPobeg(client, "777", start, dir), /аккаунт/);
  await assert.rejects(actPobeg(client, account, { ...start, choice: "start" }, dir), /действие/);
  state.attempts.nextPrice.amount++;
  await assert.rejects(actPobeg(client, account, { ...start, dryRun: false }, dir), /изменились/);
  state.attempts.nextPrice.amount = 5000;
  await assert.rejects(actPobeg(client, account, options(read().view.start, { dryRun: false }), dir), /валюты/);
  const recruit = options(screen.heroes[3].hire, { dryRun: false });
  client.pobeg.config = async () => {
    const next = structuredClone(config);
    next.heroes[3].price.amount = 6;
    return ok(next);
  };
  await assert.rejects(actPobeg(client, account, recruit, dir), /изменились/);
  const train = options(read().view.heroes[0].train, { dryRun: false });
  state.heroes[0].level++;
  await assert.rejects(actPobeg(client, account, train, dir), /изменились/);
  assert.deepEqual(calls, []);
  const move = options(read().view.heroes[1].move, { dryRun: false, body: { heroId: 5 }, kind: "start" });
  client.pobeg.perform = async (kind, body) => {
    calls.push({ kind, body });
    state.squad[1] = null;
    return ok({ squad: state.squad });
  };
  const result = await actPobeg(client, account, move, dir);
  assert.equal(result.applied, true);
  assert.deepEqual(result.view.squad, [1, null, 3]);
  assert.deepEqual(calls, [{ kind: "squad", body: { slot: 2, heroId: null } }]);
  await assert.rejects(actPobeg(client, account, move, dir), /изменились/);
  assert.equal(calls.length, 1);
});

test("ambiguous replies, duplicate clicks and failed refreshes never cause a second game action", async t => {
  const { client, read } = game();
  const dir = await folder(t);
  let requestCount = 0;
  const run = () => actPobeg(client, account, options(read().view.start, { dryRun: false }), dir);
  for (const [result, message] of [
    [{ ok: false, status: 409, data: { code: "stale_node" } }, /перешёл/],
    [ok({ success: false, code: "run_in_progress" }), /уже идёт/],
    [ok({}), /не подтвердила/],
    [{ ok: false, status: 429 }, /частые/],
    [null, /не подтвердила/],
  ]) {
    client.pobeg.perform = async () => {
      requestCount++;
      if (result === null) throw new Error("timeout");
      return result;
    };
    await assert.rejects(run(), message);
  }
  assert.equal(requestCount, 5);
  client.pobeg.perform = async () => {
    requestCount++;
    client.pobeg.state = async () => { throw new Error("unavailable"); };
    return ok({ run: { runSeq: 13 } });
  };
  const pending = run();
  await assert.rejects(run(), /Дождитесь/);
  const result = await pending;
  assert.equal(requestCount, 6);
  assert.equal(result.applied, true);
  assert.match(result.warning, /Обновите/);
  assert.equal(result.view, undefined);
});

test("fight uses the returned turn, rejects a stale choice and stops repeated hits", async t => {
  const { client, read, battle } = game();
  const b = battle();
  const dir = await folder(t);
  const btn = () => read().view.run.battle.possible[0].hits[0].attack;
  const act = button => actPobeg(client, account, options(button, { dryRun: false }), dir);
  const before = btn();
  let attempts = 0;
  client.pobeg.perform = async (kind, body) => {
    assert.equal(kind, "hit");
    assert.equal(body.seq, 0);
    attempts++;
    b.seq++;
    return ok({ battle: b, remainingSeconds: 7 });
  };
  const result = await act(before);
  assert.equal(result.view.run.battle.seq, 1);
  assert.equal(result.view.run.until - result.view.checkedAt, 7000);
  await assert.rejects(act(before), /изменились/);
  await assert.rejects(act(btn()), /рано/);
  assert.equal(attempts, 1);
});

test("record board is optional and omits account fields, photos and extraneous data", async () => {
  const { client } = game();
  client.pobeg.top = async () => ok({
    top: [{ place: 1, bestKm: 30, userId: 123, nickname: "Тест", secret: "omitted", photoUrl: "private" },
      { place: 0, bestKm: 999 }, { place: 1, bestKm: -1 }],
    self: { place: 1, bestKm: 30 },
  });
  const result = await readPobegTop(client, account);
  assert.deepEqual(result.self, { place: 1, km: 30 });
  assert.deepEqual(result.rows, [{ place: 1, km: 30, name: "Тест", mine: true }]);
  client.pobeg.state = async () => ({ status: 404 });
  assert.deepEqual(await readPobeg(client, account), { inactive: true, selfUserId: account });
  client.pobeg.state = async () => ok({ success: false, error: "no_event" });
  assert.equal((await readPobeg(client, account)).inactive, true);
  client.pobeg.state = async () => ({ status: 429 });
  await assert.rejects(readPobeg(client, account), /частые/);
});

test("escape plan uses the unfinished night segment, ignores another account's energy cache and reports unknowns", async () => {
  const progress = { isEscapeReady: false, ...Object.fromEntries(Array.from({ length: 8 }, (_, i) =>
    ["part" + (i + 1) + "Unlocked", i > 0])) };
  const checkpoints = [{ energyCost: 2, clicksRequired: 5 }, { energyCost: 3, clicksRequired: 4 }];
  const cached = { selfUserId: account, prisons: [{ prisonId: 1, night: { checkpoints } }] };
  let reads = 0;
  const client = {
    mobile: { escapeProgress: async () => ok(progress) },
    prisons: { all: async () => ok({ prisons: [{ id: 1, name: "Первая", isUnlocked: true }] }) },
    players: {
      prisonDetail: async prisonId => { reads++; return ok({ prisonId, nightRuns: 1, nightCurrentCheckpoint: 1, nightClicksInCheckpoint: 2 }); },
      prisonCheckpoints: async () => ({ status: 429 }),
    },
  };
  const result = await readPobegPlan(client, account, cached);
  assert.deepEqual([reads, result.unlocked, result.required, result.runs, result.energy], [1, 7, 8, 2, 28]);
  assert.equal(result.zones[0].name, "Первая");
  await assert.rejects(readPobegPlan(client, "456", cached), /ограничила/);
  client.players.prisonDetail = async () => ok({ prisonId: 1, nightRuns: null });
  const partial = await readPobegPlan(client, account, cached);
  assert.equal(partial.runs, null);
  assert.equal(partial.energy, null);
  progress.part1Unlocked = true;
  client.prisons.all = async () => assert.fail("all parts already available");
  assert.deepEqual((await readPobegPlan(client, account)).price, { currency: "cigarettes", amount: 1 });
  progress.isEscapeReady = true;
  assert.equal((await readPobegPlan(client, account)).done, true);
});

test("pobeg routes are fixed and a refused write is not replayed on rate limit or expired auth", async t => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  const requests = [];
  let status = 200;
  global.fetch = async (url, opts) => {
    requests.push({ path: new URL(url).pathname, method: opts.method, id: new Headers(opts.headers).get("idempotency-key") });
    return new Response(JSON.stringify({ success: status === 200 }), { status, headers: { "content-type": "application/json" } });
  };
  const client = await createApiClient({ baseUrl: "https://game.invalid", minRequestIntervalMs: 0,
    persistSession: false, session: { game: { accessToken: "test-token" } } });
  await client.pobeg.config();
  await client.pobeg.state();
  await client.pobeg.top();
  assert.deepEqual(requests.map(r => [r.method, r.path]), [
    ["GET", "/api/pobeg/config"], ["GET", "/api/pobeg/state"], ["GET", "/api/pobeg/top"],
  ]);
  assert.throws(() => client.pobeg.perform("toString", {}), /Неизвестное/);
  status = 429;
  for (const [action, route] of Object.entries({
    squad: "squad", recruit: "heroes/buy", train: "heroes/upgrade", specialize: "specs/select",
    unlock: "specs/tier/unlock", skill: "specs/skill", pack: "shop/buy", chest: "chest/open",
    start: "run/start", finish: "run/finish", claim: "run/node/claim", hit: "run/battle/hit",
    mission: "run/mission", search: "run/stash/open", route: "run/cross/select", boss: "run/boss/choice",
    heal: "run/camp/heal", stamina: "run/camp/stamina", buff: "run/camp/buff", revive: "run/camp/revive",
  })) {
    const response = await client.pobeg.perform(action, {});
    assert.equal(response.status, 429);
    assert.equal(requests.at(-1).method, "POST");
    assert.equal(requests.at(-1).path, "/api/pobeg/" + route);
    if (["recruit", "specialize", "pack", "chest", "start", "search"].includes(action)) {
      assert.match(requests.at(-1).id, /^[a-f0-9-]{36}$/);
    }
  }
  assert.equal(requests.length, 23);
  status = 401;
  assert.equal((await client.pobeg.perform("start", {})).status, 401);
  assert.equal(requests.length, 24);
  const keys = requests.map(r => r.id).filter(Boolean);
  assert.equal(new Set(keys).size, keys.length);
});

test("a generic success or a reply for another battle cannot continue automatic combat", async t => {
  const dir = await folder(t);
  for (const [i, reply] of [{ success: true }, { battle: { battleId: 4, seq: 0 } },
    { battle: { battleId: 5, seq: 1 } }, { battle: { battleId: 4, result: "unknown" } }].entries()) {
    const { battle, client } = game();
    battle();
    const id = String(7000 + i);
    const view = await readPobeg(client, id);
    let writes = 0;
    client.pobeg.perform = async () => { writes++; return ok(reply); };
    const opts = { choice: view.run.battle.possible[0].hits[0].attack.id, expectedAccountId: id, dryRun: false };
    await assert.rejects(actPobeg(client, id, opts, dir), /не подтвердила/);
    assert.equal(writes, 1);
  }
});
