"use strict";

const { normalizeStashDashboard } = require("./misc-dashboard");

const stashKey = ({ prisonId, collectionId, itemId }) => [prisonId, collectionId, itemId].join(":");
const hasValidIds = row => [row?.prisonId, row?.collectionId, row?.itemId].every(n => Number.isSafeInteger(n) && n > 0);

function inspectStashes(response) {
  const data = response?.data;
  if (!response?.ok || !Array.isArray(data?.collections) || data.success === false
    || (data.collections.length && !data.playerProgress?.data)) {
    throw new Error("Игра не вернула коллекции нычек. Обновите список.");
  }
  const dashboard = normalizeStashDashboard(response);
  const props = data.playerProgress || {};
  const rawWish = Array.isArray(props.wishlist) ? props.wishlist : [];
  const wished = new Set(rawWish.filter(item => item && typeof item === "object").map(stashKey));
  const limit = Number(data.wishlistMaxItems);
  const available = Array.isArray(props.wishlist) && Number.isSafeInteger(limit) && limit >= 0;
  let duplicates = 0;
  const items = [];
  for (const zone of data.collections) {
    for (const set of zone.collections || []) {
      const counts = props.data?.[zone.prisonid]?.[set.id]?.items || {};
      for (const item of set.items || []) {
        const ids = { prisonId: Number(zone.prisonid), collectionId: Number(set.id), itemId: Number(item.id) };
        if (!hasValidIds(ids)) continue;
        const count = Number(counts[item.id] || 0);
        if (!Number.isSafeInteger(count) || count < 0) continue;
        duplicates += Math.max(0, count - 1);
        const wanted = wished.has(stashKey(ids));
        if (available && (count === 0 || wanted)) {
          items.push({ ...ids, wanted, count, zone: zone.prison, name: set.name });
        }
      }
    }
  }
  return { ...dashboard, duplicates, wishlist: { available, count: rawWish.length, limit: available ? limit : 0, items } };
}

async function changeStashWish(client, accountId, options) {
  const { prisonId, collectionId, itemId, wanted } = options;
  const ids = { prisonId, collectionId, itemId };
  if (!hasValidIds(ids) || typeof wanted !== "boolean") throw new Error("Не удалось определить нычку.");
  const { wishlist } = inspectStashes(await client.collection.full(accountId, { throttle: false }));
  if (!wishlist.available) throw new Error("Игра не вернула список желаний.");
  const match = wishlist.items.find(row => stashKey(row) === stashKey(ids));
  if (!match || match.wanted === wanted || wanted && match.count > 0) {
    throw new Error("Коллекция изменилась. Обновите нычки.");
  }
  if (wanted && wishlist.count >= wishlist.limit) throw new Error("Список желаний заполнен.");
  if (options.dryRun === true) return { ok: true, dryRun: true, wanted };
  const method = wanted ? "wishlistAdd" : "wishlistRemove";
  const result = await client.collection[method]({ userId: accountId, ...ids });
  if (!result.ok || result.data?.success === false || result.data?.data?.success === false) {
    throw new Error(result.data?.message || result.data?.error || "Игра отклонила изменение списка желаний.");
  }
  return { ok: true, wanted };
}

function checkTransfer(accountId, { recipientId, count }) {
  if (typeof recipientId !== "string" || !/^[1-9]\d{0,19}$/.test(recipientId) || String(accountId) === recipientId) {
    throw new Error("Укажите ID другого игрока.");
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error("Выберите от 1 до 100 нычек.");
}

module.exports = { changeStashWish, inspectStashes, checkTransfer };
