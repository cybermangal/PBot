"use strict";

const { createHash } = require("node:crypto");
const { rewards, withEventLock } = require("./event-offers");

// Order of the "already received" flags in smuggling/state.
const codes = ["F", "P", "B", "A"];
const variants = new Map([
  ["cigarettes", ["cigsPerRuble", "cigsPerPaper"]],
  ["sugar", ["sugarPerRuble", "sugarPerPaper"]],
]);
const lootFields = {
  rubles: ["rubles"], sugar: ["sugar"], cigarettes: ["cigarettes"], soap: ["soap"],
  paper: ["paper"], chefir: ["chefir"], chips: ["chips", "pokerChips"], stew: ["stew", "stewBalance"],
  poison: ["poisonCount"], gunshot: ["gunshotCount"], knife: ["knifeCount"],
};
const changed = "Условия обмена, состав набора или баланс изменились. Обновите предложения Менялы.";
const wrongAccount = "Сменился аккаунт. Обновите события.";
const unavailable = "Не удалось получить условия Менялы. Обновите события.";
const uncertain = "Игра не подтвердила операцию. Обновите предложения Менялы и проверьте баланс перед повтором.";
const errors = new Map([
  ["not_enough_rubles", "Не хватает рублей."], ["not_enough_sugar", "Не хватает сахара."],
  ["not_enough_cigarettes", "Не хватает папирос."], ["already_bought", "Набор уже куплен."],
  ["already_claimed", "Подарок уже получен."], ["event_not_active", "Меняла уже уехал."],
  ["no_event", "Меняла сейчас не принимает обмены."],
]);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const object = v => v && typeof v === "object" && !Array.isArray(v);

function dataOf(response, fallback) {
  const root = response?.data;
  const data = root?.data ?? root;
  const code = data?.error?.code ?? data?.error ?? data?.code ?? root?.error?.code ?? root?.error ?? root?.code;
  if (!response?.ok || !object(data) || [root, data].some(v => v.success === false || v.ok === false || v.error)
    || errors.has(code)) throw new Error(errors.get(code) || fallback);
  return data;
}

function timestamp(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const numeric = Number(value);
  const ms = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(value);
  return Number.isSafeInteger(ms) && ms > 0 && ms < 8.64e15 ? ms : null;
}

function contents(loot) {
  if (!object(loot)) return [];
  const items = [];
  for (const [type, fields] of Object.entries(lootFields)) {
    const value = fields.map(key => loot[key]).find(n => n != null);
    if (value == null || value === 0) continue;
    if (!count(value)) return [];
    items.push({ type, value });
  }
  return rewards(items);
}

async function readMerchant(client, selfUserId, { verify = false } = {}) {
  const account = String(selfUserId);
  if (!/^[1-9]\d*$/.test(account)) throw new Error(wrongAccount);
  const state = dataOf(await client.smuggling.state(), unavailable);
  const event = state.event;
  const nextStartAt = timestamp(state.nextStartAtUtc);
  const away = { selfUserId: account, active: false, nextStartAt };
  if (state.active === false) return away;
  if (state.active !== true || !object(event)) throw new Error(unavailable);
  const userId = state.user?.userId ?? state.userId;
  if (userId != null && String(userId) !== account) throw new Error(wrongAccount);

  const now = Date.now();
  const start = timestamp(event.startAtUtc ?? event.startsAtUtc ?? event.startsAt ?? state.startAtUtc);
  const end = timestamp(event.endAtUtc ?? event.endsAtUtc ?? event.endsAtUnix ?? event.endsAt ?? state.endAtUtc ?? state.endsAtUtc);
  if (start && start > now) return { ...away, nextStartAt: start };
  if (end && end <= now) return away;
  const from = String(event.variant || "").toLowerCase();
  const fields = variants.get(from);
  const keys = ["rubles", "paper", ...(fields ? [from] : [])];
  const wallet = state.user?.balances;
  let me;
  if (verify || !end || keys.some(key => count(wallet?.[key]) == null)) {
    me = dataOf(await client.players.init(), "Не удалось проверить баланс у Менялы.");
    if (String(me.userId) !== account) throw new Error(wrongAccount);
  }
  const seconds = count(me?.smugglingTimeLeftSec ?? state.timeLeftSec);
  const until = end ?? (seconds != null ? now + seconds * 1000 : null);
  if (seconds === 0 || (until != null && until <= Date.now())) return away;
  const balances = {};
  for (const key of keys) {
    const balance = count(wallet?.[key]);
    const current = count(me?.currencies?.[key]);
    if (verify && balance != null && current !== balance) throw new Error(changed);
    balances[key] = current ?? balance;
  }

  // Bind each confirmation to a visit and its relevant balances. A relative
  // countdown drifts between reads and must not become part of the quote.
  const visit = [account, event.id ?? event.runId, start, end];
  if (!visit.slice(1).some(Boolean)) visit.push(Math.floor((now + 3 * 3600000) / 86400000));
  const quote = (...terms) => createHash("sha256").update(JSON.stringify([visit, ...terms])).digest("hex").slice(0, 32);
  const exchanges = fields ? ["rubles", "paper"].map((to, index) => {
    const rate = count(event.rates?.[fields[index]]) || null;
    const max = rate && balances[from] != null ? Math.min(9999999, Math.floor(balances[from] / rate)) : null;
    return { to, rate, max, choice: max > 0 ? quote(from, to, rate, balances[from], balances[to]) : null };
  }) : [];
  const offers = [];
  for (const [index, code] of codes.entries()) {
    const loot = event.offersLoot?.[code];
    if (!loot && state.prices?.[code] == null) continue;
    const items = contents(loot);
    const bought = Array.isArray(state.offers) && typeof state.offers[index] === "boolean" ? state.offers[index] : null;
    // Only the gift can be claimed without a price. A missing price on a
    // paid tier is never permission to claim or buy anything.
    const price = count(state.prices?.[code] ?? (code === "F" ? 0 : null));
    const valid = code === "F" ? price === 0 : price > 0 && balances.rubles != null;
    offers.push({
      code, title: index ? "Набор " + index : "Подарок", price, rewards: items, bought,
      choice: valid && items.length && bought === false ? quote(code, price, items, balances.rubles) : null,
    });
  }
  return { selfUserId: account, active: true, until, from: fields ? from : null, balances, exchanges, offers };
}

async function actMerchant(client, selfUserId, options = {}, { checkAccount, directory } = {}) {
  const account = String(selfUserId);
  if (!/^[1-9]\d*$/.test(account) || String(options.expectedAccountId) !== account) throw new Error(wrongAccount);
  const { choice, quantity, expectedCost } = options;
  if (typeof choice !== "string" || !/^[a-f0-9]{32}$/.test(choice) || count(expectedCost) == null
    || !count(quantity) || quantity > 9999999) throw new Error("Проверьте количество и стоимость у Менялы.");
  const dryRun = options.dryRun !== false;
  const execute = async () => {
    const view = await readMerchant(client, account, { verify: true });
    if (!view.active) throw new Error("Меняла сейчас недоступен. Обновите события.");
    const exchange = view.exchanges.find(row => row.choice === choice);
    const offer = view.offers.find(row => row.choice === choice);
    if (!exchange && (!offer || quantity !== 1)) throw new Error(changed);
    const currency = exchange ? view.from : "rubles";
    const cost = exchange ? quantity * exchange.rate : offer.price;
    if (!Number.isSafeInteger(cost) || cost !== expectedCost) throw new Error(changed);
    if (exchange && quantity > exchange.max) throw new Error("Недостаточно ресурсов для обмена.");
    if (offer && cost > view.balances.rubles) throw new Error("Не хватает рублей.");
    const granted = exchange ? rewards([{ type: exchange.to, value: quantity }]) : offer.rewards;
    const plan = { selfUserId: account, dryRun, currency, cost, granted };
    if (dryRun) return { ...plan, applied: false };
    await checkAccount?.();
    if (view.until && view.until <= Date.now()) throw new Error(changed);
    let response;
    try {
      if (exchange) response = await client.smuggling.exchange({ to: exchange.to, amountFrom: cost });
      else if (offer.code === "F") response = await client.smuggling.claim();
      else response = await client.smuggling.buy({ code: offer.code });
    } catch (error) {
      if (["AUTH_REQUIRED", "AUTH_SESSION_CHANGED"].includes(error.code)) throw error;
      throw new Error(uncertain);
    }
    const result = dataOf(response, uncertain);
    const success = (result.success ?? response.data.success) === true;
    if (exchange) {
      if (!success || (result.to != null && result.to !== exchange.to)
        || (result.amountFrom != null && result.amountFrom !== cost)
        || (result.amountTo != null && result.amountTo !== quantity)) throw new Error(uncertain);
    } else {
      const obtained = result.offers?.[codes.indexOf(offer.code)];
      if ((result.code != null && result.code !== offer.code) || (result.offers != null ? obtained !== true : !success)) {
        throw new Error(uncertain);
      }
    }
    return { ...plan, applied: true };
  };
  return dryRun ? execute() : withEventLock(account, execute, directory);
}

module.exports = { readMerchant, actMerchant };
