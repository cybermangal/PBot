const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { locked } = require("./local-store");
const { gameAssetUrl } = require("./game-assets");

const storage = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "talent-upgrades");
const integer = value => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)))
  && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;

function effectPerLevel(params) {
  for (const [key, unit, multiplier] of [
    ["flatBonusPerLevel", "", 1], ["critBonusPerLevel", "%", 100],
    ["cooldownSecondsPerLevel", "мин", -1 / 60], ["secondsPerLevel", "мин", 1 / 60], ["limitPerLevel", "", 1],
  ]) {
    if (Number.isFinite(params?.[key])) return { unit, step: multiplier * params[key] };
  }
  return null;
}

function treeFromResponse(response, selfUserId) {
  const d = response?.data?.data ?? response?.data;
  if (!response?.ok || response.data?.success === false || d?.success === false || !d?.state || !Array.isArray(d.config)) {
    throw new Error("Игра не вернула дерево талантов. Обновите его ещё раз.");
  }
  const state = d.state;
  const spent = integer(state.spentPoints), free = integer(state.unspentPoints);
  if (spent === null || free === null || !state.talentLevels || typeof state.talentLevels !== "object") {
    throw new Error("Не удалось проверить доступные очки талантов.");
  }
  const unlocked = new Set((Array.isArray(d.unlockedTalentIds) ? d.unlockedTalentIds : []).map(integer));
  const seen = new Set(), talents = [];
  for (const item of d.config) {
    const id = integer(item?.id), max = integer(item?.maxLevel);
    if (id === null || !max || seen.has(id)) continue;
    seen.add(id);
    const level = integer(state.talentLevels[id] ?? 0);
    if (level === null) continue;
    const icon = String(item.icon ?? "");
    talents.push({
      id, name: String(item.name || "Талант №" + id).slice(0, 100),
      description: String(item.description || "").slice(0, 500),
      icon: /^[a-z0-9_-]+$/i.test(icon) ? gameAssetUrl("assets/PrisonV3/talents/image/icon/" + icon + ".webp") : null,
      level, max, unlocked: unlocked.has(id), effect: effectPerLevel(item.params),
    });
  }
  if (!talents.length) throw new Error("Список талантов пуст.");
  return {
    selfUserId: String(selfUserId), spent, free, talents, hasUnlocks: Array.isArray(d.unlockedTalentIds),
    limit: integer(d.maxTotalTalentPoints), currentDamage: integer(state.currentDamage),
    requiredDamage: integer(d.requiredDamage), isMax: state.isMax === true,
  };
}

async function getTree(client, selfUserId) {
  return treeFromResponse(await client.talents.status(), selfUserId);
}

// A level is an optimistic concurrency check. Two pages showing the same
// level must never spend two points for the same confirmation.
async function investPoint(client, selfUserId, options = {}, directory = storage) {
  const talentId = integer(options.talentId);
  const expectedLevel = integer(options.expectedLevel);
  const dryRun = options.dryRun !== false;
  if (!/^\d+$/.test(String(selfUserId)) || String(options.expectedAccountId) !== String(selfUserId)) {
    throw new Error("Аккаунт изменился. Откройте таланты заново.");
  }
  if (talentId === null || (!dryRun && expectedLevel === null)) throw new Error("Обновите дерево и выберите талант.");
  const operation = async () => {
    const tree = await getTree(client, selfUserId);
    const node = tree.talents.find(t => t.id === talentId);
    const error = !node ? "Талант недоступен." : !tree.hasUnlocks ? "Игра не вернула список открытых талантов."
      : expectedLevel !== null && node.level !== expectedLevel ? "Уровень уже изменился. Проверьте новое значение."
        : node.level >= node.max ? "Достигнут максимальный уровень."
          : !node.unlocked ? "Талант ещё закрыт." : !tree.free ? "Нет свободных очков." : null;
    if (error || dryRun) return { dryRun, applied: false, allowed: !error, message: error, talentId, tree };
    let result;
    try {
      result = await client.talents.upgrade(talentId);
    } catch (error) {
      if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
      throw new Error("Ответ на вложение очка не получен. Обновите уровни перед следующим действием.");
    }
    const data = result?.data?.data ?? result?.data;
    if (!result?.ok || result?.data?.success === false || data?.success === false) {
      const message = result?.status === 429 ? "Игра просит подождать. Обновите дерево чуть позже."
        : String(data?.message || result?.data?.message || "Игра отклонила улучшение. Обновите дерево.").slice(0, 220);
      throw new Error(message);
    }
    // Never replay the mutation on a partial response. Refresh unlocks and
    // verify the new level with a separate read before enabling another click.
    let updated;
    try { updated = await getTree(client, selfUserId); }
    catch { throw new Error("Очко могло быть вложено. Обновите дерево, чтобы проверить уровень."); }
    if (updated.talents.find(t => t.id === talentId)?.level !== expectedLevel + 1) {
      throw new Error("Игра не подтвердила новый уровень. Повторный запрос не отправлялся. Обновите дерево.");
    }
    return { dryRun: false, applied: true, talentId, tree: updated };
  };
  return dryRun ? operation() : locked(path.join(directory, String(selfUserId)), operation);
}

module.exports = { getTree, treeFromResponse, investPoint };
