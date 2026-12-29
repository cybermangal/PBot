const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  SUPPORTERS_CACHE_TTL_MS,
  createSupportersDirectory,
  normalizeSupportersDirectory,
  supporterNames,
  profileNickname,
} = require("../lib/supporters-directory");

function response(payload, options = {}) {
  return {
    ok: options.status ? options.status >= 200 && options.status < 300 : true,
    status: options.status || 200,
    headers: { get: (name) => name.toLowerCase() === "etag" ? options.etag || null : null },
    text: async () => JSON.stringify(payload),
  };
}

async function temporaryCache(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-supporters-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return path.join(directory, "supporters-cache.json");
}

test("missing cache downloads and stores the public directory", async (t) => {
  const cachePath = await temporaryCache(t);
  let calls = 0;
  const store = createSupportersDirectory({
    cachePath,
    now: () => Date.parse("2026-08-23T12:00:00.000Z"),
    fetchImpl: async () => {
      calls += 1;
      return response({
        version: 1,
        updatedAt: "2026-08-23T11:00:00.000Z",
        sponsors: [{ userId: "8100000000000002", tier: "blatnoy" }],
      }, { etag: "directory-v1" });
    },
  });

  const directory = await store.getDirectory();
  const cached = JSON.parse(await fs.readFile(cachePath, "utf8"));
  assert.equal(calls, 1);
  assert.deepEqual(directory.sponsors, [{ userId: "8100000000000002", tier: "blatnoy" }]);
  assert.equal(cached.etag, "directory-v1");
  assert.equal(cached.fetchedAt, "2026-08-23T12:00:00.000Z");
});

test("fresh cache avoids the network until twelve hours have passed", async (t) => {
  const cachePath = await temporaryCache(t);
  const initialTime = Date.parse("2026-08-23T00:00:00.000Z");
  await fs.writeFile(cachePath, JSON.stringify({
    version: 1,
    sourceUrl: "test",
    fetchedAt: new Date(initialTime).toISOString(),
    etag: null,
    payload: { version: 1, updatedAt: null, sponsors: [{ userId: "10", tier: "patsan" }] },
  }));
  let now = initialTime + SUPPORTERS_CACHE_TTL_MS - 1;
  let calls = 0;
  const store = createSupportersDirectory({
    cachePath,
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return response({ version: 1, sponsors: [{ userId: "20", tier: "authority" }] });
    },
  });

  assert.deepEqual((await store.getDirectory()).sponsors, [{ userId: "10", tier: "patsan" }]);
  assert.equal(calls, 0);
  now = initialTime + SUPPORTERS_CACHE_TTL_MS;
  assert.deepEqual((await store.getDirectory()).sponsors, [{ userId: "20", tier: "authority" }]);
  assert.equal(calls, 1);
});

test("forced startup refresh revalidates even a fresh cache", async (t) => {
  const cachePath = await temporaryCache(t);
  const now = Date.parse("2026-08-23T12:00:00.000Z");
  await fs.writeFile(cachePath, JSON.stringify({
    version: 1,
    fetchedAt: new Date(now).toISOString(),
    etag: "directory-v1",
    payload: { version: 1, sponsors: [{ userId: "10", tier: "patsan" }] },
  }));
  let calls = 0;
  const store = createSupportersDirectory({
    cachePath,
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return response({ version: 1, sponsors: [{ userId: "20", tier: "authority" }] });
    },
  });

  assert.deepEqual(
    (await store.getDirectory({ forceRefresh: true })).sponsors,
    [{ userId: "20", tier: "authority" }],
  );
  assert.equal(calls, 1);
});

test("failed refresh falls back to stale cache", async (t) => {
  const cachePath = await temporaryCache(t);
  await fs.writeFile(cachePath, JSON.stringify({
    version: 1,
    fetchedAt: "2026-08-22T00:00:00.000Z",
    payload: { version: 1, sponsors: [{ userId: "8100000000000003", tier: "patsan" }] },
  }));
  const store = createSupportersDirectory({
    cachePath,
    now: () => Date.parse("2026-08-23T00:00:00.000Z"),
    fetchImpl: async () => { throw new Error("offline"); },
  });
  assert.deepEqual((await store.getDirectory()).sponsors, [{ userId: "8100000000000003", tier: "patsan" }]);
});

test("public schema keeps unique numeric IDs and canonical tiers only", () => {
  assert.deepEqual(normalizeSupportersDirectory({
    version: 1,
    sponsors: [
      { userId: "1", tier: "authority", nickname: "ignored" },
      { userId: "1", tier: "patsan" },
      { userId: "bad", tier: "blatnoy" },
      { userId: "2", tier: "unknown" },
    ],
  }).sponsors, [{ userId: "1", tier: "authority" }]);
  assert.throws(() => normalizeSupportersDirectory([]), /Invalid supporters directory/);
});

test("directory errors distinguish a saved directory from an empty response", async (t) => {
  const cachePath = await temporaryCache(t);
  let live = false;
  const store = createSupportersDirectory({
    cachePath,
    fetchImpl: async () => {
      if (!live) throw new Error("offline");
      return response({ sponsors: [{ userId: "1", tier: "authority" }] }, { etag: "v1" });
    },
  });
  assert.equal((await store.getDirectory()).unavailable, true);
  live = true;
  const fresh = await store.getDirectory();
  live = false;
  const saved = await store.getDirectory({ forceRefresh: true });
  assert.equal(saved.stale, true);
  assert.deepEqual(saved.sponsors, fresh.sponsors);
});

test("profile names only come from successful game replies", () => {
  assert.equal(profileNickname({ ok: true, data: { player: { nickname: "  Ёж  " } } }), "Ёж");
  assert.equal(profileNickname({ ok: true, data: { success: false, name: "LoginError" } }), null);
  assert.equal(profileNickname({ ok: false, name: "ServiceUnavailable", nickname: "Error" }), null);
  assert.equal(profileNickname({ data: { profile: { nick: "Остап" } } }), "Остап");
  assert.equal(profileNickname({ data: { nickname: {} } }), null);
});

test("display names survive restart without extending TTL or keeping accounts and removed IDs", async t => {
  const file = await temporaryCache(t);
  const now = 1_798_000_000_000;
  const both = [{ userId: "3" }, { userId: "7" }];
  const values = new Map([
    ["3", { nickname: "Зверь", at: now - 20, privateValue: "ignored" }],
    ["7", { nickname: "Ушёл", at: now }],
    ["8", { nickname: "Не из списка", at: now }],
  ]);
  await supporterNames(both, values, { file, now });
  const result = await supporterNames(both.slice(0, 1), new Map(), { file, now: now + 5000 });
  assert.deepEqual(result, { "3": { nickname: "Зверь", at: now - 20 } });
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), result);
  await supporterNames(both, new Map([["3", { nickname: "Волк", at: now + 9000 }]]), { file, now: now + 9000 });
  const changed = await supporterNames(both, new Map(), { file, now: now + 10000 });
  assert.equal(changed["3"].nickname, "Волк");
  assert.deepEqual(await supporterNames(both, new Map(), { file, now: now + 9000 + 7 * 86400000 }), {});
});
