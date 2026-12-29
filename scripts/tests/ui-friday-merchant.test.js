"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const ui = name => fs.readFileSync(path.resolve(__dirname, "../../ui", name), "utf8");
const source = ui("friday-merchant.js");
const flush = () => new Promise(resolve => setImmediate(resolve));
const away = { selfUserId: "123", active: false, nextStartAt: Date.parse("2027-01-01T00:00:00+03:00") };

function panel() {
  const now = Date.parse("2026-12-29T12:00:00Z");
  let time = now;
  class Clock extends Date { static now() { return time; } }
  const elements = new Map();
  function $(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      textContent: "", id: selector.slice(1), classList: { toggle() {} },
      addEventListener(type, listener) { this[type] = listener; },
      setAttribute(key, value) { this[key] = value; },
      focus() { this.focused = true; },
      querySelector() { return null; },
      replaceChildren() { this.innerHTML = ""; },
      set innerHTML(value) {
        this.markup = value;
        if (this.id === "merchant-body") {
          $("#merchant-quantity").value = /id="merchant-quantity"[^>]*value="([^"]*)"/.exec(value)?.[1];
        }
      },
      get innerHTML() { return this.markup || ""; },
    });
    return elements.get(selector);
  }
  const row = (code, price, choice, bought = false) => ({ code, price, bought, choice, title: code,
    rewards: [{ type: "soap", label: "Мыло", value: 4 }] });
  const active = {
    selfUserId: "123", active: true, until: now + 60000, from: "sugar",
    balances: { sugar: 105, rubles: 24, paper: 3 },
    exchanges: [{ to: "rubles", rate: 10, max: 10, choice: "money" }, { to: "paper", rate: 3, max: 35, choice: "paper" }],
    offers: [row("F", 0, "gift"), row("P", 20, "paid"), row("B", 30, "short"), row("A", 50, null, true)],
  };
  const mock = {
    read: async () => structuredClone(active),
    confirm: async () => false,
    post: async () => ({ applied: true, selfUserId: "123", granted: active.offers[0].rewards }),
  };
  const state = { activeStorageAccountId: "123" };
  const calls = [];
  const dialogs = [];
  const context = {
    $, state, document: { activeElement: null }, Date: Clock, escapeHtml: value => String(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    formatNumber: String, lootResourceIconMarkup: () => "", russianPlural: () => "папирос", appendLog() {},
    CURRENCY_LABELS: { rubles: "Рубли", paper: "Бумага", sugar: "Сахар" },
    EventOffers: {
      rewardList: rows => rows.map(row => row.label + " ×" + row.value).join(", "),
      confirm: (...args) => { dialogs.push(args); return mock.confirm(); },
    },
    handleEconomyRefresh: async options => { calls.push({ method: "wallet", options }); },
    apiRequest(method, url, body) {
      calls.push({ method, url, body });
      return method === "GET" ? mock.read() : mock.post();
    },
  };
  const merchant = vm.runInNewContext(source + "\nFridayMerchant;", context);
  merchant.bind();
  const root = $("#friday-merchant");
  const click = (dataset, id = "") => root.click({ target: { closest: () => ({ dataset, id }) } });
  const input = value => {
    const field = $("#merchant-quantity");
    field.value = value;
    root.input({ target: field });
  };
  const exchange = () => click({}, "merchant-exchange");
  const body = $("#merchant-body");
  const posts = () => calls.filter(c => c.method === "POST");
  return { $, state, merchant, context, calls, dialogs, body, mock, active, click, input, exchange, posts,
    advance: ms => { time += ms; } };
}

test("the separate merchant is shown even with no seasonal rows, with no bag links or bag handlers", async () => {
  const html = ui("index.html");
  const season = ui("season.js");
  const section = html.slice(html.indexOf('id="misc-section-events"'), html.indexOf('id="pobeg"'));
  assert.match(section, /id="friday-merchant"/);
  assert.doesNotMatch(section + season + source, /season-brigade|season-bags|openBagsTab|Сумки за|\/menyala\//);
  assert.ok(html.indexOf("/friday-merchant.js") < html.indexOf("/season.js"));
  const { context, merchant, $, mock, body, calls } = panel();
  mock.read = async () => away;
  const apiRequest = context.apiRequest;
  const controller = vm.runInNewContext(season + "\nSeason;", {
    ...context, FridayMerchant: merchant,
    EventOffers: { sync() {} },
    apiRequest: (method, url) => url.endsWith("/season")
      ? { events: [], selfUserId: "123", checkedAt: context.Date.now() } : apiRequest(method, url),
  });
  await controller.refresh();
  assert.match($("#merchant-time").innerHTML, /1 января.*00:00 мск/);
  assert.match($("#merchant-info").textContent, /папиросы или сахар.*рубли и бумагу/);
  assert.equal(body.innerHTML, "");
  assert.deepEqual(calls.map(c => c.url), ["/api/events/merchant"]);
});

test("a free gift, bought tier and the exact ruble deficit are distinct, calculator edits never post", async () => {
  const { merchant, body, click, $, input, exchange, calls, dialogs } = panel();
  await merchant.refresh();
  assert.match(body.innerHTML, /Забрать бесплатно/);
  assert.match(body.innerHTML, /Купить за 20 ₽/);
  assert.match(body.innerHTML, /Получено/);
  assert.match(body.innerHTML, /Не хватает 6 ₽/);
  assert.doesNotMatch(body.innerHTML, /data-merchant-buy="short"/);
  click({ merchantTo: "paper" });
  click({ merchantMax: "" });
  assert.equal(Number($("#merchant-quantity").value), 35);
  assert.match($("#merchant-quote").textContent, /105 сахара · останется 0/);
  click({ merchantFill: "6" });
  assert.equal($("#merchant-quantity").value, "6");
  assert.match($("#merchant-quote").textContent, /60 сахара · останется 45/);
  assert.equal($("#merchant-quantity").focused, true);
  for (const invalid of ["0", "-1", "2e2", "", "3.1", "10000000", "11"]) {
    input(invalid);
    assert.equal($("#merchant-exchange").disabled, true);
    exchange();
  }
  assert.equal(calls.length, 1);
  assert.equal(dialogs.length, 0);
  input("4");
  exchange();
  await flush();
  assert.match(dialogs[0][1], /40 сахара.*4 ₽/);
  assert.match(dialogs[0][1], /105 → 65/);
  assert.match(dialogs[0][1], /24 → 28/);
  assert.equal(calls.length, 1);
});

test("only confirmation sends once, and an exchange refreshes both the wallet and purchase controls", async () => {
  const { merchant, body, click, $, exchange, calls, dialogs, posts, mock, active } = panel();
  let resolve;
  mock.confirm = () => new Promise(done => { resolve = done; });
  mock.post = async () => {
    active.balances.rubles += 6;
    active.balances.sugar -= 60;
    active.exchanges[0].choice = "new";
    return { selfUserId: "123", applied: true, granted: [{ label: "Рубли", value: 6 }] };
  };
  await merchant.refresh();
  click({ merchantFill: "6" });
  exchange();
  exchange();
  click({ merchantBuy: "gift" });
  assert.equal(dialogs.length, 1);
  assert.equal(posts().length, 0);
  resolve(true);
  await flush();
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].url, "/api/events/merchant/action");
  assert.deepEqual({ ...posts()[0].body }, { expectedAccountId: "123", choice: "money", quantity: 6, expectedCost: 60, dryRun: false });
  assert.match($("#merchant-message").textContent, /60 сахара.*Рубли \+6/);
  assert.ok(calls.some(item => item.method === "wallet" && item.options.afterPurchase));
  assert.match(body.innerHTML, /Купить за 30 ₽/);
  assert.equal($("#merchant-quantity").value, "1");
});

test("a stale tier stays disabled even when the ruble debit has already changed the quote", async () => {
  const { merchant, body, click, $, dialogs, mock, active, posts } = panel();
  mock.confirm = async () => true;
  await merchant.refresh();
  active.balances.rubles -= 20;
  active.offers[1].choice = "looks-new";
  click({ merchantBuy: "paid" });
  await flush();
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].body.expectedCost, 20);
  assert.match(dialogs[0][1], /24 → 4/);
  assert.match($("#merchant-message").textContent, /Списано 20 ₽/);
  assert.equal(body.innerHTML, "");
  active.offers[1].bought = true;
  active.offers[1].choice = null;
  await merchant.refresh();
  assert.match(body.innerHTML, /Получено/);
  assert.doesNotMatch(body.innerHTML, /looks-new/);
});

test("an updated wallet refreshes only affected balances, keeps typed quantities and cancels stale confirmations", async () => {
  const { state, mock, merchant, active, input, exchange, calls, posts, $ } = panel();
  state.economy = { selfUserId: "123", currencies: { ...active.balances, soap: 5 } };
  await merchant.refresh();
  input("7");
  state.economy.currencies.soap = 10;
  merchant.checkForUpdates();
  state.economyStale = true;
  state.economy.currencies.sugar = active.balances.sugar = 85;
  merchant.checkForUpdates();
  assert.equal(calls.length, 1);
  state.economyStale = false;
  merchant.checkForUpdates();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal($("#merchant-quantity").value, "7");
  assert.match($("#merchant-quote").textContent, /останется 15/);
  mock.confirm = async () => {
    state.economy.currencies.sugar = active.balances.sugar = 45;
    active.exchanges[0].max = 4;
    return true;
  };
  exchange();
  await flush();
  assert.equal(posts().length, 0);
  assert.equal(calls.length, 3);
  assert.match($("#merchant-message").textContent, /Баланс изменился/);
  assert.equal($("#merchant-quantity").value, "7");
  assert.equal($("#merchant-exchange").disabled, true);
  assert.match($("#merchant-quote").textContent, /Не хватает 25 сахара/);
});

test("account change during a confirmation, late reads and expired dates do not send or restore actions", async () => {
  const { merchant, body, state, exchange, posts, mock, advance, $ } = panel();
  await merchant.refresh();
  mock.confirm = async () => { advance(61000); mock.read = async () => away; return true; };
  exchange();
  await flush();
  assert.equal(posts().length, 0);
  assert.equal(body.innerHTML, "");
  const next = { ...away, nextStartAt: Date.now() + 100000 };
  let deliver;
  mock.read = () => new Promise(done => { deliver = done; });
  const read = merchant.refresh();
  state.activeStorageAccountId = "222";
  merchant.reset();
  deliver(next);
  await read;
  assert.equal($("#merchant-time").innerHTML, "");
  const other = panel();
  await other.merchant.refresh();
  other.mock.confirm = async () => { other.state.activeStorageAccountId = "444"; other.merchant.reset(); return true; };
  other.click({ merchantBuy: "gift" });
  await flush();
  assert.equal(other.posts().length, 0);
  assert.equal(other.body.innerHTML, "");
});

test("reaching the server start time rechecks the visit, errors disable previous actions", async () => {
  const { merchant, mock, active, body, advance, $, calls, context } = panel();
  mock.read = async () => ({ ...away, nextStartAt: context.Date.now() + 1000 });
  await merchant.refresh();
  merchant.checkForUpdates();
  assert.equal(calls.length, 1);
  mock.read = async () => active;
  advance(1010);
  merchant.checkForUpdates();
  await flush();
  assert.match(body.innerHTML, /merchant-exchange/);
  mock.read = async () => { throw Error("Unknown API route"); };
  await merchant.refresh();
  assert.equal(body.innerHTML, "");
  assert.match($("#merchant-info").textContent, /Перезапустите сервер/);
});
