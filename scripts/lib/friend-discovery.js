const { createAtomicJsonStore } = require("./automation-state");

const DEFAULT_MINUTES = 360;
const GUILDS_PER_SOURCE = 5;
const validInterval = n => Number.isInteger(n) && n >= 5 && n <= 10_080;
const timestamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

function normalize(value) {
  return {
    version: count(value.version),
    enabled: value.enabled === true,
    intervalMinutes: validInterval(value.intervalMinutes) ? value.intervalMinutes : DEFAULT_MINUTES,
    nextRunAt: timestamp(value.nextRunAt),
    lastRunAt: timestamp(value.lastRunAt),
    retryAt: timestamp(value.retryAt),
    guildOffset: count(value.guildOffset),
    added: count(value.added),
    known: count(value.known),
    unavailable: (Array.isArray(value.unavailable) ? value.unavailable : [])
      .filter(source => typeof source === "string" && /^[a-z-]+$/.test(source)).slice(0, 40),
    lastError: value.lastError ? String(value.lastError).slice(0, 180) : null,
  };
}

// Separate from invitation/acceptance rules. This clock runs in the local
// server for the active account, even with no browser tabs open.
function createFriendDiscovery({ filePath, collect, now = Date.now }) {
  const store = createAtomicJsonStore({ filePath, normalize, label: "автосбора игроков" });
  let active = null;
  const iso = ms => new Date(ms).toISOString();
  const schedule = (at, retryAt) => iso(Math.max(at, Date.parse(retryAt) || 0));

  async function status() {
    const { guildOffset, ...settings } = await store.load();
    return { ...settings, running: Boolean(active) };
  }

  async function update({ enabled, intervalMinutes, expectedVersion }) {
    if (typeof enabled !== "boolean" || !validInterval(intervalMinutes)) {
      throw new Error("Укажите интервал автосбора от 5 до 10 080 минут.");
    }
    await store.save(current => {
      if (expectedVersion != null && expectedVersion !== current.version) {
        throw new Error("Настройки автосбора изменились. Обновите список игроков.");
      }
      const last = current.enabled && Date.parse(current.lastRunAt);
      return { enabled, intervalMinutes, nextRunAt: enabled
        ? schedule(last ? last + intervalMinutes * 60_000 : now(), current.retryAt) : null };
    });
    if (!enabled && active) active.cancelled = true;
    return status();
  }

  async function tick() {
    const state = await store.load();
    if (active || !state.enabled || Date.parse(state.nextRunAt) > now() || Date.parse(state.retryAt) > now()) return;
    const run = active = { cancelled: false };
    try {
      let result;
      try {
        const { changes, statuses, cancelled } = await collect({
          sources: "all", newOnly: true, enrichLimit: 0, guildOffset: state.guildOffset, maxGuilds: GUILDS_PER_SOURCE,
          isCancelled: () => run.cancelled,
        });
        result = {
          added: changes.added, known: changes.unchanged,
          guildOffset: state.guildOffset + (cancelled || run.cancelled ? 0 : GUILDS_PER_SOURCE),
          unavailable: Object.keys(statuses).filter(source => !source.startsWith("guild:") && !statuses[source].ok),
          lastError: cancelled || run.cancelled ? "Сбор остановлен." : null, retryAt: null,
        };
      } catch (error) {
        const limited = error.status === 429;
        result = {
          added: error.added || 0, known: 0, unavailable: [],
          retryAt: limited && error.retryAfterMs > 0 ? iso(now() + error.retryAfterMs) : null,
          lastError: limited ? "Игра ограничила запросы (HTTP 429)." :
            error.code === "AUTH_REQUIRED" ? "Войдите в игру заново." : "Сбор прерван. Проверьте подключение и активный аккаунт.",
        };
      }
      const finished = now();
      // A settings change during a scan wins. Never re-enable a stopped job.
      await store.save(current => ({
        ...result, lastRunAt: iso(finished),
        nextRunAt: current.enabled ? schedule(finished + current.intervalMinutes * 60_000, result.retryAt) : null,
      }), { keepVersion: true });
    } finally {
      active = null;
    }
  }
  return { status, update, tick };
}

module.exports = { createFriendDiscovery };
