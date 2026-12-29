const fs = require("node:fs/promises");
const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { readLeaderboardSource, normalizeCollectionSources, normalizeUserId, DEFAULT_ID_COLLECTION_SOURCES } = require("./id-collector");
const { friendCounter, toBool } = require("./friends-maintenance");
const { listOrThrow, loadFriendIds, readFriendRequests } = require("./friend-roster");
const { readJson, writeJson, locked } = require("./local-store");
const { parseRetryAfterMs } = require("./api-client");
const { normalizeBeard } = require("./beard");

const DIRECTORY_PATH = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "player-directory.json");
const DAY_MS = 86_400_000;
const ACTIVITY_WINDOW = 7 * DAY_MS;
const METRICS = ["achievementsUnlockedReward", "achievementsTotalReward", "guildId"];
const EXTRA_SOURCES = ["friend-list", "friend-profiles", "incoming-requests", "outgoing-requests", "own-guild", "guild-members", "shodnyak-top", "cooking-candidates", "cooking-top", "pobeg-top", "master-top", "historical-archive"];
const THRESHOLD_KEYS = ["damage", "knife", "gunshot", "poison", "rubles"];

// Only the unlocked milestones are public. Their suffixes are lower bounds,
// never a weekly damage counter, a balance, or damage per weapon hit.
function achievementThresholds(ids) {
  if (!Array.isArray(ids)) return null;
  const result = {};
  let valid = !ids.length;
  for (const id of ids) {
    if (typeof id !== "string" || !id.trim()) continue;
    valid = true;
    const match = /^(damage|knife|gunshot|poison|rubles)_(\d+)$/.exec(id);
    if (!match) continue;
    const value = friendCounter(match[2]);
    if (value > 0) result[match[1]] = Math.max(result[match[1]] || 0, value);
  }
  // An empty list is a checked profile. A missing/malformed list is unknown.
  return valid ? result : null;
}

function beardDaysAt(beard, at) {
  if (!beard?.startedAt) return null;
  const elapsed = at - Date.parse(beard.startedAt);
  return Number.isFinite(elapsed) && elapsed >= -60_000 ? Math.max(0, Math.floor(elapsed / DAY_MS)) : null;
}

function needsProfileRead(player, { achievements, beardOnly, refreshStale }, now) {
  if (beardOnly) {
    const observed = Date.parse(player?.beard?.observedAt);
    return !Number.isFinite(observed) || (refreshStale && now - observed >= DAY_MS);
  }
  return achievements ? !player?.achievements?.observedAt : friendCounter(player?.talentPointsTotal) === null;
}

function normalizeDirectorySources(raw) {
  if (raw === undefined || raw === null || raw === "all") return [...DEFAULT_ID_COLLECTION_SOURCES, ...EXTRA_SOURCES];
  const values = (Array.isArray(raw) ? raw : [raw]).flatMap((value) => String(value).split(/[\s,;]+/)).filter(Boolean);
  return [...new Set(values.flatMap((value) => EXTRA_SOURCES.includes(value) ? [value] : normalizeCollectionSources(value)))];
}
function sourceMatches(source, sources) {
  return !sources || sources.includes(source) || (source.startsWith("guild:") && sources.includes("guild-members"));
}
function matchesSource(player, sources, since = null) {
  return player.sources.some((source) => sourceMatches(source, sources)
    && (!since || Date.parse(player.sourceSeenAt?.[source] || player.lastSeenAt) >= since));
}
function numeric(value) { return value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value); }
function emptyDirectory() { return { schemaVersion: 1, updatedAt: null, players: {}, imports: {} }; }

function parseDirectoryIds(input, limit = 100) {
  const values = Array.isArray(input) ? input : String(input ?? "").split(/[\s,;]+/).filter(Boolean);
  const ids = new Set();
  for (const value of values) {
    const text = String(value).trim();
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1) {
      throw new Error("Укажите только числовые ID игроков через запятую, пробел или перенос строки.");
    }
    ids.add(String(Number(text)));
  }
  if (ids.size > limit) throw new Error("За один раз можно проверить до " + limit + " разных игроков.");
  return [...ids];
}

// The game exposes cumulative boss victories even for players outside the
// damage ranking. Keep the first known total per Moscow day and the latest
// personal file. A missing or reset counter breaks the comparison.
function rememberWins(player, wins, at) {
  const previous = player.metrics.bossWins;
  const currentMs = Date.parse(at), previousMs = Date.parse(previous?.observedAt);
  if (previous?.source !== "personal-file" || !Number.isFinite(previousMs)) return;
  if (currentMs <= previousMs) return;
  if (currentMs - previousMs > ACTIVITY_WINDOW
    || Object.entries(previous.value).some(([id, count]) => wins[id] == null || wins[id] < count)) {
    delete player.winHistory;
    return;
  }
  const day = (ms) => Math.floor((ms + 3 * 3_600_000) / DAY_MS);
  const history = (player.winHistory || []).filter((row) => row.at >= currentMs - ACTIVITY_WINDOW);
  if (!history.length || day(history.at(-1).at) !== day(previousMs)) {
    history.push({ at: previousMs, total: sumWins(player) });
  }
  player.winHistory = history;
}

function observedWins(player, now) {
  const metric = player.metrics?.bossWins;
  if (metric?.source !== "personal-file" || !player.winHistory?.length) return null;
  const end = Date.parse(metric.observedAt);
  const start = player.winHistory.find((row) => row.at >= now - ACTIVITY_WINDOW && row.at < end);
  if (!start || end > now) return null;
  const delta = sumWins(player) - start.total;
  return delta >= 0 ? { delta, from: new Date(start.at).toISOString(), to: metric.observedAt } : null;
}

function observedTalentMetric(player, source, at, prior) {
  const value = friendCounter(player.talentPointsTotal) ?? friendCounter(player.talentsCount);
  if (value === null) return null;
  let observedAt = at;
  if (source === "incoming-requests" || source === "outgoing-requests") {
    // The total is a request snapshot. Re-opening the inbox must not make
    // old data fresh or overwrite a later personal file.
    const created = Date.parse(player.requestCreatedAt ?? player.createdAt);
    if (created > 0 && created <= Date.parse(at)) observedAt = new Date(created).toISOString();
    else if (prior?.source === "personal-file" || (prior?.source === source && prior.value === value)) return null;
  }
  if (prior && Date.parse(prior.observedAt) > Date.parse(observedAt)) return null;
  return { value, source, observedAt };
}

function observationId(row) {
  return normalizeUserId(row?.userId ?? row?.uid ?? row?.fromUserId);
}

function mergePlayer(directory, observation, source, at) {
  const userId = observationId(observation);
  if (!userId || !Number.isFinite(Date.parse(at))) return;
  let player = directory.players[userId];
  if (!player) player = directory.players[userId] = { userId, nickname: null, firstSeenAt: at, lastSeenAt: at, sources: [], metrics: {} };
  if (!player.firstSeenAt || Date.parse(at) < Date.parse(player.firstSeenAt)) player.firstSeenAt = at;
  if (!player.lastSeenAt || Date.parse(at) > Date.parse(player.lastSeenAt)) player.lastSeenAt = at;
  if (!player.sources.includes(source)) player.sources.push(source);
  player.sourceSeenAt ||= {};
  if (!player.sourceSeenAt[source] || Date.parse(at) > Date.parse(player.sourceSeenAt[source])) player.sourceSeenAt[source] = at;
  const set = (field, value) => {
    if (value === null || value === undefined) return;
    if (!player.metrics[field] || Date.parse(at) >= Date.parse(player.metrics[field].observedAt)) {
      player.metrics[field] = { value, observedAt: at, source };
      player[field] = value;
    }
  };
  const nickname = observation.nickname ?? observation.nick;
  if (typeof nickname === "string" && nickname.trim() && !/^ID\s*\d+$/i.test(nickname.trim())) {
    set("nickname", nickname.trim().slice(0, 150));
  }
  for (const metric of METRICS) set(metric, numeric(observation[metric]));
  // A shave resets the start time. Never use an unlocked beard_days_* badge
  // or the appearance phase as the number of days since the last shave.
  if (source === "player-view" && !(Date.parse(player.beard?.observedAt) > Date.parse(at))) {
    const beard = normalizeBeard(observation, Date.parse(at));
    if (beard?.startedAt || beard?.canStart) player.beard = { startedAt: beard.startedAt, observedAt: at };
  }
  if (source === "personal-file" && observation.achievements
      && !(Date.parse(player.achievements?.observedAt) > Date.parse(at))) {
    // Keep just one compact copy, including the time of a check with no badges.
    const achievements = { observedAt: at };
    for (const key of THRESHOLD_KEYS) {
      const value = Math.max(friendCounter(player.achievements?.[key]) || 0, friendCounter(observation.achievements[key]) || 0);
      if (value) achievements[key] = value;
    }
    player.achievements = achievements;
  }
  const talent = observedTalentMetric(observation, source, at, player.metrics.talentPointsTotal);
  if (talent) {
    player.metrics.talentPointsTotal = talent;
    player.talentPointsTotal = talent.value;
  }
  set("authority", friendCounter(observation.authority));
  if (observation.metricName === "authority") set("authority", friendCounter(observation.metricValue));
  for (const appearance of observation.appearances || []) {
    if (appearance.metricName === "authority") set("authority", friendCounter(appearance.metricValue));
  }
  if (observation.bossWins && typeof observation.bossWins === "object") {
    const wins = Object.fromEntries(Object.entries(observation.bossWins).filter(([key, value]) => /^\d+$/.test(key) && numeric(value) !== null && numeric(value) >= 0).map(([key, value]) => [key, Number(value)]));
    if (Object.keys(wins).length) {
      if (source === "personal-file") rememberWins(player, wins, at);
      set("bossWins", wins);
    }
  }
}

// A refreshed timestamp alone is not a changed profile. Count each player
// once across all sources, using the latest disk snapshot under the write lock.
function profileSignature(player) {
  return player ? JSON.stringify([player.nickname, player.authority, player.talentPointsTotal,
    ...METRICS.map(key => player[key]), player.beard?.startedAt, player.sources.length]) : null;
}

async function directoryStamp(filePath) {
  try {
    const stat = await fs.stat(filePath, { bigint: true });
    return [stat.ino, stat.mtimeNs, stat.size].join(":");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// A guild may return no members. Tracking the check separately lets the next
// scan advance even then. Older directories can seed the index from players.
function guildCheckHistory(directory) {
  if (directory.guildCheckedAt) return directory.guildCheckedAt;
  const history = {};
  for (const player of Object.values(directory.players)) {
    for (const source of player.sources) {
      if (!source.startsWith("guild:")) continue;
      const id = source.slice(6);
      const at = player.sourceSeenAt?.[source];
      if (at && (!history[id] || at > history[id])) history[id] = at;
    }
  }
  return history;
}

async function saveObservations(observations, filePath = DIRECTORY_PATH, changes = null, { newOnly = false, checkpoint, guildChecks } = {}) {
  return locked(filePath, async () => {
    // Reuse only a private snapshot produced by the previous atomic save.
    // A replacement by another instance invalidates it under this same lock.
    const unchanged = checkpoint?.stamp && checkpoint.stamp === await directoryStamp(filePath);
    const directory = unchanged ? checkpoint.directory : await readJson(filePath, emptyDirectory());
    const before = (changes || newOnly) && new Map();
    for (const { player, source, at } of observations) {
      if (before) {
        const id = observationId(player);
        if (!id) continue;
        if (!before.has(id)) before.set(id, newOnly && directory.players[id] ? true : profileSignature(directory.players[id]));
        // Check under the shared lock. Multiple sources can still contribute
        // different fields to a player first seen during THIS scan.
        if (newOnly && before.get(id) !== null) continue;
      }
      mergePlayer(directory, player, source, at);
    }
    if (changes) {
      for (const [id, previous] of before) {
        if (!directory.players[id]) continue;
        if (previous === null) changes.newIds.push(id);
        else if (!newOnly && previous !== profileSignature(directory.players[id])) changes.updated++;
        else changes.unchanged++;
      }
    }
    if (newOnly && ![...before.values()].includes(null)) return directory;
    if (guildChecks?.size) {
      const history = guildCheckHistory(directory);
      for (const [id, at] of guildChecks) {
        if (!history[id] || at > history[id]) history[id] = at;
      }
      directory.guildCheckedAt = history;
    }
    directory.updatedAt = new Date().toISOString();
    await writeJson(filePath, directory);
    if (checkpoint) {
      checkpoint.stamp = await directoryStamp(filePath);
      checkpoint.directory = directory;
    }
    return directory;
  });
}

// Save public totals while browsing, before an accepted request disappears
// from the game. Never persist request flags, weapons or account membership.
async function rememberRosterTalents(roster, at, readDirectory, filePath = DIRECTORY_PATH) {
  const rows = [...(roster.transitioned || [])];
  for (const [source, list] of [["incoming-requests", roster.incoming], ["outgoing-requests", roster.outgoing],
    ["friend-profiles", roster.profiles]]) {
    for (const player of list?.values() || []) {
      if (player.talentsCount != null) rows.push({ player, source });
    }
  }
  if (!rows.length) return;
  const { players } = await readDirectory();
  const updates = rows.filter(({ source, player }) => {
    const current = players[player.userId]?.metrics.talentPointsTotal;
    const metric = observedTalentMetric(player, source, at, current);
    return metric && (current?.value !== metric.value || (!isFresh(current) && current.observedAt !== metric.observedAt));
  });
  if (updates.length) await saveObservations(updates.map(item => ({ ...item, at })), filePath);
}

function sumWins(player) {
  return player.bossWins ? Object.values(player.bossWins).reduce((sum, n) => sum + Number(n), 0) : null;
}

function inLastWeek(at, now) {
  const ms = typeof at === "number" ? at : Date.parse(at);
  return Number.isFinite(ms) && ms <= now && now - ms < ACTIVITY_WINDOW;
}

function directoryProfile(player, allowedSources) {
  // Avoid relaying the entire per-boss archive (including a duplicate in
  // metrics) on every page of the friends UI.
  const metrics = {};
  for (const key of ["authority", "talentPointsTotal"]) {
    if (player.metrics[key]) {
      const { observedAt, source } = player.metrics[key];
      metrics[key] = { observedAt, source };
    }
  }
  const sources = [...player.sources].sort((a,b) =>
    Number(sourceMatches(b, allowedSources)) - Number(sourceMatches(a, allowedSources))
    || String(player.sourceSeenAt?.[b] || "").localeCompare(player.sourceSeenAt?.[a] || ""));
  return { userId: player.userId, nickname: player.nickname, firstSeenAt: player.firstSeenAt, lastSeenAt: player.lastSeenAt,
    talentPointsTotal: player.talentPointsTotal, authority: player.authority, sources, metrics, beard: player.beard,
    achievements: player.achievements, achievementsUnlockedReward: player.achievementsUnlockedReward,
    achievementsTotalReward: player.achievementsTotalReward };
}

function asCollected(directory, options = {}, profileRead = {}) {
  const {
    friendIds = new Set(), sentIds = new Set(), incomingIds = new Set(), outgoingIds = new Set(), fullIds = new Set(),
    selfUserId, minAuthority, minTalents, search, maxAgeDays, scope = "new", sort = "talents",
    weekly = null, pageSize = null, additions = null, compact = false,
  } = options;
  // Only rank candidates and requests by the official weekly leaderboard.
  // A former friend's observed contribution is not a discovery criterion.
  const contributions = ["friends", "all", "ids"].includes(scope) ? options.contributions : null;
  // Only for the current account's incoming list. Never mix request data
  // into the shared directory or copy the raw request into a browser row.
  const requests = scope === "incoming" && options.requestRows instanceof Map ? options.requestRows : null;
  // The actual roster must stay accessible even when the discovery form
  // has no active sources or the last sync was several months ago.
  const listIds = scope === "ids" ? new Set(parseDirectoryIds(options.ids)) : null;
  const rosterScope = listIds !== null || ["friends", "incoming", "sent"].includes(scope) || (compact && scope === "all");
  const allowedSources = rosterScope || options.sources === undefined ? null : normalizeDirectorySources(options.sources);
  const since = !rosterScope && numeric(maxAgeDays) > 0 ? Date.now() - Number(maxAgeDays) * 86_400_000 : null;
  let skippedExisting = 0, skippedSent = 0, skippedIncoming = 0, skippedFull = 0, skippedSelf = 0;
  let available = 0, skippedOutgoing = 0;
  const normalizeSearch = (text) => String(text).toLowerCase().replaceAll("ё", "е");
  const query = normalizeSearch(search || "").trim();
  const exactId = /^(?:id|[№#])\s*(\d+)$/.exec(query)?.[1];
  const now = Date.now();
  const scopedIds = listIds || (scope === "friends" ? friendIds : scope === "incoming" ? incomingIds : scope === "sent" ? sentIds : null);
  const pool = scopedIds ? [...scopedIds].map((id) => directory.players[id]).filter(Boolean) : Object.values(directory.players);
  const includeUnknownTalents = toBool(options.includeUnknownTalents);
  const values = pool.filter((player) => {
    const id = player.userId;
    if (id === String(selfUserId)) { skippedSelf++; return false; }
    if (scope === "new" && friendIds.has(id)) { skippedExisting++; return false; }
    if (scope === "new" && incomingIds.has(id)) { skippedIncoming++; return false; }
    if (scope === "new" && sentIds.has(id)) {
      skippedSent++;
      if (outgoingIds.has(id)) skippedOutgoing++;
      return false;
    }
    if (scope === "new" && fullIds.has(id)) { skippedFull++; return false; }
    if (scope === "new") available++;
    if (!rosterScope && (allowedSources || since) && !matchesSource(player, allowedSources, since)) return false;
    if (scope === "friends" && !friendIds.has(id)) return false;
    if (scope === "incoming" && !incomingIds.has(id)) return false;
    if (scope === "sent" && (!sentIds.has(id) || friendIds.has(id) || incomingIds.has(id))) return false;
    if (options.subset === "fresh" && !inLastWeek(player.firstSeenAt, now)) return false;
    if (options.subset === "earlier" && !(Date.parse(player.firstSeenAt) <= now - ACTIVITY_WINDOW)) return false;
    if (options.subset === "top" && weekly?.get(id)?.weeklyDamage == null) return false;
    if (options.subset === "battles" && !contributions?.has(id)) return false;
    if (options.subset === "damage" && !contributions?.has(id) && weekly?.get(id)?.weeklyDamage == null) return false;
    if (options.subset === "noTalents" && friendCounter(player.talentPointsTotal) !== null) return false;
    if (options.subset === "noAchievements" && player.achievements?.observedAt) return false;
    if (options.subset === "noBeard" && player.beard?.observedAt) return false;
    if (scope === "friends") {
      if (options.subset === "added" && !inLastWeek(additions?.[id], now)) return false;
      if (options.subset === "existing" && (!additions || inLastWeek(additions[id], now))) return false;
      if (options.subset === "growth" && !(observedWins(player, now)?.delta > 0)) return false;
    }
    if (scope === "sent" && (options.subset === "pending" && !outgoingIds.has(id)
      || options.subset === "archive" && outgoingIds.has(id))) return false;
    if (numeric(minAuthority) !== null && (numeric(player.authority) === null || player.authority < Number(minAuthority))) return false;
    if (options.subset !== "noTalents" && Number(minTalents) > 0) {
      const total = friendCounter(player.talentPointsTotal);
      if (total === null ? !includeUnknownTalents : total < Number(minTalents)) return false;
    }
    if (exactId) return id === exactId;
    return !query || normalizeSearch(id + " " + (player.nickname || "")).includes(query);
  });
  const primary = {
    authority: (player) => numeric(player.authority),
    beard: (player) => beardDaysAt(player.beard, now),
    recent: (player) => Date.parse(player.lastSeenAt) || null,
    firstSeen: (player) => Date.parse(player.firstSeenAt) || null,
    added: (player) => additions?.[player.userId] ?? null,
    requested: (player) => Date.parse(requests?.get(player.userId)?.requestCreatedAt) || null,
    weapon: (player) => {
      const damage = requests?.get(player.userId)?.weaponDamage;
      return damage ? Math.max(...Object.values(damage)) : null;
    },
    wins: sumWins,
    ...Object.fromEntries(THRESHOLD_KEYS.map(key => ["achievement-" + key, player => player.achievements?.[key]])),
    recentWins: (player) => observedWins(player, now)?.delta,
    damage: (player) => options.subset === "battles" ? contributions?.get(player.userId)?.damage
      : weekly?.get(player.userId)?.weeklyDamage ?? contributions?.get(player.userId)?.damage,
    battles: (player) => contributions?.get(player.userId)?.damage,
  };
  const metric = Object.hasOwn(primary, sort) ? primary[sort] : (player) => numeric(player.talentPointsTotal);
  // Unknown data stays at the bottom in both directions. Sort the complete
  // result before pagination so the first page really contains the extremes.
  const direction = options.order === "asc" ? -1 : 1;
  const scores = new Map(values.map((p) => [p.userId, metric(p) ?? null]));
  values.sort((a, b) => Number(scores.get(a.userId) === null) - Number(scores.get(b.userId) === null)
    || direction * (scores.get(b.userId) - scores.get(a.userId))
    || (numeric(b.talentPointsTotal) ?? -1) - (numeric(a.talentPointsTotal) ?? -1)
    || (numeric(b.authority) ?? -1) - (numeric(a.authority) ?? -1) || a.userId.localeCompare(b.userId));
  // A bulk read snapshots precisely the current filter and order, before
  // pagination. Do not copy the full directory or any win history into a job.
  if (profileRead.talentTargets || profileRead.beardOnly) {
    return values.filter(player => needsProfileRead(player, profileRead, now)).map(player => player.userId);
  }
  let missingTalents = 0, missingAchievements = 0, missingBeards = 0, staleBeards = 0;
  const sources = {};
  for (const player of values) {
    if (friendCounter(player.talentPointsTotal) === null) missingTalents++;
    if (!player.achievements?.observedAt) missingAchievements++;
    if (!player.beard?.observedAt) missingBeards++;
    else if (now - Date.parse(player.beard.observedAt) >= DAY_MS) staleBeards++;
    for (const source of player.sources) {
      if (!sources[source]) sources[source] = { source, ok: true, total: 0, items: [] };
      sources[source].total++;
    }
  }
  const page = pageSize ? Math.min(Math.max(0, Math.ceil(values.length / pageSize) - 1),
    Math.max(0, Math.floor(Number(options.page) || 0))) : 0;
  const rows = pageSize ? values.slice(page * pageSize, (page + 1) * pageSize) : values;
  return { generatedAt: new Date().toISOString(), requestedSources: allowedSources || Object.keys(sources), sources,
    skippedExisting, skippedSent, skippedIncoming, skippedFull, ...(pageSize ? { page, pageSize } : {}),
    ...(scope === "new" ? { available, catalogTotal: pool.length - skippedSelf, skippedOutgoing } : {}),
    directory: { total: Object.keys(directory.players).length, updatedAt: directory.updatedAt, imports: directory.imports },
    uniqueIds: { total: values.length, missingTalents, missingAchievements, missingBeards, staleBeards,
      ...(!pageSize ? { ids: values.map((p) => p.userId) } : {}),
      values: rows.map(({ winHistory, ...player }) => ({
        ...(compact ? directoryProfile(player, allowedSources) : {
          ...player, observedWins: observedWins({ ...player, winHistory }, now), totalWins: sumWins(player),
          sourceCount: player.sources.length, bestRank: null,
          appearances: player.authority === undefined ? [] : [{ source: "local-directory", metricName: "authority", metricValue: player.authority }],
        }),
        beardDays: beardDaysAt(player.beard, now),
        beardDaysAtCheck: player.beard ? beardDaysAt(player.beard, Date.parse(player.beard.observedAt)) : null,
        isFriend: friendIds.has(player.userId), inviteSent: sentIds.has(player.userId),
        friendAddedAt: friendIds.has(player.userId) ? additions?.[player.userId] || null : null,
        isNewFriend: friendIds.has(player.userId) && inLastWeek(additions?.[player.userId], now),
        isNewPlayer: inLastWeek(player.firstSeenAt, now),
        isIncoming: incomingIds.has(player.userId), isOutgoing: outgoingIds.has(player.userId),
        ...(requests?.has(player.userId) ? {
          requestCreatedAt: requests.get(player.userId).requestCreatedAt ?? null,
          weaponDamage: requests.get(player.userId).weaponDamage ?? null,
        } : {}),
        friendsFull: fullIds.has(player.userId) && !friendIds.has(player.userId) && !incomingIds.has(player.userId) && !sentIds.has(player.userId),
        weeklyDamage: weekly?.get(player.userId)?.weeklyDamage ?? null,
        battleDamage: contributions?.get(player.userId) ?? null,
      })) } };
}

// Read-only UI pages share the parsed directory until an atomic save replaces
// the file. Never cache an account's relationships or use this for writes.
function createDirectoryBrowser(filePath = DIRECTORY_PATH) {
  let cached;
  return async function readDirectoryView() {
    const key = await directoryStamp(filePath);
    if (!key) {
      cached = null;
      return emptyDirectory();
    }
    if (cached?.key !== key) {
      const read = readJson(filePath, emptyDirectory()).catch(error => {
        if (cached?.key === key) cached = null;
        throw error;
      });
      cached = { key, read };
    }
    const directory = await cached.read;
    // The local view may add absent IDs. Copy individual records only if
    // a request supplies updated profile data (see overlayDirectoryPlayer).
    return { ...directory, players: { ...directory.players } };
  };
}

function overlayDirectoryPlayer(directory, row, source, at) {
  const id = observationId(row);
  if (!id) return;
  const existing = directory.players[id];
  if (existing) directory.players[id] = {
    ...existing, sources: [...existing.sources], sourceSeenAt: { ...existing.sourceSeenAt }, metrics: { ...existing.metrics },
  };
  mergePlayer(directory, row, source, at);
  const result = directory.players[id];
  if (!existing?.firstSeenAt && result) result.firstSeenAt = null;
}

function isFresh(metric, now = Date.now()) {
  const age = now - Date.parse(metric?.observedAt);
  return age >= 0 && age < DAY_MS && numeric(metric.value) !== null;
}

function gameData(response) {
  if (!response?.ok || response?.data?.success === false || response?.data?.data?.success === false) return null;
  return response.data?.data ?? response.data;
}

function checkProfileResponse(response) {
  const status = response?.status;
  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers) ?? response.retryAfterMs ?? null;
    const message = retryAfterMs > 0 ? "Повторите через " + Math.ceil(retryAfterMs / 1000) + " сек."
      : "Игра не указала время ожидания. Повторите позже.";
    throw Object.assign(new Error("Игра ограничила запросы профилей (HTTP 429). " + message), { status, retryAfterMs });
  }
  if (status === 401 || status === 403 || status >= 500) {
    throw Object.assign(new Error("Не удалось прочитать профили (HTTP " + status + "). Попробуйте позже."), { status });
  }
}

async function requestProfileData(read, stopOnTransportError) {
  let response;
  try {
    response = await read();
  } catch (error) {
    if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED") throw error;
    checkProfileResponse(error);
    if (stopOnTransportError && !error.status) {
      throw new Error("Связь с игрой прервалась. Уже прочитанные профили сохранены. Повторите чтение позже.");
    }
  }
  checkProfileResponse(response);
  return gameData(response);
}

// The full view includes the growth start, unlike brief, summary and roster.
// Whitelist the public fields here. Never store the full view or relationships.
async function readPlayerView(client, id, files, beardOnly) {
  const view = await requestProfileData(() => client.players.view(id, { retryOnRateLimit: false }), true);
  if (!view || String(view.userId) !== id) return false;
  const beard = normalizeBeard(view);
  const checked = Boolean(beard?.startedAt || beard?.canStart);
  if (!beardOnly || checked) {
    const { beardPhase, beardStartTime, nickname, authority } = view;
    files.observe({ userId: id, beardPhase, beardStartTime, ...(!beardOnly && { nickname, authority }) }, "player-view");
  }
  return checked;
}

// Memoize personal files for one operation. Persist successful observations
// together to avoid rewriting a large directory for every player.
async function openPersonalFiles(client, {
  force = false, batch, filePath = DIRECTORY_PATH, directory, recheckBelow = null, stopOnTransportError = false,
} = {}) {
  let data = directory || await readJson(filePath, emptyDirectory());
  const observations = [];
  const pending = new Map();
  const checkpoint = {};
  const checkedAchievements = new Set();
  const stats = { cached: 0, requested: 0, unavailable: 0, refreshed: 0, achievementsRead: 0 };
  const query = async (id) => {
    const metric = data.players[id]?.metrics?.talentPointsTotal;
    const staleFailure = recheckBelow !== null && metric?.value < recheckBelow
      && Date.now() - Date.parse(metric.observedAt) > 5 * 60_000;
    if (!force && !staleFailure && isFresh(metric) && friendCounter(metric.value) !== null
      && ["personal-file", "incoming-requests", "outgoing-requests", "friend-profiles"].includes(metric.source)) {
      stats.cached++;
      return Number(metric.value);
    }
    if (batch?.isCancelled?.()) return null;
    stats.requested++;
    const summary = await requestProfileData(
      () => client.friends.achievementSummary(id, { retryOnRateLimit: false }), stopOnTransportError);
    const overview = summary?.overview;
    const total = friendCounter(overview?.talentPointsTotal);
    if (!overview || [summary.userId, overview.userId].some(value => value != null && String(value) !== id)) {
      stats.unavailable++;
      return null;
    }
    const achievements = achievementThresholds(summary.unlockedAchievements);
    if (achievements) {
      checkedAchievements.add(id);
      stats.achievementsRead++;
    }
    if (total === null) stats.unavailable++;
    else stats.refreshed++;
    if (!achievements && total === null) return null;
    const { nickname, authority } = overview;
    observations.push({ player: { userId: id, nickname, authority, talentPointsTotal: total, achievements,
      achievementsUnlockedReward: friendCounter(overview.achievementsUnlockedReward),
      achievementsTotalReward: friendCounter(overview.achievementsTotalReward),
    }, source: "personal-file", at: new Date().toISOString() });
    return total;
  };
  return {
    stats,
    checkedAchievements,
    known(userId) {
      const player = data.players[String(userId)];
      return friendCounter(player?.talentPointsTotal) ?? friendCounter(player?.metrics?.talentPointsTotal?.value);
    },
    get(userId) {
      const id = String(userId);
      if (!pending.has(id)) pending.set(id, query(id));
      return pending.get(id);
    },
    observe(player, source) {
      observations.push({ player, source, at: new Date().toISOString() });
    },
    async flush({ release = false } = {}) {
      // A failed lookup can reject a concurrent group before its other reads
      // finish. Keep their successful observations for the next operation.
      await Promise.allSettled(pending.values());
      if (release) pending.clear();
      if (!observations.length || !filePath) return data;
      data = await saveObservations(observations, filePath, null, { checkpoint: release || checkpoint.stamp ? checkpoint : null });
      observations.length = 0;
      return data;
    },
  };
}

// A batch reads exactly one endpoint per player. Both modes use the same
// pacing, cancellation and checkpoints, including on rate-limit errors.
async function readProfileBatch(client, ids, {
  batch, directory, filePath = DIRECTORY_PATH, force = false, dryRun = false, reportTotals = false,
  achievements = false, beardOnly = false, refreshStale = false, intervalMs = null, limit = null,
} = {}) {
  if (beardOnly && achievements) throw new Error("Борода и достижения читаются отдельно.");
  const known = directory || await readJson(filePath, emptyDirectory());
  const unique = [...new Set(ids.map(String))];
  const mode = { achievements, beardOnly, refreshStale };
  const now = Date.now();
  const missing = force ? unique : unique.filter(id => needsProfileRead(known.players[id], mode, now));
  if (limit != null && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error("Укажите положительный лимит профилей.");
  if (intervalMs != null && (!Number.isSafeInteger(intervalMs) || intervalMs < 250 || intervalMs > 60_000)) {
    throw new Error("Интервал чтения профилей должен быть от 250 до 60 000 мс.");
  }
  const targets = limit == null ? missing : missing.slice(0, limit);
  const files = await openPersonalFiles(client, { directory: known, filePath, batch, force: force || achievements, stopOnTransportError: true });
  const total = targets.length;
  // Use one outstanding request for paced reads so a limit response stops
  // the batch before another profile is queued. Leave short legacy reads alone.
  const spacing = intervalMs ?? (beardOnly || achievements || total > 500 ? 1000 : 0);
  const width = spacing ? 1 : 4;
  const checkedBeards = [];
  batch?.setPlan(total, beardOnly ? { stage: "Reading beards", intervalMs: spacing }
    : { stage: "Reading talents", talentTotalsTotal: total, achievements, intervalMs: spacing });
  let completed = 0;
  let nextStart = 0;
  let updated = known;
  try {
    for (let offset = 0; !dryRun && offset < total && !batch?.isCancelled?.(); offset += width) {
      const delay = nextStart - Date.now();
      if (delay > 0) {
        if (batch?.wait) await batch.wait(delay);
        else await new Promise(resolve => setTimeout(resolve, delay));
        if (batch?.isCancelled?.()) break;
      }
      nextStart = Date.now() + spacing;
      const group = await Promise.allSettled(targets.slice(offset, offset + width).map(async (id) => {
        if (batch?.isCancelled?.()) return;
        if (beardOnly) {
          files.stats.requested++;
          const checked = await readPlayerView(client, id, files, true);
          if (checked && reportTotals) checkedBeards.push(id);
          if (checked) files.stats.refreshed++;
          else files.stats.unavailable++;
          completed++;
          batch?.completeTarget(id, checked);
          return;
        }
        const value = await files.get(id);
        completed++;
        batch?.completeTarget(id, achievements ? files.checkedAchievements.has(id) : value !== null);
        batch?.update({ talentTotalsLoaded: completed, talentTotalsCached: files.stats.cached,
          talentTotalsUnavailable: files.stats.unavailable, achievementsRead: files.stats.achievementsRead });
      }));
      const failure = group.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
      if (completed && completed % 100 === 0 && completed < total) await files.flush({ release: true });
    }
  } finally {
    updated = await files.flush();
  }
  return { ...files.stats, total, completed, skippedKnown: unique.length - missing.length, dryRun, achievements, beardOnly,
    remainingAfterLimit: missing.length - total, intervalMs: spacing,
    ...(reportTotals ? beardOnly ? { checkedBeards } : {
      checkedAchievements: [...files.checkedAchievements],
      knownTalents: Object.fromEntries(unique
        .map(id => [id, friendCounter(updated.players[id]?.talentPointsTotal)])
        .filter(([, value]) => value !== null)),
    } : {}),
    catalogTotal: Object.keys(updated.players).length };
}

async function refreshPlayerFiles(client, players, {
  force = false, verifyProfiles = false, profilesOnly = false, batch, filePath = DIRECTORY_PATH, directory,
} = {}) {
  const files = await openPersonalFiles(client, { force, batch, filePath, directory });
  const verifiedIds = [];
  batch?.setPlan(players.length, { stage: profilesOnly ? "Checking player IDs" : "Checking talent totals" });
  let updated = directory;
  try {
    for (const player of players) {
      if (batch?.isCancelled?.()) break;
      const id = String(player.userId);
      if (force && !verifyProfiles && !profilesOnly && client.players?.view) {
        // A manual profile refresh replaces the brief read with a full view.
        // It still takes just two requests including the talent summary.
        await readPlayerView(client, id, files, false);
      } else if (verifyProfiles || (client.players?.brief && (force || !isFresh(player.metrics?.authority)))) {
        const response = await client.players.brief(id, { retryOnRateLimit: false });
        checkProfileResponse(response);
        const brief = gameData(response);
        if (brief && String(brief.userId) === id) {
          files.observe(brief, "player-brief");
          if (verifyProfiles) verifiedIds.push(id);
        } else if (verifyProfiles) {
          // A pasted ID is not a player until the game confirms the profile.
          batch?.completeTarget(id, false);
          continue;
        }
      }
      if (profilesOnly) {
        batch?.completeTarget(id, true);
        continue;
      }
      if (batch?.isCancelled?.()) break;
      const total = await files.get(id);
      batch?.completeTarget(id, total !== null);
      batch?.update({ talentTotalsLoaded: files.stats.requested + files.stats.cached, talentTotalsCached: files.stats.cached,
        talentTotalsTotal: players.length, talentTotalsUnavailable: files.stats.unavailable });
    }
  } finally {
    updated = await files.flush();
  }
  return { directory: updated, ...files.stats, ...(verifyProfiles ? { verifiedIds } : {}) };
}

// The UI only offers lists that can discover people outside the roster.
// Contacts and the local archive are still available to the importer and CLI.
const FRIEND_LIST_GROUPS = {
  ratings: ["authority-top", "weekly-damage", "weekly-achievements", "prison-tops"],
  guilds: ["own-guild", "guild-members", "shodnyak-top"],
  events: ["pobeg-top", "cooking-candidates", "cooking-top"],
  extra: ["boss-last-killers", "weekly-overview", "master-top"],
};

function friendListSources(group) {
  const { ratings, guilds, events } = FRIEND_LIST_GROUPS;
  if (group === "main") return [...ratings, ...guilds, ...events];
  if (!Object.hasOwn(FRIEND_LIST_GROUPS, group)) throw new Error("Неизвестный список игроков.");
  return [...FRIEND_LIST_GROUPS[group]];
}

// Keep at most two independent reads in flight. The game client's global
// request interval still applies. Commit results in list order even on slow
// connections, so matching IDs always merge in the same order.
async function readListsInOrder(items, read, stopped, parallel) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length && !stopped()) {
      const index = cursor++;
      results[index] = await read(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, parallel ? 2 : 1) }, worker));
  return results;
}

function listRows(data, key) {
  const rows = Array.isArray(data) ? data : data?.[key];
  if (!Array.isArray(rows)) throw new Error("Игра не вернула список игроков.");
  return rows;
}

async function collectPlayerDirectory(client, options = {}, filePath = DIRECTORY_PATH) {
  const requested = normalizeDirectorySources(options.sources);
  const batch = options.batch;
  const parallel = options.parallelLists === true;
  const progress = options.listGroup && batch;
  progress?.setPlan?.(requested.length, { stage: "Collecting IDs from selected sources" });
  let fatal;
  const stopped = () => Boolean(fatal || batch?.isCancelled?.());
  const observations = [], statuses = {};
  const changes = { newIds: [], updated: 0, unchanged: 0 };
  const at = new Date().toISOString();
  const self = normalizeUserId(options.selfUserId);
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 100));
  const checkpoint = {};
  async function snapshot() {
    if (!checkpoint.directory) {
      // Only reuse this private snapshot if the file is unchanged under
      // saveObservations' lock. Another local panel may have written meanwhile.
      checkpoint.stamp = await directoryStamp(filePath);
      checkpoint.directory = await readJson(filePath, emptyDirectory());
    }
    return checkpoint.directory;
  }
  const add = (source, rows, ids = new Set()) => {
    for (const player of rows) {
      const id = observationId(player);
      if (!id || id === self) continue;
      ids.add(id);
      observations.push({ player, source, at });
    }
    return ids.size;
  };
  const recordFailure = (source, error) => {
    if (!fatal && (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_CHANGED"
      || error.status === 429 || error.status === 401)) {
      // Do not race a write against another in-flight read. Stop scheduling,
      // drain the outstanding reads, then flush successful observations once.
      fatal = error;
      options.onStop?.();
    }
    if (error.name !== "AbortError" || !stopped()) {
      statuses[source] = { ok: false, ...(error.status >= 400 ? { status: error.status } : {}) };
    }
  };
  const read = async (source, operation, rows, rowId = observationId) => {
    if (stopped()) return null;
    batch?.update({ stage: "Collecting IDs from selected sources", currentSource: source });
    try {
      const response = await operation();
      if ([401, 429].includes(response?.status)) checkProfileResponse(response);
      const payload = gameData(response);
      if (!payload) throw Object.assign(new Error("Список недоступен."), { status: response?.status });
      const players = rows(payload);
      if (players.length && !players.some(rowId)) throw new Error("Не удалось определить ID в списке.");
      return { payload, players };
    } catch (error) {
      recordFailure(source, error);
      return null;
    }
  };
  const leaderboards = requested.filter(source => DEFAULT_ID_COLLECTION_SOURCES.includes(source));
  const tops = await readListsInOrder(leaderboards, async source => {
    batch?.update({ stage: "Collecting IDs from selected sources", currentSource: source });
    try {
      const result = await readLeaderboardSource(client, source, limit);
      if ([401, 429].includes(result.status)) checkProfileResponse(result);
      if (result.ok) return result.items.slice(0, limit);
      statuses[source] = { ok: false, ...(result.status >= 400 ? { status: result.status } : {}) };
    } catch (error) {
      recordFailure(source, error);
    } finally {
      if (!stopped()) progress?.completeTarget?.(source, !statuses[source]);
    }
    return null;
  }, stopped, parallel);
  for (const [index, items] of tops.entries()) {
    if (!items) continue;
    const source = leaderboards[index];
    statuses[source] = { ok: true, total: add(source, items) };
    if (source === "weekly-damage") options.onWeekly?.(items, at);
  }
  // The ID list also covers friends skipped when the paged profiles change
  // during the scan. Manual collection already has this snapshot.
  let friendIds = options.roster?.friendIds;
  if (requested.includes("friend-list") && !stopped()) {
    try {
      const profiles = options.roster?.profiles || new Map();
      friendIds ||= await loadFriendIds(client, profiles);
      const total = add("friend-list", [...friendIds].map(userId => profiles.get(userId) || { userId }));
      statuses["friend-list"] = { ok: true, total };
    } catch (error) {
      recordFailure("friend-list", error);
    }
  }
  if (requested.includes("friend-profiles") && !stopped()) {
    // An insert-only background scan cannot update any known friend. Use the
    // complete ID list to skip redundant pages, not an assumed page count.
    const known = options.newOnly && friendIds ? (await snapshot()).players : null;
    const missing = friendIds && new Set([...friendIds].filter(id => id !== self && !known?.[id]));
    const seen = new Set();
    if (missing && !missing.size) statuses["friend-profiles"] = { ok: true, total: 0, skippedKnown: Boolean(known) };
    let pageSize = null;
    for (let page = 0; page < 512 && !stopped() && (!missing || missing.size); page++) {
      const result = await read("friend-profiles", () => client.friends.profiles(page, { pageSize: 100 }),
        data => listOrThrow({ ok: true, data }, "профили друзей"));
      if (!result) {
        if (statuses["friend-profiles"]) statuses["friend-profiles"].total = seen.size;
        break;
      }
      const rows = result.players;
      const before = seen.size;
      add("friend-profiles", rows, seen);
      if (missing) for (const row of rows) missing.delete(observationId(row));
      statuses["friend-profiles"] = { ok: true, total: seen.size };
      if (pageSize === null && rows.length) pageSize = rows.length;
      const friendsTotal = friendIds?.size;
      const expectedPages = friendsTotal != null && pageSize ? Math.ceil(friendsTotal / pageSize) : null;
      batch?.update({
        profilePagesLoaded: page + 1, friendsTotal: friendsTotal ?? seen.size,
        profilePagesTotal: expectedPages ? Math.max(expectedPages, page + 1) : null,
      });
      if (!rows.length || rows.length < pageSize || seen.size === before) break;
    }
  }
  const requestSources = ["incoming-requests", "outgoing-requests"].filter(source => requested.includes(source));
  if (requestSources.length && !stopped()) {
    try {
      const roster = options.roster || await readFriendRequests(client, options.selfUserId, { batch });
      for (const source of requestSources) {
        const rows = source === "incoming-requests" ? roster.incoming : roster.outgoing;
        statuses[source] = { ok: true, total: add(source, rows.values()) };
      }
    } catch (error) {
      for (const source of requestSources) recordFailure(source, error);
    }
  }
  const guild = requested.includes("own-guild") ? await read("own-guild", () => client.guild.status(), payload => {
    if (payload.inGuild === false) return [];
    return listRows(payload.members ?? payload.guild, "members")
      .map(p => ({ ...p, guildId: payload.guild?.guildId ?? p.guildId }));
  }) : null;
  if (guild) statuses["own-guild"] = { ok: true, total: add("own-guild", guild.players), inGuild: guild.payload.inGuild };
  if (requested.includes("own-guild") && !stopped()) progress?.completeTarget?.("own-guild", Boolean(guild));
  const ownGuildId = normalizeUserId(guild?.payload.guild?.guildId ?? guild?.payload.guildId);
  const seenGuilds = new Set();
  const guildLists = ["guild-members", "shodnyak-top"].filter(source => requested.includes(source));
  const useGuildHistory = guildLists.length && options.guildOffset == null && !stopped();
  const guildChecks = new Map();
  const lastGuildScan = useGuildHistory ? guildCheckHistory(await snapshot()) : null;
  const maxGuilds = Math.min(20, Math.max(0, Number(options.maxGuilds ?? 5)));
  for (const source of guildLists) {
    if (stopped()) break;
    const ranking = source === "shodnyak-top";
    const result = await read(source, () => ranking
      ? client.shodnyak.top() : client.get("/api/guild/recruitment/list", { query: { limit: 100 } }),
      payload => ranking ? listRows(payload, "entries")
        : listOrThrow({ ok: true, data: payload.guilds ?? payload }, "набор в бригады"),
      item => normalizeUserId(item?.guildId));
    if (!result) {
      if (!stopped()) progress?.completeTarget?.(source, false);
      continue;
    }
    const guilds = result.players;
    const ids = [...new Set(guilds.filter(item => !item?.isMine || !guild).map(item => normalizeUserId(item?.guildId))
      .filter(id => id && id !== ownGuildId))];
    if (useGuildHistory) ids.sort((a, b) => (lastGuildScan[a] || "").localeCompare(lastGuildScan[b] || ""));
    // An insert-only scan never advances known players' source timestamps.
    // Rotate the list itself so guilds with no new members don't stall it.
    else if (ids.length) ids.push(...ids.splice(0, options.guildOffset % ids.length));
    const remaining = ids.filter(id => !seenGuilds.has(id));
    const selected = remaining.slice(0, maxGuilds);
    const unique = new Set();
    let loaded = 0;
    const teams = await readListsInOrder(selected, guildId => {
      seenGuilds.add(guildId);
      return read("guild:" + guildId, () => client.get(`/api/guild/${guildId}/members`), data =>
        listOrThrow({ ok: true, data: data.members ?? data }, "состав бригады").map(player => ({ ...player, guildId })));
    }, stopped, parallel);
    for (const [index, team] of teams.entries()) {
      if (useGuildHistory && (team || !stopped())) guildChecks.set(selected[index], at);
      if (!team) continue;
      const key = "guild:" + selected[index];
      loaded++;
      statuses[key] = { ok: true, total: add(key, team.players), list: source };
      if (ranking) add(source, team.players, unique);
      else for (const player of team.players) {
        const id = observationId(player);
        if (id && id !== self) unique.add(id);
      }
    }
    statuses[source] = { ok: loaded === selected.length, total: unique.size, guilds: loaded, plannedGuilds: selected.length,
      duplicateGuilds: ids.length - remaining.length };
    if (!stopped()) progress?.completeTarget?.(source, statuses[source].ok);
  }
  const otherLists = {
    "cooking-candidates": [() => client.get("/api/lets-cook/candidates"), p => listRows(p, "candidates")],
    "cooking-top": [() => client.get("/api/lets-cook/top"), p => listRows(p, "top")],
    "pobeg-top": [() => client.pobeg.top(), p => listRows(p, "top").slice(0, limit)],
    "master-top": [() => client.get("/api/masters/1/top"), p => {
      if (!Object.hasOwn(p, "userId")) throw new Error("Игра не вернула лидера.");
      return p.userId ? [p] : [];
    }],
  };
  const others = requested.filter(source => Object.hasOwn(otherLists, source));
  const results = await readListsInOrder(others, async source => {
    const result = await read(source, ...otherLists[source]);
    if (!stopped()) progress?.completeTarget?.(source, Boolean(result));
    return result;
  }, stopped, parallel);
  for (const [index, result] of results.entries()) {
    if (!result) continue;
    const source = others[index];
    statuses[source] = { ok: true, total: add(source, result.players) };
  }
  let directory = observations.length || guildChecks.size
    ? await saveObservations(observations, filePath, changes, { newOnly: options.newOnly === true, checkpoint, guildChecks })
    : await snapshot();
  if (options.listGroup) {
    // Attribute each newly saved ID once, to its first list in the scan.
    // A player's stored sources still include every list they appeared in.
    for (const [group, sources] of Object.entries(FRIEND_LIST_GROUPS)) {
      for (const source of sources) {
        if (statuses[source]) Object.assign(statuses[source], { group, added: 0 });
      }
    }
    for (const id of changes.newIds) {
      const first = directory.players[id].sources[0];
      const status = statuses[statuses[first]?.list || first];
      if (status) status.added++;
    }
  }
  const totals = { added: changes.newIds.length, updated: changes.updated, unchanged: changes.unchanged };
  if (fatal) {
    fatal.added = changes.newIds.length;
    if (options.listGroup && fatal.status === 429) fatal.partial = { statuses, changes: totals };
    throw fatal;
  }
  if (requested.includes("historical-archive")) statuses["historical-archive"] = {
    ok: true, total: Object.values(directory.players).filter((player) => player.sources.includes("historical-archive")).length,
  };
  const count = options.newOnly ? 0 : Math.min(100, Math.max(0, Number(options.enrichLimit ?? 0)));
  if (!stopped() && count && changes.newIds.length) {
    // Optional enrichment is strictly for new IDs from this scan. Existing
    // players already got all the fields available in the lists themselves.
    const players = Object.fromEntries(changes.newIds.map(id => [id, directory.players[id]]));
    const candidates = asCollected({ ...directory, players }, {
      ...options, sources: requested, minTalents: null, minAuthority: null, scope: "new", pageSize: null,
    }).uniqueIds.values.filter((player) => friendCounter(player.talentPointsTotal) === null
      && (numeric(options.minAuthority) === null || player.authority == null || player.authority >= Number(options.minAuthority)));
    const chosen = candidates.slice(0, count);
    if (chosen.length) {
      batch?.update({ currentSource: null });
      const result = await refreshPlayerFiles(client, chosen, { filePath, directory, batch });
      directory = result.directory;
      statuses["personal-file"] = { ok: result.refreshed > 0, total: result.refreshed, unavailable: result.unavailable };
    }
  }
  return { directory, statuses, changes: totals };
}

async function importPlayerArchive(archiveDirs, filePath = DIRECTORY_PATH, onProgress = () => {}) {
  const directory = await readJson(filePath, emptyDirectory());
  let filesRead = 0;
  const observations = new Map();
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(file); continue; }
      if (!entry.name.endsWith(".json")) continue;
      const snapshot = await readJson(file, null).catch(() => null);
      if (!snapshot?.generatedAt || snapshot.responses?.weekly?.ok === false) continue;
      const rows = snapshot.leaderboard?.rows ?? snapshot.uniqueIds?.values ?? [];
      for (const row of rows) {
        const id = observationId(row);
        if (!id) continue;
        const old = observations.get(id);
        const firstSeenAt = old && old.firstSeenAt < snapshot.generatedAt ? old.firstSeenAt : snapshot.generatedAt;
        if (!old || snapshot.generatedAt > old.at) observations.set(id, { player: row, source: "historical-archive", at: snapshot.generatedAt, firstSeenAt });
        else old.firstSeenAt = firstSeenAt;
      }
      filesRead++;
      if (filesRead % 100 === 0) onProgress({ filesRead, players: observations.size });
    }
  }
  for (const dir of archiveDirs) await walk(dir);
  return locked(filePath, async () => {
    const latest = await readJson(filePath, directory);
    for (const observation of observations.values()) {
      mergePlayer(latest, observation.player, observation.source, observation.at);
      const player = latest.players[observationId(observation.player)];
      if (player && observation.firstSeenAt < player.firstSeenAt) player.firstSeenAt = observation.firstSeenAt;
    }
    latest.imports.archive = { at: new Date().toISOString(), filesRead, players: observations.size };
    latest.updatedAt = new Date().toISOString();
    await writeJson(filePath, latest);
    return latest.imports.archive;
  });
}

module.exports = {
  createDirectoryBrowser, overlayDirectoryPlayer, rememberRosterTalents,
  openPersonalFiles, readProfileBatch, readTalentBatch: readProfileBatch, refreshPlayerFiles,
  achievementThresholds, DIRECTORY_PATH, emptyDirectory, mergePlayer, saveObservations,
  asCollected, collectPlayerDirectory, importPlayerArchive, normalizeDirectorySources, parseDirectoryIds, friendListSources,
};
