"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createApiClient } = require("../lib/api-client");
const { readSeason, seasonOffers } = require("../lib/season");
const { readEventOffer, buyEventOffer } = require("../lib/event-offers");

const account = "123";
const huckster = "huckster_offer";
const limited = "global_limited_offer";
const ok = data => ({ ok: true, status: 200, data });
const endsAtUnix = Math.floor(Date.now() / 1000) + 3600;
const damage = () => [{ type: "poison", value: 5 }, { type: "gunshot", value: 30 }, { type: "knife", value: 5 }];
function market() {
  return {
    runId: 34, endsAtUnix, completed: false, extra: "private",
    tabs: [
      { id: "damage", bought: 1, available: true, steps: [
        { stepIndex: 2, price: 30, bought: false, rewards: damage() },
        { stepIndex: 1, price: 10, bought: true, rewards: damage() },
        { stepIndex: 3, price: 60, bought: false, rewards: damage() },
      ] },
      { id: "keys", bought: 0, available: true, steps: [
        { stepIndex: 1, price: 15, bought: false, rewards: [{ type: "key", value: 3, keyId: 53, bossTitle: "Полтос", token: "private" }] },
      ] },
      { id: "loot", bought: 0, steps: [
        { stepIndex: 1, price: 100, bought: false, rewards: [{ type: "fortune_tickets", value: 6 }] },
      ] },
      { id: "pobeg", bought: 0, available: false, unavailableReason: "run_in_progress",
        steps: [{ stepIndex: 1, price: 4, bought: false, rewards: [{ type: "pobeg_food", value: 50 }] }] },
    ],
  };
}
function boxes() {
  return { runId: 52, endsAtUnix, boughtPackageId: null, packages: [
    { id: "pacansky", price: 40, remaining: null, globalLimit: null, soldOut: false, rewards: damage() },
    { id: "blatnoy", price: 70, remaining: 3, globalLimit: 1000, soldOut: false, rewards: damage() },
    { id: "avtoritetny", price: 80, remaining: 0, globalLimit: 800, soldOut: false, rewards: damage() },
    { id: "vorovskoy", price: 90, remaining: 1, globalLimit: 500, soldOut: true, rewards: damage() },
  ] };
}

async function setup(t, raw = market(), type = huckster) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-offer-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const posted = [];
  const wallet = { userId: 123, currencies: { soap: 100 } };
  const client = {
    players: { init: async () => ok(wallet) },
    eventOffers: {
      read: async () => ok({ data: raw }),
      buy: async (name, body) => {
        posted.push({ name, body });
        return ok({ bought: 2, soapSpent: 30, granted: damage(), extra: "private" });
      },
    },
  };
  const view = () => readEventOffer(client, account, type);
  const select = row => ({ expectedAccountId: account, expectedPrice: row.price, choice: row.choice, type, dryRun: false });
  const buy = (args, context) => buyEventOffer(client, account, args, { directory, ...context });
  return { client, wallet, raw, view, posted, select, buy };
}

test("schedule distinguishes active shops, claim-only and planned sales, and recognises the game box type", async () => {
  const events = [
    { type: huckster, status: "active", runId: 34, endsAt: endsAtUnix, extra: "private" },
    { type: limited, status: "active", runId: 35, endsAt: endsAtUnix },
    { type: "limited_offer", status: "scheduled", startsAt: endsAtUnix - 500 },
    { type: huckster, status: "claim", claimUntil: endsAtUnix },
    { type: limited, status: "ended" },
  ];
  const result = await readSeason({ get: async () => ok({ events }) });
  assert.deepEqual(result.events.map(r => [r.type, r.shop, r.runId]), [
    [huckster, true, 34], [limited, true, 35], [limited, undefined, undefined], [huckster, undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const now = Date.now();
  const extra = seasonOffers({
    optWholesale: { active: true, endsAtUnix }, optZack2: { Active: true, TimeLeftSec: 720 },
    raid: { status: "offer", offerTimeLeftSec: 41 },
  }, now);
  assert.deepEqual(extra.map(r => [r.type, r.shop, r.until]), [
    ["opt_wholesale", true, endsAtUnix * 1000], ["opt_wholesale2", true, now + 720000], ["raid", true, now + 41000],
  ]);
  assert.deepEqual(seasonOffers({ optZack: { Active: false }, optWholesale2: { active: true, completed: true },
    raid: { status: "offer", offerTimeLeftSec: 0 } }), []);
  assert.equal(seasonOffers({ raid: { status: "active", timeLeftSec: 123 } })[0].shop, undefined);
});

test("huckster tab progression is independent, ordered and contains only projected fields", async t => {
  const { view } = await setup(t);
  const data = await view();
  assert.equal(data.until, endsAtUnix * 1000);
  assert.deepEqual(data.groups.map(g => g.title), ["Урон", "Ключи", "Ништяки", "Побег"]);
  const [weapons, keys, loot, escape] = data.groups;
  assert.deepEqual(weapons.rows.map(r => [r.price, r.status, !!r.choice]), [
    [10, "bought", false], [30, "ready", true], [60, "locked", false],
  ]);
  assert.equal(keys.rows[0].rewards[0].label, "Ключ · Полтос");
  assert.equal(loot.rows[0].rewards[0].label, "Билеты фортуны");
  assert.match(escape.reason, /закончите побег/);
  assert.equal(escape.rows[0].rewards[0].label, "Еда");
  assert.deepEqual(data.groups.map(g => g.rows.filter(r => r.choice).length), [1, 1, 1, 0]);
  assert.doesNotMatch(JSON.stringify(data), /private|token|command/);
});

test("a purchase defaults to preview and only sends the server-selected step on explicit confirmation", async t => {
  const { view, select, buy, posted } = await setup(t);
  const action = select((await view()).groups[0].rows[1]);
  for (const dryRun of [undefined, true, "false", 0]) {
    const preview = await buy({ ...action, dryRun });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.applied, false);
  }
  assert.equal(posted.length, 0);
  const answer = await buy({ ...action, stepIndex: 5, tabId: "loot", price: 0 });
  assert.equal(answer.applied, true);
  assert.equal(answer.soapSpent, 30);
  assert.equal(answer.granted.length, 3);
  assert.doesNotMatch(JSON.stringify(answer), /private/);
  assert.deepEqual(posted, [{ name: huckster, body: { tabId: "damage", stepIndex: 2 } }]);
});

test("a different account, session, balance or price cannot consume soap", async t => {
  const { raw, client, wallet, view, select, buy, posted } = await setup(t);
  const action = select((await view()).groups[0].rows[1]);
  await assert.rejects(buy({ ...action, expectedAccountId: 999 }), /аккаунт/);
  await assert.rejects(buy({ ...action, expectedAccountId: undefined }), /аккаунт/);
  await assert.rejects(buy({ ...action, expectedPrice: 1 }), /изменились/);
  await assert.rejects(buy({ ...action, choice: "a".repeat(32) }), /изменились/);
  await assert.rejects(buy({ ...action, type: "__proto__" }), /Выберите/);
  await assert.rejects(buy(action, { checkAccount: () => { throw Error("changed session"); } }), /changed session/);
  await assert.rejects(readEventOffer(client, account, "constructor"), /Неизвестная/);
  wallet.userId = 999;
  await assert.rejects(buy(action), /аккаунт/);
  wallet.userId = 123;
  wallet.currencies.soap = null;
  await assert.rejects(buy(action), /баланс/);
  wallet.currencies.soap = 29;
  await assert.rejects(buy(action), /Не хватает/);
  wallet.currencies.soap = 100;
  const step = raw.tabs[0].steps[0];
  for (const [object, key, change] of [
    [step, "price", 31], [step, "price", null], [step.rewards[0], "value", 7], [step, "available", false],
    [raw.tabs[0], "available", false], [raw, "runId", 35], [raw, "completed", true],
    [raw, "endsAtUnix", 1], [raw, "endsAtUnix", endsAtUnix + 50], [raw, "status", "claim"],
  ]) {
    const old = object[key];
    object[key] = change;
    await assert.rejects(buy(action), /изменились/);
    object[key] = old;
  }
  step.bought = true;
  raw.tabs[0].bought = 2;
  await assert.rejects(buy(action), /изменились/);
  assert.equal(posted.length, 0);
});

test("box stock is rechecked, one choice blocks all others and a changing nonzero stock is allowed", async t => {
  const { raw, client, view, select, buy } = await setup(t, boxes(), limited);
  const { rows } = (await view()).groups[0];
  assert.deepEqual(rows.map(row => row.status), ["ready", "ready", "sold", "sold"]);
  assert.equal(rows[1].remaining, 3);
  const action = select(rows[1]);
  raw.packages[1].remaining = 0;
  await assert.rejects(buy(action), /изменились/);
  raw.packages[1].remaining = 2;
  client.eventOffers.buy = async (type, body) => {
    assert.equal(type, limited);
    assert.deepEqual(body, { packageId: "blatnoy" });
    raw.boughtPackageId = body.packageId;
    return ok({ packageId: body.packageId, granted: damage(), soapSpent: 70 });
  };
  assert.equal((await buy(action)).applied, true);
  const next = (await view()).groups[0].rows;
  assert.equal(next[1].status, "bought");
  assert.ok(next.every(row => !row.choice));
  await assert.rejects(buy(select(rows[0])), /изменились/);
});

test("wholesale separates possible rewards and rechecks their contents for both shop variants", async t => {
  for (const type of ["opt_wholesale", "opt_wholesale2"]) {
    const step = { priceSoap: 35, fixedRewards: [{ type: "item", value: 11, itemInfo: { name: "Пиджак" } }],
      randomRewards: [{ options: [{ reward: { type: "key", value: 2, keyId: 66 } }] }] };
    const { client, view, select, buy } = await setup(t, { endsAtUnix, active: true, currentStep: 2, step }, type);
    const row = (await view()).groups[0].rows[0];
    assert.deepEqual(row.rewards, [{ type: "item", itemId: 11, label: "Пиджак", value: 1 }]);
    assert.equal(row.possible[0].value, 2);
    const action = select(row);
    client.eventOffers.buy = async (name, body) => {
      assert.deepEqual(body, { stepIndex: 2 });
      return ok({ success: true, granted: [{ type: "key", keyId: 66, value: 2 }] });
    };
    step.randomRewards[0].options[0].reward.keyId = 33;
    await assert.rejects(buy(action), /изменились/);
    step.randomRewards[0].options[0].reward.keyId = 66;
    assert.equal((await buy(action)).granted[0].keyId, 66);
  }
});

test("raid only offers an available selection and binds confirmation to its bonus", async t => {
  const data = { offerOpen: true, canChoose: true, priceSoap: 20, counts: { poison: 10, gunshot: 5 },
    percents: { poison: 15, gunshot: 22 }, offerEndsAt: endsAtUnix, selected: null };
  const { client, view, select, buy } = await setup(t, data, "raid");
  const action = select((await view()).groups[0].rows[1]);
  data.percents.gunshot = 11;
  await assert.rejects(buy(action), /изменились/);
  data.percents.gunshot = 22;
  data.canChoose = false;
  await assert.rejects(buy(action), /изменились/);
  data.canChoose = true;
  client.eventOffers.buy = async (_, body) => {
    assert.deepEqual(body, { weapon: "gunshot" });
    return ok({ selected: { weapon: "gunshot" } });
  };
  assert.equal((await buy(action)).applied, true);
  data.offerOpen = false;
  assert.equal((await view()).inactive, true);
});

test("inactive, failed and malformed responses cannot create a purchase", async t => {
  const { raw, client, view } = await setup(t);
  raw.tabs[0].steps[0].rewards[1].value = -5;
  await assert.rejects(view(), /неполный/);
  raw.tabs[0].steps[0].rewards = damage();
  raw.tabs[0].steps[1].stepIndex = 2;
  await assert.rejects(view(), /изменились/);
  client.eventOffers.read = async () => ({ status: 404, data: { error: "no_event" } });
  assert.equal((await view()).inactive, true);
  client.eventOffers.read = async () => ({ status: 503, data: { error: "no_event" } });
  await assert.rejects(view());
  client.eventOffers.read = async () => ({ status: 204 });
  assert.equal((await view()).inactive, true);
  client.eventOffers.read = async () => ok({ data: { ...market(), ok: false } });
  await assert.rejects(view());
});

test("unknown outcomes never imply success, and concurrent clicks cannot submit twice", async t => {
  const { client, view, select, buy } = await setup(t);
  const action = select((await view()).groups[0].rows[1]);
  let sent = 0;
  client.eventOffers.buy = async () => { sent++; throw new Error("private response"); };
  const first = buy(action);
  await assert.rejects(buy(action), /предыдущей покупки/);
  await assert.rejects(first, /не подтвердила/);
  assert.equal(sent, 1);
  for (const response of [ok({}), ok({ success: true }), ok({ ok: false, bought: 2 }), ok({ bought: 3 })]) {
    client.eventOffers.buy = async () => response;
    await assert.rejects(buy(action), /не подтвердила/);
  }
  client.eventOffers.buy = async () => ({ status: 409, data: { error: "sold_out" } });
  await assert.rejects(buy(action), /раскупили/);
});

test("game transport uses fixed endpoints, correct bodies and no automatic POST retries", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    calls.push({ path: new URL(url).pathname, method: options.method, key: options.headers["Idempotency-Key"],
      body: options.body && JSON.parse(options.body) });
    return new Response("{}", { status: options.method === "GET" ? 200 : calls.length % 4 === 0 ? 401 : 429,
      headers: { "content-type": "application/json" } });
  });
  const client = await createApiClient({ minRequestIntervalMs: 0, persistSession: false,
    session: { game: { accessToken: "fixture" } }, baseUrl: "https://example.invalid" });
  const uuid = /^[0-9a-f-]{36}$/;
  for (const [type, base, expected] of [
    [huckster, "/api/events/huckster-offer", { stepIndex: 2, tabId: "damage" }],
    [limited, "/api/events/limited-offer", { packageId: "pacansky" }],
    ["opt_wholesale", "/api/OptWholesale", { stepIndex: 2 }],
    ["opt_wholesale2", "/api/OptWholesale2", { stepIndex: 2 }],
    ["raid", "/api/raid", { weapon: "gunshot" }],
  ]) {
    await client.eventOffers.read(type);
    const result = await client.eventOffers.buy(type, { tabId: "damage", stepIndex: 2, weapon: "gunshot", packageId: "pacansky", price: 100 });
    assert.equal(result.requestAttempts, 1);
    const [read, write] = calls.slice(-2);
    assert.equal(read.path, base + (type === "raid" ? "/offer" : type.startsWith("opt") ? "/stats" : ""));
    assert.equal(write.path, base + (type === "raid" ? "/choose" : "/buy"));
    assert.equal(write.method, "POST");
    if (type === huckster || type === limited) assert.match(write.key, uuid);
    if (type === "opt_wholesale") {
      assert.match(write.body.txId, uuid);
      delete write.body.txId;
    }
    assert.deepEqual(write.body, expected);
  }
  assert.equal(calls.length, 10);
  assert.throws(() => client.eventOffers.read("constructor"));
  assert.throws(() => client.eventOffers.buy("bad", {}));
});
