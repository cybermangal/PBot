const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked } = require("./local-store");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "beard");
const day = 86_400_000;

// Phase and elapsed time are independent. In particular phase 5 can last
// for weeks. Only an explicit empty start time means growth hasn't begun.
function normalizeBeard(data, now = Date.now()) {
  const phaseValue = data?.beardPhase;
  const phase = (typeof phaseValue === "number" || (typeof phaseValue === "string" && /^\d+$/.test(phaseValue)))
    && Number.isSafeInteger(Number(phaseValue)) && Number(phaseValue) >= 0 ? Number(phaseValue) : null;
  const rawTime = data?.beardStartTime;
  const time = typeof rawTime === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(rawTime)
    ? Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(rawTime) ? rawTime : rawTime + "Z") : NaN;
  const known = Number.isFinite(time) && time > 0 && time <= now + 60_000;
  if (phase === null && !known) return null;
  return {
    phase,
    startedAt: known ? new Date(time).toISOString() : null,
    days: known ? Math.max(0, Math.floor((now - time) / day)) : null,
    canShave: phase > 0 && known,
    canStart: phase === 0 && (rawTime === null || rawTime === ""),
  };
}

async function currentBeard(client) {
  const response = await client.players.init({ rateLimitRetries: 0 });
  const result = response?.ok && response.data?.success !== false && normalizeBeard(response.data);
  if (!result) throw new Error("Игра не вернула данные о бороде. Обновите профиль.");
  return result;
}

async function sendAction(client, action) {
  let response;
  try { response = await client.beard[action](); }
  catch (error) {
    if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
    throw new Error("Ответ игры не получен. Проверьте бороду в профиле. Запрос не повторялся.");
  }
  if (!response?.ok || response?.data?.success !== true) {
    throw new Error(response?.status === 429
      ? "Игра просит подождать. Обновите профиль чуть позже."
      : "Игра не подтвердила действие. Проверьте бороду в профиле.");
  }
}

async function applyBeardAction(client, selfUserId, options = {}, directory = storage) {
  const action = options.action;
  if (!["shave", "start", "update"].includes(action)) throw new Error("Неизвестное действие с бородой.");
  if (!/^[1-9]\d*$/.test(String(selfUserId)) || String(options.expectedAccountId) !== String(selfUserId)) {
    throw new Error("Аккаунт изменился. Откройте профиль заново.");
  }
  const dryRun = options.dryRun !== false;
  const operation = async () => {
    const beard = await currentBeard(client);
    const changed = !dryRun && (options.expectedStartedAt !== beard.startedAt || options.expectedPhase !== beard.phase);
    const message = changed ? "Борода уже изменилась. Проверьте новые данные."
      : action === "shave" && !beard.canShave ? "Бритьё пока недоступно."
        : action === "start" && !beard.canStart ? "Рост уже начался или игра не вернула дату."
          : null;
    if (message || dryRun) return { dryRun, applied: false, allowed: !message, beard, message };
    await sendAction(client, action);
    let next;
    try {
      next = await currentBeard(client);
      // The game can reset to phase 0 without starting the next timer.
      // Only start in that explicit state, never on a missing field.
      if (action === "shave" && next.canStart) {
        await sendAction(client, "start");
        next = await currentBeard(client);
      }
    } catch (error) {
      if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
      throw new Error("Игра приняла действие, но проверить рост бороды не удалось. Обновите профиль.");
    }
    if ((action === "shave" && (next.phase !== 0 || !next.startedAt || next.startedAt === beard.startedAt))
      || (action === "start" && !next.startedAt)) {
      throw new Error("Игра пока не вернула новую дату роста. Обновите профиль. Запрос не повторялся.");
    }
    return { dryRun: false, applied: true, beard: next, message: action === "shave"
      ? "Готово. Борода растёт заново." : action === "start" ? "Рост бороды начался." : "Данные о бороде обновлены." };
  };
  return dryRun ? operation() : locked(path.join(directory, String(selfUserId)), operation);
}

module.exports = { normalizeBeard, applyBeardAction };
