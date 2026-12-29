"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildWearableCollectionDashboard, normalizeWearableItem } = require("../lib/wearable-catalog");
const { bossDropIndex, cameraCollection } = require("../lib/collection-sources");
const { filteredCategory } = require("../../ui/collection");

const set = (id, props) => normalizeWearableItem({ id, name: "Вещь " + id, setName: "Единый комплект", ...props }, "clothing");
const groups = dashboard => dashboard.categories.flatMap(c => c.groups);
const owned = { ownedClothing: [1, 2], ownedTattoos: [] };

test("full-set-only biceps does not contribute to active bonuses until the last piece", () => {
  const items = [1, 2, 3].map(id => set(id, {
    combat_stats_bonus: { biceps: id === 3 ? 6666 : 6667 }, combatBonusRequiresFullSet: true,
  }));
  const partial = buildWearableCollectionDashboard({ items }, owned);
  assert.equal(groups(partial)[0].requiresFullSet, true);
  assert.equal(partial.totals.collected, 2);
  assert.equal(partial.totals.potentialBonuses.biceps, 20000);
  assert.equal(partial.totals.collectedBonuses.biceps, undefined);
  const all = buildWearableCollectionDashboard({ items }, { ownedClothing: [1, 2, 3] });
  assert.equal(all.totals.collectedBonuses.biceps, 20000);
  items[0].combatBonusRequiresFullSet = false;
  assert.equal(buildWearableCollectionDashboard({ items }, owned).totals.collectedBonuses.biceps, 6667);
});

test("structured sources distinguish dice, events, camps, kolsik and the Raven", () => {
  const sources = [
    ["other", "dice", "Выдаётся за уровень в Костях.", "gambling", "dice"],
    ["other", "slots", "Игра", "gambling", "fartovy"],
    ["other", "baul", "Выпадает из баула", "stashes", "containers"],
    ["event", "shodnyak", "За место бригады", "events", "events"],
    ["event", "optWholesale", "Событие", "wholesale"],
    ["camp", "4", "Награда", "brigades"],
    ["kolsik", null, "Выпадает в комбо.", "blind_tattooist"],
    ["other", "poker", "Выпадает с ворона", "other"],
  ];
  for (const [source, subId, description, expected, route] of sources) {
    const item = normalizeWearableItem({ id: 21, sources: [{ source, subId }], description }, "tattoo");
    const [group] = groups(buildWearableCollectionDashboard({ items: [item] }, owned));
    assert.equal(group.categoryId, expected);
    if (route) assert.equal(group.target.mode, route);
  }
});

test("live reward mode moves to a different boss and a withdrawn combo has no action or stale hint", () => {
  const item = normalizeWearableItem({
    id: 710, description: "Выпадает в комбо.", sources: [{ source: "combo", subId: "5" }],
  }, "tattoo");
  const boss = (id, title, mode) => ({ id, title, comboModeKeys: mode ? [mode] : [],
    combos: { [mode || "blotnoy"]: { itemCatalog: { tattoos: [{ id: 710 }] } } } });
  const build = bosses => groups(buildWearableCollectionDashboard({ items: [item] }, owned, { bossCatalog: { bosses } }))[0];
  const retired = boss(5, "Шайба");
  const before = build([boss(5, "Шайба", "avtoritetny")]);
  assert.match(before.sourceLabel, /Комбо · Шайба · Авторитетный/);
  assert.equal(before.target.battleMode, "avtoritetny");
  const after = build([retired]);
  assert.equal(after.target, null);
  assert.equal(after.items[0].description, "");
  assert.doesNotMatch(after.sourceLabel, /Шайба|комбо/i);
  const moved = build([retired, boss(60, "Ява", "pacansky")]);
  assert.match(moved.sourceLabel, /Комбо · Ява · Пацанский/);
  assert.equal(moved.target.id, 60);
  assert.equal(moved.target.battleMode, "pacansky");
});

test("mixed boss set keeps a separate target on each item", () => {
  const items = [5, 6].map(id => set(id, { sources: [{ source: "boss", subId: String(id) }], description: "За победу в соло" }));
  const bosses = items.map(i => ({ id: i.id, title: "Имя " + i.id, modes: [{ key: "odin" }] }));
  const g = groups(buildWearableCollectionDashboard({ items }, owned, { bossCatalog: { bosses } }))[0];
  assert.equal(g.target, null);
  assert.deepEqual(g.items.map(i => i.target.id), [5, 6]);
  assert.ok(g.items.every(i => i.target.battleMode === "odin"));
});

test("filtering a source recomputes quantities and earned bonuses and leaves the full catalog intact", () => {
  const items = [1, 2, 3].map(id => set(id, { setName: "Группа " + id, combat_stats_bonus: { poison: id } }));
  const main = buildWearableCollectionDashboard({ items }, owned).categories.find(c => c.groups.length);
  const filtered = filteredCategory(main, main.groups.filter(i => !i.complete), false);
  assert.equal(filtered.totals.collected, 0);
  assert.equal(filtered.totals.totalSets, 1);
  assert.equal(filtered.totals.total, 1);
  assert.equal(filtered.totals.potentialBonuses.poison, 3);
  assert.deepEqual(filtered.totals.collectedBonuses, {});
  assert.equal(main.totals.collected, 2);
  assert.equal(main.totals.potentialBonuses.poison, 6);
});

test("camera ownership includes the default room, falls back to inventory and does not invent a missing state", () => {
  const index = bossDropIndex({ bosses: [{ id: 60, title: "Ява", modes: [
    { key: "pacansky", rewards: { items: [{ type: "camera", id: 2 }] } },
  ] }] });
  const rooms = cameraCollection([
    { id: 1, owned: true }, { id: 2, imageUrl: "assets/room/2.png" }, { id: 3, owned: false },
  ], { ownedCameras: [2] }, index);
  assert.equal(rooms.total, 3);
  assert.equal(rooms.collected, 2);
  assert.equal(rooms.items[1].target.id, 60);
  assert.equal(rooms.items[1].target.battleMode, "pacansky");
  assert.match(rooms.items[1].imageUrl, /^https:/);
  assert.equal(cameraCollection([{ id: 3 }], {}, index).items[0].owned, null);
  assert.equal(cameraCollection(null, {}, index), null);
});

test("a failed card preview has a fallback to the actual piece image, not its source icon", () => {
  const item = set(1, { cardPreviewUrl: "assets/card.png", imageUrl: "assets/body.png", rewardPreviewUrl: "assets/source.png" });
  assert.match(item.imageUrl, /card\.png$/);
  assert.match(item.alternateImageUrl, /body\.png$/);
  assert.equal(set(2, { cardPreviewUrl: "assets/x.png", imageUrl: "assets/folder/" }).alternateImageUrl, undefined);
});
