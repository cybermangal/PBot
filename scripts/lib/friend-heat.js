const { loadFriendIds } = require("./friend-roster");
const { planPodogrev } = require("./prison-dashboard");
const { toBool } = require("./friends-maintenance");

// Older game responses omit the unlock threshold on some rows.
const REQUIRED_AUTHORITY = new Map([[1, 0], [2, 1_000], [3, 2_000], [4, 4_000], [5, 10_000]]);
const active = new Set();

function requireSuccess(response, label) {
  const data = response?.data;
  if (!response?.ok || data?.success === false || data?.data?.success === false) {
    const message = data?.message || data?.data?.message || data?.error;
    throw new Error(label + " · " + (typeof message === "string" ? message : "HTTP " + (response?.status || "?")));
  }
  return data?.data ?? data ?? {};
}

async function withHeatLock(selfUserId, run) {
  const account = String(selfUserId);
  if (active.has(account)) throw new Error("Подогрев уже обрабатывается.");
  active.add(account);
  try { return await run(); }
  finally { active.delete(account); }
}

async function loadHeat(client, selfUserId, includeTypes = false) {
  const [response, initResponse] = await Promise.all([
    client.podogrev.status({ query: { page: 1, pageSize: 100, friendsPage: 1, friendsPageSize: 1 } }),
    client.players?.init?.({ rateLimitRetries: 0 }),
  ]);
  const raw = requireSuccess(response, "Не удалось получить подогрев");
  if (!Array.isArray(raw.inbox) || !raw.meta) throw new Error("Игра не вернула список подогревов.");
  const player = initResponse ? requireSuccess(initResponse, "Не удалось проверить энергию") : {};
  if (selfUserId && player.userId != null && String(player.userId) !== String(selfUserId)) {
    throw new Error("Профиль сменился. Обновите подогрев.");
  }
  const { status, tokens, energySteps } = planPodogrev(raw, player);
  if (client.players?.init && status.free == null) throw new Error("Игра не вернула запас энергии. Обновите подогрев.");
  const view = {
    selfUserId,
    available: status.available, leftQuota: status.leftQuota, claimedToday: status.claimedToday,
    dailyLimit: status.dailyEnergyLimit, receivable: status.receivable,
    energy: status.energy, maxEnergy: status.maxEnergy, partial: status.partial, energySteps,
    friendsTotal: Math.max(0, Number(raw.friendsTotal) || 0), types: [],
  };
  if (includeTypes) {
    let authority = player.authority;
    if (authority == null && client.players?.brief) {
      const brief = await client.players.brief(selfUserId).catch(() => null);
      if (brief?.ok) {
        const profile = requireSuccess(brief, "Не удалось проверить авторитет");
        if (String(profile.userId) !== String(selfUserId)) throw new Error("Профиль сменился. Обновите подогрев.");
        authority = profile.authority;
      }
    }
    for (const row of Array.isArray(raw.types) ? raw.types : []) {
      const type = Number(row?.type);
      const required = row?.authority == null ? REQUIRED_AUTHORITY.get(type) : Number(row.authority);
      const energy = Number(row?.energy);
      if (![type, required, energy].every(Number.isSafeInteger) || type <= 0 || required < 0 || energy <= 0) continue;
      view.types.push({ type, energy, required, unlocked: authority != null && Number(authority) >= required });
    }
  }
  return { view, status, tokens };
}

function confirmedHeatResponse(response, label) {
  const data = requireSuccess(response, label);
  if (response.data?.success !== true && data.success !== true && !Number.isFinite(data.appliedEnergy)) {
    throw new Error("Игра не подтвердила действие. Проверьте результат перед повтором.");
  }
  return data;
}

async function readFriendHeat(client, selfUserId) {
  const { view } = await loadHeat(client, selfUserId, true);
  return view;
}

async function handleFriendHeat(client, selfUserId, action, options = {}) {
  const fullCollection = action === "collect" && !Object.hasOwn(options, "count");
  if (!selfUserId || ((!fullCollection || options.expectedAccountId != null)
    && String(options.expectedAccountId) !== String(selfUserId))) {
    throw new Error("Аккаунт изменился. Обновите подогрев.");
  }
  const dryRun = toBool(options.dryRun, false);
  return withHeatLock(selfUserId, async () => {
    if (action === "collect") {
      let tokens;
      if (!fullCollection) {
        const requested = Number(options.count);
        if (!Number.isSafeInteger(requested) || requested < 1) throw new Error("Укажите число подогревов.");
        const snapshot = await loadHeat(client, selfUserId, false);
        if (requested > snapshot.tokens.length) throw new Error("Изменились квота или список подогревов. Обновите данные.");
        if (options.expectedEnergy != null && Number(options.expectedEnergy) !== snapshot.view.energySteps[requested - 1]) {
          throw new Error("Изменился запас энергии или набор подогревов. Обновите данные.");
        }
        tokens = snapshot.tokens.slice(0, requested);
      }
      if (dryRun) return { dryRun, count: tokens?.length ?? null };
      const result = confirmedHeatResponse(tokens ? await client.podogrev.collectSelected(tokens) : await client.podogrev.collectAll(),
        "Не удалось собрать подогрев");
      return { dryRun, success: true, appliedEnergy: Number(result.appliedEnergy) || 0, leftQuota: result.leftQuota ?? null };
    }
    if (action !== "send") throw new Error("Неизвестное действие с подогревом.");
    const type = Number(options.type);
    const sendToAll = options.sendToAll === true;
    const ids = [...new Set((Array.isArray(options.recipientIds) ? options.recipientIds : []).map(String))];
    if ((!sendToAll && !ids.length) || (sendToAll && ids.length)) throw new Error("Выберите получателей подогрева.");
    const { view } = await loadHeat(client, selfUserId, true);
    const selected = view.types.find((item) => item.type === type && item.unlocked);
    if (!selected || (options.expectedEnergy != null && Number(options.expectedEnergy) !== selected.energy)) {
      throw new Error("Подогрев изменился или недоступен. Обновите данные.");
    }
    if (sendToAll) {
      if (!view.friendsTotal || Number(options.expectedFriendsTotal) !== view.friendsTotal) {
        throw new Error("Число друзей изменилось. Обновите подогрев и подтвердите отправку заново.");
      }
    } else {
      const friends = await loadFriendIds(client);
      if (ids.some((id) => !friends.has(id) || id === String(selfUserId) || !Number.isSafeInteger(Number(id)))) {
        throw new Error("Список друзей изменился. Проверьте получателей заново.");
      }
    }
    const requested = sendToAll ? view.friendsTotal : ids.length;
    let count = requested;
    if (!dryRun) {
      const response = await client.podogrev.send({ type, sendToAll, recipientIds: ids.map(Number) });
      const result = confirmedHeatResponse(response, "Не удалось отправить подогрев");
      if (Number.isSafeInteger(result.sentCount) && result.sentCount >= 0) count = result.sentCount;
    }
    return { dryRun, type, count, requested, sendToAll };
  });
}

module.exports = { readFriendHeat, handleFriendHeat, withHeatLock, loadHeat, confirmedHeatResponse };
