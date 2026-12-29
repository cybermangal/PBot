"use strict";

const { getMoscowDateKey } = require("./automation-state");

const positiveInt = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

function energyRules(init) {
  return {
    energyRestoreIntervalSeconds: positiveInt(init?.energyRestoreIntervalSeconds),
    energySoapRefillCost: positiveInt(init?.energySoapRefillCost),
    energyChefirRefillCost: positiveInt(init?.energyChefirRefillCost),
  };
}

function freeEnergyBudget(init, podogrev, msLeft) {
  const interval = energyRules(init).energyRestoreIntervalSeconds;
  const restored = ms => interval ? Math.floor(Math.max(0, ms) / (interval * 1000)) : 0;
  return {
    todayFreeEnergy: Number(init.energy || 0) + restored(msLeft) + Number(podogrev.collectableEnergy || 0),
    fullDayFreeEnergy: Number(init.maxEnergy || 0) + restored(86_400_000) + Number(podogrev.dailyEnergyLimit || 0),
  };
}

function applyPrisonQueueEdit(queue, edit) {
  const next = [...(queue || [])];
  const changed = () => {
    throw Object.assign(new Error("План ходок изменился. Проверьте обновлённую очередь."), { code: "PRISON_QUEUE_CHANGED" });
  };
  if (edit?.type === "append" || edit?.type === "start") {
    const item = edit.item;
    if (!item || !/^[a-zA-Z0-9_-]{1,120}$/.test(String(item.queueItemId || ""))
      || !["prison", "master"].includes(item.targetType) || !Number.isSafeInteger(item.targetId) || item.targetId <= 0
      || !["collection", "runs"].includes(item.goalType)
      || (item.goalType === "runs" && (!Number.isSafeInteger(item.runTarget) || item.runTarget < 1 || item.runTarget > 10000))) {
      throw new Error("Проверьте выбранную цель и число ходок.");
    }
    if (next.some(entry => entry.queueItemId === item.queueItemId)) return next;
    if (edit.type === "start" && next.length) changed();
    next.push({
      queueItemId: item.queueItemId, targetType: item.targetType, targetId: item.targetId,
      isDay: item.targetType === "master" || item.isDay !== false, origin: "manual", goalType: item.goalType,
      runTarget: item.goalType === "runs" ? item.runTarget : null, completedRuns: 0,
    });
    return next;
  }
  if (!["remove", "up", "down"].includes(edit?.type)) throw new Error("Неизвестное изменение плана ходок.");
  const index = next.findIndex(entry => entry.queueItemId === edit.queueItemId);
  if (index < 0) changed();
  if (edit.type === "remove") {
    next.splice(index, 1);
  } else {
    const other = index + (edit.type === "up" ? -1 : 1);
    if (!next[other] || next[other].queueItemId !== edit.adjacentId) changed();
    [next[index], next[other]] = [next[other], next[index]];
  }
  return next;
}

function mergePrisonEnergyPolicy(saved, update = {}, dayKey = getMoscowDateKey()) {
  const current = saved || {};
  const policy = { ...current, ...update };
  const sameDay = current.dayKey === dayKey;
  // Only game actions on this server can change today's counters. Even an old
  // browser tab with the entire settings object cannot refund a purchase.
  policy.dayKey = dayKey;
  policy.chefirSpentToday = sameDay ? current.chefirSpentToday || 0 : 0;
  policy.soapSpentToday = sameDay ? current.soapSpentToday || 0 : 0;
  if (policy.allowSoap && !positiveInt(policy.soapCostConfirmed)) {
    throw new Error("Сначала подтвердите стоимость восстановления за мыло.");
  }
  return policy;
}

function getRecoveryDecision(source, policy, initData, requiredEnergy) {
  const soap = source === "soap";
  const rules = energyRules(initData);
  const price = soap ? rules.energySoapRefillCost : rules.energyChefirRefillCost;
  const approved = soap ? policy?.soapCostConfirmed : policy?.chefirCostConfirmed ?? 1;
  const number = value => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const energy = number(initData?.energy);
  const maxEnergy = number(initData?.maxEnergy ?? initData?.maxenergy);
  const balance = number(initData?.currencies?.[source] ?? initData?.[source]);
  const reserve = soap ? 0 : Math.max(0, number(policy?.chefirReserve) || 0);
  const remainingDailyLimit = Math.max(0, (number(policy?.[source + "DailyLimit"]) || 0)
    - (number(policy?.[source + "SpentToday"]) || 0));
  let reason = null;
  if (soap ? !policy?.allowSoap : !policy?.allowChefir) reason = source + "_disabled";
  else if (remainingDailyLimit <= 0) reason = source + "_daily_limit";
  else if (balance == null) reason = source + "_balance_unknown";
  else if (balance <= reserve || (price && balance < price + reserve)) reason = soap ? "soap_insufficient" : "chefir_reserve";
  else if (energy == null || maxEnergy == null) reason = "energy_unknown";
  else if (maxEnergy < requiredEnergy) reason = "required_energy_above_max";
  else if (energy >= maxEnergy || energy >= requiredEnergy) reason = "energy_full";
  else if (!price || approved !== price) reason = source + "_price_changed";
  else if (remainingDailyLimit < price) reason = source + "_daily_limit";
  return {
    source, price, canUse: !reason, reason, energy, maxEnergy, requiredEnergy, remainingDailyLimit,
    ...(soap ? { soapBalance: balance } : { chefirBalance: balance, chefirReserve: reserve }),
  };
}

// The queue can already be pointing at the next zone when the step is
// reported. Bind the small progress update to the item that actually ran.
function prisonStepProgress(item, after) {
  const { currentCheckpointIndex, clicksInCheckpoint, runs } = after || {};
  const valid = [currentCheckpointIndex, clicksInCheckpoint, runs].every(n => Number.isSafeInteger(n) && n >= 0);
  return {
    targetType: item.targetType,
    targetId: item.targetId,
    isDay: item.isDay,
    queueItemId: item.queueItemId,
    progress: valid ? { currentCheckpointIndex, clicksInCheckpoint, runs } : null,
  };
}

module.exports = { applyPrisonQueueEdit, mergePrisonEnergyPolicy, getRecoveryDecision, energyRules, freeEnergyBudget, prisonStepProgress };
