const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createFriendDiscovery } = require("../lib/friend-discovery");
const { collectPlayerDirectory, normalizeDirectorySources, saveObservations } = require("../lib/player-directory");

const ok = data => ({ ok: true, status: 200, data });
const configure = { enabled: true, intervalMinutes: 45 };
async function file(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-discovery-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, "test.json");
}

test("the auto scan visits all sources once, excludes self, combines new IDs and never touches known records", async t => {
  const filePath = await file(t);
  const old = await saveObservations([{ source: "historical-archive", at: "2020-04-04T00:00:00Z",
    player: { userId: 1, nickname: "Keep", talentsCount: 0 } }], filePath);
  const requests = [];
  let contacts = 0;
  const api = {
    friends: {
      top100: () => ok([{ userId: 1, nickname: "Overwrite" }, { userId: "002", authority: 500 }, { userId: 30 }]),
      list: () => ok([3, 17]),
      profiles: page => ok(page ? [] : [{ userId: 2, nickname: "Added" }, { userId: 3 }]),
      requests: ({ page }) => {
        requests.push(page);
        return ok(page ? [] : [{ userId: 4, isIncoming: true, weaponDamage: { knife: 77 } },
          { userId: 5, isIncoming: false, talentsCount: 999 }]);
      },
      sendRequest: () => contacts++, acceptRequest: () => contacts++, achievementSummary: () => contacts++,
    },
    weekly: {
      top: () => ok({ top: [{ userId: 6 }] }),
      achievements: () => ok({ top: [{ userId: 7 }] }),
      overview: () => ok({ jackpot: { userId: 8 } }),
    },
    bosses: { bootstrap: () => ok({ lastKillers: { 7: { userId: 9 } } }) },
    prisons: { topsAll: () => ok({ tops: [] }) },
    guild: { status: () => ok({ members: [{ userId: 10 }] }) },
    shodnyak: { top: () => ok({ entries: [{ guildId: 110 }] }) },
    pobeg: { top: () => ok({ top: [{ userId: 11 }] }) },
    get: path => ok(({
      "/api/lets-cook/candidates": { candidates: [{ userId: 12 }] },
      "/api/lets-cook/top": { top: [{ userId: 13 }] },
      "/api/guild/recruitment/list": [{ guildId: 100 }],
      "/api/guild/100/members": [{ userId: 14 }],
      "/api/guild/110/members": [{ userId: 15 }],
      "/api/masters/1/top": { userId: 16 },
    })[path]),
  };
  const options = { selfUserId: "30", sources: "all", newOnly: true, enrichLimit: 100, guildOffset: 0 };
  const first = await collectPlayerDirectory(api, options, filePath);
  for (const source of normalizeDirectorySources("all")) assert.equal(first.statuses[source]?.ok, true, source);
  assert.deepEqual(first.changes, { added: 16, unchanged: 1, updated: 0 });
  assert.deepEqual(first.directory.players[17].sources, ["friend-list"]);
  assert.deepEqual(first.directory.players[1], old.players[1]);
  assert.deepEqual(first.directory.players[2].sources, ["authority-top", "friend-profiles"]);
  assert.equal(first.directory.players[2].nickname, "Added");
  assert.equal(first.directory.players[2].authority, 500);
  assert.equal(first.directory.players[5].talentPointsTotal, 999);
  assert.equal(first.directory.players[30], undefined);
  assert.deepEqual(requests, [0, 1]);
  const stat = await fs.stat(filePath, { bigint: true });
  const second = await collectPlayerDirectory(api, options, filePath);
  assert.equal(contacts, 0);
  assert.deepEqual(second.changes, { added: 0, unchanged: 17, updated: 0 });
  assert.deepEqual(second.directory, first.directory);
  assert.equal((await fs.stat(filePath, { bigint: true })).mtimeNs, stat.mtimeNs);
  assert.doesNotMatch(JSON.stringify(second.directory), /weaponDamage|isIncoming|isFriend|Overwrite/);
});

test("overlapping appends use the latest disk state and save each ID exactly once", async t => {
  const filePath = await file(t);
  const api = { weekly: { top: async () => ok({ top: [{ userId: 12 }, { userId: "012" }, { userId: 13 }] }) } };
  const scan = () => collectPlayerDirectory(api, { sources: ["weekly-damage"], newOnly: true }, filePath);
  const results = await Promise.all([scan(), scan()]);
  assert.deepEqual(results.map(x => x.changes.added).sort(), [0, 2]);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(filePath)).players), ["12", "13"]);
});

test("unavailable lists don't lose healthy results, guild rotation continues even when every member is known", async t => {
  const filePath = await file(t);
  const guilds = [];
  const api = {
    friends: { requests: () => ({ status: 503 }) },
    get: endpoint => {
      if (endpoint.endsWith("/list")) return ok(Array.from({ length: 10 }, (_, n) => ({ guildId: n + 1 })));
      const guildId = +endpoint.split("/")[3];
      guilds.push(guildId);
      return ok([{ userId: 2 }]);
    },
  };
  for (const offset of [0, 5]) {
    const result = await collectPlayerDirectory(api, { sources: ["incoming-requests", "outgoing-requests", "guild-members"],
      newOnly: true, guildOffset: offset }, filePath);
    assert.equal(result.statuses["incoming-requests"].ok, false);
    assert.equal(result.statuses["outgoing-requests"].ok, false);
    assert.equal(result.statuses["guild-members"].ok, true);
    assert.equal(result.changes.added, offset ? 0 : 1);
  }
  assert.deepEqual(guilds, [1,2,3,4,5,6,7,8,9,10]);
});

test("the per-account schedule defaults off, persists the next due time and never catches up with repeated scans", async t => {
  const filePath = await file(t);
  let time = Date.now();
  const calls = [];
  const create = () => createFriendDiscovery({ filePath, now: () => time, collect: async options => {
    calls.push(options);
    return { changes: { added: 9, unchanged: 200 }, statuses: { "weekly-damage": { ok: true }, "pobeg-top": { ok: false } } };
  } });
  const service = create();
  await service.tick();
  assert.equal((await service.status()).enabled, false);
  assert.equal(calls.length, 0);
  for (const intervalMinutes of [0, -5, 5.2, "30", 10081]) {
    await assert.rejects(service.update({ enabled: true, intervalMinutes }));
  }
  const settings = await service.update({ ...configure, expectedVersion: 0, autoInvite: true, token: "secret" });
  assert.equal(settings.version, 1);
  assert.equal(settings.autoInvite, undefined);
  assert.equal(settings.token, undefined);
  await assert.rejects(service.update({ ...configure, expectedVersion: 0 }), /другой|изменились/);
  await Promise.all([service.tick(), service.tick()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].newOnly, true);
  assert.equal(calls[0].enrichLimit, 0);
  assert.equal(calls[0].sources, "all");
  const saved = await service.status();
  assert.equal(saved.version, 1);
  assert.equal(saved.added, 9);
  assert.equal(saved.known, 200);
  assert.deepEqual(saved.unavailable, ["pobeg-top"]);
  const resumed = create();
  time += 44 * 60_000;
  await resumed.tick();
  assert.equal(calls.length, 1);
  time += 24 * 60 * 60_000;
  await resumed.tick();
  await resumed.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].guildOffset, 5);
  const settingsB = await createFriendDiscovery({ filePath: await file(t) }).status();
  assert.equal(settingsB.enabled, false);
  assert.equal(settingsB.lastRunAt, null);
});

test("disabling a running scan takes effect immediately, late completion cannot switch it back on", async t => {
  let started, finish;
  const ready = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const service = createFriendDiscovery({ filePath: await file(t), collect: async ({ isCancelled }) => {
    started(isCancelled);
    await pending;
    return { changes: { added: 3, unchanged: 2 }, statuses: {} };
  } });
  await service.update(configure);
  const tick = service.tick();
  const cancelled = await ready;
  assert.equal(cancelled(), false);
  assert.equal((await service.status()).running, true);
  await service.update({ ...configure, enabled: false });
  assert.equal(cancelled(), true);
  finish();
  await tick;
  const result = await service.status();
  assert.equal(result.enabled, false);
  assert.equal(result.nextRunAt, null);
  assert.equal(result.running, false);
  assert.equal(result.added, 3);
});

test("HTTP 429 flushes only new IDs, stops immediately and honors a longer Retry-After", async t => {
  const filePath = await file(t);
  let time = Date.now(), calls = 0;
  const api = { friends: {
    profiles: page => {
      calls++;
      return page ? { status: 429, headers: { "retry-after": "1200" } } : ok([{ userId: 17 }]);
    },
    requests: () => { throw new Error("should not run"); },
  } };
  const service = createFriendDiscovery({ filePath: await file(t), now: () => time, collect: options =>
    collectPlayerDirectory(api, { ...options, sources: ["friend-profiles", "incoming-requests"] }, filePath) });
  await service.update({ enabled: true, intervalMinutes: 5 });
  await service.tick();
  assert.equal(calls, 2);
  const result = await service.status();
  assert.equal(result.added, 1);
  assert.match(result.lastError, /429/);
  assert.equal(Date.parse(result.nextRunAt), time + 1200_000);
  time += 600_000;
  await service.tick();
  assert.equal(calls, 2);
  assert.equal(JSON.parse(await fs.readFile(filePath)).players[17].userId, "17");
});
