"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { gameBagGroup } = require("../lib/game-bags");

const app = fs.readFileSync(path.resolve(__dirname, "../../ui/app.js"), "utf8").split("bootstrap().catch")[0];

function fixture() {
  const nodes = new Map();
  function element(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      classList: { toggle() {} }, setAttribute() {}, querySelectorAll: () => [], replaceChildren() {},
    });
    return nodes.get(selector);
  }
  const ctx = {
    window: {}, document: { querySelector: element, querySelectorAll: () => [] },
    localStorage: { getItem: () => null }, console, URLSearchParams, Intl,
  };
  vm.runInNewContext(app + "\nthis.state = state;", ctx);
  const view = {
    selfUserId: "123", games: { groups: [
      gameBagGroup("poker", { pinkMatches: 0 }, false),
      gameBagGroup("fartovy", { slotsOrange: 320, slotsRed: 5 }, false),
    ] },
  };
  view.games.groups[1].bags[1].stateVersion = "offer-2";
  ctx.friendAccountId = () => "123";
  ctx.handleEconomyRefresh = async () => {};
  ctx.syncMiniGameHistoryToJournal = () => {};
  ctx.appendDiagnosticError = (_source, error) => { throw error; };
  return { ctx, view, element };
}

test("games load when selected and show affordable cases first without collection or ore controls", async () => {
  const { ctx, view, element } = fixture();
  const requests = [];
  ctx.apiRequest = async (method, url) => { requests.push([method, url]); return view; };
  ctx.selectBagsFamily("games");
  await ctx.handleBagsDashboard({ silent: true });
  assert.deepEqual(requests, [["GET", "/api/misc/bags?family=games"]]);
  assert.equal(ctx.state.bagsGameMode, "fartovy");
  const list = element("#bags-list");
  assert.match(list.innerHTML, /300 оранжевых спичек/);
  assert.match(list.innerHTML, /450 красных спичек/);
  assert.ok(list.innerHTML.indexOf('data-bag-id="2"') < list.innerHTML.indexOf('data-bag-id="1"'));
  assert.doesNotMatch(list.innerHTML, /Прогресс вещей|Комплекты и бонусы/);
  assert.doesNotMatch(element("#bags-summary").innerHTML, /Переплавить/);
  element("#bags-ready-only").checked = true;
  ctx.renderBagsDashboard(view);
  assert.equal(list.innerHTML.match(/data-bag-open/g).length, 1);
  ctx.state.bagsGameMode = "poker";
  ctx.renderBagsDashboard(view);
  assert.match(list.innerHTML, /data-bags-show-all/);
});

test("switching to game bags during a regular shop refresh discards the old response", async () => {
  const { ctx, view, element } = fixture();
  let resolveShop, resolveGames;
  ctx.apiRequest = (_method, url) => new Promise(resolve => {
    if (url.endsWith("family=games")) resolveGames = resolve;
    else resolveShop = resolve;
  });
  const first = ctx.handleBagsDashboard({ silent: true });
  ctx.selectBagsFamily("games");
  resolveShop({ zaruba: { groups: [] } });
  await Promise.resolve();
  resolveGames(view);
  assert.equal(await first, view);
  assert.equal(ctx.state.bagsFamily, "games");
  assert.match(element("#bags-list").innerHTML, /Фартовый/);
});

test("confirming a single coloured bag updates the result, balance and the selected game", async () => {
  const { ctx, view, element } = fixture();
  ctx.state.bagsFamily = "games";
  ctx.renderBagsDashboard(view);
  const button = { dataset: { bagFamily: "games", bagId: "2", bagMode: "fartovy" } };
  const calls = [];
  ctx.apiRequest = async (method, url, data) => {
    calls.push({ method, url, ...data });
    return {
      bag: view.games.groups[1].bags[1],
      group: gameBagGroup("fartovy", { slotsOrange: 20, slotsRed: 5 }, false),
      history: { ok: true, outcome: { reward: { sugar: 12, hides: 5 } } },
    };
  };
  ctx.window.confirm = text => { assert.match(text, /Фартовый · сумка №2.*300 оранжевых спичек/); return false; };
  await ctx.handleBagOpen(button);
  assert.equal(calls.length, 0);
  ctx.window.confirm = () => true;
  await Promise.all([ctx.handleBagOpen(button), ctx.handleBagOpen(button)]);
  assert.deepEqual(calls, [{
    method: "POST", url: "/api/misc/bags/action", action: "open", confirmed: true, family: "games",
    mode: "fartovy", bagId: "2", expectedAccountId: "123", expectedStateVersion: "offer-2",
  }]);
  assert.match(element("#bags-last-reward").innerHTML, /Сахар \+12 · Нычки \+5/);
  assert.match(element("#bags-last-reward").innerHTML, /Оранжевые спички 320 → 20/);
  assert.match(element("#bags-list").innerHTML, /20 \/ 300/);
  assert.equal(ctx.state.bagsActionPending, false);
  assert.equal(ctx.state.bagsGameMode, "fartovy");
});
