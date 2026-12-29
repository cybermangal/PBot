const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function backend(client) {
  const source = fs.readFileSync(path.join(__dirname, "../lib/ui-service.js"), "utf8");
  const context = {
    withContext: async (_, callback) => callback({ client, selfUserId: "test" }),
    headerExtrasCache: new Map(), HEADER_EXTRAS_CACHE_TTL_MS: 300000,
    HEADER_ACHIEVEMENT_TYPE: 1,
    toBool: (value) => value === true,
    readBossDamageWindows: async () => ({ weekly: { period: "weekly", self: { damage: 23 }, all: { damage: 791 } } }),
    normalizeHeaderWeeklyTop: require("../lib/ui-service").__test.normalizeHeaderWeeklyTop,
    normalizeAchievementHeaderSummary: (value) => value,
    normalizeStashGearHeaderSummary: (value) => value,
    normalizeVpiHeaderSummary: (value) => value,
  };
  vm.runInNewContext(source.slice(source.indexOf("async function getHeaderExtras("),
    source.indexOf("async function loadFreshPrisonEnergyCosts(")), context);
  return context;
}

test("damage and stash are available while another header section is pending", async () => {
  const slow = deferred();
  const context = backend({ get: async () => ({ coolnessTotal: 42 }), vpi: { state: () => slow.promise } });
  const pending = context.getHeaderExtras({ section: "vpi" });
  const damage = await context.getHeaderExtras({ section: "damage" });
  const stash = await context.getHeaderExtras({ section: "stashGear" });
  assert.equal(damage.damage.weekly.period, "weekly");
  assert.equal(stash.stashGear.coolnessTotal, 42);
  slow.resolve({ active: true });
  await pending;
});

test("simultaneous requests share one fetch and successful values are cached", async () => {
  const slow = deferred();
  let calls = 0;
  const context = backend({ get: () => { calls++; return slow.promise; } });
  const first = context.getHeaderExtras({ section: "stashGear" });
  const second = context.getHeaderExtras({ section: "stashGear", force: true });
  assert.equal(calls, 1);
  slow.resolve({ coolnessTotal: 42 });
  await Promise.all([first, second]);
  await context.getHeaderExtras({ section: "stashGear" });
  assert.equal(calls, 1);
});

test("failed refresh retains the value and retries without waiting for the cache TTL", async () => {
  let calls = 0;
  const context = backend({ get: async () => {
    calls++;
    if (calls === 2) throw new Error("offline");
    return { coolnessTotal: calls === 1 ? 42 : 43 };
  } });
  await context.getHeaderExtras({ section: "stashGear" });
  const stale = await context.getHeaderExtras({ section: "stashGear", force: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.stashGear.coolnessTotal, 42);
  const fresh = await context.getHeaderExtras({ section: "stashGear" });
  assert.equal(fresh.stashGear.coolnessTotal, 43);
  assert.equal(fresh.stale, false);
});

test("UI renders ready sections before slow ones and preserves previous values on failure", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../../ui/app.js"), "utf8");
  const requests = Object.fromEntries(["damage", "achievements", "stashGear", "vpi"].map((key) => [key, deferred()]));
  const rendered = [];
  const state = { headerExtrasRefreshRunning: false, headerExtras: { stashGear: { coolnessTotal: 42 } } };
  const context = {
    state,
    apiRequest: (_, url) => requests[new URL(url, "http://localhost").searchParams.get("section")].promise,
    renderHeaderExtras: (payload) => { state.headerExtras = payload; rendered.push(payload); },
  };
  vm.runInNewContext(source.slice(source.indexOf("async function handleHeaderExtrasRefresh("),
    source.indexOf("function startHeaderExtrasSync(")), context);
  const running = context.handleHeaderExtrasRefresh();
  requests.damage.resolve({ damage: { weekly: { available: true } } });
  await new Promise(setImmediate);
  assert.equal(rendered.length, 1);
  assert.equal(state.headerExtras.damage.weekly.available, true);
  requests.stashGear.resolve({ stashGear: null, stale: true });
  requests.achievements.resolve({ achievements: { unlockedReward: 7 } });
  requests.vpi.resolve({ vpi: { active: true } });
  await running;
  assert.equal(state.headerExtras.stashGear.coolnessTotal, 42);
  assert.equal(state.headerExtras.achievements.unlockedReward, 7);
  assert.equal(state.headerExtras.damage.weekly.available, true);
});

test("weekly top is live, cached, separate from local damage and does not rely on saved leaderboards", async () => {
  const slow = deferred();
  let calls = 0;
  const context = backend({ weekly: { top: async limit => {
    assert.equal(limit, 100);
    calls++;
    return slow.promise;
  } } });
  const pending = context.getHeaderExtras({ section: "weeklyTop" });
  const local = await context.getHeaderExtras({ section: "damage" });
  assert.equal(local.damage.weekly.self.damage, 23);
  assert.equal(local.damage.weekly.all.damage, 791);
  slow.resolve({ ok: true, data: { top: Array.from({ length: 100 }, (_, i) => ({
    userId: i + 1, rank: i + 1, damage: 100 - i,
  })) } });
  const top = await pending;
  assert.equal(top.weeklyTop.damage, 5050);
  assert.equal(top.weeklyTop.players, 100);
  assert.equal(top.weeklyTop.self, null);
  assert.equal((await context.getHeaderExtras({ section: "weeklyTop" })).weeklyTop.damage, 5050);
  assert.equal(calls, 1);
});

test("expired top is never restored on failure across the weekly reset", async () => {
  const context = backend({ weekly: { top: () => { throw new Error("offline"); } } });
  context.headerExtrasCache.set("test", { pending: {}, values: { weeklyTop: {
    value: { nextResetAt: "2001-01-01T00:00:00Z", damage: 123 },
    updatedAt: new Date().toISOString(),
  } } });
  const response = await context.getHeaderExtras({ section: "weeklyTop" });
  assert.equal(response.weeklyTop, null);
  assert.equal(response.stale, true);
});

test("late replies cannot move another account's damage into the active header", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../../ui/app.js"), "utf8");
  const requests = [deferred(), deferred()];
  const state = { auth: { auth: { selfUserId: "1" } }, headerExtrasRefreshRunning: false };
  let phase = 0;
  const context = {
    state, apiRequest: () => requests[phase].promise,
    renderHeaderExtras: value => { state.headerExtras = value; },
  };
  vm.runInNewContext(source.slice(source.indexOf("async function handleHeaderExtrasRefresh("),
    source.indexOf("function startHeaderExtrasSync(")), context);
  const old = context.handleHeaderExtrasRefresh();
  state.auth.auth.selfUserId = "2";
  state.headerExtrasRefreshRunning = false;
  phase++;
  const active = context.handleHeaderExtrasRefresh();
  const expected = state.headerExtrasRefreshRunning;
  requests[0].resolve({ selfUserId: "1", damage: { daily: 84 } });
  await old;
  assert.equal(state.headerExtras, undefined);
  assert.equal(state.headerExtrasRefreshRunning, expected);
  requests[1].resolve({ selfUserId: "2", damage: { daily: 131 } });
  await active;
  assert.equal(state.headerExtras.damage.daily, 131);
});

test("old friend and guild cards become one ranking in both layouts without disturbing explicit cards", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../ui/app.js"), "utf8");
  const saved = new Map();
  const state = {};
  const top = "damage-top-weekly";
  const context = {
    state, readAccountStorage: k => saved.has(k) ? JSON.stringify(saved.get(k)) : null,
    DASHBOARD_RESOURCE_SLOT_LIMIT: 9, DASHBOARD_HERO_SLOT_LIMIT: 3, DASHBOARD_SLOT_ITEM_LIMIT: 1,
    DASHBOARD_RESOURCE_STORAGE_KEY: "resources", DASHBOARD_HERO_STORAGE_KEY: "hero",
    DASHBOARD_RESOURCE_DEFINITIONS: { [top]: {}, "damage-all-daily": {}, "damage-self-hourly": {} },
    CURRENCY_DISPLAY_ORDER: ["sugar", "soap"],
  };
  vm.runInNewContext(source.slice(source.indexOf("function isDashboardTechnicalCurrency("),
    source.indexOf("function saveDashboardSlots(")), context);
  const read = () => {
    context.restoreDashboardSlots();
    return JSON.parse(JSON.stringify([...state.dashboardHeroSlots, ...state.dashboardResourceSlots]));
  };
  const existing = [["damage-friends-hourly"], ["damage-guild-daily"], ["damage-all-daily"], ["damage-bad"]];
  saved.set("pbot.dashboard.resources.v2", existing);
  assert.deepEqual(read().slice(3, 7), [[top], [], ["damage-all-daily"], []]);
  saved.set("hero", [["damage-guild-weekly"], ["energy"], ["damage-self-hourly"]]);
  assert.deepEqual(read().slice(0, 6), [[top], ["energy"], ["damage-self-hourly"], [], [], ["damage-all-daily"]]);
  saved.set("resources", [...existing, [top]]);
  assert.deepEqual(read().slice(0, 8), [[], ["energy"], ["damage-self-hourly"], [], [], ["damage-all-daily"], [], [top]]);
  saved.set("hero", [[top], ["energy"]]);
  assert.equal(read().flat().filter(k => k === top).length, 2);
});

test("ranking is lazy and a late top cannot replace damage or a new account's result", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../../ui/app.js"), "utf8");
  const state = { auth: { auth: { selfUserId: "1" } }, dashboardHeroSlots: [], dashboardResourceSlots: [] };
  const slow = deferred();
  let requests = 0;
  const context = {
    state, apiRequest: async (_, url) => {
      if (url.includes("section=weeklyTop")) {
        requests++;
        return slow.promise;
      }
      return url.includes("section=damage") ? { damage: { daily: { self: { damage: 42 } } } } : {};
    },
    renderHeaderExtras: value => { state.headerExtras = value; },
  };
  vm.runInNewContext(source.slice(source.indexOf("async function handleHeaderExtrasRefresh("),
    source.indexOf("function startHeaderExtrasSync(")), context);
  await context.handleHeaderExtrasRefresh();
  assert.equal(requests, 0);
  state.dashboardHeroSlots = [["damage-top-weekly"]];
  const running = context.handleHeaderExtrasRefresh();
  await new Promise(setImmediate);
  assert.equal(requests, 1);
  assert.equal(state.headerExtras.damage.daily.self.damage, 42);
  state.auth.auth.selfUserId = "2";
  state.headerExtras = { weeklyTop: { damage: 36 } };
  slow.resolve({ selfUserId: "1", weeklyTop: { damage: 2000 } });
  await running;
  assert.equal(state.headerExtras.weeklyTop.damage, 36);
});
