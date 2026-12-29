"use strict";

const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked } = require("./local-store");
const { buildPobegView } = require("./pobeg-view");
const { describeParts } = require("./prison-parts");
const { normalizeCheckpoints } = require("./prison-runner");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "pobeg");
const rules = new Map();
const inFlight = new Set();
const lastHit = new Map();

const messages = new Map([
  ["stale_step", "В бою уже другой ход."], ["stale_node", "Отряд уже перешёл дальше."],
  ["stale_run", "Попытка изменилась."], ["stale_level", "Уровень бойца изменился."],
  ["run_in_progress", "Побег уже идёт."], ["run_timed_out", "Время побега истекло."],
  ["escape_parts_required", "Сначала соберите вещи для побега."],
  ["authority_too_low", "Не хватает авторитета."], ["rate_limited", "Слишком частые действия."],
  ["busy", "Игра ещё обрабатывает предыдущий ход."], ["run_over", "Попытка уже завершена."],
  ["bad_hero", "Боец недоступен."], ["hero_fallen", "Боец выбыл."],
  ["operation_voided", "Игра отменила операцию."], ["not_loaded", "Данные события устарели."],
  ["no_run", "Сейчас нет активного побега."], ["no_battle", "Бой уже завершён."],
  ["insufficient_funds", "Не хватает валюты."], ["not_enough_resources", "Не хватает ресурсов."],
]);

function dataOf(response, fail) {
  const root = response?.data;
  const data = root?.data ?? root;
  if (!response?.ok || root?.success === false || data?.success === false || root?.ok === false || data?.ok === false
    || root?.error || data?.error || !data || typeof data !== "object" || messages.has(data.code)) {
    const code = data?.code || data?.error?.code || data?.error || root?.code;
    const message = messages.get(response?.status === 429 ? "rate_limited" : code);
    throw new Error(message ? message + " Обновите побег." : fail);
  }
  return data;
}

async function loadRules(client, account, force = false) {
  // Rules are public. State, top and balances are always fetched separately.
  const key = client.baseUrl ? client.baseUrl + "/" + account : client;
  const old = rules.get(key);
  if (!force && old && old.until > Date.now()) return old.value;
  const value = dataOf(await client.pobeg.config(), "Игра не вернула правила побега.");
  if (!Array.isArray(value.heroes) || !value.run?.squadSize) throw new Error("Игра изменила правила побега.");
  if (rules.size > 50) rules.clear();
  rules.set(key, { value, until: Date.now() + 5 * 60_000 });
  return value;
}

async function readState(client) {
  return dataOf(await client.pobeg.state(), "Игра не вернула состояние побега.");
}

async function readPobeg(client, selfUserId, { refresh = false } = {}) {
  const response = await client.pobeg.state();
  const payload = response?.data?.data || response?.data;
  const reason = payload?.code || payload?.error?.code || payload?.error;
  if (response?.status === 404 || ["event_not_active", "no_event"].includes(reason)) {
    return { selfUserId: String(selfUserId), inactive: true };
  }
  const state = dataOf(response, "Не удалось загрузить побег.");
  const config = await loadRules(client, selfUserId, refresh === true || refresh === "true");
  return buildPobegView(config, state, selfUserId).view;
}

async function readPobegTop(client, selfUserId) {
  const data = dataOf(await client.pobeg.top(), "Рейтинг побега недоступен.");
  if (!Array.isArray(data.top)) throw new Error("Игра не вернула список рекордов.");
  const place = row => ({
    place: Number.isSafeInteger(row?.place) && row.place > 0 ? row.place : null,
    km: Number.isSafeInteger(row?.bestKm) && row.bestKm >= 0 ? row.bestKm : null,
  });
  const rows = data.top.slice(0, 100).map(row => ({
    ...place(row), name: typeof row?.nickname === "string" ? row.nickname.slice(0, 100) : "",
    mine: String(selfUserId) === String(row?.userId),
  })).filter(row => row.place !== null && row.km !== null);
  return { selfUserId: String(selfUserId), self: place(data.self), rows };
}

function nightCost(checkpoints, progress, left) {
  if (!left) return 0;
  if (!Array.isArray(checkpoints) || !checkpoints.length || !checkpoints.every(p =>
    Number.isSafeInteger(p.clicksRequired) && p.clicksRequired > 0 && Number.isSafeInteger(p.energyCost) && p.energyCost > 0)) return null;
  const index = progress.nightCurrentCheckpoint;
  const done = progress.nightClicksInCheckpoint;
  if (!Number.isSafeInteger(index) || index < 0 || index >= checkpoints.length
    || !Number.isSafeInteger(done) || done < 0 || done > checkpoints[index].clicksRequired) return null;
  return checkpoints.reduce((sum, p, i) => sum + p.energyCost *
    (left * p.clicksRequired - (i < index ? p.clicksRequired : i === index ? done : 0)), 0);
}

// A full plan takes several reads and is only requested on demand. A lost
// response or a missing progress field must never turn into zero completed runs.
async function readPobegPlan(client, selfUserId, cachedCosts) {
  const group = describeParts("escape", await client.mobile.escapeProgress());
  if (!group) throw new Error("Игра не вернула список деталей побега.");
  const areas = group.done || group.price ? [] : dataOf(await client.prisons.all(), "Не удалось получить зоны.").prisons;
  const costs = String(cachedCosts?.selfUserId) === String(selfUserId) ? cachedCosts.prisons : [];
  const zones = [];
  for (const part of group.parts) {
    if (part.received) continue;
    const { prisonId, runs } = part;
    const zone = areas?.find(z => z.id === prisonId);
    const row = { prisonId, name: String(zone?.name || "Зона № " + prisonId), required: runs,
      unlocked: zone?.isUnlocked === true, completed: null, left: null, energy: null };
    zones.push(row);
    if (!row.unlocked) continue;
    const r = await client.players.prisonDetail(prisonId, { retryOnRateLimit: false });
    if (r?.status === 429) throw new Error("Игра ограничила запросы. Проверьте ходки позже.");
    const p = r?.data?.data || r?.data;
    if (!r?.ok || r.data?.success === false || p?.success === false || p?.prisonId !== prisonId
      || !Number.isSafeInteger(p.nightRuns) || p.nightRuns < 0) continue;
    row.completed = p.nightRuns;
    row.left = Math.max(0, runs - row.completed);
    let checkpoints = costs?.find(z => z.prisonId === prisonId)?.night?.checkpoints;
    if (!checkpoints?.length && row.left) {
      const night = await client.players.prisonCheckpoints(prisonId, { isDay: false, retryOnRateLimit: false });
      if (night?.status === 429) throw new Error("Игра ограничила запросы. Проверьте ходки позже.");
      if (night?.ok) checkpoints = normalizeCheckpoints(night);
    }
    row.energy = nightCost(checkpoints, p, row.left);
  }
  const total = key => zones.some(z => z[key] === null) ? null : zones.reduce((sum, z) => sum + z[key], 0);
  return {
    selfUserId: String(selfUserId), unlocked: group.count, required: group.parts.length, done: group.done,
    price: group.price, zones, runs: total("left"), energy: total("energy"),
  };
}

function summary(result) {
  const reward = result.reward || result.claim?.reward || {};
  const items = [];
  for (const [kind, amounts] of Object.entries({ resources: reward.resources, currencies: reward.currencies, weapons: reward.weapons })) {
    for (const [key, amount] of Object.entries(amounts || {})) {
      if (/^[a-zA-Z0-9_]{1,35}$/.test(key) && Number.isSafeInteger(amount) && amount > 0) items.push({ kind, key, amount });
    }
  }
  for (const key of ["tattoos", "clothing"]) {
    if (Array.isArray(reward[key]) && reward[key].length) items.push({ kind: "items", key, amount: reward[key].length });
  }
  return { items, km: Number.isSafeInteger(result.result?.km) ? result.result.km : null,
    record: result.result?.newRecord === true };
}

function resultConfirmed(kind, body, result) {
  // A generic OK, an old turn or a different battle can never authorize
  // another automatic hit. Require the exact battle and proof of progress.
  if (kind === "hit") {
    const next = result.battle;
    return next?.battleId === body.battleId && (["win", "lose"].includes(next.result)
      || (Number.isSafeInteger(next.seq) && next.seq > body.seq));
  }
  if (kind === "squad" && Array.isArray(result.squad)) return result.squad[body.slot - 1] === body.heroId;
  if (result.hero?.heroId != null && body.heroId != null && result.hero.heroId !== body.heroId) return false;
  if (result.success === true || result.ok === true) return true;
  switch (kind) {
    case "recruit": case "train": case "specialize": case "skill": case "unlock":
      return result.hero?.heroId === body.heroId || Array.isArray(result.heroes);
    case "finish": return result.result?.km != null || result.run === null;
    case "chest": case "pack": return !!(result.reward || result.resources);
    default: return !!(result.run || result.claim || result.mission || result.reward);
  }
}

async function actPobeg(client, selfUserId, options = {}, directory = storage) {
  const account = String(selfUserId);
  if (!/^[1-9]\d*$/.test(account) || String(options.expectedAccountId) !== account) {
    throw new Error("Сменился аккаунт. Обновите побег.");
  }
  if (typeof options.choice !== "string" || !/^[a-f0-9]{32}$/.test(options.choice)) {
    throw new Error("Выберите доступное действие побега.");
  }
  const dryRun = options.dryRun !== false;
  const execute = async () => {
    const current = await readState(client);
    let config = await loadRules(client, account);
    let command = buildPobegView(config, current, account).commands.get(options.choice);
    // Re-read prices derived only from config when a purchase is about to
    // be made. A price supplied by the UI is never used in a game request.
    if (command && ["recruit", "specialize", "pack", "chest", "unlock", "buff", "revive"].includes(command.kind)) {
      config = await loadRules(client, account, true);
      command = buildPobegView(config, current, account).commands.get(options.choice);
    }
    if (!command) throw new Error("Условия, цена или ход изменились. Обновите побег.");
    const { kind, body, button } = command;
    const cost = button.cost;
    if (cost?.amount > 0 && ["soap", "cigarettes", "sugar"].includes(cost.key)) {
      const me = dataOf(await client.players.init(), "Не удалось проверить баланс.");
      const balance = me.currencies?.[cost.key];
      if (!Number.isSafeInteger(balance)) throw new Error("Не удалось проверить баланс.");
      if (balance < cost.amount) throw new Error("Не хватает валюты для этого действия.");
    }
    if (dryRun) return { selfUserId: account, dryRun: true, applied: false, button };
    if (kind === "hit") {
      const cooldown = Math.max(500, Number(config.run?.hitCooldownMs) || 0);
      if (Date.now() - (lastHit.get(account) || 0) < cooldown) throw new Error("Ещё рано бить. Дождитесь следующего хода.");
      lastHit.set(account, Date.now());
    }
    const uncertain = "Игра не подтвердила действие. Обновите побег перед повтором.";
    let response;
    try {
      response = await client.pobeg.perform(kind, body);
    } catch (error) {
      if (["AUTH_REQUIRED", "AUTH_SESSION_CHANGED"].includes(error.code)) throw error;
      throw new Error(uncertain);
    }
    const result = dataOf(response, uncertain);
    if (!resultConfirmed(kind, body, result)) throw new Error(uncertain);
    const answer = { selfUserId: account, dryRun: false, applied: true, button, ...summary(result) };
    // Hits carry the next turn. Use it for the visible battle, then validate
    // the sequence against live state before sending another hit.
    try {
      let state;
      if (kind === "hit" && result.battle?.battleId === body.battleId
        && Array.isArray(result.battle.fighters) && result.battle.result == null && result.remainingSeconds != null) {
        state = { ...current, run: { ...current.run, battle: result.battle, status: result.status ?? current.run.status,
          remainingSeconds: result.remainingSeconds, expiresAt: result.expiresAt ?? current.run.expiresAt } };
      } else {
        state = await readState(client);
      }
      const view = buildPobegView(config, state, account).view;
      const battle = view.run?.battle;
      if (kind === "hit" && battle?.battleId === body.battleId && !battle.result && !(battle.seq > body.seq)) {
        answer.warning = "Ход принят. Обновите бой, чтобы получить следующий ход.";
      } else answer.view = view;
    } catch (error) {
      if (error?.code === "AUTH_SESSION_CHANGED") throw error;
      answer.warning = "Действие выполнено. Обновите побег, чтобы увидеть результат.";
    }
    return answer;
  };
  if (dryRun) return execute();
  if (inFlight.has(account)) throw new Error("Дождитесь завершения предыдущего действия побега.");
  inFlight.add(account);
  try { return await locked(path.join(directory, account), execute); }
  finally { inFlight.delete(account); }
}

module.exports = { readPobeg, readPobegTop, readPobegPlan, actPobeg };
