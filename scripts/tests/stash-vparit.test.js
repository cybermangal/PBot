const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const dashboard = require("../lib/misc-dashboard");

const ok = (data) => ({ ok: true, status: 200, data });

function inventory() {
  return ok({
    collections: [{ prisonid: 1, collections: [
      { id: 7, name: "Большой запас", items: [{ id: 1 }, { id: 2 }] },
      { id: 8, name: "Второй комплект", items: [{ id: 1 }, { id: 2 }] },
      { id: 9, name: "Неполный", items: [{ id: 1 }, { id: 2 }] },
    ] }],
    playerProgress: { data: { 1: {
      7: { items: { 1: 10000, 2: 15000 } },
      8: { items: { 1: 20, 2: 30 } },
      9: { items: { 1: 100, 2: 0 } },
    } } },
  });
}

function fixture({ full = inventory, vparit = async () => ok({ success: true }) } = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../lib/ui-service.js"), "utf8");
  const calls = [];
  const waits = [];
  let snapshots = 0;
  let saved;
  let invalidated = false;
  const context = {
    ...dashboard,
    sleep: async ms => { waits.push(ms); },
    getGamePayload: (response) => response.data,
    path,
    MISC_VPARIT_RESULTS_DIR: "test-sales",
    fs: { mkdir: async () => {}, writeFile: async (_, value) => { saved = JSON.parse(value); } },
    invalidateMiscDashboardCache: () => {
      assert.equal(context.miscVparitRuntime.running, true);
      invalidated = true;
    },
  };
  vm.runInNewContext(source.match(/const VPARIT_RATE_LIMIT_RETRIES = \d+;/)[0], context);
  vm.runInNewContext(source.slice(source.indexOf("const miscVparitRuntime = {"),
    source.indexOf("const damageHistoryRuntime = {")) + "\nglobalThis.miscVparitRuntime = miscVparitRuntime;", context);
  vm.runInNewContext(source.slice(source.indexOf("function isSuccessfulGameResponse("),
    source.indexOf("function normalizeWearableInventoryResponse(")), context);
  vm.runInNewContext(source.slice(source.indexOf("function buildVparitRuntimeView("),
    source.indexOf("function unwrapMiniGamePayload(")), context);
  const client = {
    collection: { full, vparit: async (payload, options) => {
      calls.push({ payload, options });
      return vparit(payload, options);
    } },
    players: { init: async () => ok({
      authority: ++snapshots === 1 ? 100 : 150,
      currencies: { cigarettes: snapshots === 1 ? 200 : 300 },
    }) },
  };
  return { context, calls, waits, run: async () => {
    await context.executeVparitAll(client, 123);
    assert.equal(invalidated, true);
    assert.equal(context.getVparitStatus().running, false);
    return saved;
  } };
}

test("sale status, receipts and the stop action stay on the original account", async () => {
  const f = fixture({ vparit: async () => {
    const { startedAt } = f.context.getVparitStatus("123");
    assert.equal(f.context.stopVparitAll({ startedAt, expectedAccountId: "999" }).stopping, false);
    assert.equal(f.context.getVparitStatus("999").running, false);
    return ok({ success: true });
  } });
  const result = await f.run();
  assert.equal(result.sold, 2);
  assert.equal(result.accountId, "123");
  assert.equal(f.context.getVparitStatus(999).lastResult, null);
  assert.equal(f.context.getVparitStatus(123).lastResult.sold, 2);
  assert.notEqual(f.context.vparitResultPath(123), f.context.vparitResultPath(999));
  assert.throws(() => f.context.vparitResultPath("../123"), /аккаунт/);
  f.context.fs.readFile = async () => JSON.stringify(result);
  f.context.miscVparitRuntime.accountId = null;
  assert.equal(await f.context.loadLastVparitResult("999"), null);
  assert.equal((await f.context.loadLastVparitResult("123")).sold, 2);
});

test("one request per ready collection with spacing between request starts", async () => {
  const f = fixture();
  const result = await f.run();
  assert.deepEqual(f.calls.map(({ payload }) => [payload.userId, payload.prisonId, payload.collectionId]),
    [[123, 1, 7], [123, 1, 8]]);
  assert.ok(f.calls.every(({ options }) => options.throttle === false && options.rateLimitRetries === 2));
  assert.equal(result.planned, 2);
  assert.equal(result.processed, 2);
  assert.equal(result.sold, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.error, null);
  assert.equal(result.rewardsMeasured, true);
  assert.deepEqual(result.rewards, { cigarettes: 100 });
  assert.equal(result.authority, 50);
  assert.equal(f.context.getVparitStatus().remaining, 0);
  assert.equal(f.waits.length, 1);
  assert.ok(f.waits[0] > 0 && f.waits[0] <= 1150);
  assert.equal(result.rewardSource, "balance");
});

test("sale receipts ignore unrelated wallet changes and the pace adapts after throttling", async () => {
  const f = fixture({ vparit: async () => ({ ...ok({ collection: { currencies: { cigarettes: 70 }, authority: 90 } }), rateLimitRetries: 1 }) });
  const result = await f.run();
  assert.equal(result.rewardSource, "receipts");
  assert.deepEqual(result.rewards, { cigarettes: 140 });
  assert.equal(result.authority, 180);
  assert.equal(f.calls[1].options.minRetryDelayMs, 1400);
  assert.equal(result.rateLimitRetries, 2);
});

test("a stale stop does nothing, a matching stop lets the active sale finish and skips the next", async () => {
  const f = fixture({ vparit: async () => {
    assert.equal(f.context.stopVparitAll({ startedAt: "old" }).stopping, false);
    assert.equal(f.context.stopVparitAll(f.context.getVparitStatus()).stopping, true);
    return ok({ success: true });
  } });
  const result = await f.run();
  assert.equal(f.calls.length, 1);
  assert.deepEqual([result.cancelled, result.sold, result.failed], [true, 1, 0]);
  assert.equal(f.context.getVparitStatus().phase, "cancelled");
});

test("a rejected collection is not retried for its remaining copies", async () => {
  const f = fixture({ vparit: async ({ collectionId }) => collectionId === 7
    ? ok({ success: false, message: "Коллекция не собрана" }) : ok({ success: true }) });
  const result = await f.run();
  assert.equal(f.calls.length, 2);
  assert.equal(result.sold, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.failures[0].message, "Коллекция не собрана");
  assert.equal(f.context.getVparitStatus().phase, "failed");
});

for (const status of [401, 403, 429, 503]) {
  test(`HTTP ${status} stops the queue instead of flooding every collection`, async () => {
    const f = fixture({ vparit: async () => ({
      ok: false, status, rateLimitRetries: status === 429 ? 2 : 0, data: { message: "Сервер отклонил запрос" },
    }) });
    const result = await f.run();
    assert.equal(f.calls.length, 1);
    assert.equal(result.planned, 2);
    assert.equal(result.processed, 1);
    assert.equal(result.error, "Сервер отклонил запрос");
    assert.equal(result.rateLimitRetries, status === 429 ? 2 : 0);
    assert.equal(f.context.getVparitStatus().remaining, 1);
  });
}

test("inventory loading failure is reported instead of a successful empty run", async () => {
  const f = fixture({ full: async () => ({ ok: false, status: 503, data: {} }) });
  const result = await f.run();
  assert.equal(f.calls.length, 0);
  assert.match(result.error, /Не удалось загрузить нычки: HTTP 503/);
});

test("empty inventory does not submit a sale", async () => {
  const f = fixture({ full: async () => ok({ collections: [] }) });
  const result = await f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(result.planned, 0);
  assert.equal(result.error, null);
});

test("UI shows collection rejection messages even without a fatal error", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../ui/app.js"), "utf8");
  const nodes = new Map();
  const context = {
    state: {},
    $: (selector) => {
      if (!nodes.has(selector)) nodes.set(selector, { setAttribute() {} });
      return nodes.get(selector);
    },
    renderStatGrid() {}, formatNumber: String, escapeHtml: String, russianPlural: () => "шт.",
    formatCurrencyAmounts: () => "ничего", buildBadge: (label) => label,
  };
  vm.runInNewContext(source.slice(source.indexOf("function renderMiscStashes("),
    source.indexOf("function unwrapMiniGameData(")), context);
  context.renderMiscStashes({}, { lastResult: {
    sold: 1, failed: 1, error: null, failures: [{ message: "Коллекция не собрана" }],
  } });
  const html = nodes.get("#misc-vparit-status").innerHTML;
  assert.match(html, /is-failed/);
  assert.match(html, /Впаривание завершено с ошибками/);
  assert.match(html, /Коллекция не собрана/);
});
