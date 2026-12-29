const fs = require("node:fs/promises");
const path = require("node:path");
const readline = require("node:readline");
const { createReadStream } = require("node:fs");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { readJson, writeJson, locked } = require("./local-store");
const { resolveBossModeHp } = require("./boss-runner");
const { recordParticipants, readParticipantDamage } = require("./battle-participants");
const { logEvent } = require("./logger");
const { bossClaimSucceeded } = require("./boss-claim");

const HISTORY_DIR = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "personal-boss-history");
const PERIODS = { hourly: [60 * 60_000, 2 * 60_000], daily: [24 * 60 * 60_000, 60 * 60_000], weekly: [7 * 24 * 60 * 60_000, 6 * 60 * 60_000] };
const recordingErrors = new Map();
function number(value) { return value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value); }
function accountDirectory(accountId, directory = HISTORY_DIR) {
  if (!/^\d+$/.test(String(accountId))) throw new Error("Не определён аккаунт для личной истории.");
  return path.join(directory, String(accountId));
}
function payloadOf(value) {
  let payload = value && typeof value === "object" ? value : {};
  if (payload.data && typeof payload.data === "object") payload = payload.data;
  return payload;
}

function createBossHistoryObserver({ accountId, directory = HISTORY_DIR } = {}) {
  const accountPath = accountDirectory(accountId, directory);
  const statePath = path.join(accountPath, "state.json");
  let chain = Promise.resolve();
  return (observation) => {
    if (!observation.result?.ok || observation.result.data?.success === false) return Promise.resolve();
    const run = chain.catch(() => {}).then(() => locked(statePath, async () => {
      const { pathname, method, result, requestId, json = {}, at = new Date().toISOString() } = observation;
      if (pathname === "/api/boss/claim" && !bossClaimSucceeded(result)) return;
      if (!requestId || !Number.isFinite(Date.parse(at))) return;
      const payload = payloadOf(result.data);
      if (payload.success === false || payload.ok === false || result.data?.ok === false) return;
      const friendDamage = pathname === "/api/boss/friend-damage";
      const state = await readJson(statePath, { sessions: {}, activeSessionId: null });
      // Some results wrap the battle inside data but leave topDamage on the envelope.
      const observed = payload === result.data ? payload : { ...result.data, ...payload };
      await recordParticipants(accountPath, accountId, pathname, observed, state, at)
        .catch(error => logEvent("boss.participants_error", { code: error.code || "write" }));
      if (pathname === "/api/boss/rewards") return;
      // The leaderboard sometimes returns an empty object or the previous
      // battle. A response without the exact session cannot update health.
      if (friendDamage && (payload.sessionId == null || number(payload.currentHp) === null)) return;
      if (friendDamage && (String(payload.sessionId) !== state.activeSessionId
        || !state.sessions[state.activeSessionId] || state.sessions[state.activeSessionId].finished
        || (payload.bossId != null && Number(payload.bossId) !== state.sessions[state.activeSessionId].bossId))) return;
      if (payload.hasSession === false && !payload.session && !payload.sessionId && payload.currentHp === undefined && method !== "POST") {
        if (state.activeSessionId == null) return;
        state.lastClosedSessionId = state.activeSessionId;
        state.activeSessionId = null;
        await writeJson(statePath, state);
        return;
      }
      const events = [];
      const post = method === "POST";
      const start = post && pathname === "/api/boss/start-attack";
      const hit = post && ["/api/boss/use-weapon", "/api/vpi/spend-damage"].includes(pathname);
      const claim = post && pathname === "/api/boss/claim";
      if (claim && (payload.alreadyClaimed || payload.error || payload.claimed === false || payload.ready === false)) return;
      const surrender = post && pathname === "/api/boss/surrender";
      const session = friendDamage ? { sessionId: payload.sessionId, currentHp: payload.currentHp }
        : payload.session && typeof payload.session === "object" ? payload.session : payload;
      let sessionId = session.sessionId ?? session.SessionId;
      if (sessionId !== undefined && sessionId !== null && sessionId !== "") sessionId = String(sessionId);
      else sessionId = null;
      if (sessionId && (["__proto__", "constructor", "prototype"].includes(sessionId) || sessionId.length > 200)) return;
      if (claim) {
        const existing = state.sessions[sessionId || state.activeSessionId];
        if (!existing || existing.finished || (existing.bossId && session.bossId != null && Number(session.bossId) !== existing.bossId)) return;
      }
      if (start && !sessionId) sessionId = `pending:${requestId}`;
      if (sessionId && state.pendingStart && !sessionId.startsWith("pending:")) {
        const pending = state.sessions[state.pendingStart];
        if (pending && !state.sessions[sessionId] && (!session.bossId || Number(session.bossId) === pending.bossId)) {
          state.sessions[sessionId] = { ...pending, sessionId };
          state.sessions[sessionId].aliases = [...(pending.aliases || []), state.pendingStart];
          delete state.sessions[state.pendingStart];
        }
        state.pendingStart = null;
      }
      if (sessionId && (start || !state.sessions[sessionId]?.finished)) state.activeSessionId = sessionId;
      const key = sessionId || state.activeSessionId;
      if (!key) return;
      let current = state.sessions[key];
      if (!current) {
        current = { sessionId: key, bossId: number(session.bossId ?? json.bossId), mode: session.mode ?? json.mode ?? null,
          title: typeof session.title === "string" ? session.title.slice(0, 150) : null, firstSeenAt: at,
          lastPersonalDamage: null, started: false, finished: null, lastRequestId: null };
        state.sessions[key] = current;
      }
      if (current.lastRequestId === requestId || current.requests?.includes(requestId)) return;
      if (sessionId && Number.isFinite(Date.parse(session.startedAt))) current.serverStartedAt ??= session.startedAt;
      if (number(session.bossId ?? json.bossId) !== null) current.bossId = number(session.bossId ?? json.bossId);
      if (session.mode ?? json.mode) current.mode = String(session.mode ?? json.mode).slice(0, 40);
      if (typeof session.title === "string") current.title = session.title.slice(0, 150);
      // Capture the health of this specific fight before the session disappears.
      const maxHp = number(session.maxHp ?? payload.maxHp);
      const baseHp = number(session.baseHp ?? payload.baseHp);
      const fresh = !current.lastHpAt || Date.parse(at) >= Date.parse(current.lastHpAt);
      const atInitialHp = !current.observedDrop && current.lastHp > 0 && current.lastHp === current.maxHp;
      if (fresh && maxHp !== null && maxHp > 0) current.maxHp = Math.max(maxHp, current.observedMaxHp || 0);
      else if (!current.maxHp && baseHp !== null && baseHp > 0) current.maxHp = baseHp;
      const emit = (kind, extra = {}) => events.push({ id: `${kind}:${requestId}`, at, kind, sessionId: key,
        bossId: current.bossId, mode: current.mode, title: current.title, ...extra });
      if (start && !current.started && !payload.reused && !payload.alreadyActive && !payload.alreadyStarted) {
        current.started = true;
        current.startedAt = at;
        current.lastPersonalDamage = 0;
        current.lastPersonalAt = at;
        if (key.startsWith("pending:")) state.pendingStart = key;
        emit("started");
      }
      const personal = number(session.personalDamage ?? session.personalRawDamage ?? session.PersonalDamage);
      const previousPersonal = number(current.lastPersonalDamage);
      const pendingDamage = number(current.unreconciledDamage) || 0;
      let creditedDamage = 0;
      if (hit && !current.finished) {
        const direct = number(payload.damage ?? payload.rawDamage ?? payload.hitDamage ?? payload.deltaDamage
          ?? (pathname === "/api/vpi/spend-damage" ? payload.actualSpent ?? payload.ActualSpent : null));
        const delta = personal !== null && previousPersonal !== null && personal >= previousPersonal
          ? Math.max(0, personal - previousPersonal - pendingDamage) : null;
        const damage = direct !== null && direct >= 0 ? direct : delta;
        emit("hit", { damage, measurement: direct !== null ? "response" : delta !== null ? "personal_counter" : "unknown",
          weapon: String(json.weaponType ?? json.type ?? json.weapon ?? (pathname.includes("vpi") ? "needle" : "unknown")).slice(0, 50),
          count: Math.max(1, number(json.count) || 1) });
        creditedDamage = damage !== null && damage >= 0 ? damage : 0;
      }
      // A later counter can include hits whose responses omitted personalDamage.
      // Subtract those confirmed hits before recording any previously unseen damage.
      if (!current.finished && personal !== null && personal >= 0 && (previousPersonal === null || personal >= previousPersonal)) {
        const increase = previousPersonal === null ? 0 : personal - previousPersonal;
        const missing = Math.max(0, increase - pendingDamage - creditedDamage);
        if (missing > 0) emit("personal_progress", { damage: missing, fromAt: current.lastPersonalAt || at, measurement: "personal_counter" });
        current.unreconciledDamage = previousPersonal === null ? 0 : Math.max(0, pendingDamage + creditedDamage - increase);
        current.lastPersonalDamage = personal;
        current.lastPersonalAt = at;
      } else if (creditedDamage) current.unreconciledDamage = pendingDamage + creditedDamage;
      const rawHp = number(session.currentHp ?? session.bossHp ?? session.hp ?? payload.currentHp);
      const hp = rawHp === null ? null : Math.max(0, rawHp);
      // Only real HP observations go into the journal. Optional finishing
      // estimates are computed separately when building the report.
      if (!current.finished && hp !== null && fresh) {
        // On higher difficulties baseHp can still be the unscaled value.
        // Until the first decrease, a higher actual sample is a new starting
        // point. After a decrease, never rewind the checkpoint on a stale read.
        const initial = current.provisionalHp || !current.lastHpAt || (atInitialHp && hp > current.lastHp);
        if (initial && hp > (current.maxHp || 0)) current.maxHp = hp;
        const previousHp = initial ? (current.started ? number(current.maxHp) : null) : number(current.lastHp);
        if (previousHp === null || hp <= previousHp) {
          if (previousHp !== null && hp < previousHp) {
            emit("boss_progress", { damage: previousHp - hp, fromAt: current.lastHpAt || current.startedAt || at, fromHp: previousHp, toHp: hp });
            current.observedDrop = true;
          }
          current.observedMaxHp = Math.max(current.observedMaxHp || 0, hp);
          current.provisionalHp = false;
          current.lastHp = hp;
          current.lastHpAt = at;
        }
      } else if (start && !current.finished && hp === null && current.maxHp && !payload.reused && !payload.alreadyActive && !payload.alreadyStarted) {
        current.provisionalHp = true;
        current.lastHp = current.maxHp;
        current.lastHpAt = at;
      }
      const completed = fresh && (session.isCompleted === true || hp === 0 || claim);
      if (!current.finished && (completed || surrender)) {
        current.finished = surrender ? "surrendered" : "completed";
        const completionSource = surrender ? "surrender" : hp === 0 ? "health"
          : claim && (payload.success === true || result.data?.success === true || payload.claimed === true || payload.rewards || payload.reward)
            ? "claim" : "session";
        emit(current.finished, { maxHp: current.maxHp ?? null, completionSource });
      }
      current.lastRequestId = requestId;
      if (post) { current.requests ||= []; current.requests.push(requestId); }
      state.updatedAt = at;
      // Append before checkpointing. Reports deduplicate IDs if a process exits between the writes.
      if (events.length) await fs.appendFile(path.join(accountPath, `${at.slice(0, 10)}.jsonl`), "\n" + events.map((event) => JSON.stringify(event)).join("\n") + "\n");
      await writeJson(statePath, state);
      recordingErrors.delete(String(accountId));
    }));
    chain = run;
    run.catch((error) => recordingErrors.set(String(accountId), { at: new Date().toISOString(), message: error.message }));
    return run;
  };
}

const HISTORY_KINDS = new Set(["started", "hit", "personal_progress", "boss_progress", "completed", "surrendered"]);
const bossKey = (event) => `${event.bossId}:${event.mode || ""}`;

// The server and the UI normally run on the same PC. Use the browser zone
// explicitly so a day in the picker matches its labels even on a remote UI.
function historyDayKey(timeZone) {
  const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" });
  const cache = new Map();
  return (time) => {
    const minute = Math.floor(time / 60_000);
    if (!cache.has(minute)) cache.set(minute, formatter.format(time));
    return cache.get(minute);
  };
}

function historyWindow(options) {
  const period = Object.hasOwn(PERIODS, options.period) ? options.period : "daily";
  const [windowMs, bucketMs] = PERIODS[period];
  const toMs = options.to ? Date.parse(options.to) : Date.now();
  // Only an explicitly selected calendar day can be shorter/longer at DST.
  const fromMs = options.from && period === "daily" ? Date.parse(options.from) : toMs - windowMs;
  const duration = toMs - fromMs;
  if (!Number.isFinite(duration) || Math.abs(duration - windowMs) > 3600_000) {
    throw new Error("Некорректная дата истории боёв.");
  }
  return { period, fromMs, toMs, bucketMs, duration };
}

// A successful reward claim can arrive before another zero-HP snapshot.
// The remaining HP at the last actual check then bounds the final interval.
// Do not infer damage from the catalog, a victory alone, or the start value.
function confirmedFinishIntervals(events, sessions) {
  const otherRequests = new Set(), lastChanges = new Map(), invalid = new Set();
  for (const event of events) {
    if (!event || !event.sessionId || !HISTORY_KINDS.has(event.kind)) continue;
    const session = sessions.get(String(event.sessionId));
    if (!session) continue;
    if (event.kind === "surrendered") invalid.add(session);
    if (event.kind !== "completed" && typeof event.id === "string") {
      otherRequests.add(event.id.slice(event.id.indexOf(":") + 1));
    }
    if (event.kind === "boss_progress" && (!lastChanges.has(session)
      || Date.parse(event.at) > Date.parse(lastChanges.get(session).at))) lastChanges.set(session, event);
  }
  const estimates = [], used = new Set();
  for (const event of events) {
    if (event?.kind !== "completed" || !event.sessionId || !event.id?.startsWith?.("completed:")) continue;
    const session = sessions.get(String(event.sessionId));
    if (!session || session.finished !== "completed" || invalid.has(session) || used.has(session)) continue;
    used.add(session);
    const requestId = event.id.slice("completed:".length);
    // Older entries have no completionSource. Of the tracked POST requests,
    // only a claim emits a completion without a hit, start or surrender.
    const legacyClaim = event.completionSource === undefined && session.requests?.includes(requestId)
      && !otherRequests.has(requestId);
    if (!legacyClaim && event.completionSource !== "claim") continue;
    if (event.bossId != null && Number(event.bossId) !== Number(session.bossId)) continue;
    if (event.mode && session.mode && event.mode !== session.mode) continue;
    const hp = number(session.lastHp), maxHp = number(session.maxHp);
    const start = Date.parse(session.lastHpAt), end = Date.parse(event.at);
    if (session.provisionalHp || !(hp > 0 && hp <= maxHp && start > Date.parse(session.startedAt) && end > start)) continue;
    const last = lastChanges.get(session);
    if (last ? !(Date.parse(last.at) <= start && number(last.toHp) === hp) : hp !== maxHp) continue;
    estimates.push({ ...event, id: "finish:" + requestId, kind: "boss_progress", damage: hp,
      fromAt: session.lastHpAt, estimatedFinish: true });
  }
  return estimates;
}

// Older checkpoints moved the start to its game session without keeping the
// temporary ID in aliases. Match the exact start request and all identifying
// fields. Never join consecutive fights merely because the same boss appears.
function linkLegacyStarts(events, sessions) {
  const starts = new Map();
  for (const event of events) {
    if (event?.kind !== "started" || typeof event.sessionId !== "string"
      || !event.sessionId.startsWith("pending:") || sessions.has(event.sessionId)) continue;
    const requestId = event.sessionId.slice(8);
    if (requestId && event.id === "started:" + requestId) starts.set(requestId, event);
  }
  if (!starts.size) return;
  const matches = new Map();
  for (const [id, battle] of sessions) {
    if (battle?.started !== true || String(battle.sessionId) !== id || !Array.isArray(battle.requests)) continue;
    for (const request of battle.requests) {
      const event = starts.get(request);
      if (!event || !event.bossId || Number(event.bossId) !== Number(battle.bossId)
        || !event.mode || event.mode !== battle.mode || !event.at || event.at !== battle.startedAt) continue;
      const prior = matches.get(event.sessionId);
      matches.set(event.sessionId, prior === undefined || prior === battle ? battle : null);
    }
  }
  for (const [id, battle] of matches) if (battle) sessions.set(id, battle);
}

function* historyObservations(events, sessions) {
  const seen = new Set();
  const estimates = confirmedFinishIntervals(events, sessions);
  for (const item of estimates.length ? events.concat(estimates) : events) {
    if (!item || !HISTORY_KINDS.has(item.kind) || (item.id && seen.has(item.id))) continue;
    const time = Date.parse(item.at);
    if (!Number.isFinite(time)) continue;
    const progress = item.kind === "boss_progress" || item.kind === "personal_progress";
    const damage = number(item.damage);
    if (progress && (damage === null || damage <= 0)) continue;
    if (item.id) seen.add(item.id);
    const start = progress ? Date.parse(item.fromAt) : NaN;
    const interval = Number.isFinite(start) && start < time;
    const through = (edge) => interval
      ? damage * Math.max(0, Math.min(time, edge) - start) / (time - start)
      : time < edge ? damage : 0;
    yield { item, time, progress, damage, start, interval, through };
  }
}

// The wallet and the chart use the same measured changes. Keep the optional
// estimate separate so the user can toggle it without a second history read.
function buildBossDamageWindows(events, sessionRecords = {}, toMs = Date.now()) {
  const sessions = new Map(Object.entries(sessionRecords));
  for (const battle of [...sessions.values()]) {
    for (const alias of battle?.aliases || []) sessions.set(alias, battle);
  }
  const windows = Object.entries(PERIODS).map(([period, [length]]) => ({
    from: toMs - length, period, activity: false, personal: 0, unknownHits: 0, hp: 0, estimate: 0,
  }));
  for (const { item, time, progress, damage, through } of historyObservations(events, sessions)) {
    if (time < toMs - PERIODS.weekly[0]) continue;
    for (const totals of windows) {
      if (progress) {
        const amount = through(toMs) - through(totals.from);
        if (!(amount > 0)) continue;
        if (item.estimatedFinish) totals.estimate += amount;
        else if (item.kind === "boss_progress") totals.hp += amount;
        else totals.personal += amount;
      } else {
        if (time < totals.from || time >= toMs) continue;
        if (item.kind === "hit") {
          if (damage !== null && damage >= 0) totals.personal += damage;
          else totals.unknownHits++;
        }
      }
      totals.activity = true;
    }
  }
  return Object.fromEntries(windows.map(({ period, activity, hp, estimate, personal, unknownHits }) => [period, {
    period,
    source: "personal_boss_history",
    generatedAt: new Date(toMs).toISOString(),
    available: activity,
    self: activity && (personal > 0 || !unknownHits) ? { damage: personal } : null,
    all: hp > 0 || estimate > 0 ? { damage: hp, estimatedFinishDamage: estimate } : null,
  }]));
}

function buildBossHistoryReport(events, options = {}) {
  const { period, fromMs, toMs, bucketMs, duration } = historyWindow(options);
  // The viewer may be in a different time zone. The calendar picker sends
  // local midnight boundaries plus the same clock time on the preceding day.
  const dayStart = Date.parse(options.previousFrom);
  const dayEnd = Date.parse(options.previousTo);
  const validDay = options.from && period === "daily" && Math.abs(fromMs - dayStart - 86_400_000) <= 3_600_000
    && dayEnd >= dayStart && dayEnd <= fromMs;
  const previousFrom = validDay ? dayStart : fromMs - duration;
  const previousTo = validDay ? dayEnd : fromMs;
  const comparison = { from: new Date(previousFrom).toISOString(), to: new Date(previousTo).toISOString(),
    partialDay: previousTo < fromMs };
  const dayKey = historyDayKey(options.timeZone);
  const includeFinishes = options.includeFinishes === true || options.includeFinishes === "true";
  const counts = () => ({ damage: 0, bossDamage: 0, hits: 0, started: 0, completed: 0, surrendered: 0, progressIntervals: 0,
    estimatedFinishDamage: 0, unknownDamageHits: 0 });
  const buckets = Array.from({ length: Math.ceil(duration / bucketMs) }, (_, index) => ({
    at: new Date(fromMs + index * bucketMs).toISOString(), ...counts(), defeatedBossHp: 0,
  }));
  const summary = { ...counts(), defeatedBossHp: 0, allTimeDamage: 0, allTimeBossDamage: 0, personalCounterIntervals: 0,
    allTimeDefeatedBossHp: 0, estimatedHpCompletions: 0, unknownHpCompletions: 0, allTimeEstimatedHpCompletions: 0, allTimeUnknownHpCompletions: 0 };
  const previous = counts();
  const finishEstimates = { included: includeFinishes, battles: 0, damage: 0, previous: 0, allTime: 0 };
  const bosses = new Map(), available = new Map(), days = new Map(), fights = new Map();
  const completedSessions = new Set();
  const catalog = new Map((options.bossCatalog?.bosses || []).map((boss) => [Number(boss.id), boss]));
  const sessions = new Map(Object.entries(options.sessions || {}));
  const observedHealth = new Map();
  const rememberHp = (battle) => {
    const hp = number(battle?.maxHp);
    if (hp === null || hp <= 0 || !battle.bossId || !battle.mode) return;
    const key = bossKey(battle);
    if (!observedHealth.has(key)) observedHealth.set(key, new Set());
    observedHealth.get(key).add(hp);
  };
  for (const battle of [...sessions.values()]) {
    rememberHp(battle);
    for (const alias of battle?.aliases || []) sessions.set(alias, battle);
  }
  linkLegacyStarts(events, sessions);
  for (const event of events) rememberHp(event);
  const timeline = [];
  function rememberActivity(time, kind) {
    const day = dayKey(time);
    if (!days.has(day)) days.set(day, { day, lastAt: new Date(time).toISOString(), completed: 0, started: 0 });
    const activity = days.get(day);
    if (kind === "boss_progress") activity.hasBossDamage = true;
    if (time > Date.parse(activity.lastAt)) activity.lastAt = new Date(time).toISOString();
    if (kind === "completed" || kind === "started") activity[kind]++;
  }
  const bucketIndex = (time) => Math.min(buckets.length - 1, Math.max(0, Math.floor((time - fromMs) / bucketMs)));
  // A later observation may straddle either edge of a historical window.
  // Clip first, then spread the measured change over the intersecting bins.
  function allocate(field, amount, start, end) {
    if (!Number.isFinite(start) || start >= end) {
      if (end < fromMs || end >= toMs) return 0;
      const bucket = buckets[bucketIndex(end)];
      bucket[field] += amount;
      if (field === "bossDamage") bucket.progressIntervals++;
      return amount;
    }
    const a = Math.max(start, fromMs), b = Math.min(end, toMs);
    if (b <= a) return 0;
    for (let index = bucketIndex(a); index <= bucketIndex(b - 1); index++) {
      const left = fromMs + index * bucketMs;
      const overlap = Math.min(b, left + bucketMs) - Math.max(a, left);
      buckets[index][field] += amount * overlap / (end - start);
      if (field === "bossDamage") buckets[index].progressIntervals++;
    }
    return amount * (b - a) / (end - start);
  }
  for (const { item, time, progress, damage, start, interval, through } of historyObservations(events, sessions)) {
    const savedSession = sessions.get(String(item.sessionId));
    const event = savedSession ? { ...item, sessionId: savedSession.sessionId || item.sessionId, bossId: item.bossId ?? savedSession.bossId,
      mode: item.mode || savedSession.mode, title: item.title || savedSession.title } : item;
    const sessionKey = event.sessionId || event.id || event;
    if (event.kind === "completed") {
      if (completedSessions.has(sessionKey)) continue;
      completedSessions.add(sessionKey);
    }
    const key = bossKey(event);
    const identity = { bossId: event.bossId, mode: event.mode, title: event.title };
    if (event.bossId != null && (!available.has(key) || !available.get(key).title)) available.set(key, identity);
    if (options.boss && key !== String(options.boss)) continue;
    if (item.estimatedFinish) {
      const current = through(toMs) - through(fromMs);
      finishEstimates.damage += current;
      finishEstimates.previous += through(previousTo) - through(previousFrom);
      finishEstimates.allTime += through(toMs);
      if (current > 0) finishEstimates.battles++;
      if (!includeFinishes) continue;
    }
    // Intervals, like chart bins, end at an exclusive edge. A last observation
    // at midnight must not add a day that opens on an empty chart.
    rememberActivity(interval ? time - 1 : time, event.kind);
    if (interval && dayKey(start) !== dayKey(time - 1)) {
      rememberActivity(start, event.kind);
      // Half-day sampling also covers 23/25-hour local days. Bound the work
      // for a corrupt timestamp spanning years in a hand-edited log.
      if (time - start <= 366 * 86_400_000) {
        for (let cursor = start + 43_200_000; cursor < time; cursor += 43_200_000) rememberActivity(cursor, event.kind);
      }
    }
    const targets = () => {
      if (!bosses.has(key)) bosses.set(key, { ...identity, ...counts(), defeatedBossHp: 0, estimatedHpCompletions: 0, unknownHpCompletions: 0 });
      if (!fights.has(sessionKey)) fights.set(sessionKey, { ...identity, ...counts(), at: event.at, startedAt: null, finishedAt: null });
      const fight = fights.get(sessionKey);
      if (time > Date.parse(fight.at)) fight.at = event.at;
      return [summary, bosses.get(key), fight];
    };
    if (progress) {
      const field = event.kind === "boss_progress" ? "bossDamage" : "damage";
      summary[field === "bossDamage" ? "allTimeBossDamage" : "allTimeDamage"] += through(toMs);
      if (time < previousFrom) continue;
      const before = through(previousTo) - through(previousFrom);
      previous[field] += before;
      if (item.estimatedFinish) previous.estimatedFinishDamage += before;
      else if (before > 0 && field === "bossDamage") previous.progressIntervals++;
      const allocated = allocate(item.estimatedFinish ? "estimatedFinishDamage" : field, damage, start, time);
      if (allocated > 0) {
        for (const target of targets()) {
          target[field] += allocated;
          if (item.estimatedFinish) target.estimatedFinishDamage += allocated;
          else if (field === "bossDamage") target.progressIntervals++;
        }
        if (field === "damage") summary.personalCounterIntervals++;
      }
      continue;
    }
    // Half-open ranges count a hit at midnight in exactly one calendar day.
    if (time >= toMs) continue;
    const measuredHit = damage !== null && damage >= 0;
    if (event.kind === "hit" && measuredHit) summary.allTimeDamage += damage;
    if (time >= previousFrom && time < previousTo) {
      if (event.kind === "hit") {
        previous.hits++;
        if (measuredHit) previous.damage += damage;
        else previous.unknownDamageHits++;
      } else previous[event.kind]++;
    }
    let bossHp = null;
    let hpSource = null;
    if (event.kind === "completed") {
      const measuredHp = [event.maxHp, savedSession?.maxHp].map(number).find((hp) => hp !== null && hp > 0);
      if (measuredHp !== undefined) { bossHp = measuredHp; hpSource = "session"; }
      else {
        const observed = observedHealth.get(`${event.bossId}:${event.mode}`);
        const baseHp = number(catalog.get(Number(event.bossId))?.baseHp);
        if (observed?.size === 1) { bossHp = [...observed][0]; hpSource = "observed_mode_estimate"; }
        else if (baseHp !== null && baseHp > 0 && ["pacansky", "blotnoy", "avtoritetny", "vorovskoy", "odin"].includes(event.mode)) {
          bossHp = resolveBossModeHp(baseHp, event.mode); hpSource = "catalog_estimate";
        }
      }
      if (bossHp !== null) summary.allTimeDefeatedBossHp += bossHp;
      else summary.allTimeUnknownHpCompletions++;
      if (hpSource?.endsWith("_estimate")) summary.allTimeEstimatedHpCompletions++;
    }
    if (time < fromMs) continue;
    const rows = targets();
    const [, boss, fight] = rows;
    const bucket = buckets[bucketIndex(time)];
    if (event.kind === "hit") {
      for (const target of [...rows, bucket]) {
        target.hits++;
        if (measuredHit) target.damage += damage;
        else target.unknownDamageHits++;
      }
    } else {
      for (const target of [...rows, bucket]) target[event.kind]++;
      if (event.kind === "started") fight.startedAt = event.at;
      else fight.finishedAt = event.at;
      if (event.kind === "completed") {
        if (bossHp !== null) { summary.defeatedBossHp += bossHp; boss.defeatedBossHp += bossHp; bucket.defeatedBossHp += bossHp; }
        else { summary.unknownHpCompletions++; boss.unknownHpCompletions++; }
        if (hpSource?.endsWith("_estimate")) { summary.estimatedHpCompletions++; boss.estimatedHpCompletions++; }
      }
      timeline.push(event.kind === "completed" ? { ...event, bossHp, hpSource } : { ...event });
    }
  }
  let cumulative = 0, cumulativeHp = 0, cumulativeBossDamage = 0, cumulativeEstimated = 0;
  for (const bucket of buckets) {
    bucket.bossDamage += bucket.estimatedFinishDamage;
    cumulativeEstimated += bucket.estimatedFinishDamage;
    bucket.cumulativeEstimatedFinishDamage = cumulativeEstimated;
    cumulative += bucket.damage;
    bucket.cumulativeDamage = cumulative;
    cumulativeHp += bucket.defeatedBossHp;
    bucket.cumulativeDefeatedBossHp = cumulativeHp;
    cumulativeBossDamage += bucket.bossDamage;
    bucket.cumulativeBossDamage = cumulativeBossDamage;
  }
  const activityDays = [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
  const recent = (a, b) => Date.parse(b.at) - Date.parse(a.at);
  summary.battles = fights.size;
  summary.measuredBattles = [...fights.values()].filter((fight) => fight.progressIntervals > 0).length;
  summary.coveredBattles = [...fights.values()].filter((fight) => fight.bossDamage > 0).length;
  return { generatedAt: new Date().toISOString(), period, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(),
    bucketMs, summary, previous, comparison, finishEstimates, buckets, activityDays, availableBosses: [...available.values()],
    bosses: [...bosses.values()].sort((a, b) => b.bossDamage - a.bossDamage || b.damage - a.damage),
    fights: [...fights.values()].sort(recent),
    timeline: timeline.sort(recent).slice(0, 250) };
}

// Reusing parsed JSONL pages keeps period/metric changes local and fast.
// The limit is for source bytes, shared across every account in this process.
// The on-disk files remain authoritative, including writes from other panels.
const eventCache = new Map();
const HISTORY_CACHE_BYTES = 12 * 1024 * 1024;
let cachedBytes = 0;
async function readHistoryFile(file) {
  const stat = await fs.stat(file, { bigint: true });
  const key = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  const cached = eventCache.get(file);
  if (cached) {
    eventCache.delete(file);
    if (cached.key === key) {
      eventCache.set(file, cached);
      return cached.events;
    }
    cachedBytes -= cached.size;
  }
  const events = [];
  const lines = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); }
    catch { /* An interrupted trailing write is not an event. */ }
  }
  const size = Number(stat.size);
  if (size > 0 && size <= HISTORY_CACHE_BYTES && !eventCache.has(file)) {
    while (cachedBytes + size > HISTORY_CACHE_BYTES) {
      const oldest = eventCache.keys().next().value;
      cachedBytes -= eventCache.get(oldest).size;
      eventCache.delete(oldest);
    }
    eventCache.set(file, { key, size, events });
    cachedBytes += size;
  }
  return events;
}

async function readBossHistoryInputs(accountId, directory, since = "") {
  const accountPath = accountDirectory(accountId, directory);
  const files = await fs.readdir(accountPath).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  const events = [];
  for (const file of files.filter((name) => name >= since && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()) {
    for (const event of await readHistoryFile(path.join(accountPath, file))) events.push(event);
  }
  if (since && !events.length) return { events, sessions: {} };
  const statePath = path.join(accountPath, "state.json");
  let state = await readJson(statePath, { sessions: {} });
  // Earlier recorders omitted HP, but the account's automation journal often
  // contains the exact battle snapshots. Preserve recovered values before the
  // journal rotates; do not replace them with today's catalog estimate.
  if (Object.values(state.sessions).some((session) => !session.maxHp)) {
    const root = path.dirname(directory);
    const instances = await fs.readdir(path.join(root, "instances"), { withFileTypes: true }).catch(() => []);
    const roots = [root, ...instances.filter((entry) => entry.isDirectory() && /^port-\d+$/.test(entry.name)).map((entry) => path.join(root, "instances", entry.name))];
    const health = new Map();
    const visit = (value) => {
      if (!value || typeof value !== "object") return;
      const maxHp = number(value.maxHp ?? value.baseHp);
      if (value.sessionId && maxHp !== null && maxHp > 0) health.set(String(value.sessionId), { maxHp, bossId: number(value.bossId) });
      for (const key of ["snapshot", "finalSnapshot", "summary", "session", "startResult", "result", "settle", "start"]) visit(value[key]);
    };
    for (const sourceRoot of roots) {
      const journal = await readJson(path.join(sourceRoot, "accounts", String(accountId), "boss-automation-events-latest.json"), null).catch(() => null);
      for (const event of journal?.events || []) visit(event.details);
    }
    const missing = [...health].filter(([id, value]) => state.sessions[id] && !state.sessions[id].maxHp && value.bossId === state.sessions[id].bossId);
    if (missing.length) state = await locked(statePath, async () => {
      const latest = await readJson(statePath, { sessions: {} });
      for (const [id, value] of missing) if (latest.sessions[id] && !latest.sessions[id].maxHp) latest.sessions[id].maxHp = value.maxHp;
      await writeJson(statePath, latest);
      return latest;
    });
  }
  // A completion may be the first event in this window. A previous HP
  // observation proves the estimate even when it predates the week.
  if (since) {
    const earlier = new Set();
    for (const event of events) {
      if (event?.kind !== "completed") continue;
      const day = String(state.sessions?.[event.sessionId]?.lastHpAt || "").slice(0, 10);
      if (day && day < since && /^\d{4}-\d{2}-\d{2}$/.test(day) && files.includes(day + ".jsonl")) earlier.add(day);
    }
    for (const day of earlier) {
      for (const event of await readHistoryFile(path.join(accountPath, day + ".jsonl"))) events.push(event);
    }
  }
  return { events, sessions: state.sessions };
}

async function readBossDamageWindows(accountId, now = Date.now(), directory = HISTORY_DIR) {
  const since = new Date(now - PERIODS.weekly[0]).toISOString().slice(0, 10);
  const { events, sessions } = await readBossHistoryInputs(accountId, directory, since);
  return buildBossDamageWindows(events, sessions, now);
}

async function readBossHistory(accountId, options = {}, directory = HISTORY_DIR) {
  const { events, sessions } = await readBossHistoryInputs(accountId, directory);
  return { accountId: String(accountId), recordingError: recordingErrors.get(String(accountId)) || null, ...buildBossHistoryReport(events, { ...options, sessions }) };
}

function readBattleContributions(accountId, directory = HISTORY_DIR, now = Date.now()) {
  return readParticipantDamage(accountDirectory(accountId, directory), now);
}

module.exports = { HISTORY_DIR, createBossHistoryObserver, buildBossHistoryReport, readBossHistory, buildBossDamageWindows, readBossDamageWindows, readBattleContributions };
