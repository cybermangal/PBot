const fs = require("node:fs/promises");
const path = require("node:path");

const { ARTIFACTS_DIR } = require("./pbot");
const { locked, writeJson } = require("./local-store");
const { displayBossReward } = require("./boss-claim");
const {
  getBossDamageBonusKeyCount,
  getBossDamageBonusKeyTiers,
  getKeySourceLabelForBoss,
  getQualifiedBossKeyRewardCount,
  getRequiredKeysForAttack,
  resolveKeySourceBoss,
} = require("./boss-keys");

const CATEGORY_BY_ID = {
  1: "bers",
  2: "guards",
  3: "recid",
  4: "secret",
};
const CATEGORY_IDS = Object.keys(CATEGORY_BY_ID).map((value) => Number(value));

const BOSS_CATALOG_LATEST_PATH = path.join(ARTIFACTS_DIR, "boss-catalog-latest.json");
const BOSS_CATALOG_SEED_PATH = path.join(__dirname, "..", "data", "boss-catalog-seed.json");

function normalizeDamageScaling(scaling) {
  if (!scaling || typeof scaling !== "object") return null;
  const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
  const thresholds = (values) => Array.isArray(values) ? values.map(positive).filter(Boolean) : [];
  const rubles = scaling.rublesByDamage;
  return {
    enabled: Boolean(scaling.enabled),
    thresholds: thresholds(scaling.thresholds),
    ...(scaling.allStepsGuaranteeDrop === true ? { allStepsGuaranteeDrop: true } : {}),
    keyBonusEnabled: Boolean(scaling.keyBonusEnabled),
    keyBonusSteps: Math.floor(positive(scaling.keyBonusSteps)),
    keyBonusThresholds: thresholds(scaling.keyBonusThresholds),
    rublesByDamage: positive(rubles && rubles.threshold) && positive(rubles && rubles.amount)
      ? { threshold: positive(rubles.threshold), amount: positive(rubles.amount) }
      : null,
  };
}

function normalizeSession(session, damageScaling = session && session.damageScaling) {
  if (!session || typeof session !== "object") {
    return null;
  }

  return {
    sessionId: session.sessionId ?? null,
    bossId: session.bossId ?? null,
    mode: session.mode ?? null,
    startedAt: session.startedAt ?? null,
    endsAt: session.endsAt ?? null,
    isCompleted: session.isCompleted ?? null,
    baseHp: session.baseHp ?? null,
    maxHp: session.maxHp ?? session.baseHp ?? null,
    currentHp: session.currentHp ?? null,
    phase: session.phase ?? null,
    title: session.title ?? null,
    personalDamage: session.personalDamage ?? null,
    personalRawDamage: session.personalRawDamage ?? null,
    maxSingleHitRaw: session.maxSingleHitRaw ?? null,
    iglaDamage: session.iglaDamage ?? null,
    rewardClaimed: session.rewardClaimed ?? null,
    damageScaling: normalizeDamageScaling(damageScaling),
  };
}

function normalizeFriendDamage(friendDamage) {
  if (!friendDamage || typeof friendDamage !== "object") {
    return null;
  }

  return {
    isOver: friendDamage.isOver ?? null,
    itemsCount: Array.isArray(friendDamage.items) ? friendDamage.items.length : 0,
  };
}

function normalizeTalentState(talentState) {
  if (!talentState || typeof talentState !== "object") {
    return null;
  }

  return {
    spentPoints: talentState.spentPoints ?? null,
    unspentPoints: talentState.unspentPoints ?? null,
    currentDamage: talentState.currentDamage ?? null,
    vipPersistent: talentState.vipPersistent ?? null,
    isMax: talentState.isMax ?? null,
  };
}

function normalizeWeaponStats(weaponStats) {
  if (!weaponStats || typeof weaponStats !== "object") {
    return null;
  }

  return {
    userId: weaponStats.userId ?? null,
    counts: {
      poison: weaponStats.poisonCount ?? 0,
      gunshot: weaponStats.gunshotCount ?? 0,
      knife: weaponStats.knifeCount ?? 0,
    },
    damage: {
      poison: weaponStats.poisonDamage ?? null,
      gunshot: weaponStats.gunshotDamage ?? null,
      knife: weaponStats.knifeDamage ?? null,
      punchChest: weaponStats.punchChestDamage ?? null,
      kickBalls: weaponStats.kickBallsDamage ?? null,
      pokeEyes: weaponStats.pokeEyesDamage ?? null,
      kneeEar: weaponStats.kneeEarDamage ?? null,
      bicepsBonus: weaponStats.bicepsBonus ?? null,
    },
    cooldownSec: {
      punchChest: weaponStats.punchChestCooldownSec ?? null,
      kickBalls: weaponStats.kickBallsCooldownSec ?? null,
      pokeEyes: weaponStats.pokeEyesCooldownSec ?? null,
      kneeEar: weaponStats.kneeEarCooldownSec ?? null,
    },
    lastUsedAt: {
      punchChest: weaponStats.lastPunchChestTime ?? null,
      kickBalls: weaponStats.lastKickBallsTime ?? null,
      pokeEyes: weaponStats.lastPokeEyesTime ?? null,
      kneeEar: weaponStats.lastKneeEarTime ?? null,
    },
    cooldownReduction: {
      punchChest: weaponStats.punchChestCooldownReduction ?? null,
      kickBalls: weaponStats.kickBallsCooldownReduction ?? null,
      pokeEyes: weaponStats.pokeEyesCooldownReduction ?? null,
      kneeEar: weaponStats.kneeEarCooldownReduction ?? null,
    },
    critChance: {
      poison: weaponStats.poisonCritChance ?? null,
      gunshot: weaponStats.gunshotCritChance ?? null,
      knife: weaponStats.knifeCritChance ?? null,
      punchChest: weaponStats.punchChestCritChance ?? null,
      kickBalls: weaponStats.kickBallsCritChance ?? null,
      pokeEyes: weaponStats.pokeEyesCritChance ?? null,
      kneeEar: weaponStats.kneeEarCritChance ?? null,
    },
    inventoryRev: weaponStats.inventoryRev ?? null,
    rulesRev: weaponStats.rulesRev ?? null,
    talentsRev: weaponStats.talentsRev ?? null,
  };
}

function sumValues(object) {
  if (!object || typeof object !== "object") {
    return 0;
  }

  return Object.values(object).reduce((total, value) => total + (Number(value) || 0), 0);
}

function countByType(items) {
  const counts = {};

  for (const item of items || []) {
    const type = item && item.type ? item.type : "unknown";
    counts[type] = (counts[type] || 0) + 1;
  }

  return counts;
}

function normalizeCurrencies(items) {
  return Array.isArray(items)
    ? items.map((item) => ({
        type: item && item.type ? item.type : null,
        amount: item && item.amount !== undefined ? Number(item.amount) || 0 : 0,
      }))
    : [];
}

function normalizeRewardItem(item, fallbackType = null) {
  const type = item && item.type ? item.type : fallbackType;
  const id = item && item.id !== undefined
    ? item.id
    : type === "tattoo"
      ? item && item.tattooId
      : type === "clothing"
        ? item && item.clothingId
        : item && item.cameraId;
  return {
    type: type || null,
    id: id === undefined || id === null ? null : Number(id),
    tattooId: type === "tattoo" ? Number(id) : item && item.tattooId !== undefined ? item.tattooId : null,
    clothingId: type === "clothing" ? Number(id) : item && item.clothingId !== undefined ? item.clothingId : null,
    cameraId: type === "camera" ? Number(id) : item && item.cameraId !== undefined ? item.cameraId : null,
    previewUrl: item && item.previewUrl ? item.previewUrl : null,
  };
}

function normalizeKeyOffer(item) {
  if (!Object.hasOwn(item, "keyPrice")) return {};
  const { currency, amount, campName } = item.keyPrice || {};
  return {
    keyPrice: currency && Number(amount) > 0 && Number.isFinite(Number(amount))
      ? { currency: String(currency), amount: Number(amount), campName: campName || null } : null,
  };
}

function normalizeRewards(items) {
  const rewards = Array.isArray(items) ? items : [];
  const normalizedItems = rewards.map((item) => normalizeRewardItem(item));

  return {
    count: rewards.length,
    byType: countByType(rewards),
    preview: normalizedItems.slice(0, 5),
    items: normalizedItems,
  };
}

// Rewards in the boss list have three independent scopes. A global drop is
// rolled on victory, while the solo tattoo is tied to a personal damage share.
// Never persist the account's ownership flags or set progress in a drop rule.
function normalizeGlobalDrop(drop) {
  const rewards = Array.isArray(drop?.rewards) ? drop.rewards : drop?.items;
  if (!Array.isArray(rewards)) return {};
  const items = rewards.map(item => normalizeRewardItem(item))
    .filter(({ type, id }) => ["clothing", "tattoo", "camera"].includes(type) && Number.isSafeInteger(id) && id > 0)
    .map(({ type, id, previewUrl }) => ({ type, id, ...(previewUrl ? { previewUrl } : {}) }));
  return items.length ? { itemDrop: { byChance: drop.byChance === true, items } } : {};
}

function normalizeSoloDrop(reward) {
  const tattooId = Number(reward?.tattooId);
  if (!Number.isSafeInteger(tattooId) || tattooId < 1) return {};
  const share = Number(reward.requiredDamageSharePercent);
  return { soloSetReward: {
    tattooId,
    ...(share > 0 && share <= 100 ? { requiredDamageSharePercent: share } : {}),
    ...(typeof reward.setName === "string" && reward.setName ? { setName: reward.setName } : {}),
    ...(typeof reward.previewUrl === "string" && reward.previewUrl ? { previewUrl: reward.previewUrl } : {}),
  } };
}

function normalizeModeRewards(mode) {
  const scaling = normalizeDamageScaling(mode?.damageScaling);
  const showDamage = (scaling?.enabled && scaling.thresholds.length) || scaling?.rublesByDamage
    || (scaling?.keyBonusEnabled && scaling.keyBonusThresholds.length);
  return {
    ...(mode?.rewardByChance === true ? { rewardByChance: true } : {}),
    ...(showDamage ? { damageScaling: scaling } : {}),
  };
}

function normalizeCombo(combo) {
  if (!combo || typeof combo !== "object") {
    return null;
  }

  const comboItems = combo.items && typeof combo.items === "object"
    ? combo.items
    : {};
  const comboItemCatalog = combo.itemCatalog && typeof combo.itemCatalog === "object"
    ? combo.itemCatalog
    : {};
  const readItemList = (type) => {
    const persistedItems = comboItemCatalog[type];
    if (Array.isArray(persistedItems)) {
      return persistedItems;
    }
    return Array.isArray(comboItems[type]) ? comboItems[type] : [];
  };
  const readItemCount = (value, itemList) => {
    if (Array.isArray(value)) {
      return value.length;
    }

    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric >= 0) {
      return Math.floor(numeric);
    }

    return itemList.length;
  };
  const tattooItems = readItemList("tattoos");
  const clothingItems = readItemList("clothing");
  const cameraItems = readItemList("cameras");

  return {
    length: combo.length ?? null,
    allowedSet: combo.allowedSet ?? null,
    authority: combo.authority ?? null,
    stash: combo.stash
      ? {
          icon: combo.stash.icon ?? null,
          count: combo.stash.count ?? null,
        }
      : null,
    currencyChoice: normalizeCurrencies(combo.currencyChoice),
    items: {
      tattoos: readItemCount(comboItems.tattoos, tattooItems),
      clothing: readItemCount(comboItems.clothing, clothingItems),
      cameras: readItemCount(comboItems.cameras, cameraItems),
    },
    itemCatalog: {
      tattoos: tattooItems.map((item) => normalizeRewardItem(item, "tattoo")),
      clothing: clothingItems.map((item) => normalizeRewardItem(item, "clothing")),
      cameras: cameraItems.map((item) => normalizeRewardItem(item, "camera")),
    },
  };
}

function normalizeModeKey(modeKey) {
  if (modeKey === undefined || modeKey === null) {
    return null;
  }

  const text = String(modeKey).trim().toLowerCase();
  return text || null;
}

// allowedSet describes permitted attacks, not the set of available modes.
// A single "all" rule is still just one mode.
function buildComboLookupFromMap(combos) {
  if (!combos || typeof combos !== "object") {
    return {};
  }

  const lookup = {};

  for (const [rawModeKey, comboValue] of Object.entries(combos)) {
    const modeKey = normalizeModeKey(rawModeKey);
    const combo = normalizeCombo(comboValue);

    if (!modeKey || !combo) {
      continue;
    }

    lookup[modeKey] = combo;
  }

  return lookup;
}

function buildComboLookupFromModes(modes) {
  if (!Array.isArray(modes)) {
    return {};
  }

  const lookup = {};

  for (const mode of modes) {
    const modeKey = normalizeModeKey(mode && mode.key);
    const combo = normalizeCombo(mode && mode.combo);

    if (!modeKey || !combo) {
      continue;
    }

    if (!lookup[modeKey]) {
      lookup[modeKey] = combo;
    }
  }

  return lookup;
}

function resolveFallbackComboLookup(boss, fallbackModes = []) {
  // Only legacy snapshots with no explicit map carry rules in battle modes.
  const lookup = boss?.combos && typeof boss.combos === "object"
    ? buildComboLookupFromMap(boss.combos)
    : buildComboLookupFromModes(fallbackModes);
  if (!Array.isArray(boss?.comboModeKeys)) return lookup;
  const active = new Set(boss.comboModeKeys.map(normalizeModeKey));
  return Object.fromEntries(Object.entries(lookup).filter(([mode]) => active.has(mode)));
}

function resolveBossBattleModes(boss, fallbackBoss, comboLookup = {}) {
  const liveBattleModes = boss
    && boss.battleModes
    && typeof boss.battleModes === "object"
    && !Array.isArray(boss.battleModes)
    ? boss.battleModes
    : {};
  const liveModeKeys = Object.keys(liveBattleModes);
  const fallbackModes = Array.isArray(fallbackBoss && fallbackBoss.modes)
    ? fallbackBoss.modes
    : [];
  const fallbackModeByKey = new Map(
    fallbackModes
      .map((mode) => [normalizeModeKey(mode && mode.key), mode])
      .filter(([modeKey]) => Boolean(modeKey)),
  );
  const fallbackModeKeys = [
    ...new Set([
      ...(Array.isArray(fallbackBoss && fallbackBoss.battleModeKeys)
        ? fallbackBoss.battleModeKeys
        : []),
      ...fallbackModes.map((mode) => mode && mode.key),
    ]
      .map(normalizeModeKey)
      .filter(Boolean)),
  ];
  const battleModeKeys = liveModeKeys.length > 0 ? liveModeKeys : fallbackModeKeys;

  return {
    battleModeKeys,
    modes: battleModeKeys.map((modeKey) => {
      const normalizedModeKey = normalizeModeKey(modeKey);
      const liveMode = liveBattleModes[modeKey];
      const fallbackMode = fallbackModeByKey.get(normalizedModeKey) || null;
      const cut = (liveMode || fallbackMode)?.friendDamageCut;
      return {
        key: modeKey,
        ...normalizeModeRewards(liveMode || fallbackMode),
        ...(Number(cut?.threshold) > 0 && Number(cut?.percent) > 0 && Number(cut.percent) <= 100
          ? { friendDamageCut: { threshold: Number(cut.threshold), percent: Number(cut.percent) } } : {}),
        rewards: liveMode
          ? normalizeRewards(liveMode.rewards)
          : fallbackMode && fallbackMode.rewards && typeof fallbackMode.rewards === "object"
            ? fallbackMode.rewards
            : normalizeRewards([]),
        combo: comboLookup[normalizedModeKey] || null,
      };
    }),
  };
}

function normalizeDrop(drop) {
  return {
    bossId: drop && drop.bossId !== undefined ? drop.bossId : null,
    mode: drop && drop.mode ? drop.mode : null,
    items: Array.isArray(drop && drop.items)
      ? drop.items.map((item) => ({
          id: item && item.id !== undefined ? item.id : null,
          name: item && item.name ? item.name : null,
          image: item && item.image ? item.image : null,
        }))
      : [],
  };
}

function buildBossTitleMap(rawBossItems, fallbackBosses) {
  const titleMap = new Map();

  for (const row of rawBossItems) {
    const boss = row && row.item ? row.item.boss : null;
    if (!boss || boss.id === undefined || boss.id === null) {
      continue;
    }
    titleMap.set(Number(boss.id), boss.title || null);
  }

  for (const boss of fallbackBosses) {
    if (!boss || boss.id === undefined || boss.id === null) {
      continue;
    }
    if (!titleMap.has(Number(boss.id))) {
      titleMap.set(Number(boss.id), boss.title || null);
    }
  }

  return titleMap;
}

function getBossKeyRewardCount(boss) {
  if (!boss || typeof boss !== "object") {
    return 0;
  }

  const value = boss.globalReward && boss.globalReward.keys !== undefined
    ? boss.globalReward.keys
    : boss.keys && boss.keys.rewardPerWin !== undefined
      ? boss.keys.rewardPerWin
      : 0;
  return Math.max(0, Number(value) || 0);
}

function getPersistedKeyRequirement(boss) {
  const keys = boss && boss.keys && typeof boss.keys === "object" ? boss.keys : null;
  if (!keys) {
    return null;
  }

  const sourceBossId = Number(keys.sourceBossId);
  const requiredKeyCount = Number(keys.requiredForAttack);
  const requirement = {};

  if (Number.isFinite(sourceBossId) && sourceBossId > 0) {
    requirement.requiredFromBossId = sourceBossId;
  }
  if (Number.isFinite(requiredKeyCount) && requiredKeyCount >= 0) {
    requirement.requiredKeyCount = requiredKeyCount;
  }

  return Object.keys(requirement).length > 0 ? requirement : null;
}

function buildKeySourceCatalog(rawBossItems, fallbackBosses) {
  const bossById = new Map();

  for (const boss of fallbackBosses) {
    if (!boss || boss.id === undefined || boss.id === null) {
      continue;
    }

    bossById.set(Number(boss.id), {
      id: Number(boss.id),
      categoryId: boss.categoryId,
      sortIndex: boss.sortIndex,
      keyRequirement: boss.keyRequirement || null,
      persistedKeyRequirement: getPersistedKeyRequirement(boss),
      globalReward: {
        keys: getBossKeyRewardCount(boss),
      },
    });
  }

  for (const row of rawBossItems) {
    const boss = row && row.item ? row.item.boss : null;
    if (!boss || boss.id === undefined || boss.id === null) {
      continue;
    }

    bossById.set(Number(boss.id), {
      id: Number(boss.id),
      categoryId: row.categoryId,
      sortIndex: row.sortIndex,
      // An explicit null in the live list means free entry. A missing
      // property in an old snapshot does not establish that.
      keyRequirement: row.item.keyRequirement === null
        ? { requiredKeyCount: 0 } : row.item.keyRequirement || boss.keyRequirement || null,
      persistedKeyRequirement: null,
      globalReward: {
        keys: getBossKeyRewardCount(boss),
      },
    });
  }

  return [...bossById.values()];
}

function buildBossKeysView({
  bossId,
  baseRewardPerWin,
  bonusKeysByDamage,
  bonusKeyDamageTiers,
  rewardPerWin,
  keyMap,
  keyLabelByBoss,
  openByKeychain,
  bossTitleMap,
  keySourceCatalog,
}) {
  const normalizedBossId = Number(bossId);
  const requiredForAttack = Number(getRequiredKeysForAttack(normalizedBossId, keySourceCatalog) ?? 0);
  const keySource = resolveKeySourceBoss(normalizedBossId, keySourceCatalog);
  const sourceBossId = keySource.sourceBossId;
  const sourceBossTitle = sourceBossId === null
    ? null
    : bossTitleMap.get(Number(sourceBossId)) || null;
  const sourceLabel = getKeySourceLabelForBoss(normalizedBossId, sourceBossId, sourceBossTitle);
  const ownedTargetKeys = Math.max(0, Number(keyMap[normalizedBossId] || 0));
  const ownedSourceKeys = sourceBossId === null
    ? 0
    : Math.max(0, Number(keyMap[sourceBossId] || 0));
  // Live data is inconsistent across boss chains:
  // some bosses expose spendable keys under the target boss id,
  // while others (for example "Пресс") still expose them under the source boss id.
  // Prefer the target bucket when present, otherwise fall back to the source bucket.
  const ownedAttackKeys = sourceBossId === null ? ownedTargetKeys : ownedSourceKeys;
  const bypassedForAttack = Boolean(openByKeychain) || requiredForAttack === 0;
  const missingForAttack = bypassedForAttack
    ? 0
    : Math.max(0, requiredForAttack - ownedAttackKeys);

  return {
    owned: ownedAttackKeys,
    ownedAttackKeys,
    ownedTargetKeys,
    baseRewardPerWin: Math.max(0, Number(baseRewardPerWin || 0)),
    bonusKeysByDamage: Math.max(0, Number(bonusKeysByDamage || 0)),
    bonusKeyDamageTiers: Array.isArray(bonusKeyDamageTiers)
      ? bonusKeyDamageTiers.map((tier) => ({
          personalDamage: Math.max(0, Number(tier && tier.personalDamage) || 0),
          rewardKeys: Math.max(0, Number(tier && tier.rewardKeys) || 0),
        }))
      : [],
    rewardPerWin: Math.max(0, Number(rewardPerWin || 0)),
    label: keyLabelByBoss[normalizedBossId] || null,
    openByKeychain: Boolean(openByKeychain),
    requiredForAttack,
    sourceBossId,
    sourceResolution: keySource.resolution,
    sourceBossTitle,
    sourceLabel,
    ownedSourceKeys,
    missingForAttack,
    bypassedForAttack,
  };
}

function isBossListBlockedResponse(response) {
  const data = response && response.data ? response.data : {};
  const message = data && typeof data.message === "string" ? data.message.toLowerCase() : "";

  return data && data.success === false && message.includes("session in progress");
}

function isSuccessfulGameResponse(response) {
  if (!response || !response.ok) {
    return false;
  }

  const data = response.data;
  return !(data && typeof data === "object" && data.success === false);
}

function resolveBossUsedToday(dailyWinsMap, bossId, fallbackUsedToday = 0, options = {}) {
  const normalizedBossId = Number(bossId);
  const hasLiveDailyWins = Boolean(options.hasLiveDailyWins);
  const hasDailyWinsMap = dailyWinsMap && typeof dailyWinsMap === "object";

  if (!Number.isFinite(normalizedBossId) || normalizedBossId <= 0) {
    return Math.max(0, Number(fallbackUsedToday || 0) || 0);
  }

  if (hasDailyWinsMap && Object.prototype.hasOwnProperty.call(dailyWinsMap, normalizedBossId)) {
    return Math.max(0, Number(dailyWinsMap[normalizedBossId] || 0) || 0);
  }

  if (hasLiveDailyWins) {
    return 0;
  }

  return Math.max(0, Number(fallbackUsedToday || 0) || 0);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildFallbackPlayerStats(fallbackCatalog) {
  const fallbackBosses = fallbackCatalog && Array.isArray(fallbackCatalog.bosses)
    ? fallbackCatalog.bosses
    : [];
  const fallbackAccount = fallbackCatalog && fallbackCatalog.account ? fallbackCatalog.account : {};
  const keyMap = {};
  const dailyWinsMap = {};
  const openByKeychainBossIds = [];
  const keyLabelByBoss = {};

  for (const boss of fallbackBosses) {
    if (!boss || boss.id === undefined || boss.id === null) {
      continue;
    }

    const bossId = Number(boss.id);
    const keys = boss.keys && typeof boss.keys === "object" ? boss.keys : null;
    const attacks = boss.attacks && typeof boss.attacks === "object" ? boss.attacks : null;

    if (attacks && attacks.usedToday !== undefined && attacks.usedToday !== null) {
      dailyWinsMap[bossId] = Number(attacks.usedToday) || 0;
    }

    if (!keys) {
      continue;
    }

    const ownedTargetKeys = Math.max(
      0,
      Number(
        keys.ownedTargetKeys
        ?? keys.ownedAttackKeys
        ?? keys.owned
        ?? 0,
      ) || 0,
    );
    keyMap[bossId] = Math.max(Number(keyMap[bossId] || 0), ownedTargetKeys);

    const sourceBossId = Number(keys.sourceBossId);
    const ownedSourceKeys = Math.max(0, Number(keys.ownedSourceKeys ?? 0) || 0);
    if (Number.isFinite(sourceBossId) && sourceBossId > 0) {
      keyMap[sourceBossId] = Math.max(Number(keyMap[sourceBossId] || 0), ownedSourceKeys);
    }

    if (keys.label) {
      keyLabelByBoss[bossId] = keys.label;
    }

    if (keys.openByKeychain) {
      openByKeychainBossIds.push(bossId);
    }
  }

  return {
    keys: keyMap,
    dailyWins: dailyWinsMap,
    dailyBossBattleLimit: fallbackAccount.dailyBossBattleLimit ?? null,
    lastLimitReset: fallbackAccount.lastLimitReset ?? null,
    openByKeychainBossIds,
    keyLabelByBoss,
  };
}

async function loadBossCategoryResponses(client) {
  const responses = [];

  for (const categoryId of CATEGORY_IDS) {
    if (responses.length > 0) {
      await sleep(150);
    }

    responses.push({
      categoryId,
      response: await client.bosses.list(categoryId),
    });
  }

  return responses;
}

function compareCatalogBosses(left, right) {
  if ((left.categoryId || 0) !== (right.categoryId || 0)) {
    return (left.categoryId || 0) - (right.categoryId || 0);
  }

  if ((left.sortIndex || 0) !== (right.sortIndex || 0)) {
    return (left.sortIndex || 0) - (right.sortIndex || 0);
  }

  return (left.id || 0) - (right.id || 0);
}

async function readCatalogFile(filePath) {
  try {
    const data = JSON.parse(await fs.readFile(filePath, "utf8"));
    return Array.isArray(data?.bosses) && data.bosses.length ? data : null;
  } catch {
    return null;
  }
}

function upgradeOldBossCatalog(latest, seed) {
  if (!latest || !seed) return latest || seed;
  // A partial refresh dates only the categories that the game actually sent.
  // Never bring retired bosses or combos back into a newer live category.
  const snapshotAt = Date.parse(latest.categoryCheckedAt ? latest.seedGeneratedAt : latest.generatedAt) || 0;
  const seedAt = Date.parse(seed.generatedAt);
  const present = new Set(latest.bosses.map(boss => Number(boss.categoryId)));
  const replace = new Set(seed.categories.map(row => Number(row.id)).filter(id =>
    !present.has(id) || (Number(latest.categoryCheckedAt?.[id]) || snapshotAt) < seedAt));
  if (!replace.size) return latest;

  const previous = new Map(latest.bosses.map(boss => [Number(boss.id), boss]));
  const bosses = latest.bosses.filter(boss => Number(boss.categoryId) > 0 && !replace.has(Number(boss.categoryId)));
  const keptIds = new Set(bosses.map(boss => Number(boss.id)));
  for (const boss of seed.bosses) {
    if (!replace.has(Number(boss.categoryId)) || keptIds.has(Number(boss.id))) continue;
    const saved = previous.get(Number(boss.id));
    if (!saved) {
      bosses.push(boss);
      continue;
    }
    // Preserve the account's counters and drops. Rebuild key rules and rewards
    // from the new list, including any boss that now grants a different key.
    const { attacks, keys, arrival, stashDrops, lastKiller, lastComboSolver } = saved;
    bosses.push({ ...boss, attacks, keys, arrival, stashDrops: stashDrops || boss.stashDrops, lastKiller, lastComboSolver });
  }
  const categories = new Map((latest.categories || []).map(row => [Number(row.id), row]));
  for (const row of seed.categories) {
    if (replace.has(Number(row.id)) || !categories.has(Number(row.id))) categories.set(Number(row.id), row);
  }
  const categoryCheckedAt = { ...latest.categoryCheckedAt };
  for (const id of replace) delete categoryCheckedAt[id];
  return {
    ...latest,
    seedGeneratedAt: seed.generatedAt,
    categoryCheckedAt,
    categories: [...categories.values()].sort((a, b) => a.id - b.id).map(row => ({
      ...row, count: bosses.filter(boss => Number(boss.categoryId) === Number(row.id)).length,
    })),
    bosses: bosses.sort(compareCatalogBosses),
  };
}

let seedCatalog;
async function loadFallbackCatalog() {
  const latest = await readCatalogFile(BOSS_CATALOG_LATEST_PATH);
  seedCatalog ??= await readCatalogFile(BOSS_CATALOG_SEED_PATH);
  return upgradeOldBossCatalog(latest, seedCatalog);
}

// A failed arrivals call or one unavailable category cannot undo changes in
// the others. Also handle concurrent snapshots from different UI instances.
function mergeCatalogSnapshots(previous, catalog, liveCategoryIds, requestedAt) {
  const categoryCheckedAt = { ...previous?.categoryCheckedAt };
  const accepted = new Set();
  for (const id of liveCategoryIds) {
    if (Number(categoryCheckedAt[id]) > requestedAt) continue;
    categoryCheckedAt[id] = requestedAt;
    accepted.add(id);
  }
  if (!accepted.size) return null;
  const fresh = catalog.bosses.filter((boss) => accepted.has(Number(boss.categoryId)));
  const ids = new Set(fresh.map((boss) => Number(boss.id)));
  const saved = (previous?.bosses || []).filter((boss) =>
    !accepted.has(Number(boss.categoryId)) && !ids.has(Number(boss.id)));
  const bosses = [...fresh, ...saved].sort(compareCatalogBosses);
  return {
    ...catalog,
    seedGeneratedAt: previous?.seedGeneratedAt || (previous?.source === "sanitized-boss-catalog" ? previous.generatedAt : undefined),
    categoryCheckedAt,
    categories: catalog.categories.map((row) => ({
      ...row, count: bosses.filter((boss) => Number(boss.categoryId) === Number(row.id)).length,
    })),
    bosses,
  };
}

async function saveLatestCatalogSnapshot(catalog, liveCategoryIds, requestedAt) {
  if (!liveCategoryIds.size) return;
  try {
    await locked(BOSS_CATALOG_LATEST_PATH, async () => {
      const previous = await loadFallbackCatalog();
      const next = mergeCatalogSnapshots(previous, catalog, liveCategoryIds, requestedAt);
      if (next) await writeJson(BOSS_CATALOG_LATEST_PATH, next);
    });
  } catch { /* The live view is still usable if local storage is unavailable. */ }
}

async function buildBossCatalog(client, options = {}) {
  const requestedAt = Date.now();
  const fast = Boolean(options.fast);
  const fallbackCatalog = await loadFallbackCatalog();
  const fallbackBosses = fallbackCatalog && Array.isArray(fallbackCatalog.bosses) ? fallbackCatalog.bosses : [];
  const fallbackBossById = new Map(
    fallbackBosses
      .filter((boss) => boss && boss.id !== undefined && boss.id !== null)
      .map((boss) => [Number(boss.id), boss]),
  );
  const fallbackAccount = fallbackCatalog && fallbackCatalog.account ? fallbackCatalog.account : null;
  const fallbackStats = buildFallbackPlayerStats(fallbackCatalog);

  const bootstrapResponse = await client.bosses.bootstrap();
  if (!fast) {
    await sleep(150);
  }
  const categoryResponses = fast ? [] : await loadBossCategoryResponses(client);
  const bootstrapSuccess = isSuccessfulGameResponse(bootstrapResponse);
  const bootstrap = bootstrapSuccess && bootstrapResponse && bootstrapResponse.data
    ? bootstrapResponse.data
    : {};
  const playerStats = bootstrap && bootstrap.playerStats ? bootstrap.playerStats : fallbackStats;
  const keyMap = playerStats && playerStats.keys ? playerStats.keys : {};
  const dailyWinsMap = playerStats && playerStats.dailyWins ? playerStats.dailyWins : {};
  const hasLiveDailyWins = bootstrapSuccess
    && bootstrap
    && bootstrap.playerStats
    && bootstrap.playerStats.dailyWins
    && typeof bootstrap.playerStats.dailyWins === "object";
  const openByKeychain = Array.isArray(playerStats && playerStats.openByKeychainBossIds)
    ? playerStats.openByKeychainBossIds.map((value) => Number(value))
    : [];
  const keyLabelByBoss = playerStats && playerStats.keyLabelByBoss ? playerStats.keyLabelByBoss : {};
  const stashDrops = bootstrapSuccess && Array.isArray(bootstrap && bootstrap.stashGearDrops)
    ? bootstrap.stashGearDrops
    : [];
  const lastKillers = bootstrapSuccess && bootstrap && bootstrap.lastKillers ? bootstrap.lastKillers : {};
  const listBlockedBySession = categoryResponses.every(({ response }) => isBossListBlockedResponse(response));
  const liveCategoryIds = new Set(
    categoryResponses
      .filter(({ response }) => {
        const data = response && response.data ? response.data : {};
        return isSuccessfulGameResponse(response) && Array.isArray(data.bosses)
          && data.bosses.length > 0 && data.bosses.every((item) => Number(item?.boss?.id) > 0);
      })
      .map(({ categoryId }) => categoryId),
  );
  const allCategoriesLive = CATEGORY_IDS.every((categoryId) => liveCategoryIds.has(categoryId));
  const missingCategoryIds = CATEGORY_IDS.filter((categoryId) => !liveCategoryIds.has(categoryId));

  const rawBossItems = categoryResponses.flatMap(({ categoryId, response }) => {
    const data = response && response.data ? response.data : {};
    const bosses = liveCategoryIds.has(categoryId) ? data.bosses : [];

    return bosses.map((item, index) => ({
      categoryId,
      sortIndex: index,
      item,
    }));
  });

  const bossTitleMap = buildBossTitleMap(rawBossItems, fallbackBosses);
  const keySourceCatalog = buildKeySourceCatalog(rawBossItems, fallbackBosses);
  const bossIds = rawBossItems.length > 0
    ? [
        ...rawBossItems.map(({ item }) => item && item.boss && item.boss.id).filter(Boolean),
        ...fallbackBosses
          .filter((boss) => missingCategoryIds.includes(Number(boss && boss.categoryId)))
          .map((boss) => boss && boss.id)
          .filter(Boolean),
      ]
    : fallbackBosses.map((boss) => boss && boss.id).filter(Boolean);
  if (!fast && bossIds.length > 0) {
    await sleep(150);
  }
  const arrivalsResponse = !fast && bossIds.length > 0 ? await client.bosses.arrivals(bossIds) : null;
  const arrivals = isSuccessfulGameResponse(arrivalsResponse)
    && arrivalsResponse
    && arrivalsResponse.data
    && Array.isArray(arrivalsResponse.data.items)
    ? arrivalsResponse.data.items
    : Array.isArray(fallbackCatalog && fallbackCatalog.arrivals)
      ? fallbackCatalog.arrivals
      : [];
  const arrivalMap = Object.fromEntries(
    arrivals
      .filter((item) => item && item.bossId !== undefined)
      .map((item) => [Number(item.bossId), item]),
  );

  const bossesFromLive = rawBossItems.map(({ categoryId, sortIndex, item }) => {
    const boss = item && item.boss ? item.boss : {};
    const fallbackBoss = fallbackBossById.get(Number(boss.id)) || null;
    const combos = item && item.combos ? item.combos : {};
    const comboLookup = buildComboLookupFromMap(combos);
    const comboModeKeys = Object.keys(comboLookup);
    const battleModeView = resolveBossBattleModes(boss, fallbackBoss, comboLookup);
    const battleModeKeys = battleModeView.battleModeKeys;
    const openByKeychainForBoss = openByKeychain.includes(Number(boss.id));
    const usedToday = resolveBossUsedToday(
      dailyWinsMap,
      boss.id,
      fallbackBoss && fallbackBoss.attacks ? fallbackBoss.attacks.usedToday : 0,
      { hasLiveDailyWins },
    );
    const dailyLimit = playerStats && playerStats.dailyBossBattleLimit !== undefined
      ? Number(playerStats.dailyBossBattleLimit) || 0
      : fallbackBoss && fallbackBoss.attacks && fallbackBoss.attacks.dailyLimit !== undefined
        ? fallbackBoss.attacks.dailyLimit
      : null;
    const baseRewardPerWin = getBossKeyRewardCount(boss);
    const rewardPerWin = getQualifiedBossKeyRewardCount(boss.id, baseRewardPerWin);
    const bonusKeysByDamage = getBossDamageBonusKeyCount(boss.id, baseRewardPerWin);
    const bonusKeyDamageTiers = getBossDamageBonusKeyTiers(boss.id, baseRewardPerWin);
    const liveBossStashDrops = stashDrops
      .filter((drop) => Number(drop && drop.bossId) === Number(boss.id))
      .map(normalizeDrop);

      return {
        id: boss.id,
        title: boss.title || null,
        categoryId,
        categoryKey: CATEGORY_BY_ID[categoryId] || `category_${categoryId}`,
        sortIndex,
        baseHp: boss.baseHp ?? null,
      battleTimeSec: boss.battleTimeSec ?? null,
      backgroundScene: boss.backgroundScene ?? null,
      titleImage: boss.titleImage ?? null,
      battleModeKeys,
      comboModeKeys,
      combos: comboLookup,
      modes: battleModeView.modes,
      ...normalizeKeyOffer(item),
      ...normalizeSoloDrop(item?.soloSetReward),
      globalReward: {
        ...normalizeGlobalDrop(boss.globalReward?.itemDrop),
        authority: boss.globalReward && boss.globalReward.authority !== undefined ? boss.globalReward.authority : null,
        keys: boss.globalReward && boss.globalReward.keys !== undefined ? boss.globalReward.keys : null,
        currencies: normalizeCurrencies(boss.globalReward && boss.globalReward.currencies),
      },
      attacks: {
        dailyLimit,
        usedToday,
        remainingToday: dailyLimit === null ? null : Math.max(0, dailyLimit - usedToday),
      },
      keys: buildBossKeysView({
        bossId: boss.id,
        baseRewardPerWin,
        bonusKeysByDamage,
        bonusKeyDamageTiers,
        rewardPerWin,
        keyMap,
        keyLabelByBoss,
        openByKeychain: openByKeychainForBoss,
        bossTitleMap,
        keySourceCatalog,
      }),
      arrival: arrivalMap[Number(boss.id)] || null,
      stashDrops: liveBossStashDrops.length > 0
        ? liveBossStashDrops
        : Array.isArray(fallbackBoss && fallbackBoss.stashDrops)
          ? fallbackBoss.stashDrops
          : [],
      lastKiller: lastKillers[boss.id] || fallbackBoss && fallbackBoss.lastKiller || null,
      lastComboSolver: item && item.lastComboSolver ? item.lastComboSolver : fallbackBoss && fallbackBoss.lastComboSolver || null,
    };
  });
  const bossesFromFallback = fallbackBosses.map((boss, index) => {
    const openByKeychainForBoss = openByKeychain.includes(Number(boss.id));
    const usedToday = resolveBossUsedToday(
      dailyWinsMap,
      boss.id,
      boss.attacks && boss.attacks.usedToday,
      { hasLiveDailyWins },
    );
    const dailyLimit = playerStats && playerStats.dailyBossBattleLimit !== undefined
      ? Number(playerStats.dailyBossBattleLimit) || 0
      : boss.attacks && boss.attacks.dailyLimit !== undefined
        ? boss.attacks.dailyLimit
      : null;
    const baseRewardPerWin = getBossKeyRewardCount(boss);
    const rewardPerWin = getQualifiedBossKeyRewardCount(boss.id, baseRewardPerWin);
    const bonusKeysByDamage = getBossDamageBonusKeyCount(boss.id, baseRewardPerWin);
    const bonusKeyDamageTiers = getBossDamageBonusKeyTiers(boss.id, baseRewardPerWin);
    const fallbackModes = Array.isArray(boss.modes) ? boss.modes : [];
    const comboLookup = resolveFallbackComboLookup(boss, fallbackModes);
    const comboModeKeys = Object.keys(comboLookup);

      return {
        id: boss.id,
        title: boss.title || null,
        categoryId: boss.categoryId,
        categoryKey: boss.categoryKey || CATEGORY_BY_ID[boss.categoryId] || `category_${boss.categoryId}`,
        sortIndex: Number.isFinite(Number(boss.sortIndex)) ? Number(boss.sortIndex) : index,
        baseHp: boss.baseHp ?? null,
      battleTimeSec: boss.battleTimeSec ?? null,
      backgroundScene: boss.backgroundScene ?? null,
      titleImage: boss.titleImage ?? null,
      battleModeKeys: Array.isArray(boss.battleModeKeys) ? boss.battleModeKeys : [],
      comboModeKeys,
      combos: comboLookup,
      modes: fallbackModes.map((mode) => ({ ...mode, combo: comboLookup[normalizeModeKey(mode?.key)] || null })),
      ...normalizeKeyOffer(boss),
      ...normalizeSoloDrop(boss.soloSetReward),
      globalReward: boss.globalReward || {
        authority: null,
        keys: null,
        currencies: [],
      },
      attacks: {
        dailyLimit,
        usedToday,
        remainingToday: dailyLimit === null ? null : Math.max(0, dailyLimit - usedToday),
      },
      keys: {
        ...buildBossKeysView({
          bossId: boss.id,
          baseRewardPerWin,
          bonusKeysByDamage,
          bonusKeyDamageTiers,
          rewardPerWin,
          keyMap,
          keyLabelByBoss,
          openByKeychain: openByKeychainForBoss,
          bossTitleMap,
          keySourceCatalog,
        }),
        label: keyLabelByBoss[boss.id] || (boss.keys ? boss.keys.label : null) || null,
      },
      arrival: arrivalMap[Number(boss.id)] || null,
      stashDrops: stashDrops.length
        ? stashDrops.filter((drop) => Number(drop && drop.bossId) === Number(boss.id)).map(normalizeDrop)
        : (boss.stashDrops || []).map(normalizeDrop),
      lastKiller: lastKillers[boss.id] || boss.lastKiller || null,
      lastComboSolver: boss.lastComboSolver || null,
    };
  });
  const fallbackCategoryIdSet = new Set(missingCategoryIds);
  const mixedBosses = [
    ...bossesFromLive,
    ...bossesFromFallback.filter((boss) => fallbackCategoryIdSet.has(Number(boss.categoryId))
      && !bossesFromLive.some((live) => Number(live.id) === Number(boss.id))),
  ].sort(compareCatalogBosses);
  const bosses = rawBossItems.length > 0 ? mixedBosses : bossesFromFallback.sort(compareCatalogBosses);
  const arrivalsSuccess = isSuccessfulGameResponse(arrivalsResponse);
  const catalogSource = rawBossItems.length === 0
    ? fallbackBosses.length > 0 ? "fallback" : "empty"
    : bootstrapSuccess && allCategoriesLive && arrivalsSuccess
      ? "live"
      : "mixed";
  const catalogFallbackReason = fast
    ? "fast_cache"
    : rawBossItems.length === 0 && listBlockedBySession
    ? "session_in_progress"
    : !bootstrapSuccess || !allCategoriesLive || !arrivalsSuccess
      ? "rate_limited"
      : null;
  const activeSession = bootstrapSuccess
    ? normalizeSession(bootstrap && bootstrap.session, bootstrap && (bootstrap.damageScaling ?? bootstrap.session?.damageScaling))
    : fallbackAccount && fallbackAccount.activeSession
      ? fallbackAccount.activeSession
      : null;
  const friendDamage = bootstrapSuccess
    ? normalizeFriendDamage(bootstrap && bootstrap.friendDamage)
    : fallbackAccount && fallbackAccount.friendDamage
      ? fallbackAccount.friendDamage
      : null;
  const talentState = bootstrapSuccess
    ? normalizeTalentState(bootstrap && bootstrap.talentState)
    : fallbackAccount && fallbackAccount.talentState
      ? fallbackAccount.talentState
      : null;
  const weaponStatsEffective = bootstrapSuccess
    ? normalizeWeaponStats(bootstrap && bootstrap.weaponStatsEffective)
    : fallbackAccount && fallbackAccount.weaponStatsEffective
      ? fallbackAccount.weaponStatsEffective
      : null;

  const pendingReward = bootstrapSuccess ? displayBossReward(bootstrap) : null;
  const catalog = {
    generatedAt: new Date().toISOString(),
    categoryCheckedAt: {
      ...fallbackCatalog?.categoryCheckedAt,
      ...Object.fromEntries([...liveCategoryIds].map((id) => [id, requestedAt])),
    },
    account: {
      catalogSource,
      catalogFallbackReason,
      state: bootstrapSuccess ? bootstrap.state ?? null : fallbackAccount && fallbackAccount.state ? fallbackAccount.state : null,
      hasReward: Boolean(pendingReward?.ready),
      claimReady: Boolean(pendingReward?.ready),
      pendingReward,
      sessionActive: Boolean(activeSession),
      activeSession,
      friendDamage,
      talentState,
      weaponStatsEffective,
      dailyBossBattleLimit: playerStats && playerStats.dailyBossBattleLimit !== undefined
        ? Number(playerStats.dailyBossBattleLimit) || 0
        : null,
      totalUsedToday: null,
      totalOwnedKeys: sumValues(keyMap),
      lastLimitReset: playerStats && playerStats.lastLimitReset ? playerStats.lastLimitReset : null,
      keyLabelByBoss,
      openByKeychainBossIds: openByKeychain,
    },
    categories: Object.entries(CATEGORY_BY_ID).map(([id, key]) => ({
      id: Number(id),
      key,
      count: bosses.filter((boss) => boss.categoryId === Number(id)).length,
    })),
    arrivals,
    bosses,
  };

  await saveLatestCatalogSnapshot(catalog, liveCategoryIds, requestedAt);

  return catalog;
}

function buildBossLimitsView(catalog) {
  return {
    generatedAt: catalog.generatedAt,
    account: catalog.account,
    bosses: catalog.bosses.map((boss) => ({
      id: boss.id,
      title: boss.title,
      categoryId: boss.categoryId,
      categoryKey: boss.categoryKey,
      battleModeKeys: boss.battleModeKeys,
      comboModeKeys: boss.comboModeKeys || [],
      ownedKeys: boss.keys.owned,
      ownedAttackKeys: boss.keys.ownedAttackKeys ?? boss.keys.owned,
      ownedTargetKeys: boss.keys.ownedTargetKeys ?? null,
      requiredKeysForAttack: boss.keys.requiredForAttack,
      keySourceBossId: boss.keys.sourceBossId,
      keySourceBossTitle: boss.keys.sourceBossTitle,
      keySourceLabel: boss.keys.sourceLabel,
      ownedSourceKeys: boss.keys.ownedSourceKeys,
      missingKeysForAttack: boss.keys.missingForAttack,
      bypassedForAttack: boss.keys.bypassedForAttack,
      rewardKeysPerWin: boss.keys.rewardPerWin,
      dailyLimit: boss.attacks.dailyLimit,
      usedToday: boss.attacks.usedToday,
      remainingToday: boss.attacks.remainingToday,
      openArrival: Boolean(boss.arrival && boss.arrival.isOpen),
      arrivalWindowEndUtc: boss.arrival ? boss.arrival.windowEndUtc : null,
    })),
  };
}

module.exports = {
  CATEGORY_BY_ID,
  buildBossCatalog,
  buildBossLimitsView,
  loadFallbackCatalog,
  normalizeDamageScaling,
  __test: {
    normalizeDamageScaling,
    normalizeModeRewards,
    normalizeSoloDrop,
    normalizeGlobalDrop,
    normalizeSession,
    buildKeySourceCatalog,
    getPersistedKeyRequirement,
    loadFallbackCatalog,
    upgradeOldBossCatalog,
    normalizeCombo,
    normalizeKeyOffer,
    mergeCatalogSnapshots,
    buildComboLookupFromMap,
    resolveFallbackComboLookup,
    resolveBossBattleModes,
    resolveBossUsedToday,
  },
};
