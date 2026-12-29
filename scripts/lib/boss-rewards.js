"use strict";

const { gameAssetUrl } = require("./game-assets");
const { bossDropIndex, modeFromDescription } = require("./collection-sources");

function dedupeBossRewardItems(items) {
  const unique = new Map();
  for (const item of items || []) {
    if (!item || !item.type || !item.id) {
      continue;
    }
    unique.set(`${item.type}:${item.id}`, item);
  }
  return [...unique.values()];
}

function createBossRewardItemCatalog(items) {
  return new Map(
    (items || [])
      .filter((item) => item && item.type && item.id)
      .map((item) => [`${item.type}:${Number(item.id)}`, item]),
  );
}

function enrichBossRewardItems(items, sourceRewardItemCatalog) {
  const catalog = sourceRewardItemCatalog instanceof Map
    ? sourceRewardItemCatalog
    : createBossRewardItemCatalog(sourceRewardItemCatalog);

  return dedupeBossRewardItems(items).map((item) => {
    const source = catalog.get(`${item.type}:${Number(item.id)}`) || {};
    const sourceBonuses = source.combatStatsBonus && typeof source.combatStatsBonus === "object"
      ? source.combatStatsBonus
      : source.combat_stats_bonus && typeof source.combat_stats_bonus === "object"
        ? source.combat_stats_bonus
        : {};
    const itemBonuses = item.combatStatsBonus && typeof item.combatStatsBonus === "object"
      ? item.combatStatsBonus
      : item.combat_stats_bonus && typeof item.combat_stats_bonus === "object"
        ? item.combat_stats_bonus
        : {};

    const images = [item.previewUrl, source.imageUrl, source.cardPreviewUrl, source.alternateImageUrl]
      .map(url => gameAssetUrl(url) || (typeof url === "string" && /^\/(?!\/)/.test(url) ? url : null))
      .filter(Boolean);
    const alternate = images.find(url => url !== images[0]);
    return {
      ...item,
      previewUrl: images[0] || null,
      ...(alternate ? { alternateImageUrl: alternate } : {}),
      name: item.name || source.name || null,
      setName: item.setName || source.setName || null,
      combatStatsBonus: Object.fromEntries(
        Object.entries({ ...sourceBonuses, ...itemBonuses })
          .map(([key, value]) => [String(key), Number(value) || 0])
          .filter(([, value]) => value !== 0),
      ),
    };
  });
}

function normalizeExternalComboItems(combo) {
  const source = combo && combo.items ? combo.items : {};
  const entries = [
    ["tattoo", source.tattoos],
    ["clothing", source.clothing],
    ["camera", source.cameras],
  ];
  return entries.flatMap(([type, items]) => (Array.isArray(items) ? items : []).map((item) => ({
    type,
    id: Number(item && item.id),
    tattooId: type === "tattoo" ? Number(item && item.id) : null,
    clothingId: type === "clothing" ? Number(item && item.id) : null,
    cameraId: type === "camera" ? Number(item && item.id) : null,
    previewUrl: item && item.previewUrl ? item.previewUrl : null,
  })));
}

function buildBossRewardComboModes(boss, externalComboModes = {}) {
  const activeCombos = boss && boss.combos && typeof boss.combos === "object"
    ? boss.combos
    : {};

  const keys = Array.isArray(boss?.comboModeKeys) ? boss.comboModeKeys : Object.keys(activeCombos);
  return keys.filter((key) => activeCombos[key]).map((key) => {
    const combo = activeCombos[key];
    const externalCombo = externalComboModes && externalComboModes[key]
      ? externalComboModes[key]
      : null;
    const itemCatalog = combo && combo.itemCatalog ? combo.itemCatalog : {};
    const explicit = [
      ...(itemCatalog.tattoos || []),
      ...(itemCatalog.clothing || []),
      ...(itemCatalog.cameras || []),
      ...normalizeExternalComboItems(externalCombo),
    ];
    const items = dedupeBossRewardItems(explicit);

    return {
      key,
      length: combo && combo.length !== undefined
        ? combo.length
        : externalCombo && externalCombo.length !== undefined
          ? externalCombo.length
          : null,
      items,
    };
  });
}

function bossVictoryLoot(boss) {
  const reward = boss.globalReward || {};
  const balances = new Map();
  function add(key, amount) {
    if (key && Number.isFinite(Number(amount)) && Number(amount) > 0) {
      balances.set(key, (balances.get(key) || 0) + Number(amount));
    }
  }
  add("authority", reward.authority);
  for (const item of reward.currencies || []) add(String(item?.type || "").toLowerCase(), item?.amount);
  const drops = (boss.stashDrops || []).map(drop => ({
    mode: drop.mode || null,
    names: [...new Set((drop.items || []).map(item => item?.name).filter(Boolean))],
  })).filter(group => group.names.length);
  for (const mode of boss.modes || []) {
    if (Number(mode?.rewards?.byType?.vbox) > 0) {
      drops.push({ mode: mode.key, names: ["Ящик Воркуты"], type: "vbox" });
    }
  }
  return { balances: Object.fromEntries(balances), drops };
}


function indexBoxRewards(catalog, items) {
  // A vbox is the only explicit drop in this mode. Its tattoos refer to the
  // boss by ID in the collection, sometimes using a declined name in text.
  const boxes = new Map();
  for (const boss of catalog.bosses || []) {
    for (const mode of boss.modes || []) {
      if (mode.rewards?.byType?.vbox > 0) boxes.set(boss.id + ":" + mode.key, []);
    }
  }
  if (!boxes.size) return boxes;
  const { victories, combos } = bossDropIndex(catalog);
  for (const item of items) {
    const source = item.sources?.find(entry => entry.source === "boss");
    if (!source?.subId) continue;
    const key = item.type + ":" + item.id;
    if (victories.has(key) || combos.has(key)) continue;
    const mode = modeFromDescription(item.description || item.sourceDescription);
    const group = boxes.get(Number(source.subId) + ":" + mode);
    if (group) group.push({ type: item.type, id: Number(item.id), viaBox: true });
  }
  return boxes;
}

function bossCameraIds(catalog) {
  const ids = new Set();
  for (const boss of catalog.bosses || []) {
    const items = [
      ...(boss.globalReward?.itemDrop?.items || []),
      ...(boss.modes || []).flatMap(mode => mode.rewards?.items || []),
      ...buildBossRewardComboModes(boss).flatMap(mode => mode.items),
    ];
    for (const item of items) if (item?.type === "camera" && Number(item.id) > 0) ids.add(Number(item.id));
  }
  return [...ids];
}

async function resolveCameraOwnership(client, catalog, cameras, inventory) {
  const owned = Array.isArray(inventory.ownedCameras) ? new Set(inventory.ownedCameras.map(Number)) : null;
  const flags = new Map(cameras.filter(c => typeof c?.owned === "boolean").map(c => [Number(c.id), c.owned]));
  const unknown = [];
  for (const id of bossCameraIds(catalog)) {
    if (flags.has(id)) continue;
    if (owned) flags.set(id, owned.has(id));
    else unknown.push(id);
  }
  if (unknown.length) {
    try {
      const response = await client.post("/api/player/has-items-multi", { json: { camera: unknown } });
      const data = response?.data?.data || response?.data;
      if (response?.ok && data?.success !== false) {
        const status = data?.result?.camera;
        for (const id of unknown) if (typeof status?.[id] === "boolean") flags.set(id, status[id]);
      }
    } catch (error) {
      if (error?.code === "AUTH_SESSION_CHANGED") throw error;
      // The collection can still show clothing and tattoos.
    }
  }
  return flags;
}

function buildBossRewards(catalog, inventory, wearables, cameras, cameraFlags) {
  const owned = {
    tattoo: new Set(inventory.ownedTattoos.map(Number)),
    clothing: new Set(inventory.ownedClothing.map(Number)),
  };
  const lookup = createBossRewardItemCatalog([
    ...wearables,
    ...cameras.map(item => ({
      type: "camera", id: Number(item.id), name: "Камера №" + item.id, imageUrl: item.imageUrl,
    })),
  ]);
  const boxes = indexBoxRewards(catalog, wearables);
  const unique = new Map();
  const summarize = items => {
    const collected = items.filter(item => item.owned).length;
    return { collected, total: items.length, missing: items.length - collected };
  };
  function group(items, info) {
    const marked = [];
    for (const item of enrichBossRewardItems(items, lookup)) {
      const id = Number(item.id);
      if (item.type === "camera" && !cameraFlags.has(id)) continue;
      const isOwned = item.type === "camera" ? cameraFlags.get(id) : owned[item.type]?.has(id);
      const markedItem = { ...item, owned: Boolean(isOwned) };
      unique.set(item.type + ":" + id, markedItem);
      marked.push(markedItem);
    }
    return { ...info, items: marked, ...summarize(marked), missing: marked.filter(item => !item.owned) };
  }
  const bosses = catalog.bosses.map(boss => {
    const global = boss.globalReward?.itemDrop;
    const globalDrop = global?.items?.length ? group(global.items, { byChance: global.byChance }) : null;
    const battleModes = (boss.modes || []).map(mode => {
      const solo = mode.key === "odin" ? boss.soloSetReward : null;
      const viaBox = boxes.get(boss.id + ":" + mode.key) || [];
      return group([
        ...(mode.rewards?.items || []),
        ...viaBox,
        ...(solo ? [{ ...solo, type: "tattoo", id: solo.tattooId }] : []),
      ], {
        key: mode.key,
        ...(mode.damageScaling ? { damageScaling: mode.damageScaling } : {}),
        ...(mode.rewardByChance ? { byChance: true } : {}),
      });
    });
    const comboModes = buildBossRewardComboModes(boss).map(({ items, ...info }) => group(items, info));
    const all = dedupeBossRewardItems([...battleModes, ...comboModes, globalDrop].flatMap(m => m?.items || []));
    return {
      id: boss.id, title: boss.title, categoryId: boss.categoryId,
      ...summarize(all),
      imageUrl: all.find(item => item.previewUrl)?.previewUrl || null,
      battleModes, comboModes,
      ...(globalDrop ? { globalDrop } : {}),
    };
  });
  return { ...summarize([...unique.values()]), bosses };
}

module.exports = {
  bossVictoryLoot, buildBossRewardComboModes, enrichBossRewardItems, buildBossRewards, resolveCameraOwnership,
};
