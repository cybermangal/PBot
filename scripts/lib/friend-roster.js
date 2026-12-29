const path = require("node:path");
const { readJson, writeJson, locked } = require("./local-store");
const {
  loadWeeklyDamageMap, normalizeFriendCandidateRecord,
  normalizeUserId, toBool,
} = require("./friends-maintenance");

function listOrThrow(response, label) {
  const data = response?.data;
  if (!response?.ok || data?.success === false || data?.data?.success === false) {
    const error = new Error(`Не удалось получить ${label} (HTTP ${response?.status || "?"}).`);
    error.status = response?.status;
    if (error.status === 429) error.retryAfterMs = response.retryAfterMs;
    throw error;
  }
  let root = data;
  for (let depth = 0; depth < 6 && root && typeof root === "object"; depth++) {
    if (Array.isArray(root)) return root;
    for (const key of ["friends", "friendIds", "ids", "requests", "profiles", "items", "list", "rows", "values"]) {
      if (Array.isArray(root[key])) return root[key];
    }
    root = root.data ?? root.result;
  }
  throw new Error(`Игра вернула неизвестный формат данных (${label}). Обновите список перед действием.`);
}

async function loadFriendIds(client, profiles = null) {
  const rows = listOrThrow(await client.friends.list(), "список друзей");
  const ids = new Set();
  for (const row of rows) {
    const id = normalizeUserId(row && typeof row === "object"
      ? row.friendUserId ?? row.userId ?? row.user?.userId ?? row.profile?.userId ?? row.id
      : row);
    if (!id) throw new Error("Игра вернула неполный список друзей. Действие остановлено.");
    ids.add(id);
    // Some lists supply a profile inline. A flat ID carries no counters.
    if (profiles && row && typeof row === "object") {
      const player = normalizeFriendCandidateRecord({ ...row, ...row.user, ...row.profile }, { userId: id });
      if (player.talentsCount != null || player.authority != null || player.nickname) profiles.set(id, player);
    }
  }
  return ids;
}

// A request carries damage per hit for three weapons. This is separate from
// the weekly leaderboard and never enters a damage threshold or a battle log.
function requestDetails(item) {
  const raw = item.weaponDamage ?? item.WeaponDamage;
  const weaponDamage = {};
  for (const key of ["poison", "gunshot", "knife"]) {
    const value = raw?.[key] ?? raw?.[key[0].toUpperCase() + key.slice(1)];
    if (Number.isSafeInteger(value) && value >= 0) weaponDamage[key] = value;
  }
  const created = typeof item.createdAt === "string" ? Date.parse(item.createdAt) : NaN;
  return {
    ...(Number.isFinite(created) && created > 0 ? { requestCreatedAt: new Date(created).toISOString() } : {}),
    ...(Object.keys(weaponDamage).length ? { weaponDamage } : {}),
  };
}

function requestCandidate(item, selfUserId) {
  if (!item || typeof item !== "object") return null;
  const from = normalizeUserId(item.fromUserId);
  const to = normalizeUserId(item.toUserId);
  const self = String(selfUserId);
  const isIncoming = from === self ? false : to === self ? true : toBool(item.isIncoming, !to || Boolean(from));
  const userId = (isIncoming ? from : to) || normalizeUserId(item.userId ?? item.id);
  if (!userId || userId === self) return null;
  return { ...normalizeFriendCandidateRecord(item, { userId }), isIncoming,
    ...(isIncoming ? requestDetails(item) : {}) };
}

// Pages contain both directions in some game versions. An outgoing request
// must never be treated as an incoming one or as an invitation candidate.
async function readFriendRequests(client, selfUserId, { batch, pageSize = 100, maxPages = 512, limit = null, requestedIds = null } = {}) {
  const incoming = new Map(), outgoing = new Map();
  let pages = 0;
  for (let page = 0; page < maxPages && !batch?.isCancelled?.(); page++) {
    const response = await client.friends.requests({ page, pageSize });
    if (batch?.isCancelled?.()) break;
    const rows = listOrThrow(response, "заявки в друзья");
    const previous = incoming.size + outgoing.size;
    for (const row of rows) {
      const candidate = requestCandidate(row, selfUserId);
      if (!candidate) {
        if (String(row?.userId) === String(selfUserId)) continue;
        throw new Error("В заявке не удалось определить игрока. Обновите список.");
      }
      (candidate.isIncoming ? incoming : outgoing).set(candidate.userId, candidate);
    }
    pages++;
    batch?.update?.({ stage: "Loading incoming requests", incomingRequestsLoaded: incoming.size, requestPagesLoaded: pages });
    if (requestedIds?.size && [...requestedIds].every((id) => incoming.has(id))) break;
    if (!rows.length || incoming.size + outgoing.size === previous || (limit && incoming.size >= limit)) break;
  }
  return { incoming, outgoing, pages };
}

async function readRelationships(client, selfUserId, { batch, requireRequests = true } = {}) {
  const profiles = new Map();
  const friendIds = await loadFriendIds(client, profiles);
  friendIds.delete(String(selfUserId));
  profiles.delete(String(selfUserId));
  let requests;
  try {
    requests = await readFriendRequests(client, selfUserId, { batch });
  } catch (error) {
    if (requireRequests || error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
    return { friendIds, profiles, incoming: new Map(), outgoing: new Map(), requestsUnavailable: true,
      limited: error.status === 429 };
  }
  // A just-accepted request can still be present on the same refresh.
  // Keep its talent count without offering another accept action.
  const transitioned = [];
  for (const [source, rows] of [["incoming-requests", requests.incoming], ["outgoing-requests", requests.outgoing]]) {
    for (const [id, player] of rows) {
      if (!friendIds.has(id)) continue;
      if (player.talentsCount != null) transitioned.push({ source, player });
      rows.delete(id);
    }
  }
  return { friendIds, profiles, transitioned, ...requests, requestsUnavailable: false };
}

function relationshipFilters(roster, ledger) {
  const now = Date.now();
  return {
    friendIds: roster.friendIds,
    incomingIds: new Set(roster.incoming.keys()),
    sentIds: new Set([...Object.keys(ledger.sent || {}), ...roster.outgoing.keys()]),
    outgoingIds: new Set(roster.outgoing.keys()),
    fullIds: new Set(Object.keys(ledger.fullUntil || {}).filter(id => ledger.fullUntil[id] > now)),
  };
}

function rankedFriendTotals(friendIds, weekly) {
  // At most 100 values, no identifiers. The UI can show the scope of a
  // threshold without reloading the leaderboard or scanning profile pages.
  return weekly ? [...weekly]
    .filter(([id, row]) => friendIds.has(id) && Number.isFinite(row?.weeklyDamage))
    .map(([, row]) => row.weeklyDamage).sort((a, b) => a - b) : null;
}

function summarizeRoster(roster, weekly, ledger) {
  const filters = relationshipFilters(roster, ledger);
  const friendWeeklyTotals = rankedFriendTotals(roster.friendIds, weekly);
  return {
    friendsTotal: roster.friendIds.size,
    incomingTotal: roster.requestsUnavailable ? null : roster.incoming.size,
    incomingWithWeapons: [...roster.incoming.values()].filter((row) => row?.weaponDamage).length,
    incomingRanked: [...roster.incoming.keys()].filter((id) => weekly?.get(id)?.weeklyDamage != null).length,
    sentTotal: [...filters.sentIds].filter((id) => !roster.friendIds.has(id) && !roster.incoming.has(id)).length,
    weeklyTotal: weekly?.size ?? null, friendsInTop: friendWeeklyTotals?.length ?? null, friendWeeklyTotals,
    refreshedAt: roster.refreshedAt || new Date().toISOString(),
  };
}

// The first successful list is a baseline. A profile seen in a leaderboard
// or a historic import cannot tell us when someone became a friend.
async function trackFriendAdditions(directory, account, friendIds, now = Date.now()) {
  if (!/^\d+$/.test(String(account))) throw new Error("Нет активного аккаунта.");
  const file = path.join(directory, "friend-rosters", String(account) + ".json");
  return locked(file, async () => {
    const saved = await readJson(file, null);
    if (saved?.at > now) return saved.additions || {};
    const previous = new Set(saved?.ids || []);
    const additions = {};
    let changed = !saved || previous.size !== friendIds.size;
    for (const id of friendIds) {
      if (saved && !previous.has(id)) {
        additions[id] = now;
        changed = true;
      } else if (saved?.additions?.[id]) additions[id] = saved.additions[id];
    }
    if (changed) await writeJson(file, { at: now, ids: [...friendIds], additions });
    return additions;
  });
}

// A short, per-account snapshot is only for browsing. All writes reload the
// relationships first, even if another tab just previewed the same players.
function createRosterReader(ttl = 30_000, directory = null, onRead = null) {
  let cached = null;
  return {
    clear() { cached = null; },
    peek(selfUserId) {
      return cached?.id === selfUserId && Date.now() < cached.expiresAt ? cached.roster || null : null;
    },
    updateWeekly(selfUserId, weekly, startedAt) {
      // A list scan can refresh this one ranking without extending the
      // lifetime of the account's relationship snapshot.
      if (cached?.id === selfUserId && cached.roster && cached.roster.refreshedAt <= startedAt) {
        cached.roster.weekly = weekly;
      }
    },
    read(client, selfUserId, refresh = false) {
      if (cached?.id === selfUserId && (!refresh || cached.pending) && Date.now() < cached.expiresAt) {
        return cached.promise;
      }
      const entry = { id: selfUserId, expiresAt: Date.now() + ttl, pending: true };
      cached = entry;
      entry.promise = (async () => {
        const at = Date.now();
        const roster = await readRelationships(client, selfUserId, { requireRequests: false });
        const refreshedAt = new Date(at).toISOString();
        if (onRead) await onRead(roster, refreshedAt);
        const additions = directory
          ? await trackFriendAdditions(directory, selfUserId, roster.friendIds, at).catch(() => null) : null;
        const weekly = roster.limited ? null : await loadWeeklyDamageMap(client, 100).catch((error) => {
          if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
          return null;
        });
        entry.roster = { ...roster, weekly, additions, refreshedAt };
        return entry.roster;
      })().catch((error) => {
        if (cached === entry) cached = null;
        throw error;
      }).finally(() => { entry.pending = false; });
      return entry.promise;
    },
  };
}

module.exports = {
  listOrThrow, loadFriendIds, readFriendRequests, requestCandidate, readRelationships,
  relationshipFilters, summarizeRoster, rankedFriendTotals, createRosterReader, trackFriendAdditions,
};
