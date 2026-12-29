"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { readMerchant, actMerchant } = require("../lib/friday-merchant");
const { createApiClient } = require("../lib/api-client");

const ok = data => ({ ok: true, status: 200, data });
const account = "123";
const later = () => new Date(Date.now() + 3600000).toISOString();
const away = { active: false, nextStartAtUtc: "2026-12-31T21:00:00Z", event: null, offers: [], prices: {} };

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-merchant-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const balances = { rubles: 50, paper: 40, cigarettes: 205, sugar: 64, soap: 0, hidden: 202 };
  const me = { userId: 123, currencies: { ...balances }, smugglingTimeLeftSec: 3600 };
  const state = {
    active: true, user: { balances, nickname: "private" }, event: {
      id: 18, variant: "Cigarettes", endAtUtc: later(),
      rates: { cigsPerRuble: 10, cigsPerPaper: 25, sugarPerRuble: 6, sugarPerPaper: 4 },
      offersLoot: {
        F: { soap: 5 }, P: { pokerChips: 6, chefir: 1, sugar: 0, token: "private" },
        B: { stewBalance: 3, gunshotCount: 4, poisonCount: 2, knifeCount: 6 },
        A: { cigarettes: 22, rubles: 5, paper: 8 },
      },
    },
    prices: { F: 0, P: 15, B: 35, A: 80 }, offers: [false, false, true, false],
  };
  const posted = [];
  const send = name => async payload => {
    posted.push([name, payload]);
    return ok({ success: true, token: "private" });
  };
  const client = {
    players: { init: async () => ok(me) },
    smuggling: { state: async () => ok(state), exchange: send("exchange"), buy: send("buy"), claim: send("claim") },
  };
  const read = () => readMerchant(client, account);
  const select = (row, quantity = 1) => ({ choice: row.choice, expectedAccountId: account, quantity,
    expectedCost: row.price ?? row.rate * quantity, dryRun: false });
  const run = (options, ctx) => actMerchant(client, account, options, { directory, ...ctx });
  return { read, select, run, posted, client, state, balances, me };
}

test("away uses the separate server schedule and never requests a wallet, even with an empty event feed", async () => {
  const client = { smuggling: { state: () => ok({ ...away, extra: "private" }) } };
  const view = await readMerchant(client, account);
  assert.deepEqual(view, { selfUserId: account, active: false, nextStartAt: Date.parse("2027-01-01T00:00:00+03:00") });
  client.smuggling.state = () => ok({ active: false, nextStartAtUtc: "invalid" });
  assert.equal((await readMerchant(client, account)).nextStartAt, null);
  for (const bad of [ok({}), ok({ active: true }), ok({ data: { success: false, ...away } }),
    { ok: false, status: 503, data: away }, ok({ ...away, error: "private" })]) {
    client.smuggling.state = () => bad;
    await assert.rejects(readMerchant(client, account), /Не удалось/);
  }
});

test("one source per visit, both destinations, exact remaining capacity, only selected fields and ordered tiers", async t => {
  const { read, state } = await fixture(t);
  const view = await read();
  assert.equal(view.from, "cigarettes");
  assert.deepEqual(view.balances, { rubles: 50, paper: 40, cigarettes: 205 });
  assert.deepEqual(view.exchanges.map(r => [r.to, r.rate, r.max]), [["rubles", 10, 20], ["paper", 25, 8]]);
  assert.deepEqual(view.offers.map(r => [r.code, r.price, r.bought, !!r.choice]), [
    ["F", 0, false, true], ["P", 15, false, true], ["B", 35, true, false], ["A", 80, false, true],
  ]);
  assert.deepEqual(view.offers[1].rewards.map(r => r.type), ["chefir", "chips"]);
  assert.deepEqual(view.offers[2].rewards.map(r => r.type), ["stew", "poison", "gunshot", "knife"]);
  assert.doesNotMatch(JSON.stringify(view), /private|token|nickname|hidden|cigsPerRuble|offersLoot/);
  state.event.variant = "Sugar";
  const sugar = await read();
  assert.equal(sugar.from, "sugar");
  assert.deepEqual(sugar.exchanges.map(r => [r.to, r.rate, r.max]), [["rubles", 6, 10], ["paper", 4, 16]]);
  assert.deepEqual(sugar.balances, { rubles: 50, paper: 40, sugar: 64 });
  state.event.variant = "other";
  assert.deepEqual((await read()).exchanges, []);
  assert.ok((await read()).offers[1].choice);
});

test("exchange takes desired output units, multiplies server rates and never accepts an arbitrary payment body", async t => {
  const { run, read, posted, select, state } = await fixture(t);
  for (const variant of ["Cigarettes", "Sugar"]) {
    state.event.variant = variant;
    const view = await read();
    for (const row of view.exchanges) {
      const command = select(row, 4);
      for (const dryRun of [undefined, true, "false", 0]) {
        const result = await run({ ...command, dryRun });
        assert.equal(result.dryRun, true);
        assert.equal(result.applied, false);
        assert.equal(result.cost, row.rate * 4);
        assert.equal(result.granted[0].type, row.to);
        assert.equal(result.granted[0].value, 4);
      }
      const result = await run({ ...command, amountFrom: 1, to: "soap", code: "A", action: "buy" });
      assert.equal(result.applied, true);
      assert.equal(result.currency, view.from);
      assert.deepEqual(posted.at(-1), ["exchange", { to: row.to, amountFrom: row.rate * 4 }]);
      assert.doesNotMatch(JSON.stringify(result), /private|token/);
    }
  }
  assert.equal(posted.length, 4);
});

test("a gift is a separate manual claim, bought and unaffordable tiers cannot spend rubles", async t => {
  const { run, read, posted, select, state } = await fixture(t);
  const [gift, paid, taken, expensive] = (await read()).offers;
  await assert.rejects(run(select(taken)), /стоимость/);
  await assert.rejects(run(select(expensive)), /рублей/);
  await assert.rejects(run(select(paid, 2)), /изменились/);
  await assert.rejects(run({ ...select(paid), expectedCost: 0 }), /изменились/);
  assert.equal((await run(select(gift))).cost, 0);
  assert.equal((await run({ ...select(paid), code: "A", price: 1 })).cost, 15);
  assert.deepEqual(posted, [["claim", undefined], ["buy", { code: "P" }]]);
  state.offers[0] = state.offers[1] = true;
  await assert.rejects(run(select(gift)), /изменились/);
  await assert.rejects(run(select(paid)), /изменились/);
  assert.equal(posted.length, 2);
});

test("changes in offer, rate, balances, visit, session and account cancel a pending confirmation", async t => {
  const { run, read, select, state, balances, posted, me } = await fixture(t);
  const view = await read();
  const exchange = select(view.exchanges[0], 5);
  const purchase = select(view.offers[1]);
  for (const [action, object, key, value] of [
    [exchange, state.event, "variant", "Sugar"], [exchange, state.event.rates, "cigsPerRuble", 11],
    [exchange, state.event, "endAtUtc", new Date(Date.now() + 6900000).toISOString()],
    [exchange, balances, "cigarettes", 95], [exchange, me.currencies, "cigarettes", 199],
    [purchase, state.event, "id", 22], [purchase, state.prices, "P", 16],
    [purchase, state.event.offersLoot.P, "chefir", 8], [purchase, state.offers, 1, true],
    [purchase, me.currencies, "rubles", 49], [purchase, me, "userId", 999],
    [exchange, state, "active", false], [exchange, me, "smugglingTimeLeftSec", 0],
  ]) {
    const previous = object[key];
    object[key] = value;
    await assert.rejects(run(action), /изменились|недоступен|аккаунт/, key);
    object[key] = previous;
  }
  for (const expectedAccountId of [undefined, null, 125]) {
    await assert.rejects(run({ ...exchange, expectedAccountId }), /аккаунт/);
  }
  await assert.rejects(run(exchange, { checkAccount() { throw Error("сессия"); } }), /сессия/);
  assert.equal(posted.length, 0);
});

test("unknown or partial prices, flags and contents never create a paid action or a second free tier", async t => {
  const { read, state } = await fixture(t);
  state.event.rates.cigsPerRuble = 0;
  delete state.prices.P;
  delete state.prices.F;
  state.offers[2] = false;
  state.prices.B = 0;
  state.event.offersLoot.A.paper = -1;
  let view = await read();
  assert.deepEqual(view.exchanges.map(r => !!r.choice), [false, true]);
  assert.deepEqual(view.offers.map(r => !!r.choice), [true, false, false, false]);
  state.prices.P = 1;
  state.prices.B = 8;
  state.prices.F = 10;
  state.event.offersLoot.B = {};
  state.offers = [false, null, false, false];
  view = await read();
  assert.ok(view.offers.every(r => !r.choice));
});

test("the wallet can supply a missing deadline and balances, changing relative timers do not invalidate a quote", async t => {
  const { read, state, me, run, select } = await fixture(t);
  delete state.event.endAtUtc;
  delete state.user;
  const before = Date.now();
  const view = await read();
  assert.ok(view.until >= before + 3600000 && view.until <= Date.now() + 3600000);
  me.smugglingTimeLeftSec--;
  assert.equal((await run(select(view.exchanges[0]))).applied, true);
  state.event.startAtUtc = later();
  assert.equal((await read()).active, false);
  delete state.event.startAtUtc;
  state.event.endsAtUtc = "2023-01-01T00:00:00Z";
  assert.equal((await read()).active, false);
});

test("invalid amounts, oversized input and insufficient funds cannot submit an exchange", async t => {
  const { read, select, run, posted, state, balances, me } = await fixture(t);
  const row = (await read()).exchanges[0];
  for (const quantity of [0, -1, null, "2", 1.5, NaN, 21, 10000000, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(run(select(row, quantity)));
  }
  await assert.rejects(run({ ...select(row, 5), expectedCost: 30 }), /изменились/);
  me.currencies.cigarettes = balances.cigarettes = 10000000000;
  assert.equal((await read()).exchanges[0].max, 9999999);
  state.event.rates.cigsPerRuble = Number.MAX_SAFE_INTEGER;
  assert.equal((await read()).exchanges[0].choice, null);
  assert.equal(posted.length, 0);
});

test("concurrent submits are blocked, ambiguous and failed game responses never produce a receipt", async t => {
  const { read, select, run, client } = await fixture(t);
  const view = await read();
  const exchange = select(view.exchanges[0], 3);
  const paid = select(view.offers[1]);
  let sent = 0;
  client.smuggling.exchange = async () => { sent++; throw new Error("private"); };
  const one = run(exchange);
  await assert.rejects(run(paid), /предыдущей/);
  await assert.rejects(one, /не подтвердила/);
  assert.equal(sent, 1);
  for (const data of [{}, { success: false }, { success: true, to: "paper" }, { success: true, amountFrom: 10 }]) {
    client.smuggling.exchange = () => ok(data);
    await assert.rejects(run(exchange), /не подтвердила/);
  }
  for (const data of [{}, { success: false }, { success: true, offers: [true, false] }, { success: true, code: "B" }]) {
    client.smuggling.buy = () => ok(data);
    await assert.rejects(run(paid), /не подтвердила/);
  }
  client.smuggling.buy = () => ok({ offers: [false, true, true, false] });
  assert.equal((await run(paid)).applied, true);
  client.smuggling.buy = () => ({ ok: false, status: 400, data: { error: "not_enough_rubles" } });
  await assert.rejects(run(paid), /рублей/);
});

test("transport sends only game fields and does not replay operations even on 401 or 429", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    calls.push([options.method, new URL(url).pathname, options.body && JSON.parse(options.body)]);
    return new Response("{}", { status: calls.length === 1 ? 200 : calls.length === 3 ? 401 : 429 });
  });
  const client = await createApiClient({ session: { game: { accessToken: "fixture" } }, baseUrl: "https://example.invalid",
    persistSession: false, minRequestIntervalMs: 0 });
  const merchant = client.smuggling;
  await merchant.state();
  await merchant.exchange({ to: "paper", amountFrom: 50, from: "sugar", account: "private" });
  await merchant.buy({ code: "B", price: 12 });
  await merchant.claim();
  assert.throws(() => merchant.exchange({ to: "rubles", amountFrom: -1 }));
  assert.throws(() => merchant.exchange({ to: "soap", amountFrom: 1 }));
  assert.throws(() => merchant.buy({ code: "F" }));
  assert.deepEqual(calls, [
    ["GET", "/api/smuggling/state", undefined],
    ["POST", "/api/smuggling/exchange", { to: "paper", amountFrom: 50 }],
    ["POST", "/api/smuggling/buy", { code: "B" }],
    ["POST", "/api/smuggling/claim", undefined],
  ]);
});
