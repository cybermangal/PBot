"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.resolve(__dirname, "../../ui/event-offers.js"), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));
const entry = { type: "huckster_offer", runId: 7, until: Date.now() + 600000, title: "Барыга" };

function panel() {
  const elements = new Map();
  function $(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      innerHTML: "", textContent: "", classList: { toggle() {} },
      addEventListener(name, callback) { this[name] = callback; },
      replaceChildren() { this.innerHTML = ""; },
    });
    return elements.get(selector);
  }
  const state = { activeStorageAccountId: "123", economy: { selfUserId: "123", currencies: { soap: 12 } } };
  const makeGroup = (id, price, name) => ({ id, bought: 0, title: name, rows: [{
    title: "Набор 1", status: "ready", price, choice: id, rewards: [{ label: name, type: id, value: 5 }],
  }] });
  const result = { ...entry, selfUserId: "123", groups: [makeGroup("damage", 10, "Яд"), makeGroup("keys", 15, "<Ключ>")] };
  const calls = [];
  const mock = {
    read: async () => result, confirm: async () => false,
    post: async () => ({ applied: true, selfUserId: "123", soapSpent: 10, granted: [] }),
  };
  const root = $("#event-offers");
  const api = vm.runInNewContext(source + "\nEventOffers;", {
    $, state, document: { activeElement: null }, formatNumber: String, getBossComboResourceIconUrl: () => "",
    escapeHtml: text => String(text).replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    lootResourceIconMarkup: () => "", appendLog() {},
    handleEconomyRefresh: async () => { calls.push("wallet"); },
    runDialogConfirmation: () => mock.confirm(),
    apiRequest(method, url, body) {
      calls.push({ method, url, body });
      return method === "GET" ? mock.read() : mock.post();
    },
  });
  api.bind();
  function click(dataset) {
    const button = { dataset, closest: () => ({ dataset: { offer: entry.type } }) };
    root.click({ target: { closest: () => button } });
  }
  function show(items = [entry], reload = false) { api.sync(items, reload, () => "12:00"); }
  return { $, state, result, root, calls, mock, click, show, reset: api.reset };
}

test("wallet refresh and category navigation reuse one read and never send a purchase", async () => {
  const { state, root, calls, click, show } = panel();
  show();
  await flush();
  assert.match(root.innerHTML, /Купить · 10 мыла/);
  click({ offerTab: "keys" });
  assert.match(root.innerHTML, /Не хватает 3 мыла/);
  assert.match(root.innerHTML, /&lt;Ключ&gt;/);
  assert.doesNotMatch(root.innerHTML, /<Ключ>/);
  state.economy.currencies.soap = 20;
  show();
  assert.doesNotMatch(root.innerHTML, /Не хватает/);
  assert.match(root.innerHTML, /Купить · 15 мыла/);
  state.economyStale = true;
  show();
  assert.match(root.innerHTML, /Баланс мыла недоступен/);
  click({ offerBuy: "keys" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
});

test("cancel, changed balance during confirmation and late account response stop the action", async () => {
  const { $, state, root, calls, mock, click, show, reset, result } = panel();
  show();
  await flush();
  click({ offerBuy: "damage" });
  await flush();
  assert.match($("#offer-confirm-details").innerHTML, /12 → 2/);
  mock.confirm = async () => { state.economy.currencies.soap = 11; return true; };
  click({ offerBuy: "damage" });
  await flush();
  assert.match($("#offer-message").textContent, /изменились/);
  let deliver;
  mock.read = () => new Promise(resolve => { deliver = resolve; });
  show([entry], true);
  state.activeStorageAccountId = "456";
  reset();
  deliver(result);
  await flush();
  assert.equal(root.innerHTML, "");
  assert.equal(calls.filter(item => item.method === "POST").length, 0);
});

test("repeated clicks only confirm once, stale post-purchase inventory stays disabled", async () => {
  const { $, root, calls, mock, click, show } = panel();
  let resolve;
  mock.confirm = () => new Promise(done => { resolve = done; });
  show();
  await flush();
  click({ offerBuy: "damage" });
  click({ offerBuy: "damage" });
  resolve(true);
  await flush();
  const posted = calls.filter(item => item.method === "POST");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, "/api/events/offer/buy");
  assert.deepEqual({ ...posted[0].body }, {
    expectedAccountId: "123", type: entry.type, choice: "damage", expectedPrice: 10, dryRun: false,
  });
  assert.match($("#offer-message").textContent, /Списано 10 мыла/);
  assert.ok(calls.includes("wallet"));
  assert.match(root.innerHTML, /ещё не обновила/);
  assert.doesNotMatch(root.innerHTML, /data-offer-buy/);
  show([]);
  assert.equal(root.innerHTML, "");
});
