"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { describeParts, getPrisonPartsWithClient, assemblePrisonPartsWithClient } = require("../lib/prison-parts");

const ok = data => ({ ok: true, data });
const flags = (count, done = false) => ({
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => ["part" + (i + 1) + "Unlocked", i < count])),
  isMobileCollected: done, isEscapeReady: done,
});
const options = { expectedAccountId: "27", kind: "mobile", expectedCost: 1, expectedCurrency: "cigarettes",
  expectedCount: 8, dryRun: false };
async function setup(t, count = 8) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-assembly-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let done = false, calls = 0;
  const collect = async () => { calls++; done = true; return ok({ success: true }); };
  const client = {
    players: { init: async () => ok({ currencies: { cigarettes: 1, soap: 200 } }) },
    mobile: { progress: async () => ok(flags(count, done)), escapeProgress: async () => ok(flags(count, done)),
      collect, escapeCollect: collect },
  };
  return { client, calls: () => calls,
    run: change => assemblePrisonPartsWithClient(client, 27, { ...options, ...change }, dir) };
}

test("eight fixed zone positions, different requirements and no paid escape shortcut", () => {
  const mobile = describeParts("mobile", ok(flags(2)));
  assert.equal(mobile.count, 2);
  assert.deepEqual(mobile.parts.map(p => p.prisonId), [1, 4, 5, 7, 8, 10, 11, 13]);
  assert.deepEqual(mobile.parts.map(p => p.runs), [4, 6, 6, 5, 7, 6, 10, 10]);
  assert.deepEqual(mobile.price, { currency: "soap", amount: 200 });
  const escape = describeParts("escape", ok({ data: flags(1) }));
  assert.deepEqual(escape.parts.map(p => p.runs), [3, 3, 4, 8, 6, 14, 7, 10]);
  assert.equal(escape.price, null);
  assert.equal(describeParts("mobile", ok({ ...flags(1), part7Unlocked: null })), null);
  assert.equal(describeParts("escape", ok({ isEscapeReady: true })).done, true);
  assert.equal(describeParts("mobile", ok({ success: false, ...flags(8) })), null);
});

test("incomplete or unavailable parts never turn into a paid shortcut", async t => {
  const { client, calls, run } = await setup(t, 6);
  await assert.rejects(run(), /Изменился комплект/);
  await assert.rejects(run({ kind: "escape" }), /Сначала/);
  await assert.rejects(run({ expectedAccountId: 99 }), /аккаунт/);
  await assert.rejects(run({ kind: "not-an-action" }), /Неизвестный/);
  client.mobile.progress = async () => { throw new Error("offline"); };
  const result = await getPrisonPartsWithClient(client);
  assert.equal(result.mobile, null);
  assert.equal(result.escape.count, 6);
  assert.equal(calls(), 0);
});

test("only explicit current price, count and sufficient balance authorize early mobile", async t => {
  const { client, calls, run } = await setup(t, 2);
  const agree = { expectedCost: 200, expectedCurrency: "soap", expectedCount: 2 };
  assert.equal((await run({ ...agree, dryRun: undefined })).allowed, true);
  await assert.rejects(run({ ...agree, expectedCount: 3 }), /Изменился/);
  await assert.rejects(run({ ...agree, expectedCost: 1 }), /Изменился/);
  const init = client.players.init;
  client.players.init = async () => ok({ currencies: { soap: 199 } });
  await assert.rejects(run(agree), /Не хватает/);
  assert.equal(calls(), 0);
  client.players.init = init;
  assert.equal((await run(agree)).group.done, true);
  assert.equal(calls(), 1);
});

test("two tabs finishing the same set only submit once", async t => {
  const { run, calls } = await setup(t);
  const results = await Promise.all([run({ kind: "escape" }), run({ kind: "escape" })]);
  assert.equal(calls(), 1);
  assert.equal(results.filter(r => r.applied).length, 1);
  assert.ok(results.every(r => r.group.done));
});

test("the full mobile can only cost one cigarette and an unconfirmed POST is never retried", async t => {
  const { run, client } = await setup(t);
  await assert.rejects(run({ expectedCurrency: "soap", expectedCost: 200 }), /Изменился/);
  let attempts = 0;
  client.mobile.collect = async () => { attempts++; return ok({}); };
  await assert.rejects(run(), /не подтвердила/);
  assert.equal(attempts, 1);
});
