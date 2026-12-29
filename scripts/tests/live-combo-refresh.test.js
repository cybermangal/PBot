const assert = require("node:assert/strict");
const test = require("node:test");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");

// Exercise both live and cached paths without touching a running panel.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-combo-test-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const seed = require("../data/boss-catalog-seed.json");
const { buildBossCatalog, __test: catalog } = require("../lib/boss-catalog");
const { buildBossQueueView } = require("../lib/boss-runner");
const { matchComboDirectoryToQueue } = require("../lib/combo-directory");
const { __test: service } = require("../lib/ui-service");

const row = (view, id) => view.bosses.find((boss) => Number(boss.id) === id);
const ok = (data) => ({ ok: true, status: 200, data: { success: true, ...data } });
const blocked = { ok: false, status: 409, data: { success: false } };
const pattern = ["poison", "knife", "kneeEar"];
const sample = { bossId: 60, comboMode: "pacansky", sequence: pattern };
const directory = { mskDate: service.getMoscowDateKey(), combos: [sample] };
const rule = { length: 3, allowedSet: "all", items: { tattoos: [{ id: 123, type: "tattoo" }] } };
const java = { id: 60, comboModeKeys: ["pacansky"], combos: { pacansky: rule } };

test("a category moves Шайба combos to one new Ява mode while arrivals and other categories are blocked", async () => {
  const calls = [];
  const client = {
    bosses: {
      bootstrap: async () => ok({ playerStats: { dailyBossBattleLimit: 5 } }),
      list: async (id) => {
        calls.push(id);
        if (id !== 1) return blocked;
        return ok({ bosses: seed.bosses.filter((boss) => boss.categoryId === id).map((boss) => ({
          boss,
          combos: boss.id === 5 ? {} : boss.id === 60 ? java.combos : boss.combos,
        })) });
      },
      arrivals: async () => blocked,
    },
  };
  const full = await buildBossCatalog(client);
  assert.equal(full.account.catalogSource, "mixed");
  assert.deepEqual(Object.keys(full.categoryCheckedAt), ["1"]);
  const fast = await buildBossCatalog(client, { fast: true });
  assert.deepEqual(calls, [1, 2, 3, 4]);
  for (const result of [full, fast]) {
    const queue = buildBossQueueView(result);
    assert.deepEqual(row(queue, 5).availableComboModes, []);
    assert.deepEqual(row(queue, 5).comboRules, {});
    assert.equal(row(result, 5).modes.every((mode) => !mode.combo), true);
    assert.deepEqual(row(queue, 60).availableComboModes, ["pacansky"]);
    assert.deepEqual(row(queue, 60).comboRules, { pacansky: { length: 3, allowedSet: "all" } });
    assert.equal(row(queue, 12).availableComboModes.length, 3);
    const rewards = service.buildBossRewardComboModes(row(result, 60));
    assert.deepEqual(rewards.map((mode) => mode.key), ["pacansky"]);
    assert.equal(rewards[0].items[0].id, 123);
    const raw = { combos: [sample, { ...sample, bossId: 5 }, { ...sample, bossId: 9999 },
      { ...sample, comboMode: "blotnoy" }, { ...sample, sequence: ["gunshot"] }] };
    assert.deepEqual(matchComboDirectoryToQueue(raw, result, { complete: true }).combos, [sample]);
    assert.deepEqual(matchComboDirectoryToQueue(raw, queue, { complete: true }).combos, [sample]);
    assert.equal(raw.combos.length, 5);
  }
  assert.equal(full.bosses.length, seed.bosses.length);
  assert.equal(fast.bosses.length, seed.bosses.length);
});

test("incomplete or older snapshots cannot resurrect removed modes and rewards", () => {
  const old = [{ key: "pacansky", combo: rule }, { key: "blotnoy", combo: rule }];
  assert.deepEqual(catalog.resolveFallbackComboLookup({ combos: {} }, old), {});
  assert.deepEqual(Object.keys(catalog.resolveFallbackComboLookup({ comboModeKeys: ["blotnoy"] }, old)), ["blotnoy"]);
  assert.deepEqual(Object.keys(catalog.resolveFallbackComboLookup({}, old)), ["pacansky", "blotnoy"]);
  const previous = { ...seed, categoryCheckedAt: { 1: 200 } };
  assert.equal(catalog.mergeCatalogSnapshots(previous, seed, [1], 100), null);
  const merged = catalog.mergeCatalogSnapshots(previous, seed, [1, 2], 100);
  assert.deepEqual(merged.categoryCheckedAt, { 1: 200, 2: 100 });
  assert.equal(new Set(merged.bosses.map((boss) => boss.id)).size, seed.bosses.length);
  assert.deepEqual(service.buildBossRewardComboModes({ ...java, comboModeKeys: [] }), []);
});

test("automatic hits follow publication, correction, withdrawal and changed weapon rules without changing manual tasks", () => {
  const original = service.normalizeBossAutomationQueueEntry({
    bossId: 60, queueItemId: "task-60", mode: "odin", comboMode: "pacansky",
    comboSource: "daily", autoKillSolo: false, serverTaskId: "test",
  });
  const corrected = service.refreshBossQueueCombo(original, java, directory);
  assert.deepEqual(corrected.hitTypes, pattern);
  assert.equal(corrected.mode, "odin");
  assert.equal(corrected.autoKillSolo, false);
  assert.equal(corrected.serverTaskId, "test");
  const fight = { id: 60, availableComboModes: ["pacansky"], comboRules: { pacansky: rule } };
  const replacement = { ...directory, combos: [{ ...sample, sequence: [...pattern].reverse() }] };
  const newer = service.refreshBossQueueCombo(corrected, fight, replacement);
  assert.deepEqual(newer.hitTypes, [...pattern].reverse());
  for (const missing of [{ ...directory, combos: [] }, { ...directory, mskDate: "2000-01-01" }]) {
    const withdrawn = service.refreshBossQueueCombo(newer, fight, missing);
    assert.equal(withdrawn.hitTypes, undefined);
    assert.equal(withdrawn.comboSource, "daily");
  }
  const manual = { ...corrected, comboSource: "manual", finishWithNeedle: true };
  const disabled = { ...original, skipCombo: true };
  const damage = { bossId: 60, comboMode: "", hitTypes: ["gunshot"], origin: "zaruba" };
  for (const item of [manual, disabled, damage]) {
    assert.equal(service.refreshBossQueueCombo(item, java, replacement), item);
  }
  const melee = { ...fight, comboRules: { pacansky: { length: 3, allowedSet: "free" } } };
  assert.equal(service.refreshBossQueueCombo(manual, melee, directory).hitTypes, undefined);
  assert.equal(service.refreshBossQueueCombo(manual, melee, directory).finishWithNeedle, undefined);
  assert.equal(service.refreshBossQueueCombo(corrected, melee, directory).hitTypes, undefined);
  const retired = service.refreshBossQueueCombo(manual, { id: 60, comboModeKeys: [] }, directory);
  assert.equal(retired.comboMode, "");
  assert.equal(retired.hitTypes, undefined);
  assert.equal(retired.comboSource, undefined);
  assert.equal(retired.mode, "odin");
  assert.equal(retired.queueItemId, original.queueItemId);
});
