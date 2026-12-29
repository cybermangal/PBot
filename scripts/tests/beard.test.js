const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { normalizeBeard, applyBeardAction } = require("../lib/beard");
const { createApiClient } = require("../lib/api-client");

const then = "2024-02-29T21:59:30.123Z";
const confirmation = {
  action: "shave", dryRun: false, expectedAccountId: "123", expectedStartedAt: then, expectedPhase: 5,
};

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-beard-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const profile = { success: true, beardStartTime: then, beardPhase: 5, initData: "private" };
  const writes = [];
  const ok = () => ({ ok: true, data: { success: true } });
  const client = {
    players: { init: async () => ({ ok: true, data: { ...profile } }) },
    beard: {
      shave: async () => { writes.push("shave"); profile.beardPhase = 0; profile.beardStartTime = null; return ok(); },
      start: async () => { writes.push("start"); profile.beardStartTime = new Date().toISOString(); return ok(); },
      update: async () => { writes.push("update"); profile.beardPhase = 1; return ok(); },
    },
  };
  return { client, profile, writes, act: (options = {}) => applyBeardAction(client, "123", { ...confirmation, ...options }, dir) };
}

test("elapsed time counts full 24-hour days from the game timestamp, not calendar days or phases", () => {
  const input = { beardPhase: 5, beardStartTime: "2024-02-29T21:59:30.123457Z" };
  const start = Date.parse(then);
  assert.deepEqual(normalizeBeard(input, start + 86_399_999), {
    phase: 5, startedAt: then, days: 0, canShave: true, canStart: false,
  });
  assert.equal(normalizeBeard(input, start + 86_400_000).days, 1);
  assert.equal(normalizeBeard(input, start + 86_400_000 * 60).days, 60);
  assert.equal(normalizeBeard({ beardStartTime: "2024-03-01T00:59:30.123+03:00" }, start).startedAt, then);
  assert.equal(normalizeBeard({ beardStartTime: then.slice(0, -1) }, start).startedAt, then);
});

test("unknown start time is distinct from a new beard, and partial profiles cannot be shaved", () => {
  assert.equal(normalizeBeard({}), null);
  assert.equal(normalizeBeard({ beardStartTime: then, beardPhase: false }).canShave, false);
  for (const beardStartTime of [undefined, "yesterday", 0, "2099-12-01T00:00:00Z"]) {
    assert.equal(normalizeBeard({ beardStartTime, beardPhase: 0 }).canStart, false);
    assert.equal(normalizeBeard({ beardStartTime, beardPhase: 5 }).days, null);
    assert.equal(normalizeBeard({ beardStartTime, beardPhase: 5 }).canShave, false);
  }
  assert.equal(normalizeBeard({ beardPhase: 0, beardStartTime: null }).canStart, true);
});

test("dry run by default, invalid account or action and stale confirmations perform no mutations", async t => {
  const { act, writes, profile } = await fixture(t);
  const preview = await act({ dryRun: undefined });
  assert.equal(preview.allowed, true);
  assert.equal(preview.applied, false);
  assert.doesNotMatch(JSON.stringify(preview), /initData|private/);
  await assert.rejects(act({ expectedAccountId: "124" }), /Аккаунт/);
  await assert.rejects(act({ action: "constructor" }), /Неизвестное/);
  for (const edit of [{ expectedStartedAt: null }, { expectedPhase: 2 }, { expectedPhase: undefined }, { action: "start" }]) {
    assert.equal((await act(edit)).allowed, false);
  }
  profile.beardPhase = 0;
  assert.equal((await act({ expectedPhase: 0 })).allowed, false);
  profile.beardPhase = 5;
  profile.beardStartTime = new Date().toISOString();
  assert.equal((await act()).allowed, false);
  assert.deepEqual(writes, []);
});

test("a double confirmation resets growth once, then starts only if explicitly empty", async t => {
  const { act, writes } = await fixture(t);
  const results = await Promise.all([act(), act()]);
  assert.equal(results.filter(r => r.applied).length, 1);
  assert.deepEqual(writes, ["shave", "start"]);
  for (const { beard } of results) {
    assert.equal(beard.phase, 0);
    assert.equal(beard.days, 0);
    assert.equal(beard.canShave, false);
  }
});

test("server starts growth itself, a fresh time does not trigger a redundant start", async t => {
  const { act, writes, client, profile } = await fixture(t);
  client.beard.shave = async () => {
    writes.push("shave");
    profile.beardPhase = 0;
    profile.beardStartTime = new Date().toISOString();
    return { ok: true, data: { success: true } };
  };
  const result = await act();
  assert.equal(result.applied, true);
  assert.deepEqual(writes, ["shave"]);
  const updated = await act({ action: "update", expectedStartedAt: result.beard.startedAt, expectedPhase: 0 });
  assert.equal(updated.beard.phase, 1);
  assert.deepEqual(writes, ["shave", "update"]);
});

test("unconfirmed, unchanged and incomplete results are never replayed or shown as successful", async t => {
  const { act, writes, client, profile } = await fixture(t);
  for (const data of [null, {}, { success: false }, { success: true }]) {
    client.beard.shave = async () => { writes.push("shave"); return { ok: true, data }; };
    await assert.rejects(act(), /Игра/);
  }
  client.beard.shave = async () => { writes.push("shave"); throw new Error("sensitive"); };
  await assert.rejects(act(), /Ответ игры/);
  client.beard.shave = async () => {
    writes.push("shave");
    profile.beardPhase = 0;
    delete profile.beardStartTime;
    return { ok: true, data: { success: true } };
  };
  await assert.rejects(act(), /новую дату/);
  assert.deepEqual(writes, Array(6).fill("shave"));
});

test("game beard endpoints use the correct bodies and never retry rate limits", async t => {
  const requests = [];
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, opts) => {
    requests.push([opts.method, new URL(url).pathname, opts.body ?? null]);
    return new Response('{"success":false}', { status: 429, headers: { "content-type": "application/json", "retry-after": "0" } });
  };
  const client = await createApiClient({
    baseUrl: "https://pbot.test", persistSession: false, minRequestIntervalMs: 0,
    session: { game: { accessToken: "test-token" } },
  });
  for (const method of ["start", "update", "shave"]) assert.equal((await client.beard[method]()).status, 429);
  assert.deepEqual(requests, [
    ["POST", "/api/beard/start", null], ["POST", "/api/beard/update", null], ["POST", "/api/beard/shave", "{}"],
  ]);
});
