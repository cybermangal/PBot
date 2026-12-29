const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { friendListSources } = require("../lib/player-directory");

const html = fs.readFileSync(require.resolve("../../ui/index.html"), "utf8");
const script = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");

function workspace() {
  const elements = new Map(), calls = [], refresh = [];
  const node = () => ({ value: "", textContent: "", dataset: {}, hidden: false,
    classList: { remove() {}, toggle() {} }, reportValidity: () => true });
  const $ = key => {
    if (!elements.has(key)) elements.set(key, node());
    return elements.get(key);
  };
  $("#player-directory-scope").value = "new";
  $("#friends-filter-reset").hidden = true;
  const state = {
    auth: { auth: { selfUserId: 321 } }, friendSelection: new Map(), playerDirectoryPage: 3,
    friendDiscoveryVersion: 0, friendDiscovery: { enabled: false, intervalMinutes: 45, version: 1 },
  };
  const ctx = vm.createContext({ $, state, URLSearchParams, formatNumber: String, formatBatchDuration: String,
    formatDate: String, setServerStatus() {}, appendLog() {}, appendDiagnosticError: (_, error) => { throw error; },
    document: { querySelectorAll: () => [] }, runWithFriendsBatchProgress: fn => fn(),
    apiRequest: async (method, url, body) => {
      calls.push({ method, url, body });
      if (body) return { selfUserId: "321", ...body, version: 2 };
      return { selfUserId: "321", listGroup: new URL(url, "http://localhost").searchParams.get("listGroup"), collected: {
        changes: { added: 5, unchanged: 1, updated: 0 },
        collectionStatuses: { "weekly-damage": { ok: true, total: 6, added: 5, group: "ratings" } },
      } };
    },
    setTimeout() {}, clearTimeout() {},
  });
  vm.runInContext(script, ctx);
  Object.assign(ctx, { clearFriendPlan() {}, refreshPlayerDirectory: options => refresh.push(options) });
  return { ctx, $, calls, refresh, state };
}

test("empty catalog has one primary action and all group actions map to known lists", () => {
  const panel = html.slice(html.indexOf('<section id="friends-search-panel"'), html.indexOf('<details id="friends-request-rules"'));
  const actions = [...panel.matchAll(/data-friend-list="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(actions, ["main", "ratings", "guilds", "events", "extra"]);
  assert.ok(actions.every(key => friendListSources(key).length));
  assert.doesNotMatch(panel, /type="checkbox"|historical-archive|friends-collect-limit|friends-enrich-limit/);
  assert.doesNotMatch(script, /selectedSources|friends-source-picks|friends-enrich-limit|friends-collect-limit/);
  const { ctx, $ } = workspace();
  ctx.setFriendSearchView({ available: 0 });
  assert.equal($("#friends-search-start").textContent, "Собрать из игры");
  ctx.setFriendSearchView({ available: 58, uniqueIds: { total: 0 } });
  assert.equal($("#friends-search-start").textContent, "Пополнить каталог");
});

test("manual discovery sends only the account and list group, never the active search or invitation settings", async () => {
  const { ctx, calls, $, refresh, state } = workspace();
  $("#player-directory-search").value = "private query";
  $("#friends-invite-max").value = "50";
  state.friendSelection.set("700", { userId: "700" });
  await ctx.handleFriendsCollect({ currentTarget: { dataset: { friendList: "ratings" } } });
  assert.deepEqual(calls, [{ method: "GET", url: "/api/friends/collect?expectedAccountId=321&listGroup=ratings", body: undefined }]);
  assert.equal(refresh.length, 1);
  assert.equal(state.friendSelection.size, 1);
  assert.equal(state.playerDirectoryPage, 3);
  assert.match($("#friends-search-result").textContent, /Рейтинги.*Добавлено в каталог 5/);
  assert.equal($("#friends-source-title").textContent, "Списки и результаты сбора");
  $("#player-directory-scope").value = "ids";
  await ctx.handleFriendsCollect({ currentTarget: { dataset: { friendList: "main" } } });
  assert.equal(calls.length, 1);
});

test("finishing collection refreshes either catalog tab, but leaves unrelated views and other accounts alone", async () => {
  for (const [scope, account, expected] of [["all", 321, 1], ["ids", 321, 0], ["all", 322, 0]]) {
    const { ctx, $, state, refresh } = workspace();
    const pending = ctx.handleFriendsCollect({ currentTarget: { dataset: { friendList: "main" } } });
    $("#player-directory-scope").value = scope;
    state.auth.auth.selfUserId = account;
    await pending;
    assert.equal(refresh.length, expected);
    assert.equal(state.playerDirectoryPage, 3);
  }
});

test("result labels distinguish partial rosters, duplicate guilds, empty events and unavailable lists", () => {
  const { ctx } = workspace();
  assert.match(ctx.friendListResult("guild-members", { ok: false, guilds: 3, plannedGuilds: 5, total: 93 }), /3 из 5.*93/);
  assert.match(ctx.friendListResult("shodnyak-top", { ok: true, duplicateGuilds: 3, plannedGuilds: 0 }), /уже проверены/);
  assert.match(ctx.friendListResult("own-guild", { ok: true, inGuild: false }), /не состоите/);
  assert.match(ctx.friendListResult("cooking-top", { ok: true, total: 0 }), /пусто/);
  assert.match(ctx.friendListResult("cooking-top", { ok: false, status: 503 }), /недоступно.*503/);
  const collected = { collectionStatuses: { "cooking-top": { ok: false } }, changes: { added: 0, updated: 0, unchanged: 0 } };
  assert.match(ctx.friendSearchSummary({ collected }), /Списки недоступны/);
  assert.match(ctx.friendSearchSummary({ collected, cancelled: true }), /Сбор остановлен/);
  assert.match(ctx.friendSearchSummary({ collected, stoppedStatus: 429, retryAfterMs: 456 }), /ограничила.*повторите через 456/);
});

test("auto-discovery preserves custom settings and disables the minutes input for presets and off", async () => {
  const { ctx, calls, $, state } = workspace();
  const period = $("#friends-discovery-period"), minutes = $("#friends-discovery-interval");
  state.friendDiscovery.enabled = true;
  ctx.renderFriendDiscovery();
  assert.equal(period.value, "custom");
  assert.equal(minutes.disabled, false);
  assert.equal(minutes.value, "45");
  period.value = "360";
  state.friendDiscoveryDirty = true;
  ctx.renderFriendDiscovery();
  assert.equal(minutes.disabled, true);
  assert.equal($("#friends-discovery-custom").hidden, true);
  await ctx.loadFriendDiscovery(true);
  assert.equal(calls[0].body.intervalMinutes, 360);
  assert.equal(calls[0].body.enabled, true);
  period.value = "0";
  state.friendDiscoveryDirty = true;
  await ctx.loadFriendDiscovery(true);
  assert.equal(calls[1].body.enabled, false);
  assert.equal(calls[1].body.intervalMinutes, 360);
  assert.equal(calls[1].body.expectedAccountId, "321");
});
