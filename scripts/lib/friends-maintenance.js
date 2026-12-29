const { normalizeUserId } = require("./id-collector");

const DEFAULT_WEEKLY_DAMAGE_LIMIT = 100;

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

function asPositiveInt(value, fallback = null) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function asNonNegativeInt(value, fallback = null) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function asNonNegativeNumber(value, fallback = null) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function pickNumeric(...values) {
  for (const value of values) {
    const number = asNonNegativeNumber(value);
    if (number !== null) return number;
  }
  return null;
}

// Do not coerce missing game counters (including false and blanks) into
// a zero that could qualify a friend for removal.
function friendCounter(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function pickString(...values) {
  for (const value of values) {
    if (value === undefined || value === null) {
      continue;
    }
    const text = String(value).trim();
    if (text) {
      return text;
    }
  }
  return null;
}

function normalizeCriteriaOptions(options = {}) {
  const minTalents = asNonNegativeInt(
    options.minTalents ?? options["min-talents"] ?? options.talents,
    null,
  );
  const minWeeklyDamage = asNonNegativeNumber(
    options.minWeeklyDamage ?? options["min-weekly-damage"] ?? options.weeklyDamage,
    null,
  );
  const minTalentAchievement = asPositiveInt(
    options.minTalentAchievement ?? options["min-talent-achievement"] ?? options.talentAchievement,
    null,
  );
  const weeklyTopLimit = asPositiveInt(
    options.weeklyTopLimit ?? options["weekly-top-limit"],
    DEFAULT_WEEKLY_DAMAGE_LIMIT,
  ) ?? DEFAULT_WEEKLY_DAMAGE_LIMIT;
  const dryRun = toBool(options.dryRun ?? options["dry-run"], false);

  return {
    minTalents,
    minWeeklyDamage,
    minTalentAchievement,
    weeklyTopLimit,
    dryRun,
    hasAny: minTalents !== null || minWeeklyDamage !== null || minTalentAchievement !== null,
    needsWeeklyDamage: minWeeklyDamage !== null,
    needsTalents: minTalents !== null,
    needsTalentAchievement: minTalentAchievement !== null,
  };
}

function normalizeFriendCandidateRecord(item, extra = {}) {
  const record = item && typeof item === "object" ? item : {};
  const talentState = record.talentState && typeof record.talentState === "object"
    ? record.talentState
    : {};
  const spent = friendCounter(talentState.spentPoints ?? talentState.spent);
  const unspent = friendCounter(talentState.unspentPoints ?? talentState.unspent);

  return {
    userId: normalizeUserId(
      extra.userId
        ?? record.userId
        ?? record.friendUserId
        ?? record.fromUserId
        ?? record.toUserId
        ?? record.id,
    ),
    nickname: pickString(record.nickname, record.nick, record.name, extra.nickname),
    photoUrl: pickString(record.photoUrl, record.avatarUrl, record.avatar, extra.photoUrl),
    isIncoming: toBool(record.isIncoming, extra.isIncoming ?? true),
    isPending: toBool(record.isPending, extra.isPending ?? null),
    talentsCount: [
      record.talentPointsTotal,
      record.talentsCount,
      record.talentCount,
      record.talentsTotal,
      record.totalTalents,
      record.talentPoints,
      talentState.totalPoints,
      talentState.points,
      talentState.count,
      spent !== null && unspent !== null ? spent + unspent : null,
      extra.talentsCount,
    ].map(friendCounter).find((value) => value !== null) ?? null,
    weeklyDamage: pickNumeric(
      record.weeklyDamage,
      record.weekDamage,
      record.damageWeek,
      record.damage,
      extra.weeklyDamage,
    ),
    weeklyRank: asPositiveInt(record.weeklyRank ?? record.rank ?? extra.weeklyRank, null),
    weeklyDamageListed: extra.weeklyDamageListed ?? null,
    authority: friendCounter(record.authority) ?? friendCounter(extra.authority),
  };
}

function extractListPayload(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (!payload || typeof payload !== "object") {
    return [];
  }
  if (Array.isArray(payload.data)) {
    return payload.data;
  }
  if (payload.data && Array.isArray(payload.data.data)) {
    return payload.data.data;
  }
  for (const key of ["requests", "friends", "items", "list", "rows", "profiles", "values"]) {
    if (Array.isArray(payload[key])) {
      return payload[key];
    }
  }
  if (payload.data && typeof payload.data === "object") {
    return extractListPayload(payload.data);
  }
  return [];
}

function normalizeIncomingFriendRequestRecords(payload, selfUserId = null) {
  const records = extractListPayload(payload);
  const selfId = normalizeUserId(selfUserId);
  const seen = new Set();
  const candidates = [];

  for (const item of records) {
    const candidate = normalizeFriendCandidateRecord(item);
    if (!candidate.userId || seen.has(candidate.userId)) {
      continue;
    }
    if (selfId && candidate.userId === selfId) {
      continue;
    }
    if (candidate.isIncoming === false) {
      continue;
    }
    seen.add(candidate.userId);
    candidates.push(candidate);
  }

  return candidates;
}

function normalizeWeeklyDamageRows(payload) {
  const root = payload && typeof payload === "object" ? payload : {};
  if (root.data && typeof root.data === "object" && !Array.isArray(root.data)) {
    return normalizeWeeklyDamageRows(root.data);
  }
  const rows = Array.isArray(root.top)
    ? root.top
    : Array.isArray(root.data)
      ? root.data
      : Array.isArray(payload)
        ? payload
        : [];
  const normalized = [];
  const seen = new Set();

  for (const item of rows) {
    const userId = normalizeUserId(item && item.userId);
    if (!userId || seen.has(userId)) {
      continue;
    }
    seen.add(userId);
    normalized.push({
      userId,
      nickname: pickString(item.nickname, item.nick),
      photoUrl: pickString(item.photoUrl, item.avatarUrl),
      weeklyDamage: pickNumeric(item.damage, item.weeklyDamage, item.metricValue),
      weeklyRank: asPositiveInt(item.rank, null),
    });
  }

  return normalized;
}

async function loadWeeklyDamageMap(client, limit = DEFAULT_WEEKLY_DAMAGE_LIMIT) {
  const response = await client.weekly.top(limit);
  if (!response || !response.ok || response.data?.success === false) {
    throw new Error(`Could not load weekly damage top: HTTP ${response ? response.status : "unknown"}`);
  }
  const rows = normalizeWeeklyDamageRows(response.data).slice(0, limit);
  if (rows.length === 0) {
    throw new Error("Weekly damage ranking is empty or unavailable; no targets were selected.");
  }
  return new Map(rows.map((row) => [row.userId, row]));
}

function attachWeeklyDamage(candidates, weeklyDamageByUserId) {
  if (!(weeklyDamageByUserId instanceof Map)) {
    return candidates;
  }

  return candidates.map((candidate) => {
    const weekly = weeklyDamageByUserId.get(String(candidate.userId));
    if (!weekly) {
      return {
        ...candidate,
        weeklyDamage: null,
        weeklyRank: null,
        weeklyDamageListed: false,
      };
    }
    return {
      ...candidate,
      nickname: candidate.nickname || weekly.nickname,
      photoUrl: candidate.photoUrl || weekly.photoUrl,
      weeklyDamage: weekly.weeklyDamage,
      weeklyRank: weekly.weeklyRank,
      weeklyDamageListed: true,
    };
  });
}

function evaluateFriendCriteria(candidate, criteria) {
  const checks = [];
  const failed = [];
  const unknown = [];
  const checkMinimum = (key, expected, actual) => {
    if (expected == null) return;
    const passed = actual === null ? null : actual >= expected;
    const check = { key, actual, expected, comparison: ">=", passed };
    checks.push(check);
    if (passed === null) unknown.push(check);
    else if (!passed) failed.push(check);
  };

  checkMinimum("talents", criteria.minTalents, friendCounter(candidate.talentsCount));
  // For cleanup with both thresholds, exactly one profile counter applies.
  // Zero talents is a real observation. Damage remains an independent check.
  const talents = friendCounter(candidate.talentPointsTotal);
  if (criteria.minTalentAchievement == null || talents === null) {
    checkMinimum("authority", criteria.minAuthority, friendCounter(candidate.authority));
  }
  if (criteria.minAuthority == null || talents !== null) {
    checkMinimum("talentPointsTotal", criteria.minTalentAchievement, talents);
  }
  checkMinimum("weeklyDamage", criteria.minWeeklyDamage, asNonNegativeNumber(candidate.weeklyDamage));

  return {
    checks,
    failed,
    unknown,
    passed: failed.length === 0 && unknown.length === 0,
  };
}

function serializeCriteria(criteria) {
  return {
    minTalents: criteria.minTalents,
    ...(criteria.minAuthority == null ? {} : { minAuthority: criteria.minAuthority }),
    minWeeklyDamage: criteria.minWeeklyDamage,
    minTalentAchievement: criteria.minTalentAchievement,
    weeklyTopLimit: criteria.weeklyTopLimit,
  };
}

module.exports = {
  DEFAULT_WEEKLY_DAMAGE_LIMIT,
  asNonNegativeInt,
  asPositiveInt,
  attachWeeklyDamage,
  evaluateFriendCriteria,
  extractListPayload,
  friendCounter,
  loadWeeklyDamageMap,
  normalizeCriteriaOptions,
  normalizeFriendCandidateRecord,
  normalizeIncomingFriendRequestRecords,
  normalizeUserId,
  normalizeWeeklyDamageRows,
  serializeCriteria,
  toBool,
};
