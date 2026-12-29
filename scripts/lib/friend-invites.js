const path = require("node:path");
const { ROOT_DIR } = require("./pbot");
const { getInstancePaths } = require("./ui-instance");
const { readJson, writeJson, locked } = require("./local-store");
const { readRelationships } = require("./friend-roster");
const { normalizeUserId } = require("./id-collector");

const INVITES_DIR = path.join(getInstancePaths(ROOT_DIR, 4311).artifactsDir, "friend-invites");
const FULL_RECHECK_MS = 6 * 60 * 60 * 1000;

// Only skip an explicit recipient limit. The sender's limit, rate limiting,
// authentication failures and ambiguous responses must still stop the batch.
function recipientIsFull(response) {
  if (![200, 400, 409, 422].includes(response?.status)) return false;
  const body = response.data?.data ?? response.data;
  const text = String(body?.message || response.data?.message || "").trim().replace(/\s+/g, " ");
  return /^у (?:этого |данного )?(?:игрока|пользователя|получателя) (?:уже )?(?:максимальное количество друзей|достигнут лимит друзей)(?: \(5 ?000\))?[.!]?$/iu.test(text);
}
function ledgerPath(accountId, directory = INVITES_DIR) {
  if (!/^\d+$/.test(String(accountId))) throw new Error("Не определён аккаунт для приглашений.");
  return path.join(directory, `${accountId}.json`);
}
async function loadInviteLedger(accountId, directory) {
  return readJson(ledgerPath(accountId, directory), { sent: {} });
}

// Hold the account lock through each POST and its checkpoint. Two local UI
// instances must not send the same invitation at the same time.
async function runInviteBatch(client, targets, { accountId, directory, dryRun = false, delayMs = 0, batch } = {}) {
  const filePath = ledgerPath(accountId, directory);
  const results = [];
  for (const target of targets) {
    if (batch?.isCancelled?.()) break;
    let row;
    if (dryRun) row = { ...target, dryRun: true };
    else {
      try {
        row = await locked(filePath, async () => {
          if (batch?.isCancelled?.()) return null;
          const ledger = await readJson(filePath, { sent: {} });
          if (ledger.sent[target.userId]) return { ...target, ok: true, skippedSent: true };
          if (ledger.fullUntil?.[target.userId] > Date.now()) return { ...target, skippedFull: true };
          const response = await client.friends.sendRequest(target.userId);
          const outcome = response?.data;
          const ok = Boolean(response?.ok && outcome?.success !== false && outcome?.data?.success !== false
            && (outcome?.success === true || outcome?.data?.success === true));
          if (!ok && recipientIsFull(response)) {
            ledger.fullUntil ||= {};
            ledger.fullUntil[target.userId] = Date.now() + FULL_RECHECK_MS;
            await writeJson(filePath, ledger);
            return { ...target, skippedFull: true, status: response.status };
          }
          if (ok) {
            if (ledger.fullUntil) delete ledger.fullUntil[target.userId];
            ledger.sent[target.userId] = { at: new Date().toISOString() };
            await writeJson(filePath, ledger);
          }
          const unconfirmed = response?.ok && typeof outcome?.success !== "boolean" && typeof outcome?.data?.success !== "boolean";
          return { ...target, ok, status: response?.status, data: outcome,
            ...(unconfirmed ? { error: "Игра не подтвердила отправку. Обновите заявки перед повтором." } : {}) };
        });
      } catch (error) { row = { ...target, ok: false, status: error.status || null, error: error.message }; }
    }
    if (!row) break;
    results.push(row);
    batch?.completeTarget?.(target.userId, row.skippedFull || row.skippedSent ? null : row.ok !== false);
    if (row.ok === false) break;
    if (!dryRun && delayMs > 0 && target !== targets.at(-1)) {
      if (batch?.wait) await batch.wait(delayMs);
      else await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return results;
}

// CLI lists, catalog previews and manual selections share the same eligibility
// checks. Apply the limit after skipping friends and pending invitations.
async function inviteFromList(client, requested, {
  accountId, directory, dryRun = false, batch, delayMs = 300, max = requested.length,
}) {
  const roster = await readRelationships(client, accountId, { batch });
  const ledger = await loadInviteLedger(accountId, directory);
  const seen = new Set();
  let skippedSelf = 0, skippedExisting = 0, skippedSent = 0, skippedIncoming = 0, skippedFull = 0;
  const now = Date.now();
  const eligible = requested.map(target => ({ ...target, userId: normalizeUserId(target?.userId) })).filter((target) => {
    const id = target.userId;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    if (id === String(accountId)) { skippedSelf++; return false; }
    if (roster.friendIds.has(id)) { skippedExisting++; return false; }
    if (roster.incoming.has(id)) { skippedIncoming++; return false; }
    if (ledger.sent[id] || roster.outgoing.has(id)) { skippedSent++; return false; }
    if (ledger.fullUntil?.[id] > now) { skippedFull++; return false; }
    return true;
  });
  const targets = eligible.slice(0, max);
  batch?.setPlan(targets.length, {
    stage: dryRun ? "Previewing friend invites" : "Sending friend invites", friendsTotal: roster.friendIds.size,
  });
  const results = await runInviteBatch(client, targets, { accountId, directory, dryRun, delayMs, batch });
  return {
    requestedTotal: requested.length, selectedTotal: targets.length, notAttemptedTotal: targets.length - results.length,
    skippedExisting, skippedSelf, skippedIncoming, skippedOverflow: eligible.length - targets.length,
    skippedSent: skippedSent + results.filter(row => row.skippedSent).length,
    skippedFull: skippedFull + results.filter(row => row.skippedFull).length,
    existingFriendsTotal: roster.friendIds.size, okCount: dryRun ? results.length : results.filter((row) => row.ok && !row.skippedSent).length,
    failCount: results.filter((row) => row.ok === false).length, dryRun, delayMs, batchSize: max, results, targets,
  };
}

module.exports = { INVITES_DIR, loadInviteLedger, runInviteBatch, inviteFromList };
