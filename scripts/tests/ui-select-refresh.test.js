const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..", "..");
const appSource = fs.readFileSync(path.join(root, "ui", "app.js"), "utf8");

function extractFunctionSource(source, functionName) {
  const start = source.indexOf(`function ${functionName}(`);
  assert.notEqual(start, -1, `${functionName} not found`);
  const paramsEnd = source.indexOf(")", start);
  const bodyStart = source.indexOf("{", paramsEnd);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  assert.fail(`${functionName} closing brace not found`);
}

function createSelect(options) {
  return {
    tagName: "SELECT",
    options: options.map((item) => ({ ...item })),
    replaceCount: 0,
    contains(node) {
      return node === this;
    },
    replaceChildren(...nodes) {
      this.replaceCount += 1;
      this.options = nodes;
    },
  };
}

function createContext(activeElement = null) {
  const context = {
    document: {
      activeElement,
      createElement() {
        return { value: "", textContent: "", disabled: false };
      },
    },
  };
  vm.runInNewContext(
    [
      extractFunctionSource(appSource, "hasFocusedSelect"),
      extractFunctionSource(appSource, "syncSelectOptions"),
      extractFunctionSource(appSource, "replaceHtmlUnlessSelectFocused"),
      "this.syncSelectOptions = syncSelectOptions;",
      "this.replaceHtmlUnlessSelectFocused = replaceHtmlUnlessSelectFocused;",
    ].join("\n"),
    context,
  );
  return context;
}

test("background refresh does not replace an active native select", () => {
  const select = createSelect([{ value: "1", textContent: "One", disabled: false }]);
  const context = createContext(select);

  const synced = context.syncSelectOptions(select, [
    { value: "1", label: "One" },
    { value: "2", label: "Two" },
  ]);

  assert.equal(synced, false);
  assert.equal(select.replaceCount, 0);
  assert.deepEqual(select.options.map((item) => item.value), ["1"]);
});

test("unchanged select options are not recreated", () => {
  const select = createSelect([
    { value: "1", textContent: "One", disabled: false },
    { value: "2", textContent: "Two", disabled: true },
  ]);
  const context = createContext();

  const synced = context.syncSelectOptions(select, [
    { value: 1, label: "One" },
    { value: 2, label: "Two", disabled: true },
  ]);

  assert.equal(synced, true);
  assert.equal(select.replaceCount, 0);
});

test("dynamic boss containers stay mounted while a nested select is active", () => {
  const select = createSelect([]);
  const target = {
    innerHTML: "before",
    contains(node) {
      return node === select;
    },
  };
  const context = createContext(select);

  const updated = context.replaceHtmlUnlessSelectFocused(target, "after");

  assert.equal(updated, false);
  assert.equal(target.innerHTML, "before");
});

test("refresh-sensitive boss renderers use the interaction-safe helpers", () => {
  const bossDashboard = extractFunctionSource(appSource, "renderBossDashboard");
  const bossQueue = extractFunctionSource(appSource, "renderBossRunQueue");
  const weaponPanel = extractFunctionSource(appSource, "renderBossWeaponPanel");
  const zarubaDashboard = extractFunctionSource(appSource, "renderZarubaDashboard");

  assert.match(bossDashboard, /populateBossSelect\(\)/);
  assert.match(bossQueue, /replaceHtmlUnlessSelectFocused\(target,/);
  assert.match(weaponPanel, /replaceHtmlUnlessSelectFocused\(target,/);
  assert.match(zarubaDashboard, /options\.syncControls === false/);
  assert.match(zarubaDashboard, /syncSelectOptions\(select,/);
});

test("queue edits cannot re-enable auto-start or send old settings from a cached dashboard", () => {
  const ui = {
    ensureBossRunQueueCurrentDate() {}, state: { bossRunQueue: [{ bossId: 60 }], bossRunQueueServerRevision: 7 },
    normalizeBossRunQueueEntries: rows => rows, withBossRunQueueHitTypes: row => row,
    $: () => ({ checked: true, value: "30" }),
  };
  vm.runInNewContext(extractFunctionSource(appSource, "collectBossAutomationPayload"), ui);
  const payload = (changes, settings) => JSON.parse(JSON.stringify(ui.collectBossAutomationPayload(changes, settings)));
  assert.deepEqual(payload(), { queue: [{ bossId: 60 }], queueBaseRevision: 7 });
  const queueOperations = [{ type: "remove", queueItemId: "x" }];
  assert.deepEqual(payload({ queueOperations }, { includeQueue: false }), { queueOperations });
  assert.deepEqual(payload({ autoStartNext: false }, { includeQueue: false }), { autoStartNext: false });
  assert.deepEqual(payload({ intervalSec: 32 }, { includeQueue: false }), { intervalSec: 32 });
});

test("late boss polls cannot change a newly saved setting or replace an interval being edited", () => {
  const nodes = { "#boss-auto-interval": { value: "42" }, "#boss-auto-refresh": {}, "#boss-auto-start-next": {} };
  const ui = {
    document: { activeElement: nodes["#boss-auto-interval"] }, $: key => nodes[key],
    state: { auth: { auth: { selfUserId: "1" } }, bossAuto: {} }, getBossAutomationUpdatedAtMs: a => a.updatedAt,
    shouldApplyBossAutomationQueue: () => false, syncBossAutomationActivityToMainLog() {},
    syncBossAutoRefreshLocal() {}, renderBossRunQueue() {}, updateBossAutoStatus() {},
  };
  vm.runInNewContext(extractFunctionSource(appSource, "applyBossAutomationState"), ui);
  const poll = { accountId: "1", updatedAt: 200, autoStartNext: false, enabled: true, intervalSec: 7 };
  ui.applyBossAutomationState(poll);
  assert.equal(ui.applyBossAutomationState({ ...poll, autoStartNext: true, updatedAt: 199 }), null);
  assert.equal(nodes["#boss-auto-start-next"].checked, false);
  assert.equal(nodes["#boss-auto-interval"].value, "42");
  ui.document.activeElement = null;
  ui.applyBossAutomationState({ ...poll, updatedAt: 201, intervalSec: 11 });
  assert.equal(nodes["#boss-auto-interval"].value, "11");
  ui.state.auth.auth.selfUserId = "2";
  ui.applyBossAutomationState({ ...poll, accountId: "2", autoStartNext: true, updatedAt: 170 });
  assert.equal(nodes["#boss-auto-start-next"].checked, true);
});

test("auto-formation search handles an exact number, either spelling of ё, and category", () => {
  const ui = {};
  vm.runInNewContext(extractFunctionSource(appSource, "filterBossParticipants"), ui);
  const items = [{ id: 2, title: "Сизый", categoryId: 1 }, { id: 13, title: "Паленый", categoryId: 2 },
    { id: 21, title: "Бандяк", categoryId: 1 }];
  assert.deepEqual(ui.filterBossParticipants(items, "#2"), [items[0]]);
  assert.deepEqual(ui.filterBossParticipants(items, "ПАЛЁНЫЙ"), [items[1]]);
  assert.deepEqual(ui.filterBossParticipants(items, "Палёный", "1"), []);
  assert.deepEqual(ui.filterBossParticipants(items, "", "1"), [items[0], items[2]]);
});
