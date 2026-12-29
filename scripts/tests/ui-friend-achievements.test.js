const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function panel() {
  const nodes = new Map(), requests = [];
  const context = vm.createContext({
    state: {
      auth: { auth: { selfUserId: 321 } }, playerDirectoryAccountId: "321", friendSelection: new Map(),
      playerDirectoryTotal: 20003, playerDirectoryMissingAchievements: 20000,
      playerDirectoryMissingBeards: 10000, playerDirectoryStaleBeards: 17,
    },
    $(selector) {
      if (!nodes.has(selector)) nodes.set(selector, {});
      return nodes.get(selector);
    },
    formatNumber: String, formatBossCompactNumber: String, formatDate: String, escapeHtml: String,
    formatBatchDuration: ms => ms + "ms",
    runWithFriendsBatchProgress: fn => fn(),
    apiRequest: async (method, endpoint, body) => {
      requests.push({ method, endpoint, body: JSON.parse(JSON.stringify(body)) });
      if (body.beardOnly) return { beardOnly: true, checkedBeards: body.ids || [], refreshed: 1, total: 1, completed: 1 };
      return { achievements: true, checkedAchievements: ["2"], achievementsRead: 1, total: 1, completed: 1 };
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8"), context);
  Object.assign(context, {
    clearFriendListFeedback() {}, clearFriendPlan() {}, refreshPlayerDirectory() {},
    friendDirectoryParams: () => new URLSearchParams("scope=all&sort=achievement-damage&page=3&subset=noAchievements"),
  });
  context.$("#friends-achievement-limit").value = "50";
  context.$("#friends-achievement-interval").value = "1000";
  context.$("#friends-beard-limit").value = "50";
  context.$("#friends-beard-interval").value = "1000";
  context.$("#friends-beard-stale").checked = false;
  context.$("#player-directory-scope").value = "all";
  return { context, requests, $: context.$, state: context.state };
}

test("badges show only confirmed thresholds, never round a minimum up and keep exact totals in the details", () => {
  const { context: { friendAchievementIcons: icons } } = panel();
  const details = [];
  assert.equal(icons(undefined, details), "");
  assert.match(details.pop(), /ещё не проверены/);
  assert.equal(icons({ observedAt: "now" }, details), "");
  assert.match(details[0], /пока не открыты/);
  const html = icons({ observedAt: "now", damage: 19999, rubles: 8, knife: 0, gunshot: -1, poison: "9" }, details);
  assert.equal((html.match(/<svg/g) || []).length, 2);
  assert.match(html, /≥19900/);
  assert.match(html, /≥8/);
  assert.ok(details.some(text => text.includes("не менее 19999")));
  assert.equal((icons().match(/<svg/g) || []).length, 5);
});

test("reading marked players skips checked achievements even when the remaining talents are already known", async () => {
  const { context, requests, $, state } = panel();
  state.friendSelection.set("1", { userId: "1", achievementsChecked: true });
  state.friendSelection.set("2", { userId: "2", talentPointsTotal: 500 });
  context.updateAchievementPlan();
  assert.match($("#friends-read-achievements").textContent, /· 1$/);
  await context.refreshFriendProfiles(null, true);
  assert.deepEqual(requests[0], { method: "POST", endpoint: "/api/friends/refresh-players", body: {
    ids: ["2"], talentsOnly: true, force: false, achievements: true, limit: 50, intervalMs: 1000, expectedAccountId: "321",
  } });
  context.updateAchievementPlan();
  assert.equal($("#friends-read-achievements").disabled, true);
  await context.refreshFriendProfiles(null, true);
  assert.equal(requests.length, 1);
});

test("a full achievement pass uses all filtered pages, previews its minimum duration and respects an account change", async () => {
  const { context, requests, $, state } = panel();
  context.updateAchievementPlan();
  assert.match($("#friends-achievement-plan").textContent, /49000ms/);
  $("#friends-achievement-limit").value = "";
  $("#friends-achievement-interval").value = "2000";
  context.updateAchievementPlan();
  assert.match($("#friends-achievement-plan").textContent, /39998000ms/);
  await context.refreshFriendProfiles(null, true);
  assert.deepEqual(requests[0].body.filters, { scope: "all", sort: "achievement-damage", subset: "noAchievements" });
  assert.equal(requests[0].body.limit, null);
  assert.equal(requests[0].body.intervalMs, 2000);
  state.auth.auth.selfUserId = 123;
  context.updateAchievementPlan();
  assert.equal($("#friends-read-achievements").disabled, true);
  await context.refreshFriendProfiles(null, true);
  assert.equal(requests.length, 1);
});

test("the beard column distinguishes zero, unknown, and days recalculated after the last check", () => {
  const { context: { friendBeardCell: cell } } = panel();
  const details = [];
  const player = { userId: "5", beardDays: null };
  assert.match(cell(player, details), /data-read-beard="5"[^>]*>—<\/button>/);
  assert.match(details.pop(), /не проверена/);
  player.beard = { observedAt: "checked", startedAt: "start" };
  player.beardDays = player.beardDaysAtCheck = 0;
  assert.match(cell(player, details), />0<\/button>/);
  player.beardDays = 2;
  assert.match(cell(player, details), />≈2<\/button>/);
  assert.match(details.pop(), /с start.*checked.*0 дн/);
  player.beard = { observedAt: "now", startedAt: null };
  player.beardDays = null;
  assert.match(cell(player, details), /Рост бороды не начался/);
});

test("the beard plan scopes marked players, optionally rechecks stale data and isolates a single click", async () => {
  const { context, requests, $, state } = panel();
  state.friendSelection.set("1", { userId: "1", beardCheckedAt: new Date().toISOString() });
  state.friendSelection.set("2", { userId: "2", beardCheckedAt: new Date(Date.now() - 90_000_000).toISOString() });
  state.friendSelection.set("3", { userId: "3" });
  context.updateBeardPlan();
  assert.match($("#friends-read-beard").textContent, /· 1$/);
  $("#friends-beard-stale").checked = true;
  context.updateBeardPlan();
  assert.match($("#friends-read-beard").textContent, /· 2$/);
  await context.refreshFriendBeards();
  assert.deepEqual(requests[0].body, {
    beardOnly: true, ids: ["2", "3"], limit: 50, intervalMs: 1000, refreshStale: true, expectedAccountId: "321",
  });
  context.updateBeardPlan();
  assert.equal($("#friends-read-beard").disabled, true);
  await context.refreshFriendBeards("44");
  assert.deepEqual(requests[1].body, { beardOnly: true, ids: ["44"], force: true, expectedAccountId: "321" });
  assert.match($("#friends-profile-status").textContent, /Борода проверена у 1 из 1/);
  assert.equal(state.friendSelection.size, 3);
  state.auth.auth.selfUserId = 777;
  await context.refreshFriendBeards("44");
  assert.equal(requests.length, 2);
});

test("the beard batch includes all filtered pages, using its own interval without opening any talent summaries", async () => {
  const { context, requests, $ } = panel();
  context.friendDirectoryParams = () => new URLSearchParams("scope=friends&sort=beard&subset=noBeard&page=4");
  $("#friends-beard-limit").value = "";
  $("#friends-beard-interval").value = "2000";
  context.updateBeardPlan();
  assert.match($("#friends-beard-plan").textContent, /19998000ms/);
  await context.refreshFriendBeards();
  assert.deepEqual(requests[0].body, {
    beardOnly: true, filters: { scope: "friends", sort: "beard", subset: "noBeard" }, expectedAccountId: "321",
    limit: null, intervalMs: 2000, refreshStale: false,
  });
});
