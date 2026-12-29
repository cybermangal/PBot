const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { __test } = require("../lib/ui-service");

test("friend-list failures and malformed payloads stop invitation planning; valid empty wrappers remain valid", async () => {
  for (const response of [{ ok: false, status: 503 }, { ok: true, data: {} }, { ok: true, data: { success: false, friends: [] } }]) {
    await assert.rejects(__test.loadFriendIds({ friends: { list: async () => response } }));
  }
  for (const data of [[], { friends: [] }, { data: { friends: [] } }, { data: ["42"] }]) {
    const ids = await __test.loadFriendIds({ friends: { list: async () => ({ ok: true, data }) } });
    assert.equal(ids.size, JSON.stringify(data).includes("42") ? 1 : 0);
  }
});

test("a single selection sends exactly the checked IDs for the displayed account without a second list", async () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const handler = source.slice(source.indexOf("function selectedFriendRequest("), source.indexOf("async function selectFirstFriends("));
  const html = fs.readFileSync(require.resolve("../../ui/index.html"), "utf8");
  assert.doesNotMatch(html, /id="friends-tools"|id="friends-invite-review"|id="friends-invite-preview"/);
  assert.match(html, /data-friend-view="cleanup"/);
  assert.match(html, /data-friend-view="heat"/);
  const nodes = new Map();
  const requests = [];
  let account = "123";
  let confirmations = 0;
  let hold = null;
  let response = { results: [{ userId: "1", ok: true }, { userId: "2", ok: false }], okCount: 1, failCount: 1 };
  const state = {
    playerDirectoryAccountId: "123", friendSelectionVersion: 1, friendsSummary: { incomingTotal: 7 },
    friendSelection: new Map([["1", { userId: "1", isIncoming: true }], ["2", { userId: "2", isIncoming: true }]]),
  };
  const context = vm.createContext({
    state, friendAccountId: () => account, window: { confirm() { confirmations++; return true; } },
    $: (id) => { if (!nodes.has(id)) nodes.set(id, { value: "600" }); return nodes.get(id); },
    runWithFriendsBatchProgress: (fn) => fn(), renderFriendsResult() {}, updateFriendSelection() {},
    syncFriendChecks() {}, clearFriendPlan() {}, refreshPlayerDirectory: async () => {},
    formatNumber: String, appendLog() {}, setServerStatus() {}, appendDiagnosticError() {},
    apiRequest: async (method, endpoint, body) => {
      requests.push({ method, endpoint, body: JSON.parse(JSON.stringify(body)) });
      if (hold) await hold;
      return { selfUserId: "123", ...response };
    },
  });
  vm.runInContext(handler, context);
  context.$("#player-directory-scope").value = "incoming";
  await context.submitFriendSelection("accept");
  assert.equal(confirmations, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].endpoint, "/api/friends/accept-requests");
  assert.equal(requests[0].body.expectedAccountId, "123");
  assert.equal(requests[0].body.dryRun, false);
  assert.deepEqual(requests[0].body.manualRequest, { action: "accept", ids: ["1", "2"] });
  assert.deepEqual(requests[0].body.approved, [{ action: "accept", userId: "1" }, { action: "accept", userId: "2" }]);
  assert.deepEqual([...state.friendSelection.keys()], ["2"]);
  account = "999";
  await context.submitFriendSelection("accept");
  assert.equal(requests.length, 1);
  account = "123";
  response = { missingRequestIds: ["2"], missingRequests: 1, okCount: 0 };
  await context.submitFriendSelection("decline");
  assert.equal(confirmations, 1);
  assert.equal(state.friendSelection.size, 0);
  assert.deepEqual(requests[1].body.manualRequest, { action: "decline", ids: ["2"] });
  state.friendSelection.set("3", { userId: "3", eligible: true });
  state.friendSelection.set("4", { userId: "4", eligible: true });
  context.$("#player-directory-scope").value = "new";
  response = { targets: [{ userId: "3" }], results: [{ userId: "3", skippedFull: true }], skippedExisting: 1, skippedFull: 1, okCount: 0 };
  let release;
  hold = new Promise((resolve) => { release = resolve; });
  const first = context.submitFriendSelection("invite");
  await context.submitFriendSelection("invite");
  release();
  await first;
  assert.equal(requests.length, 3);
  assert.equal(requests[2].endpoint, "/api/friends/invite-users");
  assert.equal(requests[2].body.dryRun, false);
  assert.deepEqual(requests[2].body.targets, [{ userId: "3" }, { userId: "4" }]);
  assert.equal(requests[2].body.max, 2);
  assert.equal(state.friendSelection.size, 0);
  assert.match(nodes.get("#friends-list-feedback").textContent, /5 000/);
  state.friendSelection.set("5", { userId: "5", isIncoming: true, eligible: false });
  await context.submitFriendSelection("invite");
  assert.equal(requests.length, 3);
});

test("static file serving rejects sibling-directory traversal even with the same name prefix", () => {
  const path = require("node:path");
  const source = fs.readFileSync(require.resolve("../ui-server"), "utf8");
  const fn = source.slice(source.indexOf("function sanitizeStaticPath("), source.indexOf("\nfunction getContentType("));
  const context = vm.createContext({ path, UI_DIR: path.resolve("ui") });
  vm.runInContext(fn, context);
  assert.equal(context.sanitizeStaticPath("/../ui-private/secret.json"), null);
  assert.equal(context.sanitizeStaticPath("/..\\ui-private\\secret.json"), process.platform === "win32" ? null : path.resolve("ui", "..\\ui-private\\secret.json"));
  assert.equal(context.sanitizeStaticPath("/app.js"), path.resolve("ui/app.js"));
});

test("invite filters use only weekly damage, keeping observed damage controls in my friends", () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const code = source.slice(source.indexOf("function friendListFilters("), source.indexOf("function syncDirectoryFilters("));
  const fields = vm.runInNewContext(code + "\nfriendListFilters", { formatNumber: String });
  const keys = options => Array.from(options, ([value]) => value);
  for (const scope of ["new", "incoming", "sent"]) {
    const { filters, sorts, weeklyOnly } = fields(scope, {});
    assert.equal(weeklyOnly, true);
    assert.ok(!keys(filters).includes("battles"));
    assert.ok(!keys(filters).includes("damage"));
    assert.ok(!keys(sorts).includes("battles"));
    assert.equal(new Map(sorts).get("damage"), "Урон за неделю");
  }
  assert.equal(new Map(fields("new", {}).filters).get("top"), "В топ-100 по урону");
  const friends = fields("friends", { friendsWithContributions: 8 });
  assert.equal(new Map(friends.filters).get("battles"), "Урон в моих боях · 8");
  assert.ok(keys(friends.filters).includes("damage"));
  assert.ok(keys(friends.sorts).includes("battles"));
  assert.ok(!keys(fields("friends", {}, "top").sorts).includes("battles"));
});

test("cleanup explains coverage and the strict weekly threshold without treating unknowns as zero", () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const code = source.slice(source.indexOf("function cleanupDamageNote("), source.indexOf("function renderCleanupCoverage("));
  const note = vm.runInNewContext(code + "\ncleanupDamageNote", { formatNumber: String, russianPlural: () => "друзей" });
  const partial = { friendsTotal: 50, friendWeeklyTotals: [50, 80, 95, 100] };
  assert.match(note(partial, NaN), /4 из 50 друзей.*Минимум.*50/);
  assert.match(note(partial, 50), /Ниже порога по урону — 0/);
  assert.match(note(partial, 100), /Ниже порога по урону — 3/);
  assert.match(note(partial, 101), /Ниже порога по урону — 4/);
  assert.match(note({ friendsTotal: 50, friendWeeklyTotals: [] }, 1), /нет ваших друзей/);
  assert.match(note(null, 10), /урон неизвестен/);
});

test("page jump keeps a single selection and bounds the picker for large local directories", () => {
  const source = fs.readFileSync(require("node:path").resolve(__dirname, "../../ui/friends.js"), "utf8");
  const nodes = new Map();
  const select = { dataset: {}, replaceChildren(...opts) { this.options = opts; } };
  const state = { playerDirectoryPage: 0, playerDirectoryPages: 100, friendSelection: new Set(["31"]) };
  let requests = 0;
  nodes.set("#player-directory-page", select);
  const context = {
    state, $: (k) => { if (!nodes.has(k)) nodes.set(k, {}); return nodes.get(k); },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    refreshPlayerDirectory() { requests++; },
  };
  vm.runInNewContext(source.slice(source.indexOf("function syncFriendPages("),
    source.indexOf("async function refreshPlayerDirectory(")), context);
  context.syncFriendPages(0, 100);
  const original = select.options;
  assert.equal(original.length, 100);
  context.openFriendPage(99);
  context.syncFriendPages(state.playerDirectoryPage, 100);
  assert.equal(select.options, original);
  assert.equal(select.value, "100");
  assert.ok(nodes.get("#player-directory-next").disabled);
  assert.deepEqual([...state.friendSelection], ["31"]);
  for (const bad of [99, -1, 100, 1.5, NaN]) context.openFriendPage(bad);
  assert.equal(requests, 1);
  context.syncFriendPages(1800, 2000);
  assert.ok(select.options.length <= 500);
  assert.equal(select.value, "1801");
  assert.ok(select.options.some((option) => option.value === "1801"));
  context.syncFriendPages();
  assert.equal(select.disabled, true);
});

test("request rules tick only eligible rows in the normal list and never act on suggested declines", () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const nodes = new Map();
  const state = { friendSelection: new Map() };
  const ctx = {
    state, friendAccountId: () => "99", clearFriendPlan() {}, syncFriendChecks() {}, formatNumber: String,
    $: key => {
      if (!nodes.has(key)) nodes.set(key, { value: "incoming", scrollIntoView() {} });
      return nodes.get(key);
    },
  };
  vm.runInNewContext(source.slice(source.indexOf("function manualInboxSelectionActive("),
    source.indexOf("function updateFriendSelection(")) + "\n" +
    source.slice(source.indexOf("function markIncomingRequests("), source.indexOf("function clearFriendPlan(")), ctx);
  const check = (options = {}) => ctx.markIncomingRequests({
    selfUserId: "99", dryRun: true, results: [
      { action: "decline", userId: 1 }, { action: "accept", userId: 2 },
      { action: "accept", userId: 3, unknownCriteria: ["talents"] },
      { action: "accept", userId: 4, failedCriteria: ["talents"] },
      { action: "accept", userId: "2" }, { action: "accept", userId: "5" },
    ], ...options,
  }, "99");
  for (const fail of [{ dryRun: false }, { stoppedStatus: 429 }, { cancelled: true }, { selfUserId: "42" }]) {
    check(fail);
    assert.equal(state.friendSelection.size, 0);
  }
  check();
  assert.deepEqual([...state.friendSelection.keys()], ["2", "5"]);
  assert.ok(state.friendSelection.get("2").isIncoming);
  assert.ok(ctx.manualInboxSelectionActive());
  check({ results: [{ userId: "9", action: "accept" }] });
  assert.deepEqual([...state.friendSelection.keys()], ["2", "5"]);
  state.friendSelection.clear();
  check({ results: Array.from({ length: 510 }, (_, i) => ({ userId: i + 1, action: "accept" })) });
  assert.equal(state.friendSelection.size, 500);
});

test("talent button reads only missing selected rows across pages, keeps zero and never sends an invitation", async () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const controls = new Map([["#player-directory-scope", { value: "friends" }], ["#friends-profile-status", {}]]);
  const rows = Array.from({ length: 155 }, (_, i) => ({ userId: String(i + 1), talentPointsTotal: i < 4 ? i : null }));
  const state = {
    playerDirectoryAccountId: "12345", playerDirectoryMissingTalents: 214,
    friendSelection: new Map(rows.map(row => [row.userId, row])),
  };
  const bodies = [];
  let redraws = 0;
  const context = {
    state, friendAccountId: () => "12345", $: id => controls.get(id), formatNumber: String,
    clearFriendListFeedback() {}, clearFriendPlan() {}, runWithFriendsBatchProgress: fn => fn(),
    refreshPlayerDirectory: async () => { redraws++; },
    friendDirectoryParams: () => new URLSearchParams("scope=friends&search=Nick&page=4&minAuthority=600"),
    apiRequest: async (method, endpoint, body) => {
      assert.equal(method, "POST");
      assert.equal(endpoint, "/api/friends/refresh-players");
      bodies.push(JSON.parse(JSON.stringify(body)));
      const total = body.ids?.length ?? 214;
      const knownTalents = Object.fromEntries((body.ids || []).map(id => [id, +id * 12]));
      return { selfUserId: "12345", knownTalents, refreshed: total, total };
    },
  };
  vm.runInNewContext(source.slice(source.indexOf("function talentReadMessage("),
    source.indexOf("function markIncomingRequests(")), context);
  await context.refreshFriendProfiles();
  assert.equal(bodies[0].ids.length, 151);
  assert.equal(bodies[0].force, false);
  assert.equal(bodies[0].ids[0], "5");
  assert.equal(bodies[0].expectedAccountId, "12345");
  assert.equal(state.friendSelection.size, 155);
  assert.equal(state.friendSelection.get("1").talentPointsTotal, 0);
  assert.equal(state.friendSelection.get("155").talentPointsTotal, 1860);
  await context.refreshFriendProfiles();
  assert.equal(bodies[1].force, true);
  assert.equal(bodies[1].ids.length, 155);
  state.friendSelection.clear();
  await context.refreshFriendProfiles();
  assert.deepEqual(bodies[2], {
    talentsOnly: true, expectedAccountId: "12345", filters: { scope: "friends", search: "Nick", minAuthority: "600" },
  });
  assert.equal(redraws, 3);
  state.playerDirectoryMissingTalents = 0;
  await context.refreshFriendProfiles();
  state.playerDirectoryMissingTalents = 55;
  state.playerDirectoryAccountId = "88";
  await context.refreshFriendProfiles();
  assert.equal(bodies.length, 3);
});

test("reopening the panel follows the existing read and displays the saved partial result without restarting", async () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const active = { kind: "talents", id: 2, total: 130, completed: 5 };
  const status = {};
  let reads = 0, redraws = 0;
  const context = {
    state: {}, friendAccountId: () => "123", $: () => status, formatNumber: String, delay: async () => {},
    runWithFriendsBatchProgress: (fn, options) => { assert.equal(options.follow, active); return fn(); },
    refreshFriendsBatchProgress: async () => ++reads === 1 ? { active }
      : { active: null, last: { ...active, status: "cancelled", okCount: 48, failCount: 1 } },
    refreshPlayerDirectory: async () => { redraws++; },
  };
  vm.runInNewContext(source.slice(source.indexOf("async function followTalentRead("),
    source.indexOf("async function refreshFriendProfiles(")), context);
  await context.followTalentRead(active, "123");
  assert.equal(redraws, 1);
  assert.match(status.textContent, /Остановлено.*48 из 130.*нет данных 1/);
  await context.followTalentRead(active, "456");
  assert.equal(redraws, 1);
  assert.equal(reads, 2);
});

test("an authority-only review leaves the weekly ranking and talent criteria empty", () => {
  const source = fs.readFileSync(require.resolve("../../ui/app.js"), "utf8");
  const fields = { "#friends-cleanup-authority": "2500000", "#friends-cleanup-delay": "0", "#friends-cleanup-max": "15" };
  const context = { $: id => ({ value: fields[id] || "", disabled: id === "#friends-cleanup-damage", checked: false }) };
  vm.runInNewContext(source.slice(source.indexOf("function readOptionalNumberInput("),
    source.indexOf("function collectFriendsActionOptions(")), context);
  const options = context.collectFriendsCleanupOptions();
  assert.equal(options.minAuthority, 2_500_000);
  assert.equal(options.minTalents, undefined);
  assert.equal(options.minWeeklyDamage, null);
  assert.equal(options.max, 15);
  assert.equal(options.delayMs, 600);
});

test("search sources never filter the shared catalog, and reset includes the archive", () => {
  const source = fs.readFileSync(require.resolve("../../ui/friends.js"), "utf8");
  const fields = new Map();
  const $ = id => {
    if (!fields.has(id)) fields.set(id, { value: "", setAttribute() {} });
    return fields.get(id);
  };
  const code = source.slice(source.indexOf("function resetDirectoryFields()"), source.indexOf("function changeDirectoryFilters("))
    + source.slice(source.indexOf("function friendDirectoryParams()"), source.indexOf("function syncFriendPages("));
  const context = vm.createContext({ $, URLSearchParams, state: { playerDirectoryPage: 0 } });
  vm.runInContext(code, context);
  $("#player-directory-scope").value = "new";
  context.resetDirectoryFields();
  assert.equal(context.friendDirectoryParams().get("maxAgeDays"), "0");
  assert.equal(context.friendDirectoryParams().has("sources"), false);
  $("#player-directory-age").value = "7";
  assert.equal(context.friendDirectoryParams().get("maxAgeDays"), "7");
  $("#player-directory-scope").value = "friends";
  assert.equal(context.friendDirectoryParams().has("maxAgeDays"), false);
});
