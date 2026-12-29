"use strict";

const names = new Map([
  ["door_breaker", "Взлом"], ["lets_cook", "Пора варить"], ["battle_train", "По этапу"],
  ["otrabotka", "Отработка"], ["sani", "Санки"], ["pobeg", "Побег"], ["sugar_chests", "Ящики за сахар"],
  ["boss_chests", "Ящики за боссов"], ["birthday_cake", "Праздничный торт"],
  ["huckster_offer", "Предложение Барыги"], ["global_limited_offer", "Ящики за мыло"],
  ["opt_wholesale", "Оптовая закупка"], ["opt_wholesale2", "Оптовая закупка II"], ["raid", "Рейд"],
]);
const shops = new Set(["huckster_offer", "global_limited_offer", "opt_wholesale", "opt_wholesale2"]);
const ended = new Set(["ended", "expired", "closed", "finished", "inactive", "disabled"]);
const claim = new Set(["claim", "claim_only", "reward"]);
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function time(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? ms : null;
}

function seasonRow(row, now) {
  if (!row || typeof row !== "object" || row.active === false || row.isActive === false) return null;
  const status = String(row.status || row.phase || "").toLowerCase();
  if (ended.has(status)) return null;
  const rawType = String(row.type || "").slice(0, 60).toLowerCase();
  const type = rawType === "limited_offer" ? "global_limited_offer" : rawType;
  if (!type && !row.title && !row.name) return null;
  const title = names.get(type) || String(row.title || row.name || type).trim().slice(0, 90);
  const startsAt = time(row.startsAt);
  const endsAt = time(row.endsAt ?? row.activeUntil ?? row.endsAtUnix);
  const claimUntil = time(row.claimUntil);
  const rewardOnly = claim.has(status) || (endsAt && endsAt <= now && claimUntil && claimUntil > now);
  const deadline = rewardOnly ? (claimUntil || endsAt) : endsAt;
  if (deadline && now >= deadline) return null;
  const upcoming = !rewardOnly && ((startsAt && startsAt > now) || ["scheduled", "upcoming"].includes(status));
  const phase = rewardOnly ? "claim" : upcoming ? "upcoming"
    : status === "active" || status === "offer" || row.active === true || row.isActive === true ? "active" : "listed";
  const entry = { type, title, phase, until: upcoming ? startsAt : deadline };
  if (phase === "active" && (shops.has(type) || (type === "raid" && status === "offer"))) {
    entry.shop = row.available !== false;
    if (counter(row.runId) > 0) entry.runId = row.runId;
  }
  return entry;
}

function seasonOffers(init, now = Date.now()) {
  const events = [];
  for (const [row, type] of [
    [init?.optZack ?? init?.optWholesale, "opt_wholesale"],
    [init?.optZack2 ?? init?.optWholesale2, "opt_wholesale2"],
    [init?.raid, "raid"],
  ]) {
    if (!row || typeof row !== "object" || !Object.keys(row).length || row.available === false
      || (row.completed ?? row.Completed) === true) continue;
    const seconds = counter(row.status === "offer" ? row.offerTimeLeftSec ?? row.timeLeftSec : row.timeLeftSec ?? row.TimeLeftSec);
    if (seconds === 0 && type === "raid") continue;
    const event = seasonRow({ ...row, type, active: row.active ?? row.Active,
      endsAt: time(row.endsAt ?? row.endsAtUnix ?? row.EndsAtUnix ?? row.offerEndsAt)
        ?? (seconds != null ? now + seconds * 1000 : null) }, now);
    if (event) events.push(event);
  }
  return events;
}

function sledProgress(raw) {
  if (!raw?.runId && !raw?.phase) return null;
  const tokenValues = Object.values(raw.tokens || {}).filter(value => counter(value) != null);
  return {
    level: counter(raw.level), points: counter(raw.points), breath: counter(raw.breath),
    details: counter(raw.details), durability: counter(raw.sled?.durability), maxDurability: counter(raw.sled?.maxDurability),
    tokens: tokenValues.length ? tokenValues.reduce((value, n) => value + n, 0) : null,
    racing: Boolean(raw.race), streak: counter(raw.streak),
  };
}

function dataOf(response) {
  const data = response?.data;
  if (!response?.ok || !data || data.success === false || data.ok === false || data.error
    || data.data?.success === false) return null;
  return data.data || data;
}

function noEvent(response) {
  return [400, 404].includes(response?.status)
    && ["no_event", "window_inactive", "event_not_active"].includes(response.data?.error || response.data?.code);
}

// Guild and cooking have independent schedules. Never use an empty
// seasonal feed to decide that their actions are unavailable.
async function readSeason(client, now = Date.now()) {
  const response = await client.get("/api/events/active");
  const raw = noEvent(response) ? [] : dataOf(response)?.events;
  if (!Array.isArray(raw)) throw new Error("Игра не вернула список сезонных событий.");
  const events = [];
  for (const item of raw) {
    const entry = seasonRow(item, now);
    if (!entry || entry.type === "lets_cook" || entry.type === "shodnyak") continue;
    if (entry.type === "sani" && ["active", "claim"].includes(entry.phase)) {
      try {
        const result = await client.get("/api/sani/state");
        if (noEvent(result)) continue;
        const state = dataOf(result);
        entry.progress = sledProgress(state);
        if (entry.progress) {
          const latest = seasonRow({ ...item, status: state.phase || item.status,
            endsAt: state.activeUntil ?? item.endsAt, claimUntil: state.claimUntil ?? item.claimUntil }, now);
          if (!latest) continue;
          Object.assign(entry, latest);
        }
      } catch (error) {
        if (["AUTH_REQUIRED", "AUTH_SESSION_CHANGED"].includes(error.code)) throw error;
        entry.progress = null;
      }
    }
    events.push(entry);
  }
  return { events, checkedAt: now };
}

async function readBoardBonuses(client) {
  const buffs = dataOf(await client.shodnyak.buffs());
  if (!Array.isArray(buffs?.catalog)) throw new Error("Игра не вернула список усилений.");
  return {
    catalog: buffs.catalog.map(row => ({
      from: counter(row.fromPlace), to: counter(row.toPlace),
      options: (Array.isArray(row.options) ? row.options : []).map(value => ({
        title: String(value.title || "").slice(0, 70), description: String(value.description || "").slice(0, 200),
        duration: counter(value.durationSeconds), active: !!value.buffId && value.buffId === buffs.active?.buffId,
      })),
    })).filter(row => row.from && row.to && row.options.length),
  };
}

module.exports = { readSeason, seasonOffers, readBoardBonuses };
