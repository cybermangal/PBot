"use strict";

const path = require("node:path");
const { createHash } = require("node:crypto");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked } = require("./local-store");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "event-offers");
const inFlight = new Set();
const categories = new Map([
  ["damage", "Урон"], ["keys", "Ключи"], ["loot", "Ништяки"], ["pobeg", "Побег"],
]);
const boxes = new Map([
  ["pacansky", "Пацанский"], ["blatnoy", "Блатной"], ["avtoritetny", "Авторитетный"], ["vorovskoy", "Воровской"],
]);
const labels = new Map([
  ["poison", "Яд"], ["gunshot", "Самопал"], ["knife", "Финка"], ["chips", "Фишки"],
  ["fortune_tickets", "Билеты фортуны"], ["stew", "Тушёнка"], ["chefir", "Чифир"],
  ["rubles", "Рубли"], ["paper", "Бумага"], ["signet", "Печатки"], ["ore_signet", "Руда"],
  ["soap", "Мыло"], ["sugar", "Сахар"], ["cigarettes", "Папиросы"], ["hides", "Нычки"],
  ["pobeg_food", "Еда"], ["pobeg_pills", "Таблетки"], ["pobeg_savings", "Заначки"], ["pobeg_stashes", "Тайники"],
]);
const messages = new Map([
  ["no_event", "Акция закончилась."], ["event_not_active", "Акция недоступна."],
  ["window_inactive", "Срок акции истёк."], ["busy", "Игра ещё обрабатывает запрос."],
  ["wrong_step", "Номер доступного набора изменился."], ["tab_completed", "Все наборы этой вкладки куплены."],
  ["tab_unavailable", "Вкладка пока закрыта."], ["run_in_progress", "Сначала закончите побег."],
  ["escape_parts_required", "Сначала соберите вещи для побега."],
  ["authority_too_low", "Для побега не хватает авторитета."],
  ["not_enough_soap", "Не хватает мыла."], ["already_bought", "В этой акции уже выбран один ящик."],
  ["sold_out", "Этот ящик уже раскупили."],
]);
const uncertain = "Игра не подтвердила покупку. Обновите предложения и проверьте баланс перед повтором.";
const changed = "Акция, цена, награды или доступный набор изменились. Обновите предложения.";
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const positive = n => count(n) > 0 ? n : null;
const id = value => typeof value === "string" && /^[a-z0-9_-]{1,60}$/i.test(value) ? value : null;
const title = value => typeof value === "string" ? value.trim().slice(0, 100) : "";
const list = value => Array.isArray(value) ? value : [];

function gameData(response, failure) {
  const root = response?.data;
  const data = root?.data ?? root;
  const code = data?.code || data?.error?.code || data?.error || root?.code || root?.error?.code
    || root?.error || data?.message || root?.message;
  if (!response?.ok || root?.ok === false || root?.success === false || root?.error || !data
    || typeof data !== "object" || data.success === false || data.ok === false || data.error || messages.has(code)) {
    throw new Error(messages.get(code) || failure);
  }
  return data;
}

function rewards(source, granted = false) {
  const items = list(source).map(item => {
    const type = id(item?.type ?? item?.Type)?.toLowerCase();
    const value = positive(item?.value ?? item?.Value);
    if (!type || !value) return null;
    if (type === "key") {
      const keyId = positive(item.keyId ?? item.KeyId ?? item.keyID);
      const boss = title(item.bossTitle);
      if (!keyId && !boss) return null;
      return { type, label: "Ключ · " + (boss || "босс №" + keyId), keyId, value };
    }
    if (type === "item") {
      const info = item.itemInfo ?? item.ItemInfo;
      return { type, label: title(info?.title || info?.name) || "Предмет №" + value, itemId: value, value: 1 };
    }
    return { type, label: labels.get(type) || title(item.title) || type, value };
  });
  // Never offer a purchase with part of its contents missing from the preview.
  if (!granted && items.includes(null)) throw new Error("Игра вернула неполный состав набора.");
  return items.filter(Boolean);
}

function huckster(data) {
  const tabs = list(data.tabs);
  if (!tabs.length || new Set(tabs.map(tab => tab?.id)).size !== tabs.length) throw new Error(changed);
  return tabs.map(tab => {
    const tabId = id(tab?.id);
    const bought = count(tab?.bought);
    const steps = list(tab?.steps).slice().sort((a, b) => a?.stepIndex - b?.stepIndex);
    const available = tab?.available !== false && !tab?.unavailableReason;
    if (!tabId || bought == null || (available && !steps.length) || (steps.length && bought > steps.length)) throw new Error(changed);
    return {
      id: tabId, title: categories.get(tabId) || title(tab.title) || tabId, bought,
      reason: available ? null : messages.get(tab.unavailableReason) || messages.get("tab_unavailable"),
      rows: steps.map((step, index) => {
        const stepIndex = positive(step?.stepIndex);
        const taken = index < bought;
        if (stepIndex !== index + 1 || (step.bought != null && step.bought !== taken)) throw new Error(changed);
        const canBuy = available && !data.completed && !taken && index === bought && step.available !== false;
        return {
          title: "Набор " + stepIndex, stepIndex, price: count(step.price), rewards: rewards(step.rewards),
          status: taken ? "bought" : canBuy ? "ready" : "locked",
          command: { tabId, stepIndex },
        };
      }),
    };
  });
}

function limited(data) {
  const items = list(data.packages);
  if (!items.length || new Set(items.map(item => item?.id)).size !== items.length) throw new Error(changed);
  return [{ id: "boxes", rows: items.map(item => {
    const packageId = id(item?.id);
    const remaining = count(item?.remaining);
    const globalLimit = count(item?.globalLimit);
    if (!packageId || (item.remaining != null && remaining == null) || (item.globalLimit != null && globalLimit == null)) {
      throw new Error(changed);
    }
    const sold = item.soldOut === true || remaining === 0;
    const locked = data.completed || data.boughtPackageId != null || item.available === false
      || (globalLimit != null && remaining == null) || (remaining == null && item.soldOut !== false);
    return {
      title: boxes.get(packageId) || title(item.title) || packageId, price: count(item.price),
      rewards: rewards(item.rewards), remaining, globalLimit,
      status: data.boughtPackageId === packageId ? "bought" : sold ? "sold" : locked ? "locked" : "ready",
      command: { packageId },
    };
  }) }];
}

function wholesale(data) {
  const step = data.step ?? data.Step;
  const stepIndex = positive(data.currentStep ?? step?.id ?? step?.Id);
  if (!step || !stepIndex) throw new Error(changed);
  const pool = list(step.randomRewards ?? step.RandomRewards).flatMap(group =>
    Array.isArray(group?.options) ? group.options.map(option => option?.reward) : [group]);
  return [{ id: "wholesale", rows: [{
    title: "Набор " + stepIndex, price: count(step.priceSoap ?? step.PriceSoap),
    rewards: rewards(step.fixedRewards ?? step.FixedRewards), possible: rewards(pool),
    status: (data.active ?? data.Active) === true ? "ready" : "locked", command: { stepIndex },
  }] }];
}

function raid(data) {
  return [{ id: "raid", rows: ["poison", "gunshot"].map(weapon => {
    const percent = data.percents?.[weapon];
    const value = count(data.counts?.[weapon]);
    if (!Number.isFinite(percent) || percent < 0 || value == null) throw new Error(changed);
    return { title: weapon === "poison" ? "Урон яда" : "Урон самопала", price: count(data.priceSoap),
      rewards: [{ type: weapon, label: labels.get(weapon), value }], percent,
      status: data.canChoose === true && !data.selected ? "ready" : "locked", command: { weapon } };
  }) }];
}

const shops = new Map([
  ["huckster_offer", huckster], ["global_limited_offer", limited],
  ["opt_wholesale", wholesale], ["opt_wholesale2", wholesale], ["raid", raid],
]);

async function loadOffer(client, account, type) {
  const parse = shops.get(type);
  if (!parse) throw new Error("Неизвестная акция.");
  const response = await client.eventOffers.read(type);
  const absent = { view: { selfUserId: account, type, inactive: true }, commands: new Map() };
  const error = response?.data?.error?.code || response?.data?.error || response?.data?.code;
  if (response?.status === 204 || ([400, 404].includes(response?.status)
    && (["no_event", "event_not_active", "window_inactive"].includes(error)
      || (response.status === 404 && parse === wholesale && !response.data)))) return absent;
  const data = gameData(response, "Не удалось получить предложения. Обновите события.");
  const now = Date.now();
  const end = positive(data.endsAtUnix ?? data.EndsAtUnix ?? data.offerEndsAt);
  const seconds = count(data.timeLeftSec ?? data.TimeLeftSec);
  const until = end ? end * 1000 : seconds != null ? now + seconds * 1000 : null;
  const runId = positive(data.runId);
  if ((data.active ?? data.Active) === false || data.available === false || data.isActive === false
    || positive(data.startsAtUnix) * 1000 > now || ["closed", "scheduled", "upcoming", "claim", "ended"].includes(data.status)
    || (until != null && until <= now) || (parse === raid && data.offerOpen !== true)
    || (parse === wholesale && (data.completed ?? data.Completed))) return absent;
  if (!until || !Number.isSafeInteger(until) || until > 8.64e15 || ([huckster, limited].includes(parse) && !runId)) {
    throw new Error(changed);
  }
  const groups = parse(data);
  const commands = new Map();
  for (const group of groups) {
    for (const row of group.rows) {
      const command = row.command;
      delete row.command;
      if (row.price == null || !(row.rewards.length || row.possible?.length)) row.status = "unknown";
      if (row.status !== "ready") continue;
      // Bind the confirmation to what was shown. Other players buying boxes
      // can change the remaining count without changing this purchase.
      const quote = [account, type, runId, end, command, row.price, row.rewards, row.possible, row.percent];
      row.choice = createHash("sha256").update(JSON.stringify(quote)).digest("hex").slice(0, 32);
      commands.set(row.choice, { command, row });
    }
  }
  return { view: { selfUserId: account, type, until, runId, groups }, commands };
}

async function readEventOffer(client, selfUserId, type) {
  return (await loadOffer(client, String(selfUserId), type)).view;
}

function confirmed(type, command, result) {
  switch (type) {
    case "huckster_offer":
      return (!result.tabId || result.tabId === command.tabId)
        && (result.bought === true || result.bought === command.stepIndex);
    case "global_limited_offer": return result.packageId === command.packageId;
    case "raid": return (result.selected?.weapon ?? result.selected?.Weapon ?? result.choice?.weapon) === command.weapon;
    default: return result.success === true;
  }
}

async function buyEventOffer(client, selfUserId, options = {}, { directory = storage, checkAccount } = {}) {
  const account = String(selfUserId);
  if (!/^[1-9]\d*$/.test(account) || String(options.expectedAccountId) !== account) {
    throw new Error("Сменился аккаунт. Обновите события.");
  }
  const { type, choice, expectedPrice } = options;
  if (!shops.has(type) || typeof choice !== "string" || !/^[0-9a-f]{32}$/.test(choice) || count(expectedPrice) == null) {
    throw new Error("Выберите доступный набор и проверьте цену.");
  }
  const dryRun = options.dryRun !== false;
  const execute = async () => {
    const me = gameData(await client.players.init(), "Не удалось проверить баланс мыла.");
    if (String(me.userId) !== account) throw new Error("Сменился аккаунт. Обновите события.");
    const soap = count(me.currencies?.soap);
    if (soap == null) throw new Error("Не удалось проверить баланс мыла.");
    const { view, commands } = await loadOffer(client, account, type);
    const selected = commands.get(choice);
    if (!selected || selected.row.price !== expectedPrice) throw new Error(changed);
    if (soap < expectedPrice) throw new Error("Не хватает мыла.");
    if (dryRun) return { selfUserId: account, dryRun: true, applied: false, price: expectedPrice };
    await checkAccount?.();
    if (view.until <= Date.now()) throw new Error(changed);
    let response;
    try {
      response = await client.eventOffers.buy(type, selected.command);
    } catch (error) {
      if (["AUTH_SESSION_CHANGED", "AUTH_REQUIRED"].includes(error.code)) throw error;
      throw new Error(uncertain);
    }
    const result = gameData(response, uncertain);
    if (!confirmed(type, selected.command, result)) throw new Error(uncertain);
    return { selfUserId: account, applied: true, dryRun: false, soapSpent: count(result.soapSpent),
      granted: rewards(result.granted, true) };
  };
  return dryRun ? execute() : withEventLock(account, execute, directory);
}

async function withEventLock(account, execute, directory = storage) {
  if (inFlight.has(account)) throw new Error("Дождитесь завершения предыдущей покупки.");
  inFlight.add(account);
  try { return await locked(path.join(directory, account), execute); }
  finally { inFlight.delete(account); }
}

module.exports = { readEventOffer, buyEventOffer, withEventLock, rewards };
