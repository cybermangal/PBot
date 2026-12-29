const { readJson, writeJson } = require("./local-store");

function getLootContainerWearableItems(entry) {
  const rewards = entry && entry.rewards && typeof entry.rewards === "object" ? entry.rewards : {};
  return [
    ...(Array.isArray(rewards.clothing) ? rewards.clothing : []),
    ...(Array.isArray(rewards.tattoos) ? rewards.tattoos : []),
  ].filter(Boolean);
}

function buildLootContainerStats(history = [], previous = {}) {
  const parcels = (Array.isArray(history) ? history : [])
    .filter((entry) => entry && entry.kind === "parcel")
    .sort((left, right) => Date.parse(left.openedAt || "") - Date.parse(right.openedAt || ""));
  let currentDryStreak = Number(previous.currentDryStreak) || 0;
  let maxDryStreak = Number(previous.maxDryStreak) || 0;
  const totalOpened = (Number(previous.totalOpened) || 0) + parcels.length;
  let withWearable = Number(previous.withWearable) || 0;
  let lastItem = previous.lastItem || null;
  for (const entry of parcels) {
    const wearables = getLootContainerWearableItems(entry);
    if (wearables.length > 0) {
      withWearable += 1;
      currentDryStreak = 0;
      const item = wearables[wearables.length - 1];
      lastItem = {
        at: entry.openedAt || null,
        type: item.type || null,
        id: item.id || null,
        name: item.name || item.label || null,
      };
    } else {
      currentDryStreak += 1;
      maxDryStreak = Math.max(maxDryStreak, currentDryStreak);
    }
  }
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    coverageStartedAt: previous.coverageStartedAt || parcels[0]?.openedAt || null,
    totalOpened,
    withWearable,
    withoutWearable: Math.max(0, totalOpened - withWearable),
    currentDryStreak,
    maxDryStreak,
    dropPercent: totalOpened > 0 ? Math.round((withWearable / totalOpened) * 10_000) / 100 : 0,
    lastItem,
  };
}

// The old shared journal did not record account IDs. Never assign its contents
// to the first person to open the panel after the update.
async function readLootHistory(file) {
  const saved = await readJson(file, null);
  const history = Array.isArray(saved?.history) ? saved.history.filter(Boolean).slice(0, 50) : [];
  const stats = saved?.stats?.version === 1 ? saved.stats : buildLootContainerStats(history);
  return { history, stats };
}

// Called under the same account lock as the purchase. Retain the counters
// when old receipts leave the list and commit both in a single rename.
async function recordLootReceipt(file, current, entry) {
  const next = {
    history: [entry, ...current.history].slice(0, 50),
    stats: entry.kind === "parcel" ? buildLootContainerStats([entry], current.stats) : current.stats,
  };
  await writeJson(file, next);
  return next;
}

module.exports = { buildLootContainerStats, readLootHistory, recordLootReceipt };
