"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-parcels-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith("pbot-parcels-")) {
    fs.rmSync(root, { force: true, recursive: true });
  }
});
const { __test } = require("../lib/ui-service");
const { normalizeParcelStatus, normalizeBaulStatus } = require("../lib/loot-containers");
const { createProPrisonFeatureService } = require("../lib/pro-prison-features");
const { readLootHistory, recordLootReceipt } = require("../lib/loot-history");

const ok = data => ({ ok: true, data });
const rewards = [{ type: "tattoo", id: 33, amount: 1, tattooSetName: "Набор" }, { type: "key", id: 42, amount: 5 }];
const baul = (level = 30, props = {}) => ({ active: true, level, maxLevel: 30, pendingRewards: rewards, ...props });
const clothingProgress = { totalOpens: 41, opensSinceClothing: 7, pityOpenings: 20,
  achievementPoints: 8089, unlockedGroupIds: [1, 2, 3], nextGroupUnlockAtPoints: 12500 };
const parcel = (balance = 2) => ({ stewBalance: balance, clothingProgress, progress: { current: 39, step: 50 } });

test("parcel clothing progress is independent from stew progress and local openings", () => {
  const data = normalizeParcelStatus(parcel());
  assert.equal(data.progress.remaining, 11);
  assert.equal(data.clothingProgress.remaining, 13);
  assert.equal(data.clothingProgress.totalOpens, 41);
  assert.equal(data.clothingProgress.unlockedGroups, 3);
  assert.equal(data.clothingProgress.pointsToNextGroup, 4411);
  assert.equal(normalizeParcelStatus({ ...parcel(), poolExhausted: true }).clothingProgress.remaining, null);
  assert.equal(normalizeParcelStatus({ stewBalance: 2 }).clothingProgress, null);
  assert.equal(normalizeParcelStatus({ ...parcel(), clothingProgress: { pityOpenings: 20 } }).clothingProgress.remaining, null);
});

test("current bauls can reach 30 and preview identity follows price, level and contents, not reward order", () => {
  const inspect = props => normalizeBaulStatus({ stats: baul(30, props) }, { soapBalance: 22 });
  const result = inspect({});
  assert.equal(result.isMaxLevel, true);
  assert.equal(result.pending.tattoos[0].setName, "Набор");
  assert.equal(inspect({ maxLevel: 40 }).isMaxLevel, false);
  assert.equal(inspect({ level: 25 }).belowMaxLevel, true);
  assert.equal(inspect({ priceSoap: 24 }).canOpen, false);
  assert.equal(inspect({ priceSoap: -1 }).canOpen, false);
  assert.equal(inspect({ baulId: "unpriced" }).canOpen, false);
  assert.equal(inspect({ pendingRewards: rewards.slice().reverse() }).previewKey, result.previewKey);
  for (const change of [{ maxLevel: 35 }, { priceSoap: 24 }, { level: 25 }, { pendingRewards: rewards.slice(1) }]) {
    assert.notEqual(inspect(change).previewKey, result.previewKey);
  }
});

function mockAccount(id) {
  let balance = 2;
  const stats = baul();
  const posts = [];
  const client = {
    players: { init: async () => ok({ currencies: { soap: 32 } }) },
    parcels: {
      status: async () => ok(parcel(balance)),
      open: async options => {
        assert.equal(options.retryOnRateLimit, false);
        assert.equal(options.retryOnAuth, false);
        posts.push("parcel");
        return ok({ Success: true, StewLeft: --balance, Rewards: { rubles: 10 } });
      },
    },
    bauls: {
      status: async () => ok({ stats }),
      open: async (_, options) => {
        assert.equal(options.retryOnRateLimit, false);
        assert.equal(options.retryOnAuth, false);
        posts.push("baul");
        stats.pendingRewards = [];
        return ok({ success: true, rewards });
      },
    },
  };
  const submit = (kind, expectedPreview, extra = {}) => __test.openLootWithClient({ client, selfUserId: id }, {
    dryRun: false, confirmed: true, expectedAccountId: id, kind, expectedPreview, ...extra,
  });
  return { client, stats, posts, submit, view: () => __test.loadLootContainersWithClient(client) };
}

test("a stale receipt, account switch or busy second tab cannot spend currency", async () => {
  const { submit, view, posts, stats } = mockAccount("33");
  const { baul, parcel } = await view();
  await assert.rejects(submit("baul", baul.previewKey, { expectedAccountId: "32" }), /Аккаунт/);
  assert.equal((await submit("baul", baul.previewKey, { stillAuthorized: async () => false })).opened, false);
  stats.pendingRewards = rewards.slice(1);
  assert.equal((await submit("baul", baul.previewKey)).reason, "preview_changed");
  assert.equal((await submit("parcel", null, { dryRun: true })).reason, "preview");
  assert.equal(posts.length, 0);
  const responses = await Promise.all([submit("parcel", parcel.previewKey), submit("parcel", parcel.previewKey)]);
  assert.equal(responses.filter(r => r.opened).length, 1);
  assert.equal(responses.find(r => r.opened).dashboard.stats.totalOpened, 1);
  const fresh = await view();
  const opened = await submit("baul", fresh.baul.previewKey);
  assert.equal(opened.dashboard.baul.canOpen, false);
  assert.equal(opened.dashboard.history.length, 2);
  assert.deepEqual(posts, ["parcel", "baul"]);
});

test("separate accounts keep separate receipts and a failed balance refresh cannot undo a confirmed action", async () => {
  const { client, submit, view } = mockAccount("34");
  client.bauls.status = async () => { throw new Error("offline"); };
  const preview = await view();
  assert.equal(preview.baul.canOpen, false);
  assert.equal(preview.parcel.canOpen, true);
  const original = client.parcels.status;
  let reads = 0;
  client.parcels.status = async () => {
    if (reads++) throw new Error("offline");
    return original();
  };
  const response = await submit("parcel", preview.parcel.previewKey);
  assert.equal(response.opened, true);
  assert.equal(response.dashboard.history.length, 1);
  assert.equal(response.dashboard.parcel.canOpen, false);
  assert.equal(response.dashboard.selfUserId, "34");
});

test("account counters outlive the 50 displayed receipt slots", async () => {
  const file = path.join(root, "rolling.json");
  const previous = await readLootHistory(file);
  previous.stats.totalOpened = 72;
  previous.stats.withoutWearable = 71;
  previous.stats.withWearable = 1;
  previous.stats.currentDryStreak = 52;
  previous.history = Array(50).fill({ kind: "parcel" });
  await recordLootReceipt(file, previous, { kind: "parcel", openedAt: new Date().toISOString() });
  const next = await readLootHistory(file);
  assert.equal(next.history.length, 50);
  assert.equal(next.stats.totalOpened, 73);
  assert.equal(next.stats.withoutWearable, 72);
  assert.equal(next.stats.maxDryStreak, 53);
});

function baulRunner(testName, props = {}) {
  const stateDir = path.join(root, testName);
  const calls = [];
  let status = baul(25);
  let reply = { opened: false, reason: "preview_changed" };
  const service = createProPrisonFeatureService({
    stateDir,
    getLootContainersDashboard: async () => ({ selfUserId: "44", baul: normalizeBaulStatus(status, { soapBalance: 42 }) }),
    openLootContainer: async options => { calls.push(options); return reply; },
    ...props,
  });
  const enable = (extra = {}) => service.updateBaulAutomation({ enabled: true, allowSoap: true, soapDailyLimit: 20, ...extra });
  return { service, calls, stateDir, enable, setLevel: n => { status = baul(n); }, setReply: v => { reply = v; },
    tick: () => service.runBaulAutomationTick({ dryRun: false }) };
}

test("default automation follows the actual maximum. A stale preview costs zero, a confirmed opening consumes the daily budget", async () => {
  const { enable, setLevel, tick, service, calls, setReply } = baulRunner("max");
  const saved = await enable();
  assert.equal(saved.followMax, true);
  assert.equal((await tick()).action.reason, "min_level");
  assert.equal(calls.length, 0);
  setLevel(30);
  assert.equal((await service.runBaulAutomationTick({})).action.dryRun, true);
  assert.equal(calls.length, 0);
  assert.equal((await tick()).automation.soapSpentToday, 0);
  assert.ok(calls[0].expectedPreview);
  assert.equal(calls[0].allowBelowMax, false);
  setReply({ opened: true });
  assert.equal((await tick()).automation.soapSpentToday, 20);
  assert.equal((await tick()).action.reason, "soap_daily_limit");
  const next = await service.updateBaulAutomation({ expectedVersion: saved.version, soapSpentToday: 0 });
  assert.equal(next.soapSpentToday, 20);
  assert.equal(calls.length, 2);
});

test("explicit thresholds are retained, and a rejected payment does not use up the budget", async () => {
  const { enable, setLevel, tick, calls, setReply } = baulRunner("custom");
  const config = await enable({ minLevel: 28 });
  assert.equal(config.followMax, false);
  assert.equal(config.minLevel, 28);
  assert.equal((await tick()).action.reason, "min_level");
  setLevel(28);
  setReply({ opened: false, result: { success: false } });
  const result = await tick();
  assert.equal(calls[0].allowBelowMax, true);
  assert.equal(result.automation.enabled, false);
  assert.equal(result.automation.soapSpentToday, 0);
});

test("prior max setting follows the new cap. Lower and explicitly saved fixed levels remain valid", async () => {
  for (const level of [23, 25]) {
    const { stateDir, service } = baulRunner("old-" + level);
    fs.mkdirSync(stateDir);
    fs.writeFileSync(path.join(stateDir, "baul-automation-latest.json"), JSON.stringify({ minLevel: level }));
    assert.equal((await service.getBaulAutomation()).followMax, level === 25);
    assert.equal((await service.updateBaulAutomation({ minLevel: 25, followMax: false })).followMax, false);
  }
});
