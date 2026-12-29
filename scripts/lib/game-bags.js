"use strict";

const { diceChests } = require("../../ui/mini-games");
const { gameAssetUrl } = require("./game-assets");

// Only dice publishes its offers in state. The other prices and the order of
// the cases come from the game client (2026-12-25). IDs are one-based.
const sources = {
  poker: {
    label: "Покер", path: "/api/poker/state", action: "poker-bag",
    offers: [[500, "pink_matches"], [1000, "pink_matches"], [1500, "pink_matches"]],
    open: id => [`/api/poker/box/open?caseId=${id}`, null],
  },
  wheel: {
    label: "Фортуна", path: "/api/wheel/state", action: "wheel-bag",
    offers: [[140, "blue_matches"], [300, "blue_matches"], [600, "blue_matches"], [1200, "blue_matches"]],
    open: id => ["/api/wheel/open-case", { caseId: id }],
  },
  dice: {
    label: "Кости", path: "/api/dice/state", action: "dice-chest",
    open: id => ["/api/dice/chest/open", { chestId: id }],
  },
  fartovy: {
    label: "Фартовый", path: "/api/slots-game/info", action: "fartovy-bag",
    offers: [[120, "red_matches"], [300, "orange_matches"], [450, "red_matches"]],
    open: id => ["/api/slots-game/open-chest", { chestId: id }],
  },
};

const matchKeys = {
  pink_matches: ["pinkMatches", "pink_matches"],
  blue_matches: ["blueMatches", "blue_matches", "fortune_matches"],
  black_matches: ["blackMatches", "black_matches"],
  orange_matches: ["slotsOrenge", "slotsOrange", "orangeMatches", "orange_matches", "slots_orenge", "slots_orange"],
  red_matches: ["slotsRed", "redMatches", "red_matches", "slots_red"],
};

function matchBalance(currency, state, wallet) {
  for (const source of [state?.balances, state, wallet]) {
    if (!source) continue;
    for (const key of matchKeys[currency]) {
      const raw = source[key];
      if (raw == null || raw === "") continue;
      if (typeof raw !== "number" && !(typeof raw === "string" && /^\d+$/.test(raw.trim()))) return null;
      const amount = Number(raw);
      return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
    }
  }
  return null;
}

function gameBagGroup(mode, state, running) {
  const { label, offers } = sources[mode];
  const entries = mode === "dice"
    ? diceChests(state || {}).map(({ chestId, cost }) => ({ id: chestId, cost, currency: "black_matches" }))
    : offers.map(([cost, currency], index) => ({ id: index + 1, cost, currency }));
  const balances = {};
  const currencies = entries.length ? entries.map(entry => entry.currency) : ["black_matches"];
  for (const currency of new Set(currencies)) balances[currency] = matchBalance(currency, state);
  const issue = !state ? "Не удалось получить данные игры. Обновите сумки."
    : !entries.length ? "Игра не вернула список сундуков."
    : Object.values(balances).every(amount => amount === null) ? "Игра не вернула баланс спичек. Обновите сумки."
    : running ? "Сначала остановите автоплей этой игры."
    : mode === "fartovy" && state.bonusActive ? "Сначала завершите бонусную игру."
    : null;
  const bags = entries.map(({ id, cost, currency }) => {
    const balance = balances[currency];
    const lockReason = issue || (balance === null ? "Баланс спичек неизвестен" : null);
    return {
      family: "games", mode, bagId: String(id),
      title: `${label} · ${mode === "dice" ? "сундук" : "сумка"} №${id}`,
      cost, currency, balance, lockReason, unlocked: !lockReason, canOpen: !lockReason && balance >= cost,
    };
  });
  return { mode, label, balances, bags, issue };
}

const amountKeys = ["authority", "cigarettes", "sugar", "hides"];

function isGameBagReceipt(envelope, data) {
  if (!data || typeof data !== "object" || !Object.keys(data).length || envelope?.error
    || data.error || data.success === false || data.ok === false) return false;
  return envelope?.success === true || envelope?.ok === true || data.success === true || data.ok === true
    || ["reward", "rewards", "granted", "randomRewards", "tattoo", "newBalances"].some(key => data[key] != null)
    || [...amountKeys, "hidesTotal", "tattooId"].some(key => Number(data[key]) > 0);
}

// Dice sends the amounts at the top level. Cases from the other games
// return rewards, hidesTotal and a separate tattoo preview.
function gameBagOutcome(data, outcome) {
  const amounts = {};
  const reward = outcome.reward;
  const rewards = Array.isArray(reward) ? reward : [reward];
  for (const key of amountKeys) {
    const amount = Number(key === "hides" ? data.hidesTotal ?? data.hides : data[key]);
    if (Number.isSafeInteger(amount) && amount > 0 && !rewards.some(item =>
      item?.[key] != null || (item?.currencyType ?? item?.currency ?? item?.type) === key)) {
      amounts[key] = amount;
    }
  }
  if (Object.keys(amounts).length) {
    const typed = reward?.currencyType ?? reward?.currency ?? reward?.type;
    outcome.reward = Array.isArray(reward) || typed || (reward && typeof reward !== "object")
      ? [...rewards, amounts] : { ...reward, ...amounts };
  }
  const tattoo = data.tattoo || data.granted?.tattoo;
  const id = Number(data.tattooId ?? tattoo?.id ?? data.granted?.tattooId);
  if (Number.isSafeInteger(id) && id > 0) {
    const items = outcome.rewardWearables;
    const cached = items.find(item => item.type === "tattoo" && item.id === id);
    outcome.rewardWearables = items.filter(item => item !== cached);
    if (data.tattooNew !== false) {
      outcome.rewardWearables.push({
        type: "tattoo", id, name: tattoo?.name || cached?.name || `Наколка №${id}`,
        setName: tattoo?.setName || cached?.setName || null,
        imageUrl: gameAssetUrl(tattoo?.cardPreviewUrl) || gameAssetUrl(tattoo?.imageUrl) || cached?.imageUrl || null,
      });
    }
  }
  return outcome;
}

module.exports = { sources, matchBalance, gameBagGroup, isGameBagReceipt, gameBagOutcome };
