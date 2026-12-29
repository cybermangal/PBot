"use strict";

const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked } = require("./local-store");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "prison-parts");
// The two in-game panels use the same order, not consecutive prison IDs.
// Run counts are hints only. Ownership always comes from the eight flags.
const ZONES = [1, 4, 5, 7, 8, 10, 11, 13];
const MOBILE = { flag: "isMobileCollected", runs: [4, 6, 6, 5, 7, 6, 10, 10] };
const ESCAPE = { flag: "isEscapeReady", runs: [3, 3, 4, 8, 6, 14, 7, 10] };

function describeParts(kind, response) {
  const definition = kind === "mobile" ? MOBILE : kind === "escape" ? ESCAPE : null;
  if (!definition) throw new Error("Выберите мобилу или побег.");
  const root = response?.data;
  const data = root?.data || root;
  if (response?.ok !== true || root?.success === false || data?.success === false
    || typeof data?.[definition.flag] !== "boolean") return null;
  const done = data[definition.flag];
  const parts = ZONES.map((prisonId, index) => ({
    prisonId, runs: definition.runs[index], received: done || data[`part${index + 1}Unlocked`],
  }));
  if (parts.some(part => typeof part.received !== "boolean")) return null;
  const count = parts.filter(item => item.received).length;
  // Collection posts have no price parameter. Never submit the mobile
  // request with a partial set when the player confirmed one cigarette.
  const price = done ? null : count === ZONES.length ? { currency: "cigarettes", amount: 1 }
    : kind === "mobile" ? { currency: "soap", amount: 200 } : null;
  return { kind, parts, count, done, price };
}

async function readGroup(client, kind) {
  if (kind === "mobile") return describeParts(kind, await client.mobile.progress());
  if (kind === "escape") return describeParts(kind, await client.mobile.escapeProgress());
  throw new Error("Неизвестный комплект.");
}

async function getPrisonPartsWithClient(client) {
  const [mobile, escape] = await Promise.allSettled([readGroup(client, "mobile"), readGroup(client, "escape")]);
  for (const result of [mobile, escape]) {
    if (["AUTH_REQUIRED", "AUTH_SESSION_CHANGED"].includes(result.reason?.code)) throw result.reason;
  }
  return { mobile: mobile.value || null, escape: escape.value || null };
}

async function assemblePrisonPartsWithClient(client, selfUserId, options = {}, directory = storage) {
  if (!/^[1-9]\d*$/.test(String(selfUserId)) || String(selfUserId) !== String(options.expectedAccountId)) {
    throw new Error("Сменился аккаунт. Обновите список деталей.");
  }
  const { kind } = options;
  const dryRun = options.dryRun !== false;
  const execute = async () => {
    const group = await readGroup(client, kind);
    if (!group) throw new Error("Игра не вернула полный список деталей. Обновите вкладку.");
    if (group.done) return { group, dryRun, applied: false, message: "Уже собрано." };
    if (!group.price) throw new Error("Сначала соберите все предметы для побега.");
    const { currency, amount } = group.price;
    if (!dryRun && (options.expectedCurrency !== currency || options.expectedCost !== amount
      || options.expectedCount !== group.count)) {
      throw new Error("Изменился комплект или цена. Обновите список и проверьте условия.");
    }
    const init = await client.players.init();
    const available = init?.data?.currencies?.[currency];
    if (!init?.ok || init.data?.success === false || !Number.isSafeInteger(available)) {
      throw new Error("Не удалось проверить баланс. Сборка отменена.");
    }
    if (dryRun) return { group, dryRun, applied: false, allowed: available >= amount };
    if (available < amount) throw new Error(currency === "soap" ? "Не хватает мыла." : "Нужна одна папироса.");
    const result = kind === "mobile" ? await client.mobile.collect() : await client.mobile.escapeCollect();
    if (!result?.ok || result.data?.success !== true) {
      throw new Error("Игра не подтвердила сборку. Проверьте комплект перед повторной попыткой.");
    }
    return {
      dryRun: false, applied: true,
      group: describeParts(kind, { ok: true, data: { [kind === "mobile" ? MOBILE.flag : ESCAPE.flag]: true } }),
      message: kind === "mobile" ? "Мобила собрана." : "Побег подготовлен.",
    };
  };
  return dryRun ? execute() : locked(path.join(directory, String(selfUserId)), execute);
}

module.exports = { describeParts, getPrisonPartsWithClient, assemblePrisonPartsWithClient };
