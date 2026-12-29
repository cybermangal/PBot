const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked, readJson, writeJson } = require("./local-store");
const { gameAssetUrl } = require("./game-assets");
const { readWearableCatalogCache } = require("./wearable-catalog");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "vorkuta");
const count = value => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)))
  && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const name = value => typeof value === "string" ? value.trim().slice(0, 130) : "";

function payloadOf(response) {
  const body = response?.data;
  return body?.data && typeof body.data === "object" ? body.data : body || {};
}

function remaining(data) {
  return count(data?.vboxLeft) ?? count(data?.newBalances?.vbox);
}

function isNoVorkutaBoxesResponse(response, payload = payloadOf(response)) {
  const status = Number(response?.status);
  if (!response || [401, 403, 429].includes(status) || status >= 500) return false;
  const failed = response.ok === false || response.data?.success === false || payload?.success === false;
  if (!failed) return false;
  if (remaining(payload) === 0) return true;
  const message = [payload, response.data].flatMap(x => [x?.code, x?.error, x?.message, x?.reason]).filter(Boolean).join(" ");
  return /(?:not[_\s-]*enough|insufficient|нет|законч|недостаточ).*?(?:vbox|ящик|воркут)|no[_\s-]*vbox|(?:vbox|ящик|воркут).*?(?:not[_\s-]*enough|insufficient|empty|нет|законч)/i.test(message);
}

function normalizeBox(data, catalog) {
  const rewards = {};
  for (const [rawKey, rawAmount] of Object.entries(data.rewards || {})) {
    const key = rawKey.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
    const amount = count(rawAmount);
    if (!amount || !/^[a-z][a-z0-9_]{0,50}$/.test(key) || /token|cookie|secret|initdata|user|signature|session|password|hash|constructor/i.test(key)) continue;
    rewards[key] = (rewards[key] || 0) + amount;
  }
  const hidesTotal = count(data.hidesTotal) ?? count(rewards.hides) ?? 0;
  delete rewards.hides;
  const gear = Array.isArray(data.stashGearReward) ? data.stashGearReward : [];
  const stashGearReward = gear.filter(x => x && typeof x === "object").map(item => ({
    id: count(item.id),
    name: name(item.name) || name(item.title),
    image: gameAssetUrl(item.image) || gameAssetUrl(item.imageUrl),
    qty: count(item.qty) || 1,
  }));
  const tattoo = data.tattoo;
  const id = count(tattoo?.id) || count(data.tattooId);
  const known = id && catalog?.items?.find(i => i.type === "tattoo" && count(i.id) === id);
  return {
    success: true, opened: true, vboxLeft: remaining(data), rewards, stashGearReward,
    hidesTotal,
    tattoo: id ? {
      id,
      name: name(tattoo?.name) || name(tattoo?.title) || name(known?.name),
      image: gameAssetUrl(tattoo?.cardPreviewUrl) || gameAssetUrl(tattoo?.imageUrl) || gameAssetUrl(known?.imageUrl),
    } : null,
  };
}

async function balance(client) {
  const response = await client.players.init({ rateLimitRetries: 0 });
  if (!response?.ok || response?.data?.success === false) return null;
  return count(payloadOf(response).currencies?.vbox);
}

const empty = () => ({ success: false, opened: false, reason: "no_vbox", vboxLeft: 0 });

// Exactly one game request per box. The first request checks the live balance.
// A short-lived receipt in the shared account directory lets the next click in
// the same series use the last confirmed remainder across local UI instances.
async function openBox(client, selfUserId, options = {}, directory = storage) {
  if (!/^[1-9]\d*$/.test(String(selfUserId)) || String(options.expectedAccountId) !== String(selfUserId)) {
    throw new Error("Аккаунт изменился. Откройте ящики заново.");
  }
  const dryRun = options.dryRun !== false;
  const expected = count(options.expectedCount);
  if (!dryRun && expected === null) throw new Error("Обновите количество ящиков Воркуты.");
  const file = path.join(directory, String(selfUserId) + ".json");
  const task = async () => {
    const receipt = !dryRun ? await readJson(file, null).catch(() => null) : null;
    const age = Date.now() - receipt?.at;
    // Invalidate before posting so a lost response never leaves a usable receipt.
    if (receipt) await writeJson(file, null);
    const available = options.continuing === true && receipt && age >= 0 && age < 15_000 && receipt.left === expected
      ? expected : await balance(client);
    if (available === null) throw new Error("Игра не вернула количество ящиков. Обновите баланс.");
    if (dryRun) return { dryRun, opened: false, vboxLeft: available, allowed: available > 0 };
    if (available === 0) return empty();
    if (available !== expected) return { success: false, opened: false, reason: "balance_changed", vboxLeft: available };
    let response;
    try { response = await client.vbox.open(); }
    catch (error) {
      if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
      throw new Error("Игра не ответила. Ящик мог открыться. Проверьте остаток. Запрос не повторялся.");
    }
    const data = payloadOf(response);
    if (isNoVorkutaBoxesResponse(response, data)) return empty();
    if (!response?.ok || response.data?.success === false || data.success !== true) {
      throw new Error(response?.status === 429 ? "Игра просит подождать. Проверьте остаток чуть позже."
        : "Игра не подтвердила открытие ящика. Проверьте остаток.");
    }
    const catalog = data.tattoo || data.tattooId ? await readWearableCatalogCache({ allowStale: true }).catch(() => null) : null;
    const result = normalizeBox(data, catalog);
    if (result.vboxLeft === null) result.vboxLeft = await balance(client).catch(() => null);
    if (result.vboxLeft === available - 1) {
      await writeJson(file, { at: Date.now(), left: result.vboxLeft }).catch(() => {});
    }
    return result;
  };
  return dryRun ? task() : locked(file, task);
}

module.exports = { openBox, normalizeBox, isNoVorkutaBoxesResponse };
