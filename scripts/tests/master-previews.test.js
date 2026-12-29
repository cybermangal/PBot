const assert = require("node:assert/strict");
const test = require("node:test");
const { createApiClient } = require("../lib/api-client");
const { loadMasterPreviews } = require("../lib/prison-dashboard");

const api = (account) => createApiClient({
  baseUrl: "https://pbot.test", minRequestIntervalMs: 0, persistSession: false,
  session: { game: { accessToken: "test-token" }, telegram: { initDataUnsafe: { user: { id: account } } } },
});
const entry = (clicks, masterId = 3) => ({
  success: true, checkpoints: [{ checkpointId: 1, clicksRequired: 20, energyCost: 2 }],
  data: { masterId, progress: { currentCheckpoint: 1, clicksInCheckpoint: clicks } },
});

test("master previews coalesce across panels, isolate accounts and expire after a minute", async (t) => {
  let reads = 0, now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () => Response.json(entry(++reads)));
  const one = await api(11), again = await api(11), other = await api(12);
  const [a, b] = await Promise.all([one.masters.preview(3), again.masters.preview(3)]);
  assert.equal(reads, 1);
  a.data.checkpoints[0].energyCost = 9;
  assert.equal(b.data.checkpoints[0].energyCost, 2);
  assert.equal((await one.masters.preview(3)).data.checkpoints[0].energyCost, 2);
  await other.masters.preview(3);
  assert.equal(reads, 2);
  await one.masters.enter(3);
  assert.equal(reads, 3, "the runner must always read fresh training state");
  now += 60_001;
  await one.masters.preview(3);
  assert.equal(reads, 4);
});

test("purchases and training invalidate the affected master even across client instances", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push([opts.method, new URL(url).pathname]);
    const masterId = Number(new URL(url).pathname.split("/").at(-2));
    return Response.json(opts.method === "GET" ? entry(calls.length, masterId) : { success: true });
  });
  const a = await api(13), b = await api(13);
  await a.masters.preview(3);
  await a.masters.preview(4);
  await b.masters.work(3);
  await a.masters.preview(3);
  await a.masters.preview(4);
  await a.masters.buyItem(3, 5);
  await b.masters.preview(3);
  assert.deepEqual(calls, [
    ["GET", "/api/player/masters/3/enter"], ["GET", "/api/player/masters/4/enter"],
    ["POST", "/api/player/masters/3/work"], ["GET", "/api/player/masters/3/enter"],
    ["POST", "/api/master-items/3/buy/5"], ["GET", "/api/player/masters/3/enter"],
  ]);
});

test("master previews retry rejected reads, invalid responses and never republish a pre-mutation result", async (t) => {
  let reads = 0, release;
  const old = new Promise((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    if (opts.method === "POST") return Response.json({ success: true });
    reads++;
    if (reads === 1) throw new Error("offline");
    if (reads === 2) return Response.json({ success: false });
    if (reads === 3) return old;
    return Response.json(entry(reads));
  });
  const c = await api(14);
  await assert.rejects(c.masters.preview(3), /offline/);
  assert.equal((await c.masters.preview(3)).data.success, false);
  const first = c.masters.preview(3);
  await new Promise((resolve) => setImmediate(resolve));
  await c.masters.work(3);
  await c.masters.preview(3);
  release(Response.json(entry(1)));
  await first;
  assert.equal((await c.masters.preview(3)).data.data.progress.clicksInCheckpoint, 4);
  assert.equal(reads, 4);
});

test("the master dashboard limits pending reads, keeps order and stops adding work on a rate limit", async () => {
  const masters = Array.from({ length: 16 }, (_, i) => ({ id: i + 1 }));
  let waiting = 0, max = 0;
  const training = await loadMasterPreviews({ masters: { preview: async (id) => {
    max = Math.max(max, ++waiting);
    await new Promise((resolve) => setImmediate(resolve));
    waiting--;
    return { ok: true, status: 200, data: entry(id, id) };
  } } }, masters);
  assert.equal(max, 2);
  assert.deepEqual(training.map((e) => e.training.clicksInCheckpoint), masters.map((m) => m.id));
  let attempts = 0;
  await assert.rejects(loadMasterPreviews({ masters: { preview: async () => {
    attempts++;
    return { ok: false, status: 429 };
  } } }, masters), /429/);
  assert.equal(attempts, 2);
});

test("the dashboard refuses a different master's training and the next read retries it", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json(entry(7, ++calls === 1 ? 4 : 3)));
  const c = await api(15);
  await assert.rejects(loadMasterPreviews(c, [{ id: 3 }]), /другого мастера/);
  const [result] = await loadMasterPreviews(c, [{ id: "3" }]);
  assert.equal(result.training.masterId, 3);
  assert.equal(calls, 2);
});
