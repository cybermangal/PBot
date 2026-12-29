const fs = require("node:fs/promises");
const path = require("node:path");

// The game's weekly leaderboard resets Monday at 00:00 Moscow time.
// This is an independent counter for contributions seen in this account's battles.
function battleWeek(time) {
  const local = new Date(Number(time) + 10_800_000);
  local.setUTCDate(local.getUTCDate() - (local.getUTCDay() + 6) % 7);
  return local.toISOString().slice(0, 10);
}

const recent = new Map();
const snapshots = new Map();

function remember(cache, key, value) {
  if (cache.size >= 8 && !cache.has(key)) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

function readPlayers(payload, sessionId, bossId, accountId) {
  const players = new Map();
  function add(owner, rows, key) {
    if (!Array.isArray(rows) || owner?.success === false) return;
    if (owner?.sessionId != null && String(owner.sessionId) !== sessionId) return;
    if (bossId != null && owner?.bossId != null && Number(owner.bossId) !== Number(bossId)) return;
    for (const row of rows) {
      const id = String(row?.userId ?? row?.UserId ?? "");
      const raw = row?.[key] ?? (key === "totalDamage" ? row?.TotalDamage : row?.totalDamage);
      if (!/^[1-9]\d*$/.test(id) || id === String(accountId) || !["number", "string"].includes(typeof raw)) continue;
      const damage = Number(raw);
      if (Number.isSafeInteger(damage) && damage > (players.get(id) || 0)) players.set(id, damage);
    }
  }
  for (const source of [payload, payload.session, payload.rewards, payload.reward, payload.data]) {
    if (!source || typeof source !== "object" || source.success === false) continue;
    if (source.sessionId != null && String(source.sessionId) !== sessionId) continue;
    if (source.bossId != null && bossId != null && Number(source.bossId) !== Number(bossId)) continue;
    add(source, source.topDamage, "damage");
    add(source, source.friendDamageItems, "totalDamage");
    add(source.friendDamage, source.friendDamage?.items, "totalDamage");
  }
  return players;
}

function fileFor(dir, week) {
  return path.join(dir, "participants-" + week + ".jsonl");
}

// Called inside the account's existing history lock. Most repeated bootstrap
// responses don't write a byte. Store only IDs and changed cumulative counters.
async function recordParticipants(dir, accountId, pathname, payload, state, at) {
  if (!pathname.startsWith("/api/boss/")) return;
  const direct = pathname === "/api/boss/friend-damage";
  const reward = pathname === "/api/boss/claim" || pathname === "/api/boss/rewards"
    || (pathname === "/api/boss/bootstrap" && !payload.session && (payload.hasReward || payload.state === "reward"));
  const session = payload.session ?? payload;
  if (reward && (payload.error || payload.alreadyClaimed || payload.claimed === false || payload.ready === false)) return;
  const result = [payload.rewards, payload.reward, payload].find(row => Array.isArray(row?.topDamage)) ?? payload;
  const explicit = session.sessionId ?? session.SessionId ?? payload.sessionId ?? payload.friendDamage?.sessionId
    ?? payload.rewards?.sessionId ?? payload.reward?.sessionId ?? (reward ? payload.rewardSessionId : null);
  // GET /rewards is global and can still describe a previous fight with the
  // same boss. When the game omits the ID match its exact server start time.
  let match = explicit;
  if (match == null && reward && Number.isFinite(Date.parse(result.startedAt))) {
    for (const key of [state.activeSessionId, state.lastClosedSessionId]) {
      const candidate = key && state.sessions[key];
      if (candidate && candidate.bossId != null && Number(result.bossId) === Number(candidate.bossId)
        && Date.parse(result.startedAt) === Date.parse(candidate.serverStartedAt)) {
        match = key;
        break;
      }
    }
  }
  // An immediate hit or a successful claim can belong to the current session.
  const fallback = pathname === "/api/boss/claim" || pathname === "/api/boss/use-weapon";
  const id = String(match ?? (fallback ? state.activeSessionId : null) ?? "");
  if (!id || id.length > 200 || id.startsWith("pending:")) return;
  if (direct && state.activeSessionId && id !== state.activeSessionId) return;
  const battle = Object.hasOwn(state.sessions, id) ? state.sessions[id] : null;
  if (explicit == null && !battle) return;
  if (reward && battle?.serverStartedAt && Number.isFinite(Date.parse(result.startedAt))
    && Date.parse(result.startedAt) !== Date.parse(battle.serverStartedAt)) return;
  const bossId = battle?.bossId ?? session.bossId ?? payload.bossId;
  if (reward && bossId != null && result.bossId != null && Number(bossId) !== Number(result.bossId)) return;
  const time = Date.parse(at);
  const started = Date.parse(battle?.serverStartedAt ?? session.startedAt ?? result.startedAt ?? battle?.startedAt ?? battle?.firstSeenAt);
  const week = battleWeek(time);
  if (Number.isFinite(started) && battleWeek(started) !== week) return;
  const players = readPlayers(direct ? { friendDamage: payload } : payload, id, bossId, accountId);
  if (!players.size) return;
  const file = fileFor(dir, week);
  const last = recent.get(file);
  const totals = last?.id === id ? last.totals : new Map();
  const changed = [...players].filter(([userId, value]) => value > (totals.get(userId) || 0));
  if (!changed.length) return;
  await fs.appendFile(file, "\n" + JSON.stringify([time, id, changed]) + "\n");
  for (const [userId, value] of changed) totals.set(userId, value);
  remember(recent, file, { id, totals });
}

function mergeLines(index, lines) {
  for (const line of lines.split("\n")) {
    if (!line) continue;
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if (!Array.isArray(data)) continue;
    const [time, sessionId, changes] = data;
    if (!Number.isSafeInteger(time) || !sessionId || !Array.isArray(changes)) continue;
    for (const entry of changes) {
      if (!Array.isArray(entry)) continue;
      const [id, value] = entry;
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(value) || value <= 0) continue;
      const key = sessionId + ":" + id;
      const previous = index.peaks.get(key) || 0;
      if (value <= previous) continue;
      index.peaks.set(key, value);
      const row = index.players.get(id) || { damage: 0, battles: 0, lastAt: 0 };
      index.players.set(id, { damage: row.damage + value - previous, battles: row.battles + (previous ? 0 : 1),
        lastAt: Math.max(row.lastAt, time) });
    }
  }
}

// Only read the new tail after another fight or an update from another instance.
// The weekly file is append-only. Replaying a row after restart is idempotent.
async function readParticipantDamage(dir, now = Date.now()) {
  const file = fileFor(dir, battleWeek(now));
  const handle = await fs.open(file, "r").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!handle) return new Map();
  try {
    const { size, birthtimeMs } = await handle.stat();
    let index = snapshots.get(file);
    if (!index || index.birth !== birthtimeMs || size < index.offset) {
      index = remember(snapshots, file, { birth: birthtimeMs, offset: 0, peaks: new Map(), players: new Map() });
    }
    if (size > index.offset) {
      const start = index.offset;
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
      if (end > 0 && index.offset === start) {
        mergeLines(index, buffer.toString("utf8", 0, end));
        index.offset += end;
      }
    }
    return index.players;
  } finally { await handle.close(); }
}

module.exports = { battleWeek, readParticipantDamage, recordParticipants };
