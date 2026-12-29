"use strict";

const { createHash } = require("node:crypto");

function payloadOf(response) {
  const data = response?.data;
  return data?.data && typeof data.data === "object" ? data.data : data;
}

function claimId(value) {
  return typeof value === "string" && value.trim().length <= 200 ? value.trim()
    : Number.isSafeInteger(value) && value > 0 ? String(value) : "";
}

function pendingBossReward(data) {
  if (!data || data.success === false || data.rewardClaimed === true) return null;
  const ids = [...new Set((Array.isArray(data.unclaimedRewards) ? data.unclaimedRewards : [])
    .map(claimId).filter(Boolean))];
  const reward = data.reward && !Array.isArray(data.reward) && typeof data.reward === "object" ? data.reward : {};
  const processing = data.state === "reward_processing";
  const current = claimId(data.claimId);
  const id = ids.includes(current) ? current : ids[0] || (data.state === "reward" ? current : "");
  if (!id && !processing && data.state !== "reward" && !data.hasReward) return null;
  const matches = !id || !current || current === id;
  const sessionId = matches ? claimId(reward.sessionId) : "";
  const ref = id || sessionId;
  return {
    id, sessionId,
    // The local UI uses an opaque reference to confirm the same reward after a fresh read.
    key: ref ? createHash("sha256").update(ref).digest("hex") : null,
    ready: !processing,
    count: ids.length || 1,
    retryAfterMs: Number(data.retryAfterMs) > 0 ? Number(data.retryAfterMs) : null,
    reward: matches ? reward : {},
  };
}

function displayBossReward(data) {
  const pending = pendingBossReward(data);
  if (!pending) return null;
  const { reward, count, key, ready } = pending;
  return {
    ready, count, key,
    bossId: Number(reward.bossId) || null,
    title: typeof reward.title === "string" ? reward.title : null,
    mode: typeof reward.mode === "string" ? reward.mode : null,
    result: typeof reward.result === "string" ? reward.result : null,
  };
}

function bossClaimSucceeded(response) {
  const data = payloadOf(response);
  if (!response?.ok || response?.data?.success === false || response?.data?.error || !data || data.success === false || data.error
    || data.claimed === false || data.alreadyClaimed || data.ready === false) return false;
  const status = response.data.status ?? data.status;
  if (typeof status === "string") return status === "claimed";
  return response.data.success === true || data.success === true || data.claimed === true || Boolean(data.rewards);
}

const messages = {
  no_reward: "Награды уже нет. Обновите состояние боя.",
  not_ready: "Игра ещё начисляет награду.",
  changed: "Награда изменилась. Обновите состояние боя.",
  busy: "Уже забираем награду за этот бой.",
  error: "Игра не подтвердила получение награды.",
};

function declined(status, retryAfterMs = null) {
  return { ok: false, status: 409, data: { success: false, status, message: messages[status], retryAfterMs } };
}

const claims = new Set();
const lastCollected = new Map();

// Current game clients discover pending rewards through /bootstrap. An in-flight
// POST is never replayed, even if a manual click races the background runner.
function createBossClaimApi(request, accountKey) {
  let recent = null;
  async function bootstrap(options = {}) {
    const response = await request("GET", "/api/boss/bootstrap", options);
    const pending = response?.ok && response.data?.success !== false ? pendingBossReward(payloadOf(response)) : null;
    recent = pending?.id && pending.ready ? { pending, at: Date.now() } : null;
    return response;
  }

  async function rewards() {
    const response = await bootstrap();
    if (!response.ok || response.data?.success === false) return response;
    const data = payloadOf(response);
    const pending = pendingBossReward(data);
    return { ...response, data: {
      success: data?.success !== false,
      status: pending ? pending.ready ? "ready" : "not_ready" : "none",
      ready: Boolean(pending?.ready),
      retryAfterMs: pending?.retryAfterMs ?? null,
      rewards: pending ? {
        bossId: pending.reward.bossId ?? null,
        sessionId: pending.sessionId || null,
      } : null,
    } };
  }

  async function claim(payload, options = {}) {
    // At most one outstanding mutation per account. Different callers can
    // use different API clients or request a new claim after the first one.
    if (claims.has(accountKey)) return declined("busy");
    claims.add(accountKey);
    try {
      let pending = recent && Date.now() - recent.at < 5000 ? recent.pending : null;
      if (!pending) {
        const response = await bootstrap({ rateLimitRetries: 0 });
        if (!response.ok || response.data?.success === false || payloadOf(response)?.success === false) return response;
        pending = pendingBossReward(payloadOf(response));
      }
      recent = null;
      if (!pending) return declined("no_reward");
      if (!pending.ready) return declined("not_ready", pending.retryAfterMs);
      if ((options.expectedKey && pending.key !== options.expectedKey)
        || (payload?.claimId && String(payload.claimId) !== pending.id)
        || (options.expectedSessionId && pending.sessionId && pending.sessionId !== String(options.expectedSessionId))
        || (options.expectedBossId && pending.reward.bossId && Number(pending.reward.bossId) !== Number(options.expectedBossId))) {
        return declined("changed");
      }
      if (pending.key && lastCollected.get(accountKey) === pending.key) return declined("no_reward");
      const result = await request("POST", "/api/boss/claim", {
        json: pending.id ? { claimId: pending.id } : null, retryOnRateLimit: false, retryOnAuth: false,
      });
      if (!result?.ok) return result;
      if (bossClaimSucceeded(result)) {
        if (pending.key) {
          if (lastCollected.size >= 256) lastCollected.delete(lastCollected.keys().next().value);
          lastCollected.set(accountKey, pending.key);
        }
        return result;
      }
      const data = payloadOf(result);
      const status = result.data?.status || data?.status;
      const reason = Object.hasOwn(messages, status) ? status : "error";
      return { ...result, data: { ...result.data, success: false, message: data?.message || messages[reason] } };
    } finally {
      claims.delete(accountKey);
    }
  }

  return { bootstrap, rewards, claim };
}

module.exports = { createBossClaimApi, displayBossReward, bossClaimSucceeded };
