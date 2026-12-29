const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-boss-isolation-"));
process.env.PBOT_DATA_ROOT = root;
process.env.PBOT_INSTANCE_PORT = "4311";
const { ARTIFACTS_DIR } = require("../lib/pbot");
const { getMoscowDateKey } = require("../lib/automation-state");
const service = require("../lib/ui-service");
test.after(() => fs.rmSync(root, { force: true, recursive: true }));

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}
function session(file, id) {
  return write(path.join(ARTIFACTS_DIR, file), {
    frameUrl: "https://pbot.test", telegram: { initDataUnsafe: { user: { id } } }, game: { accessToken: "test-token" },
  });
}
function queue(id, bossId) {
  return write(path.join(ARTIFACTS_DIR, "accounts", String(id), "boss-automation-latest.json"), {
    enabled: false, autoStartNext: false, queueDate: getMoscowDateKey(), queueRevision: 10,
    queue: [{ bossId, mode: "pacansky", comboMode: "pacansky", queueItemId: "test-item" }],
  });
}
const snapshot = () => Response.json({ success: true, playerStats: { dailyBossBattleLimit: 5 } });

test("fast boss dashboard reconciles only the queue of the requested session", async (t) => {
  session("session-latest.json", 11);
  const primary = queue(11, 3);
  const original = fs.readFileSync(primary, "utf8");
  const otherSession = session("other.json", 12);
  const other = queue(12, 2);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push([opts.method, new URL(url).pathname]);
    return snapshot();
  });
  const result = await service.getBossDashboard({ fast: true }, otherSession);
  assert.equal(result.automation.accountId, "12");
  assert.equal(result.automation.queue[0].bossId, 2);
  assert.ok(!result.automation.queue[0].comboMode);
  assert.equal(JSON.parse(fs.readFileSync(other)).queueRevision, 11);
  assert.equal(fs.readFileSync(primary, "utf8"), original);
  assert.equal((await service.getBossAutomationState()).accountId, "11");
  assert.equal((await service.runBossAutomationTick({}, otherSession)).automation.accountId, "12");
  assert.deepEqual(calls, [["GET", "/api/boss/bootstrap"]]);
});

test("a delayed boss catalog cannot change the active account after a switch", async (t) => {
  const active = session("session-latest.json", 13);
  const first = queue(13, 2), second = queue(14, 3);
  t.mock.method(globalThis, "fetch", async () => {
    session("session-latest.json", 14);
    return snapshot();
  });
  await assert.rejects(service.getBossDashboard({ fast: true }, active), { code: "AUTH_SESSION_CHANGED" });
  assert.equal((await service.getBossAutomationState()).accountId, "14");
  for (const file of [first, second]) assert.equal(JSON.parse(fs.readFileSync(file)).queueRevision, 10);
});

test("a stale boss queue edit, start and tick are stopped before game requests", async (t) => {
  const file = session("selected.json", 15);
  const stored = queue(15, 2);
  const original = fs.readFileSync(stored, "utf8");
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  for (const operation of [service.updateBossAutomation, service.startNextBossFromAutomationQueue, service.runBossAutomationTick,
    service.getBossState, service.startBoss, service.hitBoss, service.loopBoss, service.surrenderBoss, service.spendVpiDamage,
    service.buyBossKey, service.buyBossWeapon, service.probeBossKeyPrices]) {
    await assert.rejects(operation({ expectedAccountId: "14", queue: [] }, file), { code: "AUTH_SESSION_CHANGED" });
  }
  await assert.rejects(service.useBossWeaponBatch({ expectedAccountId: 14, weapon: "knife", count: 1 }, file), { code: "AUTH_SESSION_CHANGED" });
  await assert.rejects(service.restoreBossMeleeCooldown({ expectedAccountId: 14, weapon: "kneeEar" }, file), { code: "AUTH_SESSION_CHANGED" });
  await assert.rejects(service.openVorkutaBox(file, "14"), { code: "AUTH_SESSION_CHANGED" });
  for (const action of [service.runBagsAction, service.updateZarubaAutomation, service.runZarubaAction, service.runZarubaAutomationTick]) {
    await assert.rejects(action({ expectedAccountId: "14", dryRun: false, confirmed: true }, file), { code: "AUTH_SESSION_CHANGED" });
  }
  assert.equal(network.mock.callCount(), 0);
  assert.equal(fs.readFileSync(stored, "utf8"), original);
});

test("manual queue launch rejects changed heads and disabled automatic continuations before game calls", async (t) => {
  const file = session("launch.json", 16);
  queue(16, 2);
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  for (const requestedHead of [{ bossId: 3, revision: 10 }, { bossId: 2, revision: 9 }, { bossId: 2, queueItemId: "replaced", revision: 10 }]) {
    const result = await service.startNextBossFromAutomationQueue({ requestedHead }, file);
    assert.equal(result.reason, "queue_head_changed");
    assert.equal(result.started, false);
    assert.equal(result.automation.queue[0].bossId, 2);
  }
  for (const options of [{ automatic: true }, { chainDepth: 1 }]) {
    const result = await service.startNextBossFromAutomationQueue(options, file);
    assert.equal(result.reason, "auto_start_disabled");
  }
  assert.equal(network.mock.callCount(), 0);
});

test("a manual next request never auto-hits an already running solo fight", async (t) => {
  const file = session("solo.json", 17);
  queue(17, 2);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const path = new URL(url).pathname;
    calls.push([path, opts.method]);
    if (path.endsWith("check-session")) return Response.json({ success: true, hasSession: true,
      session: { bossId: 2, mode: "odin", sessionId: "solo", currentHp: 1200, maxHp: 2000, isCompleted: false } });
    return Response.json({ success: true, items: [] });
  });
  const result = await service.startNextBossFromAutomationQueue({ requestedHead: { bossId: 2, revision: 10 } }, file);
  assert.equal(result.reason, "active_session");
  assert.ok(calls.length);
  assert.ok(calls.every(([, method]) => method === "GET"));
  assert.equal(result.automation.queue.length, 1);
});
