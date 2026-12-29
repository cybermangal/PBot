const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { setTimeout: waitForFriends } = require("node:timers/promises");
const { loadComboWeaponPool } = require("./boss-combo-value");
const comboDirectory = require("./combo-directory");
const { purchaseMonthlyDay, claimMonthlyReward } = require("./monthly-purchase");
const { inspectStashes, checkTransfer, changeStashWish } = require("./stash-tools");
const { createDailyToiletPaperCollector } = require("./daily-toilet-paper");
const dailyToiletPaperCollector = createDailyToiletPaperCollector({ withContext });
const { normalizeMonthlyPolicy, monthlyTaskEnabled, applyMonthlyTargets, bossQuestIssue } = require("./quest-policy");
const miniGameRules = require("../../ui/mini-games");
const { sources: gameBagSources, matchBalance, gameBagGroup, isGameBagReceipt, gameBagOutcome } = require("./game-bags");
const { sanitizeSensitive } = require("./automation-state");

const {
  DEFAULT_BASE_URL,
  createApiClient,
  loadSessionSnapshot,
  resolveSessionPath,
} = require("./api-client");
const { collectLeaderboardIds, normalizeUserId } = require("./id-collector");
const { DIRECTORY_PATH, emptyDirectory, saveObservations, asCollected, collectPlayerDirectory, friendListSources, createDirectoryBrowser, overlayDirectoryPlayer,
  openPersonalFiles, refreshPlayerFiles, readProfileBatch, rememberRosterTalents, parseDirectoryIds } = require("./player-directory");
const { listOrThrow, loadFriendIds, readFriendRequests, readRelationships, relationshipFilters,
  summarizeRoster, rankedFriendTotals, createRosterReader } = require("./friend-roster");
const { readShodnyak, actShodnyak } = require("./shodnyak");
const { readPobeg, readPobegTop, readPobegPlan, actPobeg } = require("./pobeg");
const { readSeason, seasonOffers, readBoardBonuses } = require("./season");
const { readEventOffer, buyEventOffer } = require("./event-offers");
const { readMerchant, actMerchant } = require("./friday-merchant");
const { readFriendHeat, handleFriendHeat, withHeatLock, loadHeat, confirmedHeatResponse } = require("./friend-heat");
const readDirectoryView = createDirectoryBrowser();
const rosterReader = createRosterReader(30_000, path.dirname(DIRECTORY_PATH),
  (roster, at) => rememberRosterTalents(roster, at, readDirectoryView));
const { readJson: readLocalJson, writeJson: writeLocalJson, locked: withLocalFileLock } = require("./local-store");
const { readBossHistory, readBossDamageWindows, readBattleContributions } = require("./boss-history");
const { getTree, investPoint } = require("./talent-tree");
const { normalizeBeard, applyBeardAction } = require("./beard");
const { openBox, isNoVorkutaBoxesResponse } = require("./vorkuta-box");
const { gameAssetUrl } = require("./game-assets");
const { loadInviteLedger, runInviteBatch, inviteFromList } = require("./friend-invites");
const { createFriendDiscovery } = require("./friend-discovery");
const {
  createDamageIntel,
  createDamageReport,
  createDamageSnapshot,
  saveDamageSnapshot,
} = require("./damage-history");
const {
  attachWeeklyDamage,
  evaluateFriendCriteria,
  extractListPayload,
  friendCounter,
  loadWeeklyDamageMap,
  normalizeWeeklyDamageRows,
  normalizeCriteriaOptions: normalizeFriendCriteriaOptions,
  normalizeFriendCandidateRecord,
  normalizeIncomingFriendRequestRecords,
  serializeCriteria: serializeFriendCriteria,
} = require("./friends-maintenance");
const { buildBossCatalog, buildBossLimitsView, loadFallbackCatalog, normalizeDamageScaling } = require("./boss-catalog");
const {
  ACTION_DEFINITIONS,
  buildBossActionCatalog,
  buildBossUseWeaponPayload,
  normalizeBossActionType,
  parseBossHitSequence,
} = require("./boss-actions");
const {
  buildActiveSessionView,
  buildBossQueueView,
  prepareBossRunnerHit,
  prepareBossRunnerStart,
} = require("./boss-runner");
const {
  buildPrisonWorkRequest,
  executePrisonRunnerOnce,
  loadPrisonDetail,
} = require("./prison-runner");
const {
  normalizeBusinessDashboard,
  normalizeMasterEnterResponse,
  loadMasterPreviews,
  normalizePodogrevDashboard,
  selectPodogrevTokensUpToCount,
  normalizePrisonAutomationState,
} = require("./prison-dashboard");
const { applyPrisonQueueEdit, mergePrisonEnergyPolicy, getRecoveryDecision, energyRules, freeEnergyBudget, prisonStepProgress } = require("./prison-controls");
const { getPrisonPartsWithClient, assemblePrisonPartsWithClient } = require("./prison-parts");
const {
  addAmounts,
  calculatePlayerResourceDelta,
  classifyMonthlyDay,
  getMonthlyPrisonProfitPlan,
  normalizeMiscAutomationState,
  normalizeMonthlyDashboard,
  normalizePlayerResourceSnapshot,
  normalizeStashDashboard,
} = require("./misc-dashboard");
const {
  buildLootContainersDashboard,
  enrichLootContainerEntryWithCatalog,
  enrichLootRewardsWithCatalog,
  normalizeBaulOpenResult,
  normalizeParcelOpenResult,
} = require("./loot-containers");
const { buildLootContainerStats, readLootHistory, recordLootReceipt } = require("./loot-history");
const {
  buildWearableCollectionDashboard,
  buildWearableDashboard,
  loadWearableCatalog,
  readWearableCatalogCache,
} = require("./wearable-catalog");
const { canBuyKeysForBoss } = require("./boss-keys");
const {
  bossVictoryLoot, buildBossRewardComboModes, enrichBossRewardItems, buildBossRewards, resolveCameraOwnership,
} = require("./boss-rewards");
const { displayBossReward, bossClaimSucceeded } = require("./boss-claim");
const {
  getLetsCookAutomationState,
  getLetsCookDashboard,
  initializeLetsCookAutomation,
  runLetsCookAutomationTick,
  updateLetsCookAutomation,
} = require("./lets-cook");
const { ARTIFACTS_DIR } = require("./pbot");
const { getSupportersDirectory: loadSupportersDirectory, profileNickname, supporterNames } = require("./supporters-directory");
const { logEvent } = require("./logger");
const {
  createProPrisonFeatureService,
  stableVersion,
  normalizeZarubaWeaponStats,
  normalizeZarubaState,
  isZarubaStateResponse,
  describeZarubaRound,
  normalizeZarubaTasks,
  selectZarubaDamageWeapon,
} = require("./pro-prison-features");
const {
  buildMasterKnowledgePlan,
  buildPrisonRespectPlan,
  sumFirst,
} = require("./zaruba-planner");

const INTERACTION_TYPES = new Set([
  "UpgradeBiceps",
  "Fight",
  "Harknut",
  "TossDroj",
]);
const ONE_PER_DAY_INTERACTION_TYPES = new Set([
  "UpgradeBiceps",
  "Harknut",
  "TossDroj",
]);
const LOWEST_AUTHORITY_INTERACTION_TYPES = new Set([
  "Fight",
  "Harknut",
  "TossDroj",
]);
const HIGHEST_AUTHORITY_INTERACTION_TYPES = new Set([
  "UpgradeBiceps",
]);
const FRIEND_PROFILE_PAGE_SIZE = 100;
const FRIEND_CLEANUP_PAGE_SIZE = 1_000;
// The API client spaces request starts by at least 250 ms. Removing friends
// at that pace has produced HTTP 429, so space cleanup mutations further.
const FRIEND_CLEANUP_MIN_REMOVE_DELAY_MS = 600;
const MAX_FRIEND_PROFILE_PAGES = 512;

const DEFAULT_KEY_PRICE_RUBLES = 6;
const DEFAULT_KEY_PRICE_PROBE_DELAY_MS = 300;
const DEFAULT_MAX_KEY_SHORTAGE_BUY_ROUNDS = 8;
const BOSS_SURRENDER_SOAP_COST = 2;
const DEFAULT_BOSS_AUTOMATION_INTERVAL_SEC = 10;
const MIN_BOSS_AUTOMATION_INTERVAL_SEC = 5;
const BOSS_AUTOMATION_ERROR_BACKOFF_MS = 60_000;
const BOSS_AUTOMATION_DAILY_LIMIT_BACKOFF_MS = 30 * 60_000;
const BOSS_AUTOMATION_RATE_LIMIT_BACKOFF_MS = 90_000;
const BOSS_AUTOMATION_AFTER_START_POLL_MS = 1_250;
const BOSS_AUTOMATION_ACTIVE_POLL_MS = 2_500;
const BOSS_AUTOMATION_START_CONFIRM_RETRY_MS = 650;
const BOSS_AUTOMATION_MAX_CHAIN_STARTS = 5;
const BOSS_REWARD_SETTLE_RETRY_DELAYS_MS = Object.freeze([0]);
const BOSS_REWARD_BACKGROUND_RETRY_DELAYS_MS = Object.freeze([
  100, 250, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000,
]);
const BOSS_REWARD_TASK_TIMEOUT_MS = 5 * 60_000;
const ALWAYS_AUTO_BUY_START_BOSS_IDS = new Set([3]);
const BOSS_KEY_PRICES_LATEST_PATH = path.join(ARTIFACTS_DIR, "boss-key-prices-latest.json");
const BOSS_AUTOMATION_LATEST_PATH = path.join(ARTIFACTS_DIR, "boss-automation-latest.json");
const BOSS_AUTOMATION_EVENTS_LATEST_PATH = path.join(ARTIFACTS_DIR, "boss-automation-events-latest.json");
const PRISON_AUTOMATION_LATEST_PATH = path.join(ARTIFACTS_DIR, "prison-automation-latest.json");
const PRISON_AUTOMATION_ACCOUNT_MIGRATION_PATH = path.join(
  ARTIFACTS_DIR,
  "prison-automation-account-migration.json",
);
const PRISON_ENERGY_COSTS_LATEST_PATH = path.join(ARTIFACTS_DIR, "prison-energy-costs-latest.json");
const MISC_AUTOMATION_LATEST_PATH = path.join(ARTIFACTS_DIR, "misc-automation-latest.json");
const MISC_VPARIT_RESULTS_DIR = path.join(ARTIFACTS_DIR, "misc-vparit");
const MISC_MINIGAME_HISTORY_PATH = path.join(ARTIFACTS_DIR, "misc-minigame-history.json");
const MISC_MINIGAME_AUTOMATION_LATEST_PATH = path.join(ARTIFACTS_DIR, "misc-minigame-automation-latest.json");
const FARTOVY_AUTOSPIN_SETTINGS_PATH = path.join(ARTIFACTS_DIR, "fartovy-autospin-settings.json");
const SPONSOR_PROFILE_CACHE_TTL_MS = 24 * 60 * 60_000;
const SPONSOR_PROFILE_CONCURRENCY = 4;
const SLOTS_AUTOSPIN_POLL_INTERVAL_MS = 5_000;
const FARTOVY_AUTOSPIN_SUPERVISOR_INTERVAL_MS = 5_000;
const MISC_DASHBOARD_CACHE_TTL_MS = 30_000;
const MONTHLY_ENERGY_SOURCES_CACHE_TTL_MS = 5 * 60_000;
const PRISON_ENERGY_COSTS_CACHE_TTL_MS = 24 * 60 * 60_000;
const FRIENDS_INTERACTION_PROGRESS_PATH = path.join(ARTIFACTS_DIR, "friends-interaction-progress-latest.json");
const ECONOMY_HISTORY_PATH = path.join(ARTIFACTS_DIR, "economy-history.json");
const ECONOMY_HISTORY_RETENTION_MS = 8 * 24 * 60 * 60_000;
const ECONOMY_HISTORY_HEARTBEAT_MS = 15 * 60_000;
const HEADER_EXTRAS_CACHE_TTL_MS = 5 * 60_000;
const HEADER_ACHIEVEMENT_TYPE = "battle12";
const VPI_AUTO_CLAIM_GRACE_MS = 1_500;
const VPI_AUTO_CLAIM_RETRY_MS = 60_000;
const VPI_AUTO_CLAIM_IDLE_RECHECK_MS = 15 * 60_000;
const VPI_AUTO_CLAIM_MAX_DELAY_MS = 2_147_000_000;
// One request sells the available copies of a collection, just like the game
// button. Wait only when the server explicitly reports a rate limit.
const VPARIT_RATE_LIMIT_RETRIES = 2;
let prisonAutomationStateWriteSequence = 0;
const MAX_BOSS_AUTOMATION_EVENTS = 800;
const MAX_BOSS_AUTOMATION_ROUTINE_EVENTS = 100;
const MAX_BOSS_RECENT_ACTIVITY = 60;
const BOSS_CONSUMABLE_PRICES_RUBLES = Object.freeze({
  poison: 18,
  gunshot: 5,
  knife: 4,
});
const BOSS_MELEE_RESTORE_PRICE_RUBLES = 3;
const ZARUBA_WHEEL_TICKET_PRICE_RUBLES = 10;
const MELEE_BOSS_ACTION_KEYS = new Set(
  ACTION_DEFINITIONS
    .filter((definition) => definition && definition.category === "melee")
    .map((definition) => String(definition.key)),
);
const BOSS_CONSUMABLE_ACTION_KEYS = new Set(
  ACTION_DEFINITIONS
    .filter((definition) => definition && definition.category === "consumable")
    .map((definition) => String(definition.key)),
);
const BOSS_WEAPON_BATCH_COUNTS = new Set([1, 10, 50, 100, 1000]);
const RESTORE_FREE_HIT_WEAPON_TYPE_BY_KEY = {
  punchChest: "PunchChest",
  kickBalls: "KickBalls",
  pokeEyes: "PokeEyes",
  kneeEar: "KneeEar",
};
const BOSS_MELEE_COOLDOWN_FIELDS = Object.freeze({
  punchChest: Object.freeze({
    last: "lastPunchChestTime",
    cooldown: "punchChestCooldownSec",
    reduction: "punchChestCooldownReduction",
  }),
  kickBalls: Object.freeze({
    last: "lastKickBallsTime",
    cooldown: "kickBallsCooldownSec",
    reduction: "kickBallsCooldownReduction",
  }),
  pokeEyes: Object.freeze({
    last: "lastPokeEyesTime",
    cooldown: "pokeEyesCooldownSec",
    reduction: "pokeEyesCooldownReduction",
  }),
  kneeEar: Object.freeze({
    last: "lastKneeEarTime",
    cooldown: "kneeEarCooldownSec",
    reduction: "kneeEarCooldownReduction",
  }),
});
const DEFAULT_BOSS_MELEE_COOLDOWN_MS = 8 * 60 * 60 * 1000;
const BOSS_HIT_SNAPSHOT_GRACE_MS = 5000;
const MAX_FRIENDS_INVITE_PROGRESS_ENTRIES = 25;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAMAGE_HISTORY_CAPTURE_INTERVAL_MS = 15 * 60_000;
const friendsInviteProgressByKey = new Map();
const sponsorProfileCache = new Map();
let sponsorsChecked = false;
const bossAutomationRuntime = {
  initialized: false,
  state: null,
  accountId: null,
  sessionPath: null,
  statePath: null,
  eventsPath: null,
  timerId: null,
  followupTimerId: null,
  running: false,
  tickCount: 0,
  lastTickStartedAt: null,
  lastTickFinishedAt: null,
  lastError: null,
  lastAction: null,
  lastStarted: null,
  snoozedUntil: null,
  snoozeReason: null,
  pendingReward: null,
  recentActivity: [],
  events: [],
};
let bossAutomationSerializedOperation = Promise.resolve();
let bossAutomationStateSerializedOperation = Promise.resolve();
let bossAutomationEventSerializedOperation = Promise.resolve();
const bossRewardSettlementTasks = new Map();
const prisonAutomationRuntime = {
  initialized: false,
  state: null,
  accountId: null,
  statePath: null,
  sessionPath: null,
  timerId: null,
  running: false,
  tickCount: 0,
  lastMaintenanceCheckAt: 0,
};
let prisonAutomationSerializedOperation = Promise.resolve();
const miscAutomationRuntime = {
  initialized: false,
  state: null,
  accountId: null,
  statePath: null,
  sessionPath: null,
  timerId: null,
  running: false,
  tickCount: 0,
};
const miscVparitRuntime = {
  defaultIntervalMs: 1150,
  accountId: null,
  running: false,
  cancelRequested: false,
  intervalMs: 1150,
  phase: "idle",
  startedAt: null,
  finishedAt: null,
  sellingStartedAt: null,
  sellingFinishedAt: null,
  planned: 0,
  processed: 0,
  sold: 0,
  failed: 0,
  rateLimitRetries: 0,
  failures: [],
  rewards: {},
  authority: 0,
  rewardsMeasured: false,
  resourceSnapshotError: null,
  current: null,
  lastError: null,
  lastResult: null,
};
const damageHistoryRuntime = {
  initialized: false,
  timerId: null,
  running: false,
  tickCount: 0,
  lastStartedAt: null,
  lastCapturedAt: null,
  lastError: null,
};
const friendsBatchRuntime = {
  active: null,
  last: null,
  nextId: 1,
};
let miscAutomationSerializedOperation = Promise.resolve();
let friendsActionSerializedOperation = Promise.resolve();
let miscVparitPromise = null;
let miscMiniGameWearableCatalogCache;
const miniGameSerializedOperations = new Map();
let fartovyAutoSpinSettingsCache = null;
let fartovyAutoSpinSettingsAccountId = null;
let fartovyAutoSpinSupervisorTimerId = null;
let fartovyAutoSpinSupervisorRunning = false;
let lootContainerWearableCatalogCache;
const miscDashboardCache = new Map();
const miscDashboardInflight = new Map();
let prisonEnergyCostsCache = null;
let prisonEnergyCostsInflight = null;
let economyHistoryCache = null;
let economyHistoryOperation = Promise.resolve();
const economyStatusCache = new Map();
const headerExtrasCache = new Map();
const wearableInventoryCache = new Map();
const wearableInventoryInflight = new Map();
const vpiAutoClaimRuntime = {
  initialized: false,
  timerId: null,
  inFlight: null,
  generation: 0,
  sessionPath: null,
  nextCheckAt: null,
};
function createMiniGameAutomationRuntime(kind = null) {
  return {
  running: false,
  stopRequested: false,
  kind,
  startedAt: null,
  finishedAt: null,
  settings: null,
  planned: 0,
  processed: 0,
  successes: 0,
  bonusRounds: 0,
  spent: {},
  current: null,
  lastOutcome: null,
  lastError: null,
  reason: null,
  lastResult: null,
  };
}
const miniGameAutomationRuntimes = new Map();
const miniGameAutomationContext = new AsyncLocalStorage();
const idleMiniGameAutomationRuntime = createMiniGameAutomationRuntime();

function getMiniGameAutomationRuntime(kind) {
  if (kind) {
    if (!miniGameAutomationRuntimes.has(kind)) miniGameAutomationRuntimes.set(kind, createMiniGameAutomationRuntime(kind));
    return miniGameAutomationRuntimes.get(kind);
  }
  return miniGameAutomationContext.getStore() || idleMiniGameAutomationRuntime;
}
let lowestAuthorityTargetsCache = { accountId: null, loadedAt: 0, items: [] };

function invalidateFriendRoster() {
  rosterReader.clear();
  lowestAuthorityTargetsCache = { accountId: null, loadedAt: 0, items: [] };
}

function resetFriendAccount() {
  friendsBatchRuntime.revision = (friendsBatchRuntime.revision || 0) + 1;
  invalidateFriendRoster();
  if (friendsBatchRuntime.active) cancelFriendsBatch(friendsBatchRuntime.active.id);
  friendsBatchRuntime.last = null;
}

function resetMiscAccount() {
  if (miscVparitRuntime.running) miscVparitRuntime.cancelRequested = true;
  for (const runtime of miniGameAutomationRuntimes.values()) {
    runtime.stopRequested = true;
    runtime.endPause?.();
  }
  miniGameAutomationRuntimes.clear();
  invalidateMiscDashboardCache();
}

function checkGameAccount(accountId, expectedAccountId) {
  if (expectedAccountId != null && String(accountId) !== String(expectedAccountId)) {
    throw Object.assign(new Error("Аккаунт изменился. Обновите вкладку."), { code: "AUTH_SESSION_CHANGED" });
  }
}
let monthlyEnergySourcesCache = { loadedAt: 0, key: "", sources: { masters: {}, prisons: {} } };

const BOSS_WEAPON_COUNT_FIELDS = Object.freeze({
  poison: "poisonCount",
  gunshot: "gunshotCount",
  knife: "knifeCount",
});

function getMoscowDateKey(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const safeDate = Number.isNaN(value.getTime()) ? new Date() : value;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(safeDate);
  const values = {};
  for (const part of parts) {
    if (part.type === "year" || part.type === "month" || part.type === "day") {
      values[part.type] = part.value;
    }
  }
  if (values.year && values.month && values.day) {
    return `${values.year}-${values.month}-${values.day}`;
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(safeDate);
}

function normalizeInteractionProgress(rawValue, dayKey = getMoscowDateKey()) {
  const raw = rawValue && typeof rawValue === "object" ? rawValue : {};
  const completedByType = {};
  const source = raw.dayKey === dayKey && raw.completedByType && typeof raw.completedByType === "object"
    ? raw.completedByType
    : {};

  for (const type of ONE_PER_DAY_INTERACTION_TYPES) {
    const seen = new Set();
    const ids = Array.isArray(source[type]) ? source[type] : [];
    completedByType[type] = ids
      .map((value) => String(value || "").trim())
      .filter((value) => /^\d+$/.test(value) && !seen.has(value) && (seen.add(value), true));
  }

  return {
    version: 1,
    dayKey,
    updatedAt: raw.dayKey === dayKey && raw.updatedAt ? raw.updatedAt : null,
    completedByType,
  };
}

async function readInteractionProgress(dayKey = getMoscowDateKey(), accountId = null) {
  const progressPath = accountId ? getAccountArtifactPath(accountId, "friends-interaction-progress-latest.json") : FRIENDS_INTERACTION_PROGRESS_PATH;
  try {
    const body = await fs.readFile(progressPath, "utf8");
    return normalizeInteractionProgress(JSON.parse(body), dayKey);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return normalizeInteractionProgress({}, dayKey);
    }
    throw error;
  }
}

async function saveInteractionProgress(progress, accountId = null) {
  const progressPath = accountId ? getAccountArtifactPath(accountId, "friends-interaction-progress-latest.json") : FRIENDS_INTERACTION_PROGRESS_PATH;
  const normalized = normalizeInteractionProgress(progress, progress && progress.dayKey ? progress.dayKey : getMoscowDateKey());
  normalized.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(progressPath), { recursive: true });
  await fs.writeFile(progressPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

function hasCompletedInteraction(progress, type, userId) {
  if (!ONE_PER_DAY_INTERACTION_TYPES.has(type)) {
    return false;
  }
  // The game uses one harknutOrDrojUsed flag for both actions on this target.
  const types = type === "Harknut" || type === "TossDroj" ? ["Harknut", "TossDroj"] : [type];
  return types.some((key) => progress?.completedByType?.[key]?.includes(String(userId)));
}

function markCompletedInteraction(progress, type, userId) {
  if (!ONE_PER_DAY_INTERACTION_TYPES.has(type)) {
    return false;
  }
  const userIdValue = String(userId || "").trim();
  if (!/^\d+$/.test(userIdValue)) {
    return false;
  }
  if (!Array.isArray(progress.completedByType[type])) {
    progress.completedByType[type] = [];
  }
  if (progress.completedByType[type].includes(userIdValue)) {
    return false;
  }
  progress.completedByType[type].push(userIdValue);
  return true;
}

function runFriendsActionSerialized(operation) {
  const revision = friendsBatchRuntime.revision;
  const run = friendsActionSerializedOperation.catch(() => undefined).then(() => {
    if (revision !== friendsBatchRuntime.revision) throw new Error("Сменился аккаунт. Действие отменено.");
    return operation();
  });
  friendsActionSerializedOperation = run.catch(() => undefined);
  return run;
}

function getFriendsBatchProgressView(batch) {
  if (!batch) {
    return null;
  }

  const nowMs = Date.now();
  const startedAtMs = Number(batch.startedAtMs) || nowMs;
  const endedAtMs = Number(batch.finishedAtMs) || nowMs;
  const elapsedMs = Math.max(0, endedAtMs - startedAtMs);
  const completed = Math.max(0, Number(batch.completed) || 0);
  const total = batch.total === null || batch.total === undefined
    ? null
    : Math.max(0, Number(batch.total) || 0);
  const talentTotalsTotal = batch.talentTotalsTotal === null || batch.talentTotalsTotal === undefined
    ? null
    : Math.max(0, Number(batch.talentTotalsTotal) || 0);
  const displayCompleted = total === null
    ? talentTotalsTotal !== null
      ? Math.max(0, Number(batch.talentTotalsLoaded) || 0)
      : Math.max(0, Number(batch.profilePagesLoaded ?? batch.requestPagesLoaded) || 0)
    : completed;
  const displayTotal = total === null
    ? talentTotalsTotal !== null
      ? talentTotalsTotal
      : batch.profilePagesTotal === null || batch.profilePagesTotal === undefined
        ? null
        : Math.max(0, Number(batch.profilePagesTotal) || 0)
    : total;
  const phaseStartedAtMs = Number(batch.phaseStartedAtMs) || startedAtMs;
  const phaseElapsedMs = Math.max(0, endedAtMs - phaseStartedAtMs);
  const ratePerSecond = phaseElapsedMs > 0 && displayCompleted > 0
    ? displayCompleted / (phaseElapsedMs / 1000)
    : null;
  const remaining = displayTotal === null ? null : Math.max(0, displayTotal - displayCompleted);
  const estimatedRemainingMs = ratePerSecond && remaining !== null
    ? Math.ceil((remaining / ratePerSecond) * 1000)
    : null;

  return {
    id: batch.id,
    kind: batch.kind,
    status: batch.status,
    cancelRequested: Boolean(batch.cancelRequested),
    stage: batch.stage,
    total,
    completed,
    displayTotal,
    displayCompleted,
    okCount: Math.max(0, Number(batch.okCount) || 0),
    skippedCount: Math.max(0, Number(batch.skippedCount) || 0),
    failCount: Math.max(0, Number(batch.failCount) || 0),
    currentTarget: batch.currentTarget || null,
    currentSource: batch.currentSource || null,
    listGroup: batch.listGroup || null,
    friendsTotal: batch.friendsTotal ?? null,
    authorityProfilesTotal: batch.authorityProfilesTotal ?? null,
    profilePagesLoaded: batch.profilePagesLoaded ?? null,
    profilePagesTotal: batch.profilePagesTotal ?? null,
    profileLastPage: batch.profileLastPage ?? null,
    profileScanPage: batch.profileScanPage ?? null,
    requestPagesLoaded: batch.requestPagesLoaded ?? null,
    incomingRequestsLoaded: batch.incomingRequestsLoaded ?? null,
    talentTotalsLoaded: batch.talentTotalsLoaded ?? null,
    talentTotalsCached: batch.talentTotalsCached ?? 0,
    talentTotalsTotal,
    talentTotalsUnavailable: batch.talentTotalsUnavailable ?? null,
    achievements: Boolean(batch.achievements),
    achievementsRead: batch.achievementsRead ?? 0,
    intervalMs: batch.intervalMs ?? null,
    retryAfterMs: batch.retryAfterMs ?? null,
    startedAt: new Date(startedAtMs).toISOString(),
    updatedAt: batch.updatedAt,
    finishedAt: batch.finishedAt || null,
    elapsedMs,
    phaseElapsedMs,
    ratePerSecond,
    remaining,
    estimatedRemainingMs,
    error: batch.error || null,
  };
}

function startFriendsBatch(kind) {
  const startedAtMs = Date.now();
  const batch = {
    id: friendsBatchRuntime.nextId,
    kind,
    status: "running",
    cancelRequested: false,
    stage: "Preparing",
    total: null,
    completed: 0,
    okCount: 0,
    failCount: 0,
    currentTarget: null,
    friendsTotal: null,
    authorityProfilesTotal: null,
    profilePagesLoaded: null,
    profilePagesTotal: null,
    profileLastPage: null,
    profileScanPage: null,
    requestPagesLoaded: null,
    incomingRequestsLoaded: null,
    talentTotalsLoaded: null,
    talentTotalsTotal: null,
    talentTotalsUnavailable: null,
    startedAtMs,
    phaseStartedAtMs: startedAtMs,
    updatedAt: new Date(startedAtMs).toISOString(),
    finishedAtMs: null,
    finishedAt: null,
    error: null,
  };
  const cancellation = new AbortController();
  batch.resolveCancellation = () => cancellation.abort();
  friendsBatchRuntime.nextId += 1;
  friendsBatchRuntime.active = batch;

  const update = (patch = {}) => {
    Object.assign(batch, patch, { updatedAt: new Date().toISOString() });
    if (batch.cancelRequested && batch.status === "cancelling") batch.stage = "Cancelling";
    return batch;
  };

  return {
    update,
    isCancelled() { return batch.cancelRequested; },
    async wait(delayMs) {
      // Remove each listener when its timer finishes, even during a long scan.
      try { await waitForFriends(delayMs, undefined, { signal: cancellation.signal }); }
      catch (error) { if (error.name !== "AbortError") throw error; }
    },
    setPlan(total, patch = {}) {
      return update({
        total: Math.max(0, Number(total) || 0),
        phaseStartedAtMs: Date.now(),
        ...patch,
      });
    },
    completeTarget(target, ok) {
      return update({
        completed: batch.completed + 1,
        okCount: batch.okCount + (ok ? 1 : 0),
        failCount: batch.failCount + (ok === false ? 1 : 0),
        skippedCount: (batch.skippedCount || 0) + (ok === null ? 1 : 0),
        currentTarget: target ? String(target) : null,
      });
    },
  };
}

function runFriendsBatchSerialized(kind, operation) {
  // Give an explicit action priority over periodic discovery. Its in-flight
  // page finishes and new players are saved before the next operation starts.
  if (friendsBatchRuntime.active?.discovery) cancelFriendsBatch(friendsBatchRuntime.active.id);
  return runFriendsActionSerialized(async () => {
    const progress = startFriendsBatch(kind);
    const batch = friendsBatchRuntime.active;
    const revision = friendsBatchRuntime.revision;
    try {
      const result = await operation(progress);
      const cancelled = batch.cancelRequested;
      const stoppedStatus = result.stoppedStatus ?? result.results?.find((row) => [401, 403, 429].includes(row.status) || row.status >= 500)?.status ?? null;
      const failed = result.notAttemptedTotal > 0 || result.failCount > 0 || stoppedStatus !== null;
      progress.update({
        status: cancelled ? "cancelled" : failed ? "failed" : "completed",
        stage: cancelled ? "Cancelled" : failed ? "Failed" : "Completed",
        error: cancelled ? null : stoppedStatus === 429
          ? "Игра ограничила частоту запросов (HTTP 429). Часть действий не выполнена; подождите перед повторным запуском."
          : failed ? result.stoppedError || "Часть действий не выполнена. Проверьте результат перед повторным запуском." : null,
        currentTarget: null,
        currentSource: null,
        finishedAtMs: Date.now(),
        finishedAt: new Date().toISOString(),
      });
      if (!result.dryRun && ["accept", "cleanup", "invites"].includes(kind) && result.results?.length) {
        rosterReader.clear();
      }
      return { ...result, stoppedStatus, cancelled };
    } catch (error) {
      progress.update({
        status: "failed",
        stage: "Failed",
        currentTarget: null,
        retryAfterMs: error?.retryAfterMs ?? null,
        error: error && error.message ? error.message : String(error),
        finishedAtMs: Date.now(),
        finishedAt: new Date().toISOString(),
      });
      throw error;
    } finally {
      if (["invites", "accept", "cleanup"].includes(kind) || (kind === "collect" && !batch.listGroup && !batch.discovery)) {
        invalidateFriendRoster();
      }
      if (revision === friendsBatchRuntime.revision) friendsBatchRuntime.last = batch;
      if (friendsBatchRuntime.active === batch) {
        friendsBatchRuntime.active = null;
      }
    }
  });
}

function getFriendsBatchProgress() {
  return {
    active: getFriendsBatchProgressView(friendsBatchRuntime.active),
    last: getFriendsBatchProgressView(friendsBatchRuntime.last),
  };
}

function cancelFriendsBatch(id) {
  const batch = friendsBatchRuntime.active;
  if (!batch || Number(id) !== batch.id || !["running", "cancelling"].includes(batch.status)) {
    return { accepted: false, activeId: batch ? batch.id : null };
  }
  if (!batch.cancelRequested) {
    batch.cancelRequested = true;
    batch.status = "cancelling";
    batch.stage = "Cancelling";
    batch.updatedAt = new Date().toISOString();
    batch.resolveCancellation();
  }
  return { accepted: true, id: batch.id };
}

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
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function asNonNegativeInt(value, fallback = null) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function asNumber(value, fallback = null) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function decodeJwtPayload(token) {
  if (typeof token !== "string" || token.trim() === "") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length < 2) {
    return null;
  }

  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padding = normalized.length % 4 === 0
      ? ""
      : "=".repeat(4 - (normalized.length % 4));
    return JSON.parse(Buffer.from(`${normalized}${padding}`, "base64").toString("utf8"));
  } catch (error) {
    void error;
    return null;
  }
}

function getTokenUserId(token) {
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const value = payload.userId ?? payload.user_id ?? payload.sub ?? null;
  return value === null || value === undefined || String(value).trim() === ""
    ? null
    : String(value).trim();
}

function toIsoFromUnixSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  const milliseconds = Math.trunc(seconds * 1000);
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseInitDataUnsafeString(initData) {
  const raw = typeof initData === "string" ? initData.trim() : "";
  if (!raw) {
    return null;
  }

  const params = new URLSearchParams(raw);
  const payload = {};

  for (const [key, value] of params.entries()) {
    if (key === "user") {
      try {
        payload[key] = JSON.parse(value);
      } catch (error) {
        void error;
        payload[key] = value;
      }
      continue;
    }

    payload[key] = value;
  }

  return Object.keys(payload).length > 0 ? payload : null;
}

function extractTokensFromAuthResponse(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const sources = [payload, payload.data, payload.result].filter(Boolean);
  for (const source of sources) {
    if (!source || typeof source !== "object") {
      continue;
    }
    const accessToken = source.accessToken || source.access_token || source.token || null;
    const refreshToken = source.refreshToken || source.refresh_token || null;
    if (accessToken || refreshToken) {
      return { accessToken, refreshToken };
    }
  }

  return null;
}

function extractPlayerNickname(payload, selfUserId = null) {
  const targetId = selfUserId === null || selfUserId === undefined ? null : String(selfUserId);
  const queue = [{ value: payload, depth: 0 }];
  const seen = new Set();
  let fallback = null;

  while (queue.length > 0) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value) || depth > 5) {
      continue;
    }
    seen.add(value);
    const objectId = value.userId ?? value.user_id ?? value.id ?? value.uid ?? null;
    const nickname = [value.nickname, value.nick, value.playerName]
      .find((candidate) => typeof candidate === "string" && candidate.trim());
    if (nickname) {
      const normalized = nickname.trim();
      if (targetId && objectId !== null && objectId !== undefined && String(objectId) === targetId) {
        return normalized;
      }
      if (depth <= 2) {
        fallback ||= normalized;
      }
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") {
        queue.push({ value: child, depth: depth + 1 });
      }
    }
  }
  return fallback;
}

async function loadPlayerNickname(baseUrl, session, tokens, selfUserId) {
  try {
    const client = await createApiClient({
      baseUrl,
      session,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || null,
      persistSession: false,
    });
    const response = await client.players.init({ rateLimitRetries: 0 });
    return extractPlayerNickname(response && response.data, selfUserId);
  } catch (error) {
    logEvent("auth.accounts.nickname_error", { error });
    return null;
  }
}

async function parseResponseBody(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    void error;
    return { raw: text };
  }
}

function resolveBaseUrlForSession(session, overrideValue) {
  const override = typeof overrideValue === "string" ? overrideValue.trim() : "";
  if (override) {
    try {
      return new URL(override).origin;
    } catch (error) {
      void error;
      return override.replace(/\/+$/, "");
    }
  }

  const frameUrl = session && session.frameUrl
    ? session.frameUrl
    : session && session.game
      ? session.game.frameUrl
      : null;

  if (frameUrl) {
    try {
      return new URL(frameUrl).origin;
    } catch (error) {
      void error;
    }
  }

  return DEFAULT_BASE_URL;
}

async function loadSessionSnapshotSafe(resolvedSessionPath) {
  try {
    const session = await loadSessionSnapshot(resolvedSessionPath);
    if (!session || typeof session !== "object") {
      return { session: {}, exists: false };
    }

    return {
      session,
      exists: true,
    };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { session: {}, exists: false };
    }
    throw error;
  }
}

async function saveSessionSnapshot(resolvedSessionPath, session) {
  await fs.mkdir(path.dirname(resolvedSessionPath), { recursive: true });
  await fs.writeFile(resolvedSessionPath, `${JSON.stringify(session, null, 2)}\n`, "utf8");
}

function getAuthAccountMeta(initData, options = {}) {
  const normalizedInitData = typeof initData === "string" ? initData.trim() : "";
  if (!normalizedInitData) {
    return null;
  }

  const unsafe = parseInitDataUnsafeString(normalizedInitData) || {};
  const user = unsafe.user && typeof unsafe.user === "object" ? unsafe.user : {};
  const selfUserId = user.id !== undefined && user.id !== null ? String(user.id) : null;
  const fallbackId = createHash("sha256").update(normalizedInitData).digest("hex").slice(0, 16);
  const accountId = selfUserId || `initdata-${fallbackId}`;
  const nickname = typeof options.nickname === "string" ? options.nickname.trim() : "";

  return {
    accountId,
    selfUserId,
    authSource: "initData",
    nickname: nickname || null,
    displayName: nickname || `Аккаунт ${accountId}`,
    authDateUtc: toIsoFromUnixSeconds(unsafe.auth_date),
    initData: normalizedInitData,
    accessToken: null,
    refreshToken: null,
  };
}

function normalizeAuthAccountEntry(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const initDataMeta = getAuthAccountMeta(value.initData, { nickname: value.nickname });
  const accessToken = typeof value.accessToken === "string" ? value.accessToken.trim() : "";
  const refreshToken = typeof value.refreshToken === "string" ? value.refreshToken.trim() : "";
  const tokenUserId = getTokenUserId(accessToken) || getTokenUserId(refreshToken);
  const directUserId = value.selfUserId !== undefined && value.selfUserId !== null
    ? String(value.selfUserId).trim()
    : "";
  const directAccountId = value.accountId !== undefined && value.accountId !== null
    ? String(value.accountId).trim()
    : "";
  const selfUserId = initDataMeta && initDataMeta.selfUserId || tokenUserId || directUserId || null;
  const accountId = initDataMeta && initDataMeta.accountId || selfUserId || directAccountId;
  if (!accountId || (!initDataMeta && !accessToken)) {
    return null;
  }
  const nickname = typeof value.nickname === "string" && value.nickname.trim()
    ? value.nickname.trim()
    : initDataMeta && initDataMeta.nickname || null;
  const authSource = value.authSource === "tokens" ? "tokens" : initDataMeta ? "initData" : "tokens";
  return {
    accountId,
    selfUserId,
    authSource,
    nickname,
    displayName: nickname || `Аккаунт ${accountId}`,
    authDateUtc: initDataMeta ? initDataMeta.authDateUtc : null,
    initData: initDataMeta ? initDataMeta.initData : null,
    accessToken: accessToken || null,
    refreshToken: refreshToken || null,
    addedAt: typeof value.addedAt === "string" ? value.addedAt : null,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    lastUsedAt: typeof value.lastUsedAt === "string" ? value.lastUsedAt : null,
  };
}

function compareAuthAccountFreshness(left, right) {
  const leftUpdated = Math.max(
    Date.parse(left && left.lastUsedAt || "") || 0,
    Date.parse(left && left.updatedAt || "") || 0,
  );
  const rightUpdated = Math.max(
    Date.parse(right && right.lastUsedAt || "") || 0,
    Date.parse(right && right.updatedAt || "") || 0,
  );
  if (leftUpdated !== rightUpdated) {
    return leftUpdated - rightUpdated;
  }
  const leftAuth = Date.parse(left && left.authDateUtc || "") || 0;
  const rightAuth = Date.parse(right && right.authDateUtc || "") || 0;
  if (leftAuth !== rightAuth) {
    return leftAuth - rightAuth;
  }
  return 0;
}

function mergeAuthAccountEntries(entries) {
  const merged = new Map();
  for (const rawEntry of entries) {
    const entry = normalizeAuthAccountEntry(rawEntry);
    if (!entry) {
      continue;
    }
    const existing = merged.get(entry.accountId);
    if (!existing) {
      merged.set(entry.accountId, entry);
      continue;
    }
    const fresher = compareAuthAccountFreshness(entry, existing) >= 0 ? entry : existing;
    merged.set(entry.accountId, {
      ...fresher,
      nickname: fresher.nickname || existing.nickname || entry.nickname || null,
      displayName: fresher.nickname || existing.nickname || entry.nickname || `Аккаунт ${entry.accountId}`,
      initData: fresher.initData || existing.initData || entry.initData || null,
      accessToken: fresher.accessToken || existing.accessToken || entry.accessToken || null,
      refreshToken: fresher.refreshToken || existing.refreshToken || entry.refreshToken || null,
      addedAt: existing.addedAt || entry.addedAt || fresher.updatedAt || null,
      lastUsedAt: [existing.lastUsedAt, entry.lastUsedAt]
        .filter(Boolean)
        .sort()
        .at(-1) || null,
    });
  }
  return [...merged.values()].sort((left, right) => (
    String(left.displayName || left.accountId).localeCompare(String(right.displayName || right.accountId), "ru")
  ));
}

async function readAuthAccountRegistry(resolvedSessionPath) {
  const registryPath = path.join(path.dirname(resolvedSessionPath), "auth-accounts.json");
  try {
    const payload = JSON.parse(await fs.readFile(registryPath, "utf8"));
    return {
      registryPath,
      accounts: Array.isArray(payload && payload.accounts) ? payload.accounts : [],
    };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { registryPath, accounts: [] };
    }
    throw error;
  }
}

async function readLegacyAuthAccounts(resolvedSessionPath) {
  const directory = path.dirname(resolvedSessionPath);
  const paths = new Set([resolvedSessionPath]);
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && /^session(?:-latest|-[^/]+)?\.json$/i.test(entry.name)) {
        paths.add(path.join(directory, entry.name));
      }
    }
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw error;
    }
  }

  const accounts = [];
  for (const sessionFilePath of paths) {
    try {
      const session = await loadSessionSnapshot(sessionFilePath);
      const initData = session && session.telegram && session.telegram.initData;
      const meta = getAuthAccountMeta(initData, {
        nickname: session && session.game && session.game.nickname,
      });
      if (meta) {
        accounts.push({
          ...meta,
          accessToken: session && session.game && session.game.accessToken || null,
          refreshToken: session && session.game && session.game.refreshToken || null,
          addedAt: session.generatedAt || meta.authDateUtc,
          updatedAt: session.generatedAt || meta.authDateUtc,
          lastUsedAt: sessionFilePath === resolvedSessionPath ? session.generatedAt || null : null,
        });
      }
    } catch (error) {
      if (!error || error.code !== "ENOENT") {
        logEvent("auth.accounts.legacy_read_error", {
          fileName: path.basename(sessionFilePath),
          error,
        });
      }
    }
  }
  return accounts;
}

async function saveAuthAccountRegistry(registryPath, accounts) {
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  await fs.writeFile(registryPath, `${JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    accounts,
  }, null, 2)}\n`, "utf8");
}

async function loadAuthAccountRegistry(sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const [{ registryPath, accounts: storedAccounts }, legacyAccounts] = await Promise.all([
    readAuthAccountRegistry(resolvedSessionPath),
    readLegacyAuthAccounts(resolvedSessionPath),
  ]);
  const accounts = mergeAuthAccountEntries([...storedAccounts, ...legacyAccounts]);
  if (JSON.stringify(mergeAuthAccountEntries(storedAccounts)) !== JSON.stringify(accounts)) {
    await saveAuthAccountRegistry(registryPath, accounts);
  }
  return { resolvedSessionPath, registryPath, accounts };
}

function sanitizeAuthAccount(entry, activeAccountId) {
  return {
    accountId: entry.accountId,
    selfUserId: entry.selfUserId,
    nickname: entry.nickname,
    displayName: entry.nickname || `Аккаунт ${entry.accountId}`,
    authSource: entry.authSource,
    authDateUtc: entry.authDateUtc,
    updatedAt: entry.updatedAt,
    lastUsedAt: entry.lastUsedAt,
    active: entry.accountId === activeAccountId,
  };
}

function savedLoginFingerprint(account) {
  return createHash("sha256")
    .update(`${account.accessToken || ""}|${account.refreshToken || ""}|${account.initData || ""}`)
    .digest("hex");
}

async function getSavedAuthAccounts(sessionPath) {
  const registry = await loadAuthAccountRegistry(sessionPath);
  const { session } = await loadSessionSnapshotSafe(registry.resolvedSessionPath);
  const activeAccountId = buildAuthSummary(session, { sessionExists: true }).selfUserId;
  return {
    activeAccountId,
    count: registry.accounts.length,
    accounts: registry.accounts.map((entry) => {
      const saved = sanitizeAuthAccount(entry, activeAccountId);
      const key = `${registry.resolvedSessionPath}|${entry.accountId}`;
      if (!entry.refreshToken && !entry.initData) saved.renewal = "manual";
      else if (!saved.active && authAccountKeepAliveRejections.get(key) === savedLoginFingerprint(entry)) {
        saved.renewal = "rejected";
      }
      return saved;
    }),
  };
}

async function rememberAuthAccount(credentials, resolvedSessionPath) {
  const meta = normalizeAuthAccountEntry(
    typeof credentials === "string" ? { initData: credentials } : credentials,
  );
  if (!meta) {
    return null;
  }
  const registry = await loadAuthAccountRegistry(resolvedSessionPath);
  const now = new Date().toISOString();
  const accounts = mergeAuthAccountEntries([
    ...registry.accounts,
    {
      ...meta,
      addedAt: now,
      updatedAt: now,
      lastUsedAt: now,
    },
  ]);
  await saveAuthAccountRegistry(registry.registryPath, accounts);
  return sanitizeAuthAccount(
    accounts.find((entry) => entry.accountId === meta.accountId),
    meta.accountId,
  );
}

async function requestInitDataTokens(initData, baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData }),
  });
  const payload = await parseResponseBody(response);
  const payloadSuccess = payload && typeof payload === "object" && Object.hasOwn(payload, "success")
    ? Boolean(payload.success)
    : true;
  const tokens = extractTokensFromAuthResponse(payload);
  if (!response.ok || !payloadSuccess || !tokens || !tokens.accessToken) {
    const message = payload && payload.message ? String(payload.message) : `HTTP ${response.status}`;
    const error = new Error(`Keep-alive auth failed: ${message}`);
    error.status = response.status;
    error.authRejected = response.status === 401 || /invalid.*initdata|invalid_token/i.test(message);
    throw error;
  }
  return {
    tokens,
    nickname: extractPlayerNickname(payload),
  };
}

async function pingSavedAuthAccount(account, baseUrl) {
  let tokenError = null;
  if (account.accessToken) {
    const client = await createApiClient({
      baseUrl,
      session: {
        frameUrl: `${baseUrl}/game`,
        game: {
          accessToken: account.accessToken,
          refreshToken: account.refreshToken || null,
          frameUrl: `${baseUrl}/game`,
        },
      },
      accessToken: account.accessToken,
      refreshToken: account.refreshToken || null,
      persistSession: false,
    });
    if (account.refreshToken) {
      try {
        await client.refreshAuth();
        return {
          accessToken: client.accessToken,
          refreshToken: client.refreshToken || null,
          nickname: account.nickname || null,
        };
      } catch (error) {
        tokenError = error;
      }
    }
  }

  if (account.initData) {
    return requestInitDataTokens(account.initData, baseUrl).then((result) => ({
      accessToken: result.tokens.accessToken,
      refreshToken: result.tokens.refreshToken || null,
      nickname: result.nickname,
    }));
  }
  throw tokenError || new Error("Saved account has no refreshToken or reusable InitData.");
}

let authAccountMaintenance = Promise.resolve();
const authAccountKeepAliveRejections = new Map();

function runAuthAccountMaintenance(task) {
  const run = authAccountMaintenance.catch(() => undefined).then(task);
  authAccountMaintenance = run.catch(() => undefined);
  return run;
}

async function keepAliveSavedAuthAccountsUnlocked(sessionPath) {
  const registry = await loadAuthAccountRegistry(sessionPath);
  const { session } = await loadSessionSnapshotSafe(registry.resolvedSessionPath);
  const baseUrl = resolveBaseUrlForSession(session);
  const activeAccountId = buildAuthSummary(session, { sessionExists: true }).selfUserId;
  const updatedAccounts = [];
  const failures = [];
  let skippedActive = 0;

  for (const account of registry.accounts) {
    const { session: latestSession } = await loadSessionSnapshotSafe(registry.resolvedSessionPath);
    const currentAccountId = buildAuthSummary(latestSession, { sessionExists: true }).selfUserId;
    if ((activeAccountId && account.accountId === activeAccountId)
      || (currentAccountId && account.accountId === currentAccountId)) {
      updatedAccounts.push(account);
      skippedActive += 1;
      continue;
    }
    const credentialFingerprint = savedLoginFingerprint(account);
    const rejectionKey = `${registry.resolvedSessionPath}|${account.accountId}`;
    if (authAccountKeepAliveRejections.get(rejectionKey) === credentialFingerprint) {
      updatedAccounts.push(account);
      failures.push({ accountId: account.accountId, error: "Credentials need a new login." });
      continue;
    }
    try {
      const refreshed = await pingSavedAuthAccount(account, baseUrl);
      authAccountKeepAliveRejections.delete(rejectionKey);
      updatedAccounts.push({
        ...account,
        accessToken: refreshed.accessToken || account.accessToken || null,
        refreshToken: refreshed.refreshToken || null,
        nickname: refreshed.nickname || account.nickname || null,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      updatedAccounts.push(account);
      if (error.authRejected || error.status === 401 || /no refreshToken or reusable InitData/i.test(error.message || "")) {
        authAccountKeepAliveRejections.set(rejectionKey, credentialFingerprint);
      }
      failures.push({
        accountId: account.accountId,
        error: error && error.message ? String(error.message) : "keep-alive failed",
      });
    }
  }

  if (registry.accounts.length > 0) {
    const latest = await readAuthAccountRegistry(registry.resolvedSessionPath);
    const refreshedById = new Map(updatedAccounts.map((account) => [account.accountId, account]));
    const accounts = mergeAuthAccountEntries(latest.accounts).map((account) => {
      const refreshed = refreshedById.get(account.accountId);
      return refreshed && compareAuthAccountFreshness(account, refreshed) <= 0 ? refreshed : account;
    });
    await saveAuthAccountRegistry(registry.registryPath, accounts);
  }
  const result = {
    attempted: registry.accounts.length - skippedActive,
    succeeded: registry.accounts.length - skippedActive - failures.length,
    failed: failures.length,
    skippedActive,
    failedAccountIds: failures.map((item) => item.accountId),
  };
  logEvent("auth.accounts.keep_alive", result);
  return result;
}

function keepAliveSavedAuthAccounts(sessionPath) {
  return runAuthAccountMaintenance(() => keepAliveSavedAuthAccountsUnlocked(sessionPath));
}

function getJwtExpMs(payload) {
  const expSeconds = Number(payload && payload.exp);
  if (!Number.isFinite(expSeconds) || expSeconds <= 0) {
    return null;
  }
  return Math.trunc(expSeconds * 1000);
}

function buildAuthSummary(session, options = {}) {
  const sessionExists = options.sessionExists !== false;
  const initData = session && session.telegram && typeof session.telegram.initData === "string"
    ? session.telegram.initData
    : "";
  const initDataUnsafeStored = session
    && session.telegram
    && session.telegram.initDataUnsafe
    && typeof session.telegram.initDataUnsafe === "object"
    ? session.telegram.initDataUnsafe
    : null;
  const initDataUnsafeParsed = parseInitDataUnsafeString(initData);
  const initDataUnsafe = initDataUnsafeStored || initDataUnsafeParsed;
  const userId = initDataUnsafe
    && initDataUnsafe.user
    && initDataUnsafe.user.id !== undefined
    && initDataUnsafe.user.id !== null
    ? String(initDataUnsafe.user.id)
    : null;

  const accessToken = session && session.game && typeof session.game.accessToken === "string"
    ? session.game.accessToken
    : "";
  const refreshToken = session && session.game && typeof session.game.refreshToken === "string"
    ? session.game.refreshToken
    : "";
  const accessPayload = decodeJwtPayload(accessToken);
  const refreshPayload = decodeJwtPayload(refreshToken);
  const nowMs = Date.now();
  const accessExpMs = getJwtExpMs(accessPayload);
  const refreshExpMs = getJwtExpMs(refreshPayload);
  const accessExpired = accessExpMs !== null && nowMs >= accessExpMs;
  const refreshExpired = refreshExpMs !== null && nowMs >= refreshExpMs;
  const hasUsableAccessToken = Boolean(accessToken) && !accessExpired;
  const hasUsableRefreshToken = Boolean(refreshToken) && !refreshExpired;

  let reason = "session-ready";
  if (!sessionExists) {
    reason = "session-file-missing";
  } else if (!accessToken) {
    reason = "access-token-missing";
  } else if (accessExpired && !refreshToken) {
    reason = "access-token-expired-and-refresh-missing";
  } else if (accessExpired && refreshExpired) {
    reason = "tokens-expired";
  } else if (accessExpired && hasUsableRefreshToken) {
    reason = "access-token-expired-refresh-available";
  }

  const isActive = hasUsableAccessToken;

  return {
    selfUserId: userId,
    isActive,
    requiresLogin: !isActive,
    reason,
    hasInitData: Boolean(initData),
    initDataLength: initData.length,
    hasAccessToken: Boolean(accessToken),
    accessTokenLength: accessToken.length,
    hasRefreshToken: Boolean(refreshToken),
    refreshTokenLength: refreshToken.length,
    authDateUtc: toIsoFromUnixSeconds(initDataUnsafe && initDataUnsafe.auth_date),
    accessTokenExpUtc: toIsoFromUnixSeconds(accessPayload && accessPayload.exp),
    refreshTokenExpUtc: toIsoFromUnixSeconds(refreshPayload && refreshPayload.exp),
    updatedAt: session && session.generatedAt ? session.generatedAt : null,
  };
}

async function getAuthStatus(options = {}, sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  let { session, exists } = await loadSessionSnapshotSafe(resolvedSessionPath);
  const baseUrl = resolveBaseUrlForSession(session, options.baseUrl);
  let auth = buildAuthSummary(session, { sessionExists: exists });

  const accessExpMs = getJwtExpMs(decodeJwtPayload(session && session.game && session.game.accessToken));
  const refreshExpMs = getJwtExpMs(decodeJwtPayload(session && session.game && session.game.refreshToken));
  const refreshSoon = auth.hasRefreshToken
    && (refreshExpMs === null || refreshExpMs > Date.now())
    && accessExpMs !== null
    && accessExpMs - Date.now() <= 120_000;
  if (auth.reason === "access-token-expired-refresh-available" || (auth.isActive && refreshSoon)) {
    try {
      const client = await createApiClient({ sessionPath: resolvedSessionPath, session, baseUrl });
      await client.refreshAuth();
      ({ session, exists } = await loadSessionSnapshotSafe(resolvedSessionPath));
      auth = buildAuthSummary(session, { sessionExists: exists });
      if (!auth.isActive) {
        auth = { ...auth, requiresLogin: true, reason: "refresh-failed" };
      }
    } catch (error) {
      logEvent("auth.status.refresh_failed", { error });
      if (error.code === "AUTH_SESSION_CHANGED") {
        ({ session, exists } = await loadSessionSnapshotSafe(resolvedSessionPath));
        auth = buildAuthSummary(session, { sessionExists: exists });
      } else if ((accessExpMs !== null && accessExpMs <= Date.now()) || error.authRejected || error.status === 401) {
        auth = {
          ...auth,
          isActive: false,
          requiresLogin: true,
          reason: "refresh-failed",
        };
      }
    }
  }

  return {
    sessionPath: resolvedSessionPath,
    sessionExists: exists,
    baseUrl,
    requiresLogin: auth.requiresLogin,
    reason: auth.reason,
    auth,
  };
}

async function loginByInitDataUnlocked(options = {}, sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const { session, exists } = await loadSessionSnapshotSafe(resolvedSessionPath);
  const providedInitData = typeof options.initData === "string" ? options.initData.trim() : "";
  const useStoredInitData = toBool(options.useStoredInitData, false);
  const storedInitData = session
    && session.telegram
    && typeof session.telegram.initData === "string"
    ? session.telegram.initData.trim()
    : "";
  const initData = providedInitData || (useStoredInitData ? storedInitData : "");

  if (!initData) {
    throw new Error(
      useStoredInitData
        ? "No stored initData in session file."
        : "initData is required.",
    );
  }

  const baseUrl = resolveBaseUrlForSession(session, options.baseUrl);
  const loginStartedAt = Date.now();
  logEvent("game.auth.login.request", {
    origin: new URL(baseUrl).origin,
    endpoint: "/api/auth/login",
    initDataSource: providedInitData ? "provided" : "stored",
    initDataLength: initData.length,
  });

  let response;
  let payload;
  try {
    response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ initData }),
    });
    payload = await parseResponseBody(response);
    logEvent("game.auth.login.response", {
      endpoint: "/api/auth/login",
      status: response.status,
      ok: response.ok,
      elapsedMs: Date.now() - loginStartedAt,
      data: payload,
    });
  } catch (error) {
    logEvent("game.auth.login.error", {
      endpoint: "/api/auth/login",
      elapsedMs: Date.now() - loginStartedAt,
      error,
    });
    throw error;
  }
  const payloadSuccess = payload && typeof payload === "object" && Object.prototype.hasOwnProperty.call(payload, "success")
    ? Boolean(payload.success)
    : true;

  if (!response.ok || !payloadSuccess) {
    const message = payload && payload.message
      ? String(payload.message)
      : `HTTP ${response.status}`;
    throw new Error(`Auth login failed: ${message}`);
  }

  const tokens = extractTokensFromAuthResponse(payload);
  if (!tokens || !tokens.accessToken) {
    throw new Error("Auth login response did not contain accessToken.");
  }

  const initDataUnsafe = parseInitDataUnsafeString(initData);
  const previousAuth = buildAuthSummary(session, { sessionExists: exists });
  const nextUserId = initDataUnsafe
    && initDataUnsafe.user
    && initDataUnsafe.user.id !== undefined
    && initDataUnsafe.user.id !== null
    ? String(initDataUnsafe.user.id)
    : null;
  const sameAccount = previousAuth.selfUserId && nextUserId
    ? previousAuth.selfUserId === nextUserId
    : Boolean(storedInitData && storedInitData === initData);
  const accountChanged = Boolean((previousAuth.selfUserId || storedInitData) && !sameAccount);
  if (accountChanged) {
    resetFriendAccount();
    resetMiscAccount();
  }
  session.generatedAt = new Date().toISOString();
  session.frameUrl = session.frameUrl || `${baseUrl}/game`;
  session.telegram = {
    initData,
    initDataLength: initData.length,
    ...(initDataUnsafe ? { initDataUnsafe } : {}),
    initParams: { tgWebAppData: initData },
  };

  if (!session.game || typeof session.game !== "object") {
    session.game = {};
  }
  session.game.accessToken = tokens.accessToken;
  session.game.refreshToken = tokens.refreshToken || null;
  session.game.frameUrl = session.game.frameUrl || session.frameUrl || `${baseUrl}/game`;
  const existingLocalStorageKeys = Array.isArray(session.game.localStorageKeys) ? session.game.localStorageKeys : [];
  session.game.localStorageKeys = [...new Set([...existingLocalStorageKeys, "accessToken", "refreshToken"])];
  const existingSessionStorageKeys = Array.isArray(session.game.sessionStorageKeys) ? session.game.sessionStorageKeys : [];
  session.game.sessionStorageKeys = [...new Set([...existingSessionStorageKeys, "__telegram__initParams"])];

  const nickname = extractPlayerNickname(payload, nextUserId)
    || await loadPlayerNickname(baseUrl, session, tokens, nextUserId);
  session.game.nickname = nickname || (sameAccount ? session.game.nickname : null) || null;
  await saveSessionSnapshot(resolvedSessionPath, session);
  if (vpiAutoClaimRuntime.initialized) {
    scheduleVpiAutoClaim(0, "login", resolvedSessionPath);
  }
  dailyToiletPaperCollector.onLogin(resolvedSessionPath);
  let savedAccount = null;
  try {
    savedAccount = await rememberAuthAccount({
      initData,
      nickname: session.game.nickname,
      accessToken: session.game.accessToken,
      refreshToken: session.game.refreshToken,
    }, resolvedSessionPath);
  } catch (error) {
    logEvent("auth.accounts.remember_error", { error });
  }

  return {
    sessionPath: resolvedSessionPath,
    sessionExistsBefore: exists,
    baseUrl,
    login: {
      ok: true,
      message: payload && payload.message ? String(payload.message) : null,
      accountChanged,
      previousSelfUserId: previousAuth.selfUserId,
      selfUserId: nextUserId,
      accessTokenReceived: Boolean(tokens.accessToken),
      refreshTokenReceived: Boolean(tokens.refreshToken),
    },
    savedAccount,
    auth: buildAuthSummary(session),
  };
}

function loginByInitData(options = {}, sessionPath) {
  return runAuthAccountMaintenance(() => loginByInitDataUnlocked(options, sessionPath));
}

async function loginByTokensUnlocked(options = {}, sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const { session, exists } = await loadSessionSnapshotSafe(resolvedSessionPath);
  const providedAccessToken = typeof options.accessToken === "string" ? options.accessToken.trim() : "";
  const providedRefreshToken = typeof options.refreshToken === "string" ? options.refreshToken.trim() : "";

  if (!providedAccessToken) {
    throw new Error("accessToken is required.");
  }

  const providedAccessUserId = getTokenUserId(providedAccessToken);
  const providedRefreshUserId = getTokenUserId(providedRefreshToken);
  if (providedAccessUserId && providedRefreshUserId && providedAccessUserId !== providedRefreshUserId) {
    throw new Error("Token login failed: accessToken and refreshToken belong to different users.");
  }

  const baseUrl = resolveBaseUrlForSession(session, options.baseUrl);
  const validationSession = {
    ...session,
    game: {
      ...(session.game && typeof session.game === "object" ? session.game : {}),
      accessToken: providedAccessToken,
      refreshToken: providedRefreshToken || null,
      frameUrl: session.game && session.game.frameUrl || session.frameUrl || `${baseUrl}/game`,
    },
  };
  const client = await createApiClient({
    baseUrl,
    session: validationSession,
    accessToken: providedAccessToken,
    refreshToken: providedRefreshToken || null,
    persistSession: false,
  });
  let validation;
  try {
    if (providedRefreshToken) {
      await client.refreshAuth();
    }
    validation = await client.players.init({ rateLimitRetries: 0 });
  } catch (error) {
    const message = error && error.message ? String(error.message) : "token validation failed";
    throw new Error(`Token login failed: ${message}`);
  }
  const validationPayload = validation && validation.data;
  const payloadSuccess = validationPayload
    && typeof validationPayload === "object"
    && Object.prototype.hasOwnProperty.call(validationPayload, "success")
    ? Boolean(validationPayload.success)
    : true;
  if (!validation || !validation.ok || !payloadSuccess) {
    const message = validationPayload && validationPayload.message
      ? String(validationPayload.message)
      : validation && validation.status
        ? `HTTP ${validation.status}`
        : "token validation failed";
    throw new Error(`Token login failed: ${message}`);
  }

  const accessToken = client.accessToken;
  const refreshToken = client.refreshToken || null;
  const accessUserId = getTokenUserId(accessToken);
  const refreshUserId = getTokenUserId(refreshToken);
  if (accessUserId && refreshUserId && accessUserId !== refreshUserId) {
    throw new Error("Token login failed: refreshed tokens belong to different users.");
  }
  const selfUserId = accessUserId || refreshUserId;
  if (!selfUserId) {
    throw new Error("Token login failed: token does not contain userId.");
  }

  const previousAuth = buildAuthSummary(session, { sessionExists: exists });
  const sameAccount = Boolean(previousAuth.selfUserId)
    && previousAuth.selfUserId === selfUserId;
  const accountChanged = Boolean(previousAuth.selfUserId) && !sameAccount;
  if (accountChanged) {
    resetFriendAccount();
    resetMiscAccount();
  }
  const nickname = extractPlayerNickname(validationPayload, selfUserId);
  const previousTelegram = session.telegram && typeof session.telegram === "object"
    ? session.telegram
    : {};
  const previousUser = previousTelegram.initDataUnsafe
    && previousTelegram.initDataUnsafe.user
    && typeof previousTelegram.initDataUnsafe.user === "object"
    ? previousTelegram.initDataUnsafe.user
    : {};

  session.generatedAt = new Date().toISOString();
  session.frameUrl = session.frameUrl || `${baseUrl}/game`;
  session.telegram = {
    ...(sameAccount ? previousTelegram : {}),
    authSource: "tokens",
    initDataUnsafe: {
      ...(sameAccount && previousTelegram.initDataUnsafe ? previousTelegram.initDataUnsafe : {}),
      user: {
        ...(sameAccount ? previousUser : {}),
        id: /^\d+$/.test(selfUserId) ? Number(selfUserId) : selfUserId,
      },
    },
  };
  if (!sameAccount) {
    delete session.telegram.initData;
    delete session.telegram.initDataLength;
    delete session.telegram.initParams;
  }

  session.game = {
    ...(session.game && typeof session.game === "object" ? session.game : {}),
    accessToken,
    refreshToken,
    frameUrl: session.game && session.game.frameUrl || session.frameUrl || `${baseUrl}/game`,
    nickname: nickname || (sameAccount && session.game && session.game.nickname) || null,
  };
  const existingLocalStorageKeys = Array.isArray(session.game.localStorageKeys) ? session.game.localStorageKeys : [];
  session.game.localStorageKeys = [...new Set([...existingLocalStorageKeys, "accessToken", "refreshToken"])];
  await saveSessionSnapshot(resolvedSessionPath, session);

  if (vpiAutoClaimRuntime.initialized) {
    scheduleVpiAutoClaim(0, "login", resolvedSessionPath);
  }
  dailyToiletPaperCollector.onLogin(resolvedSessionPath);

  let savedAccount = null;
  try {
    savedAccount = await rememberAuthAccount({
      accountId: selfUserId,
      selfUserId,
      nickname: session.game.nickname,
      accessToken,
      refreshToken,
    }, resolvedSessionPath);
  } catch (error) {
    logEvent("auth.accounts.remember_error", { error });
  }

  return {
    sessionPath: resolvedSessionPath,
    sessionExistsBefore: exists,
    baseUrl,
    login: {
      ok: true,
      method: "tokens",
      accountChanged,
      previousSelfUserId: previousAuth.selfUserId,
      selfUserId,
      accessTokenReceived: true,
      refreshTokenReceived: Boolean(refreshToken),
      accessTokenRefreshed: accessToken !== providedAccessToken,
    },
    savedAccount,
    auth: buildAuthSummary(session),
  };
}

function loginByTokens(options = {}, sessionPath) {
  return runAuthAccountMaintenance(() => loginByTokensUnlocked(options, sessionPath));
}

async function switchSavedAuthAccountUnlocked(options = {}, sessionPath) {
  const accountId = typeof options.accountId === "string" ? options.accountId.trim() : "";
  if (!accountId) {
    throw new Error("accountId is required.");
  }
  const registry = await loadAuthAccountRegistry(sessionPath);
  const account = registry.accounts.find((entry) => entry.accountId === accountId);
  if (!account) {
    throw new Error("Saved account was not found.");
  }
  let tokenError = null;
  if (account.accessToken) {
    try {
      return await loginByTokensUnlocked({
        accessToken: account.accessToken,
        refreshToken: account.refreshToken || "",
      }, registry.resolvedSessionPath);
    } catch (error) {
      tokenError = error;
    }
  }
  if (account.initData) {
    try {
      return await loginByInitDataUnlocked({ initData: account.initData }, registry.resolvedSessionPath);
    } catch (error) {
      // Prefer the token error because it explains whether refresh credentials expired.
      throw tokenError || error;
    }
  }
  throw tokenError || new Error("Saved account does not contain reusable credentials.");
}

function switchSavedAuthAccount(options = {}, sessionPath) {
  return runAuthAccountMaintenance(() => switchSavedAuthAccountUnlocked(options, sessionPath));
}

function parsePositiveIntList(value) {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  const values = Array.isArray(value) ? value : [value];
  const output = [];
  const seen = new Set();

  for (const chunk of values) {
    for (const part of String(chunk).split(/[\s,;]+/)) {
      const parsed = Number.parseInt(part, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        continue;
      }
      if (seen.has(parsed)) {
        continue;
      }
      seen.add(parsed);
      output.push(parsed);
    }
  }

  return output;
}

function pickNumeric(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  return null;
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

function createEmptyBossKeyPriceCache() {
  return {
    generatedAt: null,
    sources: {},
  };
}

function normalizeCurrencyCode(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return String(value).trim().toLowerCase();
}

function normalizeBossKeyPriceCache(raw) {
  const payload = raw && typeof raw === "object" ? raw : {};
  const sourceEntries = payload.sources && typeof payload.sources === "object"
    ? Object.entries(payload.sources)
    : [];
  const sources = {};

  for (const [sourceBossIdRaw, entryRaw] of sourceEntries) {
    const sourceBossId = Number(sourceBossIdRaw);
    if (!Number.isFinite(sourceBossId) || sourceBossId <= 0) {
      continue;
    }

    const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
    const addedTotal = Math.max(0, Number(entry.addedTotal || 0));
    const spentTotal = Math.max(0, Number(entry.spentTotal || 0));
    const observations = Math.max(0, Number(entry.observations || 0));
    const priceRubles = Number.isFinite(Number(entry.priceRubles))
      ? Number(entry.priceRubles)
      : addedTotal > 0
        ? spentTotal / addedTotal
        : null;
    const currency = normalizeCurrencyCode(entry.currency);

    sources[String(sourceBossId)] = {
      sourceBossId,
      priceRubles: priceRubles === null ? null : Math.max(0, priceRubles),
      currency,
      addedTotal,
      spentTotal,
      observations,
      lastSeenAt: entry.lastSeenAt || null,
    };
  }

  return {
    generatedAt: payload.generatedAt || null,
    sources,
  };
}

async function loadBossKeyPriceCache() {
  try {
    const body = await fs.readFile(BOSS_KEY_PRICES_LATEST_PATH, "utf8");
    return normalizeBossKeyPriceCache(JSON.parse(body));
  } catch (error) {
    void error;
    return createEmptyBossKeyPriceCache();
  }
}

async function saveBossKeyPriceCache(cache) {
  const normalized = normalizeBossKeyPriceCache(cache);
  normalized.generatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(BOSS_KEY_PRICES_LATEST_PATH), { recursive: true });
  await fs.writeFile(BOSS_KEY_PRICES_LATEST_PATH, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

function getObservedKeyPrice(cache, sourceBossId) {
  const normalizedSourceBossId = Number(sourceBossId);
  if (!Number.isFinite(normalizedSourceBossId) || normalizedSourceBossId <= 0) {
    return null;
  }

  if (!cache || !cache.sources || typeof cache.sources !== "object") {
    return null;
  }

  const entry = cache.sources[String(normalizedSourceBossId)] || null;
  if (!entry) {
    return null;
  }

  const price = Number(entry.priceRubles);
  return Number.isFinite(price) ? Math.max(0, price) : null;
}

function getObservedKeyPriceCurrency(cache, sourceBossId) {
  const normalizedSourceBossId = Number(sourceBossId);
  if (!Number.isFinite(normalizedSourceBossId) || normalizedSourceBossId <= 0) {
    return null;
  }

  if (!cache || !cache.sources || typeof cache.sources !== "object") {
    return null;
  }

  const entry = cache.sources[String(normalizedSourceBossId)] || null;
  if (!entry) {
    return null;
  }

  return normalizeCurrencyCode(entry.currency);
}

function getErrorMessage(error) {
  if (error && error.message) {
    return error.message;
  }
  return String(error || "Unknown error");
}

function normalizeElapsedMs(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric) : null;
}

function sanitizeBossAutomationValue(value, depth = 0) {
  if (depth > 10) {
    return "[max-depth]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeBossAutomationValue(item, depth + 1));
  }

  const output = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (/token|initdata|authorization|cookie|headers|tgwebappdata|hash/i.test(key)) {
      output[key] = "[redacted]";
      continue;
    }
    output[key] = sanitizeBossAutomationValue(nestedValue, depth + 1);
  }
  return output;
}

function summarizeBossAutomationItem(item) {
  if (!item || typeof item !== "object") {
    return null;
  }
  return {
    bossId: item.bossId ?? null,
    queueItemId: item.queueItemId ?? null,
    origin: item.origin ?? null,
    serverTaskId: item.serverTaskId ?? null,
    priority: item.priority ?? 0,
    taskLabel: item.taskLabel ?? null,
    taskRequiredAmount: item.taskRequiredAmount ?? null,
    taskCurrentAmount: item.taskCurrentAmount ?? null,
    plannedDamage: item.plannedDamage ?? null,
    zarubaObjective: item.zarubaObjective ?? null,
    mode: item.mode ?? null,
    comboMode: item.comboMode ?? null,
    label: item.label ?? null,
    hitTypes: Array.isArray(item.hitTypes) ? item.hitTypes : null,
    finishWithNeedle: item.finishWithNeedle === true,
    autoKillSolo: item.autoKillSolo !== false,
    skipCombo: item.skipCombo === true,
    lastDeferredReason: item.lastDeferredReason ?? null,
    deferredCount: item.deferredCount ?? null,
  };
}

function summarizeBossAutomationSelectedBoss(boss) {
  if (!boss || typeof boss !== "object") {
    return null;
  }
  return {
    id: boss.id ?? null,
    title: boss.title ?? null,
    selectedMode: boss.selectedMode ?? null,
    selectedComboMode: boss.selectedComboMode ?? null,
    canStart: boss.canStart ?? null,
    blockedReason: boss.blockedReason ?? null,
    hasEnoughKeys: boss.hasEnoughKeys ?? null,
    requiredKeys: boss.requiredKeys ?? null,
    keysOwned: boss.keysOwned ?? null,
    keysMissing: boss.keysMissing ?? null,
    keyBypassed: boss.keyBypassed ?? null,
    keySourceBossId: boss.keySourceBossId ?? null,
    ownBossKeysOwned: boss.ownBossKeysOwned ?? null,
    ownedSourceKeys: boss.ownedSourceKeys ?? null,
    ownedTargetKeys: boss.ownedTargetKeys ?? null,
    usedToday: boss.usedToday ?? null,
    dailyLimit: boss.dailyLimit ?? null,
    remainingToday: boss.remainingToday ?? null,
  };
}

function summarizeBossAutomationPlan(plan) {
  if (!plan || typeof plan !== "object") {
    return null;
  }
  return {
    action: plan.action ?? null,
    reason: plan.reason ?? null,
    payload: sanitizeBossAutomationValue(plan.payload || null),
    selectedBoss: summarizeBossAutomationSelectedBoss(plan.selectedBoss),
    activeSession: plan.activeSession && plan.activeSession.session
      ? {
          bossId: plan.activeSession.session.bossId ?? null,
          mode: plan.activeSession.session.mode ?? null,
          currentHp: plan.activeSession.session.currentHp ?? null,
          endsAt: plan.activeSession.session.endsAt ?? null,
        }
      : null,
  };
}

function summarizeBossAutomationResponse(response) {
  if (!response || typeof response !== "object") {
    return null;
  }
  const payload = response.data && typeof response.data === "object" ? response.data : {};
  const rewardsPayload = resolveBossRewardPayload(payload);
  return {
    ok: response.ok ?? null,
    status: response.status ?? null,
    success: payload.success ?? null,
    message: getGameResponseMessage(response),
    code: payload.code ?? payload.errorCode ?? null,
    sessionId: payload.sessionId ?? null,
    bossId: payload.bossId ?? null,
    mode: payload.mode ?? null,
    rewards: summarizeBossClaimRewards(rewardsPayload),
  };
}

function summarizeBossAutomationHitResult(result) {
  if (!result || typeof result !== "object") {
    return null;
  }
  const cycles = Array.isArray(result.cycles) ? result.cycles : [];
  const comboHits = cycles.reduce((sum, cycle) => sum + (
    Array.isArray(cycle && cycle.hits) ? cycle.hits.length : 0
  ), 0);
  const soloFinisherHits = result.soloFinisher && result.soloFinisher.attempted
    ? Math.max(0, Number(result.soloFinisher.hits) || 0)
    : 0;
  const comboRewards = cycles
    .flatMap((cycle) => Array.isArray(cycle && cycle.hits) ? cycle.hits : [])
    .map((hit) => hit && hit.comboReward)
    .filter((reward) => reward && typeof reward === "object");
  return {
    dryRun: Boolean(result.dryRun),
    haltedReason: result.haltedReason ?? null,
    elapsedMs: normalizeElapsedMs(result.elapsedMs),
    timing: result.timing && typeof result.timing === "object"
      ? {
          startedAt: result.timing.startedAt ?? null,
          finishedAt: result.timing.finishedAt ?? null,
          elapsedMs: normalizeElapsedMs(result.timing.elapsedMs),
          operationElapsedMs: normalizeElapsedMs(result.timing.operationElapsedMs),
          hitSequenceElapsedMs: normalizeElapsedMs(result.timing.hitSequenceElapsedMs),
          comboElapsedMs: normalizeElapsedMs(result.timing.comboElapsedMs),
          finisherPreparationElapsedMs: normalizeElapsedMs(result.timing.finisherPreparationElapsedMs),
          finisherHitElapsedMs: normalizeElapsedMs(result.timing.finisherHitElapsedMs),
          automationElapsedMs: normalizeElapsedMs(result.timing.automationElapsedMs),
        }
      : null,
    hits: comboHits + soloFinisherHits,
    soloFinisher: result.soloFinisher && typeof result.soloFinisher === "object"
      ? {
          attempted: Boolean(result.soloFinisher.attempted),
          hits: soloFinisherHits,
          haltedReason: result.soloFinisher.haltedReason ?? null,
          elapsedMs: normalizeElapsedMs(result.soloFinisher.elapsedMs),
          preparationElapsedMs: normalizeElapsedMs(result.soloFinisher.preparationElapsedMs),
          hitElapsedMs: normalizeElapsedMs(result.soloFinisher.hitElapsedMs),
          error: result.soloFinisher.error ?? null,
        }
      : null,
    comboRewards,
    comboEconomy: result.comboEconomy && typeof result.comboEconomy === "object"
      ? sanitizeBossAutomationValue(result.comboEconomy)
      : null,
    needleFinisher: result.needleFinisher && typeof result.needleFinisher === "object"
      ? sanitizeBossAutomationValue(result.needleFinisher)
      : null,
    weaponDelta: result.weaponDelta && typeof result.weaponDelta === "object"
      ? {
          measured: Boolean(result.weaponDelta.measured),
          before: normalizeEconomyResourceValues(result.weaponDelta.before),
          after: normalizeEconomyResourceValues(result.weaponDelta.after),
          delta: normalizeEconomyResourceValues(result.weaponDelta.delta),
          capturedAt: result.weaponDelta.capturedAt ?? null,
          error: result.weaponDelta.error ?? null,
        }
      : null,
    meleeAcceleration: result.meleeAcceleration && typeof result.meleeAcceleration === "object"
      ? {
          requested: Boolean(result.meleeAcceleration.requested),
          active: Boolean(result.meleeAcceleration.active),
          fastRequests: Math.max(0, Number(result.meleeAcceleration.fastRequests) || 0),
          fallbacks: Math.max(0, Number(result.meleeAcceleration.fallbacks) || 0),
          fallbackReason: result.meleeAcceleration.fallbackReason ?? null,
        }
      : null,
    claim: result.claim
      ? {
          ok: result.claim.ok ?? null,
          response: summarizeBossAutomationResponse(result.claim.response),
        }
      : null,
    rewardSettlement: result.rewardSettlement && typeof result.rewardSettlement === "object"
      ? {
          completionObserved: Boolean(result.rewardSettlement.completionObserved),
          pending: Boolean(result.rewardSettlement.pending),
          attempts: Math.max(0, Number(result.rewardSettlement.attempts) || 0),
          background: result.rewardSettlement.background
            ? {
                bossId: result.rewardSettlement.background.bossId ?? null,
                startedAt: result.rewardSettlement.background.startedAt ?? null,
                attempts: Math.max(0, Number(result.rewardSettlement.background.attempts) || 0),
              }
            : null,
        }
      : null,
    finalSnapshot: result.finalSnapshot && result.finalSnapshot.summary
      ? result.finalSnapshot.summary
      : null,
  };
}

function summarizeBossAutomationSnapshot(snapshot) {
  const summary = snapshot && snapshot.snapshot && snapshot.snapshot.summary
    ? snapshot.snapshot.summary
    : snapshot && snapshot.summary
      ? snapshot.summary
      : null;
  if (!summary || typeof summary !== "object") {
    return null;
  }
  return {
    stateReliable: summary.stateReliable ?? null,
    stateUnknown: summary.stateUnknown ?? null,
    unknownReason: summary.unknownReason ?? null,
    hasSession: summary.hasSession ?? null,
    bossId: summary.bossId ?? null,
    title: summary.title ?? summary.bossName ?? null,
    mode: summary.mode ?? null,
    currentHp: summary.currentHp ?? summary.hpCurrent ?? null,
    maxHp: summary.maxHp ?? summary.hpTotal ?? null,
    rewardReady: summary.rewardReady ?? null,
    rewardBossId: summary.rewardBossId ?? null,
  };
}

async function loadBossAutomationEvents() {
  const eventsPath = bossAutomationRuntime.eventsPath || BOSS_AUTOMATION_EVENTS_LATEST_PATH;
  try {
    const body = await fs.readFile(eventsPath, "utf8");
    const payload = JSON.parse(body);
    const events = Array.isArray(payload && payload.events) ? payload.events : [];
    bossAutomationRuntime.events = events.slice(-MAX_BOSS_AUTOMATION_EVENTS);
    return bossAutomationRuntime.events;
  } catch (error) {
    void error;
    return bossAutomationRuntime.events;
  }
}

function runBossAutomationEventSerialized(task) {
  const pending = bossAutomationEventSerializedOperation
    .catch(() => undefined)
    .then(task);
  bossAutomationEventSerializedOperation = pending.catch(() => undefined);
  return pending;
}

function trimBossAutomationEvents(events) {
  const source = Array.isArray(events) ? events.filter(Boolean) : [];
  if (source.length <= MAX_BOSS_AUTOMATION_EVENTS) {
    return source;
  }

  const routineTypes = new Set(["tick_begin", "tick_noop"]);
  const kept = [];
  let routineCount = 0;
  for (let index = source.length - 1; index >= 0 && kept.length < MAX_BOSS_AUTOMATION_EVENTS; index -= 1) {
    const event = source[index];
    const routine = routineTypes.has(String(event && event.type || ""));
    if (routine && routineCount >= MAX_BOSS_AUTOMATION_ROUTINE_EVENTS) {
      continue;
    }
    if (routine) {
      routineCount += 1;
    }
    kept.push(event);
  }
  return kept.reverse();
}

async function appendBossAutomationEvent(type, details = {}) {
  return runBossAutomationEventSerialized(async () => {
    if (!Array.isArray(bossAutomationRuntime.events) || bossAutomationRuntime.events.length === 0) {
      await loadBossAutomationEvents();
    }
    const event = {
      at: new Date().toISOString(),
      type: String(type || "event"),
      details: sanitizeBossAutomationValue(details),
    };
    const events = trimBossAutomationEvents([
      ...(Array.isArray(bossAutomationRuntime.events) ? bossAutomationRuntime.events : []),
      event,
    ]);
    bossAutomationRuntime.events = events;
    try {
      const eventsPath = bossAutomationRuntime.eventsPath || BOSS_AUTOMATION_EVENTS_LATEST_PATH;
      await fs.mkdir(path.dirname(eventsPath), { recursive: true });
      await fs.writeFile(
        eventsPath,
        `${JSON.stringify({ updatedAt: event.at, events }, null, 2)}\n`,
        "utf8",
      );
    } catch (error) {
      void error;
    }
    return event;
  });
}

async function getBossAutomationLog(options = {}) {
  await ensureBossAutomationLoaded(options.sessionPath);
  const limit = Math.max(1, Math.min(500, asPositiveInt(options.limit, 100) || 100));
  const events = await loadBossAutomationEvents();
  return {
    path: bossAutomationRuntime.eventsPath || BOSS_AUTOMATION_EVENTS_LATEST_PATH,
    count: events.length,
    events: events.slice(-limit),
  };
}

function restoreBossAutomationRecentActivity(events) {
  if (
    !Array.isArray(events)
    || events.length === 0
    || Array.isArray(bossAutomationRuntime.recentActivity)
      && bossAutomationRuntime.recentActivity.length > 0
  ) {
    return bossAutomationRuntime.recentActivity;
  }

  const persistedAutoHitResults = [];
  for (const event of events) {
    const details = event && event.details && typeof event.details === "object"
      ? event.details
      : {};
    if (event.type === "auto_hit_result" && details.result && typeof details.result === "object") {
      persistedAutoHitResults.push({
        at: details.finishedAt || event.at,
        item: details.item || null,
        result: details.result,
        used: false,
      });
      if (persistedAutoHitResults.length > 100) {
        persistedAutoHitResults.shift();
      }
      continue;
    }
    if (event.type === "boss_reward_activity") {
      const restoredReward = pushBossAutomationRecentActivity({
        ...details,
        at: details.at || event.at,
      });
      markBossAutomationLastStartedRewardSettled(restoredReward);
      continue;
    }
    if (event.type === "reward_settlement_exhausted") {
      const started = bossAutomationRuntime.lastStarted;
      const sessionId = started && pickString(
        started.settle && started.settle.sessionId,
        started.snapshot && started.snapshot.sessionId,
        null,
      );
      if (started && details.sessionId && details.sessionId === sessionId) {
        started.rewardSettlementExhaustedAt = event.at;
      }
      continue;
    }
    if (event.type === "queue_item_start_confirmed") {
      const restoredStart = pushBossAutomationRecentActivity({
        at: details.at || event.at,
        type: "start",
        status: "started",
        item: details.item,
        startElapsedMs: details.startElapsedMs,
        startRequestElapsedMs: details.startRequestElapsedMs,
        sessionId: details.sessionId,
      });
      bossAutomationRuntime.lastStarted = {
        at: details.at || event.at,
        finishedAt: details.at || event.at,
        item: restoredStart.item,
        confirmation: details.confirmation || { started: true, reason: "restored_start_confirmation" },
        startElapsedMs: details.startElapsedMs ?? null,
        startRequestElapsedMs: details.startRequestElapsedMs ?? null,
        snapshot: {
          bossId: restoredStart.item && restoredStart.item.bossId,
          sessionId: details.sessionId || null,
          hasSession: true,
        },
        settle: {
          bossId: restoredStart.item && restoredStart.item.bossId,
          sessionId: details.sessionId || null,
          hasSession: true,
        },
        status: "active",
        rewardSettledAt: null,
        claim: null,
        autoHit: null,
      };
      continue;
    }
    if (!["queue_item_started", "active_session_auto_hit"].includes(event.type)) {
      continue;
    }

    const nestedAutoHit = details.autoHit && details.autoHit.result
      ? details.autoHit.result
      : null;
    const eventAtMs = Date.parse(details.at || event.at || "");
    const bossId = Number(details.item && details.item.bossId);
    const persistedAutoHit = [...persistedAutoHitResults].reverse().find((candidate) => {
      const candidateAtMs = Date.parse(candidate.at || "");
      const candidateBossId = Number(candidate.item && candidate.item.bossId);
      return !candidate.used
        && Number.isFinite(eventAtMs)
        && Number.isFinite(candidateAtMs)
        && candidateAtMs <= eventAtMs + 2_000
        && eventAtMs - candidateAtMs <= 120_000
        && (!Number.isFinite(bossId) || !Number.isFinite(candidateBossId) || bossId === candidateBossId);
    }) || null;
    if (persistedAutoHit) {
      persistedAutoHit.used = true;
    }
    const autoHit = persistedAutoHit
      ? {
          ...(nestedAutoHit || {}),
          ...persistedAutoHit.result,
          claim: nestedAutoHit && nestedAutoHit.claim
            ? nestedAutoHit.claim
            : persistedAutoHit.result.claim,
          finalSnapshot: nestedAutoHit && nestedAutoHit.finalSnapshot
            ? nestedAutoHit.finalSnapshot
            : persistedAutoHit.result.finalSnapshot,
        }
      : nestedAutoHit;
    const claimResponse = details.claim && details.claim.response
      ? details.claim.response
      : autoHit && autoHit.claim && autoHit.claim.response
        ? autoHit.claim.response
        : null;
    const restoredActivity = pushBossAutomationRecentActivity({
      at: details.at || event.at,
      type: autoHit ? "fight_result" : details.type || "start",
      status: details.status || null,
      item: details.item,
      reason: details.reason || details.autoHit && details.autoHit.error || null,
      currentHp: details.settle && details.settle.currentHp,
      maxHp: details.settle && details.settle.maxHp,
      hits: autoHit && autoHit.hits,
      elapsedMs: autoHit && autoHit.elapsedMs,
      comboElapsedMs: autoHit && autoHit.timing && autoHit.timing.comboElapsedMs,
      finisherElapsedMs: autoHit && autoHit.soloFinisher && autoHit.soloFinisher.elapsedMs,
      finisherPreparationElapsedMs: autoHit && autoHit.soloFinisher && autoHit.soloFinisher.preparationElapsedMs,
      finisherHitElapsedMs: autoHit && autoHit.soloFinisher && autoHit.soloFinisher.hitElapsedMs,
      totalElapsedMs: autoHit && autoHit.timing && autoHit.timing.automationElapsedMs,
      startElapsedMs: details.startElapsedMs,
      startRequestElapsedMs: details.startRequestElapsedMs,
      sessionId: pickString(
        details.sessionId,
        autoHit && autoHit.finalSnapshot
          ? autoHit.finalSnapshot.sessionId
          : null,
        null,
      ),
      claimOk: Boolean(details.claim && details.claim.ok || autoHit && autoHit.claim && autoHit.claim.ok),
      rewards: claimResponse && claimResponse.rewards,
      comboRewards: autoHit && autoHit.comboRewards,
      weaponDelta: autoHit && autoHit.weaponDelta,
      comboEconomy: autoHit && autoHit.comboEconomy,
    });
    const restoredSessionId = pickString(
      restoredActivity && restoredActivity.sessionId,
      autoHit && autoHit.finalSnapshot && autoHit.finalSnapshot.sessionId,
      null,
    );
    bossAutomationRuntime.lastStarted = {
      at: details.startedAt || details.at || event.at,
      finishedAt: details.at || event.at,
      item: restoredActivity && restoredActivity.item
        ? restoredActivity.item
        : normalizeBossAutomationQueueEntry(details.item || {}),
      confirmation: details.confirmation || { started: true, reason: "restored_activity" },
      startElapsedMs: details.startElapsedMs ?? null,
      startRequestElapsedMs: details.startRequestElapsedMs ?? null,
      snapshot: {
        ...(details.settle && typeof details.settle === "object" ? details.settle : {}),
        sessionId: restoredSessionId,
        hasSession: details.settle && details.settle.hasSession !== undefined
          ? details.settle.hasSession
          : details.status === "active",
      },
      settle: {
        ...(details.settle && typeof details.settle === "object" ? details.settle : {}),
        sessionId: restoredSessionId,
      },
      status: details.status || null,
      rewardSettledAt: restoredActivity && restoredActivity.claimOk === true
        ? details.at || event.at
        : null,
      claim: details.claim || null,
      autoHit: details.autoHit || null,
    };
  }
  return bossAutomationRuntime.recentActivity;
}

function clampBossAutomationIntervalSec(value) {
  const parsed = asPositiveInt(value, DEFAULT_BOSS_AUTOMATION_INTERVAL_SEC)
    ?? DEFAULT_BOSS_AUTOMATION_INTERVAL_SEC;
  return Math.max(MIN_BOSS_AUTOMATION_INTERVAL_SEC, parsed);
}

function normalizeBossAutomationHitTypes(rawTypes) {
  if (rawTypes === undefined || rawTypes === null || rawTypes === "") {
    return [];
  }

  const values = Array.isArray(rawTypes) ? rawTypes : [rawTypes];
  const output = [];
  for (const value of values) {
    const parts = String(value).split(/[\s,;]+/);
    for (const part of parts) {
      const token = part.trim();
      if (!token) {
        continue;
      }
      try {
        output.push(normalizeBossActionType(token));
      } catch (error) {
        void error;
      }
    }
  }
  return output;
}

function normalizeBossAutomationQueueEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== "object") {
    return null;
  }

  const bossId = Number(rawEntry.bossId || rawEntry.id || 0);
  if (!Number.isFinite(bossId) || bossId <= 0) {
    return null;
  }

  const mode = typeof rawEntry.mode === "string" ? rawEntry.mode.trim() : "";
  const comboMode = typeof rawEntry.comboMode === "string" ? rawEntry.comboMode.trim() : "";
  const label = typeof rawEntry.label === "string" ? rawEntry.label.trim() : "";
  const queueItemId = typeof rawEntry.queueItemId === "string" ? rawEntry.queueItemId.trim() : "";
  const lastDeferredAt = typeof rawEntry.lastDeferredAt === "string" ? rawEntry.lastDeferredAt.trim() : "";
  const lastDeferredReason = typeof rawEntry.lastDeferredReason === "string" ? rawEntry.lastDeferredReason.trim() : "";
  const deferredCount = Math.max(0, Number(rawEntry.deferredCount || 0) || 0);
  const origin = typeof rawEntry.origin === "string" ? rawEntry.origin.trim() : "";
  const serverTaskId = typeof rawEntry.serverTaskId === "string" ? rawEntry.serverTaskId.trim() : "";
  const priority = Math.max(-1_000, Math.min(1_000, Number(rawEntry.priority || 0) || 0));
  const taskRequiredAmount = asNonNegativeInt(rawEntry.taskRequiredAmount, null);
  const taskCurrentAmount = asNonNegativeInt(rawEntry.taskCurrentAmount, null);
  const plannedDamage = asNonNegativeInt(rawEntry.plannedDamage, null);
  const taskLabel = typeof rawEntry.taskLabel === "string" ? rawEntry.taskLabel.trim() : "";
  const zarubaObjective = typeof rawEntry.zarubaObjective === "string" ? rawEntry.zarubaObjective.trim() : "";
  const hitTypes = normalizeBossAutomationHitTypes(
    rawEntry.hitTypes !== undefined ? rawEntry.hitTypes : rawEntry.types,
  );
  return {
    bossId,
    // Preserve the mode chosen in the UI.  A Zaruba task only adds metadata;
    // it must not turn an explicitly selected solo fight into "Автоматически".
    mode: mode || null,
    comboMode,
    ...(comboMode && ["daily", "manual"].includes(rawEntry.comboSource) ? { comboSource: rawEntry.comboSource } : {}),
    label: label || `#${bossId}`,
    ...(queueItemId ? { queueItemId } : {}),
    ...(hitTypes.length > 0 ? { hitTypes } : {}),
    ...(rawEntry.finishWithNeedle === true ? { finishWithNeedle: true } : {}),
    ...(rawEntry.autoKillSolo === false ? { autoKillSolo: false } : {}),
    ...(rawEntry.skipCombo === true ? { skipCombo: true } : {}),
    ...(lastDeferredAt ? { lastDeferredAt } : {}),
    ...(lastDeferredReason ? { lastDeferredReason } : {}),
    ...(deferredCount > 0 ? { deferredCount } : {}),
    ...(origin ? { origin } : {}),
    ...(serverTaskId ? { serverTaskId } : {}),
    ...(priority !== 0 ? { priority } : {}),
    ...(taskLabel ? { taskLabel } : {}),
    ...(taskRequiredAmount !== null ? { taskRequiredAmount } : {}),
    ...(taskCurrentAmount !== null ? { taskCurrentAmount } : {}),
    ...(plannedDamage !== null ? { plannedDamage } : {}),
    ...(zarubaObjective ? { zarubaObjective } : {}),
    ...(rawEntry.zarubaMaxWeaponValue != null ? { zarubaMaxWeaponValue: asNonNegativeInt(rawEntry.zarubaMaxWeaponValue, 0) } : {}),
  };
}

let bossAutomationQueueItemSequence = 0;

function createBossAutomationQueueItemId() {
  bossAutomationQueueItemSequence += 1;
  return `queue-${Date.now().toString(36)}-${bossAutomationQueueItemSequence.toString(36)}`;
}

function ensureBossAutomationQueueItemIds(queue) {
  return normalizeBossAutomationQueue(queue).map((item) => (
    item.queueItemId ? item : { ...item, queueItemId: createBossAutomationQueueItemId() }
  ));
}

function normalizeBossAutomationQueue(queue) {
  return (Array.isArray(queue) ? queue : [])
    .map((entry) => normalizeBossAutomationQueueEntry(entry))
    .filter(Boolean);
}

function normalizeBossAutomationComboMode(value) {
  return String(value || "").trim().toLowerCase();
}

function clearBossAutomationQueueItemCombo(item) {
  const next = {
    ...item,
    comboMode: "",
  };
  delete next.hitTypes;
  delete next.types;
  delete next.finishWithNeedle;
  return normalizeBossAutomationQueueEntry(next);
}

// A selected mode, the sequence for today and the fight difficulty are
// independent. Do not send an old sequence after a retraction or rule change.
function refreshBossQueueCombo(item, boss, library) {
  const mode = normalizeBossAutomationComboMode(item.comboMode);
  const modes = boss?.comboModeKeys ?? boss?.availableComboModes;
  if (!mode || !Array.isArray(modes)) return item;
  if (!modes.some((key) => normalizeBossAutomationComboMode(key) === mode)) {
    return clearBossAutomationQueueItemCombo(item);
  }
  if (item.skipCombo) return item;
  let hits = item.hitTypes;
  if (item.comboSource === "daily" && library) {
    const current = library.mskDate === getMoscowDateKey() && library.combos?.find((combo) =>
      combo.bossId === Number(item.bossId) && combo.comboMode === mode);
    hits = current?.sequence;
  }
  if (hits?.length && !comboDirectory.isComboSequenceAllowed(boss, mode, hits)) hits = undefined;
  if (JSON.stringify(item.hitTypes || []) === JSON.stringify(hits || [])) return item;
  return normalizeBossAutomationQueueEntry({ ...item, hitTypes: hits || [], finishWithNeedle: false });
}

function removeUnavailableBossAutomationQueueCombos(queue, catalog, library = null) {
  const bossById = new Map((catalog?.bosses || []).map((boss) => [Number(boss.id), boss]));
  const removed = [];
  const updated = [];
  const normalizedQueue = normalizeBossAutomationQueue(queue).map((item) => {
    const next = refreshBossQueueCombo(item, bossById.get(item.bossId), library);
    if (item !== next) (next.comboMode ? updated : removed).push({ from: item, item: next });
    return next;
  });
  return { queue: normalizedQueue, removed, updated };
}

async function reconcileBossAutomationQueueComboAvailability(catalog, sessionPath, expectedAccountId, library) {
  return runBossAutomationStateSerialized(async () => {
    const current = await ensureBossAutomationLoadedUnlocked(sessionPath, expectedAccountId);
    const cleanup = removeUnavailableBossAutomationQueueCombos(current.queue, catalog, library);
    if (!cleanup.removed.length && !cleanup.updated.length) return current;
    const saved = await saveBossAutomationStateUnlocked({ ...current, queue: cleanup.queue });
    await appendBossAutomationEvent("queue_combos_refreshed", {
      removed: cleanup.removed.map((operation) => summarizeBossAutomationItem(operation.item)),
      updated: cleanup.updated.length,
    });
    return saved;
  });
}

function areBossAutomationQueuesEqual(left, right) {
  return JSON.stringify(normalizeBossAutomationQueue(left))
    === JSON.stringify(normalizeBossAutomationQueue(right));
}

function getBossAutomationQueueUpdateDecision(currentState, options = {}) {
  const hasQueueUpdate = Object.prototype.hasOwnProperty.call(options, "queue");
  const currentQueueRevision = asNonNegativeInt(currentState && currentState.queueRevision, 0) ?? 0;
  const baseQueueRevision = asNonNegativeInt(options.queueBaseRevision, null);

  if (!hasQueueUpdate) {
    return {
      hasQueueUpdate: false,
      accepted: true,
      reason: null,
      baseQueueRevision,
      currentQueueRevision,
    };
  }

  if (currentQueueRevision > 0 && baseQueueRevision !== currentQueueRevision) {
    return {
      hasQueueUpdate: true,
      accepted: false,
      reason: baseQueueRevision === null ? "queue_revision_required" : "queue_revision_mismatch",
      baseQueueRevision,
      currentQueueRevision,
    };
  }

  return {
    hasQueueUpdate: true,
    accepted: true,
    reason: null,
    baseQueueRevision,
    currentQueueRevision,
  };
}

function normalizeBossAutomationQueueOperations(rawOperations) {
  return (Array.isArray(rawOperations) ? rawOperations : [])
    .map((rawOperation) => {
      if (!rawOperation || typeof rawOperation !== "object") {
        return null;
      }
      const type = typeof rawOperation.type === "string" ? rawOperation.type.trim().toLowerCase() : "";
      if (type === "clear") {
        return { type };
      }
      if (type === "append") {
        const item = normalizeBossAutomationQueueEntry(rawOperation.item || rawOperation.entry);
        return item ? { type, item } : null;
      }
      if (type === "remove") {
        const item = normalizeBossAutomationQueueEntry(rawOperation.item || rawOperation.entry || rawOperation.from);
        return item ? { type, item } : null;
      }
      if (type === "defer") {
        const item = normalizeBossAutomationQueueEntry(rawOperation.item || rawOperation.entry || rawOperation.from);
        const at = typeof rawOperation.at === "string" ? rawOperation.at.trim() : "";
        const reason = String(rawOperation.reason || "start_not_confirmed");
        return item ? { type, item, reason, ...(at ? { at } : {}) } : null;
      }
      if (type !== "replace") {
        return null;
      }
      const from = normalizeBossAutomationQueueEntry(rawOperation.from || rawOperation.item || rawOperation.entry);
      const item = normalizeBossAutomationQueueEntry(rawOperation.item || rawOperation.entry);
      return from && item ? { type, from, item } : null;
    })
    .filter(Boolean);
}

function areBossAutomationQueueItemsAddressableEqual(left, right) {
  const normalizedLeft = normalizeBossAutomationQueueEntry(left);
  const normalizedRight = normalizeBossAutomationQueueEntry(right);
  if (!normalizedLeft || !normalizedRight) {
    return false;
  }

  return normalizedLeft.bossId === normalizedRight.bossId
    && (
      !normalizedLeft.queueItemId
      || !normalizedRight.queueItemId
      || normalizedLeft.queueItemId === normalizedRight.queueItemId
    )
    && normalizedLeft.mode === normalizedRight.mode
    && normalizedLeft.comboMode === normalizedRight.comboMode
    && normalizedLeft.comboSource === normalizedRight.comboSource
    && normalizedLeft.label === normalizedRight.label
    && JSON.stringify(normalizedLeft.hitTypes || []) === JSON.stringify(normalizedRight.hitTypes || [])
    && normalizedLeft.finishWithNeedle === normalizedRight.finishWithNeedle
    && normalizedLeft.autoKillSolo === normalizedRight.autoKillSolo
    && normalizedLeft.skipCombo === normalizedRight.skipCombo;
}

function applyBossAutomationQueueOperations(queue, rawOperations) {
  const nextQueue = normalizeBossAutomationQueue(queue);
  const applied = [];
  const skipped = [];
  for (const operation of normalizeBossAutomationQueueOperations(rawOperations)) {
    if (operation.type === "append") {
      const duplicateIndex = operation.item.queueItemId
        ? nextQueue.findIndex((entry) => entry.queueItemId === operation.item.queueItemId)
        : -1;
      if (duplicateIndex >= 0) {
        skipped.push({
          type: operation.type,
          item: operation.item,
          reason: "queue_item_already_present",
        });
        continue;
      }
      nextQueue.push(operation.item);
      applied.push({
        type: operation.type,
        item: operation.item,
      });
      continue;
    }

    if (operation.type === "clear") {
      if (nextQueue.length === 0) {
        skipped.push({ type: operation.type, reason: "queue_already_empty" });
        continue;
      }
      nextQueue.splice(0, nextQueue.length);
      applied.push({ type: operation.type });
      continue;
    }

    const match = operation.type === "replace" ? operation.from : operation.item;
    const index = operation.type === "defer"
      ? nextQueue.length > 0 && areBossAutomationQueueItemsAddressableEqual(nextQueue[0], match) ? 0 : -1
      : nextQueue.findIndex((entry) => areBossAutomationQueueItemsAddressableEqual(entry, match));
    if (index === -1) {
      skipped.push({ type: operation.type, item: match, reason: "queue_item_not_found" });
      continue;
    }

    if (operation.type === "remove") {
      const [item] = nextQueue.splice(index, 1);
      applied.push({ type: operation.type, item });
      continue;
    }

    if (operation.type === "defer") {
      const [previous] = nextQueue.splice(index, 1);
      const item = normalizeBossAutomationQueueEntry({
        ...previous,
        lastDeferredAt: operation.at || new Date().toISOString(),
        lastDeferredReason: operation.reason,
        deferredCount: Math.max(0, Number(previous.deferredCount || 0) || 0) + 1,
      });
      nextQueue.push(item);
      applied.push({ type: operation.type, from: previous, item });
      continue;
    }

    if (operation.type === "replace") {
      const previous = nextQueue[index];
      const item = normalizeBossAutomationQueueEntry({
        ...previous,
        ...operation.item,
        // Normalization omits default combat settings. Override the old values
        // explicitly so switching back to a default survives the merge, while
        // retaining server metadata (identity, deferrals, task information).
        autoKillSolo: operation.item.autoKillSolo !== false,
        skipCombo: operation.item.skipCombo === true,
        finishWithNeedle: operation.item.finishWithNeedle === true,
        hitTypes: operation.item.hitTypes || [],
        comboSource: operation.item.comboSource,
      });
      nextQueue[index] = item;
      applied.push({ type: operation.type, from: previous, item });
    }
  }
  return {
    queue: nextQueue,
    applied,
    skipped,
  };
}

function deferBossAutomationQueueHead(queue, reason, now = new Date().toISOString()) {
  const normalizedQueue = normalizeBossAutomationQueue(queue);
  if (normalizedQueue.length === 0) {
    return {
      queue: [],
      item: null,
    };
  }

  const [item, ...rest] = normalizedQueue;
  const deferredItem = {
    ...item,
    lastDeferredAt: now,
    lastDeferredReason: String(reason || "start_not_confirmed"),
    deferredCount: Math.max(0, Number(item.deferredCount || 0) || 0) + 1,
  };

  return {
    queue: [...rest, deferredItem],
    item: deferredItem,
  };
}

function createDefaultBossAutomationState(now = new Date()) {
  return {
    enabled: true,
    autoStartNext: true,
    intervalSec: DEFAULT_BOSS_AUTOMATION_INTERVAL_SEC,
    queue: [],
    queueRevision: 0,
    queueDate: getMoscowDateKey(now),
    updatedAt: now.toISOString(),
  };
}

function getBossAutomationQueueDateKey(payload, updatedAtDate, now = new Date()) {
  const explicitDate = typeof payload.queueDate === "string" ? payload.queueDate.trim() : "";
  if (DATE_KEY_PATTERN.test(explicitDate)) {
    return explicitDate;
  }

  if (updatedAtDate instanceof Date && !Number.isNaN(updatedAtDate.getTime())) {
    return getMoscowDateKey(updatedAtDate);
  }

  return getMoscowDateKey(now);
}

function normalizeBossAutomationState(rawState, options = {}) {
  const now = options.now instanceof Date && !Number.isNaN(options.now.getTime())
    ? options.now
    : new Date();
  const defaults = createDefaultBossAutomationState(now);
  const payload = rawState && typeof rawState === "object" ? rawState : {};
  const updatedAtDate = new Date(payload.updatedAt || defaults.updatedAt);
  const queueDate = getBossAutomationQueueDateKey(payload, updatedAtDate, now);
  const currentQueueDate = getMoscowDateKey(now);
  const queue = queueDate === currentQueueDate
    ? normalizeBossAutomationQueue(payload.queue)
    : [];
  const queueRevision = asNonNegativeInt(payload.queueRevision, queue.length > 0 ? 1 : 0) ?? 0;

  return {
    enabled: toBool(payload.enabled, defaults.enabled),
    autoStartNext: toBool(payload.autoStartNext, defaults.autoStartNext),
    intervalSec: clampBossAutomationIntervalSec(payload.intervalSec),
    queue,
    queueRevision,
    queueDate: currentQueueDate,
    updatedAt: Number.isNaN(updatedAtDate.getTime())
      ? defaults.updatedAt
      : updatedAtDate.toISOString(),
  };
}

async function loadBossAutomationState(options = {}) {
  const statePath = options.statePath || bossAutomationRuntime.statePath || BOSS_AUTOMATION_LATEST_PATH;
  try {
    const body = await fs.readFile(statePath, "utf8");
    return normalizeBossAutomationState(JSON.parse(body));
  } catch (error) {
    void error;
    return createDefaultBossAutomationState();
  }
}

function runBossAutomationStateSerialized(task) {
  const pending = bossAutomationStateSerializedOperation
    .catch(() => undefined)
    .then(task);
  bossAutomationStateSerializedOperation = pending.catch(() => undefined);
  return pending;
}

async function saveBossAutomationStateUnlocked(state) {
  const now = new Date();
  const previous = normalizeBossAutomationState(
    bossAutomationRuntime.state || createDefaultBossAutomationState(now),
    { now },
  );
  const normalized = normalizeBossAutomationState({
    ...state,
    queue: ensureBossAutomationQueueItemIds(state && state.queue),
  }, { now });
  normalized.queueRevision = areBossAutomationQueuesEqual(previous.queue, normalized.queue)
    ? previous.queueRevision
    : previous.queueRevision + 1;
  normalized.queueDate = getMoscowDateKey(now);
  normalized.updatedAt = now.toISOString();
  const statePath = bossAutomationRuntime.statePath || BOSS_AUTOMATION_LATEST_PATH;
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  bossAutomationRuntime.state = normalized;
  applyBossAutomationTimer(normalized);
  return normalized;
}

async function applyAndSaveBossAutomationQueueOperations(rawOperations, sessionPath, expectedAccountId) {
  return runBossAutomationStateSerialized(async () => {
    const current = await ensureBossAutomationLoadedUnlocked(sessionPath, expectedAccountId);
    const queueOperations = applyBossAutomationQueueOperations(current.queue, rawOperations);
    const saved = queueOperations.applied.length > 0
      ? await saveBossAutomationStateUnlocked({
          ...current,
          queue: queueOperations.queue,
          queueRevision: current.queueRevision,
        })
      : current;
    return {
      saved,
      ...queueOperations,
    };
  });
}

function buildBossAutomationView(state = null) {
  const current = normalizeBossAutomationState(
    state || bossAutomationRuntime.state || createDefaultBossAutomationState(),
  );

  return {
    ...current,
    accountId: bossAutomationRuntime.accountId,
    running: bossAutomationRuntime.running,
    timerActive: Boolean(bossAutomationRuntime.timerId),
    tickCount: bossAutomationRuntime.tickCount,
    lastTickStartedAt: bossAutomationRuntime.lastTickStartedAt,
    lastTickFinishedAt: bossAutomationRuntime.lastTickFinishedAt,
    lastError: bossAutomationRuntime.lastError,
    lastAction: bossAutomationRuntime.lastAction,
    lastStarted: bossAutomationRuntime.lastStarted,
    snoozedUntil: bossAutomationRuntime.snoozedUntil,
    snoozeReason: bossAutomationRuntime.snoozeReason,
    pendingReward: bossAutomationRuntime.pendingReward,
    recentActivity: Array.isArray(bossAutomationRuntime.recentActivity)
      ? bossAutomationRuntime.recentActivity
      : [],
  };
}

function clearBossAutomationSnooze() {
  bossAutomationRuntime.snoozedUntil = null;
  bossAutomationRuntime.snoozeReason = null;
}

function snoozeBossAutomation(reason, durationMs) {
  const normalizedDurationMs = Math.max(0, Number(durationMs) || 0);
  if (normalizedDurationMs <= 0) {
    clearBossAutomationSnooze();
    return null;
  }

  const until = new Date(Date.now() + normalizedDurationMs).toISOString();
  bossAutomationRuntime.snoozedUntil = until;
  bossAutomationRuntime.snoozeReason = reason || "backoff";
  return until;
}

function getBossAutomationSnoozeRemainingMs() {
  if (!bossAutomationRuntime.snoozedUntil) {
    return 0;
  }

  const timestamp = Date.parse(bossAutomationRuntime.snoozedUntil);
  if (!Number.isFinite(timestamp)) {
    clearBossAutomationSnooze();
    return 0;
  }

  const remainingMs = timestamp - Date.now();
  if (remainingMs <= 0) {
    clearBossAutomationSnooze();
    return 0;
  }

  return remainingMs;
}

function getBossAutomationBackoffMs(reason) {
  const text = String(reason || "").toLowerCase();
  if (text.includes("too many requests") || text.includes("rate") || text.includes("429")) {
    return BOSS_AUTOMATION_RATE_LIMIT_BACKOFF_MS;
  }
  if (text.includes("daily_limit_reached")) {
    return BOSS_AUTOMATION_DAILY_LIMIT_BACKOFF_MS;
  }
  return BOSS_AUTOMATION_ERROR_BACKOFF_MS;
}

function runBossAutomationSerialized(task) {
  const pending = bossAutomationSerializedOperation
    .catch(() => undefined)
    .then(task);
  bossAutomationSerializedOperation = pending.catch(() => undefined);
  return pending;
}

function clearBossAutomationFollowupTimer() {
  if (bossAutomationRuntime.followupTimerId) {
    clearTimeout(bossAutomationRuntime.followupTimerId);
  }
  bossAutomationRuntime.followupTimerId = null;
}

function scheduleBossAutomationFollowupTick(reason, delayMs) {
  const safeDelayMs = Math.max(500, Number(delayMs || 0) || BOSS_AUTOMATION_ACTIVE_POLL_MS);
  clearBossAutomationFollowupTimer();
  const tick = createBossTickCallback(reason);
  bossAutomationRuntime.followupTimerId = setTimeout(() => {
    bossAutomationRuntime.followupTimerId = null;
    tick();
  }, safeDelayMs);
}

function mergeBossAutomationRecentActivityRecords(previous, incoming) {
  if (!previous) {
    return incoming;
  }
  const merged = {
    ...previous,
    ...incoming,
    item: {
      ...(previous.item || {}),
      ...(incoming.item || {}),
    },
  };
  for (const key of [
    "label",
    "reason",
    "currentHp",
    "maxHp",
    "hits",
    "elapsedMs",
    "comboElapsedMs",
    "finisherElapsedMs",
    "finisherPreparationElapsedMs",
    "finisherHitElapsedMs",
    "totalElapsedMs",
    "startElapsedMs",
    "startRequestElapsedMs",
    "sessionId",
    "claimOk",
    "rewards",
    "weaponDelta",
    "comboEconomy",
  ]) {
    if (
      (incoming[key] === null || incoming[key] === undefined || incoming[key] === "")
      && previous[key] !== null
      && previous[key] !== undefined
      && previous[key] !== ""
    ) {
      merged[key] = previous[key];
    }
  }
  if (
    (!Array.isArray(incoming.comboRewards) || incoming.comboRewards.length === 0)
    && Array.isArray(previous.comboRewards)
  ) {
    merged.comboRewards = previous.comboRewards;
  }
  return merged;
}

function pushBossAutomationRecentActivity(entry = {}) {
  const item = entry.item ? normalizeBossAutomationQueueEntry(entry.item) : null;
  const record = {
    at: entry.at || new Date().toISOString(),
    type: String(entry.type || "event"),
    status: entry.status || null,
    item,
    label: entry.label || (item ? item.label || `#${item.bossId}` : null),
    reason: entry.reason || null,
    currentHp: entry.currentHp ?? null,
    maxHp: entry.maxHp ?? null,
    hits: entry.hits ?? null,
    elapsedMs: normalizeElapsedMs(entry.elapsedMs),
    comboElapsedMs: normalizeElapsedMs(entry.comboElapsedMs),
    finisherElapsedMs: normalizeElapsedMs(entry.finisherElapsedMs),
    finisherPreparationElapsedMs: normalizeElapsedMs(entry.finisherPreparationElapsedMs),
    finisherHitElapsedMs: normalizeElapsedMs(entry.finisherHitElapsedMs),
    totalElapsedMs: normalizeElapsedMs(entry.totalElapsedMs),
    startElapsedMs: normalizeElapsedMs(entry.startElapsedMs),
    startRequestElapsedMs: normalizeElapsedMs(entry.startRequestElapsedMs),
    sessionId: pickString(entry.sessionId, null),
    claimOk: entry.claimOk ?? null,
    rewards: entry.rewards && typeof entry.rewards === "object" ? entry.rewards : null,
    comboRewards: Array.isArray(entry.comboRewards)
      ? entry.comboRewards.filter((reward) => reward && typeof reward === "object")
      : [],
    weaponDelta: entry.weaponDelta && typeof entry.weaponDelta === "object"
      ? entry.weaponDelta
      : null,
    comboEconomy: entry.comboEconomy && typeof entry.comboEconomy === "object"
      ? sanitizeBossAutomationValue(entry.comboEconomy)
      : null,
  };
  const recent = Array.isArray(bossAutomationRuntime.recentActivity)
    ? bossAutomationRuntime.recentActivity
    : [];
  const queueItemId = String(record.item && record.item.queueItemId || "").trim();
  const existingIndex = queueItemId
    ? recent.findIndex((candidate) => (
        String(candidate && candidate.item && candidate.item.queueItemId || "").trim() === queueItemId
      ))
    : -1;
  const mergedRecord = existingIndex >= 0
    ? mergeBossAutomationRecentActivityRecords(recent[existingIndex], record)
    : record;
  bossAutomationRuntime.recentActivity = [
    mergedRecord,
    ...recent.filter((_, index) => index !== existingIndex),
  ].slice(0, MAX_BOSS_RECENT_ACTIVITY);
  return mergedRecord;
}

function findBossAutomationTrackedItem(bossId, preferredItem = null) {
  const numericBossId = Number(bossId);
  const normalizedPreferred = preferredItem && typeof preferredItem === "object"
    ? normalizeBossAutomationQueueEntry(preferredItem)
    : null;
  // A caller that captured a concrete queue item before an asynchronous hit or
  // claim is authoritative. Re-resolving it after the request is exactly what
  // makes a rapid next fight steal the previous fight's reward activity.
  if (normalizedPreferred && String(normalizedPreferred.queueItemId || "").trim()) {
    return normalizedPreferred;
  }
  const candidates = [
    normalizedPreferred,
    ...(Array.isArray(bossAutomationRuntime.recentActivity)
      ? bossAutomationRuntime.recentActivity.map((entry) => entry && entry.item)
      : []),
    bossAutomationRuntime.lastStarted && bossAutomationRuntime.lastStarted.item,
  ].filter(Boolean);

  const matching = candidates.find((item) => (
    Number.isFinite(numericBossId)
      ? Number(item && item.bossId) === numericBossId
      : Number(item && item.bossId) > 0
  ));
  return matching ? normalizeBossAutomationQueueEntry(matching) : null;
}

function captureBossRewardActivityContext(summary = {}, preferredItem = null) {
  const source = summary && typeof summary === "object" ? summary : {};
  const bossId = pickNumeric(
    preferredItem && preferredItem.bossId,
    source.rewardBossId,
    source.bossId,
    null,
  );
  return {
    bossId,
    sessionId: pickString(source.rewardSessionId, source.sessionId, null),
    item: findBossAutomationTrackedItem(bossId, preferredItem),
  };
}

function getBossAutomationSessionLossRewardContext(lastStarted, summary, recentActivity = []) {
  const current = summary && typeof summary === "object" ? summary : null;
  const started = lastStarted && typeof lastStarted === "object" ? lastStarted : null;
  const item = started && started.item && typeof started.item === "object"
    ? normalizeBossAutomationQueueEntry(started.item)
    : null;
  if (
    !current
    || current.stateUnknown === true
    || current.hasSession !== false
    || current.hasReward === true
    || current.rewardReady === true
    || current.rewardClaimed === true
    || !started
    || !item
    || started.rewardSettlementExhaustedAt
  ) {
    return null;
  }

  const previous = started.settle && typeof started.settle === "object"
    ? started.settle
    : started.snapshot && typeof started.snapshot === "object"
      ? started.snapshot
      : {};
  const wasActive = previous.hasSession === true
    || started.status === "active"
    || started.confirmation && started.confirmation.started === true;
  const alreadySettled = Boolean(
    started.rewardSettledAt
    || started.claim && started.claim.ok
    || previous.rewardClaimed === true
    || started.autoHit && started.autoHit.result
      && started.autoHit.result.claim && started.autoHit.result.claim.ok,
  );
  if (!wasActive || alreadySettled) {
    return null;
  }

  const queueItemId = String(item.queueItemId || "").trim();
  const sessionId = pickString(
    previous.rewardSessionId,
    previous.sessionId,
    started.snapshot && started.snapshot.sessionId,
    null,
  );
  const hasRecordedReward = (Array.isArray(recentActivity) ? recentActivity : []).some((entry) => {
    if (!entry || entry.claimOk !== true) {
      return false;
    }
    const entryQueueItemId = String(entry.item && entry.item.queueItemId || "").trim();
    const entrySessionId = String(entry.sessionId || "").trim();
    return Boolean(
      queueItemId && entryQueueItemId === queueItemId
      || sessionId && entrySessionId === sessionId,
    );
  });
  if (hasRecordedReward) {
    return null;
  }

  const bossId = pickNumeric(item.bossId, previous.bossId, current.bossId, null);
  return {
    bossId,
    sessionId,
    item,
    observedSummary: {
      ...previous,
      ...current,
      bossId,
      sessionId,
      hasSession: false,
      isCompleted: true,
    },
  };
}

function shouldPollBossAutomationUnsettledReward(lastStarted, recentActivity = []) {
  return Boolean(getBossAutomationSessionLossRewardContext(
    lastStarted,
    {
      stateReliable: true,
      stateUnknown: false,
      hasSession: false,
      hasReward: false,
      rewardReady: false,
      rewardClaimed: false,
    },
    recentActivity,
  ));
}

function markBossAutomationLastStartedRewardSettled(activity) {
  if (!activity || activity.claimOk !== true || !bossAutomationRuntime.lastStarted) {
    return false;
  }
  const started = bossAutomationRuntime.lastStarted;
  const startedQueueItemId = String(started.item && started.item.queueItemId || "").trim();
  const activityQueueItemId = String(activity.item && activity.item.queueItemId || "").trim();
  const startedSessionId = pickString(
    started.settle && (started.settle.rewardSessionId || started.settle.sessionId),
    started.snapshot && started.snapshot.sessionId,
    null,
  );
  const activitySessionId = String(activity.sessionId || "").trim();
  if (!(
    startedQueueItemId && activityQueueItemId === startedQueueItemId
    || startedSessionId && activitySessionId === startedSessionId
  )) {
    return false;
  }
  started.rewardSettledAt = activity.at || new Date().toISOString();
  return true;
}

function buildBossAutomationClaimActivity(claimResponse, options = {}) {
  const response = summarizeBossAutomationResponse(claimResponse);
  const fallbackItem = options.item && typeof options.item === "object"
    ? options.item
    : null;
  const bossId = pickNumeric(
    fallbackItem && fallbackItem.bossId,
    options.bossId,
    response && response.bossId,
    response && response.rewards && response.rewards.bossId,
    null,
  );
  const item = findBossAutomationTrackedItem(bossId, fallbackItem)
    || (bossId !== null ? { bossId, label: `#${bossId}` } : null);
  const claimOk = options.claimOk === undefined
    ? bossClaimSucceeded(claimResponse)
    : Boolean(options.claimOk);

  return {
    at: options.at || new Date().toISOString(),
    type: "claim",
    status: claimOk ? "claimed" : "claim_error",
    item,
    reason: claimOk ? null : pickString(options.reason, response && response.message, null),
    sessionId: pickString(
      options.sessionId,
      response && response.sessionId,
      null,
    ),
    claimOk,
    rewards: response && response.rewards ? response.rewards : null,
  };
}

async function recordBossAutomationClaimActivity(claimResponse, options = {}) {
  const status = claimResponse?.data?.status ?? claimResponse?.data?.data?.status;
  // The pending list can change while a second window is claiming the reward.
  if (!options.claimOk && ["busy", "not_ready", "no_reward", "changed"].includes(status)) return null;
  const activity = buildBossAutomationClaimActivity(claimResponse, options);
  const queueItemId = String(activity.item && activity.item.queueItemId || "").trim();
  const sessionId = String(activity.sessionId || "").trim();
  const existingSuccess = (bossAutomationRuntime.recentActivity || []).find((candidate) => {
    if (!candidate || candidate.claimOk !== true) {
      return false;
    }
    const candidateQueueItemId = String(candidate.item && candidate.item.queueItemId || "").trim();
    const candidateSessionId = String(candidate.sessionId || "").trim();
    return Boolean(
      queueItemId && candidateQueueItemId === queueItemId
      || sessionId && candidateSessionId === sessionId,
    );
  }) || null;
  // A delayed retry can finish after another request has already claimed and
  // recorded the same reward. Never let that late failure overwrite a valid
  // claimed row, and never persist a second successful reward for one fight.
  if (existingSuccess) {
    if (activity.claimOk && activity.rewards && !existingSuccess.rewards) {
      const enrichedActivity = pushBossAutomationRecentActivity(activity);
      await appendBossAutomationEvent("boss_reward_activity", activity);
      clearMatchingBossRewardSettlementTask(
        enrichedActivity.item && enrichedActivity.item.bossId,
        sessionId || options.sessionId,
      );
      markBossAutomationLastStartedRewardSettled(enrichedActivity);
      return enrichedActivity;
    }
    clearMatchingBossRewardSettlementTask(
      existingSuccess.item && existingSuccess.item.bossId,
      sessionId || options.sessionId,
    );
    markBossAutomationLastStartedRewardSettled(existingSuccess);
    return existingSuccess;
  }
  const recordedActivity = pushBossAutomationRecentActivity(activity);
  await appendBossAutomationEvent("boss_reward_activity", activity);
  if (activity.claimOk) {
    clearMatchingBossRewardSettlementTask(
      activity.item && activity.item.bossId,
      options.sessionId,
    );
    markBossAutomationLastStartedRewardSettled(recordedActivity);
  }
  return recordedActivity;
}

async function recordBossClaimResultActivity(result, options = {}) {
  if (!result || typeof result !== "object") {
    return null;
  }
  if (result.rewardActivity) {
    return result.rewardActivity;
  }
  if (!result.claim || !result.claim.response) {
    return null;
  }

  const finalSummary = getBossAutomationSummaryFrom(result);
  const rewardBossId = pickNumeric(
    options.item && options.item.bossId,
    options.bossId,
    result.claim.rewards && result.claim.rewards.bossId,
    finalSummary && finalSummary.rewardBossId,
    finalSummary && finalSummary.bossId,
    null,
  );
  const recordActivity = typeof options.recordActivity === "function"
    ? options.recordActivity
    : recordBossAutomationClaimActivity;
  const activity = await recordActivity(result.claim.response, {
    at: options.at,
    claimOk: result.claim.ok,
    bossId: rewardBossId,
    item: findBossAutomationTrackedItem(rewardBossId, options.item),
    sessionId: options.sessionId,
    reason: result.claim.ok
      ? null
      : options.reason || getGameResponseMessage(result.claim.response),
  });
  result.rewardActivity = activity;
  return activity;
}

function shouldRunBossAutomationQueue(state) {
  return Boolean(
    state
    && state.autoStartNext
    && Array.isArray(state.queue)
    && state.queue.length > 0,
  );
}

function clearBossAutomationTimer() {
  if (bossAutomationRuntime.timerId) {
    clearInterval(bossAutomationRuntime.timerId);
  }
  bossAutomationRuntime.timerId = null;
}

function applyBossAutomationTimer(state) {
  clearBossAutomationTimer();

  if (!shouldRunBossAutomationQueue(state)) {
    clearBossAutomationFollowupTimer();
    return;
  }

  const intervalSec = clampBossAutomationIntervalSec(state.intervalSec);
  bossAutomationRuntime.timerId = setInterval(createBossTickCallback("interval"), intervalSec * 1000);
}

function createBossTickCallback(reason) {
  const { sessionPath, accountId } = bossAutomationRuntime;
  return () => {
    if (accountId !== bossAutomationRuntime.accountId || sessionPath !== bossAutomationRuntime.sessionPath) return;
    void runBossAutomationTick({ reason, expectedAccountId: accountId }, sessionPath)
      .catch((error) => logEvent("boss.automation.tick_error", { error }));
  };
}

function scheduleBossAutomationImmediateTick(reason = "state_update") {
  setTimeout(createBossTickCallback(reason), 0);
}

function assertBossAccount(accountId, expectedAccountId) {
  if (expectedAccountId != null && String(accountId) !== String(expectedAccountId)) {
    throw Object.assign(new Error("Аккаунт изменился. Обновите список боссов."), { code: "AUTH_SESSION_CHANGED" });
  }
}

// Account activation and queue edits must share a lock. Otherwise an older
// dashboard response can apply its combo rules to the new account's queue.
function ensureBossAutomationLoaded(sessionPath, expectedAccountId) {
  return runBossAutomationStateSerialized(() => ensureBossAutomationLoadedUnlocked(sessionPath, expectedAccountId));
}

async function ensureBossAutomationLoadedUnlocked(sessionPath, expectedAccountId) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  assertBossAccount(context.accountId, expectedAccountId);
  if (
    bossAutomationRuntime.initialized
    && bossAutomationRuntime.state
    && bossAutomationRuntime.accountId === context.accountId
    && bossAutomationRuntime.sessionPath === context.sessionPath
  ) {
    const normalized = normalizeBossAutomationState(bossAutomationRuntime.state);
    const previousQueue = Array.isArray(bossAutomationRuntime.state.queue)
      ? bossAutomationRuntime.state.queue
      : [];
    if (
      normalized.queueDate !== bossAutomationRuntime.state.queueDate
      || normalized.queue.length !== previousQueue.length
    ) {
      bossAutomationRuntime.state = normalized;
      applyBossAutomationTimer(normalized);
    }
    return bossAutomationRuntime.state;
  }

  clearBossAutomationTimer();
  clearBossAutomationFollowupTimer();
  for (const task of bossRewardSettlementTasks.values()) clearBossRewardSettlementTask(task);
  bossAutomationRuntime.pendingReward = null;
  bossAutomationRuntime.accountId = context.accountId;
  bossAutomationRuntime.sessionPath = context.sessionPath;
  bossAutomationRuntime.lastAction = null;
  bossAutomationRuntime.lastError = null;
  bossAutomationRuntime.snoozedUntil = null;
  bossAutomationRuntime.snoozeReason = null;
  bossAutomationRuntime.statePath = path.join(path.dirname(context.statePath), "boss-automation-latest.json");
  bossAutomationRuntime.eventsPath = path.join(path.dirname(context.statePath), "boss-automation-events-latest.json");
  bossAutomationRuntime.events = [];
  bossAutomationRuntime.recentActivity = [];
  bossAutomationRuntime.lastStarted = null;
  const state = await loadBossAutomationState({ statePath: bossAutomationRuntime.statePath });
  bossAutomationRuntime.state = state;
  bossAutomationRuntime.initialized = true;
  applyBossAutomationTimer(state);
  return state;
}

function buildBossAutomationStartPayload(item, options = {}) {
  const payload = {
    bossId: Number(item.bossId),
  };
  const mode = item && item.mode;

  if (mode) {
    payload.mode = mode;
  }
  if (item.comboMode && item.skipCombo !== true) {
    payload.comboMode = item.comboMode;
  }
  if (options.autoBuyKeysIfProfitable !== undefined) {
    payload.autoBuyKeysIfProfitable = toBool(options.autoBuyKeysIfProfitable, false);
  }

  return payload;
}

function isSoloBossAutomationMode(mode) {
  return String(mode || "").trim().toLowerCase() === "odin";
}

function isBossAutomationSkippableError(error) {
  const message = getErrorMessage(error);
  if (!message.includes("cannot be started with the current filters")) {
    return false;
  }

  const reasonMatch = message.match(/current filters:\s*([a-z_]+)/i);
  const reason = reasonMatch ? reasonMatch[1] : "";
  return [
    "arrival_not_open",
    "mode_unavailable",
    "no_matching_mode",
    "daily_limit_reached",
  ].includes(reason);
}

function getBossAutomationStartConfirmation(item, startResult) {
  const itemBossId = Number(item && item.bossId || 0);
  const summary = startResult && startResult.snapshot && startResult.snapshot.summary
    ? startResult.snapshot.summary
    : {};
  const plan = startResult && startResult.plan ? startResult.plan : {};
  const response = startResult && startResult.response ? startResult.response : null;
  const activeBossId = Number(summary.bossId || 0);
  const rewardBossId = Number(summary.rewardBossId || 0);
  const planBossId = Number(
    plan.payload && plan.payload.bossId
      ? plan.payload.bossId
      : plan.selectedBoss && plan.selectedBoss.id
        ? plan.selectedBoss.id
        : plan.activeSession && plan.activeSession.session && plan.activeSession.session.bossId
          ? plan.activeSession.session.bossId
          : 0,
  );
  const responseSuccess = isSuccessfulGameResponse(response);
  const reused = Boolean(startResult && startResult.reused);
  const snapshotHasActiveSession = Boolean(
    summary.hasSession === true
    || (
      summary.hasSession !== false
      && summary.isCompleted !== true
      && summary.sessionId
    )
    || (
      summary.hasSession !== false
      && summary.isCompleted !== true
      &&
      summary.currentHp !== null
      && summary.currentHp !== undefined
      && Number.isFinite(Number(summary.currentHp))
      && Number(summary.currentHp) > 0
    ),
  );

  if (itemBossId > 0 && reused && planBossId === itemBossId) {
    return {
      started: false,
      reason: "active_session_reused",
      activeBossId,
      rewardBossId,
      planBossId,
      responseSuccess,
      reused,
    };
  }

  if (itemBossId > 0 && activeBossId === itemBossId && snapshotHasActiveSession) {
    return {
      started: true,
      reason: "snapshot_active_session",
      activeBossId,
      rewardBossId,
      planBossId,
      responseSuccess,
      reused,
    };
  }

  if (itemBossId > 0 && responseSuccess && (planBossId === 0 || planBossId === itemBossId)) {
    return {
      started: true,
      reason: "start_response_success",
      activeBossId,
      rewardBossId,
      planBossId,
      responseSuccess,
      reused,
    };
  }

  if (itemBossId > 0 && responseSuccess && rewardBossId === itemBossId) {
    return {
      started: true,
      reason: "reward_after_start",
      activeBossId,
      rewardBossId,
      planBossId,
      responseSuccess,
      reused,
    };
  }

  return {
    started: false,
    reason: responseSuccess ? "start_response_success_boss_mismatch" : "start_not_confirmed",
    activeBossId,
    rewardBossId,
    planBossId,
    responseSuccess,
    reused,
  };
}

async function reconcileBossAutomationStartConfirmation(item, startResult, options = {}) {
  let currentResult = startResult;
  let confirmation = getBossAutomationStartConfirmation(item, currentResult);
  const loadSnapshot = typeof options.loadSnapshot === "function"
    ? options.loadSnapshot
    : null;
  const wait = typeof options.wait === "function" ? options.wait : sleep;
  const retryDelayMs = Math.max(
    0,
    Number(options.retryDelayMs ?? BOSS_AUTOMATION_START_CONFIRM_RETRY_MS) || 0,
  );
  const planAction = currentResult && currentResult.plan ? currentResult.plan.action : null;

  if (
    confirmation.started
    || confirmation.reused
    || !loadSnapshot
    || !currentResult
    || currentResult.dryRun
    || planAction !== "start-attack"
  ) {
    return {
      startResult: currentResult,
      confirmation,
      retried: false,
      retryError: null,
    };
  }

  if (retryDelayMs > 0) {
    await wait(retryDelayMs);
  }

  try {
    const snapshot = await loadSnapshot(Number(item && item.bossId || 0) || null);
    currentResult = {
      ...currentResult,
      snapshot,
    };
    confirmation = getBossAutomationStartConfirmation(item, currentResult);
    return {
      startResult: currentResult,
      confirmation,
      retried: true,
      retryError: null,
    };
  } catch (error) {
    return {
      startResult: currentResult,
      confirmation,
      retried: true,
      retryError: getErrorMessage(error),
    };
  }
}

async function claimPendingBossReward(client, options) {
  const snapshot = await client.bosses.bootstrap({ rateLimitRetries: 0 });
  if (!isSuccessfulGameResponse(snapshot)) throw new Error("Не удалось проверить награду за бой. Обновите состояние.");
  const data = snapshot.data?.data || snapshot.data;
  const reward = displayBossReward(data);
  if (!reward) throw new Error("Награда уже получена или недоступна.");
  if (!reward.ready) throw new Error("Игра ещё начисляет награду.");
  if (!reward.key || reward.key !== options.claimKey) throw new Error("Награда изменилась. Обновите состояние боя.");
  if (options.dryRun === true) return { dryRun: true, reward };
  const response = await client.bosses.claim(undefined, { expectedKey: reward.key });
  if (!bossClaimSucceeded(response)) {
    const status = response?.data?.status || response?.data?.data?.status;
    if (status === "not_ready") throw new Error("Игра ещё начисляет награду.");
    if (status === "no_reward") throw new Error("Награда уже получена или недоступна.");
    throw new Error(getGameResponseMessage(response) || "Игра не подтвердила получение награды.");
  }
  const rewards = summarizeBossClaimRewards(response) || summarizeBossClaimRewards(data.reward);
  // Only the activity recorder needs the fight ID. Neither raw game responses
  // nor participant profiles belong in the UI result.
  const sessionId = data.reward?.sessionId || response.data?.rewards?.sessionId || null;
  return { reward, rewards, sessionId, response };
}

async function claimBossReward(options = {}, sessionPath) {
  return runBossAutomationSerialized(() => withContext(sessionPath, async ({ client, selfUserId }) => {
    if (!selfUserId || !options.expectedAccountId) throw new Error("Обновите аккаунт и список наград.");
    assertBossAccount(selfUserId, options.expectedAccountId);
    await ensureBossAutomationLoaded(sessionPath, selfUserId);
    const result = await claimPendingBossReward(client, options);
    if (result.dryRun) return result;
    const { reward, rewards, sessionId, response } = result;
    const bossId = reward.bossId || rewards?.bossId;
    if (String(bossAutomationRuntime.accountId) === String(selfUserId) && bossId) {
      const match = sessionId && bossAutomationRuntime.recentActivity?.find(entry =>
        entry.sessionId === sessionId && Number(entry.item?.bossId) === Number(bossId));
      const item = match?.item || { bossId, mode: reward.mode, label: reward.title || "#" + bossId,
        queueItemId: "manual-reward-" + reward.key };
      await recordBossAutomationClaimActivity(response, { claimOk: true, bossId, item, sessionId });
    }
    headerExtrasCache.delete(String(selfUserId));
    return { selfUserId, claimed: true, bossId, title: reward.title, mode: reward.mode, rewards };
  }));
}

async function claimBossRewardForAutomation(sessionPath, trigger = "automation") {
  await appendBossAutomationEvent("reward_claim_begin", { trigger });
  const result = await withContext(sessionPath, async ({ client }) => {
    const response = await client.bosses.claim();
    const snapshot = await loadBossRuntimeSnapshot(client, null);
    return {
      ok: bossClaimSucceeded(response),
      response,
      snapshot,
    };
  });
  await appendBossAutomationEvent("reward_claim_result", {
    trigger,
    ok: result.ok,
    response: summarizeBossAutomationResponse(result.response),
    snapshot: result.snapshot && result.snapshot.summary ? result.snapshot.summary : null,
  });
  return result;
}

async function recordBossComboRunOutcome(startedItem, result, details = {}) {
  const hitTypes = startedItem?.skipCombo === true ? [] : normalizeBossAutomationHitTypes(startedItem && startedItem.hitTypes);
  if (hitTypes.length === 0) {
    return null;
  }

  const combo = summarizeBossComboRun(result, hitTypes.length);
  const completed = combo.completed;
  const record = {
    item: summarizeBossAutomationItem(startedItem),
    startedAt: details.startedAt ?? null,
    finishedAt: details.finishedAt ?? new Date().toISOString(),
    elapsedMs: normalizeElapsedMs(details.elapsedMs),
    totalElapsedMs: normalizeElapsedMs(details.totalElapsedMs),
    ...combo,
    reason: completed ? null : details.reason || combo.reason,
  };
  const suffix = completed ? "completed" : "incomplete";
  await appendBossAutomationEvent(`combo_${suffix}`, record);
  await logEvent(`boss.combo.${suffix}`, record);
  return record;
}

function getBossNeedleFinisherDecision(options = {}, summary = {}, vpiDamage = null) {
  const hitTypes = normalizeBossAutomationHitTypes(options.hitTypes ?? options.types);
  const comboMode = String(options.comboMode || "").trim();
  const bossId = asPositiveInt(summary.bossId, null);
  const expectedBossId = asPositiveInt(options.bossId, null);
  const maxHp = pickNumeric(summary.maxHp, summary.hpTotal, summary.currentHp);
  const currentHp = pickNumeric(summary.currentHp, summary.hpCurrent);

  if (!toBool(options.finishWithNeedle, false)) {
    return { eligible: false, useNeedle: false, blockWeapons: false, reason: "needle_finisher_disabled" };
  }
  if (!comboMode || hitTypes.length === 0) {
    return { eligible: false, useNeedle: false, blockWeapons: false, reason: "combo_not_configured" };
  }
  if (
    !summary
    || summary.stateUnknown === true
    || summary.stateReliable === false
  ) {
    return { eligible: true, useNeedle: false, blockWeapons: true, reason: "fight_state_unknown" };
  }
  if (
    summary.hasSession !== true
    || summary.isCompleted === true
    || currentHp === null
    || currentHp <= 0
  ) {
    return {
      eligible: true,
      useNeedle: false,
      blockWeapons: false,
      reason: "fight_already_finished",
      bossId: bossId || expectedBossId,
      maxHp,
      currentHp,
    };
  }
  if (expectedBossId && bossId && expectedBossId !== bossId) {
    return {
      eligible: true,
      useNeedle: false,
      blockWeapons: true,
      reason: "active_boss_changed",
    };
  }
  if (!vpiDamage) {
    return {
      eligible: true,
      useNeedle: false,
      blockWeapons: false,
      reason: "vpi_unchecked",
      bossId: bossId || expectedBossId,
      maxHp,
      currentHp,
    };
  }
  if (vpiDamage.active !== true) {
    return {
      eligible: true,
      useNeedle: false,
      blockWeapons: false,
      reason: "no_common_fund",
      bossId: bossId || expectedBossId,
      maxHp,
      currentHp,
      damageLeft: 0,
    };
  }

  const damageLeft = Math.max(0, asNumber(vpiDamage.damageLeft, 0));
  if (damageLeft <= 0) {
    return {
      eligible: true,
      useNeedle: false,
      blockWeapons: false,
      reason: "needle_damage_exhausted",
      bossId: bossId || expectedBossId,
      maxHp,
      currentHp,
      damageLeft: 0,
    };
  }

  return {
    eligible: true,
    useNeedle: true,
    blockWeapons: true,
    reason: "needle_available",
    bossId: bossId || expectedBossId,
    maxHp,
    currentHp,
    damageLeft,
    amount: Math.min(damageLeft, currentHp),
  };
}

function summarizeBossNeedleFinisher(result) {
  if (!result || typeof result !== "object") {
    return null;
  }
  return {
    eligible: result.eligible === true,
    attempted: result.attempted === true,
    ok: result.ok === true,
    blockWeapons: result.blockWeapons === true,
    reason: result.reason || null,
    error: result.error || null,
    bossId: result.bossId ?? null,
    maxHp: result.maxHp ?? null,
    currentHp: result.currentHp ?? null,
    damageLeftBefore: result.damageLeftBefore ?? null,
    requestedAmount: result.requestedAmount ?? null,
    actualSpent: result.actualSpent ?? null,
    damageLeftAfter: result.damageLeftAfter ?? null,
  };
}

async function executeBossNeedleFinisher(client, requestOptions, options = {}) {
  const loadSnapshot = typeof options.loadSnapshot === "function"
    ? options.loadSnapshot
    : (bossId) => loadBossRuntimeSnapshotLite(client, bossId);
  const initialSnapshot = options.initialSnapshot
    || await loadSnapshot(asPositiveInt(requestOptions && requestOptions.bossId, null));
  const summary = initialSnapshot && initialSnapshot.summary ? initialSnapshot.summary : {};
  const unchecked = getBossNeedleFinisherDecision(requestOptions, summary);
  if (!unchecked.eligible) {
    return {
      ...unchecked,
      attempted: false,
      ok: true,
      blockWeapons: false,
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }
  if (unchecked.reason === "fight_already_finished") {
    return {
      ...unchecked,
      attempted: false,
      ok: true,
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }
  if (unchecked.blockWeapons) {
    return {
      ...unchecked,
      attempted: false,
      ok: false,
      error: "Не удалось подтвердить активный бой перед добитием Иглой.",
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }

  const damageResponse = await client.vpi.damageLeft();
  const vpiDamage = normalizeVpiDamageLeft(damageResponse);
  if (!vpiDamage) {
    return {
      ...unchecked,
      attempted: false,
      ok: false,
      blockWeapons: true,
      reason: "needle_state_unavailable",
      error: "Не удалось проверить остаток урона Иглы.",
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }

  const decision = getBossNeedleFinisherDecision(requestOptions, summary, vpiDamage);
  if (!decision.useNeedle) {
    return {
      ...decision,
      attempted: false,
      ok: true,
      blockWeapons: false,
      damageLeftBefore: decision.damageLeft ?? 0,
      damageLeftAfter: decision.damageLeft ?? 0,
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }

  const response = await client.vpi.spendDamage({
    bossId: decision.bossId,
    amount: decision.amount,
    Amount: decision.amount,
  }, {
    rateLimitRetries: 1,
  });
  if (!isSuccessfulGameResponse(response)) {
    const rateLimited = isBossRateLimitedResponse(response);
    const reason = getGameResponseMessage(response) || (
      response && response.status ? `HTTP ${response.status}` : "неизвестная ошибка"
    );
    return {
      ...decision,
      attempted: true,
      ok: false,
      blockWeapons: true,
      reason: rateLimited ? "needle_rate_limited" : "needle_request_failed",
      error: rateLimited
        ? "Игла временно ограничен по частоте запросов. Комбо уже выполнено; своё оружие не расходуем."
        : `Игла недоступен: ${reason}.`,
      damageLeftBefore: decision.damageLeft,
      damageLeftAfter: decision.damageLeft,
      requestedAmount: decision.amount,
      actualSpent: 0,
      initialSnapshot,
      finalSnapshot: initialSnapshot,
    };
  }

  const responseData = getGamePayload(response) || {};
  const actualSpent = Math.max(
    0,
    asNumber(responseData.actualSpent ?? responseData.ActualSpent, decision.amount),
  );
  const [finalSnapshot, finalDamageResponse] = await Promise.all([
    loadSnapshot(decision.bossId),
    client.vpi.damageLeft(),
  ]);
  const finalDamage = normalizeVpiDamageLeft(finalDamageResponse);
  const finalSummary = finalSnapshot && finalSnapshot.summary ? finalSnapshot.summary : {};
  const fightFinished = isBossAutomationSummaryFinished(finalSummary)
    || finalSummary.hasSession === false;
  const damageLeftAfter = finalDamage && finalDamage.active
    ? finalDamage.damageLeft
    : finalDamage && finalDamage.active === false
      ? 0
      : null;

  return {
    ...decision,
    attempted: true,
    ok: true,
    blockWeapons: !fightFinished && damageLeftAfter !== 0,
    reason: fightFinished
      ? "needle_finished_fight"
      : damageLeftAfter === 0
        ? "needle_exhausted"
        : "needle_still_available",
    error: null,
    damageLeftBefore: decision.damageLeft,
    damageLeftAfter,
    requestedAmount: decision.amount,
    actualSpent,
    initialSnapshot,
    finalSnapshot,
  };
}

function shouldUseWeaponsAfterBossNeedleFinisher(needleFinisher) {
  if (!needleFinisher || needleFinisher.eligible !== true) {
    return true;
  }
  return [
    "no_common_fund",
    "needle_damage_exhausted",
    "needle_exhausted",
  ].includes(needleFinisher.reason);
}

function shouldRunZarubaDamageFallback(startedItem, hitTypes, liveTaskResult) {
  return Boolean(
    startedItem
    && String(startedItem.origin || "").includes("zaruba")
    && startedItem.zarubaObjective === "damage"
    && String(startedItem.comboMode || "").trim()
    && Array.isArray(hitTypes)
    && hitTypes.length > 0
    && liveTaskResult
    && liveTaskResult.checked === true
    && liveTaskResult.task
    && liveTaskResult.task.completed !== true
  );
}

async function buildLiveZarubaDamageWeaponPlan(client, task) {
  const remaining = Math.max(
    0,
    Number(task && task.requiredAmount || 0) - Number(task && task.currentAmount || 0),
  );
  const bootstrap = client.bosses && typeof client.bosses.bootstrap === "function"
    ? await client.bosses.bootstrap()
    : null;
  return selectZarubaDamageWeapon(normalizeZarubaWeaponStats(bootstrap), remaining);
}

function isQueuedZarubaDamageTask(item) {
  return Boolean(
    item
    && String(item.origin || "").includes("zaruba")
    && item.zarubaObjective === "damage"
  );
}

async function clearQueuedZarubaDamageTasks(sessionPath, expectedAccountId) {
  const current = await ensureBossAutomationLoaded(sessionPath, expectedAccountId);
  const queued = normalizeBossAutomationQueue(current.queue).filter(isQueuedZarubaDamageTask);
  if (queued.length === 0) {
    return { saved: current, removed: 0 };
  }
  const operations = queued.map((item) => {
    if (!String(item.origin || "").includes("manual")) {
      return { type: "remove", item };
    }
    const restored = { ...item, origin: "manual" };
    for (const key of [
      "serverTaskId",
      "taskLabel",
      "strategy",
      "objective",
      "zarubaObjective",
      "taskRequiredAmount",
      "taskCurrentAmount",
      "plannedDamage",
    ]) {
      delete restored[key];
    }
    if (!String(restored.comboMode || "").trim()) {
      restored.hitTypes = [];
    }
    return { type: "replace", from: item, item: restored };
  });
  const mutation = await applyAndSaveBossAutomationQueueOperations(operations, sessionPath, expectedAccountId);
  return { saved: mutation.saved, removed: queued.length };
}

function mergeZarubaDamageFallbackResult(primaryResult, fallbackResult) {
  const primary = primaryResult && typeof primaryResult === "object" ? primaryResult : {};
  const fallback = fallbackResult && typeof fallbackResult === "object" ? fallbackResult : {};
  return {
    ...primary,
    ...(fallback.finalSnapshot ? { finalSnapshot: fallback.finalSnapshot } : {}),
    ...(fallback.claim ? { claim: fallback.claim } : {}),
    ...(fallback.rewardActivity ? { rewardActivity: fallback.rewardActivity } : {}),
    ...(Array.isArray(primary.cycles) || Array.isArray(fallback.cycles)
      ? { cycles: [...(primary.cycles || []), ...(fallback.cycles || [])] }
      : {}),
    ...(Array.isArray(primary.hits) || Array.isArray(fallback.hits)
      ? { hits: [...(primary.hits || []), ...(fallback.hits || [])] }
      : {}),
    zarubaDamageFallback: {
      attempted: true,
      ok: true,
      type: null,
    },
  };
}

async function runBossAutomationAutoHit(startedItem, options = {}, sessionPath) {
  if (
    startedItem
    && startedItem.serverTaskId
    && String(startedItem.origin || "").includes("zaruba")
  ) {
    const userOwnedQueueItem = String(startedItem.origin || "").includes("manual");
    let live = { checked: false, task: null };
    try {
      live = await withContext(sessionPath, async ({ client }) => (
        loadLiveZarubaTaskWithClient(client, startedItem.serverTaskId)
      ));
    } catch (_error) {
      live = { checked: false, task: null };
    }
    if (!live.checked && !userOwnedQueueItem) {
      return {
        attempted: false,
        result: null,
        error: "Не удалось сверить прогресс задания Зарубы перед ударом.",
        reason: "zaruba_state_unavailable",
      };
    }
    if ((!live.task || live.task.completed) && !userOwnedQueueItem) {
      return {
        attempted: false,
        result: null,
        error: null,
        reason: live.task ? "zaruba_task_completed" : "zaruba_task_expired",
      };
    }
  }
  let hitTypes = startedItem?.skipCombo === true
    ? []
    : normalizeBossAutomationHitTypes(startedItem && startedItem.hitTypes);
  if (startedItem?.origin === "zaruba" && startedItem.zarubaObjective === "damage"
    && !startedItem.comboMode && startedItem.skipCombo !== true) {
    const features = await getProPrisonFeatures(sessionPath);
    const prepared = await withContext(sessionPath, async ({ client }) => {
      const live = await loadLiveZarubaTaskWithClient(client, startedItem.serverTaskId);
      if (!live.checked || !live.task || live.task.completed) return { ok: false, reason: "zaruba_state_unavailable" };
      return prepareZarubaDamageWeapons(client, live.task, {
        allowPurchase: true, reserveRubles: features.reserveRubles,
        maxWeaponValue: startedItem.zarubaMaxWeaponValue,
      });
    });
    if (!prepared.ok) return { attempted: false, result: null, error: null, reason: prepared.reason };
    hitTypes = normalizeBossAutomationHitTypes(prepared.hitTypes);
  }
  const soloMode = isSoloBossAutomationMode(startedItem && startedItem.mode);
  if (soloMode && startedItem && startedItem.autoKillSolo === false && hitTypes.length === 0) {
    await appendBossAutomationEvent("auto_hit_skipped", {
      item: summarizeBossAutomationItem(startedItem),
      reason: "solo_auto_kill_disabled",
    });
    return {
      attempted: false,
      result: null,
      error: null,
      reason: "solo_auto_kill_disabled",
    };
  }
  if (hitTypes.length === 0 && !soloMode) {
    return {
      attempted: false,
      result: null,
      error: null,
    };
  }

  const delayMs = asNonNegativeInt(
    options.hitDelayMs !== undefined ? options.hitDelayMs : options.delayMs,
    0,
  ) ?? 0;
  await appendBossAutomationEvent("auto_hit_begin", {
    item: summarizeBossAutomationItem(startedItem),
    hitTypes: hitTypes.length > 0 ? hitTypes : null,
    autoSolo: soloMode && hitTypes.length === 0,
    delayMs,
  });

  const comboStartedAtMs = Date.now();
  const comboStartedAt = new Date(comboStartedAtMs).toISOString();
  try {
    const request = {
      expectedAccountId: options.expectedAccountId,
      bossId: startedItem.bossId,
      mode: startedItem.mode || undefined,
      comboMode: startedItem.skipCombo === true ? undefined : startedItem.comboMode || undefined,
      autoKillSolo: startedItem.autoKillSolo !== false,
      finishWithNeedle: startedItem.skipCombo !== true && startedItem.autoKillSolo !== false && startedItem.finishWithNeedle === true,
      delayMs,
      claimWhenReady: true,
      continueOnError: true,
      autoRestoreMeleeCooldown: true,
      autoBuyMissingWeapons: !(
        String(startedItem && startedItem.origin || "").includes("zaruba")
        && startedItem.zarubaObjective === "damage"
      ),
      forceNew: false,
      requireActiveSession: true,
      rewardActivityItem: startedItem,
    };
    if (hitTypes.length > 0) {
      request.types = hitTypes.join(",");
    }

    let result = await hitBoss(request, sessionPath);
    if (
      String(startedItem && startedItem.origin || "").includes("zaruba")
      && startedItem.zarubaObjective === "damage"
      && String(startedItem.comboMode || "").trim()
    ) {
      let liveAfterCombo = { checked: false, task: null };
      try {
        liveAfterCombo = await withContext(sessionPath, async ({ client }) => (
          loadLiveZarubaTaskWithClient(client, startedItem.serverTaskId)
        ));
      } catch (_error) {
        liveAfterCombo = { checked: false, task: null };
      }
      if ((!soloMode || startedItem.autoKillSolo !== false)
        && shouldRunZarubaDamageFallback(startedItem, hitTypes, liveAfterCombo)) {
        try {
          const fallbackPlan = await withContext(sessionPath, async ({ client }) => (
            buildLiveZarubaDamageWeaponPlan(client, liveAfterCombo.task)
          ));
          if (!fallbackPlan.sufficient) {
            result = {
              ...(result && typeof result === "object" ? result : {}),
              zarubaDamageFallback: {
                attempted: false,
                ok: false,
                type: null,
                reason: fallbackPlan.reason,
                error: `Нечем нанести оставшиеся ${fallbackPlan.requiredDamage} урона по заданию Зарубы.`,
              },
            };
          } else {
            const fallbackResult = await hitBoss({
              expectedAccountId: options.expectedAccountId,
              bossId: startedItem.bossId,
              mode: startedItem.mode || undefined,
              types: fallbackPlan.hitTypes.join(","),
              finishWithNeedle: false,
              delayMs,
              claimWhenReady: true,
              continueOnError: true,
              autoRestoreMeleeCooldown: true,
              autoBuyMissingWeapons: false,
              forceNew: false,
              requireActiveSession: true,
              rewardActivityItem: startedItem,
            }, sessionPath);
            result = mergeZarubaDamageFallbackResult(result, fallbackResult);
            result.zarubaDamageFallback.type = fallbackPlan.hitTypes.length === 1
              ? fallbackPlan.hitTypes[0]
              : fallbackPlan.hitTypes.join(",");
            result.zarubaDamageFallback.types = fallbackPlan.hitTypes;
            result.zarubaDamageFallback.damage = fallbackPlan.plannedDamage;
            result.zarubaDamageFallback.priceRubles = fallbackPlan.priceRubles;
          }
        } catch (fallbackError) {
          result = {
            ...(result && typeof result === "object" ? result : {}),
            zarubaDamageFallback: {
              attempted: true,
              ok: false,
              type: null,
              error: getErrorMessage(fallbackError),
            },
          };
        }
      }
    }
    const finishedAtMs = Date.now();
    const totalElapsedMs = normalizeElapsedMs(finishedAtMs - comboStartedAtMs) ?? 0;
    const executionElapsedMs = normalizeElapsedMs(result && result.elapsedMs);
    const comboElapsedMs = resolveBossComboElapsedMs(result)
      ?? executionElapsedMs
      ?? totalElapsedMs;
    if (result && typeof result === "object") {
      result.elapsedMs = totalElapsedMs;
      result.timing = {
        ...(result.timing && typeof result.timing === "object" ? result.timing : {}),
        automationStartedAt: comboStartedAt,
        automationFinishedAt: new Date(finishedAtMs).toISOString(),
        automationElapsedMs: totalElapsedMs,
        executionElapsedMs,
      };
    }
    const finishedAt = new Date(finishedAtMs).toISOString();
    await appendBossAutomationEvent("auto_hit_result", {
      item: summarizeBossAutomationItem(startedItem),
      startedAt: comboStartedAt,
      finishedAt,
      elapsedMs: comboElapsedMs,
      totalElapsedMs,
      result: summarizeBossAutomationHitResult(result),
    });
    if (result && result.claim && result.claim.response && !result.rewardActivity) {
      await recordBossClaimResultActivity(result, {
        at: finishedAt,
        bossId: startedItem && startedItem.bossId,
        item: startedItem,
      });
    }
    await recordBossComboRunOutcome(startedItem, result, {
      startedAt: comboStartedAt,
      finishedAt,
      elapsedMs: comboElapsedMs,
      totalElapsedMs,
    });
    return {
      attempted: true,
      result,
      error: null,
      elapsedMs: totalElapsedMs,
      comboElapsedMs,
      totalElapsedMs,
    };
  } catch (error) {
    const reason = getErrorMessage(error);
    const elapsedMs = normalizeElapsedMs(Date.now() - comboStartedAtMs) ?? 0;
    await appendBossAutomationEvent("auto_hit_error", {
      item: summarizeBossAutomationItem(startedItem),
      startedAt: comboStartedAt,
      finishedAt: new Date().toISOString(),
      elapsedMs,
      reason,
    });
    await recordBossComboRunOutcome(startedItem, null, {
      startedAt: comboStartedAt,
      elapsedMs,
      reason: "auto_hit_error",
    });
    return {
      attempted: true,
      result: null,
      error: reason,
      elapsedMs,
    };
  }
}

function getBossAutomationSummaryFrom(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  if (value.summary && typeof value.summary === "object") {
    return value.summary;
  }
  if (value.snapshot && value.snapshot.summary && typeof value.snapshot.summary === "object") {
    return value.snapshot.summary;
  }
  if (value.finalSnapshot && value.finalSnapshot.summary && typeof value.finalSnapshot.summary === "object") {
    return value.finalSnapshot.summary;
  }
  return null;
}

function isBossAutomationSummaryFinished(summary) {
  if (!summary || typeof summary !== "object") {
    return false;
  }
  return Boolean(
    summary.isCompleted === true
    || summary.rewardReady === true
    || summary.hasReward === true
    || (
      summary.currentHp !== null
      && summary.currentHp !== undefined
      && Number(summary.currentHp) <= 0
    ),
  );
}

function getBossAutomationRunStatus(settle = {}, autoHit = {}) {
  const summary = getBossAutomationSummaryFrom(settle.snapshot)
    || getBossAutomationSummaryFrom(autoHit.result)
    || null;
  const claimOk = Boolean(
    settle.claim && settle.claim.ok
    || autoHit.result && autoHit.result.claim && autoHit.result.claim.ok
    || summary && summary.rewardClaimed === true
  );

  if (autoHit.error) {
    return "hit_error";
  }
  if (claimOk) {
    return "claimed";
  }
  if (isBossAutomationSummaryFinished(summary)) {
    return "finished";
  }
  if (summary && summary.hasSession) {
    return "active";
  }
  if (autoHit.attempted) {
    return "hit_done";
  }
  return "started";
}

function shouldBossAutomationChainAfterSettle(settle = {}, queue = [], chainDepth = 0, autoStartNext = true) {
  if (!autoStartNext || !Array.isArray(queue) || queue.length === 0) {
    return false;
  }
  if (Number(chainDepth || 0) >= BOSS_AUTOMATION_MAX_CHAIN_STARTS) {
    return false;
  }
  const summary = getBossAutomationSummaryFrom(settle.snapshot);
  if (!summary || summary.stateUnknown) {
    return false;
  }
  return Boolean(
    summary.hasSession === false
    && summary.hasReward !== true
    && summary.rewardReady !== true
  );
}

async function settleBossAutomationStartedItem(startedItem, autoHit, startResult, sessionPath) {
  let snapshot = autoHit && autoHit.result && autoHit.result.finalSnapshot
    ? autoHit.result.finalSnapshot
    : startResult && startResult.snapshot
      ? startResult.snapshot
      : null;
  let summary = getBossAutomationSummaryFrom(snapshot);
  const completionObserved = Boolean(
    autoHit && autoHit.result && autoHit.result.rewardSettlement
      && autoHit.result.rewardSettlement.completionObserved
  ) || isBossAutomationSummaryFinished(summary) || Boolean(
    autoHit && autoHit.attempted
      && summary
      && summary.stateUnknown !== true
      && summary.hasSession === false,
  );
  let rewardClaimed = Boolean(
    autoHit && autoHit.result && autoHit.result.claim && autoHit.result.claim.ok
  ) || Boolean(summary && summary.rewardClaimed);

  // A successful claim made by the hit runner is authoritative. Its final snapshot is
  // deliberately captured before the claim to keep the foreground path fast, so clear
  // those stale reward flags locally instead of issuing the same claim a second time.
  if (rewardClaimed && snapshot && summary) {
    snapshot = {
      ...snapshot,
      summary: {
        ...summary,
        stateReliable: true,
        stateUnknown: false,
        unknownReason: null,
        hasSession: false,
        hasReward: false,
        rewardReady: false,
        rewardClaimed: true,
        rewardStatus: "claimed",
      },
    };
    summary = snapshot.summary;
  }

  if (
    !summary
    || (
      summary.stateUnknown
      && summary.unknownReason !== "reward_settlement_pending"
    )
    || (
      summary.hasSession === true
      && !(autoHit && autoHit.attempted)
    )
  ) {
    await sleep(BOSS_AUTOMATION_AFTER_START_POLL_MS);
    snapshot = await withContext(sessionPath, async ({ client }) => (
      loadBossRuntimeSnapshot(client, startedItem && startedItem.bossId ? startedItem.bossId : null)
    ));
    summary = getBossAutomationSummaryFrom(snapshot);
  }

  let claim = null;
  let backgroundSettlement = autoHit && autoHit.result && autoHit.result.rewardSettlement
    ? autoHit.result.rewardSettlement.background || null
    : null;
  if (!rewardClaimed && summary && summary.rewardStatus !== "not_ready" && (summary.hasReward || summary.rewardReady)) {
    claim = await claimBossRewardForAutomation(sessionPath, "started_item_settle");
    if (claim && claim.response) {
      await recordBossAutomationClaimActivity(claim.response, {
        claimOk: claim.ok,
        bossId: startedItem && startedItem.bossId,
        item: startedItem,
        sessionId: summary && (summary.rewardSessionId || summary.sessionId),
        reason: claim.ok ? null : getGameResponseMessage(claim.response),
      });
    }
    snapshot = claim.snapshot || snapshot;
    summary = getBossAutomationSummaryFrom(snapshot) || summary;
    rewardClaimed = rewardClaimed || Boolean(claim && claim.ok);
  }

  if (
    rewardClaimed
    && !(autoHit && autoHit.result && autoHit.result.claim && autoHit.result.claim.ok)
    && !(claim && claim.response)
  ) {
    await recordBossAutomationClaimActivity({
      ok: true,
      status: 200,
      data: {
        success: true,
        bossId: startedItem && startedItem.bossId,
        sessionId: summary && (summary.rewardSessionId || summary.sessionId),
      },
    }, {
      claimOk: true,
      bossId: startedItem && startedItem.bossId,
      item: startedItem,
      sessionId: summary && (summary.rewardSessionId || summary.sessionId),
    });
  }

  if (
    completionObserved
    && !rewardClaimed
    && summary
    && summary.hasSession === false
    && summary.hasReward !== true
    && summary.rewardReady !== true
  ) {
    const observedSummary = summary;
    snapshot = markBossRewardSettlementPending(
      snapshot,
      startedItem && startedItem.bossId ? startedItem.bossId : null,
      observedSummary,
    );
    summary = getBossAutomationSummaryFrom(snapshot);
    backgroundSettlement = await withContext(sessionPath, async ({ client }) => (
      scheduleBossRewardSettlement(
        client,
        startedItem && startedItem.bossId ? startedItem.bossId : null,
        snapshot,
        {
          observedSummary,
          item: startedItem,
        },
      )
    ));
  }

  return {
    snapshot,
    summary,
    claim,
    backgroundSettlement,
  };
}

function pauseForProcessingReward(summary, state) {
  bossAutomationRuntime.lastError = null;
  bossAutomationRuntime.lastAction = { type: "noop", reason: "reward_pending", at: new Date().toISOString() };
  if (state.enabled && state.autoStartNext) {
    scheduleBossAutomationFollowupTick("reward_pending", Math.min(30000, summary.rewardRetryAfterMs || 2500));
  }
  return { ok: true, started: false, reason: "reward_pending", automation: buildBossAutomationView(state) };
}

async function startNextBossFromAutomationQueueInternal(options = {}, sessionPath) {
  let automationState = await ensureBossAutomationLoaded(sessionPath, options.expectedAccountId);
  const expectedAccountId = bossAutomationRuntime.accountId;
  options = { ...options, expectedAccountId };
  let queue = normalizeBossAutomationQueue(automationState.queue);
  const skipped = [];
  const autoBuyKeysIfProfitable = toBool(options.autoBuyKeysIfProfitable, false);
  const chainDepth = Math.max(0, Number(options.chainDepth || 0) || 0);
  const manualHead = chainDepth === 0 && options.requestedHead;
  const automatic = chainDepth > 0 || options.automatic === true;
  const stop = (reason, state) => ({
    ok: true, started: false, reason, skipped, automation: buildBossAutomationView(state),
  });
  if (automatic && !automationState.autoStartNext) return stop("auto_start_disabled", automationState);
  // A queued click may arrive after an automatic win or another window's edit.
  // Do not turn that click into an attack on a different boss.
  if (manualHead && (!queue.length || Number(manualHead.bossId) !== queue[0].bossId
    || Number(manualHead.revision) !== Number(automationState.queueRevision)
    || (manualHead.queueItemId && manualHead.queueItemId !== queue[0].queueItemId))) {
    return stop("queue_head_changed", automationState);
  }
  await appendBossAutomationEvent("start_next_begin", {
    options: {
      reason: options.reason || null,
      autoBuyKeysIfProfitable,
      chainDepth,
    },
    queueLength: queue.length,
    queueHead: summarizeBossAutomationItem(queue[0]),
  });
  if (reconcileBossRewardSettlementPending()) {
    bossAutomationRuntime.lastAction = {
      type: "noop",
      at: new Date().toISOString(),
      reason: "reward_settlement_pending",
      pendingReward: bossAutomationRuntime.pendingReward,
    };
    await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
    return {
      ok: true,
      started: false,
      reason: "reward_settlement_pending",
      pendingReward: bossAutomationRuntime.pendingReward,
      snapshot: null,
      skipped,
      automation: buildBossAutomationView(automationState),
    };
  }
  let snapshot = await getBossState({ expectedAccountId }, sessionPath);
  let summary = snapshot && snapshot.snapshot && snapshot.snapshot.summary
    ? snapshot.snapshot.summary
    : null;
  await appendBossAutomationEvent("start_next_state", {
    snapshot: summarizeBossAutomationSnapshot(snapshot),
  });

  if (summary && summary.hasSession) {
    if (!manualHead && isSoloBossAutomationMode(summary.mode) && Number(summary.bossId || 0) > 0) {
      const rememberedItem = bossAutomationRuntime.lastStarted
        && bossAutomationRuntime.lastStarted.item
        && Number(bossAutomationRuntime.lastStarted.item.bossId || 0) === Number(summary.bossId)
        ? bossAutomationRuntime.lastStarted.item
        : null;
      const activeItem = {
        ...(rememberedItem || {}),
        ...(rememberedItem?.autoKillSolo === false ? { skipCombo: true } : {}),
        bossId: Number(summary.bossId),
        mode: summary.mode,
        comboMode: rememberedItem ? rememberedItem.comboMode || "" : "",
        label: summary.title ? `#${summary.bossId} ${summary.title}` : `#${summary.bossId}`,
      };
      const autoHit = await runBossAutomationAutoHit(activeItem, options, sessionPath);
      const settle = await settleBossAutomationStartedItem(activeItem, autoHit, { snapshot }, sessionPath);
      const status = getBossAutomationRunStatus(settle, autoHit);
      const settleClaimResponse = settle.claim
        ? summarizeBossAutomationResponse(settle.claim.response)
        : null;
      const autoHitSummary = autoHit.attempted
        ? summarizeBossAutomationHitResult(autoHit.result)
        : null;
      const claimRewards = (settleClaimResponse && settleClaimResponse.rewards)
        || (autoHitSummary && autoHitSummary.claim && autoHitSummary.claim.response
          ? autoHitSummary.claim.response.rewards
          : null);
      const snoozedUntil = snoozeBossAutomation(
        autoHit.error || "active solo boss checked",
        autoHit.error ? getBossAutomationBackoffMs(autoHit.error) : BOSS_AUTOMATION_AFTER_START_POLL_MS,
      );
      const at = new Date().toISOString();
      bossAutomationRuntime.lastError = autoHit.error || null;
      bossAutomationRuntime.lastAction = {
        type: "active_auto_hit",
        at,
        reason: "active_solo_session",
        item: activeItem,
        activeBossId: summary.bossId ?? null,
        currentHp: summary.currentHp ?? null,
        snoozedUntil,
        status,
        settle: summarizeBossAutomationSnapshot(settle.snapshot),
        claim: settleClaimResponse
          ? {
              ok: settle.claim.ok,
              response: settleClaimResponse,
            }
          : null,
        autoHit: autoHitSummary
          ? {
              ok: !autoHit.error,
              error: autoHit.error,
              result: autoHitSummary,
            }
          : null,
      };
      pushBossAutomationRecentActivity({
        at,
        type: "active_auto_hit",
        status,
        item: activeItem,
        reason: autoHit.error || null,
        currentHp: settle.summary ? settle.summary.currentHp ?? null : null,
        maxHp: settle.summary ? settle.summary.maxHp ?? null : null,
        hits: autoHitSummary ? autoHitSummary.hits : null,
        elapsedMs: autoHit.elapsedMs,
        comboElapsedMs: autoHit.comboElapsedMs,
        finisherElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.elapsedMs
          : null,
        finisherPreparationElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.preparationElapsedMs
          : null,
        finisherHitElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.hitElapsedMs
          : null,
        totalElapsedMs: autoHit.totalElapsedMs,
        claimOk: Boolean((settle.claim && settle.claim.ok) || (autoHitSummary && autoHitSummary.claim && autoHitSummary.claim.ok)),
        rewards: claimRewards,
        comboRewards: autoHitSummary ? autoHitSummary.comboRewards : [],
        weaponDelta: autoHitSummary ? autoHitSummary.weaponDelta : null,
        comboEconomy: autoHitSummary ? autoHitSummary.comboEconomy : null,
      });
      await appendBossAutomationEvent("active_session_auto_hit", bossAutomationRuntime.lastAction);
      if (shouldBossAutomationChainAfterSettle(settle, queue, chainDepth, Boolean(bossAutomationRuntime.state?.autoStartNext))) {
        await appendBossAutomationEvent("active_session_quick_chain", {
          item: summarizeBossAutomationItem(activeItem),
          status,
          queueLength: queue.length,
        });
        return startNextBossFromAutomationQueueInternal({
          ...options,
          reason: "active_session_quick_chain",
          chainDepth: chainDepth + 1,
        }, sessionPath);
      }
      if (
        queue.length > 0
        || shouldPollBossAutomationUnsettledReward(
          bossAutomationRuntime.lastStarted,
          bossAutomationRuntime.recentActivity,
        )
      ) {
        scheduleBossAutomationFollowupTick("active_session_followup", BOSS_AUTOMATION_ACTIVE_POLL_MS);
      }
      return {
        ok: !autoHit.error,
        started: false,
        reason: "active_solo_session_auto_hit",
        snapshot,
        settle,
        autoHitAttempted: autoHit.attempted,
        autoHit: autoHit.result,
        autoHitError: autoHit.error,
        skipped,
        automation: buildBossAutomationView(automationState),
      };
    }

    bossAutomationRuntime.lastError = null;
    bossAutomationRuntime.lastAction = {
      type: "noop",
      at: new Date().toISOString(),
      reason: "active_session",
      activeBossId: summary.bossId ?? null,
      currentHp: summary.currentHp ?? null,
    };
    if (
      queue.length > 0
      || shouldPollBossAutomationUnsettledReward(
        bossAutomationRuntime.lastStarted,
        bossAutomationRuntime.recentActivity,
      )
    ) {
      scheduleBossAutomationFollowupTick("active_session_followup", BOSS_AUTOMATION_ACTIVE_POLL_MS);
    }
    await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
    return {
      ok: true,
      started: false,
      reason: "active_session",
      snapshot,
      skipped,
      automation: buildBossAutomationView(automationState),
    };
  }

  if (summary?.rewardStatus === "not_ready") {
    return { ...pauseForProcessingReward(summary, automationState), snapshot, skipped };
  }
  if (summary && (summary.hasReward || summary.rewardReady)) {
    const lastStartedItem = bossAutomationRuntime.lastStarted
      && bossAutomationRuntime.lastStarted.item;
    const lastStartedSessionId = pickString(
      summary.rewardSessionId,
      summary.sessionId,
      bossAutomationRuntime.lastStarted && bossAutomationRuntime.lastStarted.settle
        && (bossAutomationRuntime.lastStarted.settle.rewardSessionId
          || bossAutomationRuntime.lastStarted.settle.sessionId),
      bossAutomationRuntime.lastStarted && bossAutomationRuntime.lastStarted.snapshot
        && bossAutomationRuntime.lastStarted.snapshot.sessionId,
      null,
    );
    const pendingRewardBossId = pickNumeric(
      summary.rewardBossId,
      summary.bossId,
      lastStartedItem && lastStartedItem.bossId,
      null,
    );
    const claim = await claimBossRewardForAutomation(sessionPath, "start_next_reward_pending");
    await recordBossAutomationClaimActivity(claim.response, {
      claimOk: claim.ok,
      bossId: pendingRewardBossId,
      item: lastStartedItem,
      sessionId: lastStartedSessionId,
    });
    snapshot = {
      ...snapshot,
      snapshot: claim.snapshot,
    };
    summary = claim.snapshot && claim.snapshot.summary ? claim.snapshot.summary : summary;

    if (!claim.ok || (summary && (summary.hasReward || summary.rewardReady))) {
      bossAutomationRuntime.lastError = claim.ok ? null : getGameResponseMessage(claim.response);
      bossAutomationRuntime.lastAction = {
        type: claim.ok ? "noop" : "claim_reward_failed",
        at: new Date().toISOString(),
        reason: "reward_pending",
        rewardBossId: summary ? summary.rewardBossId ?? null : null,
        claim: {
          ok: claim.ok,
          response: summarizeBossAutomationResponse(claim.response),
        },
      };
      await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
      return {
        ok: claim.ok,
        started: false,
        reason: "reward_pending",
        claim,
        snapshot,
        skipped,
        automation: buildBossAutomationView(automationState),
      };
    }
  }

  // `/api/boss/check-session` and `/api/boss/bootstrap` are not an atomic pair.
  // During a fast team kill they can briefly report neither an active fight nor
  // a ready reward. Starting the next fight in that gap makes the game consume
  // the previous reward, so its exact contents can no longer be written to the
  // journal. Treat an active -> no-session edge as authoritative and claim once
  // before touching the next queue item, even when `/bootstrap` is still stale.
  const sessionLossReward = getBossAutomationSessionLossRewardContext(
    bossAutomationRuntime.lastStarted,
    summary,
    bossAutomationRuntime.recentActivity,
  );
  if (sessionLossReward) {
    const claim = await claimBossRewardForAutomation(sessionPath, "start_next_session_lost");
    await recordBossAutomationClaimActivity(claim.response, {
      claimOk: claim.ok,
      bossId: sessionLossReward.bossId,
      item: sessionLossReward.item,
      sessionId: sessionLossReward.sessionId,
      reason: claim.ok ? null : getGameResponseMessage(claim.response),
    });
    snapshot = {
      ...snapshot,
      snapshot: claim.snapshot,
    };
    summary = claim.snapshot && claim.snapshot.summary ? claim.snapshot.summary : summary;

    if (!claim.ok) {
      const pendingSnapshot = markBossRewardSettlementPending(
        claim.snapshot,
        sessionLossReward.bossId,
        sessionLossReward.observedSummary,
      );
      const backgroundSettlement = await withContext(sessionPath, async ({ client }) => (
        scheduleBossRewardSettlement(
          client,
          sessionLossReward.bossId,
          pendingSnapshot,
          {
            observedSummary: sessionLossReward.observedSummary,
            item: sessionLossReward.item,
          },
        )
      ));
      snapshot = {
        ...snapshot,
        snapshot: pendingSnapshot,
      };
      bossAutomationRuntime.lastError = getGameResponseMessage(claim.response) || "reward settlement pending";
      bossAutomationRuntime.lastAction = {
        type: "noop",
        at: new Date().toISOString(),
        reason: "reward_settlement_pending",
        item: sessionLossReward.item,
        sessionId: sessionLossReward.sessionId,
        pendingReward: backgroundSettlement,
      };
      await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
      return {
        ok: false,
        started: false,
        reason: "reward_settlement_pending",
        claim,
        pendingReward: backgroundSettlement,
        snapshot,
        skipped,
        automation: buildBossAutomationView(automationState),
      };
    }
  }

  let attemptsRemaining = manualHead ? Math.min(1, queue.length) : queue.length;

  while (queue.length > 0 && attemptsRemaining > 0) {
    attemptsRemaining -= 1;
    const item = queue[0];
    let preview;
    await appendBossAutomationEvent("queue_item_preview_begin", {
      item: summarizeBossAutomationItem(item),
      attemptsRemaining,
    });

    try {
      preview = await startBoss({
        expectedAccountId,
        ...buildBossAutomationStartPayload(item, { autoBuyKeysIfProfitable }),
        dryRun: true,
      }, sessionPath);
      await appendBossAutomationEvent("queue_item_preview_ok", {
        item: summarizeBossAutomationItem(item),
        plan: summarizeBossAutomationPlan(preview && preview.plan),
      });
    } catch (error) {
      const reason = getErrorMessage(error);
      await appendBossAutomationEvent("queue_item_preview_error", {
        item: summarizeBossAutomationItem(item),
        reason,
      });
      if (
        String(item && item.comboMode || "").trim()
        && /(?:has no combo modes|unsupported combo mode)/i.test(reason)
      ) {
        const cleanedItem = clearBossAutomationQueueItemCombo(item);
        const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
          type: "replace",
          from: item,
          item: cleanedItem,
        }], sessionPath, expectedAccountId);
        automationState = queueMutation.saved;
        queue = normalizeBossAutomationQueue(automationState.queue);
        const updatedItem = queueMutation.applied[0] && queueMutation.applied[0].item || cleanedItem;
        skipped.push({
          item: updatedItem,
          reason: "combo_mode_removed",
        });
        bossAutomationRuntime.lastAction = {
          type: "remove_unavailable_combo",
          at: new Date().toISOString(),
          item: updatedItem,
          reason,
        };
        await appendBossAutomationEvent("queue_item_combo_mode_removed", bossAutomationRuntime.lastAction);
        continue;
      }
      if (!isBossAutomationSkippableError(error)) {
        const snoozedUntil = snoozeBossAutomation(reason, getBossAutomationBackoffMs(reason));
        bossAutomationRuntime.lastError = reason;
        bossAutomationRuntime.lastAction = {
          type: "start_error",
          at: new Date().toISOString(),
          item,
          reason,
          snoozedUntil,
        };
        await appendBossAutomationEvent("start_next_error", bossAutomationRuntime.lastAction);
        return {
          ok: false,
          started: false,
          reason: "start_error",
          error: reason,
          skipped,
          automation: buildBossAutomationView(automationState),
        };
      }

      const deferred = deferBossAutomationQueueHead(queue, reason);
      const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
        type: "defer",
        item: queue[0],
        reason,
        at: deferred.item && deferred.item.lastDeferredAt,
      }], sessionPath, expectedAccountId);
      automationState = queueMutation.saved;
      queue = normalizeBossAutomationQueue(automationState.queue);
      deferred.item = queueMutation.applied[0] && queueMutation.applied[0].item || deferred.item;
      skipped.push({
        item: deferred.item,
        reason,
      });
      bossAutomationRuntime.lastAction = {
        type: "defer",
        at: new Date().toISOString(),
        item: deferred.item,
        reason,
      };
      await appendBossAutomationEvent("queue_item_deferred", bossAutomationRuntime.lastAction);
      continue;
    }

    const previewBoss = preview && preview.plan ? preview.plan.selectedBoss : null;
    if (
      previewBoss
      && previewBoss.hasEnoughKeys === false
      && !autoBuyKeysIfProfitable
      && !shouldAlwaysAutoBuyKeysForBoss(previewBoss.id)
    ) {
      const reason = `missing_keys_preflight: need ${previewBoss.requiredKeys ?? "?"}, ` +
        `have ${previewBoss.keysOwned ?? "?"}, source boss ${previewBoss.keySourceBossId ?? "unknown"}`;
      const autoGenerated = String(item && item.origin || "").trim().toLowerCase() === "auto";
      const deferred = deferBossAutomationQueueHead(queue, reason);
      const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
        type: autoGenerated ? "remove" : "defer",
        item: queue[0],
        reason,
        at: deferred.item && deferred.item.lastDeferredAt,
      }], sessionPath, expectedAccountId);
      automationState = queueMutation.saved;
      queue = normalizeBossAutomationQueue(automationState.queue);
      deferred.item = queueMutation.applied[0] && queueMutation.applied[0].item || deferred.item;
      skipped.push({
        item: deferred.item,
        reason,
        removed: autoGenerated,
      });
      bossAutomationRuntime.lastAction = {
        type: autoGenerated ? "remove_invalid_auto_item" : "defer_preflight",
        at: new Date().toISOString(),
        item: deferred.item,
        reason,
        plan: summarizeBossAutomationPlan(preview.plan),
      };
      await appendBossAutomationEvent(
        autoGenerated ? "queue_item_removed_missing_keys" : "queue_item_deferred",
        bossAutomationRuntime.lastAction,
      );
      continue;
    }

    // The background runner also works with no browser tab open. Resolve the
    // latest sequence against the actual start preview before rechecking the
    // queue head. Never replace a live manual edit with the preview.
    const daily = item.comboSource === "daily" && item.comboMode && !item.skipCombo
      ? await comboDirectory.getComboDirectory() : null;
    const preparedItem = refreshBossQueueCombo(item, previewBoss, daily);
    let startResult;
    let startAttemptStartedAtMs = null;
    try {
      await appendBossAutomationEvent("queue_item_start_begin", {
        item: summarizeBossAutomationItem(item),
        payload: preview && preview.plan ? preview.plan.payload : buildBossAutomationStartPayload(item, { autoBuyKeysIfProfitable }),
      });
      const latestState = await ensureBossAutomationLoaded(sessionPath, expectedAccountId);
      const latestQueue = normalizeBossAutomationQueue(latestState.queue);
      if (automatic && !latestState.autoStartNext) return stop("auto_start_disabled", latestState);
      if (manualHead && Number(manualHead.revision) !== Number(latestState.queueRevision)) {
        return stop("queue_head_changed", latestState);
      }
      if (
        latestQueue.length === 0
        || !areBossAutomationQueueItemsAddressableEqual(latestQueue[0], item)
      ) {
        automationState = latestState;
        queue = latestQueue;
        await appendBossAutomationEvent("queue_item_start_cancelled", {
          item: summarizeBossAutomationItem(item),
          reason: "queue_head_changed",
          queueHead: summarizeBossAutomationItem(queue[0]),
        });
        continue;
      }
      startAttemptStartedAtMs = Date.now();
      startResult = await startBoss(
        buildBossAutomationStartPayload(item, { autoBuyKeysIfProfitable }),
        sessionPath,
        {
          expectedAccountId,
          preparedPlan: preview && preview.plan ? preview.plan : null,
          liteSnapshot: true,
        },
      );
      await appendBossAutomationEvent("queue_item_start_result", {
        item: summarizeBossAutomationItem(item),
        reused: Boolean(startResult && startResult.reused),
        plan: summarizeBossAutomationPlan(startResult && startResult.plan),
        response: summarizeBossAutomationResponse(startResult && startResult.response),
        snapshot: summarizeBossAutomationSnapshot(startResult && startResult.snapshot),
        autoBuy: startResult && startResult.autoBuy ? startResult.autoBuy : null,
        timing: startResult && startResult.timing ? startResult.timing : null,
      });
      const pendingRewardRecovery = startResult && startResult.pendingRewardRecovery;
      if (
        pendingRewardRecovery
        && pendingRewardRecovery.attempted
        && !pendingRewardRecovery.rewardActivity
      ) {
        const previousItem = bossAutomationRuntime.lastStarted
          && bossAutomationRuntime.lastStarted.item
          ? bossAutomationRuntime.lastStarted.item
          : null;
        await recordBossAutomationClaimActivity(pendingRewardRecovery.claimResponse, {
          claimOk: pendingRewardRecovery.claimOk,
          bossId: previousItem && previousItem.bossId
            ? previousItem.bossId
            : item.bossId,
          item: previousItem,
        });
      }
    } catch (error) {
      const reason = getErrorMessage(error);
      const snoozedUntil = snoozeBossAutomation(reason, getBossAutomationBackoffMs(reason));
      bossAutomationRuntime.lastError = reason;
      bossAutomationRuntime.lastAction = {
        type: "start_error",
        at: new Date().toISOString(),
        item,
        reason,
        snoozedUntil,
      };
      await appendBossAutomationEvent("queue_item_start_error", bossAutomationRuntime.lastAction);
      return {
        ok: false,
        started: false,
        reason: "start_error",
        error: reason,
        preview,
        skipped,
        automation: buildBossAutomationView(automationState),
      };
    }
    const reconciliation = await reconcileBossAutomationStartConfirmation(item, startResult, {
      loadSnapshot: (bossId) => withContext(sessionPath, async ({ client }) => (
        loadBossRuntimeSnapshotLite(client, bossId)
      )),
    });
    startResult = reconciliation.startResult;
    const confirmation = reconciliation.confirmation;
    const started = confirmation.started;
    const startConfirmedAtMs = Date.now();
    const startElapsedMs = normalizeElapsedMs(startConfirmedAtMs - startAttemptStartedAtMs) ?? 0;
    const startRequestElapsedMs = normalizeElapsedMs(
      startResult && startResult.timing && startResult.timing.startRequestElapsedMs,
    );
    if (reconciliation.retried) {
      await appendBossAutomationEvent("queue_item_start_confirmation_retry", {
        item: summarizeBossAutomationItem(item),
        confirmation,
        retryError: reconciliation.retryError,
        snapshot: summarizeBossAutomationSnapshot(startResult && startResult.snapshot),
      });
    }

    if (started) {
      const startedItem = preparedItem;
      const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
        type: "remove",
        item,
      }], sessionPath, expectedAccountId);
      automationState = queueMutation.saved;
      queue = normalizeBossAutomationQueue(automationState.queue);
      const bossStartedAt = new Date(startConfirmedAtMs).toISOString();
      pushBossAutomationRecentActivity({
        at: bossStartedAt,
        type: "start",
        status: "started",
        item: startedItem,
        startElapsedMs,
        startRequestElapsedMs,
        sessionId: startResult && startResult.snapshot && startResult.snapshot.summary
          ? startResult.snapshot.summary.sessionId ?? null
          : null,
        currentHp: startResult && startResult.snapshot && startResult.snapshot.summary
          ? startResult.snapshot.summary.currentHp ?? null
          : null,
        maxHp: startResult && startResult.snapshot && startResult.snapshot.summary
          ? startResult.snapshot.summary.maxHp ?? null
          : null,
      });
      await appendBossAutomationEvent("queue_item_start_confirmed", {
        at: bossStartedAt,
        item: summarizeBossAutomationItem(startedItem),
        confirmation,
        startElapsedMs,
        startRequestElapsedMs,
        sessionId: startResult && startResult.snapshot && startResult.snapshot.summary
          ? startResult.snapshot.summary.sessionId ?? null
          : null,
        timing: startResult && startResult.timing ? startResult.timing : null,
      });
      const autoHit = await runBossAutomationAutoHit(startedItem, options, sessionPath);
      if (isQueuedZarubaDamageTask(startedItem) && autoHit.attempted && !autoHit.error) {
        const cleanup = await clearQueuedZarubaDamageTasks(sessionPath, expectedAccountId);
        automationState = cleanup.saved;
        queue = normalizeBossAutomationQueue(automationState.queue);
        if (cleanup.removed > 0) {
          await appendBossAutomationEvent("zaruba_damage_queue_cleared", {
            item: summarizeBossAutomationItem(startedItem),
            removed: cleanup.removed,
            reason: "one_damage_task_per_zaruba",
          });
        }
      }
      const settle = await settleBossAutomationStartedItem(startedItem, autoHit, startResult, sessionPath);
      const status = getBossAutomationRunStatus(settle, autoHit);
      const settleClaimResponse = settle.claim
        ? summarizeBossAutomationResponse(settle.claim.response)
        : null;
      const autoHitSummary = autoHit.attempted
        ? summarizeBossAutomationHitResult(autoHit.result)
        : null;
      const claimRewards = (settleClaimResponse && settleClaimResponse.rewards)
        || (autoHitSummary && autoHitSummary.claim && autoHitSummary.claim.response
          ? autoHitSummary.claim.response.rewards
          : null);
      const snoozedUntil = snoozeBossAutomation(
        `started ${startedItem.label || `#${startedItem.bossId}`}; ${status}`,
        status === "active" ? BOSS_AUTOMATION_ACTIVE_POLL_MS : BOSS_AUTOMATION_AFTER_START_POLL_MS,
      );
      const finishedAt = new Date().toISOString();
      const lastStarted = {
        at: bossStartedAt,
        finishedAt,
        item: startedItem,
        confirmation,
        startElapsedMs,
        startRequestElapsedMs,
        snapshot: startResult && startResult.snapshot && startResult.snapshot.summary
          ? startResult.snapshot.summary
          : null,
        settle: settle.snapshot && settle.snapshot.summary ? settle.snapshot.summary : null,
        status,
        rewardSettledAt: (settle.claim && settle.claim.ok)
          || (autoHitSummary && autoHitSummary.claim && autoHitSummary.claim.ok)
          ? finishedAt
          : null,
        claim: settleClaimResponse
          ? {
              ok: settle.claim.ok,
              response: settleClaimResponse,
            }
          : null,
        autoHit: autoHitSummary
          ? {
              ok: !autoHit.error,
              error: autoHit.error,
              result: autoHitSummary,
            }
          : null,
      };
      bossAutomationRuntime.lastError = autoHit.error || null;
      bossAutomationRuntime.lastStarted = lastStarted;
      bossAutomationRuntime.lastAction = {
        type: startResult.reused ? "reuse_active" : "start",
        at: finishedAt,
        startedAt: bossStartedAt,
        item: startedItem,
        confirmation,
        startElapsedMs,
        startRequestElapsedMs,
        snoozedUntil,
        status,
        settle: summarizeBossAutomationSnapshot(settle.snapshot),
        claim: lastStarted.claim,
        autoHit: lastStarted.autoHit,
      };
      pushBossAutomationRecentActivity({
        at: finishedAt,
        type: autoHit.attempted ? "fight_result" : startResult.reused ? "reuse_active" : "start",
        status,
        item: startedItem,
        reason: autoHit.error || null,
        currentHp: settle.summary ? settle.summary.currentHp ?? null : null,
        maxHp: settle.summary ? settle.summary.maxHp ?? null : null,
        hits: autoHitSummary ? autoHitSummary.hits : null,
        elapsedMs: autoHit.elapsedMs,
        comboElapsedMs: autoHit.comboElapsedMs,
        finisherElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.elapsedMs
          : null,
        finisherPreparationElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.preparationElapsedMs
          : null,
        finisherHitElapsedMs: autoHitSummary && autoHitSummary.soloFinisher
          ? autoHitSummary.soloFinisher.hitElapsedMs
          : null,
        totalElapsedMs: autoHit.totalElapsedMs,
        startElapsedMs,
        startRequestElapsedMs,
        sessionId: settle.summary
          ? settle.summary.rewardSessionId || settle.summary.sessionId || null
          : null,
        claimOk: Boolean((settle.claim && settle.claim.ok) || (autoHitSummary && autoHitSummary.claim && autoHitSummary.claim.ok)),
        rewards: claimRewards,
        comboRewards: autoHitSummary ? autoHitSummary.comboRewards : [],
        weaponDelta: autoHitSummary ? autoHitSummary.weaponDelta : null,
        comboEconomy: autoHitSummary ? autoHitSummary.comboEconomy : null,
      });
      await appendBossAutomationEvent("queue_item_started", bossAutomationRuntime.lastAction);
      if (shouldBossAutomationChainAfterSettle(settle, queue, chainDepth, Boolean(bossAutomationRuntime.state?.autoStartNext))) {
        await appendBossAutomationEvent("queue_item_quick_chain", {
          item: summarizeBossAutomationItem(startedItem),
          status,
          queueLength: queue.length,
          chainDepth,
        });
        const chained = await startNextBossFromAutomationQueueInternal({
          ...options,
          reason: "quick_chain",
          chainDepth: chainDepth + 1,
        }, sessionPath);
        return {
          ok: true,
          started: true,
          preview,
          startResult,
          settle,
          autoHitAttempted: autoHit.attempted,
          autoHit: autoHit.result,
          autoHitError: autoHit.error,
          startedItem,
          confirmation,
          skipped,
          chained,
          automation: chained && chained.automation ? chained.automation : buildBossAutomationView(),
        };
      }
      if (
        queue.length > 0
        || shouldPollBossAutomationUnsettledReward(
          bossAutomationRuntime.lastStarted,
          bossAutomationRuntime.recentActivity,
        )
      ) {
        scheduleBossAutomationFollowupTick(
          status === "active" ? "post_start_active_followup" : "post_start_followup",
          status === "active" ? BOSS_AUTOMATION_ACTIVE_POLL_MS : BOSS_AUTOMATION_AFTER_START_POLL_MS,
        );
      }
      return {
        ok: true,
        started: true,
        preview,
        startResult,
        settle,
        autoHitAttempted: autoHit.attempted,
        autoHit: autoHit.result,
        autoHitError: autoHit.error,
        startedItem,
        confirmation,
        skipped,
        automation: buildBossAutomationView(automationState),
      };
    }

    if (!confirmation.responseSuccess && startResult && startResult.response) {
      const reason = getGameResponseMessage(startResult.response) || confirmation.reason;
      const deferred = deferBossAutomationQueueHead(queue, reason);
      const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
        type: "defer",
        item: queue[0],
        reason,
        at: deferred.item && deferred.item.lastDeferredAt,
      }], sessionPath, expectedAccountId);
      automationState = queueMutation.saved;
      queue = normalizeBossAutomationQueue(automationState.queue);
      deferred.item = queueMutation.applied[0] && queueMutation.applied[0].item || deferred.item;
      skipped.push({
        item: deferred.item,
        reason,
      });
      bossAutomationRuntime.lastAction = {
        type: "defer_start_failed",
        at: new Date().toISOString(),
        item: deferred.item,
        reason,
        confirmation,
      };
      await appendBossAutomationEvent("queue_item_deferred", bossAutomationRuntime.lastAction);
      continue;
    }

    bossAutomationRuntime.lastAction = {
      type: "start_attempt",
      at: new Date().toISOString(),
      item,
      reason: confirmation.reason,
      confirmation,
    };
    await appendBossAutomationEvent("queue_item_start_unconfirmed", bossAutomationRuntime.lastAction);
    return {
      ok: Boolean(startResult && !startResult.dryRun),
      started: false,
      reason: confirmation.reason,
      preview,
      startResult,
      confirmation,
      skipped,
      automation: buildBossAutomationView(automationState),
    };
  }

  if (queue.length > 0) {
    bossAutomationRuntime.lastAction = {
      type: "noop",
      at: new Date().toISOString(),
      reason: "no_startable_queue_items",
      skipped,
    };
    await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
    return {
      ok: true,
      started: false,
      reason: "no_startable_queue_items",
      skipped,
      automation: buildBossAutomationView(automationState),
    };
  }

  bossAutomationRuntime.lastAction = {
    type: "noop",
    at: new Date().toISOString(),
    reason: "queue_empty",
  };
  await appendBossAutomationEvent("start_next_noop", bossAutomationRuntime.lastAction);
  return {
    ok: true,
    started: false,
    reason: "queue_empty",
    skipped,
    automation: buildBossAutomationView(automationState),
  };
}

async function initializeBossAutomation(sessionPath) {
  const state = await ensureBossAutomationLoaded(sessionPath);
  restoreBossAutomationRecentActivity(await loadBossAutomationEvents());
  if (
    shouldRunBossAutomationQueue(state)
    || state && state.enabled && state.autoStartNext
      && shouldPollBossAutomationUnsettledReward(
        bossAutomationRuntime.lastStarted,
        bossAutomationRuntime.recentActivity,
      )
  ) {
    scheduleBossAutomationImmediateTick("initialize");
  }
  return buildBossAutomationView(state);
}

async function getBossAutomationState(sessionPath, expectedAccountId) {
  const state = await ensureBossAutomationLoaded(sessionPath, expectedAccountId);
  return buildBossAutomationView(state);
}

async function updateBossAutomation(options = {}, sessionPath) {
  const update = await runBossAutomationStateSerialized(async () => {
    const current = await ensureBossAutomationLoadedUnlocked(sessionPath, options.expectedAccountId);
    const queueUpdate = getBossAutomationQueueUpdateDecision(current, options);
    const queueOperations = applyBossAutomationQueueOperations(current.queue, options.queueOperations);
    const nextQueue = queueOperations.applied.length > 0
      ? queueOperations.queue
      : queueUpdate.accepted && options.queue !== undefined
        ? options.queue
        : current.queue;
    const next = normalizeBossAutomationState({
      ...current,
      ...options,
      queue: nextQueue,
      queueRevision: current.queueRevision,
    });
    const saved = await saveBossAutomationStateUnlocked(next);
    clearBossAutomationSnooze();
    bossAutomationRuntime.lastError = null;
    bossAutomationRuntime.lastAction = {
      type: "update",
      at: new Date().toISOString(),
    };
    return {
      saved,
      view: buildBossAutomationView(saved),
      queueUpdate,
      queueOperations,
    };
  });

  await appendBossAutomationEvent("automation_update", {
      enabled: update.saved.enabled,
      autoStartNext: update.saved.autoStartNext,
      intervalSec: update.saved.intervalSec,
      queueLength: update.saved.queue.length,
      queueHead: summarizeBossAutomationItem(update.saved.queue[0]),
      queueUpdate: {
        ...update.queueUpdate,
        operationsApplied: update.queueOperations.applied.length,
        operationsSkipped: update.queueOperations.skipped.length,
      },
    });

  if (shouldRunBossAutomationQueue(update.saved)) {
    scheduleBossAutomationImmediateTick("update");
  }
  return {
    ...update.view,
    queueUpdate: {
      ...update.queueUpdate,
      operationsApplied: update.queueOperations.applied.length,
      operationsSkipped: update.queueOperations.skipped.length,
      currentQueueRevision: update.saved.queueRevision,
    },
  };
}

async function startNextBossFromAutomationQueue(options = {}, sessionPath) {
  return runBossAutomationSerialized(async () => startNextBossFromAutomationQueueInternal(options, sessionPath));
}

async function runBossAutomationTick(options = {}, sessionPath) {
  return runBossAutomationSerialized(async () => {
    const state = await ensureBossAutomationLoaded(sessionPath, options.expectedAccountId);
    options = { ...options, automatic: true, expectedAccountId: bossAutomationRuntime.accountId };
    bossAutomationRuntime.running = true;
    bossAutomationRuntime.lastTickStartedAt = new Date().toISOString();
    bossAutomationRuntime.tickCount += 1;
    try {
      await appendBossAutomationEvent("tick_begin", {
        reason: options.reason || null,
        tickCount: bossAutomationRuntime.tickCount,
        enabled: state.enabled,
        autoStartNext: state.autoStartNext,
        queueLength: Array.isArray(state.queue) ? state.queue.length : 0,
        queueHead: summarizeBossAutomationItem(Array.isArray(state.queue) ? state.queue[0] : null),
      });
      if (!state.autoStartNext) {
        clearBossAutomationFollowupTimer();
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "auto_start_disabled",
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: true,
          started: false,
          reason: "auto_start_disabled",
          automation: buildBossAutomationView(state),
        };
      }

      if (reconcileBossRewardSettlementPending()) {
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "reward_settlement_pending",
          pendingReward: bossAutomationRuntime.pendingReward,
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: true,
          started: false,
          reason: "reward_settlement_pending",
          pendingReward: bossAutomationRuntime.pendingReward,
          automation: buildBossAutomationView(state),
        };
      }

      const snoozeRemainingMs = getBossAutomationSnoozeRemainingMs();
      if (snoozeRemainingMs > 0) {
        scheduleBossAutomationFollowupTick("snoozed_followup", snoozeRemainingMs + 50);
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "snoozed",
          snoozedUntil: bossAutomationRuntime.snoozedUntil,
          snoozeReason: bossAutomationRuntime.snoozeReason,
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: true,
          started: false,
          reason: "snoozed",
          snoozedUntil: bossAutomationRuntime.snoozedUntil,
          snoozeReason: bossAutomationRuntime.snoozeReason,
          snoozeRemainingMs,
          automation: buildBossAutomationView(state),
        };
      }

      const snapshot = await getBossState({ expectedAccountId: options.expectedAccountId }, sessionPath);
      const summary = snapshot && snapshot.snapshot && snapshot.snapshot.summary
        ? snapshot.snapshot.summary
        : null;

      if (!summary || summary.stateUnknown) {
        const reason = summary && summary.unknownReason
          ? summary.unknownReason
          : "boss_state_unknown";
        const snoozedUntil = snoozeBossAutomation(reason, getBossAutomationBackoffMs(reason));
        bossAutomationRuntime.lastError = reason;
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "state_unknown",
          snoozedUntil,
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: false,
          started: false,
          reason: "state_unknown",
          error: reason,
          automation: buildBossAutomationView(state),
        };
      }

      const hasSession = Boolean(summary.hasSession);
      if (hasSession) {
        if (isSoloBossAutomationMode(summary.mode)) {
          const result = await startNextBossFromAutomationQueueInternal(options, sessionPath);
          if (result && result.ok) {
            bossAutomationRuntime.lastError = null;
          }
          return result;
        }

        bossAutomationRuntime.lastError = null;
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "active_session",
          activeBossId: summary.bossId ?? null,
          currentHp: summary.currentHp ?? null,
        };
        if (
          Array.isArray(state.queue) && state.queue.length > 0
          || shouldPollBossAutomationUnsettledReward(
            bossAutomationRuntime.lastStarted,
            bossAutomationRuntime.recentActivity,
          )
        ) {
          scheduleBossAutomationFollowupTick("active_session_followup", BOSS_AUTOMATION_ACTIVE_POLL_MS);
        } else {
          clearBossAutomationFollowupTimer();
        }
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: true,
          started: false,
          reason: "active_session",
          automation: buildBossAutomationView(state),
        };
      }

      if (summary.rewardStatus === "not_ready") return pauseForProcessingReward(summary, state);
      if (summary.hasReward || summary.rewardReady) {
        const lastStartedItem = bossAutomationRuntime.lastStarted
          && bossAutomationRuntime.lastStarted.item;
        const lastStartedSessionId = pickString(
          summary.rewardSessionId,
          summary.sessionId,
          bossAutomationRuntime.lastStarted && bossAutomationRuntime.lastStarted.settle
            && (bossAutomationRuntime.lastStarted.settle.rewardSessionId
              || bossAutomationRuntime.lastStarted.settle.sessionId),
          bossAutomationRuntime.lastStarted && bossAutomationRuntime.lastStarted.snapshot
            && bossAutomationRuntime.lastStarted.snapshot.sessionId,
          null,
        );
        const pendingRewardBossId = pickNumeric(
          summary.rewardBossId,
          summary.bossId,
          lastStartedItem && lastStartedItem.bossId,
          null,
        );
        const claim = await claimBossRewardForAutomation(sessionPath, "tick_reward_pending");
        const claimSummary = claim.snapshot && claim.snapshot.summary ? claim.snapshot.summary : null;
        await recordBossAutomationClaimActivity(claim.response, {
          claimOk: claim.ok,
          bossId: pickNumeric(
            claimSummary && claimSummary.rewardBossId,
            pendingRewardBossId,
            null,
          ),
          item: lastStartedItem,
          sessionId: lastStartedSessionId,
          reason: claim.ok ? null : getGameResponseMessage(claim.response),
        });
        if (claim.ok && claimSummary && !claimSummary.hasReward && !claimSummary.rewardReady) {
          const result = await startNextBossFromAutomationQueueInternal(options, sessionPath);
          return {
            ...result,
            claim,
          };
        }

        bossAutomationRuntime.lastError = claim.ok ? null : getGameResponseMessage(claim.response);
        bossAutomationRuntime.lastAction = {
          type: claim.ok ? "noop" : "claim_reward_failed",
          at: new Date().toISOString(),
          reason: "reward_pending",
          claim: {
            ok: claim.ok,
            response: summarizeBossAutomationResponse(claim.response),
          },
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: claim.ok,
          started: false,
          reason: "reward_pending",
          claim,
          automation: buildBossAutomationView(state),
        };
      }

      if (!Array.isArray(state.queue) || state.queue.length === 0) {
        const sessionLossReward = getBossAutomationSessionLossRewardContext(
          bossAutomationRuntime.lastStarted,
          summary,
          bossAutomationRuntime.recentActivity,
        );
        if (sessionLossReward) {
          const result = await startNextBossFromAutomationQueueInternal(options, sessionPath);
          if (result && result.reason === "queue_empty") {
            clearBossAutomationFollowupTimer();
            clearBossAutomationSnooze();
          }
          return result;
        }
        clearBossAutomationFollowupTimer();
        clearBossAutomationSnooze();
        bossAutomationRuntime.lastAction = {
          type: "noop",
          at: new Date().toISOString(),
          reason: "queue_empty",
        };
        await appendBossAutomationEvent("tick_noop", bossAutomationRuntime.lastAction);
        return {
          ok: true,
          started: false,
          reason: "queue_empty",
          automation: buildBossAutomationView(state),
        };
      }

      const result = await startNextBossFromAutomationQueueInternal(options, sessionPath);
      if (result && result.ok) {
        bossAutomationRuntime.lastError = null;
      }
      return result;
    } catch (error) {
      const message = getErrorMessage(error);
      bossAutomationRuntime.lastError = message;
      bossAutomationRuntime.lastAction = {
        type: "tick_error",
        at: new Date().toISOString(),
        reason: message,
      };
      await appendBossAutomationEvent("tick_error", bossAutomationRuntime.lastAction);
      return {
        ok: false,
        started: false,
        reason: "tick_error",
        error: message,
        automation: buildBossAutomationView(state),
      };
    } finally {
      bossAutomationRuntime.running = false;
      bossAutomationRuntime.lastTickFinishedAt = new Date().toISOString();
    }
  });
}

function addBossKeyPriceObservation(cache, sourceBossId, added, spent, currency = null) {
  const normalizedSourceBossId = Number(sourceBossId);
  const normalizedAdded = Number(added);
  const normalizedSpent = Number(spent);
  const normalizedCurrency = normalizeCurrencyCode(currency);

  if (
    !Number.isFinite(normalizedSourceBossId) || normalizedSourceBossId <= 0
    || !Number.isFinite(normalizedAdded) || normalizedAdded <= 0
    || !Number.isFinite(normalizedSpent) || normalizedSpent < 0
  ) {
    return cache;
  }

  const output = normalizeBossKeyPriceCache(cache || createEmptyBossKeyPriceCache());
  const key = String(normalizedSourceBossId);
  const current = output.sources[key] || {
    sourceBossId: normalizedSourceBossId,
    priceRubles: null,
    currency: null,
    addedTotal: 0,
    spentTotal: 0,
    observations: 0,
    lastSeenAt: null,
  };

  const addedTotal = current.addedTotal + normalizedAdded;
  const spentTotal = current.spentTotal + normalizedSpent;
  const priceRubles = addedTotal > 0 ? spentTotal / addedTotal : current.priceRubles;

  output.sources[key] = {
    sourceBossId: normalizedSourceBossId,
    priceRubles,
    currency: normalizedCurrency || normalizeCurrencyCode(current.currency),
    addedTotal,
    spentTotal,
    observations: current.observations + 1,
    lastSeenAt: new Date().toISOString(),
  };

  return output;
}

function buildBossKeyPriceView(catalog, cache) {
  const sources = new Map();
  const sourceCategoryByBossId = new Map(
    (Array.isArray(catalog && catalog.bosses) ? catalog.bosses : [])
      .map((boss) => [Number(boss.id), boss.categoryKey || null]),
  );

  for (const boss of Array.isArray(catalog && catalog.bosses) ? catalog.bosses : []) {
    const sourceBossId = Number(boss && boss.keys ? boss.keys.sourceBossId : null);
    if (!Number.isFinite(sourceBossId) || sourceBossId <= 0) {
      continue;
    }

    const sourceBossTitle = boss && boss.keys ? boss.keys.sourceBossTitle || null : null;
    const sourceLabel = boss && boss.keys ? boss.keys.sourceLabel || null : null;
    const targetBossId = Number(boss.id);
    const targetBossTitle = boss.title || null;
    const requiredKeys = Math.max(0, Number(boss && boss.keys ? boss.keys.requiredForAttack : 0));

    if (!sources.has(sourceBossId)) {
      sources.set(sourceBossId, {
        sourceBossId,
        sourceBossTitle,
        sourceLabel,
        targets: [],
      });
    }

    const entry = sources.get(sourceBossId);
    if (boss.keyPrice && Number(boss.keyPrice.amount) > 0) entry.offer = boss.keyPrice;
    entry.targets.push({
      bossId: Number.isFinite(targetBossId) ? targetBossId : null,
      title: targetBossTitle,
      requiredKeys,
    });
  }

  const rows = [...sources.values()]
    .map((entry) => {
      const observedPriceRubles = getObservedKeyPrice(cache, entry.sourceBossId);
      const observedCurrency = getObservedKeyPriceCurrency(cache, entry.sourceBossId);
      const inferredCurrency = sourceCategoryByBossId.get(Number(entry.sourceBossId)) === "guards"
        ? "paper"
        : "rubles";
      const currency = entry.offer?.currency || observedCurrency || inferredCurrency;
      const currencySource = entry.offer ? "game" : observedCurrency ? "observed" : "inferred";
      const priceRubles = entry.offer?.amount ?? observedPriceRubles ?? DEFAULT_KEY_PRICE_RUBLES;
      const priceSource = entry.offer ? "game" : observedPriceRubles !== null ? "observed" : "default";

      return {
        sourceBossId: entry.sourceBossId,
        sourceBossTitle: entry.sourceBossTitle,
        sourceLabel: entry.sourceLabel,
        observedPriceRubles,
        observedCurrency,
        priceRubles,
        priceSource,
        currency,
        currencySource,
        targets: entry.targets.sort((left, right) => (left.bossId || 0) - (right.bossId || 0)),
      };
    })
    .sort((left, right) => left.sourceBossId - right.sourceBossId);

  return {
    generatedAt: new Date().toISOString(),
    defaultKeyPriceRubles: DEFAULT_KEY_PRICE_RUBLES,
    sources: rows,
  };
}

function buildBossKeyPriceProbeTargets(catalog, options = {}) {
  const requestedSourceBossIds = parsePositiveIntList(options.sourceBossIds);
  const requestedSet = requestedSourceBossIds.length > 0 ? new Set(requestedSourceBossIds) : null;
  const includePrisonSources = toBool(options.includePrisonSources, false);
  const bySourceBossId = new Map();

  for (const boss of Array.isArray(catalog && catalog.bosses) ? catalog.bosses : []) {
    const sourceBossId = Number(boss && boss.keys ? boss.keys.sourceBossId : null);
    const requiredKeys = Math.max(0, Number(boss && boss.keys ? boss.keys.requiredForAttack : 0));

    if (
      !Number.isFinite(sourceBossId)
      || sourceBossId <= 0
      || requiredKeys <= 0
      || boss?.keyPrice === null
      || !canBuyKeysForBoss(Number(boss && boss.id))
    ) {
      continue;
    }

    if (requestedSet && !requestedSet.has(sourceBossId)) {
      continue;
    }

    const sourceLabel = boss && boss.keys ? String(boss.keys.sourceLabel || "") : "";
    if (!includePrisonSources && sourceLabel.toLowerCase() === "in prisons") {
      continue;
    }

    const existing = bySourceBossId.get(sourceBossId);
    const candidate = {
      sourceBossId,
      sourceBossTitle: boss && boss.keys ? boss.keys.sourceBossTitle || null : null,
      sourceLabel: boss && boss.keys ? boss.keys.sourceLabel || null : null,
      targetBossId: Number(boss.id),
      targetBossTitle: boss.title || null,
      requiredKeys,
    };

    if (!existing || candidate.targetBossId < existing.targetBossId) {
      bySourceBossId.set(sourceBossId, candidate);
    }
  }

  return [...bySourceBossId.values()].sort((left, right) => left.sourceBossId - right.sourceBossId);
}

const FRIEND_ID_KEYS = new Set([
  "userId",
  "friendUserId",
  "fromUserId",
  "toUserId",
  "id",
]);

const FRIEND_CONTAINER_KEYS = new Set([
  "user",
  "profile",
  "friend",
  "fromUser",
  "toUser",
]);

const FRIEND_ARRAY_KEYS = new Set([
  "friends",
  "requests",
  "items",
  "list",
  "rows",
  "profiles",
  "values",
]);

function isNumericId(value) {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value === "string") {
    return /^\d+$/.test(value.trim());
  }
  return false;
}

function normalizeId(value) {
  return String(value).trim();
}

function addFriendIdsFromRecord(record, ids) {
  if (!record || typeof record !== "object") {
    return;
  }

  for (const key of FRIEND_ID_KEYS) {
    if (Object.prototype.hasOwnProperty.call(record, key) && isNumericId(record[key])) {
      ids.push(normalizeId(record[key]));
    }
  }

  for (const key of FRIEND_CONTAINER_KEYS) {
    if (record[key] && typeof record[key] === "object") {
      addFriendIdsFromRecord(record[key], ids);
    }
  }
}

function collectFriendIdsFromPayload(payload) {
  const ids = [];
  const seen = new Set();

  const pushId = (value) => {
    if (!value || seen.has(value)) {
      return;
    }
    seen.add(value);
    ids.push(value);
  };

  const visit = (value, depth = 0, keyHint = null) => {
    if (!value || depth > 5) {
      return;
    }

    if (isNumericId(value)) {
      pushId(normalizeId(value));
      return;
    }

    if (Array.isArray(value)) {
      if (!keyHint || FRIEND_ARRAY_KEYS.has(keyHint) || keyHint === "data" || keyHint === "result" || depth === 0) {
        for (const item of value) {
          if (isNumericId(item)) {
            pushId(normalizeId(item));
            continue;
          }
          const localIds = [];
          addFriendIdsFromRecord(item, localIds);
          localIds.forEach(pushId);
          visit(item, depth + 1, null);
        }
      } else {
        for (const item of value) {
          visit(item, depth + 1, null);
        }
      }
      return;
    }

    if (typeof value !== "object") {
      return;
    }

    for (const [key, nested] of Object.entries(value)) {
      if (FRIEND_ARRAY_KEYS.has(key)) {
        visit(nested, depth + 1, key);
      } else if (FRIEND_CONTAINER_KEYS.has(key)) {
        visit(nested, depth + 1, key);
      } else if (key === "data" || key === "result") {
        visit(nested, depth + 1, key);
      }
    }
  };

  visit(payload, 0, null);
  return ids;
}

function extractIncomingRequestUserIds(payload) {
  let records = [];

  if (Array.isArray(payload)) {
    records = payload;
  } else if (payload && typeof payload === "object") {
    if (Array.isArray(payload.data)) {
      records = payload.data;
    } else if (payload.data && Array.isArray(payload.data.data)) {
      records = payload.data.data;
    } else if (Array.isArray(payload.requests)) {
      records = payload.requests;
    }
  }

  const ids = [];
  const seen = new Set();

  for (const item of records) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const isIncoming = item.isIncoming === undefined ? true : Boolean(item.isIncoming);
    if (!isIncoming) {
      continue;
    }

    const candidate = item.fromUserId
      ?? item.userId
      ?? item.id
      ?? (item.user && (item.user.id ?? item.user.userId))
      ?? null;

    if (!isNumericId(candidate)) {
      continue;
    }

    const id = normalizeId(candidate);
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    ids.push(id);
  }

  return ids;
}

function summarizeCheckpointCosts(items) {
  const checkpoints = Array.isArray(items) ? items : [];
  const energyCosts = [];
  const checkpointCosts = [];

  for (const checkpoint of checkpoints) {
    const energyCost = asNumber(checkpoint.energyCost, null);
    const clicksRequired = asNumber(checkpoint.clicksRequired, null);
    if (energyCost !== null) {
      energyCosts.push(energyCost);
    }
    if (energyCost !== null && clicksRequired !== null) {
      checkpointCosts.push(energyCost * clicksRequired);
    }
  }

  const summarize = (values) => {
    if (!values.length) {
      return { min: null, max: null, avg: null, total: null };
    }
    const total = values.reduce((sum, value) => sum + value, 0);
    return {
      min: Math.min(...values),
      max: Math.max(...values),
      avg: total / values.length,
      total,
    };
  };

  return {
    count: checkpoints.length,
    energy: summarize(energyCosts),
    checkpoint: summarize(checkpointCosts),
    checkpoints: checkpoints.map((checkpoint) => ({
      checkpointId: checkpoint.checkpointId,
      title: checkpoint.title,
      clicksRequired: checkpoint.clicksRequired,
      energyCost: checkpoint.energyCost,
    })),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSuccessfulGameResponse(response) {
  if (!response || !response.ok) {
    return false;
  }

  const payload = response.data;
  if (payload && typeof payload === "object" && (payload.success === false || payload.data?.success === false)) {
    return false;
  }

  return true;
}

function normalizeWearableInventoryResponse(response) {
  if (!isSuccessfulGameResponse(response)) {
    return null;
  }
  const payload = getGamePayload(response);
  if (
    !payload
    || typeof payload !== "object"
    || !Array.isArray(payload.ownedClothing)
    || !Array.isArray(payload.ownedTattoos)
  ) {
    return null;
  }
  return payload;
}

async function loadWearableInventory(client, options = {}) {
  const accountKey = String(options.accountKey || client.baseUrl || "default");
  if (wearableInventoryInflight.has(accountKey)) {
    return wearableInventoryInflight.get(accountKey);
  }

  const promise = (async () => {
    let emptyInventory = null;
    let lastResponse = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        lastResponse = await client.get("/api/clothing/inventory");
      } catch (error) {
        if (error?.code === "AUTH_SESSION_CHANGED") throw error;
        lastResponse = null;
      }
      const inventory = normalizeWearableInventoryResponse(lastResponse);
      if (inventory) {
        if (inventory.ownedClothing.length > 0 || inventory.ownedTattoos.length > 0) {
          wearableInventoryCache.set(accountKey, inventory);
          return inventory;
        }
        emptyInventory = inventory;
      }
      if (attempt < 2) {
        await sleep(150);
      }
    }

    const cached = wearableInventoryCache.get(accountKey);
    if (cached) {
      logEvent("wearable.inventory.fallback", {
        status: lastResponse ? lastResponse.status : null,
        reason: emptyInventory ? "unexpected_empty_inventory" : "invalid_response",
      });
      return { ...cached, outdated: true };
    }
    if (emptyInventory) {
      return emptyInventory;
    }
    throw new Error("Не удалось загрузить инвентарь одежды и наколок.");
  })().finally(() => {
    wearableInventoryInflight.delete(accountKey);
  });
  wearableInventoryInflight.set(accountKey, promise);
  return promise;
}

function isPendingBossRewardResponse(response) {
  if (isSuccessfulGameResponse(response)) {
    return false;
  }

  const payload = getGameResponsePayload(response);
  const code = String(payload.code ?? payload.errorCode ?? "").trim().toUpperCase();
  const message = [
    payload.message,
    payload.error,
    payload.reason,
  ]
    .filter(Boolean)
    .join(" ")
    .trim()
    .toLowerCase();

  return code === "PENDING_REWARD" || message === "pending_reward" || payload.status === "pending_reward"
    || message.includes("reward not claimed")
    || /награда.{0,40}не (?:получена|забрана|собрана)/i.test(message);
}

async function retryBossStartAfterPendingReward(client, payload, response) {
  if (!isPendingBossRewardResponse(response)) {
    return {
      response,
      recovery: null,
    };
  }

  const claimResponse = await client.bosses.claim();
  const claimOk = bossClaimSucceeded(claimResponse);
  let retryResponse = null;

  if (claimOk) {
    retryResponse = await client.bosses.startAttack(payload);
  }

  return {
    response: retryResponse || response,
    recovery: {
      attempted: true,
      claimOk,
      claimResponse,
      retriedStart: Boolean(retryResponse),
      retryOk: retryResponse ? isSuccessfulGameResponse(retryResponse) : false,
      retryResponse,
    },
  };
}

function findCatalogBoss(catalog, bossId) {
  if (!catalog || !Array.isArray(catalog.bosses)) {
    return null;
  }

  const numericBossId = Number(bossId);
  return catalog.bosses.find((boss) => Number(boss.id) === numericBossId) || null;
}

function extractBossCurrencyReward(boss, currency) {
  if (!boss || !boss.globalReward || !Array.isArray(boss.globalReward.currencies)) {
    return 0;
  }

  const normalizedCurrency = normalizeCurrencyCode(currency) || "rubles";
  const targetCurrency = boss.globalReward.currencies.find(
    (item) => item && String(item.type || "").trim().toLowerCase() === normalizedCurrency,
  );

  return targetCurrency ? Number(targetCurrency.amount) || 0 : 0;
}

function shouldAlwaysAutoBuyKeysForBoss(bossId) {
  const numericBossId = Number(bossId);
  return Number.isFinite(numericBossId) && ALWAYS_AUTO_BUY_START_BOSS_IDS.has(numericBossId);
}

function evaluateAutoBuyKeyForBoss(
  catalog,
  selectedBoss,
  keyPriceRubles,
  observedKeyPriceRubles = null,
  observedKeyCurrency = null,
) {
  const selectedBossId = selectedBoss ? Number(selectedBoss.id) : null;
  const boss = selectedBossId === null ? null : findCatalogBoss(catalog, selectedBossId);
  const requiredKeys = Math.max(
    0,
    Number(
      pickNumeric(
        selectedBoss && selectedBoss.requiredKeys,
        boss && boss.keys ? boss.keys.requiredForAttack : null,
        0,
      ),
    ) || 0,
  );
  const availableKeys = Math.max(
    0,
    Number(
      pickNumeric(
        selectedBoss && selectedBoss.keysOwned,
        boss && boss.keys
          ? pickNumeric(
            boss.keys.ownedAttackKeys,
            boss.keys.owned,
            boss.keys.ownedSourceKeys,
          )
          : null,
        0,
      ),
    ) || 0,
  );
  const missingKeys = Math.max(0, requiredKeys - availableKeys);
  const manualPriceRubles = asNumber(keyPriceRubles, null);
  const offer = boss?.keyPrice ?? selectedBoss?.keyPrice;
  const observedPrice = asNumber(offer?.amount ?? observedKeyPriceRubles, null);
  const keyPriceRublesFinal = manualPriceRubles !== null && manualPriceRubles > 0
    ? Math.max(0, manualPriceRubles)
    : observedPrice !== null && observedPrice > 0
      ? Math.max(0, observedPrice)
      : DEFAULT_KEY_PRICE_RUBLES;
  const keyPriceSource = manualPriceRubles !== null && manualPriceRubles > 0
    ? "manual"
    : observedPrice !== null && observedPrice > 0
      ? (offer ? "game" : "observed")
      : "default";
  const sourceBossId = selectedBoss && selectedBoss.keySourceBossId !== undefined
    ? selectedBoss.keySourceBossId
    : boss && boss.keys
      ? boss.keys.sourceBossId
      : null;
  const sourceBoss = sourceBossId === null || sourceBossId === undefined
    ? null
    : findCatalogBoss(catalog, sourceBossId);
  const inferredCurrency = sourceBoss && sourceBoss.categoryKey === "guards"
    ? "paper"
    : "rubles";
  const keyCurrency = normalizeCurrencyCode(offer?.currency || observedKeyCurrency) || inferredCurrency;
  const rewardAmount = extractBossCurrencyReward(boss, keyCurrency);
  const buyCostRubles = missingKeys * keyPriceRublesFinal;
  const netAmount = rewardAmount - buyCostRubles;
  const sourceBossTitle = selectedBoss && selectedBoss.keySourceBossTitle !== undefined
    ? selectedBoss.keySourceBossTitle
    : boss && boss.keys
      ? boss.keys.sourceBossTitle
      : null;
  const sourceLabel = selectedBoss && selectedBoss.keySourceLabel !== undefined
    ? selectedBoss.keySourceLabel
    : boss && boss.keys
      ? boss.keys.sourceLabel
      : null;
  const sourceLabelNormalized = String(sourceLabel || "").trim().toLowerCase();
  const keyBypassed = selectedBoss && selectedBoss.keyBypassed !== undefined
    ? Boolean(selectedBoss.keyBypassed)
    : Boolean(boss && boss.keys && boss.keys.bypassedForAttack);
  const canBuy = !keyBypassed
    && requiredKeys > 0
    && boss?.keyPrice !== null && selectedBoss?.keyPrice !== null
    && ["rubles", "paper"].includes(keyCurrency)
    && canBuyKeysForBoss(selectedBossId)
    && sourceBossId !== null
    && sourceBossId !== undefined
    && sourceLabelNormalized !== "in prisons";
  const profitable = canBuy && missingKeys > 0 && netAmount > 0;

  return {
    bossId: boss ? Number(boss.id) : selectedBossId,
    bossTitle: boss ? boss.title || null : selectedBoss ? selectedBoss.title || null : null,
    sourceBossId,
    sourceBossTitle,
    sourceLabel,
    requiredKeys,
    availableKeys,
    missingKeys,
    keyBypassed,
    keyPriceRubles: keyPriceRublesFinal,
    keyPriceSource,
    keyCurrency,
    rewardAmount,
    rewardCurrency: keyCurrency,
    buyCost: buyCostRubles,
    buyCostRubles,
    netAmount,
    net: netAmount,
    rewardRubles: keyCurrency === "rubles" ? rewardAmount : null,
    netRubles: keyCurrency === "rubles" ? netAmount : null,
    canBuy,
    profitable,
  };
}

function isNoKeysStartResponse(response) {
  if (!response || response.ok) {
    return false;
  }

  const data = response && response.data && typeof response.data === "object"
    ? response.data
    : {};
  const message = [
    data.message,
    data.error,
    data.code,
  ].filter(Boolean).join(" ").toLowerCase();

  return /\u043a\u043b\u044e\u0447|not_enough_keys|insufficient.*keys|no.*keys/i.test(message);
}

async function tryBuyBossKeys(client, bossId) {
  const payload = { bossId: Number(bossId) };
  const response = await client.bosses.buyKeys(payload);
  const data = response && response.data && typeof response.data === "object"
    ? response.data
    : {};
  const added = pickNumeric(
    data.added,
    data.addedKeys,
    data.keysAdded,
    data.deltaKeys,
    data.count,
    data.amount,
    null,
  );
  const spent = pickNumeric(
    data.spent,
    data.spentRubles,
    data.rublesSpent,
    data.price,
    data.priceRubles,
    data.cost,
    data.totalPrice,
    null,
  );

  return {
    ok: isSuccessfulGameResponse(response),
    payload,
    response,
    added,
    spent,
    pricePerKey: Number.isFinite(Number(spent)) && Number.isFinite(Number(added)) && Number(added) > 0
      ? Number(spent) / Number(added)
      : pickNumeric(data.pricePerKey, data.unitPrice, null),
    currency: data.currency || null,
    keyBossId: data.keyBossId ?? null,
    visibleBossId: data.visibleBossId ?? null,
    message: data.message || null,
  };
}

async function buyMissingBossKeys(client, bossId, missingKeys) {
  const attempts = [];
  let remaining = Math.max(0, Number(missingKeys) || 0);
  const maxAttempts = Math.max(1, remaining || 1) + 2;

  for (let attemptIndex = 0; attemptIndex < maxAttempts && remaining > 0; attemptIndex += 1) {
    const attempt = await tryBuyBossKeys(client, bossId);
    attempts.push({
      attemptIndex,
      ...attempt,
    });

    if (!attempt.ok) {
      break;
    }

    const added = Math.max(0, Number(attempt.added || 0));
    if (added <= 0) {
      break;
    }

    remaining = Math.max(0, remaining - added);
  }

  const purchasedKeys = attempts.reduce(
    (sum, attempt) => sum + Math.max(0, Number(attempt.added || 0)),
    0,
  );
  const spentRubles = attempts.reduce((sum, attempt) => {
    const spent = Number(attempt.spent);
    return sum + (Number.isFinite(spent) && spent > 0 ? spent : 0);
  }, 0);
  const lastAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
  const success = remaining === 0 || purchasedKeys > 0;
  const reason = remaining === 0
    ? "covered_missing_keys"
    : lastAttempt && !lastAttempt.ok
      ? "buy_request_failed"
      : purchasedKeys > 0
        ? "partial_buy"
        : "buy_zero_result";

  return {
    attempts,
    purchasedKeys,
    spentRubles,
    remainingKeys: remaining,
    success,
    reason,
  };
}

function parseBossTimestampMs(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    return value > 1_000_000_000_000 ? value : value * 1000;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
  }
  const raw = String(value).trim();
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) {
    return parsed;
  }
  const utcFallback = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)
    ? Date.parse(`${raw}Z`)
    : NaN;
  return Number.isFinite(utcFallback) ? utcFallback : null;
}

function parseBossCooldownReductionMs(value) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  const parts = String(value).trim().split(":").map(Number);
  if (parts.length !== 3 || !parts.every(Number.isFinite)) {
    return 0;
  }
  const [hours, minutes, seconds] = parts;
  return Math.max(0, ((hours * 60 + minutes) * 60 + seconds) * 1000);
}

function getBossMeleeStatSources(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  const session = source.session && typeof source.session === "object"
    ? source.session
    : null;
  const candidates = [
    source.weaponStatsEffective,
    session && session.weaponStatsEffective,
    source.weaponStats,
    session && session.weaponStats,
    source,
    session,
  ];
  const sources = [];
  const seen = new Set();

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    sources.push(candidate);
  }

  return sources;
}

function hasBossMeleeStatValue(value) {
  return value !== undefined && value !== null && value !== "";
}

function pickBossMeleeStatValue(sources, key, flatKey, nestedKey = null, cooldownField = null) {
  for (const source of Array.isArray(sources) ? sources : []) {
    if (flatKey && hasBossMeleeStatValue(source[flatKey])) {
      return source[flatKey];
    }

    const nested = nestedKey && source[nestedKey] && typeof source[nestedKey] === "object"
      ? source[nestedKey]
      : null;
    if (nested && hasBossMeleeStatValue(nested[key])) {
      return nested[key];
    }

    const cooldowns = source.meleeCooldowns && typeof source.meleeCooldowns === "object"
      ? source.meleeCooldowns
      : null;
    const cooldown = cooldowns && cooldowns[key] && typeof cooldowns[key] === "object"
      ? cooldowns[key]
      : null;
    if (cooldown && cooldownField && hasBossMeleeStatValue(cooldown[cooldownField])) {
      return cooldown[cooldownField];
    }
  }

  return null;
}

function buildBossMeleeCooldowns(payload, nowMs = Date.now()) {
  const source = payload && typeof payload === "object" ? payload : {};
  const statSources = getBossMeleeStatSources(source);
  const result = {};

  for (const [key, fields] of Object.entries(BOSS_MELEE_COOLDOWN_FIELDS)) {
    const lastUsedAtMs = parseBossTimestampMs(
      pickBossMeleeStatValue(statSources, key, fields.last, "lastUsedAt", "lastUsedAt"),
    );
    const effectiveCooldownSec = pickNumeric(
      pickBossMeleeStatValue(statSources, key, fields.cooldown, "cooldownSec", "cooldownSec"),
      null,
    );
    const cooldownMs = effectiveCooldownSec !== null && effectiveCooldownSec >= 0
      ? Number(effectiveCooldownSec) * 1000
      : Math.max(
          0,
          DEFAULT_BOSS_MELEE_COOLDOWN_MS
            - parseBossCooldownReductionMs(
              pickBossMeleeStatValue(statSources, key, fields.reduction, "cooldownReduction"),
            ),
        );
    const explicitReadyAtMs = parseBossTimestampMs(
      pickBossMeleeStatValue(statSources, key, "readyAt", "readyAt", "readyAt"),
    );
    const readyAtMs = lastUsedAtMs === null
      ? explicitReadyAtMs
      : lastUsedAtMs + cooldownMs;
    const remainingMs = readyAtMs === null
      ? 0
      : Math.max(0, readyAtMs - Number(nowMs || Date.now()));

    result[key] = {
      active: remainingMs > 0,
      cooldownSec: Math.max(0, Math.round(cooldownMs / 1000)),
      lastUsedAt: lastUsedAtMs === null ? null : new Date(lastUsedAtMs).toISOString(),
      readyAt: readyAtMs === null ? null : new Date(readyAtMs).toISOString(),
      remainingMs,
      restorePriceRubles: BOSS_MELEE_RESTORE_PRICE_RUBLES,
    };
  }

  return result;
}

function summarizeBossCheckSession(response) {
  const payload = response && response.data && typeof response.data === "object"
    ? response.data
    : {};
  const nestedSession = payload && payload.session && typeof payload.session === "object"
    ? payload.session
    : null;
  const directSession = !nestedSession && (
    payload.sessionId !== undefined
    || payload.bossId !== undefined
    || payload.mode !== undefined
    || payload.currentHp !== undefined
    || payload.baseHp !== undefined
  )
    ? payload
    : null;
  const session = nestedSession || directSession;
  const currentHp = session ? pickNumeric(session.currentHp) : null;
  const isCompleted = session
    ? Boolean(session.isCompleted) || (currentHp !== null && currentHp <= 0)
    : false;
  const explicitHasSession = payload.hasSession === undefined || payload.hasSession === null
    ? null
    : Boolean(payload.hasSession);
  const sessionLooksActive = Boolean(
    session
    && !isCompleted
    && (
      session.sessionId !== undefined && session.sessionId !== null && session.sessionId !== ""
      || session.bossId !== undefined && session.bossId !== null && session.bossId !== ""
      || currentHp !== null && currentHp > 0
    )
  );
  const hasSession = explicitHasSession === null
    ? sessionLooksActive
    : Boolean(explicitHasSession || sessionLooksActive);

  return {
    ok: isSuccessfulGameResponse(response),
    hasSession,
    hasReward: Boolean(payload.hasReward || payload.rewardReady || payload.claimReady || payload.canClaim),
    sessionId: session ? session.sessionId ?? null : null,
    bossId: session ? session.bossId ?? null : null,
    mode: session ? session.mode ?? null : null,
    currentHp,
    baseHp: session ? pickNumeric(session.baseHp) : null,
    maxHp: session ? pickNumeric(session.maxHp, session.baseHp) : null,
    personalDamage: session ? pickNumeric(session.personalDamage, session.personalRawDamage) : null,
    damageScaling: session ? normalizeDamageScaling(session.damageScaling ?? payload.damageScaling) : null,
    isCompleted,
    rewardClaimed: session ? Boolean(session.rewardClaimed) : false,
    endsAt: session ? session.endsAt ?? null : null,
    title: session ? session.title ?? null : null,
    meleeCooldowns: buildBossMeleeCooldowns(payload),
  };
}

function summarizeBossFriendDamage(response) {
  const payload = response && response.data && typeof response.data === "object"
    ? response.data
    : {};

  return {
    ok: isSuccessfulGameResponse(response),
    sessionId: payload.sessionId ?? null,
    itemsCount: Array.isArray(payload.items) ? payload.items.length : 0,
    isOver: payload.isOver === undefined ? null : Boolean(payload.isOver),
    currentHp: pickNumeric(payload.currentHp),
  };
}

function summarizeBossRewards(response) {
  const payload = response && response.data && typeof response.data === "object"
    ? response.data
    : {};
  const status = payload.status ?? null;
  const normalizedStatus = String(status || "").trim().toLowerCase();
  const ready = payload.ready === true
    || payload.hasReward === true
    || payload.rewardReady === true
    || payload.claimReady === true
    || payload.canClaim === true
    || normalizedStatus === "ready"
    || normalizedStatus === "claim_ready"
    || normalizedStatus === "reward_ready"
    || normalizedStatus === "can_claim";
  const rewardsPayload = resolveBossRewardPayload(payload);

  return {
    ok: isSuccessfulGameResponse(response),
    ready,
    status,
    bossId: ready && rewardsPayload ? rewardsPayload.bossId ?? null : null,
    sessionId: ready && rewardsPayload ? rewardsPayload.sessionId ?? null : null,
    readyAt: payload.readyAt ?? null,
    retryAfterMs: pickNumeric(payload.retryAfterMs),
  };
}

function buildBossRuntimeFailureReason(response, fallback = "request_failed") {
  const message = getGameResponseMessage(response);
  if (message) {
    return message;
  }
  if (response && response.status) {
    return `HTTP ${response.status}`;
  }
  return fallback;
}

function getGameResponsePayload(response) {
  return response && response.data && typeof response.data === "object"
    ? response.data
    : {};
}

function getGameResponseMessage(response) {
  const payload = getGameResponsePayload(response);
  const message = pickString(
    payload.message,
    payload.error,
    payload.reason,
    payload.code,
    payload.errorCode,
    null,
  );
  return message === null ? null : String(message);
}

function isMeleeBossActionType(type) {
  return MELEE_BOSS_ACTION_KEYS.has(String(type || "").trim());
}

function isBossConsumableActionType(type) {
  return BOSS_CONSUMABLE_ACTION_KEYS.has(String(type || "").trim());
}

function isBossConsumableShortageResponse(response, type) {
  if (isSuccessfulGameResponse(response) || !isBossConsumableActionType(type)) {
    return false;
  }

  const payload = getGameResponsePayload(response);
  const text = [
    payload.message,
    payload.error,
    payload.reason,
    payload.code,
    payload.errorCode,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const weaponType = String(type || "").trim().toLowerCase();
  const mentionsWeapon = weaponType && text.includes(weaponType);
  const shortage = payload.insufficient === true
    || payload.notEnough === true
    || /not_?enough|insufficient|out_?of_?stock/.test(text)
    || text.includes("\u043d\u0435\u0434\u043e\u0441\u0442\u0430\u0442\u043e\u0447");

  return Boolean(shortage && mentionsWeapon);
}

function getBossConsumablePurchaseCount(item) {
  const count = pickNumeric(item && item.payload ? item.payload.count : null);
  return count !== null && count > 0 ? Math.floor(count) : 1;
}

async function tryBuyBossConsumable(client, item, requestOptions = {}) {
  const weaponType = String(item && item.type ? item.type : "").trim();
  if (!isBossConsumableActionType(weaponType)) {
    return {
      attempted: false,
      ok: false,
      weaponType: weaponType || null,
      count: null,
      message: "not_a_consumable",
    };
  }

  const count = getBossConsumablePurchaseCount(item);
  const response = await client.bosses.buyWeapon({ weaponType, count }, requestOptions);
  const payload = getGameResponsePayload(response);
  const unitPrice = pickNumeric(
    payload.unitPrice,
    payload.pricePerItem,
    payload.pricePerWeapon,
    BOSS_CONSUMABLE_PRICES_RUBLES[weaponType],
    null,
  );
  const explicitSpent = pickNumeric(
    payload.spent,
    payload.spentRubles,
    payload.rublesSpent,
    payload.totalPrice,
    payload.totalCost,
    null,
  );
  const spent = explicitSpent !== null
    ? explicitSpent
    : unitPrice !== null
      ? unitPrice * count
      : null;
  const currency = normalizeCurrencyCode(
    pickString(payload.currency, payload.spentCurrency, payload.priceCurrency, "rubles"),
  ) || "rubles";
  return {
    attempted: true,
    ok: isSuccessfulGameResponse(response),
    weaponType,
    count,
    unitPrice,
    spent,
    currency,
    estimated: explicitSpent === null && spent !== null,
    message: getGameResponseMessage(response),
  };
}

function resolveBossRewardPayload(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  if (value.rewards && typeof value.rewards === "object") {
    return value.rewards;
  }
  if (value.data && typeof value.data === "object") {
    const nested = resolveBossRewardPayload(value.data);
    if (nested) {
      return nested;
    }
  }
  return (
    Array.isArray(value.reward)
    || Array.isArray(value.items)
    || Array.isArray(value.tattoos)
    || Array.isArray(value.clothing)
    || Array.isArray(value.cameras)
    || Array.isArray(value.stashGearReward)
    || Array.isArray(value.stashGear)
    || Array.isArray(value.weapons)
    || value.weapons && typeof value.weapons === "object"
    || Array.isArray(value.currencies)
    || value.globalReward && typeof value.globalReward === "object"
    || value.bossId !== undefined
    || value.authority !== undefined
    || value.keys !== undefined
  )
    ? value
    : null;
}

function summarizeBossClaimRewards(rewards) {
  const source = resolveBossRewardPayload(rewards) || rewards;
  if (!source || typeof source !== "object") {
    return null;
  }

  const toItem = (item, idFields = [], fallbackType = null) => {
    if (!item || typeof item !== "object") {
      return null;
    }
    const id = idFields
      .map((field) => item[field])
      .find((value) => value !== null && value !== undefined && value !== "") ?? null;
    return {
      type: pickString(item.type, item.kind, fallbackType, null),
      id,
      name: pickString(item.name, item.title, null),
      amount: pickNumeric(item.amount, item.qty, item.count, null),
    };
  };
  const items = [
    ...(Array.isArray(source.reward) ? source.reward : [])
      .map((item) => toItem(item, ["id", "tattooId", "clothingId", "cameraId", "rewardId"])),
    ...(Array.isArray(source.items) ? source.items : [])
      .map((item) => toItem(item, ["id", "tattooId", "clothingId", "cameraId", "rewardId", "itemId"])),
    ...(Array.isArray(source.tattoos) ? source.tattoos : [])
      .map((item) => toItem(item, ["id", "tattooId", "rewardId"], "tattoo")),
    ...(Array.isArray(source.clothing) ? source.clothing : [])
      .map((item) => toItem(item, ["id", "clothingId", "rewardId"], "clothing")),
    ...(Array.isArray(source.cameras) ? source.cameras : [])
      .map((item) => toItem(item, ["id", "cameraId", "rewardId"], "camera")),
  ].filter(Boolean);
  const stashGear = [
    ...(Array.isArray(source.stashGearReward) ? source.stashGearReward : [])
      .map((item) => toItem(item, ["id", "gearId", "itemId"])),
    ...(Array.isArray(source.stashGear) ? source.stashGear : [])
      .map((item) => toItem(item, ["id", "gearId", "itemId"], "stash")),
  ].filter(Boolean);
  const globalReward = source.globalReward && typeof source.globalReward === "object"
    ? source.globalReward
    : {};
  const currencies = [
    ...(Array.isArray(globalReward.currencies) ? globalReward.currencies : []),
    ...(Array.isArray(source.currencies) ? source.currencies : []),
  ]
    .map((currency) => {
      if (!currency || typeof currency !== "object") {
        return null;
      }
      return {
        type: pickString(currency.type, currency.currency, currency.name, null),
        amount: pickNumeric(currency.amount, currency.qty, currency.count, null),
      };
    })
    .filter(Boolean);
  const collectWeapons = (value) => {
    if (Array.isArray(value)) {
      return value;
    }
    if (value && typeof value === "object") {
      return Object.entries(value).map(([type, amount]) => ({ type, amount }));
    }
    return [];
  };
  const weapons = collectWeapons(source.weapons)
    .map((item) => toItem(
      item,
      ["id", "weaponId"],
      pickString(item && item.type, item && item.weaponType, "weapon"),
    ))
    .filter(Boolean);
  const authority = pickNumeric(globalReward.authority, source.authority, null);
  const keys = pickNumeric(globalReward.keys, source.keys, null);
  const stashCount = pickNumeric(
    source.stashCount,
    source.stash && typeof source.stash === "object" ? source.stash.count : null,
    source.stash && typeof source.stash === "object" ? source.stash.amount : null,
    typeof source.stash === "number" ? source.stash : null,
    null,
  );

  if (
    items.length === 0
    && stashGear.length === 0
    && weapons.length === 0
    && currencies.length === 0
    && authority === null
    && keys === null
    && stashCount === null
  ) {
    return null;
  }

  const summary = {
    bossId: source.bossId ?? null,
    title: pickString(source.title, null),
    mode: pickString(source.mode, null),
    items,
    stashGear,
    currencies,
    authority,
    keys,
  };
  if (weapons.length > 0) {
    summary.weapons = weapons;
  }
  if (stashCount !== null) {
    summary.stashCount = stashCount;
  }
  return summary;
}

function summarizeBossHitCombo(payload) {
  const combo = payload && payload.combo && typeof payload.combo === "object"
    ? payload.combo
    : null;
  if (!combo) {
    return null;
  }

  const summary = {
    selectedType: pickString(combo.selectedType, combo.type, null),
    progress: pickNumeric(combo.progress, null),
    required: pickNumeric(combo.required, combo.length, null),
    lastOutcome: pickString(combo.lastOutcome, combo.outcome, null),
  };
  return summary.selectedType !== null
    || summary.progress !== null
    || summary.required !== null
    || summary.lastOutcome !== null
    ? summary
    : null;
}

function summarizeBossComboReward(response) {
  const payload = getGameResponsePayload(response);
  const combo = payload.combo && typeof payload.combo === "object" ? payload.combo : null;
  const comboReward = payload.comboReward && typeof payload.comboReward === "object"
    ? payload.comboReward
    : combo && combo.comboReward && typeof combo.comboReward === "object"
      ? combo.comboReward
      : null;
  const zshReward = payload.zshReward && typeof payload.zshReward === "object"
    ? payload.zshReward
    : payload.zsh && typeof payload.zsh === "object"
      ? payload.zsh
      : combo && combo.zshReward && typeof combo.zshReward === "object"
        ? combo.zshReward
        : combo && combo.zsh && typeof combo.zsh === "object"
          ? combo.zsh
          : null;
  const zshDrops = Array.isArray(zshReward && zshReward.drops) ? zshReward.drops : [];

  if (!comboReward && zshDrops.length === 0) {
    return null;
  }

  const claimed = summarizeBossClaimRewards(comboReward);
  const knownWeaponTypes = new Set(["poison", "gunshot", "knife"]);
  const toItem = (item, fallbackType = null) => {
    if (!item || typeof item !== "object") {
      return null;
    }
    const type = pickString(
      item.type === "weapon" || item.type === "consumable" ? item.weaponType : null,
      item.type,
      item.weaponType,
      item.kind,
      fallbackType,
      null,
    );
    const id = ["id", "tattooId", "clothingId", "cameraId", "gearId", "rewardId", "itemId"]
      .map((field) => item[field])
      .find((value) => value !== null && value !== undefined && value !== "") ?? null;
    return {
      type,
      id,
      name: pickString(item.name, item.title, item.label, null),
      amount: pickNumeric(item.amount, item.qty, item.count, item.value, null),
    };
  };
  const appendUnique = (target, values) => {
    const known = new Set(target.map((value) => JSON.stringify(value)));
    for (const value of values) {
      if (!value || typeof value !== "object") {
        continue;
      }
      const key = JSON.stringify(value);
      if (!known.has(key)) {
        known.add(key);
        target.push(value);
      }
    }
  };
  const comboItems = [
    ...(Array.isArray(comboReward && comboReward.reward) ? comboReward.reward : [])
      .map((item) => toItem(item)),
    ...(Array.isArray(comboReward && comboReward.items) ? comboReward.items : [])
      .map((item) => toItem(item)),
    ...(Array.isArray(comboReward && comboReward.tattoos) ? comboReward.tattoos : [])
      .map((item) => toItem(item, "tattoo")),
    ...(Array.isArray(comboReward && comboReward.clothing) ? comboReward.clothing : [])
      .map((item) => toItem(item, "clothing")),
    ...(Array.isArray(comboReward && comboReward.cameras) ? comboReward.cameras : [])
      .map((item) => toItem(item, "camera")),
  ].filter(Boolean);
  const items = [];
  const weapons = [];
  for (const item of claimed ? claimed.items : []) {
    if (knownWeaponTypes.has(String(item.type || "").toLowerCase())) {
      appendUnique(weapons, [item]);
    } else {
      appendUnique(items, [item]);
    }
  }
  for (const item of comboItems) {
    if (knownWeaponTypes.has(String(item.type || "").toLowerCase())) {
      appendUnique(weapons, [item]);
    } else {
      appendUnique(items, [item]);
    }
  }

  const stashGear = [];
  appendUnique(stashGear, claimed ? claimed.stashGear : []);
  appendUnique(stashGear, [
    ...(Array.isArray(comboReward && comboReward.stashGear) ? comboReward.stashGear : []),
    ...zshDrops,
  ].map((item) => toItem(item, "stash")).filter(Boolean));

  const currencies = [];
  appendUnique(currencies, claimed ? claimed.currencies : []);
  appendUnique(currencies, (Array.isArray(comboReward && comboReward.currencies) ? comboReward.currencies : [])
    .map((currency) => {
      if (!currency || typeof currency !== "object") {
        return null;
      }
      return {
        type: pickString(currency.type, currency.currency, currency.name, null),
        amount: pickNumeric(currency.amount, currency.qty, currency.count, currency.value, null),
      };
    })
    .filter(Boolean));

  const collectWeapons = (source) => {
    if (Array.isArray(source)) {
      return source;
    }
    if (source && typeof source === "object") {
      return Object.entries(source).map(([type, amount]) => ({ type, amount }));
    }
    return [];
  };
  const rawWeapons = [
    ...collectWeapons(comboReward && comboReward.weapons),
    ...collectWeapons(comboReward && comboReward.weaponRewards),
  ]
    .map((weapon) => toItem(weapon, "weapon"))
    .filter(Boolean);
  appendUnique(weapons, rawWeapons);
  for (const weaponType of knownWeaponTypes) {
    const amount = pickNumeric(comboReward && comboReward[weaponType], null);
    if (amount !== null && amount !== 0) {
      appendUnique(weapons, [{ type: weaponType, id: null, name: null, amount }]);
    }
  }

  return {
    outcome: pickString(combo && combo.lastOutcome, payload.comboOutcome, payload.lastOutcome, null),
    items,
    stashGear,
    stashCount: pickNumeric(
      comboReward && comboReward.stash && comboReward.stash.count,
      comboReward && comboReward.stash && comboReward.stash.amount,
      comboReward && comboReward.stashCount,
      typeof (comboReward && comboReward.stash) === "number" ? comboReward.stash : null,
      null,
    ),
    currencies,
    weapons,
    authority: claimed ? claimed.authority : pickNumeric(comboReward && comboReward.authority, null),
    keys: claimed ? claimed.keys : pickNumeric(comboReward && comboReward.keys, null),
  };
}

function summarizeBossComboRun(result, configuredHits = 0) {
  const hits = (Array.isArray(result && result.cycles) ? result.cycles : [])
    .flatMap((cycle) => Array.isArray(cycle && cycle.hits) ? cycle.hits : []);
  const comboHits = hits.filter((hit) => hit && hit.combo && typeof hit.combo === "object");
  const lastCombo = comboHits.length > 0 ? comboHits[comboHits.length - 1].combo : null;
  const completed = comboHits.some((hit) => hit.combo.lastOutcome === "completed")
    || hits.some((hit) => hit && hit.comboReward && typeof hit.comboReward === "object");
  const haltedReason = result && typeof result === "object" ? result.haltedReason ?? null : null;
  let reason = null;
  if (!completed) {
    if (lastCombo && ["lose", "miss_lose"].includes(lastCombo.lastOutcome)) {
      reason = "combo_lost";
    } else if (["session_finished", "session_already_finished"].includes(haltedReason)) {
      reason = "boss_finished_before_combo_completed";
    } else if (hits.length === 0) {
      reason = "no_combo_hits_sent";
    } else {
      reason = haltedReason || "combo_not_completed";
    }
  }

  return {
    completed,
    configuredHits: Math.max(0, Number(configuredHits) || 0),
    sentHits: hits.length,
    progress: lastCombo ? lastCombo.progress ?? null : null,
    required: lastCombo ? lastCombo.required ?? null : null,
    lastOutcome: lastCombo ? lastCombo.lastOutcome ?? null : null,
    haltedReason,
    reason,
  };
}

function normalizeBossComboCurrencyKey(value) {
  const key = normalizeCurrencyCode(value);
  if (["ruble", "rub", "money"].includes(key)) {
    return "rubles";
  }
  return key;
}

function addBossComboResource(target, key, amount) {
  const normalizedKey = String(key || "").trim();
  const numeric = Number(amount);
  if (!normalizedKey || !Number.isFinite(numeric) || numeric === 0) {
    return;
  }
  target[normalizedKey] = (target[normalizedKey] || 0) + numeric;
}

function compactBossComboResources(resources) {
  return Object.fromEntries(
    Object.entries(resources || {})
      .filter(([, value]) => Number.isFinite(Number(value)) && Number(value) !== 0)
      .map(([key, value]) => [key, Number(value)]),
  );
}

function buildBossComboResourceNet(rewards, costs) {
  const net = {};
  const keys = new Set([
    ...Object.keys(rewards || {}),
    ...Object.keys(costs || {}),
  ]);
  for (const key of keys) {
    const value = Number(rewards && rewards[key] || 0) - Number(costs && costs[key] || 0);
    if (Number.isFinite(value) && value !== 0) {
      net[key] = value;
    }
  }
  return net;
}

function getBossComboResultHits(result) {
  return (Array.isArray(result && result.cycles) ? result.cycles : [])
    .flatMap((cycle) => Array.isArray(cycle && cycle.hits) ? cycle.hits : []);
}

function buildBossComboEconomy(result) {
  const hits = getBossComboResultHits(result);
  const weaponCosts = {};
  const currencyCosts = {};
  const weaponRewards = {};
  const currencyRewards = {};
  const purchases = {};
  let purchaseRubles = 0;
  let restoreRubles = 0;
  let estimated = false;
  let hasComboReward = false;

  for (const hit of hits) {
    const weaponType = String(hit && hit.type || "").trim().toLowerCase();
    if (hit && hit.ok !== false && BOSS_CONSUMABLE_ACTION_KEYS.has(weaponType)) {
      const count = Math.max(1, Math.floor(Number(hit.payload && hit.payload.count || 1) || 1));
      addBossComboResource(weaponCosts, weaponType, count);
    }

    const purchase = hit && hit.purchase;
    if (purchase && purchase.attempted && purchase.ok) {
      const purchasedWeapon = String(purchase.weaponType || weaponType).trim().toLowerCase();
      const count = Math.max(0, Math.floor(Number(purchase.count || 0) || 0));
      addBossComboResource(purchases, purchasedWeapon, count);
      const explicitSpent = pickNumeric(purchase.spent, null);
      const fallbackSpent = Number(BOSS_CONSUMABLE_PRICES_RUBLES[purchasedWeapon] || 0) * count;
      const spent = explicitSpent !== null ? explicitSpent : fallbackSpent;
      const currency = normalizeBossComboCurrencyKey(purchase.currency) || "rubles";
      if (spent > 0) {
        addBossComboResource(currencyCosts, currency, spent);
        if (currency === "rubles") {
          purchaseRubles += spent;
        }
      }
      estimated = estimated || purchase.estimated === true || explicitSpent === null;
    }

    const reward = hit && hit.comboReward;
    if (!reward || typeof reward !== "object") {
      continue;
    }
    hasComboReward = true;
    for (const weapon of Array.isArray(reward.weapons) ? reward.weapons : []) {
      const type = String(weapon && (weapon.type || weapon.weaponType) || "").trim().toLowerCase();
      addBossComboResource(weaponRewards, type, weapon && weapon.amount);
    }
    for (const currency of Array.isArray(reward.currencies) ? reward.currencies : []) {
      const type = normalizeBossComboCurrencyKey(
        currency && (currency.type || currency.currency || currency.name),
      );
      addBossComboResource(currencyRewards, type, currency && currency.amount);
    }
    addBossComboResource(currencyRewards, "authority", reward.authority);
    addBossComboResource(currencyRewards, "keys", reward.keys);
  }

  const restore = result && result.restore && typeof result.restore === "object"
    ? result.restore
    : {};
  const restoreCurrencies = restore.spentByCurrency && typeof restore.spentByCurrency === "object"
    ? restore.spentByCurrency
    : {};
  const restoreEntries = Object.entries(restoreCurrencies)
    .filter(([, amount]) => Number.isFinite(Number(amount)) && Number(amount) > 0);
  for (const [currency, amount] of restoreEntries) {
    const normalizedCurrency = normalizeBossComboCurrencyKey(currency) || "rubles";
    addBossComboResource(currencyCosts, normalizedCurrency, Number(amount));
    if (normalizedCurrency === "rubles") {
      restoreRubles += Number(amount);
    }
  }
  if (restoreEntries.length === 0 && Number(restore.succeeded || 0) > 0) {
    restoreRubles = Math.max(0, Number(restore.succeeded || 0)) * BOSS_MELEE_RESTORE_PRICE_RUBLES;
    addBossComboResource(currencyCosts, "rubles", restoreRubles);
    estimated = true;
  }

  const costs = {
    weapons: compactBossComboResources(weaponCosts),
    currencies: compactBossComboResources(currencyCosts),
  };
  const rewards = {
    weapons: compactBossComboResources(weaponRewards),
    currencies: compactBossComboResources(currencyRewards),
  };
  const net = {
    weapons: buildBossComboResourceNet(rewards.weapons, costs.weapons),
    currencies: buildBossComboResourceNet(rewards.currencies, costs.currencies),
  };
  const totalRubles = Number(costs.currencies.rubles || 0);

  return {
    measured: hits.length > 0,
    hasComboReward,
    costs,
    rewards,
    net,
    purchases: compactBossComboResources(purchases),
    rubles: {
      total: totalRubles,
      purchases: purchaseRubles,
      cooldowns: restoreRubles,
    },
    estimated,
  };
}

function resolveBossComboElapsedMs(result) {
  const timing = result && result.timing && typeof result.timing === "object"
    ? result.timing
    : {};
  const comboTiming = result && result.comboTiming && typeof result.comboTiming === "object"
    ? result.comboTiming
    : {};
  return normalizeElapsedMs(
    comboTiming.elapsedMs
      ?? timing.comboElapsedMs
      ?? timing.hitSequenceElapsedMs
      ?? (result && result.elapsedMs),
  );
}

function isBossCooldownBlockedResponse(response) {
  if (isSuccessfulGameResponse(response)) {
    return false;
  }

  const payload = getGameResponsePayload(response);
  if (payload.cooldownActive === true || payload.onCooldown === true) {
    return true;
  }

  const text = [
    payload.message,
    payload.error,
    payload.reason,
    payload.code,
    payload.errorCode,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (
    /cooldown|on_?cooldown|cooldown_active|weapon_?cooldown|weapon_?not_?ready/.test(text)
    || text.includes("\u043f\u0435\u0440\u0435\u0437\u0430\u0440")
    || text.includes("\u043e\u0442\u043a\u0430\u0442")
    || text.includes("\u043a\u0434")
  ) {
    return true;
  }

  return /cooldown|on_?cooldown|cooldown_active|weapon_?cooldown|weapon_?not_?ready|перезар|откат|кд/.test(text);
}

function isBossRateLimitedResponse(response) {
  if (Number(response && response.status) === 429) {
    return true;
  }
  const text = String(getGameResponseMessage(response) || "").toLowerCase();
  return /too many requests|rate.?limit|\b429\b/.test(text);
}

function toRestoreFreeHitWeaponType(value) {
  try {
    const normalizedType = normalizeBossActionType(value);
    return RESTORE_FREE_HIT_WEAPON_TYPE_BY_KEY[normalizedType] || null;
  } catch (error) {
    void error;
    return null;
  }
}

function summarizeRestoreFreeHitAttempt(response, payload) {
  const data = getGameResponsePayload(response);
  const spent = pickNumeric(
    data.spent,
    data.spentRubles,
    data.rublesSpent,
    data.price,
    data.priceRubles,
    data.cost,
    data.totalPrice,
    data.amountSpent,
    null,
  );
  const currency = normalizeCurrencyCode(
    pickString(data.currency, data.spentCurrency, data.priceCurrency, "rubles"),
  ) || "rubles";

  return {
    ok: isSuccessfulGameResponse(response),
    payload,
    status: response ? response.status : null,
    message: getGameResponseMessage(response),
    spent: spent !== null ? Number(spent) : null,
    currency,
    response,
  };
}

async function tryRestoreBossMeleeCooldown(client, item, requestOptions = {}) {
  const weaponType = toRestoreFreeHitWeaponType(item?.type);
  if (!weaponType) throw new Error("Неизвестный рукопашный удар.");
  const payload = { weaponType };
  // The game accepts one exact enum. A second payload can charge for the same cooldown twice.
  const response = await client.bosses.restoreFreeHit(payload, {
    ...requestOptions, retryOnAuth: false, retryOnRateLimit: false,
  });
  const attempt = summarizeRestoreFreeHitAttempt(response, payload);
  const spentByCurrency = {};
  if (attempt.ok && attempt.spent > 0) spentByCurrency[attempt.currency || "rubles"] = attempt.spent;
  return {
    ok: attempt.ok,
    attempts: [attempt],
    selectedAttempt: attempt,
    message: attempt.message,
    spentByCurrency,
    spentTotal: Object.values(spentByCurrency).reduce((sum, value) => sum + Number(value || 0), 0),
  };
}

async function loadBossRuntimeSnapshot(client, bossId) {
  const query = bossId === null || bossId === undefined ? null : { bossId };
  const sessionResponse = await client.bosses.checkSession(query);
  const session = summarizeBossCheckSession(sessionResponse);

  if (!session.ok) {
    return {
      sessionResponse,
      friendDamageResponse: null,
      rewardsResponse: null,
      summary: {
        ok: false,
        stateReliable: false,
        stateUnknown: true,
        unknownReason: buildBossRuntimeFailureReason(sessionResponse, "check_session_failed"),
        bossId: bossId ?? null,
        sessionId: null,
        hasSession: null,
        hasReward: false,
        rewardReady: false,
        rewardClaimed: false,
        isCompleted: false,
        currentHp: null,
        baseHp: null,
        maxHp: null,
        mode: null,
        personalDamage: null,
        friendDamageItemsCount: 0,
        rewardStatus: null,
        rewardBossId: null,
        rewardSessionId: null,
        rewardReadyAt: null,
        rewardRetryAfterMs: null,
        endsAt: null,
        title: null,
        meleeCooldowns: {},
      },
    };
  }

  const friendDamageResponse = session.hasSession || bossId !== null && bossId !== undefined
    ? await client.bosses.friendDamage(query)
    : null;
  const friendDamage = summarizeBossFriendDamage(friendDamageResponse);
  const friendDamageReliable = Boolean(friendDamageResponse) && friendDamage.ok;
  const currentHp = pickNumeric(
    session.currentHp,
    friendDamageReliable ? friendDamage.currentHp : null,
  );
  const isCompleted = session.isCompleted
    || (friendDamageReliable && friendDamage.isOver === true)
    || (currentHp !== null && currentHp === 0);
  const hasActiveSession = Boolean(session.hasSession && !isCompleted);
  const rewardsResponse = hasActiveSession && !session.hasReward ? null : await client.bosses.rewards();
  const rewards = summarizeBossRewards(rewardsResponse);
  const rewardsReliable = Boolean(rewardsResponse) && rewards.ok;
  const sessionRewardReady = Boolean(
    session.hasReward
    || (session.hasSession && isCompleted && !session.rewardClaimed)
  );
  const processing = !hasActiveSession && rewardsReliable && rewards.status === "not_ready";
  const rewardReady = !processing && (sessionRewardReady || (!hasActiveSession && rewardsReliable && rewards.ready));
  const unknownRewards = !hasActiveSession && !sessionRewardReady && !rewardsReliable;
  const rewardSource = processing || (!hasActiveSession && rewardsReliable && rewards.ready && rewards.bossId)
    ? rewards
    : sessionRewardReady
    ? {
        status: "ready",
        bossId: session.bossId ?? bossId ?? null,
        sessionId: session.sessionId,
        readyAt: null,
        retryAfterMs: null,
      }
    : !hasActiveSession && rewardsReliable && rewards.ready
      ? rewards
      : null;

  return {
    sessionResponse,
    friendDamageResponse,
    rewardsResponse,
    summary: {
      ok: !unknownRewards,
      stateReliable: !unknownRewards,
      stateUnknown: unknownRewards,
      unknownReason: unknownRewards ? buildBossRuntimeFailureReason(rewardsResponse, "reward_check_failed") : null,
      bossId: session.bossId ?? bossId ?? null,
      sessionId: session.sessionId,
      hasSession: hasActiveSession,
      // Pending rewards from bootstrap are global, never attach them to a different active fight.
      hasReward: processing || rewardReady,
      rewardReady,
      rewardClaimed: session.rewardClaimed,
      isCompleted,
      currentHp,
      baseHp: session.baseHp,
      maxHp: session.maxHp,
      mode: session.mode,
      personalDamage: session.personalDamage,
      damageScaling: session.damageScaling,
      friendDamageItemsCount: friendDamageReliable ? friendDamage.itemsCount : 0,
      rewardStatus: rewardSource ? rewardSource.status : null,
      rewardBossId: rewardSource ? rewardSource.bossId : null,
      rewardSessionId: rewardSource ? rewardSource.sessionId : null,
      rewardReadyAt: rewardSource ? rewardSource.readyAt : null,
      rewardRetryAfterMs: rewardSource ? rewardSource.retryAfterMs : null,
      endsAt: session.endsAt,
      title: session.title,
      meleeCooldowns: session.meleeCooldowns,
    },
  };
}

async function loadBossRuntimeSnapshotLite(client, bossId) {
  const query = bossId === null || bossId === undefined ? null : { bossId };
  const sessionResponse = await client.bosses.checkSession(query, { throttle: false });
  const session = summarizeBossCheckSession(sessionResponse);

  if (!session.ok) {
    return {
      sessionResponse,
      friendDamageResponse: null,
      rewardsResponse: null,
      summary: {
        ok: false,
        stateReliable: false,
        stateUnknown: true,
        unknownReason: buildBossRuntimeFailureReason(sessionResponse, "check_session_failed"),
        bossId: bossId ?? null,
        sessionId: null,
        hasSession: null,
        hasReward: false,
        rewardReady: false,
        rewardClaimed: false,
        isCompleted: false,
        currentHp: null,
        baseHp: null,
        maxHp: null,
        mode: null,
        personalDamage: null,
        friendDamageItemsCount: 0,
        rewardStatus: null,
        rewardBossId: null,
        rewardSessionId: null,
        rewardReadyAt: null,
        rewardRetryAfterMs: null,
        endsAt: null,
        title: null,
        meleeCooldowns: {},
      },
    };
  }

  const currentHp = pickNumeric(session.currentHp);
  const isCompleted = session.isCompleted || (currentHp !== null && currentHp <= 0);
  const hasActiveSession = Boolean(session.hasSession && !isCompleted);
  const rewardReady = Boolean(
    session.hasReward
    || (session.hasSession && isCompleted && !session.rewardClaimed)
  );

  return {
    sessionResponse,
    friendDamageResponse: null,
    rewardsResponse: null,
    summary: {
      ok: true,
      stateReliable: true,
      stateUnknown: false,
      unknownReason: null,
      bossId: session.bossId ?? bossId ?? null,
      sessionId: session.sessionId,
      hasSession: hasActiveSession,
      hasReward: rewardReady,
      rewardReady,
      rewardClaimed: session.rewardClaimed,
      isCompleted,
      currentHp,
      baseHp: session.baseHp,
      maxHp: session.maxHp,
      mode: session.mode,
      personalDamage: session.personalDamage,
      damageScaling: session.damageScaling,
      friendDamageItemsCount: 0,
      rewardStatus: rewardReady ? "ready" : null,
      rewardBossId: rewardReady ? session.bossId ?? bossId ?? null : null,
      rewardSessionId: rewardReady ? session.sessionId : null,
      rewardReadyAt: null,
      rewardRetryAfterMs: null,
      endsAt: session.endsAt,
      title: session.title,
      meleeCooldowns: session.meleeCooldowns,
    },
  };
}

function markBossRewardSettlementPending(snapshot, bossId, observedSummary = null) {
  const currentSummary = getBossAutomationSummaryFrom(snapshot) || {};
  const observed = observedSummary && typeof observedSummary === "object" ? observedSummary : {};
  return {
    ...(snapshot && typeof snapshot === "object" ? snapshot : {}),
    summary: {
      ...observed,
      ...currentSummary,
      bossId: pickNumeric(currentSummary.bossId, observed.bossId, bossId, null),
      sessionId: currentSummary.sessionId ?? observed.sessionId ?? null,
      hasSession: false,
      isCompleted: true,
      stateReliable: false,
      stateUnknown: true,
      unknownReason: "reward_settlement_pending",
    },
  };
}

async function settleBossRewardClaim(client, bossId, initialSnapshot, options = {}) {
  const claimWhenReady = options.claimWhenReady !== false;
  const forceClaimOnCompletion = options.forceClaimOnCompletion !== false;
  const refreshAfterClaim = options.refreshAfterClaim !== false;
  const observedSummary = options.observedSummary && typeof options.observedSummary === "object"
    ? options.observedSummary
    : getBossAutomationSummaryFrom(initialSnapshot);
  const completionObserved = options.completionObserved === true
    || isBossAutomationSummaryFinished(observedSummary)
    || isBossAutomationSummaryFinished(getBossAutomationSummaryFrom(initialSnapshot));
  const retryDelaysMs = Array.isArray(options.retryDelaysMs) && options.retryDelaysMs.length > 0
    ? options.retryDelaysMs.map((value) => Math.max(0, Number(value) || 0))
    : BOSS_REWARD_SETTLE_RETRY_DELAYS_MS;
  const wait = typeof options.wait === "function" ? options.wait : sleep;
  const loadSnapshot = typeof options.loadSnapshot === "function"
    ? options.loadSnapshot
    : (targetBossId) => loadBossRuntimeSnapshot(client, targetBossId);
  let snapshot = initialSnapshot;
  let claim = null;
  let attempts = 0;

  if (!claimWhenReady) {
    return { snapshot, claim, completionObserved, pending: false, attempts };
  }

  for (let index = 0; index < retryDelaysMs.length; index += 1) {
    if (index > 0) {
      const delayMs = retryDelaysMs[index];
      if (delayMs > 0) {
        await wait(delayMs);
      }
      snapshot = await loadSnapshot(bossId) || snapshot;
    }

    const summary = getBossAutomationSummaryFrom(snapshot) || {};
    if (summary.rewardClaimed === true) {
      return { snapshot, claim, completionObserved, pending: false, attempts };
    }
    if (summary.hasSession === true && !isBossAutomationSummaryFinished(summary)) {
      return { snapshot, claim, completionObserved, pending: false, attempts };
    }

    if (summary.rewardStatus === "not_ready") continue;
    const rewardReady = summary.rewardReady === true || summary.hasReward === true;
    if (!completionObserved && !rewardReady) {
      return { snapshot, claim, completionObserved, pending: false, attempts };
    }
    const forceClaim = forceClaimOnCompletion
      && completionObserved
      && (index === 0 || index === retryDelaysMs.length - 1);
    if (!rewardReady && !forceClaim) {
      continue;
    }

    const response = await client.bosses.claim(undefined, {
      expectedBossId: bossId,
      expectedSessionId: observedSummary?.sessionId || summary.sessionId,
    });
    attempts += 1;
    if (refreshAfterClaim) {
      const refreshedSnapshot = await loadSnapshot(bossId);
      if (refreshedSnapshot) {
        snapshot = refreshedSnapshot;
      }
    }
    claim = {
      ok: bossClaimSucceeded(response),
      response,
      rewards: summarizeBossClaimRewards(response),
      snapshot: getBossAutomationSummaryFrom(snapshot),
    };
    if (claim.ok) {
      return { snapshot, claim, completionObserved, pending: false, attempts };
    }
    if (response && [401, 403].includes(Number(response.status))) {
      break;
    }
  }

  const finalSummary = getBossAutomationSummaryFrom(snapshot) || {};
  const pending = completionObserved
    && finalSummary.rewardClaimed !== true
    && !(finalSummary.hasSession === true && !isBossAutomationSummaryFinished(finalSummary));
  if (pending) {
    snapshot = markBossRewardSettlementPending(snapshot, bossId, observedSummary);
  }
  return { snapshot, claim, completionObserved, pending, attempts };
}

function buildBossRewardSettlementTaskView(task) {
  if (!task) {
    return null;
  }
  return {
    key: task.key,
    bossId: task.bossId,
    sessionId: task.sessionId,
    startedAt: task.startedAt,
    attempts: task.attempts,
    item: summarizeBossAutomationItem(task.item),
  };
}

function clearBossRewardSettlementTask(task) {
  if (!task || bossRewardSettlementTasks.get(task.key) !== task) {
    return false;
  }
  bossRewardSettlementTasks.delete(task.key);
  if (bossAutomationRuntime.pendingReward && bossAutomationRuntime.pendingReward.key === task.key) {
    bossAutomationRuntime.pendingReward = null;
  }
  return true;
}

function reconcileBossRewardSettlementPending(runtime = bossAutomationRuntime, tasks = bossRewardSettlementTasks, now = Date.now()) {
  const pending = runtime.pendingReward;
  if (!pending) return null;
  const task = tasks.get(pending.key);
  if (task && now - Date.parse(task.startedAt) <= BOSS_REWARD_TASK_TIMEOUT_MS) return pending;
  // A late response from a cancelled task used to restore this flag forever.
  // Expired workers must also fail the identity check before their next POST.
  if (task) tasks.delete(pending.key);
  runtime.pendingReward = null;
  return null;
}

function doesBossRewardSettlementTaskMatch(task, bossId, sessionId = null) {
  if (!task) {
    return false;
  }
  const normalizedSessionId = String(sessionId || "").trim();
  if (normalizedSessionId) {
    return task.sessionId === normalizedSessionId;
  }
  const numericBossId = Number(bossId);
  return Number.isFinite(numericBossId) && numericBossId > 0 && task.bossId === numericBossId;
}

function clearMatchingBossRewardSettlementTask(bossId, sessionId = null) {
  for (const task of bossRewardSettlementTasks.values()) {
    if (doesBossRewardSettlementTaskMatch(task, bossId, sessionId)) {
      clearBossRewardSettlementTask(task);
    }
  }
}

async function runBossRewardSettlementTask(task) {
  await appendBossAutomationEvent("reward_settlement_scheduled", {
    bossId: task.bossId,
    sessionId: task.sessionId,
    item: summarizeBossAutomationItem(task.item),
  });

  let lastResponse = null;
  let lastSnapshot = null;
  for (let index = 0; index < BOSS_REWARD_BACKGROUND_RETRY_DELAYS_MS.length; index += 1) {
    await sleep(BOSS_REWARD_BACKGROUND_RETRY_DELAYS_MS[index]);
    if (bossRewardSettlementTasks.get(task.key) !== task) {
      return;
    }

    let snapshot;
    try {
      snapshot = await loadBossRuntimeSnapshot(task.client, task.bossId);
    } catch (error) {
      if (bossRewardSettlementTasks.get(task.key) !== task) return;
      task.lastError = getErrorMessage(error);
      bossAutomationRuntime.pendingReward = buildBossRewardSettlementTaskView(task);
      continue;
    }
    // Another request may have claimed the reward while this GET was in flight.
    if (bossRewardSettlementTasks.get(task.key) !== task) return;
    const summary = getBossAutomationSummaryFrom(snapshot) || {};
    lastSnapshot = snapshot;
    if (summary.rewardClaimed === true) {
      await recordBossAutomationClaimActivity({
        ok: true,
        status: 200,
        data: {
          success: true,
          bossId: task.bossId,
          sessionId: task.sessionId,
        },
      }, {
        claimOk: true,
        bossId: task.bossId,
        item: task.item,
        sessionId: task.sessionId,
      });
      clearBossRewardSettlementTask(task);
      clearBossAutomationSnooze();
      await appendBossAutomationEvent("reward_settlement_resolved", {
        bossId: task.bossId,
        sessionId: task.sessionId,
        reason: "already_claimed",
      });
      scheduleBossAutomationImmediateTick("reward_settlement_resolved");
      return;
    }

    if (summary.rewardStatus === "not_ready" || summary.stateUnknown) continue;
    const rewardReady = summary.hasReward === true || summary.rewardReady === true;
    const finalAttempt = index === BOSS_REWARD_BACKGROUND_RETRY_DELAYS_MS.length - 1;
    if (!rewardReady && !finalAttempt) {
      continue;
    }

    lastResponse = await task.client.bosses.claim(undefined, {
      expectedBossId: task.bossId,
      expectedSessionId: task.sessionId,
    });
    if (bossRewardSettlementTasks.get(task.key) !== task) return;
    task.attempts += 1;
    bossAutomationRuntime.pendingReward = buildBossRewardSettlementTaskView(task);
    if (bossClaimSucceeded(lastResponse)) {
      await recordBossAutomationClaimActivity(lastResponse, {
        claimOk: true,
        bossId: task.bossId,
        item: task.item,
        sessionId: task.sessionId,
      });
      clearBossRewardSettlementTask(task);
      clearBossAutomationSnooze();
      scheduleBossAutomationImmediateTick("reward_settlement_claimed");
      return;
    }
    if (lastResponse && [401, 403].includes(Number(lastResponse.status))) {
      break;
    }
  }

  if (lastResponse) {
    await recordBossAutomationClaimActivity(lastResponse, {
      claimOk: false,
      bossId: task.bossId,
      item: task.item,
      sessionId: task.sessionId,
      reason: getGameResponseMessage(lastResponse) || "reward settlement timeout",
    });
  } else {
    await appendBossAutomationEvent("reward_settlement_error", {
      bossId: task.bossId,
      sessionId: task.sessionId,
      item: summarizeBossAutomationItem(task.item),
      reason: task.lastError || "reward settlement timeout",
    });
  }
  clearBossRewardSettlementTask(task);
  if (markBossAutomationRewardSettlementExhausted(bossAutomationRuntime.lastStarted, task, lastSnapshot, lastResponse)) {
    await appendBossAutomationEvent("reward_settlement_exhausted", {
      bossId: task.bossId,
      sessionId: task.sessionId,
      reason: "no_session_or_reward_after_retries",
    });
  }
  scheduleBossAutomationImmediateTick("reward_settlement_finished");
}

function markBossAutomationRewardSettlementExhausted(started, task, snapshot, response) {
  const summary = getBossAutomationSummaryFrom(snapshot) || {};
  const message = getGameResponseMessage(response) || "";
  const status = response?.data?.status ?? response?.data?.data?.status;
  const confirmedEmpty = status === "no_reward"
    && (Number(response.status) === 409 || (response.ok && Number(response.status) === 200));
  const legacyEmpty = response?.ok && Number(response.status) === 200
    && !isSuccessfulGameResponse(response)
    && /Награда ещё не готова|reward[_ ]not[_ ]ready/i.test(message);
  if (!started || !task || summary.stateReliable !== true
    || summary.stateUnknown === true || summary.hasSession !== false
    || summary.hasReward !== false || summary.rewardReady !== false || summary.rewardStatus === "not_ready"
    || !(confirmedEmpty || legacyEmpty)) {
    return false;
  }
  const sessionId = pickString(started.settle && started.settle.sessionId,
    started.snapshot && started.snapshot.sessionId, null);
  const queueItemId = started.item && started.item.queueItemId;
  if (!(task.sessionId && sessionId === task.sessionId
    || queueItemId && task.item && queueItemId === task.item.queueItemId)) {
    return false;
  }
  // A disappeared fight may have expired or been claimed elsewhere. Do not
  // infer a successful reward, but do not recreate the same retry task forever.
  started.rewardSettlementExhaustedAt = new Date().toISOString();
  return true;
}

function scheduleBossRewardSettlement(client, bossId, initialSnapshot, options = {}) {
  const summary = getBossAutomationSummaryFrom(initialSnapshot) || {};
  const observedSummary = options.observedSummary && typeof options.observedSummary === "object"
    ? options.observedSummary
    : summary;
  const numericBossId = pickNumeric(summary.bossId, observedSummary.bossId, bossId, null);
  if (!client || numericBossId === null) {
    return null;
  }
  const sessionId = String(summary.sessionId || observedSummary.sessionId || "").trim() || null;
  const key = sessionId
    ? `session:${sessionId}`
    : `boss:${numericBossId}:${String(observedSummary.endsAt || "current")}`;
  const existing = bossRewardSettlementTasks.get(key);
  if (existing) {
    if (options.item) {
      existing.item = normalizeBossAutomationQueueEntry(options.item);
      bossAutomationRuntime.pendingReward = buildBossRewardSettlementTaskView(existing);
    }
    return buildBossRewardSettlementTaskView(existing);
  }

  const task = {
    key,
    bossId: numericBossId,
    sessionId,
    startedAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
    client,
    item: options.item
      ? normalizeBossAutomationQueueEntry(options.item)
      : findBossAutomationTrackedItem(numericBossId),
  };
  bossRewardSettlementTasks.set(key, task);
  bossAutomationRuntime.pendingReward = buildBossRewardSettlementTaskView(task);
  void runBossRewardSettlementTask(task).catch((error) => {
    if (bossRewardSettlementTasks.get(task.key) !== task) return;
    task.lastError = getErrorMessage(error);
    clearBossRewardSettlementTask(task);
    void appendBossAutomationEvent("reward_settlement_error", {
      bossId: task.bossId,
      sessionId: task.sessionId,
      item: summarizeBossAutomationItem(task.item),
      reason: task.lastError,
    }).catch(() => undefined);
    scheduleBossAutomationImmediateTick("reward_settlement_error");
  });
  return buildBossRewardSettlementTaskView(task);
}

function buildBossHitOutcome(item, response, previousSnapshot, nextSnapshot) {
  const payload = response && response.data && typeof response.data === "object"
    ? response.data
    : {};
  const previous = previousSnapshot && previousSnapshot.summary ? previousSnapshot.summary : {};
  const next = nextSnapshot && nextSnapshot.summary ? nextSnapshot.summary : {};
  const previousHp = pickNumeric(previous.currentHp);
  const nextHp = pickNumeric(
    payload.currentHp,
    payload.bossHp,
    payload.hp,
    next.currentHp,
  );
  const previousPersonalDamage = pickNumeric(previous.personalDamage);
  const nextPersonalDamage = pickNumeric(
    payload.personalDamage,
    payload.personalRawDamage,
    next.personalDamage,
  );
  const hpDelta = previousHp !== null && nextHp !== null ? previousHp - nextHp : null;
  const personalDamageDelta = previousPersonalDamage !== null && nextPersonalDamage !== null
    ? nextPersonalDamage - previousPersonalDamage
    : null;
  const directDamage = pickNumeric(payload.damage, payload.rawDamage, payload.hitDamage, payload.deltaDamage);
  const progressed = (hpDelta !== null && hpDelta > 0)
    || (personalDamageDelta !== null && personalDamageDelta > 0)
    || (directDamage !== null && directDamage > 0);

  return {
    type: item.type,
    payload: item.payload,
    ok: isSuccessfulGameResponse(response),
    status: response ? response.status : null,
    message: payload && typeof payload.message === "string" ? payload.message : null,
    currentHp: nextHp,
    previousHp,
    hpDelta,
    personalDamage: nextPersonalDamage,
    previousPersonalDamage,
    personalDamageDelta,
    directDamage,
    progressed,
    combo: summarizeBossHitCombo(payload),
    comboReward: summarizeBossComboReward(response),
    snapshot: nextSnapshot && nextSnapshot.summary ? nextSnapshot.summary : null,
  };
}

function isBossMeleeCooldownActiveAt(cooldown, nowMs = Date.now()) {
  if (!cooldown || typeof cooldown !== "object" || cooldown.active === false) {
    return false;
  }
  const readyAtMs = parseBossTimestampMs(cooldown.readyAt);
  if (readyAtMs !== null) {
    return readyAtMs > Number(nowMs || Date.now());
  }
  const remainingMs = pickNumeric(cooldown.remainingMs, null);
  if (remainingMs !== null) {
    return remainingMs > 0;
  }
  return cooldown.active === true;
}

function applyBossMeleeCooldownAfterHit(snapshot, item, hit, previousSnapshot = null, nowMs = Date.now(), refreshCooldown = false) {
  const key = String(item && item.type || hit && hit.type || "").trim();
  if (
    !snapshot
    || !snapshot.summary
    || !isMeleeBossActionType(key)
    || !hit
    || (hit.ok !== true && hit.progressed !== true)
  ) {
    return snapshot;
  }

  const summary = snapshot.summary;
  const currentHp = pickNumeric(hit.currentHp, summary.currentHp, null);
  if (summary.hasSession === false || summary.isCompleted === true || (currentHp !== null && currentHp <= 0)) {
    return snapshot;
  }

  const previousSummary = previousSnapshot && previousSnapshot.summary ? previousSnapshot.summary : {};
  const currentCooldowns = summary.meleeCooldowns && typeof summary.meleeCooldowns === "object"
    ? summary.meleeCooldowns
    : {};
  const previousCooldowns = previousSummary.meleeCooldowns && typeof previousSummary.meleeCooldowns === "object"
    ? previousSummary.meleeCooldowns
    : {};
  const currentCooldown = currentCooldowns[key] && typeof currentCooldowns[key] === "object"
    ? currentCooldowns[key]
    : {};
  const previousCooldown = previousCooldowns[key] && typeof previousCooldowns[key] === "object"
    ? previousCooldowns[key]
    : {};

  if (!refreshCooldown && isBossMeleeCooldownActiveAt(currentCooldown, nowMs)) {
    return snapshot;
  }

  const cooldownSec = pickNumeric(
    currentCooldown.cooldownSec,
    previousCooldown.cooldownSec,
    Math.round(DEFAULT_BOSS_MELEE_COOLDOWN_MS / 1000),
  );
  if (cooldownSec === null || cooldownSec <= 0) {
    return snapshot;
  }

  const startedAtMs = Number(nowMs || Date.now());
  const readyAtMs = startedAtMs + cooldownSec * 1000;
  const nextCooldown = {
    ...previousCooldown,
    ...currentCooldown,
    active: true,
    cooldownSec,
    lastUsedAt: new Date(startedAtMs).toISOString(),
    readyAt: new Date(readyAtMs).toISOString(),
    remainingMs: cooldownSec * 1000,
    optimisticUntil: new Date(startedAtMs + BOSS_HIT_SNAPSHOT_GRACE_MS).toISOString(),
    restorePriceRubles: pickNumeric(
      currentCooldown.restorePriceRubles,
      previousCooldown.restorePriceRubles,
      BOSS_MELEE_RESTORE_PRICE_RUBLES,
    ),
  };

  return {
    ...snapshot,
    summary: {
      ...summary,
      meleeCooldowns: {
        ...currentCooldowns,
        [key]: nextCooldown,
      },
    },
  };
}

function hasExplicitBossHitTypes(value) {
  if (value === undefined || value === null || value === "") {
    return false;
  }
  if (Array.isArray(value) && value.length === 0) {
    return false;
  }
  return true;
}

async function prepareFastActiveBossHitPlan(client, options = {}) {
  if (toBool(options.forceNew, false) || !hasExplicitBossHitTypes(options.types)) {
    return null;
  }

  const requestedBossId = pickNumeric(options.bossId);
  const sessionResponse = await client.bosses.checkSession(
    requestedBossId === null ? null : { bossId: requestedBossId },
    { throttle: false },
  );
  const session = summarizeBossCheckSession(sessionResponse);
  if (!session.ok || !session.hasSession || session.isCompleted) {
    return null;
  }

  const bossId = pickNumeric(session.bossId);
  if (bossId === null) {
    return null;
  }

  const currentHp = pickNumeric(session.currentHp);
  if (currentHp !== null && currentHp <= 0) {
    return null;
  }

  const requestedMismatch = requestedBossId !== null && requestedBossId !== bossId;
  const mode = pickString(session.mode, options.mode, null);
  const now = new Date().toISOString();
  const activeSession = {
    sessionId: session.sessionId,
    bossId,
    mode,
    startedAt: session.startedAt ?? null,
    endsAt: session.endsAt ?? null,
    isCompleted: session.isCompleted ?? false,
    baseHp: session.baseHp ?? null,
    maxHp: session.maxHp ?? session.baseHp ?? null,
    currentHp,
    phase: session.phase ?? null,
    title: session.title ?? null,
    personalDamage: session.personalDamage ?? null,
    personalRawDamage: session.personalRawDamage ?? null,
    maxSingleHitRaw: session.maxSingleHitRaw ?? null,
    iglaDamage: session.iglaDamage ?? null,
    rewardClaimed: session.rewardClaimed ?? null,
    meleeCooldowns: session.meleeCooldowns,
  };
  const selectedBoss = {
    id: bossId,
    title: session.title || `#${bossId}`,
    baseHp: session.baseHp ?? null,
    selectedMode: mode,
    selectedComboMode: null,
    currentSession: activeSession,
  };
  const sequence = parseBossHitSequence(options.types);

  return {
    generatedAt: now,
    action: "runner-hit",
    fastActiveSessionPlan: true,
    startPlan: {
      generatedAt: now,
      action: "reuse-active",
      reason: requestedMismatch ? "active_session_overrides_requested_boss" : "active_session_exists",
      requestedBossId: requestedMismatch ? requestedBossId : null,
      activeSession: {
        generatedAt: now,
        state: "active",
        sessionActive: true,
        claimReady: false,
        session: activeSession,
        activeBoss: selectedBoss,
        friendDamage: null,
        talentState: null,
        weaponStatsEffective: null,
      },
      selectedBoss,
      payload: null,
    },
    selectedBoss,
    selectedMode: mode,
    targetHp: currentHp ?? session.maxHp ?? session.baseHp ?? null,
    soloHitPlan: null,
    sequence,
    requests: sequence.map((type) => ({
      type,
      payload: buildBossUseWeaponPayload(type, null),
    })),
  };
}

function buildBossFastInitialSnapshot(plan) {
  const activeSession = plan && plan.startPlan && plan.startPlan.activeSession
    && plan.startPlan.activeSession.session
    ? plan.startPlan.activeSession.session
    : null;
  const selectedBoss = plan && plan.selectedBoss ? plan.selectedBoss : null;
  const mode = pickString(
    plan && plan.selectedMode,
    activeSession ? activeSession.mode : null,
    selectedBoss ? selectedBoss.selectedMode : null,
    null,
  );
  const bossId = pickNumeric(
    activeSession ? activeSession.bossId : null,
    selectedBoss ? selectedBoss.id : null,
    null,
  );
  const maxHp = pickNumeric(
    activeSession ? activeSession.maxHp : null,
    plan ? plan.targetHp : null,
    selectedBoss ? selectedBoss.baseHp : null,
    null,
  );
  const currentHp = pickNumeric(
    activeSession ? activeSession.currentHp : null,
    maxHp,
    null,
  );

  return {
    summary: {
      ok: true,
      stateReliable: true,
      stateUnknown: false,
      unknownReason: null,
      bossId,
      sessionId: activeSession ? activeSession.sessionId ?? null : null,
      hasSession: bossId !== null,
      hasReward: false,
      rewardReady: false,
      rewardClaimed: false,
      isCompleted: false,
      currentHp,
      baseHp: pickNumeric(
        activeSession ? activeSession.baseHp : null,
        selectedBoss ? selectedBoss.baseHp : null,
        null,
      ),
      maxHp,
      mode,
      personalDamage: pickNumeric(activeSession ? activeSession.personalDamage : null, 0, null),
      meleeCooldowns: activeSession && activeSession.meleeCooldowns
        ? activeSession.meleeCooldowns
        : {},
      friendDamageItemsCount: 0,
      rewardStatus: null,
      rewardBossId: null,
      rewardSessionId: null,
      rewardReadyAt: null,
      rewardRetryAfterMs: null,
      endsAt: activeSession ? activeSession.endsAt ?? null : null,
      title: pickString(
        activeSession ? activeSession.title : null,
        selectedBoss ? selectedBoss.title : null,
        null,
      ),
    },
  };
}

function buildBossSnapshotFromHitResponse(previousSnapshot, response) {
  const previousSummary = previousSnapshot && previousSnapshot.summary
    ? previousSnapshot.summary
    : {};
  const payload = getGameResponsePayload(response);
  const currentHp = pickNumeric(
    payload.currentHp,
    payload.bossHp,
    payload.hp,
    null,
  );
  const directDamage = pickNumeric(payload.damage, payload.rawDamage, payload.hitDamage, payload.deltaDamage);
  const previousHp = pickNumeric(previousSummary.currentHp);
  const inferredHp = currentHp !== null
    ? currentHp
    : previousHp !== null && directDamage !== null
      ? Math.max(0, previousHp - directDamage)
      : previousHp;
  const personalDamage = pickNumeric(
    payload.personalDamage,
    payload.personalRawDamage,
    previousSummary.personalDamage,
    null,
  );
  const completed = inferredHp !== null && inferredHp <= 0;

  return {
    summary: {
      ...previousSummary,
      currentHp: inferredHp,
      personalDamage,
      hasSession: completed ? false : previousSummary.hasSession,
      rewardReady: completed ? true : previousSummary.rewardReady,
      isCompleted: completed ? true : previousSummary.isCompleted,
    },
  };
}

async function executeBossRunnerLoop(client, plan, options = {}) {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const delayMs = options.delayMs ?? 0;
  const continueOnError = Boolean(options.continueOnError);
  const stopOnNoProgress = options.stopOnNoProgress !== false;
  const maxCycles = Math.max(1, Number(options.maxCycles) || 1);
  const claimWhenReady = Boolean(options.claimWhenReady);
  const autoRestoreMeleeCooldown = toBool(options.autoRestoreMeleeCooldown, true);
  const autoBuyMissingWeapons = toBool(options.autoBuyMissingWeapons, false);
  const fastMode = toBool(options.fastMode, false);
  const snapshotAfterEachHit = options.snapshotAfterEachHit === undefined
    ? !fastMode
    : toBool(options.snapshotAfterEachHit, true);
  const throttleWeaponRequests = options.throttleWeaponRequests === undefined
    ? !fastMode
    : toBool(options.throttleWeaponRequests, true);
  const rewardActivityItem = options.rewardActivityItem && typeof options.rewardActivityItem === "object"
    ? normalizeBossAutomationQueueEntry(options.rewardActivityItem)
    : null;
  const requestOptions = throttleWeaponRequests ? {} : { throttle: false, rateLimitRetries: 1 };
  const safeMeleeRequestOptions = { rateLimitRetries: 1 };
  const fastMeleeRequestOptions = { throttle: false, rateLimitRetries: 0 };
  const meleeAccelerationRequested = fastMode && !throttleWeaponRequests;
  const selectedBossId = plan.selectedBoss ? plan.selectedBoss.id : null;
  const result = {
    options: {
      delayMs,
      continueOnError,
      stopOnNoProgress,
      maxCycles,
      claimWhenReady,
      autoRestoreMeleeCooldown,
      autoBuyMissingWeapons,
      fastMode,
      snapshotAfterEachHit,
      throttleWeaponRequests,
    },
    plan,
    startResponse: null,
    initialSnapshot: null,
    cycles: [],
    restore: {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      spentByCurrency: {},
    },
    weaponPurchases: {
      attempted: 0,
      succeeded: 0,
      failed: 0,
    },
    meleeAcceleration: {
      requested: meleeAccelerationRequested,
      active: meleeAccelerationRequested,
      fastRequests: 0,
      fallbacks: 0,
      fallbackReason: null,
    },
    haltedReason: null,
    claim: null,
    rewardSettlement: null,
    finalSnapshot: null,
    elapsedMs: null,
    timing: {
      startedAt,
      finishedAt: null,
      elapsedMs: null,
      startAttackElapsedMs: null,
      hitsStartedAt: null,
      hitsFinishedAt: null,
      hitSequenceElapsedMs: null,
      comboFinishedAt: null,
      comboElapsedMs: null,
    },
  };
  let hitsStartedAtMs = null;
  let lastHitResponseAtMs = null;
  let comboFinishedAtMs = null;
  const finishResult = () => {
    const elapsedMs = normalizeElapsedMs(Date.now() - startedAtMs) ?? 0;
    result.elapsedMs = elapsedMs;
    result.timing.finishedAt = new Date().toISOString();
    result.timing.elapsedMs = elapsedMs;
    result.timing.hitsStartedAt = hitsStartedAtMs === null
      ? null
      : new Date(hitsStartedAtMs).toISOString();
    result.timing.hitsFinishedAt = lastHitResponseAtMs === null
      ? null
      : new Date(lastHitResponseAtMs).toISOString();
    result.timing.hitSequenceElapsedMs = hitsStartedAtMs === null || lastHitResponseAtMs === null
      ? null
      : normalizeElapsedMs(lastHitResponseAtMs - hitsStartedAtMs);
    result.timing.comboFinishedAt = comboFinishedAtMs === null
      ? null
      : new Date(comboFinishedAtMs).toISOString();
    result.timing.comboElapsedMs = hitsStartedAtMs === null || comboFinishedAtMs === null
      ? null
      : normalizeElapsedMs(comboFinishedAtMs - hitsStartedAtMs);
    return result;
  };
  const disableMeleeAcceleration = async (item, phase, response) => {
    if (!result.meleeAcceleration.active) {
      return;
    }
    const reason = `rate_limited_${phase}`;
    result.meleeAcceleration.active = false;
    result.meleeAcceleration.fallbacks += 1;
    result.meleeAcceleration.fallbackReason = reason;
    await logEvent("boss.melee_acceleration_fallback", {
      bossId: selectedBossId,
      weapon: item && item.type ? item.type : null,
      phase,
      status: response && response.status ? response.status : null,
      reason,
    });
  };
  const useMeleeWeapon = async (item) => {
    const accelerated = result.meleeAcceleration.active;
    if (accelerated) {
      result.meleeAcceleration.fastRequests += 1;
    }
    let response = await client.bosses.useWeapon(
      item.payload,
      accelerated ? fastMeleeRequestOptions : safeMeleeRequestOptions,
    );
    if (accelerated && isBossRateLimitedResponse(response)) {
      await disableMeleeAcceleration(item, "use_weapon", response);
      response = await client.bosses.useWeapon(item.payload, safeMeleeRequestOptions);
    }
    return response;
  };
  const restoreMeleeCooldown = async (item) => {
    const accelerated = result.meleeAcceleration.active;
    if (accelerated) {
      result.meleeAcceleration.fastRequests += 1;
    }
    let restore = await tryRestoreBossMeleeCooldown(
      client,
      item,
      accelerated ? fastMeleeRequestOptions : safeMeleeRequestOptions,
    );
    const wasRateLimited = restore.attempts.some((attempt) => isBossRateLimitedResponse(attempt.response));
    if (accelerated && !restore.ok && wasRateLimited) {
      await disableMeleeAcceleration(item, "restore_free_hit", restore.selectedAttempt && restore.selectedAttempt.response);
      restore = await tryRestoreBossMeleeCooldown(client, item, safeMeleeRequestOptions);
    }
    return restore;
  };
  const recordRestore = (restore) => {
    result.restore.attempted += 1;
    if (restore.ok) {
      result.restore.succeeded += 1;
      for (const [currency, amount] of Object.entries(restore.spentByCurrency || {})) {
        result.restore.spentByCurrency[currency] = (result.restore.spentByCurrency[currency] || 0) + Number(amount || 0);
      }
    } else {
      result.restore.failed += 1;
    }
  };

  if (plan.startPlan.action === "start-attack") {
    const startAttackStartedAtMs = Date.now();
    result.startResponse = await client.bosses.startAttack(plan.startPlan.payload, requestOptions);
    result.timing.startAttackElapsedMs = normalizeElapsedMs(Date.now() - startAttackStartedAtMs);
    if (!isSuccessfulGameResponse(result.startResponse)) {
      result.haltedReason = "start_attack_failed";
      result.finalSnapshot = await loadBossRuntimeSnapshot(client, selectedBossId);
      return finishResult();
    }
  }

  result.initialSnapshot = fastMode
    ? buildBossFastInitialSnapshot(plan)
    : await loadBossRuntimeSnapshot(client, selectedBossId);
  let currentSnapshot = result.initialSnapshot;

  if (currentSnapshot.summary.rewardReady) {
    result.haltedReason = "reward_ready_before_hits";
  }

  for (let cycleIndex = 0; cycleIndex < maxCycles && !result.haltedReason; cycleIndex += 1) {
    const cycle = {
      cycleIndex,
      hits: [],
      preSnapshot: currentSnapshot.summary,
      postSnapshot: null,
    };
    let cycleProgressed = false;

    if (currentSnapshot.summary.stateUnknown) {
      result.haltedReason = "state_unknown";
      cycle.postSnapshot = currentSnapshot.summary;
      result.cycles.push(cycle);
      break;
    }

    if (!currentSnapshot.summary.hasSession) {
      result.haltedReason = "no_active_session";
      cycle.postSnapshot = currentSnapshot.summary;
      result.cycles.push(cycle);
      break;
    }

    if (currentSnapshot.summary.rewardReady || currentSnapshot.summary.isCompleted) {
      result.haltedReason = "session_already_finished";
      cycle.postSnapshot = currentSnapshot.summary;
      result.cycles.push(cycle);
      break;
    }

    for (let hitIndex = 0; hitIndex < plan.requests.length; hitIndex += 1) {
      const item = plan.requests[hitIndex];
      const meleeAction = isMeleeBossActionType(item.type);
      const hitRequestOptions = meleeAction ? safeMeleeRequestOptions : requestOptions;
      if (hitsStartedAtMs === null) {
        hitsStartedAtMs = Date.now();
      }
      let restore = null;
      if (
        autoRestoreMeleeCooldown
        && meleeAction
        && isBossMeleeCooldownActiveAt(currentSnapshot.summary.meleeCooldowns?.[item.type], Date.now() + 1_000)
      ) {
        restore = await restoreMeleeCooldown(item);
        recordRestore(restore);
      }
      let response = meleeAction
        ? await useMeleeWeapon(item)
        : await client.bosses.useWeapon(item.payload, hitRequestOptions);
      let purchase = null;

      if (
        autoRestoreMeleeCooldown
        && meleeAction
        && isBossCooldownBlockedResponse(response)
        && !restore
      ) {
        restore = await restoreMeleeCooldown(item);
        recordRestore(restore);
        if (restore.ok) {
          response = await useMeleeWeapon(item);
        }
      }

      if (
        autoBuyMissingWeapons
        && isBossConsumableShortageResponse(response, item.type)
      ) {
        purchase = await tryBuyBossConsumable(client, item, { rateLimitRetries: 1 });
        result.weaponPurchases.attempted += 1;
        if (purchase.ok) {
          result.weaponPurchases.succeeded += 1;
          response = meleeAction
            ? await useMeleeWeapon(item)
            : await client.bosses.useWeapon(item.payload, hitRequestOptions);
        } else {
          result.weaponPurchases.failed += 1;
        }
      }

      lastHitResponseAtMs = Date.now();
      let nextSnapshot = snapshotAfterEachHit
        ? await loadBossRuntimeSnapshot(client, selectedBossId)
        : buildBossSnapshotFromHitResponse(currentSnapshot, response);
      const hit = buildBossHitOutcome(item, response, currentSnapshot, nextSnapshot);
      nextSnapshot = applyBossMeleeCooldownAfterHit(
        nextSnapshot,
        item,
        hit,
        currentSnapshot,
        lastHitResponseAtMs,
        Boolean(restore?.ok && !snapshotAfterEachHit),
      );
      hit.snapshot = nextSnapshot && nextSnapshot.summary ? nextSnapshot.summary : null;
      if (
        comboFinishedAtMs === null
        && (
          hit.comboReward
          || hit.combo && String(hit.combo.lastOutcome || "").toLowerCase() === "completed"
        )
      ) {
        comboFinishedAtMs = lastHitResponseAtMs;
      }
      hit.hitIndex = hitIndex;
      if (restore) {
        hit.restore = {
          attempted: true,
          ok: restore.ok,
          message: restore.message,
          spentByCurrency: restore.spentByCurrency,
          spentTotal: restore.spentTotal,
          attempts: restore.attempts.map((attempt) => ({
            ok: attempt.ok,
            status: attempt.status,
            payload: attempt.payload,
            message: attempt.message,
            spent: attempt.spent,
            currency: attempt.currency,
        })),
      };
      }
      if (purchase) {
        hit.purchase = purchase;
      }
      cycle.hits.push(hit);
      currentSnapshot = nextSnapshot;

      if (hit.progressed) {
        cycleProgressed = true;
      }

      if (!hit.ok && !continueOnError) {
        result.haltedReason = "hit_failed";
        break;
      }

      if (currentSnapshot.summary.rewardReady || currentSnapshot.summary.isCompleted) {
        result.haltedReason = "session_finished";
        break;
      }

      if (delayMs > 0 && hitIndex !== plan.requests.length - 1) {
        await sleep(delayMs);
      }
    }

    cycle.postSnapshot = currentSnapshot.summary;
    result.cycles.push(cycle);

    if (!result.haltedReason && stopOnNoProgress && !cycleProgressed) {
      result.haltedReason = "no_progress";
      break;
    }
  }

  const observedFinalSummary = getBossAutomationSummaryFrom(currentSnapshot);
  const completionObserved = isBossAutomationSummaryFinished(observedFinalSummary);
  const refreshedFinalSnapshot = snapshotAfterEachHit
    ? currentSnapshot
    : fastMode
      ? await loadBossRuntimeSnapshotLite(client, selectedBossId)
      : await loadBossRuntimeSnapshot(client, selectedBossId);
  const rewardSettlement = await settleBossRewardClaim(
    client,
    selectedBossId,
    refreshedFinalSnapshot,
    {
      claimWhenReady,
      completionObserved,
      observedSummary: observedFinalSummary,
      forceClaimOnCompletion: false,
      refreshAfterClaim: false,
    },
  );
  const backgroundSettlement = rewardSettlement.pending
    ? scheduleBossRewardSettlement(client, selectedBossId, rewardSettlement.snapshot, {
        observedSummary: observedFinalSummary,
        item: rewardActivityItem,
      })
    : null;
  result.finalSnapshot = rewardSettlement.snapshot;
  result.claim = rewardSettlement.claim;
  result.rewardSettlement = {
    completionObserved: rewardSettlement.completionObserved,
    pending: rewardSettlement.pending,
    attempts: rewardSettlement.attempts,
    background: backgroundSettlement,
  };
  currentSnapshot = result.finalSnapshot;

  if (!result.haltedReason) {
    result.haltedReason = "max_cycles_reached";
  }

  result.restore.spentTotal = Object.values(result.restore.spentByCurrency || {})
    .reduce((sum, value) => sum + Number(value || 0), 0);

  return finishResult();
}

async function withContext(sessionPath, callback, { retryOnRateLimit = true } = {}) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const session = await loadSessionSnapshot(resolvedSessionPath);
  const client = await createApiClient({ sessionPath: resolvedSessionPath, session, trackBossHistory: true, retryOnRateLimit });
  const selfUserId = String(
    session.telegram && session.telegram.initDataUnsafe && session.telegram.initDataUnsafe.user
      ? session.telegram.initDataUnsafe.user.id
      : "",
  );

  return callback({
    client,
    session,
    sessionPath: resolvedSessionPath,
    selfUserId: selfUserId || null,
  });
}

function getPobegDashboard(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    if (options.section === "top") return readPobegTop(client, selfUserId);
    if (options.section === "plan") {
      const costs = await readPrisonEnergyCostsCache(sessionPath, String(selfUserId));
      return readPobegPlan(client, selfUserId, costs);
    }
    return readPobeg(client, selfUserId, options);
  });
}

function runPobegAction(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => actPobeg(client, selfUserId, options));
}

function getSeasonDashboard(sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => ({ selfUserId, ...await readSeason(client) }));
}

function getEventOffer(type, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => readEventOffer(client, selfUserId, type));
}

function getMerchantDashboard(sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => readMerchant(client, selfUserId));
}

function runEventTransaction(action, options, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId, sessionPath: activePath }) => {
    const checkAccount = async () => {
      const latest = await loadSessionSnapshot(activePath);
      checkGameAccount(getSessionSelfUserId(latest), selfUserId);
      if (latest?.game?.accessToken !== client.accessToken) {
        throw Object.assign(new Error("Сессия изменилась. Обновите предложения."), { code: "AUTH_SESSION_CHANGED" });
      }
    };
    try { return await action(client, selfUserId, options, { checkAccount }); }
    finally { if (options.dryRun === false) economyStatusCache.delete(String(selfUserId)); }
  });
}

function purchaseEventOffer(options = {}, sessionPath) {
  return runEventTransaction(buyEventOffer, options, sessionPath);
}

function runMerchantAction(options = {}, sessionPath) {
  return runEventTransaction(actMerchant, options, sessionPath);
}

function getShodnyakBonuses(sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => ({ selfUserId, ...await readBoardBonuses(client) }));
}

function getShodnyakDashboard(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => readShodnyak(client, selfUserId, options));
}

function runShodnyakAction(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => actShodnyak(client, selfUserId, options));
}

async function openVorkutaBox(sessionPath, expectedAccountId, options = {}) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, expectedAccountId);
    try { return await openBox(client, selfUserId, { ...options, expectedAccountId }); }
    finally { if (options.dryRun === false) economyStatusCache.delete(String(selfUserId)); }
  });
}

function pickTargets(collected, options, selfUserId) {
  const excludeSelf = toBool(options.excludeSelf, true);
  const max = asPositiveInt(options.max, null);
  const excludedIds = new Set(
    (Array.isArray(options.excludeIds) ? options.excludeIds : [])
      .map((value) => String(value)),
  );
  const targets = [];

  for (const item of collected.uniqueIds.values) {
    if (excludeSelf && selfUserId && String(item.userId) === String(selfUserId)) {
      continue;
    }
    if (excludedIds.has(String(item.userId))) {
      continue;
    }

    targets.push(item);
    if (max !== null && targets.length >= max) {
      break;
    }
  }

  return targets;
}

function ensureAuthoritySourceForInteraction(type, sources) {
  if (!LOWEST_AUTHORITY_INTERACTION_TYPES.has(type)) {
    return sources;
  }

  const values = Array.isArray(sources)
    ? sources
    : sources === undefined || sources === null || sources === ""
      ? []
      : [sources];
  const normalized = values
    .flatMap((value) => String(value).split(/[\s,;]+/))
    .map((value) => value.trim())
    .filter(Boolean);
  return ["authority-top", ...normalized.filter((value) => value !== "authority-top")];
}

function getAuthorityCandidateMeta(target) {
  const appearances = Array.isArray(target && target.appearances) ? target.appearances : [];
  const authorityAppearance = appearances.find((item) => item && item.source === "authority-top") || null;
  if (!authorityAppearance) {
    return { authority: null, authorityRank: null };
  }

  const authority = Number(authorityAppearance.metricValue);
  const authorityRank = Number(authorityAppearance.rank);
  return {
    authority: Number.isFinite(authority) ? authority : null,
    authorityRank: Number.isFinite(authorityRank) && authorityRank > 0 ? authorityRank : null,
  };
}

function selectCollectedInteractionTargets(collected, options, selfUserId, type, progress) {
  const excludeSelf = toBool(options.excludeSelf, true);
  const max = asPositiveInt(options.max, null);
  const values = Array.isArray(collected && collected.uniqueIds && collected.uniqueIds.values)
    ? collected.uniqueIds.values
    : [];
  const selection = {
    strategy: LOWEST_AUTHORITY_INTERACTION_TYPES.has(type) ? "lowest_authority" : "collection_order",
    skippedSelf: 0,
    skippedAlreadyPerformed: 0,
    skippedWithoutAuthority: 0,
    eligibleTotal: 0,
  };
  const candidates = [];

  for (const item of values) {
    const userId = item && item.userId !== undefined && item.userId !== null ? String(item.userId) : "";
    if (!/^\d+$/.test(userId)) {
      continue;
    }
    if (excludeSelf && selfUserId && userId === String(selfUserId)) {
      selection.skippedSelf += 1;
      continue;
    }
    if (hasCompletedInteraction(progress, type, userId)) {
      selection.skippedAlreadyPerformed += 1;
      continue;
    }

    const authorityMeta = getAuthorityCandidateMeta(item);
    if (LOWEST_AUTHORITY_INTERACTION_TYPES.has(type) && authorityMeta.authority === null && authorityMeta.authorityRank === null) {
      selection.skippedWithoutAuthority += 1;
      continue;
    }
    candidates.push({
      ...item,
      ...authorityMeta,
    });
  }

  if (LOWEST_AUTHORITY_INTERACTION_TYPES.has(type)) {
    candidates.sort((left, right) => {
      const leftAuthority = left.authority === null ? Number.POSITIVE_INFINITY : left.authority;
      const rightAuthority = right.authority === null ? Number.POSITIVE_INFINITY : right.authority;
      if (leftAuthority !== rightAuthority) {
        return leftAuthority - rightAuthority;
      }
      const leftRank = left.authorityRank === null ? Number.NEGATIVE_INFINITY : left.authorityRank;
      const rightRank = right.authorityRank === null ? Number.NEGATIVE_INFINITY : right.authorityRank;
      if (leftRank !== rightRank) {
        return rightRank - leftRank;
      }
      return Number(left.userId) - Number(right.userId);
    });
  }

  selection.eligibleTotal = candidates.length;
  return {
    targets: max === null ? candidates : candidates.slice(0, max),
    selection,
  };
}

function isInteractionResponseSuccessful(response) {
  const payload = getGamePayload(response);
  return isSuccessfulGameResponse(response) && (payload?.success === true || payload?.data?.success === true);
}

function isUnconfirmedInteraction(response) {
  const data = getGamePayload(response);
  return response?.ok && typeof data?.success !== "boolean" && typeof data?.data?.success !== "boolean";
}

async function friendFightBudget(client, selfUserId) {
  // The game charges this amount even when a completed interaction loses.
  const price = 100;
  const response = await client.players.init({ rateLimitRetries: 0 });
  const player = response?.data?.data || response?.data;
  const balance = player?.currencies?.cigarettes;
  if (!isSuccessfulGameResponse(response) || balance == null || balance === ""
    || !Number.isSafeInteger(Number(balance)) || Number(balance) < 0) {
    throw new Error("Не удалось проверить баланс папирос. Попробуйте обновить данные.");
  }
  if (player.userId != null && String(player.userId) !== String(selfUserId)) throw new Error("Аккаунт изменился.");
  return { price, balance: Number(balance), affordable: Math.floor(Number(balance) / price) };
}

function isAlreadyPerformedInteractionResponse(response) {
  const payload = getGamePayload(response);
  const text = [
    payload && payload.message,
    payload && payload.error,
    response && response.message,
  ].filter(Boolean).join(" ").toLowerCase();
  return Boolean(text) && /(already|\u0443\u0436\u0435|\u0441\u0435\u0433\u043e\u0434\u043d\u044f|tomorrow|\u0437\u0430\u0432\u0442\u0440\u0430)/iu.test(text);
}

function buildFriendsInviteProgressKey(collected, options, selfUserId) {
  const signature = {
    selfUserId: selfUserId ? String(selfUserId) : null,
    excludeSelf: toBool(options.excludeSelf, true),
    limit: asPositiveInt(options.limit, 100) ?? 100,
    minAuthority: options.minAuthority ?? null,
    minTalents: options.minTalents ?? null,
    search: options.search ?? null,
    sort: options.sort ?? null,
    subset: options.subset ?? null,
    order: options.order ?? null,
    maxAgeDays: options.maxAgeDays ?? null,
    requestedSources: Array.isArray(options && options.sources)
      ? options.sources.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
      : Array.isArray(collected && collected.requestedSources)
        ? collected.requestedSources.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
        : [],
  };

  return createHash("sha1").update(JSON.stringify(signature)).digest("hex");
}

function pruneFriendsInviteProgressStore() {
  if (friendsInviteProgressByKey.size <= MAX_FRIENDS_INVITE_PROGRESS_ENTRIES) {
    return;
  }

  const oldestFirst = [...friendsInviteProgressByKey.entries()].sort((left, right) => {
    const leftTime = Number(new Date(left[1].updatedAt).getTime()) || 0;
    const rightTime = Number(new Date(right[1].updatedAt).getTime()) || 0;
    return leftTime - rightTime;
  });

  const removeCount = Math.max(0, friendsInviteProgressByKey.size - MAX_FRIENDS_INVITE_PROGRESS_ENTRIES);
  for (let index = 0; index < removeCount; index += 1) {
    const [key] = oldestFirst[index] || [];
    if (!key) {
      continue;
    }
    friendsInviteProgressByKey.delete(key);
  }
}

function createFriendsInviteProgressState(key, meta) {
  const now = new Date().toISOString();
  return {
    key,
    createdAt: now,
    updatedAt: now,
    runs: 0,
    processedUserIds: [],
    processedSet: new Set(),
    meta,
  };
}

function ensureFriendsInviteProgressState(key, meta, reset) {
  if (reset) {
    friendsInviteProgressByKey.delete(key);
  }

  let state = friendsInviteProgressByKey.get(key);
  if (!state) {
    state = createFriendsInviteProgressState(key, meta);
    friendsInviteProgressByKey.set(key, state);
  } else {
    state.meta = meta;
    state.updatedAt = new Date().toISOString();
  }

  pruneFriendsInviteProgressStore();
  return state;
}

function normalizeFriendProfileRecords(payload, friendIds, selfUserId) {
  const values = Array.isArray(payload) ? payload : [];
  const allowedIds = friendIds instanceof Set && friendIds.size > 0 ? friendIds : null;
  const selfId = selfUserId ? String(selfUserId) : null;
  const seen = new Set();
  const profiles = [];

  for (const item of values) {
    const userId = item && item.userId !== undefined && item.userId !== null
      ? String(item.userId)
      : "";
    const rawAuthority = item && item.authority;
    const authority = rawAuthority === null || rawAuthority === undefined || rawAuthority === ""
      ? Number.NaN
      : Number(rawAuthority);
    if (
      !/^\d+$/.test(userId)
      || (allowedIds && !allowedIds.has(userId))
      || userId === selfId
      || seen.has(userId)
      || !Number.isFinite(authority)
    ) {
      continue;
    }
    seen.add(userId);
    const candidate = normalizeFriendCandidateRecord(item);
    profiles.push({
      userId,
      nickname: item.nickname ? String(item.nickname) : null,
      authority,
      ...(candidate.talentsCount !== null ? { talentsCount: candidate.talentsCount } : {}),
      ...(candidate.weeklyDamage !== null ? { weeklyDamage: candidate.weeklyDamage } : {}),
    });
  }

  return profiles;
}

async function loadFriendAuthorityProfiles(client, selfUserId, progress, options = {}) {
  const profilesById = new Map();
  const candidates = options.candidateIds === undefined ? null : new Set(
    Array.isArray(options.candidateIds) ? options.candidateIds.map(String) : [],
  );
  if (candidates?.size === 0) return [];
  const seenPages = new Set();
  const max = asPositiveInt(options.max, null);
  const fromEnd = LOWEST_AUTHORITY_INTERACTION_TYPES.has(options.type);
  const pager = fromEnd ? await openFriendCleanupProfilePages(client, progress, FRIEND_PROFILE_PAGE_SIZE, selfUserId) : null;
  let pageSize = null;
  let eligible = 0;
  let pages = 0;
  const first = fromEnd ? pager.lastPage : 0;
  for (let page = first; page >= 0 && page < MAX_FRIEND_PROFILE_PAGES && !progress.isCancelled?.(); page += fromEnd ? -1 : 1) {
    const rows = pager ? await pager.readPage(page)
      : listOrThrow(await client.friends.profiles(page, { pageSize: FRIEND_PROFILE_PAGE_SIZE }), "профили друзей");
    if (progress.isCancelled?.()) break;
    pages++;
    const signature = rows.map((row) => row?.userId ?? row?.id ?? row?.user?.userId).join(",");
    if (signature.replaceAll(",", "") && seenPages.has(signature)) break;
    seenPages.add(signature);
    const before = profilesById.size;
    for (const profile of normalizeFriendProfileRecords(rows, pager?.friendIds, selfUserId)) {
      if (candidates && !candidates.has(profile.userId)) continue;
      if (!profilesById.has(profile.userId) && !hasCompletedInteraction(options.progress, options.type, profile.userId)) eligible++;
      profilesById.set(profile.userId, profile);
    }
    pageSize ??= rows.length;
    progress.update({
      friendsTotal: pager?.friendsTotal ?? null,
      stage: fromEnd ? "Checking friends from last page" : "Loading friends profiles",
      authorityProfilesTotal: profilesById.size,
      profileScanPage: fromEnd ? page : null, profileLastPage: pager?.lastPage ?? null,
      ...(!pager ? { profilePagesLoaded: pages } : {}),
    });
    if (!rows.length || (max && eligible >= max) || candidates?.size === profilesById.size || (!fromEnd && rows.length < pageSize)
      || (page !== first && profilesById.size === before && rows.every((row) => profilesById.has(String(row.userId))))) break;
  }
  return [...profilesById.values()];
}

function selectFriendInteractionTargets(profiles, options, selfUserId, type, progress) {
  const max = asPositiveInt(options.max, null);
  const selection = {
    strategy: HIGHEST_AUTHORITY_INTERACTION_TYPES.has(type)
      ? "highest_authority"
      : "lowest_authority",
    skippedSelf: 0,
    skippedAlreadyPerformed: 0,
    skippedWithoutAuthority: 0,
    eligibleTotal: 0,
  };
  const selfId = selfUserId ? String(selfUserId) : null;
  const candidates = [];

  for (const item of Array.isArray(profiles) ? profiles : []) {
    const userId = item && item.userId !== undefined && item.userId !== null ? String(item.userId) : "";
    const rawAuthority = item && item.authority;
    const authority = rawAuthority === null || rawAuthority === undefined || rawAuthority === ""
      ? Number.NaN
      : Number(rawAuthority);
    if (!/^\d+$/.test(userId)) {
      continue;
    }
    if (selfId && userId === selfId) {
      selection.skippedSelf += 1;
      continue;
    }
    if (!Number.isFinite(authority)) {
      selection.skippedWithoutAuthority += 1;
      continue;
    }
    if (hasCompletedInteraction(progress, type, userId)) {
      selection.skippedAlreadyPerformed += 1;
      continue;
    }
    candidates.push({
      userId,
      nickname: item.nickname || null,
      authority,
    });
  }

  const direction = HIGHEST_AUTHORITY_INTERACTION_TYPES.has(type) ? -1 : 1;
  candidates.sort((left, right) => {
    if (left.authority !== right.authority) {
      return direction * (left.authority - right.authority);
    }
    return Number(left.userId) - Number(right.userId);
  });
  selection.eligibleTotal = candidates.length;

  const ordered = candidates.map((item, index) => ({
    ...item,
    authorityRank: index + 1,
  }));
  selection.source = "friend_profiles";
  selection.shortfall = max === null ? 0 : Math.max(0, max - ordered.length);
  return {
    targets: max === null ? ordered : ordered.slice(0, max),
    selection,
  };
}

async function getFriendsSummary(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const roster = await rosterReader.read(client, selfUserId, toBool(options.refresh));
    return summarizeRoster(roster, roster.weekly, await loadInviteLedger(selfUserId));
  }, { retryOnRateLimit: false });
}

function normalizeFriendStatusRequestedIds(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(values.map((item) => String(item).trim()).filter((item) => /^\d+$/.test(item)))].slice(0, 500);
}

async function getFriendStatuses(options = {}, sessionPath) {
  const requestedIds = normalizeFriendStatusRequestedIds(options.ids ?? options.userIds);
  if (!requestedIds.length) return { statuses: {}, refreshedAt: new Date().toISOString() };
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const roster = await rosterReader.read(client, selfUserId);
    const { friendIds, incomingIds, sentIds, fullIds } = relationshipFilters(roster, await loadInviteLedger(selfUserId));
    const statuses = {};
    for (const id of requestedIds) {
      statuses[id] = id === selfUserId ? "self" : friendIds.has(id) ? "friend"
        : incomingIds.has(id) ? "incoming" : sentIds.has(id) ? "requested" : fullIds.has(id) ? "full" : roster.requestsUnavailable ? "unknown" : "available";
    }
    return { statuses, refreshedAt: new Date().toISOString() };
  }, { retryOnRateLimit: false });
}

async function resolveSponsorProfileNickname(client, userId, refresh) {
  const cached = sponsorProfileCache.get(userId);
  if (!refresh && cached && Date.now() - cached.at < SPONSOR_PROFILE_CACHE_TTL_MS) return cached.nickname;
  try {
    const nickname = profileNickname(await client.players.view(userId));
    if (nickname && !/^ID \d+$/.test(nickname)) {
      sponsorProfileCache.set(userId, { nickname, at: Date.now() });
      return nickname;
    }
  } catch { /* A temporary game error must not replace the last known nickname on disk. */ }
  sponsorProfileCache.delete(userId);
  return null;
}

async function getSponsorsDirectory(options = {}) {
  const payload = options.refresh || !sponsorsChecked
    ? await loadSupportersDirectory({ forceRefresh: true })
    : await loadSupportersDirectory();
  sponsorsChecked = !payload.stale && !payload.unavailable;
  if (payload.unavailable) throw new Error("Список поддержки временно недоступен.");
  const sponsors = payload.sponsors.map((item) => ({ ...item, nickname: null }));
  const active = new Set(sponsors.map(item => item.userId));
  for (const userId of sponsorProfileCache.keys()) {
    if (!active.has(userId)) sponsorProfileCache.delete(userId);
  }
  if (sponsors.length) {
    try {
      await withContext(undefined, async ({ client }) => {
        for (let index = 0; index < sponsors.length; index += SPONSOR_PROFILE_CONCURRENCY) {
          const batch = sponsors.slice(index, index + SPONSOR_PROFILE_CONCURRENCY);
          await Promise.all(batch.map(async (item) => {
            item.nickname = await resolveSponsorProfileNickname(client, item.userId, options.refresh);
          }));
        }
      });
    } catch { /* Offline sessions can use saved display names. */ }
  }
  const names = await supporterNames(sponsors, sponsorProfileCache).catch(() => ({}));
  return {
    version: Number(payload.version) || 1,
    updatedAt: payload.updatedAt || null,
    stale: Boolean(payload.stale),
    sponsors: sponsors.map(({ userId, tier, nickname }) => ({
      userId, tier,
      nickname: nickname || names[userId]?.nickname || `ID ${userId}`,
      nameCached: !nickname && Boolean(names[userId]),
    })),
  };
}

function buildIdCollectionOptions(options = {}) {
  return {
    ...options,
    limit: asPositiveInt(options.limit, 100) ?? 100,
    sources: options.sources,
  };
}

async function collectAvailableFriendIds(client, options = {}) {
  const { selfUserId, batch } = options;
  if (options.subset === "battles" || options.sort === "battles") {
    throw new Error("Урон в ваших боях доступен в списке друзей. Обновите подбор кандидатов.");
  }
  const roster = await readRelationships(client, selfUserId, { batch });
  const ledger = await loadInviteLedger(selfUserId);
  const filters = relationshipFilters(roster, ledger);
  let directory = options.refreshDirectory ? emptyDirectory() : await readLocalJson(DIRECTORY_PATH, emptyDirectory());
  let statuses = {}, changes;
  if ((options.refreshDirectory || !Object.keys(directory.players).length) && !batch?.isCancelled?.()) {
    const refreshed = await collectPlayerDirectory(client, buildIdCollectionOptions({ ...options, ...filters, roster }));
    directory = refreshed.directory;
    statuses = refreshed.statuses;
    changes = refreshed.changes;
  }
  const weekly = (options.sort === "damage" || ["top", "damage"].includes(options.subset)) && !batch?.isCancelled?.()
    ? await loadWeeklyDamageMap(client, 100) : null;
  const collected = asCollected(directory, { ...options, ...filters, scope: "new", weekly,
    sources: options.summaryOnly ? undefined : options.sources, pageSize: options.summaryOnly ? 1 : null });
  return {
    collected: { ...collected, changes, collectionStatuses: statuses, existingFriendsTotal: roster.friendIds.size },
    existingFriendIds: roster.friendIds,
  };
}

function checkFriendAccount(options, selfUserId) {
  if (!selfUserId || (options.expectedAccountId && String(options.expectedAccountId) !== String(selfUserId))) {
    throw new Error("Аккаунт изменился. Обновите список и проверьте действие заново.");
  }
  if (options.max != null && options.max !== "" && (!Number.isSafeInteger(Number(options.max)) || Number(options.max) < 1)) {
    throw new Error("Лимит должен быть целым числом больше нуля.");
  }
}

// A manual search reads public game lists only. The table already knows
// the current roster, and inviteFromList rechecks it before any invitation.
async function collectFriendLists({ listGroup, expectedAccountId }, sessionPath) {
  const sources = friendListSources(listGroup);
  return runFriendsBatchSerialized("collect", async batch => {
    const session = await loadSessionSnapshot(sessionPath);
    const selfUserId = getSessionSelfUserId(session);
    if (!expectedAccountId) throw new Error("Сначала обновите список игроков.");
    checkFriendAccount({ expectedAccountId }, selfUserId);
    batch.update({ listGroup, stage: "Collecting IDs from selected sources" });
    let halted = false;
    const client = await createApiClient({
      sessionPath, session, retryOnRateLimit: false, trackBossHistory: true,
      isCancelled: () => halted || batch.isCancelled(),
    });
    const { statuses, changes, stoppedStatus, retryAfterMs } = await collectPlayerDirectory(client, {
      listGroup, sources, selfUserId, batch, parallelLists: true, onStop: () => { halted = true; },
      onWeekly(items, at) {
        const rows = normalizeWeeklyDamageRows(items);
        rosterReader.updateWeekly(selfUserId, rows.length ? new Map(rows.map(row => [row.userId, row])) : null, at);
      },
    }).catch(error => {
      if (error.status !== 429 || !error.partial) throw error;
      return { ...error.partial, stoppedStatus: error.status, retryAfterMs: error.retryAfterMs };
    });
    // Do not expose the directory, individual guild IDs or raw game errors.
    const collectionStatuses = Object.fromEntries(sources.filter(key => statuses[key]).map(key => [key, statuses[key]]));
    if (stoppedStatus) batch.update({ retryAfterMs });
    return { selfUserId, listGroup, collected: { changes, collectionStatuses }, stoppedStatus, retryAfterMs };
  });
}

async function collectIds(options = {}, sessionPath) {
  if (options.listGroup !== undefined) return collectFriendLists(options, sessionPath);
  return runFriendsBatchSerialized("collect", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    batch.update({ stage: "Collecting IDs from selected sources" });
    const { collected } = await collectAvailableFriendIds(client, {
      ...options, selfUserId, batch, refreshDirectory: true, summaryOnly: true,
    });
    // The catalog endpoint returns paginated rows. Do not send the whole archive here.
    collected.uniqueIds = { total: collected.uniqueIds.total };
    return { selfUserId, collected };
  }, { retryOnRateLimit: false }));
}

const friendDiscoveries = new Map();
function friendDiscovery(accountId, sessionPath) {
  const filePath = getAccountArtifactPath(accountId, "friend-discovery.json");
  if (!friendDiscoveries.has(filePath)) {
    friendDiscoveries.set(filePath, createFriendDiscovery({
      filePath,
      collect: ({ isCancelled, ...options }) => runFriendsBatchSerialized("collect", async batch => {
        batch.update({ discovery: true });
        const session = await loadSessionSnapshot(sessionPath);
        checkGameAccount(getSessionSelfUserId(session), accountId);
        const client = await createApiClient({ session, sessionPath, retryOnRateLimit: false });
        const progress = { ...batch, isCancelled: () => batch.isCancelled() || isCancelled() };
        const { changes, statuses } = await collectPlayerDirectory(client, {
          ...options, selfUserId: accountId, batch: progress,
        });
        return { changes, statuses };
      }),
    }));
  }
  return friendDiscoveries.get(filePath);
}

async function getFriendDiscovery(options = {}, sessionPath) {
  const selfUserId = getSessionSelfUserId(await loadSessionSnapshot(sessionPath));
  checkFriendAccount(options, selfUserId);
  return { selfUserId, ...await friendDiscovery(selfUserId, sessionPath).status() };
}

async function updateFriendDiscovery(options = {}, sessionPath) {
  const selfUserId = getSessionSelfUserId(await loadSessionSnapshot(sessionPath));
  if (!options.expectedAccountId) throw new Error("Сначала обновите список игроков.");
  checkFriendAccount(options, selfUserId);
  return { selfUserId, ...await friendDiscovery(selfUserId, sessionPath).update(options) };
}

async function tickFriendDiscovery(sessionPath) {
  if (friendsBatchRuntime.active) return;
  const accountId = getSessionSelfUserId(await loadSessionSnapshot(sessionPath));
  if (accountId && !friendsBatchRuntime.active) await friendDiscovery(accountId, sessionPath).tick();
}

async function loadBattleContributions(selfUserId) {
  try { return await readBattleContributions(selfUserId); }
  catch (error) {
    logEvent("friends.battle_data_unavailable", { code: error.code || "read" });
    return new Map();
  }
}

async function browsePlayerDirectory(client, selfUserId, options, profileRead = {}) {
  const scope = options.scope || "all";
  // After HTTP 429 the UI may display saved rows using the same account's
  // recent snapshot. Never let that refresh start another game request.
  const cachedOnly = toBool(options.cachedOnly) && !profileRead.talentTargets && !profileRead.beardOnly;
  const cached = cachedOnly && rosterReader.peek(selfUserId);
  if (cachedOnly && !cached) return { selfUserId, needsRefresh: true };
  const [directory, roster, ledger, contributions] = await Promise.all([
    readDirectoryView(),
    cached || rosterReader.read(client, selfUserId, toBool(options.refresh)),
    loadInviteLedger(selfUserId),
    ["friends", "all", "ids"].includes(scope) ? loadBattleContributions(selfUserId) : null,
  ]);
  const filters = relationshipFilters(roster, ledger);
  // Overlay current relationships without storing account-specific flags in
  // the shared player directory. Keep friends even if their profile is unknown.
  const now = roster.refreshedAt;
  if (scope === "friends" || scope === "sent" || scope === "all" || scope === "new") {
    const ids = scope === "friends" ? filters.friendIds : scope === "sent" ? filters.sentIds
      : new Set([...filters.friendIds, ...filters.sentIds]);
    for (const id of ids) {
      if (!directory.players[id]) directory.players[id] = { userId: id, sources: [], metrics: {}, lastSeenAt: null };
    }
  }
  for (const { player, source } of roster.transitioned || []) overlayDirectoryPlayer(directory, player, source, now);
  for (const row of roster.profiles?.values() || []) overlayDirectoryPlayer(directory, row, "friend-profiles", now);
  for (const row of roster.incoming.values()) overlayDirectoryPlayer(directory, row, "incoming-requests", now);
  for (const row of roster.outgoing.values()) overlayDirectoryPlayer(directory, row, "outgoing-requests", now);
  const collected = asCollected(directory, {
    ...options, ...filters, selfUserId, weekly: roster.weekly, contributions, scope, compact: true,
    // Source selection applies only to collection. Browsing, selecting and
    // batch-reading talents use the full catalog, even with an older UI.
    sources: undefined,
    additions: roster.additions,
    requestRows: scope === "incoming" ? roster.incoming : null,
    // "Select first N" uses the exact same ordering and filters as the
    // visible table. This is a read of the prepared directory, never a new collection.
    pageSize: scope === "ids" ? 100 : scope === "new" && options.selectFirst
      ? Math.min(500, asPositiveInt(options.selectFirst, 50)) : 50,
  }, profileRead);
  if (profileRead.talentTargets || profileRead.beardOnly) return { directory, ids: collected };
  const summary = summarizeRoster(roster, roster.weekly, ledger);
  summary.newFriends = roster.additions ? Object.values(roster.additions).filter(at =>
    at <= Date.now() && Date.now() - at < 7 * 86_400_000).length : null;
  if (contributions) {
    summary.friendsWithContributions = [...roster.friendIds].filter(id => contributions.has(id)).length;
    summary.friendsWithDamage = [...roster.friendIds].filter(id => contributions.has(id) || roster.weekly?.get(id)?.weeklyDamage != null).length;
  }
  const active = friendsBatchRuntime.active;
  const progress = ["talents", "beard"].includes(active?.kind) && active.accountId === selfUserId
    ? getFriendsBatchProgressView(active) : null;
  return { selfUserId, collected, summary, ...(progress ? { [progress.kind === "beard" ? "beardRead" : "talentRead"]: progress } : {}) };
}

async function getLocalPlayerDirectory(options = {}, sessionPath) {
  // An optional leaderboard must not keep the entire Friends tab waiting
  // through repeated Retry-After delays.
  return withContext(sessionPath, ({ client, selfUserId }) => browsePlayerDirectory(client, selfUserId, options),
    { retryOnRateLimit: false });
}

async function refreshDirectoryPlayers(options = {}, sessionPath) {
  const beardOnly = options.beardOnly === true;
  if (beardOnly && (options.talentsOnly || options.achievements || options.verifyProfiles)) {
    throw new Error("Для проверки бороды выберите отдельный запуск.");
  }
  const kind = beardOnly ? "beard" : options.talentsOnly === true ? "talents" : "profiles";
  return runFriendsBatchSerialized(kind, async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    if (kind === "talents" || beardOnly) {
      const achievements = options.achievements === true;
      const refreshStale = beardOnly && options.refreshStale === true;
      batch.update({ accountId: selfUserId, stage: beardOnly ? "Reading beards" : "Reading talents" });
      let ids, directory;
      if (options.filters != null) {
        const { scope } = options.filters;
        if (!["friends", "new", "incoming", "sent", "ids", "all", "catalog"].includes(scope)
          || options.ids != null || toBool(options.force)) {
          throw new Error("Проверьте список игроков для чтения профилей.");
        }
        if (scope === "catalog") {
          // CLI catalog runs need only the local ID list, including for a dry run.
          directory = await readDirectoryView();
          ids = Object.keys(directory.players);
        } else {
          ({ ids, directory } = await browsePlayerDirectory(client, selfUserId, options.filters,
            { talentTargets: !beardOnly, achievements, beardOnly, refreshStale }));
        }
      } else {
        ids = parseDirectoryIds(options.ids, 10_000);
        if (!ids.length) throw new Error("Выберите игроков для чтения профилей.");
        directory = await readDirectoryView();
      }
      const targets = ids.filter(id => id !== String(selfUserId));
      const stats = await readProfileBatch(client, targets, {
        batch, directory, force: toBool(options.force), reportTotals: options.filters == null,
        achievements, beardOnly, refreshStale, intervalMs: options.intervalMs, limit: options.limit,
        dryRun: toBool(options.dryRun ?? options["dry-run"]),
      });
      return { selfUserId, ...stats, skippedSelf: ids.length !== targets.length };
    }
    const ids = parseDirectoryIds(options.ids);
    if (!ids.length || ids.length > 100) throw new Error("Выберите от 1 до 100 игроков.");
    const directory = await readLocalJson(DIRECTORY_PATH, emptyDirectory());
    const players = ids.filter((id) => id !== String(selfUserId)).map((id) => directory.players[id] || { userId: id });
    const { directory: updated, ...stats } = await refreshPlayerFiles(client, players, {
      batch, directory, force: toBool(options.force), verifyProfiles: options.verifyProfiles === true,
      profilesOnly: options.verifyProfiles === true,
    });
    return { selfUserId, ...stats, total: players.length, skippedSelf: players.length !== ids.length,
      catalogTotal: Object.keys(updated.players).length };
  }));
}

async function inviteCollected(options = {}, sessionPath) {
  return runFriendsBatchSerialized("invites", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    batch.update({ stage: "Collecting IDs from selected sources" });
    const { collected, existingFriendIds } = await collectAvailableFriendIds(client, { ...options, selfUserId, batch });
    const batchSize = Math.min(500, asPositiveInt(options.max, 50) ?? 50);
    const dryRun = toBool(options.dryRun, false);
    const queueTargets = pickTargets(collected, { ...options, max: null }, selfUserId);
    const progressKey = buildFriendsInviteProgressKey(collected, options, selfUserId);
    const resetProgress = toBool(options.resetProgress, false);
    const meta = { selfUserId, requestedSources: collected.requestedSources, queueTotal: queueTargets.length, batchSize };
    const progressState = dryRun
      ? (!resetProgress && friendsInviteProgressByKey.get(progressKey)) || createFriendsInviteProgressState(progressKey, meta)
      : ensureFriendsInviteProgressState(progressKey, meta, resetProgress);
    const unprocessedTargets = queueTargets.filter((item) => !progressState.processedSet.has(String(item.userId)));
    const selectedTargets = unprocessedTargets.slice(0, batchSize);
    const delayMs = asNonNegativeInt(options.delayMs, 300) ?? 300;
    const positions = new Map(queueTargets.map((item, index) => [String(item.userId), index + 1]));
    batch.setPlan(selectedTargets.length, { stage: dryRun ? "Previewing friend invites" : "Sending friend invites", friendsTotal: existingFriendIds.size });
    const results = await runInviteBatch(client, selectedTargets, { accountId: selfUserId, dryRun, delayMs, batch });
    if (!dryRun) {
      for (const row of results.filter((item) => item.ok)) {
        const id = String(row.userId);
        if (!progressState.processedSet.has(id)) { progressState.processedSet.add(id); progressState.processedUserIds.push(id); }
      }
      if (results.length) progressState.runs++;
      progressState.updatedAt = new Date().toISOString();
    }
    const processedTotal = queueTargets.filter((item) => progressState.processedSet.has(String(item.userId))).length;
    const full = new Set(results.filter(item => item.skippedFull).map(item => String(item.userId)));
    const remainingTotal = queueTargets.length - processedTotal - full.size;
    const nextTargets = queueTargets.filter((item) => !progressState.processedSet.has(String(item.userId)) && !full.has(String(item.userId))).slice(0, Math.min(batchSize, 10));
    const failure = results.find((row) => row.ok === false);
    return {
      selfUserId, requestedSources: collected.requestedSources, collectedUniqueTotal: collected.uniqueIds.total,
      requestedTotal: queueTargets.length, selectedTotal: selectedTargets.length, notAttemptedTotal: selectedTargets.length - results.length,
      stoppedStatus: failure?.status || null, stoppedError: failure?.error || (failure ? getGameResponseMessage(failure) : null),
      skippedExisting: collected.skippedExisting || 0, skippedIncoming: collected.skippedIncoming || 0, skippedSent: collected.skippedSent || 0, skippedProcessed: queueTargets.length - unprocessedTargets.length,
      skippedFull: (collected.skippedFull || 0) + full.size,
      existingFriendsTotal: existingFriendIds.size, okCount: dryRun ? results.length : results.filter((row) => row.ok && !row.skippedSent).length,
      failCount: results.filter((row) => row.ok === false).length, dryRun, delayMs, batchSize, remainingTotal, results, targets: selectedTargets,
      progress: {
        key: progressKey, resetApplied: !dryRun && resetProgress, runNumber: progressState.runs, batchSize, queueTotal: queueTargets.length,
        queueRangeStart: selectedTargets.length ? positions.get(String(selectedTargets[0].userId)) : null,
        queueRangeEnd: selectedTargets.length ? positions.get(String(selectedTargets.at(-1).userId)) : null,
        processedTotal, remainingTotal, completed: remainingTotal === 0, skippedExisting: collected.skippedExisting || 0,
        skippedProcessedBeforeRun: queueTargets.length - unprocessedTargets.length,
        selectedUserIds: results.map((row) => String(row.userId)), nextUserIds: nextTargets.map((row) => String(row.userId)),
        nextQueuePositions: nextTargets.map((row) => positions.get(String(row.userId))),
        processedUserIds: [...progressState.processedUserIds], updatedAt: progressState.updatedAt, createdAt: progressState.createdAt,
      },
    };
  }));
}


function normalizeExplicitInviteTargets(rawTargets) {
  const sourceItems = Array.isArray(rawTargets)
    ? rawTargets
    : typeof rawTargets === "string"
      ? rawTargets.split(",")
      : [];
  const seen = new Set();
  const targets = [];

  for (const item of sourceItems) {
    const rawUserId = item && typeof item === "object"
      ? item.userId ?? item.id ?? null
      : item;
    const userId = normalizeUserId(rawUserId);
    if (!userId || seen.has(userId)) {
      continue;
    }

    seen.add(userId);
    targets.push({
      userId,
      nickname: item && typeof item === "object" && item.nickname
        ? String(item.nickname).trim()
        : null,
      rank: item && typeof item === "object"
        ? asPositiveInt(item.rank, null)
        : null,
      metricValue: item && typeof item === "object"
        ? pickNumeric(item.metricValue, item.damage, item.deltaDamage)
        : null,
    });
  }

  return targets;
}

function buildExplicitInviteMessage(target, options = {}) {
  const parts = [];
  if (options.period) {
    parts.push(`${String(options.period)} top`);
  }
  if (target && Number.isFinite(target.rank)) {
    parts.push(`#${target.rank}`);
  }
  if (target && target.metricValue !== null && target.metricValue !== undefined) {
    parts.push(`dmg ${target.metricValue}`);
  }
  return parts.join(" | ");
}

async function inviteUsers(options = {}, sessionPath) {
  return runFriendsBatchSerialized("invites", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    const requestedTargets = normalizeExplicitInviteTargets(options.targets ?? options.ids ?? options.userIds);
    if (!requestedTargets.length) throw new Error("Не выбраны игроки для приглашения.");
    const result = await inviteFromList(client, requestedTargets, {
      accountId: selfUserId, batch, max: Math.min(500, asPositiveInt(options.max, 50) ?? 50),
      delayMs: asNonNegativeInt(options.delayMs, 300) ?? 300, dryRun: toBool(options.dryRun, false),
    });
    const failure = result.results.find((row) => row.ok === false);
    return {
      selfUserId, source: options.source || "explicit_targets", ...result,
      stoppedStatus: failure?.status || null, stoppedError: failure?.error || (failure ? getGameResponseMessage(failure) : null),
    };
  }));
}


function buildFriendCriteriaRecord(candidate, evaluation = null) {
  const item = candidate && typeof candidate === "object" ? candidate : {};
  const details = evaluation || evaluateFriendCriteria(item, normalizeFriendCriteriaOptions({}));
  return {
    userId: item.userId ? String(item.userId) : null,
    nickname: item.nickname || null,
    talentsCount: item.talentsCount ?? null,
    talentPointsTotal: item.talentPointsTotal ?? item.talentsCount ?? null,
    authority: item.authority ?? null,
    weeklyDamage: item.weeklyDamage ?? null,
    weeklyRank: item.weeklyRank ?? null,
    weeklyDamageListed: item.weeklyDamageListed ?? null,
    checks: details.checks,
    failedCriteria: details.failed.map((check) => check.key),
    unknownCriteria: details.unknown.map((check) => check.key),
  };
}

async function loadIncomingFriendRequestCandidates(client, options, selfUserId, batch, criteria, manual = null) {
  const max = asPositiveInt(options.max, null);
  const pageSize = Math.min(100, Math.max(asPositiveInt(options.pageSize ?? options["page-size"], 30), max ?? 0, criteria.hasAny || manual ? 100 : 0));
  const { incoming } = await readFriendRequests(client, selfUserId, {
    batch, pageSize, maxPages: asPositiveInt(options.maxPages ?? options["max-pages"], MAX_FRIEND_PROFILE_PAGES),
    limit: criteria.hasAny ? null : max, requestedIds: manual?.ids,
  });
  return [...incoming.values()];
}

function buildIncomingFriendRequestPlan(candidates, criteria, max) {
  const evaluated = candidates.map((candidate) => ({
    candidate,
    evaluation: evaluateFriendCriteria(candidate, criteria),
  }));
  const eligibleTargets = evaluated
    .filter((item) => item.evaluation.failed.length === 0 && item.evaluation.unknown.length === 0)
    .map((item) => ({ ...item.candidate, evaluation: item.evaluation }));
  const acceptedTargets = max !== null ? eligibleTargets.slice(0, max) : eligibleTargets;
  const rejectedTargets = evaluated
    .filter((item) => item.evaluation.failed.length > 0)
    .map((item) => ({ ...item.candidate, evaluation: item.evaluation }));
  return {
    evaluated,
    eligibleTargets,
    acceptedTargets,
    rejectedTargets,
    actions: [
      ...acceptedTargets.map((target) => ({ action: "accept", target })),
      ...rejectedTargets.map((target) => ({ action: "decline", target })),
    ],
    skippedEligibleOverflow: Math.max(0, eligibleTargets.length - acceptedTargets.length),
  };
}

function restrictFriendPlan(rows, approved, actionOf, idOf) {
  if (approved === undefined) return rows;
  if (!Array.isArray(approved)) throw new Error("Список подтверждённых действий повреждён.");
  const allowed = new Set(approved.map((row) => String(row.action) + ":" + String(row.userId)));
  return rows.filter((row) => allowed.has(actionOf(row) + ":" + String(idOf(row))));
}

function manualIncomingSelection(options, criteria) {
  if (options.manualRequest === undefined) return null;
  const { action, ids } = options.manualRequest || {};
  if (!options.expectedAccountId || !["accept", "decline"].includes(action) || !Array.isArray(ids)
    || !ids.length || criteria.hasAny || options.max != null) {
    throw new Error("Проверьте выбранные заявки отдельно от автоматических условий.");
  }
  if (!criteria.dryRun && (!Array.isArray(options.approved) || !options.approved.length)) {
    throw new Error("Сначала подтвердите список выбранных заявок.");
  }
  return { action, ids: new Set(parseDirectoryIds(ids, 500)) };
}

async function acceptFriendRequests(options = {}, sessionPath) {
  return runFriendsBatchSerialized("accept", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    batch.update({ stage: "Loading incoming requests" });
    const delayMs = asNonNegativeInt(options.delayMs ?? options["delay-ms"], 300) ?? 300;
    const max = asPositiveInt(options.max, null);
    const criteria = normalizeFriendCriteriaOptions(options);
    const dryRun = criteria.dryRun;
    const manual = manualIncomingSelection(options, criteria);
    let candidates = await loadIncomingFriendRequestCandidates(client, options, selfUserId, batch, criteria, manual);
    const missingRequestIds = [];
    if (manual) {
      const byId = new Map(candidates.map((row) => [String(row.userId), row]));
      candidates = [];
      for (const id of manual.ids) {
        if (byId.has(id)) candidates.push(byId.get(id));
        else if (!batch.isCancelled?.()) missingRequestIds.push(id);
      }
    }
    if (criteria.needsWeeklyDamage && !batch.isCancelled?.()) {
      batch.update({ stage: "Loading weekly damage" });
      const weeklyDamageByUserId = await loadWeeklyDamageMap(client, criteria.weeklyTopLimit);
      candidates = attachWeeklyDamage(candidates, weeklyDamageByUserId);
    }

    // Persist only what the requests feed actually supplied. Reusing an old
    // summary for a decision must not reset its observation time.
    if (candidates.length) {
      const at = new Date().toISOString();
      const saved = await saveObservations(candidates.map((player) => ({ player, source: "incoming-requests", at })));
      for (const candidate of candidates) {
        const latest = saved?.players[candidate.userId]?.metrics.talentPointsTotal;
        if (latest?.source === "personal-file" && (candidate.talentsCount != null
          || Date.now() - Date.parse(latest.observedAt) < 86_400_000)) candidate.talentsCount = latest.value;
      }
    }
    let files;
    if (candidates.length && (criteria.needsTalents || criteria.needsTalentAchievement) && !batch.isCancelled?.()) {
      if (candidates.some((item) => item.talentsCount == null || criteria.needsTalentAchievement)) {
        files = await openPersonalFiles(client, { batch, force: toBool(options.forceRefresh) });
      }
      try {
        const enriched = await attachTalentPointsTotals(client, candidates, batch, criteria, null, files);
        candidates = enriched.candidates;
      } finally {
        if (files) await files.flush();
      }
    }
    const plan = buildIncomingFriendRequestPlan(candidates, criteria, max);
    // Explicit decisions are confined to the intersection of live incoming
    // requests and the exact IDs and action selected in the UI.
    if (manual?.action === "decline") {
      plan.rejectedTargets = plan.acceptedTargets;
      plan.eligibleTargets = plan.acceptedTargets = [];
      plan.actions = plan.rejectedTargets.map((target) => ({ action: "decline", target }));
    }
    plan.actions = restrictFriendPlan(plan.actions, options.approved, (item) => item.action, (item) => item.target.userId);

    batch.setPlan(plan.actions.length, {
      stage: dryRun ? "Previewing incoming requests" : "Processing incoming requests",
      incomingRequestsLoaded: candidates.length,
    });

    const results = await runFriendTargetBatch(plan.actions, { delayMs: dryRun ? 0 : delayMs, batch }, async (item) => {
      const { action, target } = item;
      const userId = String(target.userId);
      const criteriaRecord = buildFriendCriteriaRecord(target, target.evaluation);
      batch.update({
        stage: dryRun
          ? "Previewing incoming requests"
          : action === "accept"
            ? "Accepting friend requests"
            : "Declining friend requests",
      });
      let row;
      if (dryRun) {
        row = {
          ...criteriaRecord,
          userId,
          action,
          dryRun: true,
        };
      } else {
        const response = action === "accept"
          ? await client.friends.acceptRequest(userId)
          : await client.friends.declineRequest(userId);
        row = {
          ...criteriaRecord,
          userId,
          action,
          ok: isSuccessfulGameResponse(response),
          status: response.status,
          data: response.data,
        };
      }


      batch.completeTarget(userId, row.ok === undefined || row.ok);

      return row;
    });

    const acceptedResults = results.filter((item) => item.action === "accept");
    const declinedResults = results.filter((item) => item.action === "decline");

    return {
      selfUserId,
      notAttemptedTotal: plan.actions.length - results.length,
      requestedTotal: candidates.length,
      missingRequests: missingRequestIds.length,
      ...(manual ? { missingRequestIds } : {}),
      talentTotalsCached: files?.stats.cached || 0,
      talentTotalsLoaded: files?.stats.requested || 0,
      eligibleTotal: plan.eligibleTargets.length,
      selectedTotal: plan.acceptedTargets.length,
      rejectedTotal: plan.rejectedTargets.length,
      skippedEligibleOverflow: plan.skippedEligibleOverflow,
      skippedByCriteria: plan.evaluated.filter((item) => item.evaluation.failed.length > 0).length,
      skippedUnknownCriteria: plan.evaluated.filter((item) => item.evaluation.failed.length === 0 && item.evaluation.unknown.length > 0).length,
      acceptedCount: dryRun ? acceptedResults.length : acceptedResults.filter((item) => item.ok).length,
      declinedCount: dryRun ? declinedResults.length : declinedResults.filter((item) => item.ok).length,
      acceptFailCount: dryRun ? 0 : acceptedResults.filter((item) => !item.ok).length,
      declineFailCount: dryRun ? 0 : declinedResults.filter((item) => !item.ok).length,
      okCount: dryRun ? results.length : results.filter((item) => item.ok).length,
      failCount: dryRun ? 0 : results.filter((item) => !item.ok).length,
      delayMs,
      dryRun,
      criteria: serializeFriendCriteria(criteria),
      results,
      targets: plan.acceptedTargets.map((target) => buildFriendCriteriaRecord(target, target.evaluation)),
      rejectedTargets: plan.rejectedTargets.map((target) => buildFriendCriteriaRecord(target, target.evaluation)),
    };
  }));
}

async function openFriendCleanupProfilePages(client, batch, pageSize = FRIEND_CLEANUP_PAGE_SIZE, selfUserId = null,
  damagePreview = null, knownFriendIds = undefined, inlineProfiles = null) {
  const cached = new Map();
  let pagesRead = 0;
  let findingLast = true;
  const readPage = async (page) => {
    if (batch.isCancelled?.()) return [];
    if (cached.has(page)) return cached.get(page);
    const items = listOrThrow(await client.friends.profiles(page, { pageSize }), "профили друзей");
    cached.set(page, items);
    pagesRead += 1;
    batch.update({
      stage: findingLast ? "Finding last friends page" : "Checking friends from last page",
      profilePagesLoaded: pagesRead,
      profilePagesTotal: null,
    });
    return items;
  };

  let friendIds = knownFriendIds;
  const readIds = async () => {
    if (friendIds !== undefined || !client.friends.list || batch.isCancelled?.()) return;
    try {
      friendIds = await loadFriendIds(client, inlineProfiles);
      friendIds.delete(String(selfUserId));
    } catch (error) {
      if (error.code === "AUTH_REQUIRED" || [401, 403, 429].includes(error.status)) throw error;
      inlineProfiles?.clear();
      friendIds = null; // Fall back to the profile feed.
    }
  };
  let friendWeeklyTotals;
  const makePager = (lastPage, profileRowsTotal) => {
    // The profile feed includes the active player. The flat roster does not.
    const selfOnPage = selfUserId && [...cached.values()].some((rows) =>
      rows.some((row) => String(row?.userId) === String(selfUserId)));
    const friendsTotal = friendIds?.size ?? Math.max(0, profileRowsTotal - (selfOnPage ? 1 : 0));
    return { lastPage, profileRowsTotal, friendsTotal, friendIds, readPage, friendWeeklyTotals };
  };
  // Some versions return talents inline with the roster, even on a small
  // account with only one page of authority profiles.
  if (inlineProfiles) await readIds();
  // Only short-circuit an empty, damage-only preview. Never pick a removal
  // target from the ranking or bypass the usual profile order and approval.
  if (damagePreview) {
    await readIds();
    if (friendIds && !batch.isCancelled?.()) {
      friendWeeklyTotals = rankedFriendTotals(friendIds, damagePreview.weekly);
      if (!friendWeeklyTotals.length || friendWeeklyTotals[0] >= damagePreview.minimum) {
        return { ...makePager(-1, 0), noDamageMatches: true };
      }
    }
  }
  const first = await readPage(0);
  if (first.length === 0 || batch.isCancelled?.()) {
    return makePager(-1, 0);
  }
  // Estimate the last page with the effective server cap, not the requested
  // page size. Verify it because the roster can change between the two reads.
  if (first.length >= FRIEND_PROFILE_PAGE_SIZE && client.friends.list) {
    await readIds();
    const guess = Math.ceil(friendIds?.size / first.length) - 1;
    if (guess >= 0 && guess < MAX_FRIEND_PROFILE_PAGES && !batch.isCancelled?.()) {
      const tail = await readPage(guess);
      if (tail.length && (tail.length < first.length || !(await readPage(guess + 1)).length)) {
        findingLast = false;
        return makePager(guess, guess * first.length + tail.length);
      }
    }
  }
  let lower = 0;
  let upper = 1;
  while (upper < MAX_FRIEND_PROFILE_PAGES && !batch.isCancelled?.()) {
    if ((await readPage(upper)).length === 0) break;
    lower = upper;
    upper = Math.min(MAX_FRIEND_PROFILE_PAGES, upper * 2);
  }
  if (upper === MAX_FRIEND_PROFILE_PAGES && (await readPage(upper - 1)).length >= first.length) {
    throw new Error("Friend profile pagination exceeded its page limit.");
  }
  while (lower + 1 < upper && !batch.isCancelled?.()) {
    const middle = Math.floor((lower + upper) / 2);
    if ((await readPage(middle)).length > 0) lower = middle;
    else upper = middle;
  }
  const lastPage = batch.isCancelled?.() ? -1 : lower;
  const lastItems = lastPage >= 0 ? await readPage(lastPage) : [];
  findingLast = false;
  return makePager(lastPage, lastPage < 0 ? 0 : lastPage * first.length + lastItems.length);
}

function selectFriendCleanupTargets(candidates, criteria, max) {
  const evaluated = [];
  const targets = [];
  let skippedPassed = 0;
  let skippedUnknownCriteria = 0;

  for (const candidate of candidates) {
    const evaluation = evaluateFriendCriteria(candidate, criteria);
    evaluated.push({ candidate, evaluation });
    if (evaluation.failed.length > 0) {
      targets.push({
        ...candidate,
        evaluation,
      });
      if (max !== null && targets.length >= max) break;
      continue;
    }
    if (evaluation.unknown.length > 0) {
      skippedUnknownCriteria += 1;
      continue;
    }
    skippedPassed += 1;
  }

  return {
    evaluated,
    targets,
    skippedPassed,
    skippedUnknownCriteria,
    failedTotal: targets.length,
    skippedOverflow: 0,
  };
}

function unwrapFriendSummaryPayload(payload) {
  const root = payload && typeof payload === "object" ? payload : null;
  if (!root) {
    return null;
  }
  return root.data && typeof root.data === "object" && !Array.isArray(root.data)
    ? root.data
    : root;
}

function extractTalentPointsTotal(payload) {
  const root = unwrapFriendSummaryPayload(payload);
  return friendCounter(root?.overview?.talentPointsTotal);
}

async function attachTalentPointsTotals(client, candidates, batch, criteria = null, max = null, files = null) {
  const enriched = candidates.map((candidate) => ({ ...candidate }));
  let loaded = 0;
  let unavailable = 0;
  let failed = criteria ? enriched.filter((candidate) => evaluateFriendCriteria(candidate, criteria).failed.length > 0).length : 0;
  const pending = enriched.filter((candidate) => {
    if (!criteria) return true;
    const evaluation = evaluateFriendCriteria(candidate, criteria);
    return evaluation.failed.length === 0 && evaluation.unknown.some((check) => ["talents", "talentPointsTotal"].includes(check.key));
  });
  // Only read personal files still needed for a decision. Callers that supply
  // a limit can defer the remaining files to a later batch.
  for (let offset = 0; offset < pending.length && (max === null || failed < max) && !batch.isCancelled?.(); offset += 4) {
    await Promise.all(pending.slice(offset, offset + 4).map(async (candidate) => {
      const total = files ? await files.get(candidate.userId) : await readTalentTotal(client, candidate.userId);
      candidate.talentPointsTotal = total;
      if (criteria?.needsTalents && candidate.talentsCount == null) candidate.talentsCount = total;
      if (total === null) unavailable += 1;
      if (criteria && evaluateFriendCriteria(candidate, criteria).failed.length > 0) failed += 1;
      loaded += 1;
    }));
    batch.update({
      stage: "Checking talent totals",
      talentTotalsLoaded: loaded,
      talentTotalsCached: files?.stats.cached || 0,
      talentTotalsTotal: pending.length,
      talentTotalsUnavailable: unavailable,
    });
  }
  return {
    candidates: enriched,
    unavailable,
    loaded,
    unchecked: pending.length - loaded,
  };
}

function normalizeFriendCleanupCriteria(options = {}) {
  const criteria = normalizeFriendCriteriaOptions(options);
  const minTalentTotal = criteria.minTalents ?? criteria.minTalentAchievement;
  const rawAuthority = options.minAuthority ?? options["min-authority"];
  const minAuthority = friendCounter(rawAuthority);
  if (rawAuthority != null && rawAuthority !== "" && !minAuthority) {
    throw new Error("Порог авторитета должен быть целым числом больше нуля.");
  }
  if (!criteria.needsWeeklyDamage && minTalentTotal === null && minAuthority === null) {
    throw new Error("Укажите хотя бы один порог для чистки — авторитет, таланты или урон за неделю.");
  }

  return {
    ...criteria,
    minAuthority,
    needsAuthority: minAuthority !== null,
    minTalents: null,
    minTalentAchievement: minTalentTotal,
    needsTalents: false,
    needsTalentAchievement: minTalentTotal !== null,
    hasAny: true,
  };
}

async function readTalentTotal(client, userId) {
  const response = await client.friends.achievementSummary(userId).catch(() => null);
  return isSuccessfulGameResponse(response) ? extractTalentPointsTotal(response.data) : null;
}

async function planFriendCleanup(client, candidates, criteria, max, batch, previous = {}, files = null) {
  // The game returns high authority first. Reverse before sorting so equal
  // authority values retain the order closest to the end of its list.
  const ordered = [...candidates].reverse().sort((left, right) =>
    (left.authority ?? Number.POSITIVE_INFINITY) - (right.authority ?? Number.POSITIVE_INFINITY));
  const preferKnown = criteria.needsTalentAchievement && criteria.needsAuthority;
  const needsTalentSummary = (candidate) => {
    if (!criteria.needsTalentAchievement || preferKnown) return false;
    const evaluation = evaluateFriendCriteria(candidate, criteria);
    return evaluation.failed.length === 0
      && evaluation.unknown.some((check) => check.key === "talentPointsTotal");
  };
  const scanned = [];
  let confirmedFailures = 0;
  let loaded = 0;
  let unavailable = 0;

  for (let offset = 0; offset < ordered.length && (max === null || confirmedFailures < max) && !batch.isCancelled?.();) {
    const size = max === null ? 4 : Math.min(4, max - confirmedFailures);
    const chunk = ordered.slice(offset, offset + size).map((candidate) => ({ ...candidate }));
    if (preferKnown) {
      // Work on copies so an old directory value never becomes a new
      // friend-profiles observation when we flush after the scan.
      for (const candidate of chunk) {
        candidate.talentPointsTotal = friendCounter(candidate.talentPointsTotal)
          ?? friendCounter(candidate.talentsCount) ?? files?.known(candidate.userId) ?? null;
      }
    }
    const pending = chunk.filter(needsTalentSummary);
    await Promise.all(pending.map(async (candidate) => {
      const total = files ? await files.get(candidate.userId) : await readTalentTotal(client, candidate.userId);
      candidate.talentPointsTotal = total;
      if (total === null) unavailable += 1;
      loaded += 1;
    }));
    if (pending.length > 0) {
      batch.update({
        stage: "Checking talent totals",
        talentTotalsLoaded: (previous.loaded || 0) + loaded,
        talentTotalsCached: files?.stats.cached || 0,
        talentTotalsTotal: null,
        talentTotalsUnavailable: (previous.unavailable || 0) + unavailable,
      });
    }
    scanned.push(...chunk);
    confirmedFailures += chunk.filter((candidate) =>
      evaluateFriendCriteria(candidate, criteria).failed.length > 0).length;
    offset += chunk.length;
  }

  return {
    selection: selectFriendCleanupTargets(scanned, criteria, max),
    byTalents: preferKnown ? scanned.filter(row => row.talentPointsTotal != null).length : 0,
    byAuthority: preferKnown ? scanned.filter(row => row.talentPointsTotal == null && row.authority != null).length : 0,
    scannedTotal: scanned.length,
    scanComplete: scanned.length === ordered.length,
    talentTotalsLoaded: loaded,
    talentTotalsUnavailable: unavailable,
    talentTotalsUnchecked: null,
  };
}

// Revalidate only approved IDs. Authority comes from the current profiles
// feed, never from a preview value sent back by the browser.
async function openApprovedFriendCleanup(client, approved, selfUserId, max, batch, criteria, inlineProfiles = null) {
  if (!Array.isArray(approved) || approved.some((item) => item?.action !== "remove"
    || !/^[1-9]\d*$/.test(String(item.userId)))) throw new Error("Проверьте список удаления заново.");
  const ids = [...new Set(approved.map((row) => String(row.userId)))];
  if (!ids.length || (max != null && ids.length > max)) throw new Error("Проверьте число отмеченных друзей.");
  const friendIds = batch.isCancelled?.() ? new Set() : await loadFriendIds(client, inlineProfiles);
  friendIds.delete(String(selfUserId));
  const eligible = ids.filter((id) => friendIds.has(id));
  const profiles = new Map();
  if (criteria?.needsAuthority && eligible.length && !batch.isCancelled?.()) {
    const wanted = new Set(eligible);
    const pager = await openFriendCleanupProfilePages(client, batch, undefined, selfUserId, null, friendIds);
    for (let page = pager.lastPage; page >= 0 && wanted.size && !batch.isCancelled?.(); page--) {
      for (const item of await pager.readPage(page)) {
        const id = normalizeFriendCandidateRecord(item).userId;
        if (wanted.delete(id)) profiles.set(id, { ...item, userId: id });
      }
    }
  }
  // Missing authority stays unknown. Never fill gaps with other friends.
  const selected = eligible.reverse().map((userId) => profiles.get(userId) || { userId });
  return {
    lastPage: selected.length ? 0 : -1,
    friendsTotal: friendIds.size, friendIds, selectedOnly: true,
    readPage: async () => selected,
  };
}

async function cleanupFriends(options = {}, sessionPath) {
  return runFriendsBatchSerialized("cleanup", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkFriendAccount(options, selfUserId);
    const criteria = normalizeFriendCleanupCriteria(options);

    const max = asPositiveInt(options.max, null);
    const delayMs = asNonNegativeInt(options.delayMs ?? options["delay-ms"], 300) ?? 300;
    const dryRun = criteria.dryRun;
    const removeDelayMs = dryRun ? 0 : Math.max(delayMs, FRIEND_CLEANUP_MIN_REMOVE_DELAY_MS);

    let weeklyDamageByUserId = null;
    if (criteria.needsWeeklyDamage && !batch.isCancelled?.()) {
      batch.update({ stage: "Loading weekly damage" });
      weeklyDamageByUserId = await loadWeeklyDamageMap(client, criteria.weeklyTopLimit);
    }
    batch.update({ stage: "Finding last friends page" });
    const damagePreview = dryRun && weeklyDamageByUserId && !criteria.needsTalentAchievement && !criteria.needsAuthority
      ? { weekly: weeklyDamageByUserId, minimum: criteria.minWeeklyDamage } : null;
    const inlineProfiles = criteria.needsTalentAchievement && criteria.needsAuthority ? new Map() : null;
    const pager = !dryRun && options.approved !== undefined
      ? await openApprovedFriendCleanup(client, options.approved, selfUserId, max, batch, criteria, inlineProfiles)
      : await openFriendCleanupProfilePages(client, batch, undefined, selfUserId, damagePreview, undefined, inlineProfiles);
    batch.update({ profileLastPage: pager.lastPage >= 0 ? pager.lastPage : null, friendsTotal: pager.friendsTotal });
    const files = criteria.needsTalentAchievement && pager.lastPage >= 0
      ? await openPersonalFiles(client, { batch, force: toBool(options.forceRefresh), recheckBelow: dryRun ? null : criteria.minTalentAchievement }) : null;
    const seen = new Set();
    let targets = [];
    let evaluatedTotal = pager.noDamageMatches ? pager.friendsTotal : 0;
    let skippedPassed = pager.noDamageMatches ? pager.friendWeeklyTotals.length : 0;
    let skippedUnknownCriteria = evaluatedTotal - skippedPassed;
    let byTalents = 0, byAuthority = 0;
    let talentTotalsLoaded = 0;
    let talentTotalsUnavailable = 0;
    const observations = [];
    let page = pager.lastPage;
    try {
      for (; page >= 0 && !batch.isCancelled?.() && (max === null || targets.length < max); page -= 1) {
        batch.update({ stage: "Checking friends from last page", profileScanPage: page });
        const pageItems = await pager.readPage(page);
        if (batch.isCancelled?.()) break;
        let candidates = pageItems.map((item) => normalizeFriendCandidateRecord(item)).filter((candidate) => {
          if (!candidate.userId || candidate.userId === String(selfUserId) || seen.has(candidate.userId)
            || (pager.friendIds && !pager.friendIds.has(candidate.userId))) return false;
          seen.add(candidate.userId);
          return true;
        });
        const at = new Date().toISOString();
        for (const player of candidates) {
          const inline = inlineProfiles?.get(player.userId);
          if (inline) {
            player.talentsCount ??= inline.talentsCount;
            player.authority ??= inline.authority;
            player.nickname ||= inline.nickname;
          }
          if (player.talentsCount != null) player.talentPointsTotal = player.talentsCount;
          if (player.authority == null && player.talentsCount == null) continue;
          if (files) files.observe(player, "friend-profiles");
          else if (criteria.needsAuthority || player.talentsCount != null) observations.push({ player, source: "friend-profiles", at });
        }
        if (weeklyDamageByUserId) candidates = attachWeeklyDamage(candidates, weeklyDamageByUserId);
        const plan = await planFriendCleanup(client, candidates, criteria,
          max === null ? null : max - targets.length, batch,
          { loaded: talentTotalsLoaded, unavailable: talentTotalsUnavailable }, files);
        targets.push(...plan.selection.targets);
        evaluatedTotal += plan.scannedTotal;
        byTalents += plan.byTalents;
        byAuthority += plan.byAuthority;
        skippedPassed += plan.selection.skippedPassed;
        skippedUnknownCriteria += plan.selection.skippedUnknownCriteria;
        talentTotalsLoaded += plan.talentTotalsLoaded;
        talentTotalsUnavailable += plan.talentTotalsUnavailable;
        batch.update({
          authorityProfilesTotal: evaluatedTotal,
          stage: "Checking friends from last page",
        });
        if (!plan.scanComplete) break;
      }
    } finally {
      if (files) await files.flush();
      if (observations.length) await saveObservations(observations);
    }
    const scanComplete = page < 0 && !batch.isCancelled?.() && !pager.selectedOnly;
    targets = restrictFriendPlan(targets, options.approved, () => "remove", (item) => item.userId);

    batch.setPlan(targets.length, {
      stage: dryRun ? "Previewing friend cleanup" : "Cleaning friends",
      authorityProfilesTotal: evaluatedTotal,
      profileScanPage: null,
    });

    const results = await runFriendTargetBatch(targets, { delayMs: removeDelayMs, batch }, async (target) => {
      const userId = String(target.userId);
      const criteriaRecord = buildFriendCriteriaRecord(target, target.evaluation);
      let row;
      if (dryRun) {
        row = {
          ...criteriaRecord,
          userId,
          dryRun: true,
        };
      } else {
        const removeResponse = await client.friends.remove(userId);
        row = {
          ...criteriaRecord,
          userId,
          ok: isInteractionResponseSuccessful(removeResponse),
          unconfirmed: isUnconfirmedInteraction(removeResponse),
          status: removeResponse.status,
          data: isUnconfirmedInteraction(removeResponse) ? { message: "Игра не подтвердила удаление. Обновите список." } : removeResponse.data,
        };
      }


      batch.completeTarget(userId, row.ok === undefined || row.ok);

      return row;
    });

    return {
      selfUserId,
      notAttemptedTotal: targets.length - results.length,
      requestedTotal: pager.friendsTotal,
      ...(pager.friendWeeklyTotals ? { friendWeeklyTotals: pager.friendWeeklyTotals } : {}),
      ...(criteria.needsTalentAchievement && criteria.needsAuthority ? { byTalents, byAuthority } : {}),
      evaluatedTotal,
      scanComplete,
      failedCriteriaTotal: targets.length,
      selectedTotal: targets.length,
      skippedPassed,
      skippedUnknownCriteria,
      skippedOverflow: 0,
      talentTotalsUnavailable,
      talentTotalsLoaded,
      talentTotalsCached: files?.stats.cached || 0,
      talentTotalsRequested: files?.stats.requested || 0,
      talentTotalsUnchecked: null,
      okCount: dryRun ? results.length : results.filter((item) => item.ok).length,
      failCount: dryRun ? 0 : results.filter((item) => !item.ok).length,
      delayMs: removeDelayMs,
      dryRun,
      criteria: serializeFriendCriteria(criteria),
      results,
      targets: targets.map((target) => buildFriendCriteriaRecord(target, target.evaluation)),
    };
  }));
}

async function runFriendTargetBatch(targets, { delayMs = 0, continueOnError = true, onChunk = async () => {}, batch = null }, operation) {
  const results = [];
  const concurrency = delayMs > 0 || !continueOnError ? 1 : 3;
  for (let offset = 0; offset < targets.length; offset += concurrency) {
    if (batch?.isCancelled?.()) break;
    const settled = await Promise.allSettled(targets.slice(offset, offset + concurrency).map(operation));
    for (const item of settled) {
      if (item.status === "fulfilled") results.push(item.value);
    }
    await onChunk();
    const failure = settled.find((item) => item.status === "rejected");
    if (failure) throw failure.reason;
    // POSTs are never replayed automatically. Stop scheduling after throttling
    // or auth failure; all already dispatched requests have settled here.
    if (settled.some(({ value: row }) => row.unconfirmed || [401, 403, 429].includes(row.status) || row.status >= 500
      || (row.ok === false && (!continueOnError || /недостаточно|не хватает|not enough|insufficient/i.test(getGameResponseMessage(row)))))) break;
    if (delayMs > 0 && offset + concurrency < targets.length) {
      if (batch?.wait) await batch.wait(delayMs);
      else await sleep(delayMs);
    }
  }
  return results;
}

function selectDamageInteractionTargets(rows, options, selfUserId, type, progress) {
  const max = asPositiveInt(options.max, null);
  const positive = HIGHEST_AUTHORITY_INTERACTION_TYPES.has(type);
  const seen = new Set();
  const selection = { strategy: positive ? "highest_weekly_damage" : "lowest_weekly_damage", source: "weekly_top_100", skippedSelf: 0, skippedAlreadyPerformed: 0, skippedWithoutDamage: 0 };
  const candidates = [];
  for (const row of rows) {
    const userId = String(row.userId);
    if (!/^\d+$/.test(userId) || seen.has(userId)) continue;
    seen.add(userId);
    if (userId === String(selfUserId)) { selection.skippedSelf += 1; continue; }
    if (hasCompletedInteraction(progress, type, userId)) { selection.skippedAlreadyPerformed += 1; continue; }
    if (row.weeklyDamage === null || row.weeklyDamage === undefined || !Number.isFinite(Number(row.weeklyDamage))) {
      selection.skippedWithoutDamage += 1;
      continue;
    }
    candidates.push({ ...row, userId });
  }
  candidates.sort((left, right) => (positive ? -1 : 1) * (left.weeklyDamage - right.weeklyDamage) || Number(left.userId) - Number(right.userId));
  selection.eligibleTotal = candidates.length;
  selection.shortfall = max === null ? 0 : Math.max(0, max - candidates.length);
  return { targets: max === null ? candidates : candidates.slice(0, max), selection };
}

async function runFriendsAction(options = {}, sessionPath) {
  return runFriendsBatchSerialized("action", async (batch) => withContext(sessionPath, async ({ client, selfUserId }) => {
    const type = String(options.type || "").trim();
    if (!INTERACTION_TYPES.has(type)) {
      throw new Error(`Unsupported interaction type: ${type}`);
    }

    checkFriendAccount(options, selfUserId);
    batch.update({ stage: "Loading friends profiles" });
    const fromUserId = options.fromUserId ? String(options.fromUserId) : selfUserId;
    if (String(fromUserId) !== String(selfUserId)) throw new Error("Friend actions must use the active account.");
    const progress = await readInteractionProgress(getMoscowDateKey(), selfUserId);
    const profiles = await loadFriendAuthorityProfiles(client, selfUserId, batch, {
      type, progress, max: options.max, candidateIds: options.candidateIds,
    });
    if (profiles.length) {
      const at = new Date().toISOString();
      await saveObservations(profiles.map((player) => ({ player, source: "friend-profiles", at })));
    }
    const { targets: planned, selection } = selectFriendInteractionTargets(
      profiles,
      options,
      selfUserId,
      type,
      progress,
    );
    const delayMs = asNonNegativeInt(options.delayMs, 0) ?? 0;
    const dryRun = toBool(options.dryRun, false);
    let targets = restrictFriendPlan(planned, options.approved, () => type, (item) => item.userId);
    if (type === "Fight" && targets.length && !batch.isCancelled?.()) {
      const { price, balance, affordable } = await friendFightBudget(client, selfUserId);
      if (!dryRun && affordable < targets.length) {
        throw new Error("Не хватает папирос. Обновите список перед наездом. Доступно наездов — " + affordable + ".");
      }
      selection.unaffordable = Math.max(0, targets.length - affordable);
      targets = targets.slice(0, affordable);
      selection.price = price;
      selection.balance = balance;
      selection.cost = targets.length * price;
    }
    const continueOnError = toBool(options.continueOnError, true);
    let progressChanged = false;

    batch.setPlan(targets.length, {
      stage: dryRun ? "Previewing targets" : "Performing actions",
      currentTarget: null,
    });

    const results = await runFriendTargetBatch(targets, {
      delayMs: dryRun ? 0 : delayMs,
      continueOnError,
      batch,
      onChunk: async () => {
        if (progressChanged) {
          await saveInteractionProgress(progress, selfUserId);
          progressChanged = false;
        }
      },
    }, async (target) => {
      if (dryRun) {
        batch.completeTarget(target.userId, true);
        return {
          toUserId: target.userId,
          nickname: target.nickname,
          dryRun: true,
          weeklyDamage: target.weeklyDamage,
          weeklyRank: target.weeklyRank,
          authority: target.authority,
        };
      } else {
        const response = await client.interactions.perform({
          fromUserId,
          toUserId: target.userId,
          type,
        });
        const row = {
          toUserId: target.userId,
          nickname: target.nickname,
          ok: isInteractionResponseSuccessful(response),
          unconfirmed: isUnconfirmedInteraction(response),
          status: response.status,
          data: isUnconfirmedInteraction(response) ? { message: "Игра не подтвердила действие. Проверьте результат." } : response.data,
          weeklyDamage: target.weeklyDamage,
          weeklyRank: target.weeklyRank,
          authority: target.authority,
        };
        batch.completeTarget(target.userId, row.ok);

        if (
          ONE_PER_DAY_INTERACTION_TYPES.has(type)
          && (row.ok || isAlreadyPerformedInteractionResponse(response))
          && markCompletedInteraction(progress, type, target.userId)
        ) {
          progressChanged = true;
        }

        return row;
      }
    });

    if (type === "Fight" && !dryRun) economyStatusCache.delete(String(selfUserId));
    return {
      selfUserId, fromUserId, type,
      rankingTotal: profiles.length,
      selection,
      selectedTotal: targets.length,
      notAttemptedTotal: targets.length - results.length,
      okCount: dryRun ? results.length : results.filter((item) => item.ok).length,
      failCount: dryRun ? 0 : results.filter((item) => !item.ok).length,
      dryRun,
      continueOnError,
      delayMs,
      results,
      targets,
    };
  }));
}

function getGamePayload(response) {
  return response && Object.prototype.hasOwnProperty.call(response, "data") ? response.data : response;
}

async function getZarubaProfitCollectionGate(client, requestOptions = {}) {
  if (!client || !client.zaruba || typeof client.zaruba.state !== "function") {
    return {
      canCollect: false,
      active: false,
      checked: false,
      reason: "zaruba_state_unavailable",
    };
  }

  const response = await client.zaruba.state(requestOptions);
  if (!isZarubaStateResponse(response)) {
    return {
      canCollect: false,
      active: false,
      checked: false,
      reason: "zaruba_state_unavailable",
      status: response ? response.status : null,
    };
  }

  const state = normalizeZarubaState(response);
  const { active, claimReady, expired } = describeZarubaRound(state);
  return {
    canCollect: active,
    active,
    checked: true,
    reason: active ? null : claimReady ? "zaruba_reward_ready" : expired ? "zaruba_ended" : "zaruba_not_started",
    mode: state.active ? state.active.mode ?? state.active.Mode ?? state.active.id ?? null : null,
  };
}

async function assertZarubaStartedForProfitCollection(client, requestOptions = {}) {
  const gate = await getZarubaProfitCollectionGate(client, requestOptions);
  if (gate.canCollect) {
    return gate;
  }

  const error = new Error(
    gate.reason === "zaruba_state_unavailable"
      ? "Не удалось проверить Зарубу. Прибыль не собрана."
      : gate.reason === "zaruba_reward_ready" ? "Сначала заберите награду и начните следующую Зарубу."
      : gate.reason === "zaruba_ended" ? "Время Зарубы вышло. Дождитесь награды и начните следующую."
      : "Сначала начните Зарубу для сбора прибыли.",
  );
  error.code = gate.reason;
  error.gate = gate;
  throw error;
}

async function requestBusinessProfitCollection(client, requestOptions = {}) {
  const response = await client.business.collect(requestOptions);
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(getGameResponseMessage(response) || "Игра отклонила сбор общака.");
  }
  return response;
}

async function collectBusinessProfitAfterZarubaCheck(client, requestOptions = {}) {
  const gate = await assertZarubaStartedForProfitCollection(client, requestOptions);
  const response = await requestBusinessProfitCollection(client, requestOptions);
  return { gate, response };
}

async function loadPrisonAutomationState(options = {}) {
  const statePath = options.statePath || PRISON_AUTOMATION_LATEST_PATH;
  let body;
  try {
    body = await fs.readFile(statePath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return normalizePrisonAutomationState({ queue: [] });
    }
    throw error;
  }

  try {
    return normalizePrisonAutomationState(JSON.parse(body));
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }

    let backupPath = null;
    try {
      backupPath = await archiveCorruptPrisonAutomationState(statePath);
    } catch (archiveError) {
      console.warn(
        `[ui-service] Prison automation state is invalid JSON and could not be archived: ${archiveError.message}`,
      );
    }

    const safeState = normalizePrisonAutomationState({
      enabled: false,
      queue: [],
      autoCollectProfit: false,
      usePodogrev: false,
    });
    try {
      await writePrisonAutomationStateAtomically(
        statePath,
        `${JSON.stringify(safeState, null, 2)}\n`,
      );
    } catch (saveError) {
      console.warn(
        `[ui-service] Could not save the safely disabled prison automation state: ${saveError.message}`,
      );
    }

    const backupMessage = backupPath
      ? ` Archived as ${path.basename(backupPath)}.`
      : "";
    console.warn(
      `[ui-service] Prison automation state is invalid JSON; its automation settings were reset and disabled.${backupMessage}`,
    );
    return safeState;
  }
}

function getSessionSelfUserId(session) {
  const user = session && session.telegram && session.telegram.initDataUnsafe
    ? session.telegram.initDataUnsafe.user
    : null;
  const selfUserId = user && user.id !== undefined && user.id !== null
    ? String(user.id).trim()
    : "";
  return /^\d+$/.test(selfUserId) ? selfUserId : null;
}

function getAccountArtifactPath(accountId, fileName) {
  const normalizedAccountId = String(accountId || "").trim();
  if (!/^\d+$/.test(normalizedAccountId)) {
    throw new Error("A numeric account ID is required for account-scoped state.");
  }
  return path.join(ARTIFACTS_DIR, "accounts", normalizedAccountId, fileName);
}

async function migrateLegacyPrisonAutomationState(accountId, statePath) {
  try {
    await fs.access(PRISON_AUTOMATION_ACCOUNT_MIGRATION_PATH);
    return false;
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }

  void statePath;
  await writePrisonAutomationStateAtomically(
    PRISON_AUTOMATION_ACCOUNT_MIGRATION_PATH,
    `${JSON.stringify({
      accountId,
      copied: 0,
      legacyStatePreserved: true,
      migratedAt: new Date().toISOString(),
    }, null, 2)}\n`,
  );
  return false;
}

async function resolvePrisonAutomationAccountContext(sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const session = await loadSessionSnapshot(resolvedSessionPath);
  const accountId = getSessionSelfUserId(session);
  if (!accountId) {
    throw new Error("Cannot isolate prison automation without the active account ID.");
  }
  const statePath = getAccountArtifactPath(accountId, "prison-automation-latest.json");
  await migrateLegacyPrisonAutomationState(accountId, statePath);
  return { accountId, statePath, sessionPath: resolvedSessionPath };
}

async function savePrisonAutomationState(value, options = {}) {
  const previousVersion = Math.max(
    0,
    Number(prisonAutomationRuntime.state && prisonAutomationRuntime.state.version) || 0,
  );
  const state = normalizePrisonAutomationState({
    ...value,
    version: previousVersion + 1,
    updatedAt: new Date().toISOString(),
  });
  await writePrisonAutomationStateAtomically(
    options.statePath || prisonAutomationRuntime.statePath || PRISON_AUTOMATION_LATEST_PATH,
    `${JSON.stringify(state, null, 2)}\n`,
  );
  prisonAutomationRuntime.state = state;
  return state;
}

async function archiveCorruptPrisonAutomationState(statePath) {
  const parsedPath = path.parse(statePath);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const backupPath = path.join(
      parsedPath.dir,
      `${parsedPath.name}.corrupt-${Date.now()}-${attempt}${parsedPath.ext || ".json"}`,
    );
    try {
      await fs.rename(statePath, backupPath);
      return backupPath;
    } catch (error) {
      if (error && error.code === "EEXIST") {
        continue;
      }
      if (error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }
  throw new Error("Could not reserve a filename for the corrupt prison automation state.");
}

async function writePrisonAutomationStateAtomically(statePath, body) {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  const temporaryPath = `${statePath}.${process.pid}.${Date.now()}.${prisonAutomationStateWriteSequence += 1}.tmp`;
  try {
    const fileHandle = await fs.open(temporaryPath, "w");
    try {
      await fileHandle.writeFile(body, "utf8");
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }
    await fs.rename(temporaryPath, statePath);
  } catch (error) {
    try {
      await fs.unlink(temporaryPath);
    } catch (cleanupError) {
      if (!cleanupError || cleanupError.code !== "ENOENT") {
        console.warn(`[ui-service] Could not remove temporary prison automation state: ${cleanupError.message}`);
      }
    }
    throw error;
  }
}

function buildPrisonAutomationView(value) {
  const state = normalizePrisonAutomationState(value || prisonAutomationRuntime.state || {});
  return {
    ...state,
    serverRunning: prisonAutomationRuntime.running,
    tickCount: prisonAutomationRuntime.tickCount,
    accountId: prisonAutomationRuntime.accountId,
  };
}

function getChefirRecoveryDecision(energyPolicy, initData, requiredEnergy) {
  return getRecoveryDecision("chefir", energyPolicy, initData, requiredEnergy);
}

async function restorePrisonAutomationEnergyIfNeeded(client, state, initData, requiredEnergy, checkpoint) {
  const energy = initData?.energy == null ? null : asNumber(initData.energy, null);
  const recovery = {
    attempted: false, used: false, source: null, reason: null, beforeEnergy: energy, afterEnergy: energy,
    requiredEnergy, attempts: [],
  };
  if (energy === null || energy >= requiredEnergy) return { ...recovery, initData, energy };

  const policy = mergePrisonEnergyPolicy(state.energyPolicy);
  state.energyPolicy = policy;
  const order = policy.order === "soap_chefir" ? ["soap", "chefir"] : ["chefir", "soap"];
  for (const source of order) {
    const decision = getRecoveryDecision(source, policy, initData, requiredEnergy);
    if (!decision.canUse && decision.reason === source + "_disabled") continue;
    recovery.attempts.push(decision);
    if (!decision.canUse) continue;

    const field = source + "SpentToday";
    const previous = policy[field];
    // Reserve the entire price before dispatch. A timeout or process restart
    // must not refund a possibly accepted operation, or spend both resources.
    policy[field] = previous + decision.price;
    if (checkpoint) {
      try { await checkpoint(state); }
      catch (error) {
        policy[field] = previous;
        throw error;
      }
    }
    recovery.attempted = true;
    recovery.source = source;
    const method = source === "soap" ? "useSoap" : "useChefir";
    const response = typeof client.players?.[method] === "function"
      ? await client.players[method]()
      : await client.post("/api/player/energy/use-" + source, { json: {}, retryOnAuth: false, rateLimitRetries: 0 });
    const data = getGamePayload(response);
    if (!isSuccessfulGameResponse(response) || data?.success !== true) {
      if (data?.success === false) policy[field] = previous;
      return { ...recovery, reason: source + "_failed", status: response?.status, initData, energy };
    }

    const receipt = data.data || data;
    const balanceAfter = receipt.currencies?.[source];
    const balanceBefore = source === "soap" ? decision.soapBalance : decision.chefirBalance;
    if (balanceAfter != null && balanceBefore - Number(balanceAfter) > decision.price) {
      policy[field] = previous + balanceBefore - Number(balanceAfter);
      policy[source === "soap" ? "allowSoap" : "allowChefir"] = false;
      throw new Error("Списано больше ожидаемого. Восстановление этим ресурсом отключено, проверьте баланс.");
    }
    const nextInitData = receipt.energy != null && Number.isFinite(Number(receipt.energy))
      ? { ...initData, energy: Number(receipt.energy),
          currencies: { ...initData.currencies, [source]: balanceBefore - decision.price, ...receipt.currencies } }
      : getGamePayload(await client.players.init()) || {};
    const nextEnergy = asNumber(nextInitData.energy, null);
    return {
      ...recovery, used: true, reason: source + "_used", cost: decision.price, afterEnergy: nextEnergy,
      status: response.status, initData: nextInitData, energy: nextEnergy,
    };
  }
  return {
    ...recovery, reason: recovery.attempts.find(attempt => attempt.reason)?.reason || "energy_recovery_unavailable",
    initData, energy,
  };
}

function advancePrisonAutomationQueue(queue, options = {}) {
  const normalizedQueue = normalizePrisonAutomationState({ queue }).queue;
  if (normalizedQueue.length === 0) {
    return { queue: [], completedItem: null, repeated: false };
  }
  const [completedItem, ...rest] = normalizedQueue;
  const skipRemaining = options.skipRemaining === true;
  const creditedRuns = Math.max(1, asPositiveInt(options.completedRuns, 1) ?? 1);
  if (!skipRemaining && completedItem.goalType === "collection") {
    return {
      queue: [
        { ...completedItem, completedRuns: Number(completedItem.completedRuns || 0) + creditedRuns },
        ...rest,
      ],
      completedItem,
      repeated: true,
    };
  }
  const runTarget = Math.max(1, Number(completedItem.runTarget || completedItem.repeatCount || 1));
  const completedRuns = Math.min(
    runTarget,
    Number(completedItem.completedRuns || 0) + creditedRuns,
  );
  if (!skipRemaining && completedItem.goalType === "runs" && completedRuns < runTarget) {
    return {
      queue: [
        {
          ...completedItem,
          runTarget,
          completedRuns,
          repeatCount: runTarget - completedRuns,
        },
        ...rest,
      ],
      completedItem,
      repeated: true,
    };
  }
  return {
    queue: rest,
    completedItem,
    repeated: false,
  };
}

async function loadActiveZarubaPodogrevTask(client) {
  if (!client || !client.zaruba || typeof client.zaruba.state !== "function") {
    return { checked: false, active: false, task: null, reason: "zaruba_state_unavailable" };
  }
  const response = await client.zaruba.state();
  if (!isZarubaStateResponse(response)) {
    return { checked: false, active: false, task: null, reason: "zaruba_state_unavailable" };
  }
  const state = normalizeZarubaState(response);
  const active = describeZarubaRound(state).active;
  const tasks = active ? normalizeZarubaTasks(state.active) : [];
  const task = tasks.find((entry) => (
    entry
    && entry.kind === "podogrev"
    && entry.completed !== true
    && Number(entry.requiredAmount || 0) > Number(entry.currentAmount || 0)
  )) || null;
  return {
    checked: true,
    active,
    task,
    reason: !state.active
      ? "zaruba_not_started"
      : task
        ? null
        : "zaruba_podogrev_task_absent",
  };
}

function collectPodogrevForActiveZaruba(client, selfUserId) {
  return withHeatLock(selfUserId ?? client, () => collectZarubaHeat(client, selfUserId));
}

async function collectZarubaHeat(client, selfUserId) {
  const gate = await loadActiveZarubaPodogrevTask(client);
  if (!gate.checked || !gate.active || !gate.task) {
    return {
      ok: gate.checked,
      executed: false,
      reason: gate.reason,
      zaruba: gate,
    };
  }

  const remaining = Math.max(
    0,
    Number(gate.task.requiredAmount || 0) - Number(gate.task.currentAmount || 0),
  );
  const { status, tokens } = await loadHeat(client, selfUserId);
  const targetCount = Math.min(remaining, tokens.length);
  if (!targetCount) {
    return {
      ok: true, executed: false,
      reason: !status.available ? "podogrev_unavailable"
        : !status.leftQuota ? "podogrev_quota_exhausted" : "podogrev_energy_full",
      remaining, targetCount, status, zaruba: gate,
    };
  }

  const response = await client.podogrev.collectSelected(tokens.slice(0, targetCount));
  const result = confirmedHeatResponse(response, "Не удалось собрать подогрев");
  const applied = result.appliedEnergy == null || Number(result.appliedEnergy) > 0;
  if (selfUserId) economyStatusCache.delete(String(selfUserId));
  return {
    ok: true, executed: applied, type: "podogrev",
    reason: applied ? null : "podogrev_unavailable",
    remaining, requestedCount: targetCount, selectedCount: targetCount,
    before: status,
    response: { appliedEnergy: result.appliedEnergy ?? null, leftQuota: result.leftQuota ?? null },
    zaruba: gate,
  };
}

function getPrisonAutomationRunCount(runView) {
  if (!runView || typeof runView !== "object") {
    return null;
  }
  const progress = runView.progress && typeof runView.progress === "object" ? runView.progress : {};
  const value = runView.runs ?? progress.runs ?? progress.completedRuns ?? progress.level;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : null;
}

function getPrisonAutomationCompletionToken(runView) {
  if (!runView || (runView.completed !== true && !isMasterRunComplete(runView))) {
    return null;
  }
  const runs = getPrisonAutomationRunCount(runView);
  const checkpoint = asNonNegativeInt(
    runView.currentCheckpointIndex ?? (runView.progress && runView.progress.currentCheckpoint),
    0,
  ) ?? 0;
  return `completed:${runs === null ? "unknown" : runs}:${checkpoint}`;
}

function observePrisonAutomationRun(queueItem, runView, options = {}) {
  const currentRuns = getPrisonAutomationRunCount(runView);
  const hadBaseline = queueItem.observedRuns !== undefined && queueItem.observedRuns !== null;
  const previousRuns = hadBaseline ? Math.max(0, Number(queueItem.observedRuns) || 0) : null;
  const completionToken = getPrisonAutomationCompletionToken(runView);
  let completedRuns = hadBaseline && currentRuns !== null && currentRuns >= previousRuns
    ? currentRuns - previousRuns
    : 0;
  if (
    completedRuns === 0
    && hadBaseline
    && options.creditCompletedSnapshot === true
    && completionToken
    && completionToken !== queueItem.lastCompletionToken
  ) {
    completedRuns = 1;
  }
  if (currentRuns !== null) {
    queueItem.observedRuns = currentRuns;
  }
  if (completionToken) {
    queueItem.lastCompletionToken = completionToken;
  }
  return {
    baselineInitialized: !hadBaseline && currentRuns !== null,
    previousRuns,
    currentRuns,
    completedRuns: Math.max(0, Math.trunc(completedRuns)),
    completionToken,
  };
}

function isMasterRunComplete(view) {
  if (!view || typeof view !== "object") {
    return false;
  }
  const completedCheckpoints = Array.isArray(view.completed) ? view.completed : [];
  if (completedCheckpoints.length > 0 && completedCheckpoints.every(Boolean)) {
    return true;
  }
  const checkpoints = Array.isArray(view.checkpoints) ? view.checkpoints : [];
  return checkpoints.length > 0
    && Number(view.currentCheckpointIndex) >= checkpoints.length;
}

function getMasterRunCompletionCount(before, after) {
  const beforeRuns = getPrisonAutomationRunCount(before);
  const afterRuns = getPrisonAutomationRunCount(after);
  if (beforeRuns !== null && afterRuns !== null && afterRuns > beforeRuns) {
    return afterRuns - beforeRuns;
  }
  if (!isMasterRunComplete(before) && isMasterRunComplete(after)) {
    return 1;
  }
  const beforeProgress = before && before.progress && typeof before.progress === "object" ? before.progress : {};
  const afterProgress = after && after.progress && typeof after.progress === "object" ? after.progress : {};
  const beforeCheckpoint = asNonNegativeInt(
    (before && before.currentCheckpointIndex) ?? beforeProgress.currentCheckpoint,
    0,
  ) ?? 0;
  const afterCheckpoint = asNonNegativeInt(
    (after && after.currentCheckpointIndex) ?? afterProgress.currentCheckpoint,
    0,
  ) ?? 0;
  if (beforeCheckpoint > 0 && afterCheckpoint < beforeCheckpoint) {
    return 1;
  }
  return 0;
}

async function loadPrisonQueueCollectionStatus(client, queueItem) {
  const [catalog, inventoryResponse] = await Promise.all([
    loadWearableCatalog(client, { allowStale: true }),
    client.get("/api/clothing/inventory"),
  ]);
  if (!isSuccessfulGameResponse(inventoryResponse)) {
    throw new Error("Не удалось проверить собранные вещи для цели тюремной очереди.");
  }
  const targetType = queueItem.targetType === "master" ? "master" : "prison";
  const targetId = Number(queueItem.targetId);
  const dashboard = buildWearableDashboard(catalog, getGamePayload(inventoryResponse) || {}, {
    prisons: targetType === "prison" ? [{ id: targetId }] : [],
    masters: targetType === "master" ? [{ id: targetId }] : [],
  });
  const source = targetType === "master"
    ? dashboard.masters[String(targetId)] || dashboard.masters[targetId]
    : dashboard.prisons[String(targetId)] || dashboard.prisons[targetId];
  const totals = source && source.totals ? source.totals : {};
  const collected = Math.max(0, Number(totals.collected) || 0);
  const total = Math.max(0, Number(totals.total) || 0);
  const missingItems = source && Array.isArray(source.sets)
    ? source.sets.flatMap((set) => Array.isArray(set.missing) ? set.missing : [])
    : [];
  const missingModes = [...new Set(missingItems
    .map((item) => String(item && item.sourceMode || "").toLowerCase())
    .filter((mode) => mode === "day" || mode === "night"))];
  return {
    checkedAt: new Date().toISOString(),
    collected,
    total,
    missing: Math.max(0, total - collected),
    missingModes,
    complete: total > 0 && collected >= total,
    known: total > 0,
  };
}

function applyPrisonQueueCollectionStatus(queueItem, status) {
  queueItem.collectionCollected = status.collected;
  queueItem.collectionTotal = status.total;
  queueItem.collectionMissing = status.missing;
  queueItem.collectionCheckedAt = status.checkedAt;
  if (queueItem.targetType === "prison" && status.missingModes.length > 0) {
    const currentMode = queueItem.isDay === false ? "night" : "day";
    const selectedMode = status.missingModes.includes(currentMode) ? currentMode : status.missingModes[0];
    queueItem.isDay = selectedMode !== "night";
  }
  return status;
}

function applyPrisonAutomationQueueAdvance(state, options = {}) {
  const advanced = advancePrisonAutomationQueue(state.queue, options);
  state.queue = advanced.queue;
  const next = advanced.queue[0];
  if (next) {
    state.targetType = next.targetType;
    state.targetId = next.targetId;
    state.isDay = next.isDay;
  }
  return advanced;
}

function clearPrisonAutomationTimer() {
  if (prisonAutomationRuntime.timerId) {
    clearInterval(prisonAutomationRuntime.timerId);
  }
  prisonAutomationRuntime.timerId = null;
}

function applyPrisonAutomationTimer(state) {
  clearPrisonAutomationTimer();
  if (!state || (!state.enabled && !state.autoCollectProfit && !state.usePodogrev)) {
    return;
  }
  const intervalSec = state.enabled ? state.intervalSec : 60;
  prisonAutomationRuntime.timerId = setInterval(() => {
    void runPrisonAutomationTick({ reason: "interval" });
  }, Math.max(5, intervalSec) * 1000);
}

function schedulePrisonAutomationImmediateTick(reason = "state_update") {
  setTimeout(() => {
    void runPrisonAutomationTick({ reason });
  }, 0);
}

async function ensurePrisonAutomationLoaded(sessionPath) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  if (
    prisonAutomationRuntime.initialized
    && prisonAutomationRuntime.state
    && prisonAutomationRuntime.accountId === context.accountId
  ) {
    return prisonAutomationRuntime.state;
  }
  clearPrisonAutomationTimer();
  const state = await loadPrisonAutomationState({ statePath: context.statePath });
  prisonAutomationRuntime.state = state;
  prisonAutomationRuntime.accountId = context.accountId;
  prisonAutomationRuntime.statePath = context.statePath;
  prisonAutomationRuntime.sessionPath = context.sessionPath;
  prisonAutomationRuntime.tickCount = 0;
  prisonAutomationRuntime.lastMaintenanceCheckAt = 0;
  prisonAutomationRuntime.initialized = true;
  applyPrisonAutomationTimer(state);
  return state;
}

function runPrisonAutomationSerialized(operation) {
  const run = prisonAutomationSerializedOperation
    .catch(() => undefined)
    .then(operation);
  prisonAutomationSerializedOperation = run.catch(() => undefined);
  return run;
}

function hasEnoughCurrencies(balances, costs) {
  const missing = {};
  for (const [currency, cost] of Object.entries(costs || {})) {
    const balance = asNumber(balances && balances[currency], 0);
    if (balance < asNumber(cost, 0)) {
      missing[currency] = asNumber(cost, 0) - balance;
    }
  }
  return {
    enough: Object.keys(missing).length === 0,
    missing,
  };
}

async function buyMissingMasterItemsWithClient(client, masterId, options = {}) {
  const entryResponse = await client.masters.enter(masterId);
  let view = normalizeMasterEnterResponse(entryResponse, { id: masterId });
  if (!view.available || view.masterId !== Number(masterId)) {
    return {
      ok: false,
      reason: view.locked ? "master_locked" : "master_unavailable",
      view,
      purchased: [],
    };
  }
  if (view.missingItems.length === 0) {
    return {
      ok: true,
      reason: "already_owned",
      view,
      purchased: [],
    };
  }
  if (options.expectedItems !== undefined) {
    const same = Array.isArray(options.expectedItems) && options.expectedItems.length === view.missingItems.length
      && view.missingItems.every(item => options.expectedItems.some(expected =>
        Number(expected?.itemIndex) === Number(item.itemIndex) && expected.currency === item.currency
        && Number(expected.price) === Number(item.price)));
    if (!same) throw new Error("Список вещей или цена изменились. Обновите тюрьмы и повторите покупку.");
  }

  const initResponse = await client.players.init();
  const initData = getGamePayload(initResponse) || {};
  const balances = initData.currencies && typeof initData.currencies === "object" ? initData.currencies : {};
  const affordability = hasEnoughCurrencies(balances, view.missingCost);
  if (options.dryRun || !affordability.enough) {
    return {
      ok: options.dryRun ? true : false,
      dryRun: Boolean(options.dryRun),
      reason: options.dryRun ? "preview" : "insufficient_currency",
      view,
      balances,
      affordability,
      purchased: [],
    };
  }

  const purchased = [];
  for (const item of view.missingItems) {
    const response = await client.masters.buyItem(masterId, item.itemIndex);
    const payload = getGamePayload(response) || {};
    const ok = isSuccessfulGameResponse(response) && payload.success === true;
    purchased.push({
      itemIndex: item.itemIndex,
      currency: item.currency,
      price: item.price,
      ok,
      status: response.status,
      error: payload.error || payload.message || null,
    });
    if (!ok) {
      break;
    }
  }

  view = normalizeMasterEnterResponse(await client.masters.enter(masterId), { id: masterId });
  return {
    ok: view.available && !view.missingItems.length && purchased.length > 0 && purchased.every((item) => item.ok),
    reason: view.available && !view.missingItems.length ? "all_purchased" : "purchase_incomplete",
    view,
    balances,
    affordability,
    purchased,
  };
}

function summarizeMasterStep(before, after, response) {
  const beforeProgress = before.progress || {};
  const afterProgress = after.progress || {};
  return {
    ok: isSuccessfulGameResponse(response),
    responseStatus: response ? response.status : null,
    before: {
      currentCheckpointIndex: asNumber(beforeProgress.currentCheckpoint, 0),
      clicksInCheckpoint: asNumber(beforeProgress.clicksInCheckpoint, 0),
      level: asNumber(beforeProgress.level, 0),
      intellect: asNumber(beforeProgress.intellect, 0),
    },
    after: {
      currentCheckpointIndex: asNumber(afterProgress.currentCheckpoint, 0),
      clicksInCheckpoint: asNumber(afterProgress.clicksInCheckpoint, 0),
      level: asNumber(afterProgress.level, 0),
      intellect: asNumber(afterProgress.intellect, 0),
    },
    delta: {
      checkpointAdvance: asNumber(afterProgress.currentCheckpoint, 0) - asNumber(beforeProgress.currentCheckpoint, 0),
      clicksAdvance: asNumber(afterProgress.clicksInCheckpoint, 0) - asNumber(beforeProgress.clicksInCheckpoint, 0),
      levelGain: asNumber(afterProgress.level, 0) - asNumber(beforeProgress.level, 0),
      intellectGain: asNumber(afterProgress.intellect, 0) - asNumber(beforeProgress.intellect, 0),
    },
    responseData: getGamePayload(response),
  };
}

async function executeMasterRunnerOnce(client, options = {}) {
  const masterId = asPositiveInt(options.masterId, 1) ?? 1;
  const steps = asPositiveInt(options.steps, 1) ?? 1;
  const delayMs = asNonNegativeInt(options.delayMs, 250) ?? 250;
  let currentView = normalizeMasterEnterResponse(await client.masters.enter(masterId), { id: masterId });
  const before = currentView;
  const results = [];

  if (!currentView.available || currentView.missingItems.length > 0 || !currentView.canStartTraining) {
    return {
      masterId,
      stepsRequested: steps,
      stepsCompleted: 0,
      before,
      after: currentView,
      results,
      blockedReason: !currentView.available
        ? "master_locked"
        : currentView.missingItems.length > 0
          ? "master_items_required"
          : "training_unavailable",
    };
  }

  for (let stepIndex = 0; stepIndex < steps; stepIndex += 1) {
    const response = await client.masters.work(masterId);
    const after = normalizeMasterEnterResponse(await client.masters.enter(masterId), { id: masterId });
    const summary = summarizeMasterStep(currentView, after, response);
    results.push({ stepIndex, summary });
    currentView = after;

    const noProgress = summary.delta.checkpointAdvance === 0
      && summary.delta.clicksAdvance === 0
      && summary.delta.levelGain === 0
      && summary.delta.intellectGain === 0;
    if (!summary.ok || noProgress || !after.canStartTraining) {
      break;
    }
    if (delayMs > 0 && stepIndex !== steps - 1) {
      await sleep(delayMs);
    }
  }

  return {
    masterId,
    stepsRequested: steps,
    stepsCompleted: results.length,
    before,
    after: currentView,
    results,
    blockedReason: null,
  };
}

async function getPrisonDashboard(sessionPath, options = {}) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    if (options.mastersOnly === true) {
      const response = await client.masters.all();
      const data = getGamePayload(response);
      if (!isSuccessfulGameResponse(response) || !Array.isArray(data?.masters)) throw new Error("Не удалось загрузить список мастеров.");
      return { selfUserId, masters: data.masters.map(({ id, name }) => ({ id, name, isUnlocked: data.access?.[id] === true })) };
    }
    let userId = selfUserId;
    if (!userId) {
      const me = getGamePayload(await client.players.me()) || {};
      userId = me.id || me.userId || (me.data && (me.data.id || me.data.userId)) || null;
    }

    const [prisonsResponse, mastersResponse, businessResponse, podogrevResponse, wearableInventory, wearableCatalog] = await Promise.all([
      client.prisons.all(),
      client.masters.all(),
      client.business.all(),
      client.podogrev.status(),
      loadWearableInventory(client, { accountKey: selfUserId }),
      loadWearableCatalog(client, { allowStale: true }),
    ]);
    const prisonsPayload = getGamePayload(prisonsResponse) || {};
    const mastersPayload = getGamePayload(mastersResponse) || {};
    if (!isSuccessfulGameResponse(prisonsResponse) || !Array.isArray(prisonsPayload.prisons)
      || !isSuccessfulGameResponse(mastersResponse) || !Array.isArray(mastersPayload.masters)) {
      throw new Error("Не удалось загрузить список тюрем и мастеров. Обновите вкладку.");
    }
    const prisons = Array.isArray(prisonsPayload.prisons) ? prisonsPayload.prisons : [];
    const masters = Array.isArray(mastersPayload.masters) ? mastersPayload.masters : [];
    const access = mastersPayload.access && typeof mastersPayload.access === "object" ? mastersPayload.access : {};
    const wearables = buildWearableDashboard(wearableCatalog, wearableInventory, { prisons, masters });
    const unlockedMasters = masters.filter((master) => access[String(master.id)] === true || access[master.id] === true);
    const previews = await loadMasterPreviews(client, unlockedMasters);
    const enterById = new Map(previews.map(({ master, training }) => [Number(master.id), training]));

    return {
      selfUserId: userId ? String(userId) : null,
      generatedAt: new Date().toISOString(),
      prisons: prisons.map((prison) => ({
        ...prison,
        imageUrl: gameAssetUrl(prison.imageUrl),
        gear: wearables.prisons[String(prison.id)] || wearables.prisons[prison.id] || null,
      })),
      masters: masters.map((master) => ({
        ...master,
        icon: gameAssetUrl(master.icon),
        isUnlocked: access[String(master.id)] === true || access[master.id] === true,
        training: enterById.get(Number(master.id)) || null,
        gear: wearables.masters[String(master.id)] || wearables.masters[master.id] || null,
      })),
      wearables,
      business: isSuccessfulGameResponse(businessResponse) && Array.isArray(getGamePayload(businessResponse)?.businesses)
        ? normalizeBusinessDashboard(businessResponse) : { unavailable: true, items: [] },
      podogrev: normalizePodogrevDashboard(podogrevResponse),
      automation: buildPrisonAutomationView(await ensurePrisonAutomationLoaded(sessionPath)),
    };
  });
}

async function buyMissingMasterItems(options = {}, sessionPath) {
  return runPrisonAutomationSerialized(() => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const masterId = asPositiveInt(options.masterId, null);
    if (!masterId) throw new Error("Выберите мастера.");
    const purchase = await buyMissingMasterItemsWithClient(client, masterId, {
      dryRun: toBool(options.dryRun, false), expectedItems: options.expectedItems,
    });
    return { selfUserId, masterId, ...purchase };
  }));
}

async function runPrisonAutomationTick(options = {}, sessionPath) {
  return runPrisonAutomationSerialized(async () => {
    const state = await ensurePrisonAutomationLoaded(sessionPath);
    checkGameAccount(prisonAutomationRuntime.accountId, options.expectedAccountId);
    if (prisonAutomationRuntime.running) {
      return { ok: true, skipped: true, reason: "already_running", automation: buildPrisonAutomationView(state) };
    }

    prisonAutomationRuntime.running = true;
    prisonAutomationRuntime.tickCount += 1;
    const startedAt = new Date().toISOString();
    state.lastTickStartedAt = startedAt;
    state.lastError = null;
    let maintenance = null;
    let action = null;

    try {
      await withContext(sessionPath, async ({ client, selfUserId }) => {
        checkGameAccount(selfUserId, prisonAutomationRuntime.accountId);
        const now = Date.now();
        const maintenanceDue = options.forceMaintenance === true
          || now - prisonAutomationRuntime.lastMaintenanceCheckAt >= 60_000;
        if (maintenanceDue) {
          prisonAutomationRuntime.lastMaintenanceCheckAt = now;
          maintenance = { profit: null, podogrev: null };
          if (state.autoCollectProfit) {
            const businessResponse = await client.business.all();
            if (!isSuccessfulGameResponse(businessResponse)) {
              throw new Error(getGameResponseMessage(businessResponse) || "Не удалось проверить готовность общака.");
            }
            const business = normalizeBusinessDashboard(businessResponse, now);
            state.profitAvailableAt = business.collectAvailableAt;
            maintenance.profit = { canCollect: business.canCollect, collected: false };
            if (business.canCollect) {
              const profitGate = await getZarubaProfitCollectionGate(client);
              maintenance.profit.zaruba = profitGate;
              if (profitGate.canCollect) {
                const collected = await requestBusinessProfitCollection(client);
                maintenance.profit.collected = isSuccessfulGameResponse(collected);
                if (maintenance.profit.collected) {
                  state.profitAvailableAt = new Date(Date.now() + business.cooldownMs).toISOString();
                }
                maintenance.profit.result = getGamePayload(collected);
              } else {
                maintenance.profit.reason = profitGate.reason;
              }
            }
          }
          if (state.usePodogrev) {
            const podogrev = await collectPodogrevForActiveZaruba(client, selfUserId);
            maintenance.podogrev = {
              ...podogrev,
              collected: Boolean(podogrev.executed && podogrev.ok),
            };
          }
        }

        if (!state.enabled) {
          action = { type: "maintenance", reason: "target_automation_disabled", at: new Date().toISOString() };
          return;
        }

        const activeQueueItem = Array.isArray(state.queue) ? state.queue[0] : null;
        if (!activeQueueItem) {
          action = {
            type: "wait",
            reason: "queue_empty",
            at: new Date().toISOString(),
          };
          return;
        }
        state.targetType = activeQueueItem.targetType;
        state.targetId = activeQueueItem.targetId;
        state.isDay = activeQueueItem.isDay;
        if (activeQueueItem.origin === "monthly") {
          const response = await client.get("/api/monthly/state");
          const progress = getMonthlyQueueProgress(activeQueueItem, response);
          if (!progress.checked) {
            action = { type: "wait", reason: "monthly_state_unavailable", at: new Date().toISOString() };
            return;
          }
          if (progress.finished) {
            applyPrisonAutomationQueueAdvance(state, { skipRemaining: true });
            action = { type: "queue_advance", reason: "monthly_task_completed_or_expired", at: new Date().toISOString() };
            return;
          }
          activeQueueItem.runTarget = Number(activeQueueItem.completedRuns || 0) + progress.remaining;
          activeQueueItem.repeatCount = progress.remaining;
        }
        if (
          activeQueueItem.goalType === "runs"
          && Number(activeQueueItem.completedRuns || 0) >= Number(activeQueueItem.runTarget || 1)
        ) {
          const advanced = applyPrisonAutomationQueueAdvance(state, { skipRemaining: true });
          action = {
            type: "queue_advance",
            targetType: activeQueueItem.targetType,
            targetId: activeQueueItem.targetId,
            queueItemId: activeQueueItem.queueItemId,
            reason: "run_target_completed",
            repeated: advanced.repeated,
            nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
            at: new Date().toISOString(),
          };
          return;
        }
        const isZarubaQueueItem = Boolean(
          activeQueueItem.serverTaskId
          && String(activeQueueItem.origin || "").includes("zaruba"),
        );
        let liveZarubaTask = null;
        if (isZarubaQueueItem) {
          const live = await loadLiveZarubaTaskWithClient(client, activeQueueItem.serverTaskId);
          if (!live.checked) {
            action = {
              type: "wait",
              targetType: state.targetType,
              targetId: state.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: "zaruba_state_unavailable",
              at: new Date().toISOString(),
            };
            return;
          }
          liveZarubaTask = live.task;
          if (!liveZarubaTask || liveZarubaTask.completed) {
            const advanced = applyPrisonAutomationQueueAdvance(state, { skipRemaining: true });
            action = {
              type: "queue_advance",
              targetType: activeQueueItem.targetType,
              targetId: activeQueueItem.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: liveZarubaTask ? "zaruba_task_completed" : "zaruba_task_expired",
              repeated: advanced.repeated,
              nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
              at: new Date().toISOString(),
            };
            return;
          }
        }

        if (state.targetType === "master") {
          let entry = normalizeMasterEnterResponse(await client.masters.enter(state.targetId), { id: state.targetId });
          if (!entry.available) {
            action = { type: "wait", targetType: "master", targetId: state.targetId, reason: "master_locked", at: new Date().toISOString() };
            return;
          }
          let collectionStatus = null;
          if (activeQueueItem.goalType === "collection") {
            collectionStatus = applyPrisonQueueCollectionStatus(
              activeQueueItem,
              await loadPrisonQueueCollectionStatus(client, activeQueueItem),
            );
            if (!collectionStatus.known) {
              action = {
                type: "wait",
                targetType: "master",
                targetId: state.targetId,
                queueItemId: activeQueueItem.queueItemId,
                reason: "collection_catalog_empty",
                collection: collectionStatus,
                at: new Date().toISOString(),
              };
              return;
            }
            if (collectionStatus.complete) {
              const advanced = applyPrisonAutomationQueueAdvance(state, { skipRemaining: true });
              action = {
                type: "queue_advance",
                targetType: "master",
                targetId: activeQueueItem.targetId,
                queueItemId: activeQueueItem.queueItemId,
                reason: "collection_completed",
                collection: collectionStatus,
                repeated: advanced.repeated,
                nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
                at: new Date().toISOString(),
              };
              return;
            }
          }
          const runObservation = observePrisonAutomationRun(activeQueueItem, entry, {
            creditCompletedSnapshot: true,
          });
          if (runObservation.baselineInitialized) {
            await savePrisonAutomationState(state);
          }
          if (runObservation.completedRuns > 0) {
            if (activeQueueItem.goalType === "collection") {
              collectionStatus = applyPrisonQueueCollectionStatus(
                activeQueueItem,
                await loadPrisonQueueCollectionStatus(client, activeQueueItem),
              );
            }
            const advanced = applyPrisonAutomationQueueAdvance(state, {
              completedRuns: runObservation.completedRuns,
              skipRemaining: Boolean(collectionStatus && collectionStatus.complete),
            });
            action = {
              type: "queue_recovered",
              targetType: "master",
              targetId: activeQueueItem.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: "completed_run_recovered_after_restart",
              completedRuns: runObservation.completedRuns,
              collection: collectionStatus,
              repeated: advanced.repeated,
              nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
              at: new Date().toISOString(),
            };
            return;
          }
          if (entry.missingItems.length > 0 && state.autoBuyMasterItems) {
            const purchase = await buyMissingMasterItemsWithClient(client, state.targetId);
            action = {
              type: "master_items",
              targetType: "master",
              targetId: state.targetId,
              reason: purchase.reason,
              purchased: purchase.purchased.length,
              missingCost: entry.missingCost,
              at: new Date().toISOString(),
            };
            entry = purchase.view;
          }
          if (entry.missingItems.length > 0) {
            action = {
              type: "wait",
              targetType: "master",
              targetId: state.targetId,
              reason: "master_items_required",
              missingCost: entry.missingCost,
              at: new Date().toISOString(),
            };
            return;
          }
          if (!entry.canStartTraining) {
            action = {
              type: "wait",
              targetType: "master",
              targetId: activeQueueItem.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: isZarubaQueueItem ? "zaruba_master_exhausted" : "training_unavailable",
              at: new Date().toISOString(),
            };
            return;
          }

          const remainingTaskAmount = liveZarubaTask
            ? Math.max(0, Number(liveZarubaTask.requiredAmount || 0) - Number(liveZarubaTask.currentAmount || 0))
            : null;
          const zarubaPlan = liveZarubaTask
            ? buildMasterKnowledgePlan(entry, remainingTaskAmount)
            : null;
          if (liveZarubaTask && !zarubaPlan) {
            action = {
              type: "wait",
              targetType: "master",
              targetId: state.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: "zaruba_master_plan_unavailable",
              remaining: remainingTaskAmount,
              at: new Date().toISOString(),
            };
            return;
          }
          const stepsToRun = zarubaPlan
            ? Math.max(1, Math.min(state.stepsPerTick, zarubaPlan.steps))
            : state.stepsPerTick;
          let initData = getGamePayload(await client.players.init()) || {};
          let energy = asNumber(initData.energy, null);
          const requiredEnergy = Math.max(
            state.minEnergy,
            zarubaPlan
              ? sumFirst(zarubaPlan.stepEnergy, stepsToRun)
              : asNumber(entry.energyCost, 0) * stepsToRun,
          );
          let energyRecovery = null;
          if (energy !== null && energy < requiredEnergy) {
            energyRecovery = await restorePrisonAutomationEnergyIfNeeded(client, state, initData, requiredEnergy, savePrisonAutomationState);
            initData = energyRecovery.initData || initData;
            energy = asNumber(initData.energy, energy);
          }
          if (energy !== null && energy < requiredEnergy) {
            action = {
              type: "wait",
              status: "waiting_for_energy",
              targetType: "master",
              targetId: state.targetId,
              reason: "not_enough_energy",
              energy,
              requiredEnergy,
              energyPolicy: state.energyPolicy,
              energyRecovery,
              at: new Date().toISOString(),
            };
            return;
          }
          const result = await executeMasterRunnerOnce(client, {
            masterId: state.targetId,
            steps: stepsToRun,
            delayMs: state.delayMs,
          });
          let completed = Boolean(
            getMasterRunCompletionCount(result.before, result.after) > 0,
          );
          const completedRunCount = completed ? getMasterRunCompletionCount(result.before, result.after) : 0;
          observePrisonAutomationRun(activeQueueItem, {
            ...(result.after || {}),
            completed: completedRunCount > 0 && getPrisonAutomationRunCount(result.after) === getPrisonAutomationRunCount(result.before),
          }, { creditCompletedSnapshot: completedRunCount > 0 });
          let zarubaProgress = null;
          if (liveZarubaTask) {
            const liveAfter = await loadLiveZarubaTaskWithClient(client, activeQueueItem.serverTaskId);
            if (liveAfter.checked) {
              const afterTask = liveAfter.task;
              completed = !afterTask || afterTask.completed;
              zarubaProgress = {
                before: liveZarubaTask.currentAmount,
                after: afterTask ? afterTask.currentAmount : liveZarubaTask.requiredAmount,
                required: liveZarubaTask.requiredAmount,
              };
              if (afterTask && !afterTask.completed) {
                activeQueueItem.taskCurrentAmount = asNonNegativeInt(afterTask.currentAmount, 0);
                activeQueueItem.taskRequiredAmount = asNonNegativeInt(afterTask.requiredAmount, 0);
              }
            } else {
              completed = false;
            }
          }
          if (completed && activeQueueItem.goalType === "collection") {
            collectionStatus = applyPrisonQueueCollectionStatus(
              activeQueueItem,
              await loadPrisonQueueCollectionStatus(client, activeQueueItem),
            );
          }
          const advanced = completed
            ? applyPrisonAutomationQueueAdvance(state, {
                completedRuns: completedRunCount,
                skipRemaining: Boolean(collectionStatus && collectionStatus.complete),
              })
            : null;
          action = {
            type: "run",
            ...prisonStepProgress(activeQueueItem, result.after),
            stepsCompleted: result.stepsCompleted,
            reason: result.blockedReason,
            completed,
            completedRuns: completedRunCount,
            collection: collectionStatus,
            zarubaProgress,
            energyRecovery: energyRecovery && energyRecovery.used ? energyRecovery : null,
            plan: zarubaPlan ? {
              steps: zarubaPlan.steps,
              energy: zarubaPlan.energy,
              points: zarubaPlan.points,
            } : null,
            repeated: advanced ? advanced.repeated : false,
            nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
            at: new Date().toISOString(),
          };
          return;
        }

        let collectionStatus = null;
        if (activeQueueItem.goalType === "collection") {
          collectionStatus = applyPrisonQueueCollectionStatus(
            activeQueueItem,
            await loadPrisonQueueCollectionStatus(client, activeQueueItem),
          );
          state.isDay = activeQueueItem.isDay;
          if (!collectionStatus.known) {
            action = {
              type: "wait",
              targetType: "prison",
              targetId: state.targetId,
              queueItemId: activeQueueItem.queueItemId,
              reason: "collection_catalog_empty",
              collection: collectionStatus,
              at: new Date().toISOString(),
            };
            return;
          }
          if (collectionStatus.complete) {
            const advanced = applyPrisonAutomationQueueAdvance(state, { skipRemaining: true });
            action = {
              type: "queue_advance",
              targetType: "prison",
              targetId: activeQueueItem.targetId,
              isDay: activeQueueItem.isDay,
              queueItemId: activeQueueItem.queueItemId,
              reason: "collection_completed",
              collection: collectionStatus,
              repeated: advanced.repeated,
              nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
              at: new Date().toISOString(),
            };
            return;
          }
        }
        const detail = await loadPrisonDetail(client, state.targetId);
        const remainingTaskAmount = liveZarubaTask
          ? Math.max(0, Number(liveZarubaTask.requiredAmount || 0) - Number(liveZarubaTask.currentAmount || 0))
          : null;
        const zarubaPlan = liveZarubaTask
          ? buildPrisonRespectPlan(detail.view, remainingTaskAmount)
          : null;
        if (liveZarubaTask && !zarubaPlan) {
          action = {
            type: "wait",
            targetType: "prison",
            targetId: state.targetId,
            queueItemId: activeQueueItem.queueItemId,
            reason: "zaruba_prison_plan_unavailable",
            remaining: remainingTaskAmount,
            at: new Date().toISOString(),
          };
          return;
        }
        if (zarubaPlan) {
          state.isDay = zarubaPlan.isDay;
          activeQueueItem.isDay = zarubaPlan.isDay;
          activeQueueItem.planMode = zarubaPlan.modeKey;
          activeQueueItem.plannedSteps = zarubaPlan.steps;
          activeQueueItem.plannedEnergy = zarubaPlan.energy;
          activeQueueItem.plannedPoints = zarubaPlan.points;
          activeQueueItem.taskCurrentAmount = asNonNegativeInt(liveZarubaTask.currentAmount, 0);
          activeQueueItem.taskRequiredAmount = asNonNegativeInt(liveZarubaTask.requiredAmount, 0);
        }
        const mode = detail.view[state.isDay ? "day" : "night"];
        const runObservation = observePrisonAutomationRun(activeQueueItem, mode, {
          creditCompletedSnapshot: true,
        });
        if (runObservation.baselineInitialized) {
          await savePrisonAutomationState(state);
        }
        if (runObservation.completedRuns > 0 && !liveZarubaTask) {
          if (activeQueueItem.goalType === "collection") {
            collectionStatus = applyPrisonQueueCollectionStatus(
              activeQueueItem,
              await loadPrisonQueueCollectionStatus(client, activeQueueItem),
            );
          }
          const advanced = applyPrisonAutomationQueueAdvance(state, {
            completedRuns: runObservation.completedRuns,
            skipRemaining: Boolean(collectionStatus && collectionStatus.complete),
          });
          action = {
            type: "queue_recovered",
            targetType: "prison",
            targetId: activeQueueItem.targetId,
            isDay: activeQueueItem.isDay,
            queueItemId: activeQueueItem.queueItemId,
            reason: "completed_run_recovered_after_restart",
            completedRuns: runObservation.completedRuns,
            collection: collectionStatus,
            repeated: advanced.repeated,
            nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
            at: new Date().toISOString(),
          };
          return;
        }
        const stepsToRun = zarubaPlan
          ? Math.max(1, Math.min(state.stepsPerTick, zarubaPlan.steps))
          : state.stepsPerTick;
        let initData = getGamePayload(await client.players.init()) || {};
        let energy = asNumber(initData.energy, null);
        const requiredEnergy = Math.max(
          state.minEnergy,
          zarubaPlan
            ? sumFirst(zarubaPlan.stepEnergy, stepsToRun)
            : asNumber(mode && mode.activeCheckpoint ? mode.activeCheckpoint.energyCost : 0, 0) * stepsToRun,
        );
        let energyRecovery = null;
        if (energy !== null && energy < requiredEnergy) {
          energyRecovery = await restorePrisonAutomationEnergyIfNeeded(client, state, initData, requiredEnergy, savePrisonAutomationState);
          initData = energyRecovery.initData || initData;
          energy = asNumber(initData.energy, energy);
        }
        if (energy !== null && energy < requiredEnergy) {
          action = {
            type: "wait",
            status: "waiting_for_energy",
            targetType: "prison",
            targetId: state.targetId,
            reason: "not_enough_energy",
            energy,
            requiredEnergy,
            energyPolicy: state.energyPolicy,
            energyRecovery,
            at: new Date().toISOString(),
          };
          return;
        }
        const result = await executePrisonRunnerOnce(client, {
          prisonId: state.targetId,
          isDay: state.isDay,
          steps: stepsToRun,
          delayMs: state.delayMs,
          continueOnError: false,
          stopOnNoProgress: true,
        });
        const afterMode = result.after && result.after[result.modeKey];
        const afterObservation = observePrisonAutomationRun(activeQueueItem, afterMode, {
          creditCompletedSnapshot: true,
        });
        const completedRunCount = Math.max(
          0,
          Number(result.runsCompleted || 0),
          Number(afterObservation.completedRuns || 0),
        );
        let completed = completedRunCount > 0;
        let zarubaProgress = null;
        if (liveZarubaTask) {
          const liveAfter = await loadLiveZarubaTaskWithClient(client, activeQueueItem.serverTaskId);
          if (liveAfter.checked) {
            const afterTask = liveAfter.task;
            completed = !afterTask || afterTask.completed;
            zarubaProgress = {
              before: liveZarubaTask.currentAmount,
              after: afterTask ? afterTask.currentAmount : liveZarubaTask.requiredAmount,
              required: liveZarubaTask.requiredAmount,
            };
            if (afterTask && !afterTask.completed) {
              activeQueueItem.taskCurrentAmount = asNonNegativeInt(afterTask.currentAmount, 0);
              activeQueueItem.taskRequiredAmount = asNonNegativeInt(afterTask.requiredAmount, 0);
            }
          } else {
            completed = false;
          }
        }
        if (completed && activeQueueItem.goalType === "collection") {
          collectionStatus = applyPrisonQueueCollectionStatus(
            activeQueueItem,
            await loadPrisonQueueCollectionStatus(client, activeQueueItem),
          );
        }
        const advanced = completed
          ? applyPrisonAutomationQueueAdvance(state, {
              completedRuns: completedRunCount,
              skipRemaining: Boolean(collectionStatus && collectionStatus.complete),
            })
          : null;
        action = {
          type: "run",
          ...prisonStepProgress(activeQueueItem, afterMode),
          stepsCompleted: result.stepsCompleted,
          completed,
          completedRuns: completedRunCount,
          collection: collectionStatus,
          zarubaProgress,
          energyRecovery: energyRecovery && energyRecovery.used ? energyRecovery : null,
          plan: zarubaPlan ? {
            steps: zarubaPlan.steps,
            energy: zarubaPlan.energy,
            points: zarubaPlan.points,
            modeKey: zarubaPlan.modeKey,
          } : null,
          repeated: advanced ? advanced.repeated : false,
          nextQueueItemId: state.queue[0] ? state.queue[0].queueItemId : null,
          at: new Date().toISOString(),
        };
      });

      state.lastAction = action;
      state.lastTickFinishedAt = new Date().toISOString();
      const saved = await savePrisonAutomationState(state);
      return { ok: true, skipped: false, action, maintenance, automation: buildPrisonAutomationView(saved) };
    } catch (error) {
      state.lastError = {
        at: new Date().toISOString(),
        message: error && error.message ? error.message : String(error),
      };
      state.lastTickFinishedAt = new Date().toISOString();
      await savePrisonAutomationState(state);
      return { ok: false, error: state.lastError, action, maintenance, automation: buildPrisonAutomationView(state) };
    } finally {
      prisonAutomationRuntime.running = false;
    }
  });
}

async function initializePrisonAutomation(sessionPath) {
  const state = await ensurePrisonAutomationLoaded(sessionPath);
  if (state.enabled || state.autoCollectProfit || state.usePodogrev) {
    schedulePrisonAutomationImmediateTick("initialize");
  }
  return buildPrisonAutomationView(state);
}

async function getPrisonAutomationState(sessionPath) {
  return buildPrisonAutomationView(await ensurePrisonAutomationLoaded(sessionPath));
}

function getPrisonAutomationUpdatedQueue(current, options = {}) {
  if (typeof options.queue === "function") return options.queue(current.queue || []);
  if (options.queueEdit) return applyPrisonQueueEdit(current.queue, options.queueEdit);
  if (options.keepQueue === true) return current.queue;
  const hasTargetUpdate = options.targetType !== undefined
    || options.targetId !== undefined
    || options.isDay !== undefined;
  if (options.queue !== undefined) {
    return options.queue;
  }
  if (!hasTargetUpdate || Array.isArray(current.queue) && current.queue.length > 0) {
    return current.queue;
  }
  return [{
    targetType: options.targetType ?? current.targetType,
    targetId: options.targetId ?? current.targetId,
    isDay: options.isDay ?? current.isDay,
    goalType: "runs",
    runTarget: 1,
    completedRuns: 0,
    repeatCount: 1,
    origin: "manual",
  }];
}

async function updatePrisonAutomation(options = {}, sessionPath) {
  return runPrisonAutomationSerialized(async () => {
    const current = await ensurePrisonAutomationLoaded(sessionPath);
    checkGameAccount(prisonAutomationRuntime.accountId, options.expectedAccountId);
    const queue = getPrisonAutomationUpdatedQueue(current, options);
    const energyPolicy = mergePrisonEnergyPolicy(current.energyPolicy, options.energyPolicy);
    const next = await savePrisonAutomationState({ ...current, ...options, queue, energyPolicy });
    applyPrisonAutomationTimer(next);
    if (next.enabled || next.autoCollectProfit || next.usePodogrev) {
      schedulePrisonAutomationImmediateTick("state_update");
    }
    return buildPrisonAutomationView(next);
  });
}

async function getPrisonParts(sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => ({
    selfUserId, ...await getPrisonPartsWithClient(client),
  }));
}

async function assemblePrisonParts(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => assemblePrisonPartsWithClient(client, selfUserId, options));
}

async function getPrisonStatus(sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const [prisons, mobile, escape] = await Promise.all([
      client.prisons.all(),
      client.mobile.progress(),
      client.mobile.escapeProgress(),
    ]);

    return {
      selfUserId,
      prisons: prisons.data,
      mobile: mobile.data,
      escape: escape.data,
    };
  });
}

async function getPrisonDetail(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const prisonId = asPositiveInt(options.prisonId, 1) ?? 1;
    const detail = await loadPrisonDetail(client, prisonId);

    return {
      selfUserId,
      prisonId,
      view: detail.view,
    };
  });
}

async function runPrison(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const targetType = String(options.targetType || "prison").toLowerCase() === "master" ? "master" : "prison";
    const prisonId = asPositiveInt(options.prisonId, 1) ?? 1;
    const masterId = asPositiveInt(options.masterId ?? options.targetId, 1) ?? 1;
    const isDay = toBool(options.isDay, true);
    const steps = asPositiveInt(options.steps, 1) ?? 1;
    const delayMs = asNonNegativeInt(options.delayMs, 250) ?? 250;
    const dryRun = toBool(options.dryRun, false);

    if (targetType === "master") {
      let detail = normalizeMasterEnterResponse(await client.masters.enter(masterId), { id: masterId });
      let purchase = null;
      if (!dryRun && detail.missingItems.length > 0 && toBool(options.autoBuyMasterItems, false)) {
        purchase = await buyMissingMasterItemsWithClient(client, masterId, { expectedItems: options.expectedItems });
        detail = purchase.view;
      }
      if (dryRun) {
        return {
          selfUserId,
          dryRun: true,
          targetType,
          masterId,
          steps,
          delayMs,
          detail,
        };
      }
      const result = await executeMasterRunnerOnce(client, { masterId, steps, delayMs });
      return {
        selfUserId,
        dryRun: false,
        targetType,
        purchase,
        ...result,
      };
    }

    if (dryRun) {
      const detail = await loadPrisonDetail(client, prisonId);
      return {
        selfUserId,
        dryRun: true,
        targetType,
        prisonId,
        isDay,
        steps,
        delayMs,
        request: buildPrisonWorkRequest(prisonId, isDay),
        detail: detail.view,
      };
    }

    const result = await executePrisonRunnerOnce(client, {
      prisonId,
      isDay,
      steps,
      delayMs,
      continueOnError: toBool(options.continueOnError, true),
      stopOnNoProgress: toBool(options.stopOnNoProgress, true),
    });

    return {
      selfUserId,
      dryRun: false,
      targetType,
      ...result,
    };
  });
}

function normalizeEconomyResourceValues(values) {
  const normalized = {};
  for (const [key, value] of Object.entries(values && typeof values === "object" ? values : {})) {
    if (value == null || value === "" || typeof value === "boolean" || typeof value === "object") continue;
    const numeric = Number(value);
    if (key && Number.isFinite(numeric)) {
      normalized[String(key)] = numeric;
    }
  }
  return normalized;
}

function normalizeEconomyResourceSnapshot(data) {
  return normalizeEconomyResourceValues({
    ...(data && data.currencies && typeof data.currencies === "object" ? data.currencies : {}),
    authority: data ? data.authority : null,
    ...Object.fromEntries(Object.entries(BOSS_WEAPON_COUNT_FIELDS).map(([weapon, field]) => (
      [`weapon_${weapon}`, data ? data[field] : null]
    ))),
  });
}

function normalizeHeaderWeaponStats(data) {
  const combatStats = data && data.combatStats && typeof data.combatStats === "object"
    ? data.combatStats
    : {};
  return Object.fromEntries(Object.entries(BOSS_WEAPON_COUNT_FIELDS).map(([weapon, field]) => [
    weapon,
    {
      count: asNumber(data && data[field], 0),
      damage: asNumber(combatStats[weapon], 0),
      critChance: asNumber(combatStats[`${weapon}Crit`], 0),
    },
  ]));
}

function getRequiredTalentDamage(totalPoints, limit = 999) {
  const nextPoint = Math.trunc(asNumber(totalPoints, 0)) + 1;
  if (nextPoint < 1 || nextPoint > limit) {
    return 1;
  }

  let requiredDamage = 50;
  requiredDamage *= Math.pow(1.05, Math.max(Math.min(nextPoint, 99) - 1, 0));
  requiredDamage *= Math.pow(1.01, Math.max(Math.min(nextPoint - 99, 100), 0));
  requiredDamage *= Math.pow(1.007, Math.max(Math.min(nextPoint - 199, 158), 0));
  requiredDamage *= Math.pow(1.007, Math.max(Math.min(nextPoint - 357, 107), 0));
  requiredDamage *= Math.pow(1.015, Math.max(Math.min(nextPoint - 464, 312), 0));
  requiredDamage *= Math.pow(1.014, Math.max(nextPoint - 776, 0));
  return Math.round(requiredDamage);
}

function normalizeHeaderTalentStatus(response) {
  if (!response || response.ok === false) {
    return null;
  }

  let payload = response.data && typeof response.data === "object" ? response.data : response;
  if (!payload.state && payload.data && typeof payload.data === "object") {
    payload = payload.data;
  }
  const state = payload && payload.state && typeof payload.state === "object"
    ? payload.state
    : null;
  if (!state) {
    return null;
  }

  const spentPoints = Math.max(0, Math.trunc(asNumber(state.spentPoints, 0)));
  const unspentPoints = Math.max(0, Math.trunc(asNumber(state.unspentPoints, 0)));
  const currentDamage = Math.max(0, Math.trunc(asNumber(state.currentDamage, 0)));
  const totalPoints = spentPoints + unspentPoints;
  const maxPoints = asPositiveInt(payload.maxTotalTalentPoints, null);
  const isMax = state.isMax === true || totalPoints >= (maxPoints || 999);
  const requiredDamage = isMax ? 0 : asPositiveInt(payload.requiredDamage, null)
    || getRequiredTalentDamage(totalPoints, maxPoints || 999);
  const remainingDamage = isMax ? 0 : Math.max(0, requiredDamage - currentDamage);
  const progressPercent = isMax
    ? 100
    : requiredDamage > 0
      ? Math.min(100, (currentDamage / requiredDamage) * 100)
      : 0;

  return {
    spentPoints,
    unspentPoints,
    totalPoints,
    currentDamage,
    requiredDamage,
    remainingDamage,
    progressPercent,
    nextPoint: isMax ? null : totalPoints + 1,
    ...(maxPoints ? { maxPoints } : {}),
    isMax,
  };
}

function normalizeEconomyHistory(payload) {
  const samples = Array.isArray(payload && payload.samples) ? payload.samples : [];
  return {
    version: 2,
    samples: samples
      .map((sample) => ({
        at: sample && typeof sample.at === "string" ? sample.at : null,
        selfUserId: sample && sample.selfUserId !== undefined && sample.selfUserId !== null
          ? String(sample.selfUserId).trim() || null
          : null,
        resources: normalizeEconomyResourceValues(sample && sample.resources),
      }))
      .filter((sample) => sample.at && Number.isFinite(Date.parse(sample.at)))
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at)),
  };
}

function getEconomyHistorySamples(history, selfUserId) {
  const accountId = selfUserId === undefined || selfUserId === null
    ? ""
    : String(selfUserId).trim();
  if (!accountId) {
    return [];
  }
  return (Array.isArray(history && history.samples) ? history.samples : [])
    .filter((sample) => sample && sample.selfUserId === accountId);
}

async function loadEconomyHistory() {
  if (economyHistoryCache) {
    return economyHistoryCache;
  }
  try {
    economyHistoryCache = normalizeEconomyHistory(JSON.parse(await fs.readFile(ECONOMY_HISTORY_PATH, "utf8")));
  } catch (error) {
    economyHistoryCache = normalizeEconomyHistory(null);
  }
  return economyHistoryCache;
}

async function saveEconomyHistory(history) {
  economyHistoryCache = normalizeEconomyHistory(history);
  await fs.mkdir(path.dirname(ECONOMY_HISTORY_PATH), { recursive: true });
  await fs.writeFile(ECONOMY_HISTORY_PATH, `${JSON.stringify(economyHistoryCache, null, 2)}\n`, "utf8");
  return economyHistoryCache;
}

function areEconomyResourcesEqual(left, right) {
  const keys = new Set([
    ...Object.keys(left || {}),
    ...Object.keys(right || {}),
  ]);
  for (const key of keys) {
    if (Number(left && left[key] || 0) !== Number(right && right[key] || 0)) {
      return false;
    }
  }
  return true;
}

function buildEconomyTrendWindow(samples, current, nowMs, windowMs) {
  const cutoff = nowMs - windowMs;
  const available = (Array.isArray(samples) ? samples : [])
    .filter((sample) => Number.isFinite(Date.parse(sample && sample.at)))
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  if (available.length === 0) {
    return {
      baselineAt: null,
      complete: false,
      delta: {},
    };
  }

  const delta = {};
  const baselineAtByKey = {};
  const completeByKey = {};
  for (const key of Object.keys(current || {})) {
    if (current[key] == null) continue;
    const samplesWithKey = available.filter((sample) => sample.resources?.[key] != null);
    if (samplesWithKey.length === 0) {
      continue;
    }
    const older = samplesWithKey.filter((sample) => Date.parse(sample.at) <= cutoff);
    const baseline = older.length > 0 ? older[older.length - 1] : samplesWithKey[0];
    delta[key] = Number(current && current[key] || 0) - Number(baseline.resources[key] || 0);
    baselineAtByKey[key] = baseline.at;
    completeByKey[key] = Date.parse(baseline.at) <= cutoff;
  }

  const baselineAt = Object.values(baselineAtByKey).sort()[0] || null;

  return {
    baselineAt,
    baselineAtByKey,
    complete: Object.values(completeByKey).length > 0 && Object.values(completeByKey).every(Boolean),
    completeByKey,
    delta,
  };
}

function buildEconomyTrends(samples, current, nowMs = Date.now()) {
  return {
    day: buildEconomyTrendWindow(samples, current, nowMs, 24 * 60 * 60_000),
    week: buildEconomyTrendWindow(samples, current, nowMs, 7 * 24 * 60 * 60_000),
  };
}

function recordEconomySnapshot(resources, selfUserId, nowMs = Date.now()) {
  const normalized = normalizeEconomyResourceValues(resources);
  const accountId = selfUserId === undefined || selfUserId === null
    ? ""
    : String(selfUserId).trim();
  if (!accountId) {
    return Promise.resolve(buildEconomyTrends([], normalized, nowMs));
  }
  const operation = economyHistoryOperation
    .catch(() => undefined)
    .then(async () => {
      const history = await loadEconomyHistory();
      const oldestAllowed = nowMs - ECONOMY_HISTORY_RETENTION_MS;
      const samples = history.samples.filter((sample) => Date.parse(sample.at) >= oldestAllowed);
      const accountSamples = getEconomyHistorySamples({ samples }, accountId);
      const last = accountSamples.length > 0 ? accountSamples[accountSamples.length - 1] : null;
      const shouldAppend = !last
        || !areEconomyResourcesEqual(last.resources, normalized)
        || nowMs - Date.parse(last.at) >= ECONOMY_HISTORY_HEARTBEAT_MS;
      if (shouldAppend) {
        const sample = {
          at: new Date(nowMs).toISOString(),
          selfUserId: accountId,
          resources: normalized,
        };
        samples.push(sample);
        accountSamples.push(sample);
      }
      if (shouldAppend || samples.length !== history.samples.length) {
        await saveEconomyHistory({ version: 2, samples });
      } else {
        economyHistoryCache = { version: 2, samples };
      }
      return buildEconomyTrends(accountSamples, normalized, nowMs);
    });
  economyHistoryOperation = operation.catch(() => undefined);
  return operation;
}

function isUsableEconomyInitResponse(response) {
  if (!response || response.ok !== true) {
    return false;
  }
  const data = response.data;
  if (!data || typeof data !== "object" || data.success !== true) {
    return false;
  }
  if (!data.currencies || typeof data.currencies !== "object" || Array.isArray(data.currencies)) {
    return false;
  }
  if (Object.keys(data.currencies).length === 0) {
    return false;
  }
  return [data.energy, data.maxEnergy, data.authority, data.level, data.biceps]
    .every((value) => asNumber(value, null) !== null);
}

function buildStaleEconomyStatus(cached, response) {
  if (!cached) {
    return null;
  }
  return {
    ...cached,
    stale: true,
    refreshStatus: asNumber(response && response.status, null),
  };
}

function buildPersistedEconomyStatus(history, selfUserId, response, nowMs = Date.now()) {
  const samples = getEconomyHistorySamples(history, selfUserId);
  const latest = [...samples].reverse().find((sample) => (
    sample
    && sample.resources
    && typeof sample.resources === "object"
    && Object.keys(sample.resources).length > 0
  ));
  if (!latest) {
    return null;
  }
  const resources = normalizeEconomyResourceValues(latest.resources);
  const currencies = Object.fromEntries(
    Object.entries(resources).filter(([key]) => (
      key !== "authority" && !key.startsWith("weapon_")
    )),
  );
  if (Object.keys(currencies).length === 0) {
    return null;
  }
  return {
    selfUserId,
    ok: false,
    energy: null,
    maxEnergy: null,
    lastEnergyRestoreTime: null,
    currencies,
    selectedCurrency1: null,
    selectedCurrency2: null,
    authority: asNumber(resources.authority, null),
    level: null,
    currentLevelXp: null,
    nextLevelXp: null,
    biceps: null,
    weapons: null,
    talents: null,
    trends: buildEconomyTrends(samples, resources, nowMs),
    updatedAt: latest.at || null,
    stale: true,
    staleSource: "history",
    refreshStatus: asNumber(response && response.status, null),
  };
}

function normalizeBossWeaponCounts(response) {
  if (!response || response.ok === false) {
    return null;
  }
  const data = response.data && typeof response.data === "object" ? response.data : response;
  if (data.success === false) return null;
  const counts = {};
  for (const [weapon, field] of Object.entries(BOSS_WEAPON_COUNT_FIELDS)) {
    const raw = data[field];
    const value = Number(raw);
    if (!(typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)))
      || !Number.isSafeInteger(value) || value < 0) {
      return null;
    }
    counts[weapon] = value;
  }
  return counts;
}

async function captureBossWeaponCounts(client) {
  try {
    const response = await client.bosses.weapons({ throttle: false, rateLimitRetries: 1 });
    const counts = normalizeBossWeaponCounts(response);
    return {
      counts,
      capturedAt: new Date().toISOString(),
      error: counts ? null : "weapon_counts_unavailable",
    };
  } catch (error) {
    return {
      counts: null,
      capturedAt: new Date().toISOString(),
      error: getErrorMessage(error),
    };
  }
}

function buildBossWeaponDelta(before, after) {
  const beforeCounts = before && before.counts ? before.counts : null;
  const afterCounts = after && after.counts ? after.counts : null;
  const delta = {};
  if (beforeCounts && afterCounts) {
    for (const weapon of Object.keys(BOSS_WEAPON_COUNT_FIELDS)) {
      delta[weapon] = Number(afterCounts[weapon] || 0) - Number(beforeCounts[weapon] || 0);
    }
  }
  return {
    measured: Boolean(beforeCounts && afterCounts),
    before: beforeCounts,
    after: afterCounts,
    delta,
    capturedAt: after && after.capturedAt ? after.capturedAt : null,
    error: [before && before.error, after && after.error].filter(Boolean).join("; ") || null,
  };
}

function unwrapGameResponse(response) {
  if (!response || response.ok === false) {
    return null;
  }
  const payload = response.data && typeof response.data === "object" ? response.data : response;
  if (!payload || typeof payload !== "object" || payload.success === false) {
    return null;
  }
  return payload.data && typeof payload.data === "object" ? payload.data : payload;
}

function normalizeDashboardExtraCurrencies(menyalaResponse, slotsResponse) {
  const currencies = {};
  const menyala = unwrapGameResponse(menyalaResponse) || {};
  const brigade = menyala.families && menyala.families.brigade
    ? menyala.families.brigade
    : {};
  const armbands = brigade.balances && brigade.balances.armband
    ? brigade.balances.armband
    : {};
  for (let index = 1; index <= 5; index += 1) {
    const key = `armband_${index}`;
    const source = armbands[key];
    const value = asNumber(
      source && typeof source === "object" ? source.balance : source,
      null,
    );
    if (value !== null) {
      currencies[key] = value;
    }
  }

  const zaruba = menyala.families && menyala.families.zaruba
    ? menyala.families.zaruba
    : {};
  for (const key of ["ore_signet", "signet"]) {
    const value = asNumber(zaruba.balances && zaruba.balances[key], null);
    if (value !== null) {
      currencies[key] = value;
    }
  }

  const slotsPayload = unwrapGameResponse(slotsResponse) || {};
  const slots = slotsPayload.state && typeof slotsPayload.state === "object"
    ? slotsPayload.state
    : slotsPayload;
  const slotAliases = {
    green_matches: ["slotsGrass", "greenMatches", "green_matches"],
    orange_matches: ["slotsOrenge", "slotsOrange", "orangeMatches", "orange_matches"],
    red_matches: ["slotsRed", "redMatches", "red_matches"],
  };
  for (const [key, aliases] of Object.entries(slotAliases)) {
    const alias = aliases.find((candidate) => Object.hasOwn(slots, candidate));
    const value = alias ? asNumber(slots[alias], null) : null;
    if (value !== null) {
      currencies[key] = value;
    }
  }
  return currencies;
}

function normalizeAchievementHeaderSummary(response) {
  const data = unwrapGameResponse(response);
  if (!data) {
    return null;
  }
  const unlockedReward = asNumber(data.unlockedReward, null);
  const totalReward = asNumber(data.totalReward, null);
  if (unlockedReward === null || totalReward === null) {
    return null;
  }
  return {
    unlockedReward,
    totalReward,
    percent: totalReward > 0 ? Math.round((unlockedReward / totalReward) * 1000) / 10 : 0,
  };
}

function normalizeStashGearHeaderSummary(response) {
  const data = unwrapGameResponse(response);
  if (!data || !data.slots || typeof data.slots !== "object") {
    return null;
  }
  return {
    coolnessTotal: asNumber(data.slots.coolnessTotal, 0),
  };
}

const VPI_TIER_LABELS = Object.freeze({
  pacansky: "Пацанский",
  blatnoy: "Блатной",
  avtoritetny: "Авторитетный",
  vorovskoy: "Воровской",
});

function normalizeVpiTierId(value) {
  const raw = value && typeof value === "object"
    ? value.id ?? value.tier ?? value.key
    : value;
  const normalized = String(raw || "").trim().toLowerCase();
  return normalized || null;
}

function normalizeVpiHeaderSummary(response, nowMs = Date.now()) {
  const data = unwrapGameResponse(response);
  if (!data) {
    return null;
  }

  const tierId = normalizeVpiTierId(data.tier);
  const offer = data.offer && typeof data.offer === "object" ? data.offer : {};
  const tiers = Array.isArray(offer.tiers) ? offer.tiers : [];
  const tierOffer = tiers.find((item) => normalizeVpiTierId(item) === tierId) || null;
  const active = data.active === true && Boolean(tierId);
  const fallbackNowUnix = Math.floor(nowMs / 1000);
  const nowUnix = asNumber(data.nowUnix ?? offer.nowUnix, fallbackNowUnix);
  const expiresAtUnix = asNumber(data.expiresAtUnix, null);
  const claimCountdownValue = data.claimAvailableInSec ?? data.ClaimAvailableInSec;
  const hasClaimCountdown = claimCountdownValue !== undefined && claimCountdownValue !== null;
  const claimAvailableInSec = Math.max(0, asNumber(claimCountdownValue, 0));
  const explicitlyClaimable = data.claimReady === true
    || data.ClaimReady === true
    || data.canClaim === true
    || data.CanClaim === true
    || data.rewardReady === true;
  const damageLeft = Math.max(0, asNumber(data.damageLeft, 0));
  const remainingSec = active && expiresAtUnix !== null
    ? Math.max(0, Math.floor(expiresAtUnix - nowUnix))
    : 0;

  return {
    active,
    tier: active ? {
      id: tierId,
      title: String(
        tierOffer && tierOffer.title
        || VPI_TIER_LABELS[tierId]
        || tierId,
      ),
      dailyDamage: Math.max(0, asNumber(tierOffer && tierOffer.dailyDamage, damageLeft)),
    } : null,
    expiresAtUnix: active ? expiresAtUnix : null,
    remainingSec,
    claimAvailableInSec: active ? claimAvailableInSec : 0,
    claimReady: active && (explicitlyClaimable || hasClaimCountdown && claimAvailableInSec <= 0),
    damageLeft: active ? damageLeft : 0,
    nextDailyPreview: active && data.nextDailyPreview && typeof data.nextDailyPreview === "object"
      ? data.nextDailyPreview
      : null,
    offerAvailable: offer.available === true,
  };
}

async function collectVpiRewardIfReady(client, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  let stateResponse;
  try {
    stateResponse = Object.prototype.hasOwnProperty.call(options, "stateResponse")
      ? options.stateResponse
      : await client.vpi.state();
  } catch (error) {
    return {
      checked: false,
      attempted: false,
      claimed: false,
      reason: "state_request_failed",
      error: getErrorMessage(error),
      vpi: null,
    };
  }

  const before = normalizeVpiHeaderSummary(stateResponse, nowMs);
  if (!before) {
    return {
      checked: false,
      attempted: false,
      claimed: false,
      reason: "state_unavailable",
      error: getGameResponseMessage(stateResponse),
      vpi: null,
    };
  }
  if (!before.active) {
    return {
      checked: true,
      attempted: false,
      claimed: false,
      reason: "no_common_fund",
      error: null,
      vpi: before,
    };
  }
  if (!before.claimReady) {
    return {
      checked: true,
      attempted: false,
      claimed: false,
      reason: "not_ready",
      error: null,
      vpi: before,
    };
  }
  if (toBool(options.dryRun, false)) {
    return {
      checked: true,
      attempted: false,
      claimed: false,
      reason: "dry_run",
      error: null,
      vpi: before,
    };
  }

  let claimResponse;
  try {
    claimResponse = await client.vpi.claim({ rateLimitRetries: 1 });
  } catch (error) {
    return {
      checked: true,
      attempted: true,
      claimed: false,
      reason: "claim_request_failed",
      error: getErrorMessage(error),
      vpi: before,
    };
  }
  if (!isSuccessfulGameResponse(claimResponse)) {
    const status = asNumber(claimResponse && claimResponse.status, null);
    return {
      checked: true,
      attempted: true,
      claimed: false,
      reason: "claim_rejected",
      error: getGameResponseMessage(claimResponse) || (status ? `HTTP ${status}` : "неизвестная ошибка"),
      vpi: before,
    };
  }

  let after = null;
  try {
    after = normalizeVpiHeaderSummary(await client.vpi.state(), Date.now());
  } catch {
    after = null;
  }
  return {
    checked: true,
    attempted: true,
    claimed: true,
    reason: "claimed",
    error: null,
    vpi: after || before,
  };
}

async function runVpiAutoClaimTick(options = {}, sessionPath) {
  if (vpiAutoClaimRuntime.inFlight) {
    return vpiAutoClaimRuntime.inFlight;
  }

  const operation = withContext(sessionPath, async ({ client, selfUserId }) => {
    const result = await collectVpiRewardIfReady(client, options);
    if (result.claimed) {
      headerExtrasCache.delete(String(selfUserId || "default"));
      await logEvent("vpi.auto_claim.claimed", {
        selfUserId,
        tier: result.vpi && result.vpi.tier ? result.vpi.tier.id : null,
        reason: options.reason || "tick",
      });
    } else if (result.attempted) {
      await logEvent("vpi.auto_claim.failed", {
        selfUserId,
        reason: result.reason,
        error: result.error,
      });
    }
    return result;
  });
  vpiAutoClaimRuntime.inFlight = operation;
  try {
    return await operation;
  } finally {
    if (vpiAutoClaimRuntime.inFlight === operation) {
      vpiAutoClaimRuntime.inFlight = null;
    }
  }
}

function getVpiAutoClaimDelayMs(result) {
  const vpi = result && result.vpi;
  if (vpi && vpi.active === true) {
    const claimAvailableInSec = Number(vpi.claimAvailableInSec);
    if (
      vpi.claimReady !== true
      && Number.isFinite(claimAvailableInSec)
      && claimAvailableInSec > 0
    ) {
      return Math.min(
        VPI_AUTO_CLAIM_MAX_DELAY_MS,
        Math.ceil(claimAvailableInSec * 1000) + VPI_AUTO_CLAIM_GRACE_MS,
      );
    }
    if (vpi.claimReady !== true) {
      return VPI_AUTO_CLAIM_IDLE_RECHECK_MS;
    }
  }
  if (result && result.reason === "no_common_fund") {
    return VPI_AUTO_CLAIM_IDLE_RECHECK_MS;
  }
  return VPI_AUTO_CLAIM_RETRY_MS;
}

function scheduleVpiAutoClaim(delayMs, reason, sessionPath = vpiAutoClaimRuntime.sessionPath) {
  const normalizedDelayMs = Math.min(
    VPI_AUTO_CLAIM_MAX_DELAY_MS,
    Math.max(0, Math.ceil(Number(delayMs) || 0)),
  );
  if (vpiAutoClaimRuntime.timerId) {
    clearTimeout(vpiAutoClaimRuntime.timerId);
  }
  vpiAutoClaimRuntime.generation += 1;
  const generation = vpiAutoClaimRuntime.generation;
  vpiAutoClaimRuntime.sessionPath = sessionPath;
  vpiAutoClaimRuntime.nextCheckAt = new Date(Date.now() + normalizedDelayMs).toISOString();
  vpiAutoClaimRuntime.timerId = setTimeout(() => {
    const executeScheduledTick = async () => {
      if (generation !== vpiAutoClaimRuntime.generation) {
        return;
      }
      vpiAutoClaimRuntime.timerId = null;
      vpiAutoClaimRuntime.nextCheckAt = null;

      const activeOperation = vpiAutoClaimRuntime.inFlight;
      if (activeOperation) {
        try {
          await activeOperation;
        } catch {
          // The scheduled check below will retry with the current session.
        }
      }
      if (generation !== vpiAutoClaimRuntime.generation) {
        return;
      }

      let result = null;
      try {
        result = await runVpiAutoClaimTick({ reason }, sessionPath);
      } catch (error) {
        await logEvent("vpi.auto_claim.error", {
          reason,
          error: getErrorMessage(error),
        });
      }
      if (generation === vpiAutoClaimRuntime.generation) {
        scheduleVpiAutoClaim(
          getVpiAutoClaimDelayMs(result),
          result && result.vpi && result.vpi.active ? "countdown" : "retry",
          sessionPath,
        );
      }
    };
    void executeScheduledTick();
  }, normalizedDelayMs);
  vpiAutoClaimRuntime.timerId.unref?.();
  return vpiAutoClaimRuntime.nextCheckAt;
}

function initializeDailyToiletPaperAutomation(sessionPath) {
  dailyToiletPaperCollector.initialize(sessionPath);
}

async function initializeVpiAutomation(sessionPath) {
  vpiAutoClaimRuntime.initialized = true;
  vpiAutoClaimRuntime.sessionPath = sessionPath;
  if (!vpiAutoClaimRuntime.timerId && !vpiAutoClaimRuntime.inFlight) {
    scheduleVpiAutoClaim(0, "initialize", sessionPath);
  }
  return {
    enabled: true,
    nextCheckAt: vpiAutoClaimRuntime.nextCheckAt,
  };
}

function normalizeVpiDamageLeft(response) {
  const status = asNumber(response && response.status, null);
  if (
    !response
    || response.ok === false
    || status !== null && status >= 400
  ) {
    return null;
  }
  const data = unwrapGameResponse(response);
  if (!data) {
    return null;
  }
  const message = String(data.message ?? data.Message ?? "").trim().toLowerCase() || null;
  const active = data.active !== false && message !== "no_vpi";
  return {
    active,
    message,
    damageLeft: active
      ? Math.max(0, asNumber(data.damageLeft ?? data.DamageLeft, 0))
      : 0,
  };
}

function normalizeHeaderWeeklyTop(response, selfUserId, now = Date.now()) {
  if (!isSuccessfulGameResponse(response) || response.data?.data?.success === false) return null;
  const data = response.data?.data ?? response.data;
  const rows = normalizeWeeklyDamageRows(data).slice(0, 100)
    .filter(row => row.weeklyDamage != null && (row.weeklyRank == null || row.weeklyRank <= 100));
  if (!rows.length) return null;
  const reset = Date.parse(data?.nextResetLocal);
  if (Number.isFinite(reset) && reset <= now) return null;
  const own = rows.find(row => row.userId === String(selfUserId));
  return {
    damage: rows.reduce((total, row) => total + row.weeklyDamage, 0),
    players: rows.length,
    self: own ? { rank: own.weeklyRank, damage: own.weeklyDamage } : null,
    snapshotAt: new Date(now).toISOString(),
    nextResetAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
  };
}

async function executeBossRunnerLoopWithWeaponDelta(client, plan, options) {
  const operationStartedAtMs = Date.now();
  const before = await captureBossWeaponCounts(client);
  const result = await executeBossRunnerLoop(client, plan, options);
  const after = await captureBossWeaponCounts(client);
  result.weaponDelta = buildBossWeaponDelta(before, after);
  result.comboEconomy = buildBossComboEconomy(result);
  result.timing = {
    ...(result.timing && typeof result.timing === "object" ? result.timing : {}),
    operationElapsedMs: normalizeElapsedMs(Date.now() - operationStartedAtMs),
  };
  return result;
}

async function getEconomyStatus(sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const [response, talentResponse, menyalaResponse, slotsResponse] = await Promise.all([
      client.players.init().catch((error) => ({
        ok: false,
        status: null,
        error: getErrorMessage(error),
      })),
      client.talents.status().catch(() => null),
      client.get("/api/menyala/state").catch(() => null),
      client.get("/api/slots-game/info").catch(() => null),
    ]);
    const cacheKey = String(selfUserId);
    if (!isUsableEconomyInitResponse(response)) {
      const stale = buildStaleEconomyStatus(economyStatusCache.get(cacheKey), response);
      if (stale) {
        return stale;
      }
      const persisted = buildPersistedEconomyStatus(
        await loadEconomyHistory(),
        selfUserId,
        response,
      );
      if (persisted) {
        economyStatusCache.set(cacheKey, persisted);
        return persisted;
      }
      const status = asNumber(response && response.status, null);
      throw new Error(`Player economy is temporarily unavailable${status ? ` (${status})` : ""}.`);
    }

    const data = response.data;
    const currencies = {
      ...(data.currencies || {}),
      ...normalizeDashboardExtraCurrencies(menyalaResponse, slotsResponse),
    };
    const trends = await recordEconomySnapshot(
      normalizeEconomyResourceSnapshot({
        ...data,
        currencies,
      }),
      selfUserId,
    );
    const payload = {
      selfUserId,
      ok: response.ok,
      energy: asNumber(data.energy, null),
      maxEnergy: asNumber(data.maxEnergy, null),
      lastEnergyRestoreTime: data.lastEnergyRestoreTime ?? null,
      ...energyRules(data),
      seasonOffers: seasonOffers(data),
      currencies,
      selectedCurrency1: data.selectedCurrency1 ?? null,
      selectedCurrency2: data.selectedCurrency2 ?? null,
      authority: asNumber(data.authority, null),
      level: asNumber(data.level, null),
      currentLevelXp: asNumber(data.currentLevelXp, null),
      nextLevelXp: asNumber(data.nextLevelXp, null),
      biceps: asNumber(data.biceps, null),
      weapons: normalizeHeaderWeaponStats(data),
      beard: normalizeBeard(data),
      talents: normalizeHeaderTalentStatus(talentResponse)
        || economyStatusCache.get(cacheKey)?.talents
        || null,
      trends,
      updatedAt: new Date().toISOString(),
      stale: false,
      refreshStatus: null,
    };
    economyStatusCache.set(cacheKey, payload);
    return payload;
  });
}

async function getHeaderExtras(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const cacheKey = String(selfUserId || "default");
    let cache = headerExtrasCache.get(cacheKey);
    if (!cache) {
      cache = { values: {}, pending: {} };
      headerExtrasCache.set(cacheKey, cache);
    }
    const loaders = {
      damage: async () => ({ value: await readBossDamageWindows(selfUserId) }),
      weeklyTop: async () => ({ value: normalizeHeaderWeeklyTop(await client.weekly.top(100), selfUserId) }),
      achievements: async () => ({ value: normalizeAchievementHeaderSummary(
        await client.get("/api/achievement/load", { query: { type: HEADER_ACHIEVEMENT_TYPE } }),
      ) }),
      stashGear: async () => ({ value: normalizeStashGearHeaderSummary(
        await client.get("/api/stashgear/inventory"),
      ) }),
      vpi: async () => ({ value: normalizeVpiHeaderSummary(await client.vpi.state(), Date.now()) }),
    };
    const sections = options.section ? [String(options.section)] : Object.keys(loaders);
    if (sections.some((section) => !Object.hasOwn(loaders, section))) {
      throw new Error("Unknown header statistics section.");
    }
    const loadSection = async (section) => {
      const cached = cache.values[section];
      // Failed refreshes must be retried on the next poll, not cached for five minutes.
      const topExpired = section === "weeklyTop" && Date.parse(cached?.value?.nextResetAt) <= Date.now();
      if (!toBool(options.force, false) && cached && !cached.stale && !topExpired
        && Date.now() - Date.parse(cached.updatedAt) < (["damage", "weeklyTop"].includes(section) ? 30_000 : HEADER_EXTRAS_CACHE_TTL_MS)) {
        return cached;
      }
      if (cache.pending[section]) return cache.pending[section];
      const request = (async () => {
        let result;
        try {
          result = await loaders[section]();
        } catch {
          result = { value: null, stale: true };
        }
        const stale = result.stale === true || result.value == null;
        const entry = {
          value: result.value ?? (topExpired ? null : cached?.value) ?? null,
          updatedAt: new Date().toISOString(),
          stale,
        };
        cache.values[section] = entry;
        return entry;
      })();
      cache.pending[section] = request;
      try {
        return await request;
      } finally {
        delete cache.pending[section];
      }
    };
    const entries = await Promise.all(sections.map(loadSection));
    return {
      selfUserId,
      ...Object.fromEntries(sections.map((section, index) => [section, entries[index].value])),
      updatedAt: entries.map((entry) => entry.updatedAt).sort()[0],
      stale: entries.some((entry) => entry.stale),
    };
  });
}

async function loadFreshPrisonEnergyCosts(sessionPath, accountId) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, accountId);
    const prisonsResponse = await client.prisons.all();
    const prisonsPayload = prisonsResponse && prisonsResponse.data ? prisonsResponse.data : {};
    if (!isSuccessfulGameResponse(prisonsResponse) || !Array.isArray(prisonsPayload.prisons)) {
      throw new Error("Игра не вернула список зон для расчёта энергии.");
    }
    const prisonList = prisonsPayload.prisons.filter(item => item.isUnlocked !== false);
    // Each zone needs three requests. Avoid filling the shared rate limiter
    // with an entire day's worth of previews before the selected zone loads.
    const entries = [];
    const unavailable = [];
    let next = 0;
    const read = async () => {
      while (next < prisonList.length) {
        const index = next++;
        const { id: prisonId, name: prisonName } = prisonList[index];
        try {
          const { view } = await loadPrisonDetail(client, prisonId);
          const describe = mode => ({ ...summarizeCheckpointCosts(view.checkpoints[mode]), run: view[mode] });
          entries[index] = { prisonId, prisonName, day: describe("day"), night: describe("night") };
        } catch (error) {
          if (error.status === 401 || error.status === 429 || !error.status) {
            next = prisonList.length;
            throw error;
          }
          unavailable.push(prisonId);
        }
      }
    };
    await Promise.all([read(), read()]);

    return {
      selfUserId,
      generatedAt: new Date().toISOString(),
      prisons: entries.filter(Boolean),
      unavailable,
    };
  });
}

function getSessionUserId(session) {
  const user = session
    && session.telegram
    && session.telegram.initDataUnsafe
    && session.telegram.initDataUnsafe.user;
  return user && user.id !== undefined && user.id !== null ? String(user.id) : null;
}

async function readPrisonEnergyCostsCache(sessionPath, currentUserId) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const memory = prisonEnergyCostsCache;
  if (
    memory
    && memory.sessionPath === resolvedSessionPath
    && String(memory.payload.selfUserId) === currentUserId
    && Date.now() - memory.loadedAt < PRISON_ENERGY_COSTS_CACHE_TTL_MS
  ) {
    return memory.payload;
  }

  try {
    const body = await fs.readFile(PRISON_ENERGY_COSTS_LATEST_PATH, "utf8");
    const payload = JSON.parse(body);
    const generatedAt = Date.parse(payload && payload.generatedAt ? payload.generatedAt : "");
    if (
      !payload
      || !Array.isArray(payload.prisons)
      || !Number.isFinite(generatedAt)
      || Date.now() - generatedAt >= PRISON_ENERGY_COSTS_CACHE_TTL_MS
      || String(payload.selfUserId) !== currentUserId
    ) {
      return null;
    }

    prisonEnergyCostsCache = {
      sessionPath: resolvedSessionPath,
      loadedAt: generatedAt,
      payload,
    };
    return payload;
  } catch (error) {
    if (error && error.code !== "ENOENT") {
      logEvent("prison.energy_costs.cache_read_error", { error });
    }
    return null;
  }
}

async function getPrisonEnergyCosts(options = {}, sessionPath) {
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const accountId = getSessionUserId(await loadSessionSnapshot(resolvedSessionPath));
  const forceRefresh = toBool(options.refresh ?? options.forceRefresh, false);
  if (!forceRefresh) {
    const cached = await readPrisonEnergyCostsCache(resolvedSessionPath, accountId);
    if (cached) {
      return cached;
    }
  }

  if (
    !forceRefresh
    && prisonEnergyCostsInflight
    && prisonEnergyCostsInflight.accountId === accountId
    && prisonEnergyCostsInflight.sessionPath === resolvedSessionPath
  ) {
    return prisonEnergyCostsInflight.promise;
  }

  const promise = loadFreshPrisonEnergyCosts(resolvedSessionPath, accountId);
  prisonEnergyCostsInflight = { sessionPath: resolvedSessionPath, accountId, promise };
  try {
    const payload = await promise;
    if (payload.unavailable?.length || !payload.prisons.length) return payload;
    prisonEnergyCostsCache = {
      sessionPath: resolvedSessionPath,
      loadedAt: Date.parse(payload.generatedAt) || Date.now(),
      payload,
    };
    await fs.mkdir(path.dirname(PRISON_ENERGY_COSTS_LATEST_PATH), { recursive: true });
    await fs.writeFile(
      PRISON_ENERGY_COSTS_LATEST_PATH,
      `${JSON.stringify(payload, null, 2)}\n`,
      "utf8",
    );
    return payload;
  } finally {
    if (prisonEnergyCostsInflight && prisonEnergyCostsInflight.promise === promise) {
      prisonEnergyCostsInflight = null;
    }
  }
}

function normalizeBossBuffEffect(effect) {
  if (!effect || typeof effect !== "object") {
    return null;
  }
  const stat = String(effect.stat || "").trim();
  const value = Number(effect.value);
  if (!stat || !Number.isFinite(value)) {
    return null;
  }
  return { stat, value };
}

function normalizeBossBuff(buff) {
  if (!buff || typeof buff !== "object") {
    return null;
  }
  const rawEffects = Array.isArray(buff.effects)
    ? buff.effects
    : Array.isArray(buff.buffs)
      ? buff.buffs
      : [];
  const effects = rawEffects
    ? rawEffects.map(normalizeBossBuffEffect).filter(Boolean)
    : [];
  return {
    id: String(buff.id || "").trim(),
    title: buff.titleRu || buff.title || null,
    description: buff.descriptionRu || buff.description || null,
    type: buff.type || null,
    category: buff.category || null,
    icon: gameAssetUrl(buff.icon),
    durationHits: Number.isFinite(Number(buff.durationHits)) ? Number(buff.durationHits) : null,
    cooldownSeconds: Number.isFinite(Number(buff.cooldownSeconds)) ? Number(buff.cooldownSeconds) : null,
    isPurchasable: Boolean(buff.isPurchasable),
    priceTp: Number.isFinite(Number(buff.priceTp)) ? Number(buff.priceTp) : null,
    effects,
  };
}

async function getBossBuffs(sessionPath) {
  return withContext(sessionPath, async ({ client }) => {
    const response = await client.get("/api/boss-buffs");
    const payload = getGamePayload(response) || {};
    const catalog = payload && payload.data && typeof payload.data === "object"
      ? payload.data
      : payload;
    const buffs = Array.isArray(catalog.buffs)
      ? catalog.buffs.map(normalizeBossBuff).filter((buff) => buff && buff.id)
      : [];
    return {
      generatedAt: new Date().toISOString(),
      buffs,
    };
  });
}

async function loadBossRewards(client, catalog, selfUserId) {
  // Availability of the wearable catalog or camera art must never block the
  // fight controls. Only use explicit item IDs from the current boss list.
  function optional(promise) {
    return promise.catch(error => {
      if (error?.code === "AUTH_SESSION_CHANGED") throw error;
      return null;
    });
  }
  const bossIds = catalog.bosses.map(boss => Number(boss.id)).filter(Boolean);
  const [inventory, wearables, cameraResponse] = await Promise.all([
    optional(loadWearableInventory(client, { accountKey: selfUserId })),
    optional(loadWearableCatalog(client, { allowStale: true, refreshOld: true, bossIds })),
    optional(client.get("/api/camera/all")),
  ]);
  if (!inventory) return { bosses: [], unavailable: true };
  const payload = getGamePayload(cameraResponse);
  const cameras = Array.isArray(payload?.cameras) ? payload.cameras : [];
  const flags = await resolveCameraOwnership(client, catalog, cameras, inventory);
  const view = buildBossRewards(catalog, inventory, wearables?.items || [], cameras, flags);
  if (!wearables || wearables.outdated || inventory.outdated) view.outdated = true;
  return view;
}

async function getBossDashboard(options = {}, sessionPath, directoryRequest = null) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const fast = toBool(options.fast, false);
    const catalog = await buildBossCatalog(client, { fast });
    const bossRewards = fast ? { bosses: [], pending: true } : await loadBossRewards(client, catalog, selfUserId);
    const keyPriceCache = await loadBossKeyPriceCache();
    const keyPriceView = buildBossKeyPriceView(catalog, keyPriceCache);
    const keyPriceMap = new Map(
      keyPriceView.sources.map((source) => [Number(source.sourceBossId), source]),
    );
    const queue = buildBossQueueView(catalog, {
      categoryId: options.categoryId ? Number(options.categoryId) : null,
      openOnly: toBool(options.openOnly, false),
      mode: options.mode || null,
      preferredModes: options.preferredModes || null,
      bossIds: options.bossIds || null,
    });
    const loot = new Map(catalog.bosses.map(boss => [Number(boss.id), bossVictoryLoot(boss)]));
    const comboRublesByBossId = new Map((catalog.bosses || []).map((boss) => [Number(boss.id),
      Object.fromEntries(Object.entries(boss.combos || {}).map(([mode, combo]) => [mode,
        (Array.isArray(combo?.currencyChoice) ? combo.currencyChoice : [])
          .filter((currency) => currency && currency.type === "rubles")
          .reduce((sum, currency) => sum + Math.max(0, Number(currency.amount) || 0), 0),
      ])),
    ]));
    const queueWithPrices = {
      ...queue,
      bosses: Array.isArray(queue.bosses)
        ? queue.bosses.map((boss) => ({
            ...boss,
            victoryLoot: loot.get(Number(boss.id)),
            comboRewardRubles: comboRublesByBossId.get(Number(boss.id)) || {},
            observedKeyPriceRubles: getObservedKeyPrice(keyPriceCache, boss.keySourceBossId),
            keyPriceRubles: keyPriceMap.has(Number(boss.keySourceBossId))
              ? keyPriceMap.get(Number(boss.keySourceBossId)).priceRubles
              : DEFAULT_KEY_PRICE_RUBLES,
            keyPriceSource: keyPriceMap.has(Number(boss.keySourceBossId))
              ? keyPriceMap.get(Number(boss.keySourceBossId)).priceSource
              : "default",
            keyPriceCurrency: keyPriceMap.has(Number(boss.keySourceBossId))
              ? keyPriceMap.get(Number(boss.keySourceBossId)).currency
              : "rubles",
            keyPriceCurrencySource: keyPriceMap.has(Number(boss.keySourceBossId))
              ? keyPriceMap.get(Number(boss.keySourceBossId)).currencySource
              : "inferred",
            ...(boss.keyPrice ? {
              keyPriceRubles: boss.keyPrice.amount, keyPriceSource: "game",
              keyPriceCurrency: boss.keyPrice.currency, keyPriceCurrencySource: "game",
            } : {}),
          }))
        : [],
    };

    const activeSession = buildActiveSessionView(catalog);
    const meleeCooldowns = activeSession && activeSession.sessionActive
      ? buildBossMeleeCooldowns({
          session: catalog.account ? catalog.account.activeSession : null,
          weaponStatsEffective: catalog.account ? catalog.account.weaponStatsEffective : null,
        })
      : {};
    const activeSessionWithCooldowns = activeSession
      ? {
          ...activeSession,
          meleeCooldowns,
          session: activeSession.session
            ? {
                ...activeSession.session,
                meleeCooldowns,
              }
            : activeSession.session,
        }
      : activeSession;
    const comboLibrary = comboDirectory.matchComboDirectoryToQueue(await directoryRequest, catalog, { complete: true });
    const automation = await reconcileBossAutomationQueueComboAvailability(catalog, sessionPath, selfUserId, comboLibrary);
    const comboWeaponPool = await loadComboWeaponPool();

    return {
      selfUserId,
      fast,
      activeSession: activeSessionWithCooldowns,
      limits: buildBossLimitsView(catalog),
      actions: buildBossActionCatalog(catalog.account && catalog.account.weaponStatsEffective),
      automation: buildBossAutomationView(automation),
      queue: queueWithPrices,
      comboWeaponPool,
      ...(comboLibrary ? { comboLibrary } : {}),
      categoryCheckedAt: catalog.categoryCheckedAt,
      keyPrices: keyPriceView,
      categories: catalog.categories,
      arrivals: catalog.arrivals,
      rewards: bossRewards,
      catalogSource: catalog.account ? catalog.account.catalogSource : null,
    };
  });
}

async function buyBossKey(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const bossId = asPositiveInt(options.bossId, null);
    if (!bossId) {
      throw new Error("bossId is required.");
    }
    if (!canBuyKeysForBoss(bossId)) {
      throw new Error(`Buying keys is not supported for boss ${bossId}.`);
    }

    const count = asPositiveInt(options.count, 1) ?? 1;
    const delayMs = asNonNegativeInt(options.delayMs, 200) ?? 200;
    let keyPriceCache = await loadBossKeyPriceCache();
    const attempts = [];
    let cacheChanged = false;

    for (let attemptIndex = 0; attemptIndex < count; attemptIndex += 1) {
      const attempt = await tryBuyBossKeys(client, bossId);
      attempts.push({
        attemptIndex,
        ...attempt,
      });

      const sourceBossId = pickNumeric(attempt.keyBossId, null);
      const added = Number(attempt.added);
      const spent = Number(attempt.spent);

      if (
        sourceBossId !== null
        && Number.isFinite(added) && added > 0
        && Number.isFinite(spent) && spent >= 0
      ) {
        keyPriceCache = addBossKeyPriceObservation(
          keyPriceCache,
          sourceBossId,
          added,
          spent,
          attempt.currency,
        );
        cacheChanged = true;
      }

      if (!attempt.ok) {
        break;
      }

      if (!(Number.isFinite(added) && added > 0)) {
        break;
      }

      if (attemptIndex < count - 1 && delayMs > 0) {
        await sleep(delayMs);
      }
    }

    if (cacheChanged) {
      keyPriceCache = await saveBossKeyPriceCache(keyPriceCache);
    }

    const purchasedKeys = attempts.reduce(
      (sum, attempt) => sum + Math.max(0, Number(attempt.added || 0)),
      0,
    );
    const spentByCurrency = {};

    for (const attempt of attempts) {
      const currency = normalizeCurrencyCode(attempt.currency) || "rubles";
      const spent = Number(attempt.spent);
      if (!Number.isFinite(spent) || spent <= 0) {
        continue;
      }
      spentByCurrency[currency] = (spentByCurrency[currency] || 0) + spent;
    }

    return {
      selfUserId,
      bossId,
      requestedCount: count,
      performedAttempts: attempts.length,
      purchasedKeys,
      spentByCurrency,
      cacheUpdated: cacheChanged,
      attempts,
    };
  });
}

async function probeBossKeyPrices(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const dryRun = toBool(options.dryRun, true);
    const force = toBool(options.force, false);
    const onlyMissing = toBool(options.onlyMissing, true);
    const includePrisonSources = toBool(options.includePrisonSources, false);
    const delayMs = asNonNegativeInt(options.delayMs, DEFAULT_KEY_PRICE_PROBE_DELAY_MS)
      ?? DEFAULT_KEY_PRICE_PROBE_DELAY_MS;

    const catalog = await buildBossCatalog(client);
    let keyPriceCache = await loadBossKeyPriceCache();
    const targets = buildBossKeyPriceProbeTargets(catalog, {
      sourceBossIds: options.sourceBossIds ?? options.sourceBossId ?? null,
      includePrisonSources,
    });
    const results = [];
    let cacheChanged = false;

    for (const target of targets) {
      const observedBefore = getObservedKeyPrice(keyPriceCache, target.sourceBossId);

      if (!force && onlyMissing && observedBefore !== null && observedBefore > 0) {
        results.push({
          ...target,
          skipped: true,
          reason: "already_observed",
          observedBefore,
          observedAfter: observedBefore,
        });
        continue;
      }

      if (dryRun) {
        results.push({
          ...target,
          skipped: false,
          dryRun: true,
          observedBefore,
          observedAfter: observedBefore,
        });
        continue;
      }

      const attempt = await tryBuyBossKeys(client, target.targetBossId);
      const sourceBossId = pickNumeric(attempt.keyBossId, target.sourceBossId, null);
      const added = Number(attempt.added);
      const spent = Number(attempt.spent);
      let observedAfter = observedBefore;
      let updated = false;

      if (
        sourceBossId !== null
        && Number.isFinite(added) && added > 0
        && Number.isFinite(spent) && spent >= 0
      ) {
        keyPriceCache = addBossKeyPriceObservation(
          keyPriceCache,
          sourceBossId,
          added,
          spent,
          attempt.currency,
        );
        observedAfter = getObservedKeyPrice(keyPriceCache, sourceBossId);
        updated = true;
        cacheChanged = true;
      }

      results.push({
        ...target,
        skipped: false,
        observedBefore,
        observedAfter,
        updated,
        attempt: {
          ok: attempt.ok,
          added: attempt.added,
          spent: attempt.spent,
          pricePerKey: attempt.pricePerKey,
          currency: attempt.currency,
          keyBossId: attempt.keyBossId,
          visibleBossId: attempt.visibleBossId,
          message: attempt.message,
        },
      });

      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }

    if (cacheChanged) {
      keyPriceCache = await saveBossKeyPriceCache(keyPriceCache);
    }

    return {
      selfUserId,
      generatedAt: new Date().toISOString(),
      dryRun,
      force,
      onlyMissing,
      includePrisonSources,
      delayMs,
      totalTargets: targets.length,
      processed: results.filter((item) => !item.skipped).length,
      updatedSources: results.filter((item) => item.updated).length,
      cacheUpdated: cacheChanged,
      results,
      keyPrices: buildBossKeyPriceView(catalog, keyPriceCache),
    };
  });
}

async function startBoss(options = {}, sessionPath, runtimeOptions = {}) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, runtimeOptions.expectedAccountId ?? options.expectedAccountId);
    const operationStartedAtMs = Date.now();
    const operationStartedAt = new Date(operationStartedAtMs).toISOString();
    const preparedPlan = runtimeOptions.preparedPlan
      && runtimeOptions.preparedPlan.action
      && runtimeOptions.preparedPlan.payload
      ? runtimeOptions.preparedPlan
      : null;
    let catalog = runtimeOptions.preparedCatalog || null;
    let plan = preparedPlan;
    if (!plan) {
      catalog = catalog || await buildBossCatalog(client);
      plan = prepareBossRunnerStart(catalog, {
        bossId: options.bossId ? Number(options.bossId) : null,
        mode: options.mode || null,
        comboMode: options.comboMode || null,
        preferredModes: options.preferredModes || null,
        openOnly: toBool(options.openOnly, false),
        forceNew: toBool(options.forceNew, false),
      });
    }
    const previousStarted = bossAutomationRuntime.lastStarted;
    const pendingRewardActivityContext = captureBossRewardActivityContext(
      previousStarted && (previousStarted.settle || previousStarted.snapshot)
        ? previousStarted.settle || previousStarted.snapshot
        : {},
      runtimeOptions.pendingRewardItem
        || previousStarted && previousStarted.item
        || null,
    );
    let keyPriceCache = null;

    if (toBool(options.dryRun, false)) {
      return {
        selfUserId,
        dryRun: true,
        plan,
        options: {
          autoRestoreMeleeCooldown: toBool(options.autoRestoreMeleeCooldown, true),
        },
        timing: {
          startedAt: operationStartedAt,
          finishedAt: new Date().toISOString(),
          elapsedMs: normalizeElapsedMs(Date.now() - operationStartedAtMs),
          startRequestElapsedMs: null,
          snapshotElapsedMs: null,
        },
      };
    }

    if (plan.action === "reuse-active") {
      const snapshotStartedAtMs = Date.now();
      const snapshot = runtimeOptions.liteSnapshot
        ? await loadBossRuntimeSnapshotLite(client, plan.selectedBoss ? plan.selectedBoss.id : null)
        : await loadBossRuntimeSnapshot(client, plan.selectedBoss ? plan.selectedBoss.id : null);
      return {
        selfUserId,
        dryRun: false,
        reused: true,
        plan,
        snapshot,
        timing: {
          startedAt: operationStartedAt,
          finishedAt: new Date().toISOString(),
          elapsedMs: normalizeElapsedMs(Date.now() - operationStartedAtMs),
          startRequestElapsedMs: null,
          snapshotElapsedMs: normalizeElapsedMs(Date.now() - snapshotStartedAtMs),
        },
      };
    }

    const selectedBossId = plan.selectedBoss ? Number(plan.selectedBoss.id) : null;
    const forceAutoBuy = shouldAlwaysAutoBuyKeysForBoss(selectedBossId);
    const autoBuyEnabled = forceAutoBuy || toBool(options.autoBuyKeysIfProfitable, false);
    if (autoBuyEnabled) {
      catalog = catalog || await buildBossCatalog(client);
      keyPriceCache = await loadBossKeyPriceCache();
    }
    keyPriceCache = keyPriceCache || createEmptyBossKeyPriceCache();
    const observedKeyPriceRubles = getObservedKeyPrice(
      keyPriceCache,
      plan.selectedBoss ? plan.selectedBoss.keySourceBossId : null,
    );
    const observedKeyCurrency = getObservedKeyPriceCurrency(
      keyPriceCache,
      plan.selectedBoss ? plan.selectedBoss.keySourceBossId : null,
    );
    const autoBuyDecision = evaluateAutoBuyKeyForBoss(
      catalog,
      plan.selectedBoss || null,
      options.keyPriceRubles,
      observedKeyPriceRubles,
      observedKeyCurrency,
    );
    const autoBuy = {
      enabled: autoBuyEnabled,
      forced: forceAutoBuy,
      ...autoBuyDecision,
      observedKeyPriceRubles,
      observedKeyCurrency,
      attempted: false,
      retriedStart: false,
      buyAttempts: [],
      buy: null,
      purchasedKeys: 0,
      spentRubles: 0,
      remainingKeys: autoBuyDecision.missingKeys,
      cacheUpdated: false,
      reason: autoBuyEnabled
        ? autoBuyDecision.keyBypassed || autoBuyDecision.missingKeys === 0
          ? "keys_not_required"
          : autoBuyDecision.canBuy
            ? autoBuyDecision.profitable || forceAutoBuy
              ? "waiting_for_key_shortage_signal"
              : "not_profitable"
            : "cannot_buy_for_boss"
        : "disabled",
    };

    const startRequestStartedAtMs = Date.now();
    let response = await client.bosses.startAttack(plan.payload);
    const pendingRewardResult = await retryBossStartAfterPendingReward(
      client,
      plan.payload,
      response,
    );
    if (
      pendingRewardResult.recovery
      && pendingRewardResult.recovery.attempted
      && pendingRewardResult.recovery.claimResponse
    ) {
      pendingRewardResult.recovery.rewardActivity = await recordBossAutomationClaimActivity(
        pendingRewardResult.recovery.claimResponse,
        {
          claimOk: pendingRewardResult.recovery.claimOk,
          bossId: pendingRewardActivityContext.bossId,
          item: pendingRewardActivityContext.item,
          sessionId: pendingRewardActivityContext.sessionId,
          reason: pendingRewardResult.recovery.claimOk
            ? null
            : getGameResponseMessage(pendingRewardResult.recovery.claimResponse),
        },
      );
    }
    response = pendingRewardResult.response;

    if (autoBuyEnabled && isNoKeysStartResponse(response)) {
      if (!autoBuyDecision.canBuy) {
        autoBuy.reason = "cannot_buy_for_boss";
      } else if (!autoBuyDecision.profitable && !forceAutoBuy) {
        autoBuy.reason = "not_profitable";
      } else {
        autoBuy.attempted = true;
        const maxBuyRounds = asPositiveInt(options.maxKeyBuyRounds, DEFAULT_MAX_KEY_SHORTAGE_BUY_ROUNDS)
          ?? DEFAULT_MAX_KEY_SHORTAGE_BUY_ROUNDS;
        let buyRound = 0;
        let nextMissingKeys = Math.max(1, autoBuyDecision.missingKeys || 0);

        while (isNoKeysStartResponse(response) && buyRound < maxBuyRounds) {
          buyRound += 1;
          autoBuy.reason = buyRound === 1 ? "buy_after_key_shortage" : "buy_after_retry_shortage";

          const purchase = await buyMissingBossKeys(
            client,
            plan.selectedBoss.id,
            nextMissingKeys,
          );

          const taggedAttempts = purchase.attempts.map((attempt) => ({
            buyRound,
            ...attempt,
          }));
          autoBuy.buyAttempts.push(...taggedAttempts);
          autoBuy.buy = taggedAttempts.length > 0
            ? taggedAttempts[taggedAttempts.length - 1]
            : autoBuy.buy;
          autoBuy.purchasedKeys += purchase.purchasedKeys;
          autoBuy.spentRubles += purchase.spentRubles;
          autoBuy.remainingKeys = purchase.remainingKeys;

          let cacheChanged = false;
          for (const attempt of purchase.attempts) {
            const added = Number(attempt.added);
            const spent = Number(attempt.spent);
            const sourceBossId = pickNumeric(attempt.keyBossId, autoBuyDecision.sourceBossId, null);
            if (
              Number.isFinite(added) && added > 0
              && Number.isFinite(spent) && spent >= 0
              && sourceBossId !== null
            ) {
              keyPriceCache = addBossKeyPriceObservation(
                keyPriceCache,
                sourceBossId,
                added,
                spent,
                attempt.currency,
              );
              cacheChanged = true;
            }
          }
          if (cacheChanged) {
            keyPriceCache = await saveBossKeyPriceCache(keyPriceCache);
            autoBuy.cacheUpdated = true;
          }

          if (purchase.purchasedKeys <= 0) {
            autoBuy.reason = purchase.reason;
            break;
          }

          autoBuy.retriedStart = true;
          response = await client.bosses.startAttack(plan.payload);
          if (!isNoKeysStartResponse(response)) {
            autoBuy.reason = isSuccessfulGameResponse(response)
              ? "bought_and_retried"
              : "retried_after_buy";
            break;
          }

          autoBuy.reason = "still_not_enough_keys_after_retry";
          nextMissingKeys = Math.max(1, Number(purchase.remainingKeys || 0) || 1);
        }

        if (isNoKeysStartResponse(response) && buyRound >= maxBuyRounds) {
          autoBuy.reason = "max_key_buy_retries_reached";
        }
      }
    }
    const startRequestElapsedMs = normalizeElapsedMs(Date.now() - startRequestStartedAtMs);
    const snapshotStartedAtMs = Date.now();
    const snapshot = runtimeOptions.liteSnapshot
      ? await loadBossRuntimeSnapshotLite(client, plan.selectedBoss ? plan.selectedBoss.id : null)
      : await loadBossRuntimeSnapshot(client, plan.selectedBoss ? plan.selectedBoss.id : null);
    const snapshotElapsedMs = normalizeElapsedMs(Date.now() - snapshotStartedAtMs);
    const finishedAt = new Date().toISOString();

    return {
      selfUserId,
      dryRun: false,
      reused: false,
      plan,
      autoBuy: autoBuyEnabled ? autoBuy : null,
      pendingRewardRecovery: pendingRewardResult.recovery,
      response,
      snapshot,
      timing: {
        startedAt: operationStartedAt,
        finishedAt,
        elapsedMs: normalizeElapsedMs(Date.now() - operationStartedAtMs),
        startRequestElapsedMs,
        snapshotElapsedMs,
        preparedPlan: Boolean(preparedPlan),
        liteSnapshot: Boolean(runtimeOptions.liteSnapshot),
      },
    };
  });
}

function validateBossSurrenderRequest(options = {}, summary = {}) {
  if (!toBool(options.confirmed, false)) {
    throw new Error("Подтвердите выход из боя за 2 мыла.");
  }
  return validateBossActionTarget(options, summary);
}

function validateBossActionTarget(options, summary, requireTarget = false) {
  if (
    !summary
    || summary.stateUnknown === true
    || summary.stateReliable === false
  ) {
    throw new Error("Не удалось проверить активный бой. Обновите состояние и попробуйте снова.");
  }

  const currentHp = summary.currentHp === null
    || summary.currentHp === undefined
    || summary.currentHp === ""
    ? null
    : Number(summary.currentHp);
  if (
    summary.hasSession !== true
    || summary.isCompleted === true
    || currentHp !== null && Number.isFinite(currentHp) && currentHp <= 0
  ) {
    throw new Error("Активный бой уже завершён или не найден.");
  }

  const expectedSessionId = options.sessionId === null || options.sessionId === undefined
    ? ""
    : String(options.sessionId).trim();
  const activeSessionId = summary.sessionId === null || summary.sessionId === undefined
    ? ""
    : String(summary.sessionId).trim();
  if (requireTarget && (!expectedSessionId || !asPositiveInt(options.bossId, null))) {
    throw new Error("Не удалось определить бой. Обновите состояние.");
  }
  if (expectedSessionId && expectedSessionId !== activeSessionId) {
    throw new Error("Активный бой изменился. Обновите состояние.");
  }

  const expectedBossId = asPositiveInt(options.bossId, null);
  const activeBossId = asPositiveInt(summary.bossId, null);
  if (expectedBossId !== null && expectedBossId !== activeBossId) {
    throw new Error("Активный босс изменился. Обновите состояние.");
  }

  return {
    sessionId: activeSessionId || null,
    bossId: activeBossId,
  };
}

function validateVpiDamageRequest(options = {}, summary = {}, vpiDamage = {}) {
  const { sessionId: activeSessionId, bossId: activeBossId } = validateBossActionTarget(options, summary);
  if (!vpiDamage || vpiDamage.active !== true) {
    throw new Error("Нет общака.");
  }

  const damageLeft = Math.max(0, asNumber(vpiDamage.damageLeft, 0));
  if (damageLeft <= 0) {
    throw new Error("Урон Иглы на сегодня закончился.");
  }
  if (!activeBossId) {
    throw new Error("Не удалось определить активного босса.");
  }

  const requestedAmount = asPositiveInt(options.amount, damageLeft) ?? damageLeft;
  return {
    sessionId: activeSessionId || null,
    bossId: activeBossId,
    damageLeft,
    amount: Math.min(damageLeft, requestedAmount),
  };
}

async function spendVpiDamage(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const [initialSnapshot, damageResponse] = await Promise.all([
      loadBossRuntimeSnapshotLite(client, null),
      client.vpi.damageLeft(),
    ]);
    const vpiDamage = normalizeVpiDamageLeft(damageResponse);
    if (!vpiDamage) {
      const reason = getGameResponseMessage(damageResponse) || (
        damageResponse && damageResponse.status ? `HTTP ${damageResponse.status}` : "неизвестная ошибка"
      );
      throw new Error(`Не удалось проверить Иглу: ${reason}.`);
    }

    const summary = initialSnapshot && initialSnapshot.summary
      ? initialSnapshot.summary
      : {};
    const target = validateVpiDamageRequest(options, summary, vpiDamage);
    const response = await client.vpi.spendDamage({
      bossId: target.bossId,
      amount: target.amount,
      Amount: target.amount,
    }, {
      retryOnRateLimit: false, retryOnAuth: false,
    });
    if (!isSuccessfulGameResponse(response)) {
      const reason = getGameResponseMessage(response) || (
        response && response.status ? `HTTP ${response.status}` : "неизвестная ошибка"
      );
      throw new Error(`Не удалось пробить урон Иглой: ${reason}.`);
    }

    const responseData = getGamePayload(response) || {};
    const actualSpent = Math.max(
      0,
      asNumber(responseData.actualSpent ?? responseData.ActualSpent, target.amount),
    );
    const [finalSnapshot, vpiStateResponse, finalDamageResponse] = await Promise.all([
      loadBossRuntimeSnapshotLite(client, target.bossId),
      client.vpi.state(),
      client.vpi.damageLeft(),
    ]);
    const vpiState = normalizeVpiHeaderSummary(vpiStateResponse);
    const finalDamage = normalizeVpiDamageLeft(finalDamageResponse);
    const vpi = vpiState ? {
      ...vpiState,
      active: vpiState.active && (!finalDamage || finalDamage.active),
      damageLeft: finalDamage ? finalDamage.damageLeft : vpiState.damageLeft,
    } : null;

    headerExtrasCache.delete(String(selfUserId || "default"));
    return {
      selfUserId,
      bossId: target.bossId,
      sessionId: target.sessionId,
      requestedAmount: target.amount,
      actualSpent,
      damageBefore: target.damageLeft,
      damageLeft: vpi ? vpi.damageLeft : Math.max(0, target.damageLeft - actualSpent),
      vpi,
      response,
      initialSnapshot,
      finalSnapshot,
    };
  });
}

async function surrenderBoss(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const initialSnapshot = await loadBossRuntimeSnapshotLite(client, null);
    const summary = initialSnapshot && initialSnapshot.summary
      ? initialSnapshot.summary
      : {};
    const activeSession = validateBossSurrenderRequest(options, summary);
    const response = await client.bosses.surrender();

    if (!isSuccessfulGameResponse(response)) {
      const reason = getGameResponseMessage(response) || (
        response && response.status ? `HTTP ${response.status}` : "неизвестная ошибка"
      );
      throw new Error(`Не удалось выйти из боя: ${reason}`);
    }

    const finalSnapshot = await loadBossRuntimeSnapshotLite(client, activeSession.bossId);
    return {
      selfUserId,
      surrendered: true,
      soapCost: BOSS_SURRENDER_SOAP_COST,
      activeSession,
      response,
      initialSnapshot,
      finalSnapshot,
    };
  });
}

function countBossRunnerResultHits(result) {
  return (Array.isArray(result && result.cycles) ? result.cycles : [])
    .reduce((total, cycle) => total + (
      Array.isArray(cycle && cycle.hits) ? cycle.hits.length : 0
    ), 0);
}

function shouldRunSoloBossFinisher(options = {}, plan = {}, result = {}) {
  if (options.autoKillSolo === false) return false;
  if (!String(options.comboMode || "").trim() || !hasExplicitBossHitTypes(options.types)) {
    return false;
  }

  const summary = getBossAutomationSummaryFrom(result);
  const mode = pickString(
    summary ? summary.mode : null,
    plan.selectedMode,
    plan.selectedBoss ? plan.selectedBoss.selectedMode : null,
    options.mode,
    null,
  );
  const currentHp = pickNumeric(summary ? summary.currentHp : null);

  return Boolean(
    isSoloBossAutomationMode(mode)
    && summary
    && summary.stateUnknown !== true
    && summary.hasSession === true
    && !isBossAutomationSummaryFinished(summary)
    && (currentHp === null || currentHp > 0),
  );
}

function shouldRunBossNeedleFinisher(options = {}, result = {}) {
  if (
    !toBool(options.finishWithNeedle, false)
    || !String(options.comboMode || "").trim()
    || !hasExplicitBossHitTypes(options.types ?? options.hitTypes)
  ) {
    return false;
  }

  const summary = getBossAutomationSummaryFrom(result);
  const currentHp = pickNumeric(summary ? summary.currentHp : null);
  return Boolean(
    summary
    && summary.stateUnknown !== true
    && summary.stateReliable !== false
    && summary.hasSession === true
    && !isBossAutomationSummaryFinished(summary)
    && (currentHp === null || currentHp > 0),
  );
}

function mergeBossHitWeaponDeltas(firstResult, secondResult) {
  const firstDelta = firstResult && firstResult.weaponDelta && typeof firstResult.weaponDelta === "object"
    ? firstResult.weaponDelta
    : null;
  const secondDelta = secondResult && secondResult.weaponDelta && typeof secondResult.weaponDelta === "object"
    ? secondResult.weaponDelta
    : null;
  const before = firstDelta && firstDelta.before
    ? { counts: firstDelta.before, error: firstDelta.error }
    : secondDelta && secondDelta.before
      ? { counts: secondDelta.before, error: secondDelta.error }
      : null;
  const after = secondDelta && secondDelta.after
    ? {
        counts: secondDelta.after,
        capturedAt: secondDelta.capturedAt,
        error: secondDelta.error,
      }
    : firstDelta && firstDelta.after
      ? {
          counts: firstDelta.after,
          capturedAt: firstDelta.capturedAt,
          error: firstDelta.error,
        }
      : null;

  if (!before && !after) {
    return null;
  }
  return buildBossWeaponDelta(before, after);
}

function mergeSoloBossComboAndFinisherResult(comboResult, finisherResult, options = {}) {
  const comboElapsedMs = normalizeElapsedMs(comboResult && comboResult.elapsedMs) ?? 0;
  const finisherPreparationElapsedMs = normalizeElapsedMs(options.preparationElapsedMs) ?? 0;
  const finisherHitElapsedMs = normalizeElapsedMs(finisherResult && finisherResult.elapsedMs) ?? 0;
  const finisherElapsedMs = finisherPreparationElapsedMs + finisherHitElapsedMs;
  const elapsedMs = comboElapsedMs + finisherElapsedMs;
  const comboTiming = comboResult && comboResult.timing && typeof comboResult.timing === "object"
    ? comboResult.timing
    : {};
  const finisherTiming = finisherResult && finisherResult.timing && typeof finisherResult.timing === "object"
    ? finisherResult.timing
    : {};
  const comboPhaseElapsedMs = resolveBossComboElapsedMs(comboResult) ?? comboElapsedMs;

  return {
    ...comboResult,
    haltedReason: finisherResult && finisherResult.haltedReason !== undefined
      ? finisherResult.haltedReason
      : comboResult.haltedReason,
    claim: finisherResult && finisherResult.claim ? finisherResult.claim : comboResult.claim,
    finalSnapshot: finisherResult && finisherResult.finalSnapshot
      ? finisherResult.finalSnapshot
      : comboResult.finalSnapshot,
    weaponDelta: mergeBossHitWeaponDeltas(comboResult, finisherResult),
    comboEconomy: comboResult && comboResult.comboEconomy
      ? comboResult.comboEconomy
      : buildBossComboEconomy(comboResult),
    comboTiming: {
      startedAt: comboTiming.hitsStartedAt ?? comboTiming.startedAt ?? null,
      finishedAt: comboTiming.comboFinishedAt ?? comboTiming.hitsFinishedAt ?? comboTiming.finishedAt ?? null,
      elapsedMs: comboPhaseElapsedMs,
    },
    elapsedMs,
    timing: {
      ...comboTiming,
      startedAt: comboTiming.startedAt ?? null,
      finishedAt: finisherTiming.finishedAt ?? comboTiming.finishedAt ?? null,
      elapsedMs,
      finisherPreparationElapsedMs,
      finisherHitElapsedMs,
      operationElapsedMs: (
        normalizeElapsedMs(comboTiming.operationElapsedMs) ?? comboElapsedMs
      ) + (
        normalizeElapsedMs(finisherTiming.operationElapsedMs) ?? finisherHitElapsedMs
      ) + finisherPreparationElapsedMs,
    },
    soloFinisher: {
      attempted: true,
      hits: countBossRunnerResultHits(finisherResult),
      haltedReason: finisherResult && finisherResult.haltedReason !== undefined
        ? finisherResult.haltedReason
        : null,
      elapsedMs: finisherElapsedMs,
      preparationElapsedMs: finisherPreparationElapsedMs,
      hitElapsedMs: finisherHitElapsedMs,
      error: null,
      plan: finisherResult ? finisherResult.plan : null,
      cycles: finisherResult && Array.isArray(finisherResult.cycles) ? finisherResult.cycles : [],
      restore: finisherResult ? finisherResult.restore : null,
      weaponPurchases: finisherResult ? finisherResult.weaponPurchases : null,
      meleeAcceleration: finisherResult ? finisherResult.meleeAcceleration : null,
      claim: finisherResult ? finisherResult.claim : null,
      finalSnapshot: finisherResult ? finisherResult.finalSnapshot : null,
      weaponDelta: finisherResult ? finisherResult.weaponDelta : null,
    },
  };
}

async function prepareFastSoloBossFinisherPlan(client, options = {}, summary = {}, dependencies = {}) {
  const loadCatalog = typeof dependencies.buildCatalog === "function"
    ? dependencies.buildCatalog
    : buildBossCatalog;
  // During an active fight the live bootstrap already contains the session and
  // effective weapon stats. Category/arrival requests add no useful finisher data
  // and can take tens of seconds when the game API rate-limits them.
  const catalog = await loadCatalog(client, { fast: true });
  return prepareBossRunnerHit(catalog, {
    bossId: summary && summary.bossId ? Number(summary.bossId) : options.bossId ? Number(options.bossId) : null,
    mode: summary && summary.mode ? summary.mode : options.mode || "odin",
    preferredModes: options.preferredModes || null,
    openOnly: false,
    forceNew: false,
    types: null,
  });
}

function mergeBossComboAndNeedleFinisherResult(comboResult, needleFinisher) {
  const finalSnapshot = needleFinisher && needleFinisher.finalSnapshot
    ? needleFinisher.finalSnapshot
    : comboResult.finalSnapshot;
  const finalSummary = getBossAutomationSummaryFrom(finalSnapshot);
  const fightFinished = isBossAutomationSummaryFinished(finalSummary)
    || Boolean(finalSummary && finalSummary.hasSession === false);
  return {
    ...comboResult,
    haltedReason: fightFinished
      ? "needle_finisher_finished"
      : needleFinisher && needleFinisher.reason
        ? needleFinisher.reason
        : comboResult.haltedReason,
    finalSnapshot,
    needleFinisher: summarizeBossNeedleFinisher(needleFinisher),
  };
}

function estimateBossComboRubles(sequence, counts, cooldowns, options = {}) {
  const remaining = { ...counts };
  const readyAt = {};
  let total = 0;
  let elapsed = 0;
  for (const type of sequence) {
    if (Object.hasOwn(BOSS_CONSUMABLE_PRICES_RUBLES, type)) {
      if (Number(remaining[type] || 0) > 0) remaining[type] -= 1;
      else if (options.autoBuyMissingWeapons) total += BOSS_CONSUMABLE_PRICES_RUBLES[type];
    }
    if (Object.hasOwn(BOSS_MELEE_COOLDOWN_FIELDS, type)) {
      const cooldown = cooldowns[type] || {};
      const nextReady = readyAt[type] ?? Math.max(0, Number(cooldown.remainingMs || 0));
      if (nextReady > elapsed && options.autoRestoreMeleeCooldown !== false) {
        total += BOSS_MELEE_RESTORE_PRICE_RUBLES;
      }
      readyAt[type] = elapsed + (cooldown.cooldownSec === undefined
        ? DEFAULT_BOSS_MELEE_COOLDOWN_MS : cooldown.cooldownSec * 1000);
    }
    elapsed += Math.max(0, Number(options.delayMs || 0));
  }
  return total;
}

async function assertBossComboAffordable(client, sequence, options, meleeCooldowns = null) {
  const weaponResponse = await client.bosses.weapons({ throttle: false, rateLimitRetries: 1 });
  const counts = normalizeBossWeaponCounts(weaponResponse);
  if (!isSuccessfulGameResponse(weaponResponse) || !counts) {
    if (isBossRateLimitedResponse(weaponResponse)) {
      await logEvent("boss.combo.affordability_unverified", {
        resource: "weapons", status: weaponResponse.status ?? null,
      });
      return;
    }
    throw new Error("Комбо приостановлено: не удалось проверить запас оружия.");
  }
  const required = estimateBossComboRubles(sequence, counts,
    buildBossMeleeCooldowns({
      weaponStatsEffective: getGamePayload(weaponResponse),
      meleeCooldowns,
    }), options);
  if (required === 0) return;

  const playerResponse = await client.players.init({ rateLimitRetries: 1 });
  const player = getGamePayload(playerResponse) || {};
  const rubles = asNumber(player.currencies?.rubles ?? player.rubles, null);
  if (!isSuccessfulGameResponse(playerResponse) || rubles === null) {
    if (isBossRateLimitedResponse(playerResponse)) {
      await logEvent("boss.combo.affordability_unverified", {
        resource: "rubles", status: playerResponse.status ?? null, required,
      });
      return;
    }
    throw new Error("Комбо приостановлено: не удалось проверить рубли.");
  }
  if (rubles < required) {
    throw new Error(`Комбо приостановлено: на полную последовательность нужно ${required} ₽, доступно ${rubles} ₽.`);
  }
}

async function hitBoss(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    let plan = await prepareFastActiveBossHitPlan(client, options);
    if (!plan) {
      const catalog = await buildBossCatalog(client);
      plan = prepareBossRunnerHit(catalog, {
        bossId: options.bossId ? Number(options.bossId) : null,
        mode: options.mode || null,
        comboMode: options.comboMode || null,
        preferredModes: options.preferredModes || null,
        openOnly: toBool(options.openOnly, false),
        forceNew: toBool(options.forceNew, false),
        types: options.types || null,
      });
    }
    const plannedSession = plan && plan.startPlan && plan.startPlan.activeSession
      && plan.startPlan.activeSession.session
      ? plan.startPlan.activeSession.session
      : plan && plan.selectedBoss && plan.selectedBoss.currentSession
        ? plan.selectedBoss.currentSession
        : null;
    const rewardActivityContext = captureBossRewardActivityContext(
      plannedSession || {
        bossId: plan && plan.selectedBoss ? plan.selectedBoss.id : options.bossId,
      },
      options.rewardActivityItem,
    );

    if (
      toBool(options.requireActiveSession, false)
      && !toBool(options.dryRun, false)
      && plan
      && plan.startPlan
      && plan.startPlan.action === "start-attack"
    ) {
      const checkedAt = new Date().toISOString();
      const snapshot = await loadBossRuntimeSnapshotLite(
        client,
        options.bossId ? Number(options.bossId) : null,
      );
      const summary = snapshot && snapshot.summary ? snapshot.summary : {};
      return {
        selfUserId,
        dryRun: false,
        plan,
        options: {
          requireActiveSession: true,
        },
        startResponse: null,
        initialSnapshot: snapshot,
        cycles: [],
        restore: {
          attempted: 0,
          succeeded: 0,
          failed: 0,
          spentByCurrency: {},
        },
        weaponPurchases: {
          attempted: 0,
          succeeded: 0,
          failed: 0,
        },
        meleeAcceleration: {
          requested: false,
          active: false,
          fastRequests: 0,
          fallbacks: 0,
          fallbackReason: null,
        },
        haltedReason: summary.hasReward || summary.rewardReady || summary.isCompleted
          ? "session_already_finished"
          : summary.stateUnknown
            ? "state_unknown"
            : "no_active_session",
        claim: null,
        finalSnapshot: snapshot,
        elapsedMs: 0,
        timing: {
          startedAt: checkedAt,
          finishedAt: checkedAt,
          elapsedMs: 0,
        },
        weaponDelta: buildBossWeaponDelta(null, null),
      };
    }

    if (toBool(options.dryRun, false)) {
      return {
        selfUserId,
        dryRun: true,
        plan,
      };
    }

    const runnerOptions = {
      delayMs: asNonNegativeInt(options.delayMs, 0) ?? 0,
      continueOnError: toBool(options.continueOnError, true),
      stopOnNoProgress: false,
      maxCycles: 1,
      claimWhenReady: toBool(options.claimWhenReady, true),
      autoRestoreMeleeCooldown: toBool(options.autoRestoreMeleeCooldown, true),
      autoBuyMissingWeapons: toBool(options.autoBuyMissingWeapons, false),
      fastMode: toBool(options.fastMode, true),
      snapshotAfterEachHit: toBool(options.snapshotAfterEachHit, false),
      throttleWeaponRequests: toBool(options.throttleWeaponRequests, false),
      rewardActivityItem: rewardActivityContext.item,
    };
    if (String(options.comboMode || "").trim() && hasExplicitBossHitTypes(options.types)) {
      const meleeCooldowns = plan && plan.startPlan && plan.startPlan.activeSession
        && plan.startPlan.activeSession.session
        ? plan.startPlan.activeSession.session.meleeCooldowns
        : null;
      await assertBossComboAffordable(client, plan.sequence, runnerOptions, meleeCooldowns);
    }
    let result = await executeBossRunnerLoopWithWeaponDelta(client, plan, runnerOptions);

    const runNeedleFinisher = shouldRunBossNeedleFinisher(options, result);
    const runSoloFinisher = shouldRunSoloBossFinisher(options, plan, result);
    if (runNeedleFinisher || runSoloFinisher) {
      let summary = getBossAutomationSummaryFrom(result);
      try {
        let useWeaponFinisher = true;
        if (runNeedleFinisher) {
          const needleFinisher = await executeBossNeedleFinisher(client, {
            bossId: summary && summary.bossId ? Number(summary.bossId) : options.bossId,
            mode: summary && summary.mode ? summary.mode : options.mode,
            comboMode: options.comboMode,
            hitTypes: options.types ?? options.hitTypes,
            finishWithNeedle: true,
          }, {
            initialSnapshot: result.finalSnapshot,
          });
          result = mergeBossComboAndNeedleFinisherResult(result, needleFinisher);
          summary = getBossAutomationSummaryFrom(result);
          useWeaponFinisher = shouldUseWeaponsAfterBossNeedleFinisher(needleFinisher);
          await logEvent("boss.needle_finisher", {
            bossId: summary && summary.bossId
              ? Number(summary.bossId)
              : Number(options.bossId || 0) || null,
            ...summarizeBossNeedleFinisher(needleFinisher),
          });
        }

        if (useWeaponFinisher && shouldRunSoloBossFinisher(options, plan, result)) {
          const finisherPreparationStartedAtMs = Date.now();
          const finisherPlan = await prepareFastSoloBossFinisherPlan(client, options, summary);
          const finisherPreparationElapsedMs = normalizeElapsedMs(
            Date.now() - finisherPreparationStartedAtMs,
          ) ?? 0;
          const finisherResult = await executeBossRunnerLoopWithWeaponDelta(client, finisherPlan, runnerOptions);
          result = mergeSoloBossComboAndFinisherResult(result, finisherResult, {
            preparationElapsedMs: finisherPreparationElapsedMs,
          });
        }
      } catch (error) {
        const reason = getErrorMessage(error);
        const errorResult = {
          attempted: true,
          hits: 0,
          haltedReason: "finisher_error",
          elapsedMs: 0,
          error: reason,
        };
        if (runSoloFinisher) {
          result.soloFinisher = errorResult;
        } else {
          result.needleFinisher = errorResult;
        }
        await logEvent(runSoloFinisher ? "boss.solo_finisher.error" : "boss.needle_finisher.error", {
          bossId: summary && summary.bossId ? Number(summary.bossId) : Number(options.bossId || 0) || null,
          mode: summary && summary.mode ? summary.mode : options.mode || "odin",
          reason,
        });
      }
    }

    let finalSummary = getBossAutomationSummaryFrom(result) || {};
    const completionObservedAfterFinisher = isBossAutomationSummaryFinished(finalSummary)
      || Boolean(
        rewardActivityContext.sessionId
        && finalSummary.stateUnknown !== true
        && finalSummary.hasSession === false,
      );
    if (
      runnerOptions.claimWhenReady
      && !(result.claim && result.claim.ok)
      && completionObservedAfterFinisher
      && !(result.rewardSettlement && result.rewardSettlement.completionObserved)
    ) {
      const observedSummary = {
        ...finalSummary,
        bossId: pickNumeric(finalSummary.bossId, rewardActivityContext.bossId, null),
        sessionId: pickString(finalSummary.sessionId, rewardActivityContext.sessionId, null),
        hasSession: false,
        isCompleted: true,
      };
      const rewardSettlement = await settleBossRewardClaim(
        client,
        observedSummary.bossId,
        result.finalSnapshot,
        {
          claimWhenReady: true,
          completionObserved: true,
          observedSummary,
          forceClaimOnCompletion: false,
          refreshAfterClaim: false,
        },
      );
      result.finalSnapshot = rewardSettlement.snapshot;
      result.claim = rewardSettlement.claim;
      result.rewardSettlement = {
        completionObserved: rewardSettlement.completionObserved,
        pending: rewardSettlement.pending,
        attempts: rewardSettlement.attempts,
        background: null,
      };
      finalSummary = getBossAutomationSummaryFrom(result) || observedSummary;
    }
    if (result.rewardSettlement && result.rewardSettlement.pending) {
      const background = scheduleBossRewardSettlement(
        client,
        pickNumeric(finalSummary.bossId, rewardActivityContext.bossId, null),
        result.finalSnapshot,
        {
          observedSummary: {
            ...finalSummary,
            bossId: pickNumeric(finalSummary.bossId, rewardActivityContext.bossId, null),
            sessionId: pickString(finalSummary.sessionId, rewardActivityContext.sessionId, null),
          },
          item: rewardActivityContext.item,
        },
      );
      result.rewardSettlement.background = background;
    }

    const rewardActivity = await recordBossClaimResultActivity(result, {
      bossId: rewardActivityContext.bossId || options.bossId,
      item: rewardActivityContext.item,
      sessionId: rewardActivityContext.sessionId,
    });

    return {
      selfUserId,
      dryRun: false,
      ...result,
      rewardActivity,
    };
  });
}

function normalizeBossWeaponBatchOptions(options = {}) {
  const weapon = normalizeBossActionType(options.weapon);
  const numeric = typeof options.count === "number"
    || (typeof options.count === "string" && /^\d+$/.test(options.count));
  const count = numeric ? Number(options.count) : null;
  if (MELEE_BOSS_ACTION_KEYS.has(weapon)) {
    if (count !== 1) {
      throw new Error("Melee actions support exactly one hit per request.");
    }
    return { weapon, count };
  }
  if (!BOSS_CONSUMABLE_ACTION_KEYS.has(weapon)) {
    throw new Error(`Unsupported boss action: ${weapon}`);
  }
  if (!BOSS_WEAPON_BATCH_COUNTS.has(count)) {
    throw new Error("Weapon batch count must be one of: 1, 10, 50, 100, 1000.");
  }

  return { weapon, count };
}

function validateManualBossHit({ weapon, count }, summary, before) {
  if (MELEE_BOSS_ACTION_KEYS.has(weapon)) {
    if (isBossMeleeCooldownActiveAt(summary.meleeCooldowns?.[weapon])) {
      throw new Error("Рукопашный удар ещё восстанавливается.");
    }
    return;
  }
  const available = before?.counts?.[weapon];
  if (!Number.isSafeInteger(available)) throw new Error("Не удалось проверить запас оружия. Удар отменён.");
  if (available < count) throw new Error(`Не хватает оружия. В наличии ${available}, нужно ${count}.`);
}

async function useBossWeaponBatch(options = {}, sessionPath) {
  const { weapon, count } = normalizeBossWeaponBatchOptions(options);
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const isMelee = MELEE_BOSS_ACTION_KEYS.has(weapon);
    const [before, initialSnapshot] = await Promise.all([
      isMelee ? null : captureBossWeaponCounts(client),
      loadBossRuntimeSnapshotLite(client, null),
    ]);
    const summary = initialSnapshot.summary;
    validateBossActionTarget(options, summary, true);
    validateManualBossHit({ weapon, count }, summary, before);
    const rewardActivityContext = captureBossRewardActivityContext(summary);
    const item = {
      type: weapon,
      payload: buildBossUseWeaponPayload(weapon, count),
    };
    const response = await client.bosses.useWeapon(item.payload, {
      throttle: false, retryOnRateLimit: false, retryOnAuth: false,
    });
    let [finalSnapshot, after] = await Promise.all([
      loadBossRuntimeSnapshotLite(client, summary.bossId),
      isMelee ? null : captureBossWeaponCounts(client),
    ]);
    const finalSummary = finalSnapshot.summary;
    const changed = Boolean((finalSummary.sessionId && String(finalSummary.sessionId) !== String(summary.sessionId))
      || (finalSummary.bossId && Number(finalSummary.bossId) !== Number(summary.bossId)));
    const hit = buildBossHitOutcome(item, response, initialSnapshot, changed ? null : finalSnapshot);
    if (!changed) finalSnapshot = applyBossMeleeCooldownAfterHit(finalSnapshot, item, hit, initialSnapshot);
    hit.snapshot = finalSnapshot.summary;
    hit.hitIndex = 0;
    const hitHp = pickNumeric(hit.currentHp);
    const completionObserved = !changed && (isBossAutomationSummaryFinished(finalSummary)
      || (hit.ok && hitHp !== null && hitHp <= 0));
    const observedSummary = completionObserved
      ? {
          ...finalSummary,
          sessionId: summary.sessionId,
          bossId: summary.bossId,
          currentHp: hitHp ?? finalSummary.currentHp,
          hasSession: false,
          isCompleted: true,
        }
      : finalSummary;
    const rewardSettlement = await settleBossRewardClaim(
      client,
      finalSummary.bossId || summary.bossId || null,
      finalSnapshot,
      {
        claimWhenReady: !changed && toBool(options.claimWhenReady, true),
        completionObserved,
        observedSummary,
        forceClaimOnCompletion: false,
        refreshAfterClaim: false,
      },
    );
    const backgroundSettlement = rewardSettlement.pending
      ? scheduleBossRewardSettlement(
          client,
          finalSummary.bossId || summary.bossId || null,
          rewardSettlement.snapshot,
          {
            observedSummary,
            item: rewardActivityContext.item,
          },
        )
      : null;
    finalSnapshot = rewardSettlement.snapshot;
    let rewardActivity = null;
    if (rewardSettlement.claim && rewardSettlement.claim.response) {
      rewardActivity = await recordBossAutomationClaimActivity(rewardSettlement.claim.response, {
        claimOk: rewardSettlement.claim.ok,
        bossId: rewardActivityContext.bossId || finalSummary.bossId || summary.bossId || null,
        item: rewardActivityContext.item,
        sessionId: rewardActivityContext.sessionId,
        reason: rewardSettlement.claim.ok
          ? null
          : getGameResponseMessage(rewardSettlement.claim.response),
      });
    }

    return {
      selfUserId,
      dryRun: false,
      weapon,
      count,
      haltedReason: hit.ok ? "batch_complete" : "batch_failed",
      claimWhenReady: toBool(options.claimWhenReady, true),
      claim: rewardSettlement.claim,
      rewardSettlement: {
        completionObserved: rewardSettlement.completionObserved,
        pending: rewardSettlement.pending,
        attempts: rewardSettlement.attempts,
        background: backgroundSettlement,
      },
      initialSnapshot,
      cycles: [{
        cycleIndex: 0,
        hits: [hit],
        preSnapshot: initialSnapshot.summary,
        postSnapshot: finalSnapshot.summary,
      }],
      finalSnapshot,
      rewardActivity,
      weaponDelta: buildBossWeaponDelta(before, after),
    };
  });
}

async function restoreBossMeleeCooldown(options = {}, sessionPath) {
  const weapon = normalizeBossActionType(options.weapon);
  if (!MELEE_BOSS_ACTION_KEYS.has(weapon)) {
    throw new Error(`Cooldown restore is supported only for melee actions: ${weapon}.`);
  }

  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const initialSnapshot = await loadBossRuntimeSnapshotLite(client, null);
    const summary = initialSnapshot && initialSnapshot.summary ? initialSnapshot.summary : {};
    const cooldown = summary.meleeCooldowns && summary.meleeCooldowns[weapon]
      ? summary.meleeCooldowns[weapon]
      : null;

    validateBossActionTarget(options, summary, true);
    if (!isBossMeleeCooldownActiveAt(cooldown)) {
      return {
        selfUserId,
        ok: true,
        restored: false,
        weapon,
        haltedReason: "already_ready",
        message: "Удар уже доступен.",
        spentByCurrency: {},
        spentRubles: 0,
        initialSnapshot,
        finalSnapshot: initialSnapshot,
      };
    }

    const result = await tryRestoreBossMeleeCooldown(client, {
      type: weapon,
      payload: buildBossUseWeaponPayload(weapon, 1),
    }, {
      throttle: false,
    });
    const finalSnapshot = await loadBossRuntimeSnapshotLite(client, summary.bossId || null);
    const spentRubles = Number(result.spentByCurrency && result.spentByCurrency.rubles) > 0
      ? Number(result.spentByCurrency.rubles)
      : result.ok
        ? BOSS_MELEE_RESTORE_PRICE_RUBLES
        : 0;

    return {
      selfUserId,
      ok: result.ok,
      restored: result.ok,
      weapon,
      haltedReason: result.ok ? "restored" : "restore_failed",
      message: result.message,
      spentByCurrency: result.spentByCurrency,
      spentRubles,
      restorePriceRubles: BOSS_MELEE_RESTORE_PRICE_RUBLES,
      selectedAttempt: result.selectedAttempt
        ? {
            ok: result.selectedAttempt.ok,
            status: result.selectedAttempt.status,
            message: result.selectedAttempt.message,
            spent: result.selectedAttempt.spent,
            currency: result.selectedAttempt.currency,
          }
        : null,
      initialSnapshot,
      finalSnapshot,
    };
  });
}

async function loopBoss(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    let plan = await prepareFastActiveBossHitPlan(client, options);
    if (!plan) {
      const catalog = await buildBossCatalog(client);
      plan = prepareBossRunnerHit(catalog, {
        bossId: options.bossId ? Number(options.bossId) : null,
        mode: options.mode || null,
        comboMode: options.comboMode || null,
        preferredModes: options.preferredModes || null,
        openOnly: toBool(options.openOnly, false),
        forceNew: toBool(options.forceNew, false),
        types: options.types || null,
      });
    }

    if (toBool(options.dryRun, false)) {
      return {
        selfUserId,
        dryRun: true,
        plan,
        options: {
          delayMs: asNonNegativeInt(options.delayMs, 0) ?? 0,
          maxCycles: asPositiveInt(options.maxCycles, 1) ?? 1,
          claimWhenReady: toBool(options.claimWhenReady, true),
          autoRestoreMeleeCooldown: toBool(options.autoRestoreMeleeCooldown, true),
          autoBuyMissingWeapons: toBool(options.autoBuyMissingWeapons, false),
        },
      };
    }

    const result = await executeBossRunnerLoopWithWeaponDelta(client, plan, {
      delayMs: asNonNegativeInt(options.delayMs, 0) ?? 0,
      continueOnError: toBool(options.continueOnError, true),
      stopOnNoProgress: toBool(options.stopOnNoProgress, true),
      maxCycles: asPositiveInt(options.maxCycles, 1) ?? 1,
      claimWhenReady: toBool(options.claimWhenReady, true),
      autoRestoreMeleeCooldown: toBool(options.autoRestoreMeleeCooldown, true),
      autoBuyMissingWeapons: toBool(options.autoBuyMissingWeapons, false),
      fastMode: toBool(options.fastMode, true),
      snapshotAfterEachHit: toBool(options.snapshotAfterEachHit, false),
      throttleWeaponRequests: toBool(options.throttleWeaponRequests, false),
    });

    return {
      selfUserId,
      dryRun: false,
      ...result,
    };
  });
}

async function getBossState(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    assertBossAccount(selfUserId, options.expectedAccountId);
    const bossId = asPositiveInt(options.bossId, null);
    const fast = toBool(options.fast, false);
    const snapshot = fast
      ? await loadBossRuntimeSnapshotLite(client, bossId)
      : await loadBossRuntimeSnapshot(client, bossId);

    return {
      selfUserId,
      bossId,
      fast,
      snapshot,
      automation: await getBossAutomationState(sessionPath, selfUserId),
    };
  });
}

async function takeDamageSnapshot(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const snapshot = await createDamageSnapshot(client, {
      kind: options.kind,
      limit: asPositiveInt(options.limit, null),
      selfUserId,
    });
    const storage = await saveDamageSnapshot(snapshot);

    return {
      selfUserId,
      snapshotKind: snapshot.snapshotKind,
      generatedAt: snapshot.generatedAt,
      dayKey: snapshot.dayKey,
      timeKey: snapshot.timeKey,
      timeZoneOffset: snapshot.timeZoneOffset,
      reset: snapshot.reset,
      request: snapshot.request,
      summary: snapshot.summary,
      storage,
    };
  });
}

function buildDamageHistoryRuntimeView() {
  return {
    enabled: damageHistoryRuntime.initialized,
    intervalMs: DAMAGE_HISTORY_CAPTURE_INTERVAL_MS,
    intervalMinutes: DAMAGE_HISTORY_CAPTURE_INTERVAL_MS / 60_000,
    running: damageHistoryRuntime.running,
    tickCount: damageHistoryRuntime.tickCount,
    lastStartedAt: damageHistoryRuntime.lastStartedAt,
    lastCapturedAt: damageHistoryRuntime.lastCapturedAt,
    lastError: damageHistoryRuntime.lastError,
  };
}

async function runDamageHistoryTick(options = {}, sessionPath) {
  if (damageHistoryRuntime.running) {
    return {
      skipped: true,
      reason: "capture_in_progress",
      history: buildDamageHistoryRuntimeView(),
    };
  }

  damageHistoryRuntime.running = true;
  damageHistoryRuntime.lastStartedAt = new Date().toISOString();
  try {
    const capture = await takeDamageSnapshot({
      kind: options.kind || "hourly",
      limit: options.limit,
    }, sessionPath);
    damageHistoryRuntime.tickCount += 1;
    damageHistoryRuntime.lastCapturedAt = capture.generatedAt;
    damageHistoryRuntime.lastError = null;
    return {
      ...capture,
      history: buildDamageHistoryRuntimeView(),
    };
  } catch (error) {
    damageHistoryRuntime.lastError = error && error.message ? error.message : String(error);
    throw error;
  } finally {
    damageHistoryRuntime.running = false;
  }
}

async function initializeDamageHistory(sessionPath) {
  void sessionPath;
  // Personal history is recorded at confirmed API responses; no global top polling.
  return { enabled: true, source: "personal_boss_history", running: false };
}

async function getPersonalBossHistory(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ selfUserId }) => {
    const catalog = await loadFallbackCatalog();
    const compact = options.view === "damage";
    const report = await readBossHistory(selfUserId, { ...options, ...(compact ? { boss: "" } : {}), bossCatalog: catalog });
    const names = new Map((catalog?.bosses || []).map((boss) => [Number(boss.id), boss.title]));
    for (const item of [...report.bosses, ...report.availableBosses, ...report.fights, ...report.timeline]) {
      if (!item.title) item.title = names.get(Number(item.bossId)) || null;
    }
    if (compact) {
      // The damage UI needs the aggregate series and individual fights only.
      const { bosses, availableBosses, timeline, ...damage } = report;
      return damage;
    }
    return report;
  });
}

async function getDamageIntel(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const intel = await createDamageIntel(client, {
      kind: options.kind || "manual",
      limit: asPositiveInt(options.limit, null),
      top: asPositiveInt(options.top, null),
      selfUserId,
    });
    const storage = await saveDamageSnapshot(intel.snapshot);
    damageHistoryRuntime.lastCapturedAt = intel.snapshot.generatedAt;
    damageHistoryRuntime.lastError = null;

    return {
      captured: {
        snapshotKind: intel.snapshot.snapshotKind,
        generatedAt: intel.snapshot.generatedAt,
        dayKey: intel.snapshot.dayKey,
        timeKey: intel.snapshot.timeKey,
        timeZoneOffset: intel.snapshot.timeZoneOffset,
        request: intel.snapshot.request,
        summary: intel.snapshot.summary,
        storage,
      },
      reports: intel.reports,
      history: buildDamageHistoryRuntimeView(),
    };
  });
}

async function getDamageReport(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    return createDamageReport(client, {
      period: options.period,
      dayKey: options.dayKey || options.date || null,
      useLive: options.useLive,
      limit: asPositiveInt(options.limit, null),
      top: asPositiveInt(options.top, null),
      selfUserId,
    });
  });
}

async function getBusinessStatus(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client }) => {
    const response = await client.business.all();
    return response.data;
  });
}

async function collectBusinessProfit(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const { response } = await collectBusinessProfitAfterZarubaCheck(client, { throttle: false });
    return response.data;
  });
}

const businessUpgradeLocks = new Set();

async function upgradeBusinessWithClient(client, options = {}) {
  const prisonId = Number(options.prisonId);
  const businessId = Number(options.businessId);
  if (![prisonId, businessId].every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("Укажите тюрьму и бизнес из каталога.");
  }
  // Manual purchases must not wait behind background automation polling.
  const requestOptions = { throttle: false };
  const response = await client.business.all(requestOptions);
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(getGameResponseMessage(response) || "Не удалось загрузить бизнесы.");
  }
  const business = normalizeBusinessDashboard(response);
  const item = business.items.find((entry) => entry.prisonId === prisonId && entry.businessId === businessId);
  if (!item) throw new Error("Бизнес не найден в выбранной тюрьме.");
  if (!item.canUpgrade) throw new Error(item.maxed ? "Бизнес уже выкуплен до максимума." : "Выкуп этого бизнеса недоступен.");
  const plan = { prisonId, businessId, level: item.level, newLevel: item.level + 1, cost: item.upgradeCost, currency: "cigarettes" };
  if (toBool(options.dryRun, false)) return { dryRun: true, plan, business };
  if (options.expectedLevel == null || options.expectedCost == null
    || Number(options.expectedLevel) !== item.level || Number(options.expectedCost) !== item.upgradeCost) {
    throw new Error("Уровень или цена бизнеса изменились. Обновите тюрьмы и повторите выкуп.");
  }
  const upgraded = await client.business.upgrade(businessId, prisonId, requestOptions);
  if (!isSuccessfulGameResponse(upgraded) || upgraded.data?.success !== true) {
    throw new Error(getGameResponseMessage(upgraded) || "Игра отклонила выкуп бизнеса.");
  }
  const result = { success: true, plan, business: null, refreshError: null };
  const newLevel = Number(upgraded.data.newLevel);
  if (Number.isSafeInteger(newLevel) && newLevel === plan.newLevel) {
    // The game's receipt is authoritative: no second catalogue request is needed.
    const root = getGamePayload(response);
    const playerBusinesses = (root.playerBusinesses || []).filter((owned) =>
      Number(owned.prisonId) !== prisonId || Number(owned.businessId) !== businessId);
    playerBusinesses.push({ prisonId, businessId, level: newLevel });
    result.business = normalizeBusinessDashboard({ ...root, playerBusinesses });
    return result;
  }
  try {
    const refreshed = await client.business.all(requestOptions);
    if (!isSuccessfulGameResponse(refreshed)) throw new Error("Не удалось обновить бизнесы.");
    result.business = normalizeBusinessDashboard(refreshed);
  } catch (error) {
    // A failed refresh must never turn a completed purchase into a retryable failure.
    result.refreshError = "Бизнес выкуплен. Обновите тюрьмы, чтобы увидеть новый уровень и доход.";
  }
  return result;
}

async function upgradeBusiness(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId, sessionPath: activePath }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const key = selfUserId || activePath;
    if (businessUpgradeLocks.has(key)) throw new Error("Дождитесь завершения текущего выкупа бизнеса.");
    businessUpgradeLocks.add(key);
    try {
      return await upgradeBusinessWithClient(client, options);
    } finally {
      businessUpgradeLocks.delete(key);
    }
  });
}

async function readMiscAutomationState(options = {}) {
  const statePath = options.statePath || miscAutomationRuntime.statePath || MISC_AUTOMATION_LATEST_PATH;
  try {
    const body = await fs.readFile(statePath, "utf8");
    return normalizeMiscAutomationState(JSON.parse(body));
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return normalizeMiscAutomationState({});
    }
    throw error;
  }
}

async function saveMiscAutomationState(value) {
  const state = normalizeMiscAutomationState({
    ...value,
    updatedAt: new Date().toISOString(),
  });
  const statePath = miscAutomationRuntime.statePath || MISC_AUTOMATION_LATEST_PATH;
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  miscAutomationRuntime.state = state;
  return state;
}

function buildMiscAutomationView(value) {
  const state = normalizeMiscAutomationState(value || miscAutomationRuntime.state || {});
  return {
    ...state,
    accountId: miscAutomationRuntime.accountId,
    serverRunning: miscAutomationRuntime.running,
    tickCount: miscAutomationRuntime.tickCount,
  };
}

function clearMiscAutomationTimer() {
  if (miscAutomationRuntime.timerId) {
    clearInterval(miscAutomationRuntime.timerId);
  }
  miscAutomationRuntime.timerId = null;
}

function applyMiscAutomationTimer(state) {
  clearMiscAutomationTimer();
  if (!state || !state.enabled) {
    return;
  }
  miscAutomationRuntime.timerId = setInterval(() => {
    void runMiscAutomationTick({ reason: "interval" }, miscAutomationRuntime.sessionPath);
  }, Math.max(30, Number(state.intervalSec) || 60) * 1000);
}

async function ensureMiscAutomationLoaded(sessionPath) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  if (
    miscAutomationRuntime.initialized
    && miscAutomationRuntime.state
    && miscAutomationRuntime.accountId === context.accountId
  ) {
    return miscAutomationRuntime.state;
  }
  clearMiscAutomationTimer();
  const statePath = getAccountArtifactPath(context.accountId, "misc-automation-latest.json");
  const state = await readMiscAutomationState({ statePath });
  miscAutomationRuntime.accountId = context.accountId;
  miscAutomationRuntime.statePath = statePath;
  miscAutomationRuntime.sessionPath = context.sessionPath;
  miscAutomationRuntime.state = state;
  miscAutomationRuntime.initialized = true;
  applyMiscAutomationTimer(state);
  return state;
}

function runMiscAutomationSerialized(operation) {
  const run = miscAutomationSerializedOperation.catch(() => undefined).then(operation);
  miscAutomationSerializedOperation = run.catch(() => undefined);
  return run;
}

async function loadLowestAuthorityTargets(client, selfUserId, options = {}) {
  const accountId = String(selfUserId);
  const now = Date.now();
  if (!options.force && lowestAuthorityTargetsCache.accountId === accountId
    && lowestAuthorityTargetsCache.items.length && now - lowestAuthorityTargetsCache.loadedAt < 15 * 60_000) {
    return lowestAuthorityTargetsCache.items;
  }
  // Tasks used to scan only the first 30 pages, thereby missing the actual
  // low-authority friends. Share the same pagination as manual actions.
  const items = await loadFriendAuthorityProfiles(client, selfUserId, { update() {} });
  if (!items.length) {
    const ids = await loadFriendIds(client);
    for (const id of ids) if (id !== accountId) items.push({ userId: id, nickname: null, authority: 0 });
  }
  items.sort((a, b) => a.authority - b.authority);
  lowestAuthorityTargetsCache = { accountId, loadedAt: now, items };
  return items;
}

async function performMonthlyInteraction(client, selfUserId, type, requestedCount) {
  return runFriendsActionSerialized(() => performTaskInteraction(client, selfUserId, type, requestedCount));
}

async function performTaskInteraction(client, selfUserId, type, requestedCount) {
  const progress = await readInteractionProgress(getMoscowDateKey(), selfUserId);
  const targets = await loadFriendAuthorityProfiles(client, selfUserId, { update() {} }, {
    type, progress, max: Math.max(requestedCount * 8, 20),
  });
  targets.sort((a, b) => HIGHEST_AUTHORITY_INTERACTION_TYPES.has(type) ? b.authority - a.authority : a.authority - b.authority);
  const successes = [];
  const failures = [];
  const repeatable = !ONE_PER_DAY_INTERACTION_TYPES.has(type);
  const eligibleTargets = repeatable
    ? targets
    : targets.filter((target) => !hasCompletedInteraction(progress, type, target.userId));
  const maxAttempts = repeatable
    ? Math.max(requestedCount * 8, 20)
    : Math.min(eligibleTargets.length, Math.max(requestedCount * 8, 20));
  let progressChanged = false;

  for (let attempt = 0; attempt < maxAttempts && eligibleTargets.length > 0; attempt += 1) {
    if (successes.length >= requestedCount) {
      break;
    }
    const target = eligibleTargets[attempt % eligibleTargets.length];
    const response = await client.interactions.perform({
      fromUserId: selfUserId,
      toUserId: target.userId,
      type,
    });
    const payload = getGamePayload(response) || {};
    const item = {
      userId: String(target.userId),
      nickname: target.nickname || null,
      authority: Number(target.authority) || 0,
      status: response.status,
      message: payload.message || payload.error || null,
    };
    if (isInteractionResponseSuccessful(response)) {
      successes.push(item);
      if (!repeatable) {
        progressChanged = markCompletedInteraction(progress, type, target.userId) || progressChanged;
      }
    } else {
      failures.push(item);
      if (isUnconfirmedInteraction(response) || [401, 403, 429].includes(response?.status) || response?.status >= 500
        || /недостаточно|не хватает|not enough|insufficient/i.test(item.message)) break;
      if (!repeatable && isAlreadyPerformedInteractionResponse(response)) {
        progressChanged = markCompletedInteraction(progress, type, target.userId) || progressChanged;
      }
    }
  }

  if (progressChanged) {
    await saveInteractionProgress(progress, selfUserId);
  }

  return {
    type,
    requestedCount,
    eligibleTargets: eligibleTargets.length,
    successes,
    failures,
  };
}

function findDuplicateStash(collectionResponse) {
  const payload = getGamePayload(collectionResponse) || {};
  const progress = payload.playerProgress && payload.playerProgress.data
    ? payload.playerProgress.data
    : {};
  let best = null;
  let bestSurplus = -1;
  for (const zone of Array.isArray(payload.collections) ? payload.collections : []) {
    const prisonId = Number(zone.prisonid) || 0;
    for (const collection of Array.isArray(zone.collections) ? zone.collections : []) {
      const collectionId = Number(collection.id) || 0;
      const counts = progress[String(prisonId)]?.[String(collectionId)]?.items || {};
      const keep = Math.max(1, Math.min(...(collection.items || []).map(item => Number(counts[item.id]) || 0)));
      for (const item of collection.items || []) {
        const count = Number(counts[String(item.id)] || 0);
        const surplus = count - keep;
        if (!Number.isSafeInteger(count) || count <= 1 || ![prisonId, collectionId, Number(item.id)].every(n => Number.isSafeInteger(n) && n > 0)
          || surplus < bestSurplus || (surplus === bestSurplus && best && best.count >= count)) {
          continue;
        }
        bestSurplus = surplus;
        best = {
          prisonId,
          collectionId,
          itemId: Number(item.id),
          count,
          collectionName: collection.name || null,
        };
      }
    }
  }
  return best;
}

const stashTransfers = new Set();
async function sendDuplicateStashes(client, selfUserId, requestedCount, recipientId = null) {
  if (recipientId && String(recipientId) === String(selfUserId)) {
    return { requestedCount, successes: [], failures: [], reason: "stash_recipient_is_self" };
  }
  const accountId = String(selfUserId);
  if (stashTransfers.has(accountId) || (miscVparitRuntime.running && miscVparitRuntime.accountId === accountId)) {
    return { requestedCount, successes: [], failures: [], reason: "stash_busy" };
  }
  stashTransfers.add(accountId);
  try {
    return await giveStashDuplicates(client, selfUserId, requestedCount, recipientId);
  } finally {
    stashTransfers.delete(accountId);
    invalidateMiscDashboardCache();
  }
}

async function giveStashDuplicates(client, selfUserId, requestedCount, recipientId) {
  const targets = recipientId
    ? Array.from({ length: requestedCount }, () => ({ userId: recipientId }))
    : await loadLowestAuthorityTargets(client, selfUserId);
  const successes = [];
  const failures = [];
  let reason = targets.length > 0 ? null : "no_available_targets";
  const maxAttempts = Math.min(targets.length, Math.max(requestedCount * 8, 20));
  for (const target of targets.slice(0, maxAttempts)) {
    if (successes.length >= requestedCount) break;
    const collectionResponse = await client.collection.full(selfUserId, { throttle: false }).catch(() => null);
    if (!isSuccessfulGameResponse(collectionResponse)) {
      reason = "stash_inventory_unavailable";
      break;
    }
    const stash = findDuplicateStash(collectionResponse);
    if (!stash) {
      reason = "no_duplicate_stashes";
      break;
    }
    let response;
    try {
      response = await client.collection.give({
        fromUserId: selfUserId,
        toUserId: target.userId,
        prisonId: stash.prisonId,
        collectionId: stash.collectionId,
        itemId: stash.itemId,
      });
    } catch {
      reason = "stash_give_unconfirmed";
      break;
    }
    const payload = getGamePayload(response) || {};
    const row = {
      ...stash,
      toUserId: String(target.userId),
      nickname: target.nickname || null,
      authority: Number(target.authority) || 0,
      status: response.status,
      message: payload.message || payload.error || null,
    };
    if (isSuccessfulGameResponse(response) && payload.success !== false) {
      successes.push(row);
    } else {
      failures.push(row);
      reason = "stash_give_failed";
      if (recipientId || [401, 403, 429].includes(response.status) || response.status >= 500) break;
    }
  }
  if (successes.length >= requestedCount) reason = null;
  return { requestedCount, successes, failures, reason };
}

async function runStashAction(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    if (options.action === "wish") {
      if (stashTransfers.has(selfUserId) || (miscVparitRuntime.running && miscVparitRuntime.accountId === selfUserId)) {
        throw new Error("Сначала дождитесь окончания операции с нычками.");
      }
      stashTransfers.add(selfUserId);
      try {
        return await changeStashWish(client, selfUserId, options);
      } finally {
        stashTransfers.delete(selfUserId);
        invalidateMiscDashboardCache();
      }
    }
    if (options.action !== "send") throw new Error("Неизвестное действие с нычками.");
    checkTransfer(selfUserId, options);
    if (options.dryRun === true) {
      const view = inspectStashes(await client.collection.full(selfUserId));
      return { dryRun: true, available: Math.min(options.count, view.duplicates) };
    }
    const result = await sendDuplicateStashes(client, selfUserId, options.count, options.recipientId);
    return { sent: result.successes.length, requested: options.count, reason: result.reason, message: result.failures[0]?.message };
  });
}

async function runMonthlyEnergyAction(client, day) {
  const initPayload = getGamePayload(await client.players.init()) || {};
  const energy = Number(initPayload.energy) || 0;
  if (energy <= 0) {
    return { type: "wait", reason: "not_enough_energy", energy };
  }

  if (day.action === "PrisonRun" || day.action === "PrisonEarnAuthority") {
    const prisonId = Number(day.context?.prisonId) || Number(day.authorityPrisonId) || 1;
    const response = await client.players.prisonWork(prisonId, { isDay: true });
    return {
      type: "prison_work",
      prisonId,
      ok: isSuccessfulGameResponse(response),
      status: response.status,
      data: getGamePayload(response),
    };
  }

  const masterId = day.context && day.context.masterId ? Number(day.context.masterId) : 1;
  const entry = normalizeMasterEnterResponse(await client.masters.enter(masterId), { id: masterId });
  if (!entry.available || entry.missingItems.length > 0 || !entry.canStartTraining) {
    return {
      type: "wait",
      reason: !entry.available ? "master_locked" : entry.missingItems.length > 0 ? "master_items_required" : "training_unavailable",
      masterId,
    };
  }
  const response = await client.masters.work(masterId);
  return {
    type: "master_work",
    masterId,
    ok: isSuccessfulGameResponse(response),
    status: response.status,
    data: getGamePayload(response),
  };
}

function buildMonthlyPrisonQueueItem(monthly, day) {
  if (!day || !["PrisonRun", "MasterSession"].includes(day.action)) {
    return null;
  }
  const targetType = day.action === "MasterSession" ? "master" : "prison";
  const prisonId = Number(day.context && day.context[targetType === "master" ? "masterId" : "prisonId"]) || 1;
  const remaining = Math.max(1, Number(day.target || 0) - Number(day.progress || 0));
  const identity = [monthly && monthly.year, monthly && monthly.month, day.dayId]
    .map((value) => String(value ?? "unknown"))
    .join("-");
  return {
    queueItemId: `monthly-${targetType}-${identity}`,
    targetType,
    targetId: prisonId,
    isDay: true,
    goalType: "runs",
    runTarget: remaining,
    completedRuns: 0,
    repeatCount: remaining,
    origin: "monthly",
    priority: 50,
    taskLabel: day.title || `Делюга · тюрьма #${prisonId}`,
  };
}

async function enqueueMonthlyPrisonRun(monthly, day, sessionPath) {
  const item = buildMonthlyPrisonQueueItem(monthly, day);
  if (!item) {
    return null;
  }
  const current = await getPrisonAutomationState(sessionPath);
  const duplicate = (current.queue || []).find((entry) => entry.queueItemId === item.queueItemId);
  if (duplicate) {
    return {
      type: "wait",
      reason: "prison_already_queued",
      queueItemId: duplicate.queueItemId,
      prisonId: duplicate.targetId,
    };
  }
  const saved = await updatePrisonAutomation({
    expectedAccountId: current.accountId,
    queue: queue => queue.some(entry => entry.queueItemId === item.queueItemId) ? queue : [...queue, item],
  }, sessionPath);
  return {
    type: "prison_queued",
    queued: true,
    queueItemId: item.queueItemId,
    prisonId: item.targetId,
    runs: item.runTarget,
    automationEnabled: saved.enabled,
  };
}

function getMonthlyQueueProgress(item, response) {
  const payload = getGamePayload(response);
  if (!isSuccessfulGameResponse(response) || !payload?.global || !payload?.user
    || typeof payload.active !== "boolean" || !Number.isInteger(payload.user.activeDayId)
    || !Array.isArray(payload.global.days) || !payload.user.days) return { checked: false };
  const monthly = normalizeMonthlyDashboard(response);
  const day = monthly.today;
  const expected = buildMonthlyPrisonQueueItem(monthly, day);
  if (!monthly.active || !day || day.completed || expected?.queueItemId !== item.queueItemId) {
    return { checked: true, finished: true };
  }
  return { checked: true, finished: false, remaining: Math.max(0, Number(day.target || 0) - Number(day.progress || 0)) };
}

async function executeMonthlyCheapAction(client, selfUserId, monthly, sessionPath, options = {}) {
  const policy = normalizeMonthlyPolicy(options);
  const today = applyMonthlyTargets(monthly.today, policy);
  if (!monthly.active || monthly.dayConflict || today?.expired) {
    return { type: "wait", reason: "no_active_day" };
  }
  if (!today || today.completed) {
    return { type: "wait", reason: today ? "already_completed" : "no_active_day" };
  }
  const rule = classifyMonthlyDay(today);
  if (!monthlyTaskEnabled(today.action, policy)) {
    return { type: "wait", reason: "task_category_disabled", action: today.action };
  }
  if (!rule.automatic) {
    return { type: "manual_required", reason: rule.cost, action: today.action, note: rule.note };
  }
  const remaining = Math.max(1, Number(today.target || 0) - Number(today.progress || 0));

  if (today.action === "PrisonRun" || (today.action === "MasterSession" && policy.queueMasterSessions)) {
    return enqueueMonthlyPrisonRun(monthly, today, sessionPath);
  }
  if (today.action === "MasterSession") {
    const item = buildMonthlyPrisonQueueItem(monthly, today);
    const current = await getPrisonAutomationState(sessionPath);
    if (current.queue.some((entry) => entry.queueItemId === item.queueItemId)) {
      return { type: "wait", reason: "master_already_queued", queueItemId: item.queueItemId };
    }
  }

  if (today.action === "PrisonEarnAuthority") {
    const business = normalizeBusinessDashboard(await client.business.all());
    const profitPlan = getMonthlyPrisonProfitPlan(today, business);
    if (profitPlan) {
      if (!profitPlan.canCollect) {
        return {
          type: "wait",
          reason: "business_profit_not_ready",
          profitRespect: profitPlan.profitRespect,
          collectAvailableAt: profitPlan.collectAvailableAt,
        };
      }
      const profitGate = await getZarubaProfitCollectionGate(client);
      if (!profitGate.canCollect) {
        return {
          type: "wait",
          reason: profitGate.reason,
          profitRespect: profitPlan.profitRespect,
          zaruba: profitGate,
        };
      }
      const response = await requestBusinessProfitCollection(client);
      return {
        type: "business_profit",
        ok: isSuccessfulGameResponse(response),
        profitRespect: profitPlan.profitRespect,
        data: getGamePayload(response),
      };
    }
  }

  if (rule.interactionType) {
    return {
      type: "interaction",
      action: today.action,
      result: await performMonthlyInteraction(client, selfUserId, rule.interactionType, Math.min(5, remaining)),
    };
  }
  if (today.action === "UseHomieHeat") {
    const result = await collectPodogrevForActiveZaruba(client, selfUserId);
    return result.executed
      ? { type: "podogrev", ok: result.ok, data: result }
      : { type: "wait", reason: result.reason, data: result };
  }
  if (today.action === "SendStashToPlayer") {
    return {
      type: "send_stash",
      result: await sendDuplicateStashes(client, selfUserId, Math.min(3, remaining), policy.stashRecipientId),
    };
  }
  if (today.action === "KillBoss") {
    const target = today.context?.bossId;
    const issue = bossQuestIssue(await loadFallbackCatalog(), target, { mode: "odin" });
    if (issue) {
      return { type: "manual_required", reason: "boss_unavailable", action: today.action, dayId: today.dayId, note: issue };
    }
    const bossId = Number(target);
    const bossAutomation = await ensureBossAutomationLoaded(sessionPath, selfUserId);
    const alreadyQueued = (bossAutomation.queue || []).some((item) => Number(item.bossId) === bossId);
    if (!alreadyQueued) {
      const queueMutation = await applyAndSaveBossAutomationQueueOperations([{
        type: "append",
        item: { bossId, mode: "odin", label: `Ежедневка · босс #${bossId}` },
      }], sessionPath, selfUserId);
      const saved = queueMutation.saved;
      if (shouldRunBossAutomationQueue(saved)) {
        scheduleBossAutomationImmediateTick("monthly_quest");
      }
      return { type: "boss_queued", bossId, automationEnabled: saved.enabled };
    }
    return { type: "wait", reason: "boss_already_queued", bossId };
  }
  if (today.action === "ScamGambler") {
    if (getMiniGameAutomationRuntime("katala").running || miniGameSerializedOperations.has("katala")) {
      return { type: "wait", reason: "katala_automation_running" };
    }
    return runMiniGameSerialized("katala", async () => {
      const result = await playKatalaQuestHand(client, { action: "katala-auto" });
      if (!result.executed) return { type: "wait", reason: result.reason };
      return { type: result.type, ok: result.ok, stage: result.stage, data: result.response };
    });
  }
  return runMonthlyEnergyAction(client, today);
}

function millisecondsUntilNextGameDay(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(21, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.getTime() - now.getTime();
}

function collectMonthlyEnergyRequirements(monthlyResponse, policy = normalizeMonthlyPolicy()) {
  const payload = getGamePayload(monthlyResponse) || {};
  const days = payload.global && Array.isArray(payload.global.days) ? payload.global.days : [];
  const masterIds = new Set();
  const prisonIds = new Set();

  const activeDayId = Number(payload.today?.dayId || payload.user?.activeDayId);
  for (const rawDay of days) {
    const status = payload.user?.days?.[rawDay.dayId];
    if (Number(rawDay.dayId) < activeDayId || status?.completed || status?.expired
      || (Number(rawDay.dayId) === activeDayId && payload.today?.completed)
      || !monthlyTaskEnabled(rawDay.action, policy)) continue;
    const day = applyMonthlyTargets(rawDay, policy);
    if (day.action === "MasterSession") {
      masterIds.add(Number(day.context && day.context.masterId) || 1);
    }
    if (day.action === "MasterEarnIntellect") {
      masterIds.add(Number(day.context?.masterId) || policy.intellectMasterId);
    }
    if (day.action === "PrisonRun") {
      prisonIds.add(Number(day.context && day.context.prisonId) || 1);
    }
    if (day.action === "PrisonEarnAuthority") {
      // Keep the estimate aligned with runMonthlyEnergyAction().
      prisonIds.add(Number(day.context?.prisonId) || policy.authorityPrisonId);
    }
  }

  return {
    masterIds: [...masterIds].filter((id) => Number.isFinite(id) && id > 0).sort((left, right) => left - right),
    prisonIds: [...prisonIds].filter((id) => Number.isFinite(id) && id > 0).sort((left, right) => left - right),
  };
}

async function loadMonthlyEnergySources(client, requirements, accountId) {
  const key = JSON.stringify({ accountId, requirements });
  const now = Date.now();
  if (
    monthlyEnergySourcesCache.key === key
    && now - monthlyEnergySourcesCache.loadedAt < MONTHLY_ENERGY_SOURCES_CACHE_TTL_MS
  ) {
    return monthlyEnergySourcesCache.sources;
  }

  const readOptions = { throttle: false };
  const needMasters = requirements.masterIds.length > 0;
  const needPrisons = requirements.prisonIds.length > 0;
  const [mastersResponse, prisonsResponse] = await Promise.all([
    needMasters ? client.masters.all(readOptions) : Promise.resolve(null),
    needPrisons ? client.prisons.all(readOptions) : Promise.resolve(null),
  ]);
  const mastersPayload = getGamePayload(mastersResponse) || {};
  const prisonsPayload = getGamePayload(prisonsResponse) || {};
  const mastersById = new Map((Array.isArray(mastersPayload.masters) ? mastersPayload.masters : [])
    .map((master) => [Number(master.id), master]));
  const prisonsById = new Map((Array.isArray(prisonsPayload.prisons) ? prisonsPayload.prisons : [])
    .map((prison) => [Number(prison.id), prison]));

  const [masterEntries, prisonEntries] = await Promise.all([
    Promise.all(requirements.masterIds.map(async (masterId) => {
      const master = mastersById.get(masterId) || { id: masterId };
      const response = await client.masters.enter(masterId, readOptions);
      return [String(masterId), normalizeMasterEnterResponse(response, master)];
    })),
    Promise.all(requirements.prisonIds.map(async (prisonId) => {
      const detail = await loadPrisonDetail(client, prisonId, readOptions);
      return [String(prisonId), {
        ...detail.view,
        name: prisonsById.get(prisonId)?.name || `Тюрьма #${prisonId}`,
      }];
    })),
  ]);

  const sources = {
    masters: Object.fromEntries(masterEntries),
    prisons: Object.fromEntries(prisonEntries),
  };
  monthlyEnergySourcesCache = { loadedAt: now, key, sources };
  return sources;
}

function runMonthlyOperation(operation, options, sessionPath) {
  return runMiscAutomationSerialized(() => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    try {
      return await operation(client, options);
    } finally {
      invalidateMiscDashboardCache();
    }
  }));
}

function buyMonthlyDay(options = {}, sessionPath) {
  return runMonthlyOperation(purchaseMonthlyDay, options, sessionPath);
}

function claimMonthlyTier(options = {}, sessionPath) {
  return runMonthlyOperation(claimMonthlyReward, options, sessionPath);
}

async function runMiscAutomationTick(options = {}, sessionPath) {
  return runMiscAutomationSerialized(async () => {
    const state = await ensureMiscAutomationLoaded(sessionPath);
    const accountId = miscAutomationRuntime.accountId;
    checkGameAccount(accountId, options.expectedAccountId);
    if (!state.enabled && !options.force) {
      return { ok: true, skipped: true, reason: "disabled", automation: buildMiscAutomationView(state) };
    }
    if (miscAutomationRuntime.running) {
      return { ok: true, skipped: true, reason: "already_running", automation: buildMiscAutomationView(state) };
    }
    miscAutomationRuntime.running = true;
    miscAutomationRuntime.tickCount += 1;
    try {
      const result = await withContext(sessionPath, async ({ client, selfUserId }) => {
        checkGameAccount(selfUserId, accountId);
        const readCalendar = async () => {
          const response = await client.get("/api/monthly/state");
          if (!isSuccessfulGameResponse(response) || typeof getGamePayload(response)?.active !== "boolean") {
            throw new Error("Игра не вернула состояние Делюг.");
          }
          const monthly = normalizeMonthlyDashboard(response, state);
          if (monthly.dayConflict) throw new Error("Игра обновляет день. Повторите проверку позже.");
          return monthly;
        };
        let monthly = await readCalendar();
        const claims = [];
        for (const tier of state.claimRewards && monthly.active ? monthly.claimableTiers : []) {
          const response = await client.post("/api/monthly/claim", {
            json: { Tier: tier }, retryOnAuth: false, retryOnRateLimit: false,
          });
          claims.push({ tier, ok: isSuccessfulGameResponse(response), data: getGamePayload(response) });
        }
        if (claims.length > 0) {
          monthly = await readCalendar();
        }
        const action = await executeMonthlyCheapAction(client, selfUserId, monthly, sessionPath, state);
        return { monthly, claims, action };
      });
      checkGameAccount(miscAutomationRuntime.accountId, accountId);
      state.lastCheckAt = new Date().toISOString();
      state.lastAction = result.action;
      state.lastError = null;
      const saved = await saveMiscAutomationState(state);
      return { ok: true, skipped: false, ...result, automation: buildMiscAutomationView(saved) };
    } catch (error) {
      checkGameAccount(miscAutomationRuntime.accountId, accountId);
      state.lastCheckAt = new Date().toISOString();
      state.lastError = error && error.message ? error.message : String(error);
      await saveMiscAutomationState(state);
      return { ok: false, error: state.lastError, automation: buildMiscAutomationView(state) };
    } finally {
      miscAutomationRuntime.running = false;
      miscDashboardCache.delete("deals");
      miscDashboardCache.delete("all");
      miscDashboardInflight.delete("deals");
      miscDashboardInflight.delete("all");
    }
  });
}

async function initializeMiscAutomation(sessionPath) {
  const state = await ensureMiscAutomationLoaded(sessionPath);
  if (state.enabled) {
    setTimeout(() => void runMiscAutomationTick({ reason: "initialize" }, sessionPath), 0);
  }
  const fartovyAutoSpin = await loadFartovyAutoSpinSettings(sessionPath);
  if (fartovyAutoSpin.enabled) {
    setTimeout(() => {
      void withContext(sessionPath, async ({ client }) => {
        await ensureFartovyAutoSpinRunning(client, fartovyAutoSpin);
      }).catch((error) => {
        logEvent("misc.fartovy.autospin_start_error", { error });
      });
    }, 0);
  }
  if (!fartovyAutoSpinSupervisorTimerId) {
    fartovyAutoSpinSupervisorTimerId = setInterval(() => {
      void runFartovyAutoSpinSupervisor(sessionPath);
    }, FARTOVY_AUTOSPIN_SUPERVISOR_INTERVAL_MS);
    fartovyAutoSpinSupervisorTimerId.unref?.();
  }
  return buildMiscAutomationView(state);
}

async function getMiscAutomationState(sessionPath) {
  return buildMiscAutomationView(await ensureMiscAutomationLoaded(sessionPath));
}

async function updateMiscAutomation(options = {}, sessionPath) {
  return runMiscAutomationSerialized(async () => {
    const current = await ensureMiscAutomationLoaded(sessionPath);
    checkGameAccount(miscAutomationRuntime.accountId, options.expectedAccountId);
    const next = await saveMiscAutomationState({ ...current, ...options });
    invalidateMiscDashboardCache();
    applyMiscAutomationTimer(next);
    if (next.enabled) {
      setTimeout(() => void runMiscAutomationTick({ reason: "state_update" }, miscAutomationRuntime.sessionPath), 0);
    }
    return buildMiscAutomationView(next);
  });
}

function buildVparitRuntimeView(accountId, previous = null) {
  if (accountId != null && miscVparitRuntime.accountId !== String(accountId)) {
    return { running: false, phase: "idle", lastResult: previous?.accountId === String(accountId) ? previous : null };
  }
  const startedAtMs = Date.parse(miscVparitRuntime.startedAt || "");
  const finishedAtMs = miscVparitRuntime.running
    ? Date.now()
    : Date.parse(miscVparitRuntime.finishedAt || "");
  const elapsedMs = Number.isFinite(startedAtMs) && Number.isFinite(finishedAtMs)
    ? Math.max(0, finishedAtMs - startedAtMs)
    : 0;
  const sellingStartedAtMs = Date.parse(miscVparitRuntime.sellingStartedAt || "");
  const sellingFinishedAtMs = miscVparitRuntime.running
    ? Date.now()
    : Date.parse(miscVparitRuntime.sellingFinishedAt || miscVparitRuntime.finishedAt || "");
  const sellingElapsedMs = Number.isFinite(sellingStartedAtMs) && Number.isFinite(sellingFinishedAtMs)
    ? Math.max(0, sellingFinishedAtMs - sellingStartedAtMs)
    : 0;
  const planned = Math.max(0, Number(miscVparitRuntime.planned) || 0);
  const processed = Math.max(0, Number(miscVparitRuntime.processed) || 0);
  const remaining = Math.max(0, planned - processed);
  const ratePerSecond = processed > 1 && sellingElapsedMs > 0
    ? (processed - 1) / (sellingElapsedMs / 1000)
    : null;
  const estimatedRemainingMs = planned
    ? Math.ceil(remaining * Math.max(miscVparitRuntime.intervalMs, ratePerSecond ? 1000 / ratePerSecond : 0))
    : null;

  return {
    running: miscVparitRuntime.running,
    cancelRequested: miscVparitRuntime.cancelRequested,
    intervalMs: miscVparitRuntime.intervalMs,
    phase: miscVparitRuntime.phase,
    startedAt: miscVparitRuntime.startedAt,
    finishedAt: miscVparitRuntime.finishedAt,
    sellingStartedAt: miscVparitRuntime.sellingStartedAt,
    sellingFinishedAt: miscVparitRuntime.sellingFinishedAt,
    planned,
    processed,
    sold: miscVparitRuntime.sold,
    failed: miscVparitRuntime.failed,
    rateLimitRetries: miscVparitRuntime.rateLimitRetries,
    elapsedMs,
    sellingElapsedMs,
    remaining,
    ratePerSecond,
    estimatedRemainingMs,
    failures: Array.isArray(miscVparitRuntime.failures) ? miscVparitRuntime.failures : [],
    rewards: { ...miscVparitRuntime.rewards },
    authority: miscVparitRuntime.authority,
    rewardsMeasured: miscVparitRuntime.rewardsMeasured,
    resourceSnapshotError: miscVparitRuntime.resourceSnapshotError,
    current: miscVparitRuntime.current,
    lastError: miscVparitRuntime.lastError,
    lastResult: miscVparitRuntime.lastResult,
  };
}

function getVparitStatus(accountId) {
  return buildVparitRuntimeView(accountId);
}

function stopVparitAll({ startedAt, expectedAccountId } = {}) {
  if (!startedAt || startedAt !== miscVparitRuntime.startedAt || !miscVparitRuntime.running
    || (expectedAccountId != null && String(expectedAccountId) !== miscVparitRuntime.accountId)) {
    return { stopping: false, job: buildVparitRuntimeView(expectedAccountId) };
  }
  miscVparitRuntime.cancelRequested = true;
  return { stopping: true, job: buildVparitRuntimeView() };
}

function recoverLegacyVparitView(view, stashes) {
  const last = view && view.lastResult;
  const hasRecordedReward = last && Object.values(last.rewards || {}).some((value) => Number(value || 0) !== 0);
  if (!last || hasRecordedReward || Number(last.sold || 0) <= 0 || Number(last.planned || 0) <= Number(stashes.totals.totalCollections || 0)) {
    return view;
  }
  const soldSets = (stashes.zones || []).flatMap((zone) => zone.sets || []).filter((set) => set.sellableCycles === 0);
  if (soldSets.length !== Number(last.sold || 0)) {
    return view;
  }
  const rewards = soldSets.reduce((total, set) => addAmounts(total, set.rewardsPerCycle || {}), {});
  return {
    ...view,
    lastResult: {
      ...last,
      rewards,
      authority: Number(rewards.authority || 0),
      recoveredRewards: true,
    },
  };
}

function vparitResultPath(accountId) {
  if (!/^\d+$/.test(String(accountId))) throw new Error("Не определён аккаунт для нычек.");
  return path.join(MISC_VPARIT_RESULTS_DIR, accountId + ".json");
}

async function loadLastVparitResult(accountId) {
  if (miscVparitRuntime.accountId === String(accountId) && miscVparitRuntime.lastResult) {
    return miscVparitRuntime.lastResult;
  }
  try {
    const result = JSON.parse(await fs.readFile(vparitResultPath(accountId), "utf8"));
    return result?.accountId === String(accountId) ? result : null;
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw error;
    }
  }
  return null;
}

function getVparitFailureMessage(response) {
  const envelope = getGamePayload(response);
  const payload = envelope && envelope.data && typeof envelope.data === "object"
    ? envelope.data
    : envelope;
  const message = typeof payload === "string"
    ? payload
    : payload && typeof payload === "object"
      ? payload.message || payload.error || envelope.message || envelope.error
      : null;

  if (message) {
    return String(message).replace(/\s+/g, " ").trim().slice(0, 240);
  }
  return `HTTP ${response && response.status ? response.status : "error"}`;
}

async function executeVparitAll(client, selfUserId) {
  const resultPath = vparitResultPath(selfUserId);
  miscVparitRuntime.accountId = String(selfUserId);
  miscVparitRuntime.lastResult = null;
  miscVparitRuntime.running = true;
  miscVparitRuntime.cancelRequested = false;
  miscVparitRuntime.intervalMs = miscVparitRuntime.defaultIntervalMs;
  miscVparitRuntime.phase = "preparing";
  miscVparitRuntime.startedAt = new Date().toISOString();
  miscVparitRuntime.finishedAt = null;
  miscVparitRuntime.sellingStartedAt = null;
  miscVparitRuntime.sellingFinishedAt = null;
  miscVparitRuntime.planned = 0;
  miscVparitRuntime.processed = 0;
  miscVparitRuntime.sold = 0;
  miscVparitRuntime.failed = 0;
  miscVparitRuntime.rateLimitRetries = 0;
  miscVparitRuntime.failures = [];
  miscVparitRuntime.rewards = {};
  miscVparitRuntime.authority = 0;
  miscVparitRuntime.rewardsMeasured = false;
  miscVparitRuntime.resourceSnapshotError = null;
  miscVparitRuntime.current = null;
  miscVparitRuntime.lastError = null;
  let beforeResources = null;
  const saleRewards = {};
  let saleAuthority = 0, rewardsComplete = true;

  try {
    const collectionResponse = await client.collection.full(selfUserId, {
      throttle: false,
      rateLimitRetries: VPARIT_RATE_LIMIT_RETRIES,
    });
    if (!isSuccessfulGameResponse(collectionResponse)) {
      throw new Error(`Не удалось загрузить нычки: ${getVparitFailureMessage(collectionResponse)}`);
    }
    const dashboard = normalizeStashDashboard(collectionResponse);
    const queue = dashboard.zones.flatMap((zone) => zone.sets
      .filter((set) => set.sellableCycles > 0)
      .map((set) => ({
        prisonId: set.prisonId,
        collectionId: set.collectionId,
        collectionName: set.name,
      })));
    miscVparitRuntime.planned = queue.length;

    if (queue.length > 0 && !miscVparitRuntime.cancelRequested) {
      const beforeResponse = await client.players.init({
        throttle: false,
        rateLimitRetries: VPARIT_RATE_LIMIT_RETRIES,
      });
      if (isSuccessfulGameResponse(beforeResponse)) {
        beforeResources = normalizePlayerResourceSnapshot(beforeResponse);
      } else {
        miscVparitRuntime.resourceSnapshotError = `Не удалось снять баланс до впаривания: ${getVparitFailureMessage(beforeResponse)}`;
      }
    }

    miscVparitRuntime.phase = queue.length > 0 ? "selling" : "verifying";
    miscVparitRuntime.sellingStartedAt = queue.length > 0 ? new Date().toISOString() : null;
    let nextStart = 0;
    for (let index = 0; index < queue.length; index += 1) {
      if (miscVparitRuntime.cancelRequested) break;
      // The game rejected immediate follow-ups and most 800 ms retries.
      // Count network time towards the interval instead of sleeping after it.
      const waitMs = nextStart - Date.now();
      if (waitMs > 0) await sleep(waitMs);
      if (miscVparitRuntime.cancelRequested) break;
      const item = queue[index];
      miscVparitRuntime.current = item;
      const sentAt = Date.now();
      const response = await client.collection.vparit({
        userId: selfUserId,
        prisonId: item.prisonId,
        collectionId: item.collectionId,
      }, {
        throttle: false,
        minRetryDelayMs: miscVparitRuntime.intervalMs,
        rateLimitRetries: VPARIT_RATE_LIMIT_RETRIES,
      });
      if (response.rateLimitRetries > 0) {
        miscVparitRuntime.intervalMs = Math.min(3000, miscVparitRuntime.intervalMs + 250);
        nextStart = Date.now() + miscVparitRuntime.intervalMs;
      } else {
        nextStart = sentAt + miscVparitRuntime.intervalMs;
      }
      miscVparitRuntime.processed += 1;
      miscVparitRuntime.rateLimitRetries += Math.max(0, Number(response.rateLimitRetries) || 0);
      if (isSuccessfulGameResponse(response)) {
        miscVparitRuntime.sold += 1;
        // Prefer the amounts on the sale receipt. Other jobs can spend or
        // earn currency while a long queue is running.
        const data = response.data?.data ?? response.data;
        const receipt = data?.collection ?? data;
        if (receipt?.currencies && typeof receipt.currencies === "object" && !Array.isArray(receipt.currencies)
            && Number.isFinite(receipt.authority) && Object.values(receipt.currencies).every(Number.isFinite)) {
          addAmounts(saleRewards, receipt.currencies);
          saleAuthority += receipt.authority;
        } else rewardsComplete = false;
      } else {
        miscVparitRuntime.failed += 1;
        if (miscVparitRuntime.failures.length < 20) {
          miscVparitRuntime.failures.push({
            prisonId: item.prisonId,
            collectionId: item.collectionId,
            collectionName: item.collectionName,
            message: getVparitFailureMessage(response),
          });
        }
        // A persistent transport/auth/rate-limit failure affects the whole
        // queue. Do not repeat it for every remaining collection.
        if ([401, 403, 429].includes(response.status) || response.status >= 500) {
          miscVparitRuntime.lastError = getVparitFailureMessage(response);
          break;
        }
      }
    }
    miscVparitRuntime.sellingFinishedAt = miscVparitRuntime.sellingStartedAt
      ? new Date().toISOString()
      : null;
    miscVparitRuntime.phase = "verifying";
  } catch (error) {
    miscVparitRuntime.lastError = error && error.message ? error.message : String(error);
  } finally {
    miscVparitRuntime.phase = "verifying";
    if (miscVparitRuntime.sold > 0 && rewardsComplete) {
      miscVparitRuntime.rewards = saleRewards;
      miscVparitRuntime.authority = saleAuthority;
      miscVparitRuntime.rewardsMeasured = true;
      miscVparitRuntime.resourceSnapshotError = null;
    } else if (beforeResources && beforeResources.available && miscVparitRuntime.sold > 0) {
      try {
        const afterResponse = await client.players.init({
          throttle: false,
          rateLimitRetries: VPARIT_RATE_LIMIT_RETRIES,
        });
        if (!isSuccessfulGameResponse(afterResponse)) {
          miscVparitRuntime.resourceSnapshotError = `Не удалось снять баланс после впаривания: ${getVparitFailureMessage(afterResponse)}`;
        } else {
          const delta = calculatePlayerResourceDelta(beforeResources, normalizePlayerResourceSnapshot(afterResponse));
          if (delta) {
            miscVparitRuntime.rewards = delta.currencies;
            miscVparitRuntime.authority = delta.authority;
            miscVparitRuntime.rewardsMeasured = true;
          } else {
            miscVparitRuntime.resourceSnapshotError = "Баланс после впаривания не содержит данных о ресурсах.";
          }
        }
      } catch (error) {
        miscVparitRuntime.resourceSnapshotError = `Не удалось сверить полученные ресурсы: ${error && error.message ? error.message : String(error)}`;
      }
    }
    // The cached dashboard still contains the inventory from before the sale.
    // Invalidate it before exposing the completed runtime so the first client
    // poll that observes `running: false` reloads the updated collections.
    invalidateMiscDashboardCache();
    miscVparitRuntime.running = false;
    miscVparitRuntime.finishedAt = new Date().toISOString();
    miscVparitRuntime.current = null;
    const cancelled = miscVparitRuntime.cancelRequested && miscVparitRuntime.processed < miscVparitRuntime.planned;
    miscVparitRuntime.phase = miscVparitRuntime.lastError || miscVparitRuntime.failed > 0 ? "failed"
      : cancelled ? "cancelled" : "completed";
    const finishedView = buildVparitRuntimeView();
    miscVparitRuntime.lastResult = {
      accountId: String(selfUserId),
      cancelled,
      rewardSource: miscVparitRuntime.rewardsMeasured ? (rewardsComplete ? "receipts" : "balance") : null,
      startedAt: miscVparitRuntime.startedAt,
      finishedAt: miscVparitRuntime.finishedAt,
      planned: miscVparitRuntime.planned,
      processed: miscVparitRuntime.processed,
      sold: miscVparitRuntime.sold,
      failed: miscVparitRuntime.failed,
      rateLimitRetries: miscVparitRuntime.rateLimitRetries,
      elapsedMs: finishedView.elapsedMs,
      sellingElapsedMs: finishedView.sellingElapsedMs,
      ratePerSecond: finishedView.ratePerSecond,
      failures: [...miscVparitRuntime.failures],
      rewards: { ...miscVparitRuntime.rewards },
      authority: miscVparitRuntime.authority,
      rewardsMeasured: miscVparitRuntime.rewardsMeasured,
      resourceSnapshotError: miscVparitRuntime.resourceSnapshotError,
      error: miscVparitRuntime.lastError,
    };
    const result = miscVparitRuntime.lastResult;
    await fs.mkdir(path.dirname(resultPath), { recursive: true });
    await fs.writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
}

async function startVparitAll(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    if (options.expectedAccountId && String(options.expectedAccountId) !== String(selfUserId)) {
      throw new Error("Аккаунт изменился. Обновите список нычек.");
    }
    if (stashTransfers.has(String(selfUserId))) throw new Error("Дождитесь окончания операции с нычками.");
    if (miscVparitRuntime.running) {
      if (miscVparitRuntime.accountId !== String(selfUserId)) throw new Error("Завершается продажа на предыдущем аккаунте. Повторите через несколько секунд.");
      return { started: false, reason: "already_running", job: buildVparitRuntimeView() };
    }
    miscVparitPromise = executeVparitAll(client, selfUserId).catch((error) => {
      miscVparitRuntime.lastError = error && error.message ? error.message : String(error);
    });
    return { started: true, job: buildVparitRuntimeView() };
  });
}

function unwrapMiniGamePayload(value) {
  let payload = value && Object.prototype.hasOwnProperty.call(value, "data") ? value.data : value;

  for (let depth = 0; depth < 3; depth += 1) {
    if (!payload || typeof payload !== "object" || !Object.prototype.hasOwnProperty.call(payload, "data")) {
      break;
    }
    if (payload.success === false) {
      break;
    }
    payload = payload.data;
  }

  return payload || {};
}

function getMiniGameFailureMessage(result, fallback = "Game action was rejected") {
  const payload = result && result.data && typeof result.data === "object" ? result.data : result;
  return String(
    (payload && (payload.error || payload.message || payload.reason))
    || (result && result.error)
    || fallback,
  );
}

async function performMiniGameRequest(client, action, pathname, payload = {}, options = {}) {
  let wearableInventoryBefore = null;
  if (options.captureWearableDelta === true) {
    try {
      wearableInventoryBefore = await loadMiniGameWearableInventory(client);
    } catch (error) {
      logEvent("ui-service", "Could not capture wearable inventory before a mini-game reward", {
        action,
        error: error && error.message,
      });
    }
  }

  if (options.cancelled?.()) return { action, ok: false, data: { message: "Остановлено" } };
  const response = await client.post(pathname, {
    ...(options.bag && payload === null ? {} : { json: payload }),
    ...(options.bag ? { throttle: false, retryOnAuth: false, retryOnRateLimit: false } : {}),
    ...(["/api/dice/game/start", "/api/dice/chest/open"].includes(pathname)
      ? { headers: { "Idempotency-Key": randomUUID() }, retryOnAuth: false } : {}),
    rateLimitRetries: Math.max(0, Number(options.rateLimitRetries) || 0),
  });
  const result = {
    action,
    ok: isSuccessfulGameResponse(response) && response.data?.ok !== false && response.data?.data?.ok !== false,
    status: response.status,
    data: unwrapMiniGamePayload(response),
  };
  if (options.bag) result.ok = result.ok && isGameBagReceipt(response.data, result.data);
  if (!result.ok) {
    result.error = getMiniGameFailureMessage(result, `HTTP ${response.status || "?"}: игра отклонила действие`);
    if (!result.data || typeof result.data !== "object") result.data = {};
    result.data = { ...result.data, message: result.data.message || result.error };
  }

  result.newWearables = [];
  if (result.ok && wearableInventoryBefore) {
    const retries = Math.max(0, Math.min(3, Number(options.wearableDeltaRetries) || 0));
    try {
      let wearableInventoryAfter = await loadMiniGameWearableInventory(client);
      let newWearables = buildMiniGameWearableInventoryDelta(wearableInventoryBefore, wearableInventoryAfter);
      for (let attempt = 0; newWearables.length === 0 && attempt < retries; attempt += 1) {
        await sleep(300);
        wearableInventoryAfter = await loadMiniGameWearableInventory(client);
        newWearables = buildMiniGameWearableInventoryDelta(wearableInventoryBefore, wearableInventoryAfter);
      }
      const catalog = await loadMiniGameWearableCatalog();
      result.newWearables = resolveMiniGameWearableRefs(newWearables, catalog);
    } catch (error) {
      logEvent("ui-service", "Could not capture wearable inventory after a mini-game reward", {
        action,
        error: error && error.message,
      });
    }
  }

  result.history = await appendMiniGameHistory(result, client.accountId, options.bag);
  return result;
}

function normalizeKatalaRank(value) {
  const rank = String(value || "").trim().toUpperCase();
  if (rank === "T") {
    return "10";
  }
  return /^(?:A|K|Q|J|10|[2-9])$/.test(rank) ? rank : null;
}

function extractKatalaRank(card) {
  const rank = miniGameRules.normalizePokerCard(card).rank;
  return normalizeKatalaRank(({ 14: "A", 13: "K", 12: "Q", 11: "J" })[rank] || rank);
}

function normalizeKatalaTargets(value) {
  const source = Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/);
  const targets = [];

  for (const rawTarget of source) {
    const ranks = String(rawTarget || "").toUpperCase().match(/10|[2-9AJQK]/g) || [];
    if (ranks.length !== 2) {
      continue;
    }
    const normalized = ranks.map(normalizeKatalaRank);
    if (normalized.every(Boolean)) {
      const code = katalaCombinationCode(normalized[0], normalized[1]);
      if (code && !targets.includes(code)) {
        targets.push(code);
      }
    }
  }

  return targets.slice(0, 24);
}

function katalaCombinationCode(first, second) {
  const ranks = [normalizeKatalaRank(first), normalizeKatalaRank(second)];
  if (!ranks[0] || !ranks[1]) {
    return null;
  }

  const order = ["A", "K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3", "2"];
  const [left, right] = ranks.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `${left}${right}`;
}

function getKatalaCards(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  if (source.card1 && source.card2) {
    return [source.card1, source.card2];
  }
  if (Array.isArray(source.cards) && source.cards.length >= 2) {
    return source.cards.slice(0, 2);
  }
  return [];
}

function chooseKatalaRerollIndex(cards, targets) {
  const ranks = cards.map(extractKatalaRank);
  for (let index = 0; index < ranks.length; index += 1) {
    if (ranks[index] && targets.some((target) => target.includes(ranks[index]))) {
      return index === 0 ? 1 : 0;
    }
  }
  return 0;
}

function getKatalaAttemptDecision({ combination, targets, attemptsCompleted, maxAttempts, stopRequested }) {
  const matched = Array.isArray(targets) && targets.includes(combination);
  if (stopRequested) {
    return { matched, continuePlaying: false, reason: "stopped" };
  }
  if (attemptsCompleted >= maxAttempts) {
    return { matched, continuePlaying: false, reason: "completed" };
  }
  return { matched, continuePlaying: true, reason: null };
}

function clampMiniGameNumber(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(minimum, Math.min(maximum, parsed));
}

function runMiniGameSerialized(kind, operation) {
  const key = String(kind || "unknown");
  const previous = miniGameSerializedOperations.get(key) || Promise.resolve();
  const run = previous.catch(() => undefined).then(operation);
  const release = () => {
    if (miniGameSerializedOperations.get(key) === barrier) {
      miniGameSerializedOperations.delete(key);
    }
  };
  const barrier = run.then(release, release);
  miniGameSerializedOperations.set(key, barrier);
  return run;
}

function getMiniGameState(payload) {
  const source = payload && typeof payload === "object" ? payload : {};
  return source.state && typeof source.state === "object" ? source.state : source;
}

function pickMiniGameBalance(sources, aliases) {
  for (const source of sources) {
    if (!source || typeof source !== "object") {
      continue;
    }
    for (const alias of aliases) {
      if (!Object.prototype.hasOwnProperty.call(source, alias)) {
        continue;
      }
      if (source[alias] == null || String(source[alias]).trim() === "") continue;
      const value = Number(source[alias]);
      if (Number.isFinite(value)) {
        return Math.max(0, value);
      }
    }
  }
  return 0;
}

function normalizeMiniGameBalances({ currencies = {}, fartovy = {}, katala = {}, poker = {}, wheel = {}, dice = {} } = {}) {
  return {
    dice: {
      ...dice.balances,
      rubles: pickMiniGameBalance([dice.balances, dice, currencies], ["rubles"]),
      black_matches: matchBalance("black_matches", dice, currencies) ?? 0,
    },
    fartovy: {
      green_matches: pickMiniGameBalance([fartovy, currencies], ["slotsGrass", "greenMatches", "green_matches"]),
      orange_matches: matchBalance("orange_matches", fartovy, currencies) ?? 0,
      red_matches: matchBalance("red_matches", fartovy, currencies) ?? 0,
      rubles: pickMiniGameBalance([fartovy, currencies], ["rubles"]),
    },
    katala: {
      rubles: pickMiniGameBalance([katala, currencies], ["rubles"]),
    },
    poker: {
      chips: pickMiniGameBalance([poker, currencies], ["chips"]),
      pink_matches: matchBalance("pink_matches", poker, currencies) ?? 0,
      soap: pickMiniGameBalance([poker, currencies], ["soap"]),
    },
    wheel: {
      fortune_tickets: pickMiniGameBalance([wheel, currencies], ["tickets", "fortuneTickets", "fortune_tickets"]),
      blue_matches: matchBalance("blue_matches", wheel, currencies) ?? 0,
      rubles: pickMiniGameBalance([wheel, currencies], ["rubles"]),
    },
  };
}

async function getSlotsGameState(client) {
  const response = await client.get("/api/slots-game/info");
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(getMiniGameFailureMessage({ data: unwrapMiniGamePayload(response) }, "Could not load Fartovy state"));
  }
  return getMiniGameState(unwrapMiniGamePayload(response));
}

async function resolveZarubaSlotsBonus(client, initialState) {
  let state = initialState && typeof initialState === "object"
    ? initialState
    : await getSlotsGameState(client);
  let nextBoxId = 1;

  for (let guard = 0; guard < 8 && state.bonusActive; guard += 1) {
    const opened = await performMiniGameRequest(
      client,
      "fartovy-bonus-open-zaruba",
      "/api/slots-game/bonus/open-box",
      { boxId: nextBoxId },
      { rateLimitRetries: 3 },
    );
    if (!opened.ok) {
      return {
        ok: false,
        state,
        reason: getMiniGameFailureMessage(opened, "bonus_open_failed"),
      };
    }
    const outcome = opened.data || {};
    const superGame = outcome.superGame && typeof outcome.superGame === "object"
      ? outcome.superGame
      : null;
    if (superGame && superGame.available && !superGame.resolved) {
      const resolved = await performMiniGameRequest(
        client,
        "fartovy-bonus-super-zaruba",
        "/api/slots-game/bonus/open-box",
        { superGame: true, side: "left" },
        { rateLimitRetries: 3 },
      );
      if (!resolved.ok) {
        return {
          ok: false,
          state,
          reason: getMiniGameFailureMessage(resolved, "super_game_failed"),
        };
      }
    }
    state = await getSlotsGameState(client);
    if (String(outcome.boxResult || "").toLowerCase() === "fail") {
      break;
    }
    nextBoxId += 1;
  }

  return {
    ok: !state.bonusActive,
    state,
    reason: state.bonusActive ? "slots_bonus_incomplete" : null,
  };
}

async function getWheelGameState(client) {
  const response = await client.get("/api/wheel/state");
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(getMiniGameFailureMessage({ data: unwrapMiniGamePayload(response) }, "Could not load Fortune state"));
  }
  return getMiniGameState(unwrapMiniGamePayload(response));
}

async function getKatalaGameState(client) {
  const response = await client.get("/api/card/state");
  const state = getMiniGameState(unwrapMiniGamePayload(response));
  if (!isSuccessfulGameResponse(response) || !Object.keys(state).length || state.available === false || state.ok === false || state.error) {
    throw new Error(getMiniGameFailureMessage({ data: state }, "Не удалось получить состояние Каталы"));
  }
  return state;
}

// The caller owns the Katala lock for both requests. A quest must never
// replace or finish a hand that was open before it acquired the lock.
async function playKatalaQuestHand(client, { action, reserveRubles, writeHistory = appendMiniGameHistory }) {
  const wait = reason => ({ ok: true, executed: false, type: "katala", reason });
  const state = await getKatalaGameState(client);
  if (state.handActive || state.activeHand) return wait("active_foreign_hand");
  const hasFreeInfo = ["lastFreePlayTime", "nextFreeAt", "freeAvailable"].some(key => Object.hasOwn(state, key));
  if (!hasFreeInfo) return wait("katala_price_unknown");
  const free = miniGameRules.katalaAvailability(state).freeAvailable;
  let reservation;
  if (!free && action === "katala-zaruba") {
    reservation = reserveRubles
      ? await reserveRubles(1, "katala") : { allowed: false, reason: "rubles_purchase_disabled" };
    if (!reservation.allowed) return wait(reservation.reason);
  }
  const post = path => client.post(path, { json: {}, retryOnAuth: false, retryOnRateLimit: false });
  const confirmed = reply => isSuccessfulGameResponse(reply) && unwrapMiniGamePayload(reply).ok !== false
    && !unwrapMiniGamePayload(reply).error;
  const started = await post("/api/card/start");
  if (!confirmed(started)) return { ok: false, executed: true, type: "katala", stage: "start" };
  await reservation?.confirm?.();
  const finished = await post("/api/card/finish");
  const result = {
    ok: confirmed(finished), executed: true, type: "katala", stage: "finish",
    maxRubles: free ? 0 : 1, response: sanitizeBossAutomationValue(getGamePayload(finished)),
  };
  await writeHistory({ action, ok: result.ok, data: result.response }, client.accountId);
  return result;
}

function getSlotsSpinAvailability(state, bet) {
  const source = state && typeof state === "object" ? state : {};
  const freeSpins = Math.max(0, Number(source.freeSpins) || 0);
  const slotsGrass = Math.max(0, Number(source.slotsGrass) || 0);
  const requiredBet = clampMiniGameNumber(bet, 1, 1, 10);
  return {
    freeSpins,
    slotsGrass,
    requiredBet,
    canSpin: freeSpins > 0 || slotsGrass >= requiredBet,
  };
}

function shouldSetFartovyBet(state, bet) {
  const currentBet = Number(state && state.bet);
  const requestedBet = clampMiniGameNumber(bet, 1, 1, 10);
  return !Number.isFinite(currentBet) || currentBet !== requestedBet;
}

function validateSlotsSpin(state, options) {
  const bet = Number(state?.bet);
  if (!Number.isInteger(bet) || bet < 1 || bet > 10 || (options.expectedBet != null && Number(options.expectedBet) !== bet)) {
    throw new Error("Ставка изменилась. Обновите игры перед вращением.");
  }
  if (state.bonusActive || (state.superGame?.available && !state.superGame.resolved)) {
    throw new Error("Сначала завершите бонусную игру.");
  }
  const availability = getSlotsSpinAvailability(state, bet);
  if (options.freeOnly === true && !availability.freeSpins) throw new Error("Бесплатные вращения закончились. Спички не потрачены.");
  if (!availability.canSpin) throw new Error("Недостаточно зелёных спичек.");
}

function validatePokerEntry(state, options) {
  const entry = miniGameRules.pokerEntry(state);
  if (entry.remaining !== null && Number(options.soapHands) > entry.remaining) {
    throw new Error("Превышен дневной лимит покера. За мыло осталось раздач · " + entry.remaining);
  }
  if ((options.soapHands && options.expectedSoapCost != null && Number(options.expectedSoapCost) !== entry.soapCost)
      || (options.chipHands && options.expectedChipsCost != null && Number(options.expectedChipsCost) !== entry.chipsCost)) {
    throw new Error("Цена раздачи изменилась. Обновите игры.");
  }
  return entry;
}

function normalizeFartovyAutoSpinSettings(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: source.enabled === true,
    bet: clampMiniGameNumber(source.bet, 1, 1, 10),
    autoBonus: source.autoBonus !== false,
    maxSpins: clampMiniGameNumber(source.maxSpins, 100, 1, 10_000),
    delayMs: clampMiniGameNumber(source.delayMs, 1_000, 250, 60_000),
    superGameSide: source.superGameSide === "right" ? "right" : "left",
  };
}

async function loadFartovyAutoSpinSettings(sessionPath) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  if (fartovyAutoSpinSettingsCache && fartovyAutoSpinSettingsAccountId === context.accountId) {
    return { ...fartovyAutoSpinSettingsCache };
  }
  const settingsPath = getAccountArtifactPath(context.accountId, "fartovy-autospin-settings.json");
  try {
    const raw = JSON.parse(await fs.readFile(settingsPath, "utf8"));
    fartovyAutoSpinSettingsCache = normalizeFartovyAutoSpinSettings(raw);
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      logEvent("ui-service", "Fartovy autospin settings could not be read; using safe defaults", { error: error && error.message });
    }
    fartovyAutoSpinSettingsCache = normalizeFartovyAutoSpinSettings();
  }
  fartovyAutoSpinSettingsAccountId = context.accountId;
  return { ...fartovyAutoSpinSettingsCache };
}

async function saveFartovyAutoSpinSettings(raw, sessionPath) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  checkGameAccount(context.accountId, raw.expectedAccountId);
  if (raw.enabled && (raw.freeOnly || raw.autoBonus === false)) {
    throw new Error("Постоянная игра требует автоматического открытия бонусов и расходует зелёные спички.");
  }
  const settingsPath = getAccountArtifactPath(context.accountId, "fartovy-autospin-settings.json");
  fartovyAutoSpinSettingsCache = normalizeFartovyAutoSpinSettings(raw);
  fartovyAutoSpinSettingsAccountId = context.accountId;
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(
    settingsPath,
    `${JSON.stringify(fartovyAutoSpinSettingsCache, null, 2)}\n`,
    "utf8",
  );
  return { ...fartovyAutoSpinSettingsCache };
}

async function waitForSlotsSpinAvailability(client, initialState, bet) {
  let state = initialState;

  while (!shouldStopMiniGameAutomation()) {
    const availability = getSlotsSpinAvailability(state, bet);
    if (availability.canSpin) {
      return { state, availability };
    }

    getMiniGameAutomationRuntime().current = `Фартовый · ждёт ${availability.requiredBet} зелёных спичек (${availability.slotsGrass}/${availability.requiredBet})`;
    if (!await waitMiniGameDelay(SLOTS_AUTOSPIN_POLL_INTERVAL_MS)) break;
    state = await getSlotsGameState(client);
  }

  return { state, availability: getSlotsSpinAvailability(state, bet) };
}

function buildMiniGameAutomationView(kind) {
  if (kind === "all" || !kind && !miniGameAutomationContext.getStore()) {
    const jobs = Object.fromEntries([...miniGameAutomationRuntimes].map(([key]) => [key, buildMiniGameAutomationView(key)]));
    const views = Object.values(jobs);
    const primary = views.find((job) => job.running)
      || views.sort((a, b) => String(b.finishedAt || "").localeCompare(String(a.finishedAt || "")))[0];
    return { ...(primary || miniGameAutomationContext.run(idleMiniGameAutomationRuntime, () => buildMiniGameAutomationView())), jobs };
  }
  const runtime = getMiniGameAutomationRuntime(kind);
  return {
    running: runtime.running,
    stopRequested: runtime.stopRequested,
    kind: runtime.kind,
    startedAt: runtime.startedAt,
    finishedAt: runtime.finishedAt,
    settings: runtime.settings ? { ...runtime.settings } : null,
    planned: runtime.planned,
    processed: runtime.processed,
    successes: runtime.successes,
    bonusRounds: runtime.bonusRounds,
    spent: { ...runtime.spent },
    current: runtime.current,
    lastOutcome: runtime.lastOutcome,
    lastError: runtime.lastError,
    reason: runtime.reason,
    lastResult: runtime.lastResult,
  };
}

function resetMiniGameAutomationRuntime(kind, settings, planned) {
  Object.assign(getMiniGameAutomationRuntime(), {
    running: true,
    stopRequested: false,
    kind,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    settings,
    planned,
    processed: 0,
    successes: 0,
    bonusRounds: 0,
    spent: {},
    current: null,
    lastOutcome: null,
    lastError: null,
    reason: null,
    lastResult: null,
  });
}

function rememberMiniGameAutomationResult(result) {
  getMiniGameAutomationRuntime().lastOutcome = {
    action: result.action,
    ok: result.ok,
    outcome: result.history && result.history.outcome
      ? result.history.outcome
      : normalizeMiniGameOutcome(result.data, null, { newWearables: result.newWearables }),
  };
}

async function performAutomatedMiniGameRequest(client, action, pathname, payload, options = {}) {
  if (shouldStopMiniGameAutomation()) return { action, ok: false, data: { message: "Остановлено" } };
  const result = await performMiniGameRequest(client, action, pathname, payload, {
    ...options,
    cancelled: shouldStopMiniGameAutomation,
    rateLimitRetries: 3,
  });
  rememberMiniGameAutomationResult(result);
  return result;
}

function shouldStopMiniGameAutomation() {
  return getMiniGameAutomationRuntime().stopRequested;
}

// A stopped job leaves a dealt hand for manual play. Wake only this game's
// pause, including when waiting for grass or changing the active account.
function waitMiniGameDelay(ms) {
  const runtime = getMiniGameAutomationRuntime();
  if (runtime.stopRequested) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      runtime.endPause = null;
      resolve(!runtime.stopRequested);
    };
    const timer = setTimeout(finish, ms);
    runtime.endPause = finish;
  });
}

async function resolveSlotsBonusGame(client, options, initialState) {
  let state = initialState && typeof initialState === "object" ? initialState : await getSlotsGameState(client);
  let nextBoxId = 1;

  for (let guard = 0; guard < 8 && state.bonusActive && !shouldStopMiniGameAutomation(); guard += 1) {
    getMiniGameAutomationRuntime().current = "Разыгрывает бонус Фартового";
    const result = await performAutomatedMiniGameRequest(client, "fartovy-bonus-open-auto", "/api/slots-game/bonus/open-box", {
      boxId: nextBoxId,
    });
    getMiniGameAutomationRuntime().bonusRounds += 1;
    if (!result.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(result, "bonus_open_failed");
      return state;
    }

    const outcome = result.data || {};
    const superGame = outcome.superGame && typeof outcome.superGame === "object" ? outcome.superGame : null;
    if (superGame && superGame.available && !superGame.resolved && !shouldStopMiniGameAutomation()) {
      const side = options.superGameSide === "right" ? "right" : "left";
      const superResult = await performAutomatedMiniGameRequest(
        client,
        "fartovy-bonus-super-auto",
        "/api/slots-game/bonus/open-box",
        { superGame: true, side },
      );
      getMiniGameAutomationRuntime().bonusRounds += 1;
      if (!superResult.ok) {
        getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(superResult, "super_game_failed");
        return state;
      }
    }

    state = await getSlotsGameState(client);
    if (String(outcome.boxResult || "").toLowerCase() === "fail") {
      break;
    }
    nextBoxId += 1;
  }

  return state;
}

async function runKatalaAutomation(client, options) {
  const targets = normalizeKatalaTargets(options.targets);
  if (targets.length === 0) {
    throw new Error("Choose at least one Katala combination, for example AA or AK.");
  }

  const initialState = await getKatalaGameState(client);
  const level = Number(initialState.level) || 0;
  const maxRerolls = clampMiniGameNumber(initialState.rerollsMax, level >= 60 ? 2 : level >= 20 ? 1 : 0, 0, 2);
  const freeOnly = options.freeOnly === true;
  const budgetRubles = freeOnly ? 0 : clampMiniGameNumber(options.budgetRubles ?? options.maxAttempts, 100, 0, 1_000);
  const maxAttempts = budgetRubles + (miniGameRules.katalaAvailability(initialState).freeAvailable ? 1 : 0);
  const delayMs = clampMiniGameNumber(options.delayMs, 900, 500, 60_000);
  getMiniGameAutomationRuntime().planned = maxAttempts;
  getMiniGameAutomationRuntime().settings = {
    targets,
    maxAttempts,
    maxRerolls,
    delayMs,
    freeOnly,
    budgetRubles,
  };
  if (maxAttempts === 0) getMiniGameAutomationRuntime().reason = "no_free_plays";

  for (let attempt = 0; attempt < maxAttempts && !shouldStopMiniGameAutomation(); attempt += 1) {
    const liveState = attempt === 0 ? initialState : await getKatalaGameState(client);
    if (liveState.handActive || liveState.activeHand) {
      getMiniGameAutomationRuntime().reason = "active_foreign_hand";
      break;
    }
    const isFree = miniGameRules.katalaAvailability(liveState).freeAvailable;
    if (!isFree && (freeOnly || (getMiniGameAutomationRuntime().spent.rubles || 0) >= budgetRubles)) {
      getMiniGameAutomationRuntime().reason = freeOnly ? "no_free_plays" : "completed";
      break;
    }
    getMiniGameAutomationRuntime().current = `Катала · партия ${attempt + 1} из ${maxAttempts}`;
    const started = await performAutomatedMiniGameRequest(client, "katala-start-auto", "/api/card/start", {});
    if (!started.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(started, "katala_start_failed");
      break;
    }

    getMiniGameAutomationRuntime().processed += 1;
    const spentKey = isFree ? "freeAttempts" : "rubles";
    getMiniGameAutomationRuntime().spent[spentKey] = (getMiniGameAutomationRuntime().spent[spentKey] || 0) + 1;
    let cards = getKatalaCards(started.data);
    let combination = katalaCombinationCode(extractKatalaRank(cards[0]), extractKatalaRank(cards[1]));

    for (let reroll = 0; reroll < maxRerolls && !shouldStopMiniGameAutomation() && !targets.includes(combination); reroll += 1) {
      // The game commits a newly dealt card after its flip animation. Its API
      // rejects an earlier reroll, so keep a conservative player-like pause.
      if (!await waitMiniGameDelay(delayMs)) return;
      const cardIndex = chooseKatalaRerollIndex(cards, targets);
      const rerolled = await performAutomatedMiniGameRequest(client, "katala-reroll-auto", "/api/card/reroll", { cardIndex });
      if (!rerolled.ok) {
        getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(rerolled, "katala_reroll_failed");
        break;
      }
      cards = getKatalaCards(rerolled.data);
      combination = katalaCombinationCode(extractKatalaRank(cards[0]), extractKatalaRank(cards[1]));
    }

    if (!await waitMiniGameDelay(delayMs)) return;
    const finished = await performAutomatedMiniGameRequest(
      client,
      "katala-finish-auto",
      "/api/card/finish",
      {},
      {
        captureWearableDelta: combination === "AA" || combination === "KK",
        wearableDeltaRetries: 2,
      },
    );
    if (!finished.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(finished, "katala_finish_failed");
      break;
    }
    if (getMiniGameAutomationRuntime().reason) break;

    const decision = getKatalaAttemptDecision({
      combination,
      targets,
      attemptsCompleted: attempt + 1,
      maxAttempts,
      stopRequested: shouldStopMiniGameAutomation(),
    });
    if (decision.matched) {
      getMiniGameAutomationRuntime().successes += 1;
    }
    if (!decision.continuePlaying) {
      getMiniGameAutomationRuntime().reason = decision.reason;
      break;
    }
  }
}

const { normalizePokerCard, evaluatePokerHand } = miniGameRules;

function getPokerCards(value) {
  const source = getMiniGameState(unwrapMiniGamePayload(value)) || {};
  const cards = source.cards || source.hand || source.activeHand?.cards || source.currentHand?.cards || [];
  return (Array.isArray(cards) ? cards : []).map(normalizePokerCard).filter((card) => card.rank > 0);
}

function choosePokerReplacementIndexes(rawCards, targets = []) {
  const cards = (Array.isArray(rawCards) ? rawCards : []).map(normalizePokerCard).filter((card) => card.rank > 0);
  if (cards.length !== 5) return [];
  const evaluation = evaluatePokerHand(cards);
  if (targets.length) return miniGameRules.pokerReplacement(cards, evaluation, targets);
  if (evaluation.rank >= 5 || ["full_house", "four_of_a_kind"].includes(evaluation.code)) {
    return [];
  }
  const kept = new Set();
  const repeatedRanks = new Set(
    evaluation.groups.filter(([, count]) => count >= 2).map(([rank]) => rank),
  );
  cards.forEach((card) => {
    if (repeatedRanks.has(card.rank)) kept.add(card.index);
  });
  if (kept.size === 0) {
    const bySuit = new Map();
    cards.forEach((card) => {
      if (!bySuit.has(card.suit)) bySuit.set(card.suit, []);
      bySuit.get(card.suit).push(card);
    });
    const flushDraw = [...bySuit.values()].sort((left, right) => right.length - left.length)[0] || [];
    if (flushDraw.length >= 4) flushDraw.forEach((card) => kept.add(card.index));
  }
  if (kept.size === 0) {
    let bestStraight = [];
    const rankVariants = cards.flatMap((card) => card.rank === 14
      ? [{ ...card, rank: 14 }, { ...card, rank: 1 }]
      : [card]);
    for (let start = 1; start <= 10; start += 1) {
      const window = rankVariants.filter((card) => card.rank >= start && card.rank <= start + 4);
      const unique = [...new Map(window.map((card) => [card.rank, card])).values()];
      if (unique.length > bestStraight.length) bestStraight = unique;
    }
    if (bestStraight.length >= 4) bestStraight.forEach((card) => kept.add(card.index));
  }
  if (kept.size === 0) {
    cards
      .slice()
      .sort((left, right) => right.rank - left.rank)
      .slice(0, 2)
      .forEach((card) => kept.add(card.index));
  }
  return cards.map((card) => card.index).filter((index) => !kept.has(index));
}

function normalizePokerTargets(value) {
  const aliases = {
    royalflush: "royal_flush",
    straightflush: "straight_flush",
    fourofakind: "four_of_a_kind",
    fullhouse: "full_house",
    threeofakind: "three_of_a_kind",
    threekind: "three_of_a_kind",
    twopair: "two_pair",
    twopairs: "two_pair",
    highcard: "high_card",
    onepair: "pair",
  };
  return [...new Set(
    (Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/))
      .map((item) => String(item).trim().toLowerCase().replace(/[\s-]+/g, "_"))
      .map((item) => aliases[item.replaceAll("_", "")] || item)
      .filter((code) => miniGameRules.pokerHands.some((hand) => hand.code === code)),
  )];
}

async function getPokerGameState(client) {
  const response = await client.get("/api/poker/state");
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(getMiniGameFailureMessage({ data: unwrapMiniGamePayload(response) }, "Could not load Poker state"));
  }
  return getMiniGameState(unwrapMiniGamePayload(response));
}

async function runPokerAutomation(client, options) {
  const allowChips = options.allowChips === true;
  const allowSoap = options.allowSoap === true;
  const chipHands = allowChips ? clampMiniGameNumber(options.chipHands, 0, 0, 1_000) : 0;
  const soapHands = allowSoap ? clampMiniGameNumber(options.soapHands, 0, 0, 1_000) : 0;
  const maxDraws = clampMiniGameNumber(options.maxDraws, 1, 0, 5);
  const delayMs = clampMiniGameNumber(options.delayMs, 900, 500, 60_000);
  const targets = normalizePokerTargets(options.targets);
  if (!targets.length) throw new Error("Выберите хотя бы одну комбинацию покера.");
  if (chipHands + soapHands <= 0) {
    throw new Error("Разрешите хотя бы одну раздачу за фишки или мыло.");
  }
  const initialState = await getPokerGameState(client);
  if (initialState.handActive || initialState.activeHand) {
    getMiniGameAutomationRuntime().reason = "active_foreign_hand";
    return;
  }
  const entry = validatePokerEntry(initialState, { ...options, chipHands, soapHands });
  getMiniGameAutomationRuntime().planned = chipHands + soapHands;
  getMiniGameAutomationRuntime().settings = {
    allowChips,
    allowSoap,
    chipHands,
    soapHands,
    maxDraws,
    delayMs,
    targets,
    autoDailyRaven: options.autoDailyRaven === true,
    stopOnTarget: options.stopOnTarget === true,
  };

  if (options.autoDailyRaven === true && !shouldStopMiniGameAutomation()) {
    const daily = await client.get("/api/poker/daily/status");
    const dailyState = unwrapMiniGamePayload(daily) || {};
    if (dailyState.claimable === true) {
      await performAutomatedMiniGameRequest(client, "poker-daily-claim-auto", "/api/poker/daily/claim", {});
    }
  }

  const modes = [
    ...Array.from({ length: chipHands }, () => "chips"),
    ...Array.from({ length: soapHands }, () => "soap"),
  ];
  for (let handIndex = 0; handIndex < modes.length && !shouldStopMiniGameAutomation(); handIndex += 1) {
    const mode = modes[handIndex];
    getMiniGameAutomationRuntime().current = `Покер · раздача ${handIndex + 1} из ${modes.length}`;
    const started = await performAutomatedMiniGameRequest(
      client,
      `poker-${mode}-auto`,
      `/api/poker/start?mode=${mode}`,
      {},
    );
    if (!started.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(started, "poker_start_failed");
      break;
    }
    getMiniGameAutomationRuntime().processed += 1;
    const currency = mode === "soap" ? "soap" : "chips";
    const amount = mode === "soap" ? entry.soapCost : entry.chipsCost;
    getMiniGameAutomationRuntime().spent[currency] = (getMiniGameAutomationRuntime().spent[currency] || 0) + amount;
    let cards = getPokerCards(started.data);
    let evaluation = evaluatePokerHand(cards);
    let handState = started.data || {};
    const allowedDraws = Math.min(maxDraws, Math.max(0, Number(handState.rerollsMax ?? 0) - Number(handState.rerollsUsed || 0)));
    for (let draw = 0; draw < allowedDraws && !shouldStopMiniGameAutomation(); draw += 1) {
      if (targets.includes(evaluation.code)) break;
      const cardIndexes = choosePokerReplacementIndexes(cards, targets).slice(0, 1);
      if (cardIndexes.length === 0) break;
      if (!await waitMiniGameDelay(delayMs)) return;
      const drawn = await performAutomatedMiniGameRequest(
        client,
        "poker-draw-auto",
        "/api/poker/draw",
        { replaceIndexes: cardIndexes },
      );
      if (!drawn.ok) {
        getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(drawn, "poker_draw_failed");
        break;
      }
      cards = getPokerCards(drawn.data);
      handState = drawn.data || {};
      evaluation = evaluatePokerHand(cards);
    }
    if (!await waitMiniGameDelay(delayMs)) return;
    const finished = await performAutomatedMiniGameRequest(
      client,
      "poker-finish-auto",
      "/api/poker/finish",
      {},
      { captureWearableDelta: true, wearableDeltaRetries: 2 },
    );
    if (!finished.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(finished, "poker_finish_failed");
      break;
    }
    if (targets.includes(evaluation.code)) {
      getMiniGameAutomationRuntime().successes += 1;
      if (options.stopOnTarget === true) {
        getMiniGameAutomationRuntime().reason = "target_reached";
        break;
      }
    }
    if (getMiniGameAutomationRuntime().reason) break;
    if (handIndex < modes.length - 1 && !await waitMiniGameDelay(delayMs)) return;
  }
}

async function runSlotsAutomation(client, options) {
  const bet = clampMiniGameNumber(options.bet, 1, 1, 10);
  const autoBonus = options.autoBonus !== false;
  const autoSpin = options.autoSpin === true;
  const freeOnly = options.freeOnly === true;
  const maxSpins = clampMiniGameNumber(options.maxSpins, 100, 1, 10_000);
  const delayMs = clampMiniGameNumber(options.delayMs, 1_000, 250, 60_000);
  getMiniGameAutomationRuntime().planned = maxSpins;
  getMiniGameAutomationRuntime().settings = {
    bet,
    autoBonus,
    autoSpin,
    freeOnly,
    maxSpins,
    delayMs,
    superGameSide: options.superGameSide === "right" ? "right" : "left",
  };

  let state = await getSlotsGameState(client);
  if (state.bonusActive && !autoBonus) {
    getMiniGameAutomationRuntime().reason = "pending_bonus";
    return;
  }
  if (autoBonus && state.bonusActive && !shouldStopMiniGameAutomation()) {
    state = await resolveSlotsBonusGame(client, options, state);
    if (state.bonusActive) {
      getMiniGameAutomationRuntime().reason ||= "pending_bonus";
      return;
    }
  }
  if (shouldStopMiniGameAutomation()) return;
  if (shouldSetFartovyBet(state, bet)) {
    const setBet = await performAutomatedMiniGameRequest(client, "fartovy-set-bet-auto", "/api/slots-game/set-bet", { bet });
    if (!setBet.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(setBet, "slots_set_bet_failed");
      return;
    }
    state = await getSlotsGameState(client);
  }
  let spinIndex = 0;
  while (!shouldStopMiniGameAutomation() && spinIndex < maxSpins) {
    let availability = getSlotsSpinAvailability(state, bet);
    if (freeOnly && availability.freeSpins <= 0) {
      getMiniGameAutomationRuntime().reason = "no_free_spins";
      break;
    }
    if (!availability.canSpin) {
      if (!autoSpin) {
        getMiniGameAutomationRuntime().reason = "not_enough_slots_grass";
        break;
      }
      const waitingResult = await waitForSlotsSpinAvailability(client, state, bet);
      state = waitingResult.state;
      availability = waitingResult.availability;
      if (!availability.canSpin) {
        break;
      }
    }

    if (shouldStopMiniGameAutomation()) break;
    if (state.bonusActive || (state.superGame?.available && !state.superGame.resolved)) {
      getMiniGameAutomationRuntime().reason = "pending_bonus";
      break;
    }
    if (shouldSetFartovyBet(state, bet)) {
      getMiniGameAutomationRuntime().reason = "bet_changed";
      break;
    }
    getMiniGameAutomationRuntime().current = `Фартовый · спин ${spinIndex + 1}`;
    const spun = await performAutomatedMiniGameRequest(client, "fartovy-spin-auto", "/api/slots-game/spin", {});
    if (!spun.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(spun, "slots_spin_failed");
      break;
    }

    getMiniGameAutomationRuntime().processed += 1;
    if (availability.freeSpins <= 0) {
      getMiniGameAutomationRuntime().spent.slotsGrass = (getMiniGameAutomationRuntime().spent.slotsGrass || 0) + bet;
    }
    const spinData = spun.data || {};
    if (Array.isArray(spinData.comboHits) && spinData.comboHits.length > 0) {
      getMiniGameAutomationRuntime().successes += 1;
    }
    state = await getSlotsGameState(client);
    if (autoBonus && state.bonusActive && !shouldStopMiniGameAutomation()) {
      state = await resolveSlotsBonusGame(client, options, state);
    }
    if (state.bonusActive) {
      getMiniGameAutomationRuntime().reason ||= "pending_bonus";
      break;
    }
    spinIndex += 1;
    if (spinIndex < maxSpins && !await waitMiniGameDelay(delayMs)) return;
  }
  if (!shouldStopMiniGameAutomation() && spinIndex >= maxSpins) {
    getMiniGameAutomationRuntime().reason = "max_spins_reached";
  }
}

async function runWheelAutomation(client, options) {
  const maxSpins = clampMiniGameNumber(options.maxSpins, 1, 1, 1_000);
  const prizeChoice = ["cash", "risk"].includes(options.prizeChoice) ? options.prizeChoice : "pause";
  getMiniGameAutomationRuntime().planned = maxSpins;
  getMiniGameAutomationRuntime().settings = { maxSpins, prizeChoice };

  async function resolvePrize(state) {
    if (!(state.pending || state.prizePending || state.hasPendingPrize)) return true;
    if (prizeChoice === "pause") {
      getMiniGameAutomationRuntime().reason = "pending_prize";
      return false;
    }
    const result = await performAutomatedMiniGameRequest(client, `wheel-${prizeChoice}-auto`, "/api/wheel/prize-choice", { choice: prizeChoice });
    if (!result.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(result, "wheel_prize_failed");
      return false;
    }
    getMiniGameAutomationRuntime().bonusRounds += 1;
    return true;
  }

  let state = await getWheelGameState(client);
  for (let spinIndex = 0; spinIndex < maxSpins && !shouldStopMiniGameAutomation(); spinIndex += 1) {
    const pending = Boolean(state.pending || state.prizePending || state.hasPendingPrize);
    if (pending) {
      if (!await resolvePrize(state)) break;
      state = await getWheelGameState(client);
      if (state.hasPendingPrize || state.pending) {
        getMiniGameAutomationRuntime().reason = "pending_prize";
        break;
      }
    }
    const tickets = Number(state.tickets ?? state.balances?.tickets ?? state.balances?.fortune_tickets) || 0;
    if (tickets <= 0) {
      getMiniGameAutomationRuntime().reason = "not_enough_tickets";
      break;
    }

    getMiniGameAutomationRuntime().current = `Фортуна · спин ${spinIndex + 1} из ${maxSpins}`;
    const spun = await performAutomatedMiniGameRequest(client, "wheel-spin-auto", "/api/wheel/spin", {});
    if (!spun.ok) {
      getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(spun, "wheel_spin_failed");
      break;
    }

    getMiniGameAutomationRuntime().processed += 1;
    getMiniGameAutomationRuntime().successes += 1;
    getMiniGameAutomationRuntime().spent.tickets = (getMiniGameAutomationRuntime().spent.tickets || 0) + 1;
    state = await getWheelGameState(client);
    if (state.pending || state.prizePending || state.hasPendingPrize) {
      if (shouldStopMiniGameAutomation() || !await resolvePrize(state)) break;
      state = await getWheelGameState(client);
      if (state.pending || state.prizePending || state.hasPendingPrize) {
        getMiniGameAutomationRuntime().reason = "pending_prize";
        break;
      }
    }
  }
}

async function getDiceGameState(client) {
  const response = await client.get("/api/dice/state");
  if (!isSuccessfulGameResponse(response) || response.data?.ok === false) throw new Error(getMiniGameFailureMessage(response, "Не удалось загрузить кости"));
  return getMiniGameState(unwrapMiniGamePayload(response));
}

async function runDiceAutomation(client, options) {
  const betId = Number(options.betId ?? 1);
  const maxGames = clampMiniGameNumber(options.maxGames, 1, 1, 100);
  const budgetRubles = clampMiniGameNumber(options.budgetRubles, 100, 0, 50_000);
  const bankAt = clampMiniGameNumber(options.bankAt, 300, 300, 10_000);
  const delayMs = clampMiniGameNumber(options.delayMs, 900, 500, 60_000);
  const currentOnly = options.resume === true && maxGames === 1 && budgetRubles === 0;
  let bet;
  if (!currentOnly) {
    const betsResponse = await client.get("/api/dice/bets");
    if (!isSuccessfulGameResponse(betsResponse)) throw new Error("Не удалось загрузить ставки костей.");
    bet = miniGameRules.diceBet(unwrapMiniGamePayload(betsResponse).bets, betId, options.expectedPrice);
  }
  let state = await getDiceGameState(client);
  if (state.tutorialDone === false) throw new Error("Сначала пройдите обучение в игре.");
  if (options.resume === true && !miniGameRules.diceStepMatches(state.activeGame, options.expectedGame)) {
    getMiniGameAutomationRuntime().reason = "game_finished";
    return;
  }
  if (state.activeGame && options.resume !== true) {
    getMiniGameAutomationRuntime().reason = "active_foreign_hand";
    return;
  }
  getMiniGameAutomationRuntime().planned = maxGames;
  getMiniGameAutomationRuntime().settings = { betId, maxGames, budgetRubles, bankAt, delayMs };
  for (let index = 0; index < maxGames && !shouldStopMiniGameAutomation(); index += 1) {
    if (!state.activeGame) {
      if (currentOnly || (getMiniGameAutomationRuntime().spent.rubles || 0) + Number(bet.priceRubles) > budgetRubles) {
        getMiniGameAutomationRuntime().reason = "budget_reached";
        break;
      }
      if (miniGameRules.diceEntryIssue(state, bet.priceRubles)) {
        getMiniGameAutomationRuntime().reason = "not_enough_rubles";
        break;
      }
      const started = await performAutomatedMiniGameRequest(client, "dice-start-auto", "/api/dice/game/start", { betId });
      if (!started.ok) { getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(started); break; }
      getMiniGameAutomationRuntime().spent.rubles = (getMiniGameAutomationRuntime().spent.rubles || 0) + Number(bet.priceRubles);
      state = miniGameRules.diceStateAfterAction(state, "start", started.data) || await getDiceGameState(client);
    }
    let completed = false;
    for (let guard = 0; guard < 250 && !shouldStopMiniGameAutomation(); guard += 1) {
      const game = state.activeGame;
      const decision = miniGameRules.diceDecision(game, bankAt);
      if (decision.action === "stop") { getMiniGameAutomationRuntime().reason = decision.reason; break; }
      const step = game.canFinish ? "итог" : `раунд ${game.currentRound || 1}`;
      getMiniGameAutomationRuntime().current = `Кости · игра ${index + 1}/${maxGames} · ${step} · ${game.savedPoints || 0} очков`;
      const payload = decision.action === "finish" ? {} : {
        gameId: game.gameId, seq: game.seq,
        ...(decision.action === "claim" ? { savedDices: decision.ids, endRound: decision.endRound } : {}),
      };
      const result = await performAutomatedMiniGameRequest(client, `dice-${decision.action}-auto`, `/api/dice/game/${decision.action}`, payload);
      if (!result.ok) { getMiniGameAutomationRuntime().reason = getMiniGameFailureMessage(result); break; }
      if (decision.action === "finish") {
        completed = true;
        getMiniGameAutomationRuntime().processed += 1;
        if (result.data.win) getMiniGameAutomationRuntime().successes += 1;
      }
      state = miniGameRules.diceStateAfterAction(state, decision.action, result.data) || await getDiceGameState(client);
      if (state.activeGame && (completed || game.gameId !== state.activeGame.gameId)) {
        getMiniGameAutomationRuntime().reason = "active_foreign_hand";
        return;
      }
      if (completed) break;
      if (!await waitMiniGameDelay(delayMs)) return;
    }
    if (!completed) {
      if (!shouldStopMiniGameAutomation() && !getMiniGameAutomationRuntime().reason) getMiniGameAutomationRuntime().reason = "dice_action_limit";
      break;
    }
  }
}

async function executeMiniGameAutomation(client, kind, options) {
  try {
    if (kind === "katala") {
      await runKatalaAutomation(client, options);
    } else if (kind === "fartovy") {
      await runSlotsAutomation(client, options);
    } else if (kind === "wheel") {
      await runWheelAutomation(client, options);
    } else if (kind === "poker") {
      await runPokerAutomation(client, options);
    } else if (kind === "dice") {
      await runDiceAutomation(client, options);
    } else {
      throw new Error(`Unsupported mini-game automation: ${kind}`);
    }
  } catch (error) {
    getMiniGameAutomationRuntime().lastError = error && error.message ? error.message : String(error);
  } finally {
    getMiniGameAutomationRuntime().running = false;
    getMiniGameAutomationRuntime().finishedAt = new Date().toISOString();
    getMiniGameAutomationRuntime().current = null;
    if (getMiniGameAutomationRuntime().stopRequested) getMiniGameAutomationRuntime().reason = "stopped";
    if (!getMiniGameAutomationRuntime().reason) {
      getMiniGameAutomationRuntime().reason = getMiniGameAutomationRuntime().stopRequested ? "stopped" : "completed";
    }
    getMiniGameAutomationRuntime().lastResult = buildMiniGameAutomationView();
    await fs.mkdir(path.dirname(MISC_MINIGAME_AUTOMATION_LATEST_PATH), { recursive: true });
    await runMiniGameSerialized("automation-results", () => fs.writeFile(
      MISC_MINIGAME_AUTOMATION_LATEST_PATH,
      `${JSON.stringify(buildMiniGameAutomationView("all"), null, 2)}\n`,
      "utf8",
    ));
    invalidateMiscDashboardCache();
  }
}

async function buildMiniGameAutomationPlan(client, options = {}) {
  const kind = String(options.kind || "");
  if (kind === "katala") {
    const targets = normalizeKatalaTargets(options.targets);
    if (!targets.length) throw new Error("Выберите комбинацию каталы.");
    const state = await getKatalaGameState(client);
    const budgetRubles = options.freeOnly === true ? 0 : clampMiniGameNumber(options.budgetRubles ?? options.maxAttempts, 100, 0, 1000);
    const free = miniGameRules.katalaAvailability(state).freeAvailable;
    return { kind, settings: { ...options, targets, budgetRubles }, maxCost: { rubles: budgetRubles }, planned: budgetRubles + Number(free), freeAvailable: free };
  }
  if (kind === "poker") {
    const targets = normalizePokerTargets(options.targets);
    if (!targets.length) throw new Error("Выберите комбинации покера.");
    const chipHands = options.allowChips === true ? clampMiniGameNumber(options.chipHands, 0, 0, 1000) : 0;
    const soapHands = options.allowSoap === true ? clampMiniGameNumber(options.soapHands, 0, 0, 1000) : 0;
    if (!chipHands && !soapHands) throw new Error("Разрешите хотя бы одну раздачу за фишки или мыло.");
    const settings = { ...options, targets, chipHands, soapHands };
    // The live runner checks the actual entry in its game lock just before starting.
    const state = options.dryRun === true ? await getPokerGameState(client)
      : { entry: { chipsCost: options.expectedChipsCost, soapCost: options.expectedSoapCost } };
    if (state.handActive || state.activeHand) throw new Error("Сначала завершите текущую раздачу.");
    validatePokerEntry(state, settings);
    return { kind, settings, maxCost: miniGameRules.costLimit(kind, settings, state), planned: chipHands + soapHands };
  }
  if (kind === "dice") {
    const betId = Number(options.betId ?? 1);
    if (options.resume === true && options.maxGames === 1 && options.budgetRubles === 0) {
      const state = await getDiceGameState(client);
      if (!miniGameRules.diceStepMatches(state.activeGame, options.expectedGame)) {
        throw new Error("Состояние партии изменилось. Обновите игры.");
      }
      return { kind, settings: { ...options, betId }, maxCost: { rubles: 0 }, planned: 1 };
    }
    const response = await client.get("/api/dice/bets");
    if (!isSuccessfulGameResponse(response)) throw new Error("Ставки костей недоступны.");
    const bet = miniGameRules.diceBet(unwrapMiniGamePayload(response).bets, betId, options.expectedPrice);
    const budgetRubles = clampMiniGameNumber(options.budgetRubles, 100, 0, 50_000);
    const maxGames = clampMiniGameNumber(options.maxGames, 1, 1, 100);
    const settings = { ...options, betId, expectedPrice: Number(bet.priceRubles), budgetRubles, maxGames };
    const activeGame = options.resume === true;
    if (options.dryRun === true) {
      const state = await getDiceGameState(client);
      if (Boolean(state.activeGame) !== activeGame || activeGame && !miniGameRules.diceStepMatches(state.activeGame, options.expectedGame)) {
        throw new Error("Состояние партии изменилось. Обновите игры.");
      }
      if (state.tutorialDone === false) throw new Error("Сначала пройдите обучение в игре.");
    }
    const maxCost = miniGameRules.costLimit(kind, settings, { bets: [bet], activeGame });
    return { kind, settings, maxCost, planned: Number(activeGame) + maxCost.rubles / Number(bet.priceRubles) };
  }
  if (kind === "wheel") {
    const maxSpins = clampMiniGameNumber(options.maxSpins, 1, 1, 1000);
    const prizeChoice = ["risk", "cash"].includes(options.prizeChoice) ? options.prizeChoice : "pause";
    return { kind, settings: { ...options, maxSpins, prizeChoice }, maxCost: { tickets: maxSpins }, planned: maxSpins };
  }
  if (kind === "fartovy") {
    const bet = clampMiniGameNumber(options.bet, 1, 1, 10);
    const maxSpins = clampMiniGameNumber(options.maxSpins, 100, 1, 10_000);
    return { kind, settings: { ...options, bet, maxSpins }, maxCost: { slotsGrass: options.freeOnly === true ? 0 : maxSpins * bet }, planned: maxSpins };
  }
  throw new Error("Неизвестная игра.");
}

async function startMiniGameAutomation(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const plan = await buildMiniGameAutomationPlan(client, options);
    if (options.dryRun === true) {
      return { started: false, dryRun: true, plan };
    }
    return launchMiniGameAutomation(client, plan.settings);
  });
}

function launchMiniGameAutomation(client, options = {}) {
  const kind = String(options.kind || "").trim().toLowerCase();
  if (!["katala", "fartovy", "poker", "wheel", "dice"].includes(kind)) {
    throw new Error("Выберите автоматику: Катала, Фартовый, Покер, Фортуна или Кости.");
  }
  const runtime = getMiniGameAutomationRuntime(kind);
  if (runtime.running) return { started: false, reason: "already_running", job: buildMiniGameAutomationView() };

  const planned = kind === "fartovy"
    ? null
    : kind === "poker"
      ? clampMiniGameNumber(options.chipHands, 0, 0, 1_000)
        + clampMiniGameNumber(options.soapHands, 0, 0, 1_000)
    : kind === "dice" ? clampMiniGameNumber(options.maxGames, 1, 1, 100)
    : clampMiniGameNumber(options.maxAttempts ?? options.maxSpins, 1, 1, 1_000);
  miniGameAutomationContext.run(runtime, () => resetMiniGameAutomationRuntime(kind, {}, planned));
  invalidateMiscDashboardCache();
  miniGameAutomationContext.run(runtime, () => runMiniGameSerialized(
    kind,
    () => executeMiniGameAutomation(client, kind, options),
  )).catch((error) => {
    runtime.lastError = error && error.message ? error.message : String(error);
  });
  return { started: true, job: buildMiniGameAutomationView() };
}

async function ensureFartovyAutoSpinRunning(client, settings) {
  if (!settings.enabled || getMiniGameAutomationRuntime("fartovy").running) {
    return { started: false, reason: "disabled_or_busy", job: buildMiniGameAutomationView() };
  }
  if (settings.autoBonus === false && getMiniGameAutomationRuntime("fartovy").reason === "pending_bonus") {
    return { started: false, reason: "pending_bonus", job: buildMiniGameAutomationView() };
  }
  return launchMiniGameAutomation(client, { kind: "fartovy", ...settings, autoSpin: true });
}

async function runFartovyAutoSpinSupervisor(sessionPath) {
  if (fartovyAutoSpinSupervisorRunning) {
    return { started: false, reason: "supervisor_busy", job: buildMiniGameAutomationView() };
  }
  fartovyAutoSpinSupervisorRunning = true;
  try {
    const settings = await loadFartovyAutoSpinSettings(sessionPath);
    if (!settings.enabled) {
      return { started: false, reason: "disabled", job: buildMiniGameAutomationView() };
    }
    return await withContext(sessionPath, async ({ client }) => (
      ensureFartovyAutoSpinRunning(client, settings)
    ));
  } catch (error) {
    logEvent("misc.fartovy.autospin_supervisor_error", { error });
    return {
      started: false,
      reason: "supervisor_error",
      error: error && error.message ? error.message : String(error),
      job: buildMiniGameAutomationView(),
    };
  } finally {
    fartovyAutoSpinSupervisorRunning = false;
  }
}

async function updateFartovyAutoSpin(options = {}, sessionPath) {
  const settings = await saveFartovyAutoSpinSettings(options, sessionPath);
  if (!settings.enabled) {
    const stopped = await stopMiniGameAutomation(sessionPath, { kind: "fartovy", expectedAccountId: options.expectedAccountId });
    return { settings, started: false, stopped: stopped.stopped, job: stopped.job };
  }

  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const started = launchMiniGameAutomation(client, { kind: "fartovy", ...settings, autoSpin: true });
    return { settings, ...started };
  });
}

async function stopMiniGameAutomation(sessionPath, options = {}) {
  if (options.expectedAccountId != null) {
    checkGameAccount(getSessionSelfUserId(await loadSessionSnapshot(resolveSessionPath(sessionPath))), options.expectedAccountId);
  }
  const kind = String(options.kind || "");
  if (kind && !["katala", "fartovy", "poker", "wheel", "dice"].includes(kind)) throw new Error("Неизвестная игра.");
  if (!kind || kind === "fartovy") {
    const settings = await loadFartovyAutoSpinSettings(sessionPath);
    if (settings.enabled) {
      await saveFartovyAutoSpinSettings({ ...settings, enabled: false, expectedAccountId: options.expectedAccountId }, sessionPath);
    }
  }
  const runtimes = [...miniGameAutomationRuntimes.values()].filter((runtime) => runtime.running && (!kind || runtime.kind === kind));
  if (!runtimes.length) {
    return { stopped: false, reason: "not_running", job: buildMiniGameAutomationView() };
  }
  for (const runtime of runtimes) {
    runtime.stopRequested = true;
    runtime.reason = "stopping";
    runtime.endPause?.();
  }
  invalidateMiscDashboardCache();
  return { stopped: true, job: buildMiniGameAutomationView() };
}

function getMiniGameAutomationState() {
  return buildMiniGameAutomationView();
}

function getMiniGameActionKind(action) {
  const match = /^(fartovy|katala|poker|wheel|dice)-/.exec(String(action || ""));
  return match ? match[1] : null;
}

function isMiniGameActionBlockedByAutomation(action, automation = {}) {
  const actionKind = getMiniGameActionKind(action);
  if (actionKind && automation.jobs) return Boolean(automation.jobs[actionKind]?.running);
  return Boolean(automation.running && actionKind && automation.kind === actionKind);
}

async function runMiniGameAction(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const action = String(options.action || "");
    if (action === "poker-suggest") {
      const poker = await getPokerGameState(client);
      const cards = getPokerCards(poker);
      const targets = normalizePokerTargets(options.targets);
      return { action, ok: true, data: { cards, replaceIndexes: choosePokerReplacementIndexes(cards, targets).slice(0, 1) } };
    }
    const routes = {
      "fartovy-set-bet": ["/api/slots-game/set-bet", { bet: clampMiniGameNumber(options.bet, 1, 1, 10) }],
      "fartovy-spin": ["/api/slots-game/spin", {}],
      "fartovy-buy-grass": ["/api/slots-game/buy-grass", { amount: clampMiniGameNumber(options.amount, 1, 1, 10_000) }],
      "fartovy-bonus-open": ["/api/slots-game/bonus/open-box", options.superGame
        ? { superGame: true, side: options.side === "right" ? "right" : "left" }
        : { boxId: clampMiniGameNumber(options.boxId, 1, 1, 4) }],
      "katala-start": ["/api/card/start", null],
      "katala-reroll": ["/api/card/reroll", { cardIndex: asNonNegativeInt(options.cardIndex, 0) ?? 0 }],
      "katala-finish": ["/api/card/finish", null],
      "poker-soap": ["/api/poker/start?mode=soap", null],
      "poker-chips": ["/api/poker/start?mode=chips", null],
      "poker-draw": ["/api/poker/draw", {
        replaceIndexes: Array.isArray(options.cardIndexes)
          ? options.cardIndexes.map((value) => asNonNegativeInt(value, null)).filter((value) => value !== null)
          : [asNonNegativeInt(options.cardIndex, 0) ?? 0],
      }],
      "poker-finish": ["/api/poker/finish", null],
      "poker-daily": ["/api/poker/daily/claim", {}],
      "wheel-buy": ["/api/wheel/buy-tickets", { count: asPositiveInt(options.count, 1) ?? 1 }],
      "wheel-spin": ["/api/wheel/spin", {}],
      "wheel-cash": ["/api/wheel/prize-choice", { choice: "cash" }],
      "wheel-risk": ["/api/wheel/prize-choice", { choice: "risk" }],
      "dice-start": ["/api/dice/game/start", { betId: Number(options.betId ?? 1) }],
      "dice-roll": ["/api/dice/game/roll", {}],
      "dice-claim": ["/api/dice/game/claim", {}],
      "dice-bank": ["/api/dice/game/claim", {}],
      "dice-finish": ["/api/dice/game/finish", {}],
      "dice-risk": ["/api/dice/game/risk", {}],
      "dice-chest": ["/api/dice/chest/open", {}],
    };
    if (!Object.prototype.hasOwnProperty.call(routes, action)) {
      throw new Error(`Unsupported mini-game action: ${action}`);
    }
    if (isMiniGameActionBlockedByAutomation(action, buildMiniGameAutomationView())) {
      throw new Error("Сначала остановите автоплей этой игры.");
    }
    const [pathname, payload] = routes[action];
    const capturesWearableReward = action === "katala-finish" || action === "poker-finish";
    const result = await runMiniGameSerialized(getMiniGameActionKind(action), async () => {
      if (isMiniGameActionBlockedByAutomation(action, buildMiniGameAutomationView())) throw new Error("Сначала остановите автоплей этой игры.");
      if (action === "fartovy-spin" && (options.expectedBet != null || options.freeOnly === true)) {
        validateSlotsSpin(await getSlotsGameState(client), options);
      }
      if ((action === "poker-soap" || action === "poker-chips") && options.expectedPrice != null) {
        const state = await getPokerGameState(client);
        if (state.handActive || state.activeHand) throw new Error("Сначала завершите текущую раздачу.");
        validatePokerEntry(state, action === "poker-soap"
          ? { soapHands: 1, expectedSoapCost: options.expectedPrice }
          : { chipHands: 1, expectedChipsCost: options.expectedPrice });
      }
      if (action === "katala-start" && options.freeOnly === true) {
        if (!miniGameRules.katalaAvailability(await getKatalaGameState(client)).freeAvailable) throw new Error("Бесплатная партия пока недоступна.");
      }
      if (action === "dice-start") {
        const [bets, state] = await Promise.all([client.get("/api/dice/bets"), getDiceGameState(client)]);
        if (!isSuccessfulGameResponse(bets)) throw new Error("Ставки костей недоступны.");
        const bet = miniGameRules.diceBet(unwrapMiniGamePayload(bets).bets, payload.betId, options.expectedPrice);
        const issue = miniGameRules.diceEntryIssue(state, bet.priceRubles);
        if (issue) throw new Error(issue);
      }
      if (action === "dice-chest") {
        Object.assign(payload, miniGameRules.diceChestPurchase(await getDiceGameState(client), options));
      }
      if (action === "poker-draw") {
        const indexes = payload.replaceIndexes;
        if (indexes.length !== 1 || !Number.isInteger(indexes[0]) || indexes[0] > 4) throw new Error("Выберите одну карту для замены.");
      }
      if (["dice-roll", "dice-claim", "dice-bank", "dice-finish", "dice-risk"].includes(action)) {
        const game = (await getDiceGameState(client)).activeGame;
        if (!game) throw new Error("Нет активной игры в кости.");
        if (!miniGameRules.diceStepMatches(game, options.expectedGame)) throw new Error("Бросок изменился. Обновите игры.");
        if (action === "dice-risk") {
          if (!game.canFinish || game.dicesDropped || !(game.currentRound <= 10)) throw new Error("Продолжение партии недоступно.");
          payload.gameId = game.gameId;
        } else if (action !== "dice-finish") {
          if (game.canFinish || (action === "dice-roll" && game.dicesDropped)) throw new Error("Бросок уже сделан. Обновите игры.");
          Object.assign(payload, { gameId: game.gameId, seq: game.seq });
        }
        if (action === "dice-finish" && !game.canFinish) throw new Error("Игра ещё не завершена.");
        if (action === "dice-claim" || action === "dice-bank") {
          const ids = [...new Set(Array.isArray(options.diceIds) ? options.diceIds.map(Number) : [])];
          const values = ids.map((id) => Number(game.field?.[id]));
          const points = miniGameRules.scoreDice(values);
          if (!ids.length || !points || !game.dicesDropped) throw new Error("Выберите целую комбинацию костей.");
          if (action === "dice-bank" && points + Number(game.currentPoints || 0) < 300) throw new Error("Для сохранения раунда нужно 300 очков.");
          Object.assign(payload, { savedDices: ids, endRound: action === "dice-bank" });
        }
      }
      if (options.dryRun === true) return { action, ok: true, dryRun: true, pathname, payload };
      return performMiniGameRequest(client, action, pathname, payload === null ? {} : payload,
        capturesWearableReward ? { captureWearableDelta: true, wearableDeltaRetries: 2 } : {});
    });
    invalidateMiscDashboardCache();
    return result;
  });
}

function collectMiniGameWearableRefs(value, refs = new Map(), depth = 0, seen = new Set()) {
  if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) {
    return refs;
  }
  seen.add(value);

  const addRefs = (type, rawIds) => {
    const ids = Array.isArray(rawIds) ? rawIds : [rawIds];
    for (const rawId of ids) {
      const id = Number(rawId);
      if (Number.isInteger(id) && id > 0) {
        refs.set(`${type}:${id}`, { type, id });
      }
    }
  };

  if (Array.isArray(value)) {
    for (const item of value) {
      collectMiniGameWearableRefs(item, refs, depth + 1, seen);
    }
    return refs;
  }

  addRefs("clothing", value.clothingId);
  addRefs("clothing", value.clothingIds);
  addRefs("tattoo", value.tattooId);
  addRefs("tattoo", value.tattooIds);

  for (const item of Object.values(value)) {
    if (item && typeof item === "object") {
      collectMiniGameWearableRefs(item, refs, depth + 1, seen);
    }
  }
  return refs;
}

function resolveMiniGameWearableRefs(refs, catalog = null) {
  const items = catalog && Array.isArray(catalog.items)
    ? catalog.items
    : Array.isArray(catalog)
      ? catalog
      : [];
  const catalogByKey = new Map(
    items
      .filter((item) => item && item.type && Number(item.id) > 0)
      .map((item) => [`${item.type}:${Number(item.id)}`, item]),
  );
  const uniqueRefs = new Map();
  for (const ref of Array.isArray(refs) ? refs : []) {
    const type = ref && ref.type === "tattoo" ? "tattoo" : ref && ref.type === "clothing" ? "clothing" : null;
    const id = Number(ref && ref.id);
    if (type && Number.isInteger(id) && id > 0) {
      uniqueRefs.set(`${type}:${id}`, { type, id });
    }
  }
  return [...uniqueRefs.values()].map((ref) => {
    const item = catalogByKey.get(`${ref.type}:${ref.id}`) || {};
    return {
      type: ref.type,
      id: ref.id,
      name: item.name ? String(item.name) : ref.type === "tattoo" ? `Наколка #${ref.id}` : `Вещь #${ref.id}`,
      setName: item.setName ? String(item.setName) : null,
      imageUrl: item.imageUrl || item.cardPreviewUrl || null,
      zone: Number.isInteger(Number(item.zone)) ? Number(item.zone) : null,
    };
  });
}

function resolveMiniGameWearableRewards(value, catalog = null) {
  return resolveMiniGameWearableRefs([...collectMiniGameWearableRefs(value).values()], catalog);
}

function normalizeMiniGameWearableInventory(value) {
  const payload = unwrapMiniGamePayload(value);
  const normalizeIds = (items) => new Set(
    (Array.isArray(items) ? items : [])
      .map((item) => Number(item && typeof item === "object" ? item.id : item))
      .filter((id) => Number.isInteger(id) && id > 0),
  );
  return {
    clothing: normalizeIds(payload.ownedClothing),
    tattoo: normalizeIds(payload.ownedTattoos),
  };
}

async function loadMiniGameWearableInventory(client) {
  const response = await client.get("/api/clothing/inventory");
  if (!isSuccessfulGameResponse(response)) {
    throw new Error(`Wearable inventory returned HTTP ${response.status}`);
  }
  return normalizeMiniGameWearableInventory(response);
}

function buildMiniGameWearableInventoryDelta(before, after) {
  const refs = [];
  for (const type of ["clothing", "tattoo"]) {
    const beforeIds = before && before[type] instanceof Set ? before[type] : new Set();
    const afterIds = after && after[type] instanceof Set ? after[type] : new Set();
    for (const id of afterIds) {
      if (!beforeIds.has(id)) {
        refs.push({ type, id });
      }
    }
  }
  return refs;
}

function normalizeMiniGameOutcome(data, catalog = null, options = {}) {
  const payload = unwrapMiniGamePayload(data);
  const result = payload.result && typeof payload.result === "object" ? payload.result : {};
  const cards = payload.cards
    || payload.hand
    || payload.lastCards
    || (payload.activeHand && payload.activeHand.cards)
    || (payload.card1 && payload.card2 ? [payload.card1, payload.card2] : null)
    || (result.card1 && result.card2 ? [result.card1, result.card2] : null)
    || [];
  const reward = payload.reward
    || payload.rewards
    || payload.randomRewards
    || payload.prize
    || payload.loot
    || payload.granted
    || payload.Granted
    || payload.rewardId
    || result.reward
    || payload.result
    || null;
  return {
    message: payload.message || payload.error || payload.resultText || payload.handLabel || payload.lastBestHandLabel
      || (result.pair ? `Комбинация ${result.pair}` : payload.banked ? `Сохранено ${payload.points || 0} очков`
        : typeof payload.win === "boolean" ? (payload.win ? "Победа" : "Партия завершена без победы")
          + (Number.isFinite(payload.score) ? ` · ${payload.score.toLocaleString("ru-RU")} очков` : "") : null),
    cards: Array.isArray(cards) ? cards : [],
    reward,
    ...(typeof payload.win === "boolean" ? { win: payload.win } : {}),
    rewardWearables: resolveMiniGameWearableRewards([payload, result, reward], catalog),
    newWearables: resolveMiniGameWearableRefs(options.newWearables, catalog),
    pending: payload.pending || null,
  };
}

function enrichMiniGameHistoryEntry(entry, catalog) {
  // Bag entries already include the awarded item's name and preview from the game.
  if (!entry || typeof entry !== "object" || entry.bagTitle || !entry.outcome || typeof entry.outcome !== "object") {
    return entry;
  }
  const existingRewardWearables = Array.isArray(entry.outcome.rewardWearables)
    ? entry.outcome.rewardWearables
    : Array.isArray(entry.outcome.wearables)
      ? entry.outcome.wearables
      : [];
  const rewardWearableRefs = existingRewardWearables.map((item) => (
    item && item.type === "tattoo"
      ? { tattooId: item.id }
      : { clothingId: item && item.id }
  ));
  const newWearableRefs = (Array.isArray(entry.outcome.newWearables) ? entry.outcome.newWearables : [])
    .map((item) => ({ type: item && item.type, id: item && item.id }));
  const { wearables: legacyWearables, ...outcome } = entry.outcome;
  void legacyWearables;
  return {
    ...entry,
    outcome: {
      ...outcome,
      rewardWearables: resolveMiniGameWearableRewards([entry.outcome.reward, rewardWearableRefs], catalog),
      newWearables: resolveMiniGameWearableRefs(newWearableRefs, catalog),
    },
  };
}

async function loadMiniGameWearableCatalog() {
  if (miscMiniGameWearableCatalogCache !== undefined) {
    return miscMiniGameWearableCatalogCache;
  }
  try {
    miscMiniGameWearableCatalogCache = await readWearableCatalogCache({ allowStale: true });
  } catch (error) {
    miscMiniGameWearableCatalogCache = null;
    logEvent("ui-service", "Mini-game wearable rewards will use IDs because the catalog cache could not be read", {
      error: error && error.message,
    });
  }
  return miscMiniGameWearableCatalogCache;
}

// Old versions wrote a single unowned file. Never assign those results to
// whichever account happens to open the dashboard first after an update.
function miniGameHistoryPath(accountId) {
  return accountId ? getAccountArtifactPath(accountId, "misc-minigame-history.json") : MISC_MINIGAME_HISTORY_PATH;
}

async function loadMiniGameHistory(accountId) {
  const parsed = await readLocalJson(miniGameHistoryPath(accountId), []);
  if (!Array.isArray(parsed) || !parsed.length) return [];
  const catalog = await loadMiniGameWearableCatalog();
  return parsed.slice(0, 100).map((entry) => enrichMiniGameHistoryEntry(entry, catalog));
}

async function appendMiniGameHistory(result, accountId, bag) {
  const historyPath = miniGameHistoryPath(accountId);
  const catalog = await loadMiniGameWearableCatalog();
  const entry = {
    at: new Date().toISOString(),
    action: result.action,
    ok: result.ok,
    outcome: normalizeMiniGameOutcome(result.data, catalog, {
      newWearables: result.newWearables,
    }),
  };
  if (bag && result.ok) {
    entry.bagTitle = bag.title;
    entry.outcome = sanitizeSensitive(gameBagOutcome(result.data, entry.outcome));
  }
  try {
    await withLocalFileLock(historyPath, async () => {
      const history = await readLocalJson(historyPath, []);
      const previous = Array.isArray(history) ? history.slice(0, 99) : [];
      await writeLocalJson(historyPath, [entry, ...previous]);
    });
  } catch (error) {
    if (!bag || !result.ok) throw error;
    // The game has already charged the matches. Keep the receipt on screen.
    entry.historyUnavailable = true;
    logEvent("ui-service", "Could not save game bag history", { action: result.action, code: error.code });
  }
  return entry;
}

function collectMiniGameRewardAmounts(value, output = {}, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return output;
  if (Array.isArray(value)) {
    value.forEach((item) => collectMiniGameRewardAmounts(item, output, depth + 1));
    return output;
  }
  if (typeof value !== "object") return output;
  const type = value.currencyType ?? value.currency ?? value.type;
  if (typeof type === "string" && /^[a-z][a-z0-9_]{0,40}$/i.test(type) && !Object.hasOwn(Object.prototype, type)
    && Number.isFinite(value.amount)) {
    output[type] = (output[type] || 0) + value.amount;
    return output;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (
      typeof nested === "number"
      && Number.isFinite(nested)
      && nested !== 0
      && !/id$|level|index|chance|percent|status/i.test(key) && !Object.hasOwn(Object.prototype, key)
    ) {
      output[key] = (output[key] || 0) + nested;
    } else {
      collectMiniGameRewardAmounts(nested, output, depth + 1);
    }
  }
  return output;
}

function buildMiniGameDailyStats(history = []) {
  const days = new Map();
  for (const entry of Array.isArray(history) ? history : []) {
    const timestamp = Date.parse(entry && entry.at || "");
    const action = String(entry && entry.action || "");
    const kind = getMiniGameActionKind(action);
    if (!Number.isFinite(timestamp) || !kind) continue;
    const dayKey = getMoscowDateKey(new Date(timestamp));
    const mapKey = `${dayKey}:${kind}`;
    const current = days.get(mapKey) || {
      dayKey,
      kind,
      actions: 0,
      successes: 0,
      wearables: 0,
      rewards: {},
    };
    current.actions += 1;
    if (entry.ok !== false) {
      if (/^(?:(?:katala|poker|dice)-finish(?:-auto)?|katala-(?:auto|zaruba)|(?:wheel|fartovy)-spin(?:-auto|-zaruba)?)$/.test(action)) {
        current.rounds = (current.rounds || 0) + 1;
        if (kind === "dice" && typeof entry.outcome?.win === "boolean") {
          current.wins = (current.wins || 0) + Number(entry.outcome.win);
          current.losses = (current.losses || 0) + Number(!entry.outcome.win);
        }
      }
      current.successes += 1;
      const outcome = entry.outcome && typeof entry.outcome === "object" ? entry.outcome : {};
      current.wearables += (Array.isArray(outcome.newWearables) ? outcome.newWearables.length : 0);
      collectMiniGameRewardAmounts(outcome.reward, current.rewards);
    }
    days.set(mapKey, current);
  }
  return [...days.values()].sort((left, right) => right.dayKey.localeCompare(left.dayKey) || left.kind.localeCompare(right.kind));
}

function recentGameEntries(history) {
  // Keep the 30 journal rows plus up to five recent results for each quieter game.
  const counts = new Map();
  return history.filter((entry, index) => {
    const kind = getMiniGameActionKind(entry.action);
    const count = counts.get(kind) || 0;
    counts.set(kind, count + 1);
    return index < 30 || Boolean(kind && count < 5);
  });
}

async function loadMiscDashboard(sessionPath, section, accountId, game) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, accountId);
    const readOptions = { throttle: false };
    const include = (name) => section === "all" || section === name;
    // The calendar and the mini-games share one read of the wallet in the combined view.
    let wallet;
    const readWallet = () => wallet ||= client.players.init({ ...readOptions, rateLimitRetries: 1 })
      .then(response => isSuccessfulGameResponse(response) ? getGamePayload(response) : null)
      .catch(() => null);
    const sections = await Promise.all([
      include("stashes") && loadStashPanel(client, selfUserId, readOptions),
      include("deals") && loadMonthlyPanel(client, sessionPath, selfUserId, readOptions, readWallet),
      include("games") && loadMiniGamePanel(client, sessionPath, selfUserId, readOptions, readWallet, game),
    ]);
    return Object.assign({ selfUserId, generatedAt: new Date().toISOString() }, ...sections.filter(Boolean));
  });
}

async function loadStashPanel(client, selfUserId, readOptions) {
  const [collectionResponse, previousSale] = await Promise.all([
    client.collection.full(selfUserId, readOptions),
    loadLastVparitResult(selfUserId),
  ]);
  const stashes = inspectStashes(collectionResponse);
  stashes.estimatedDurationMs = stashes.totals.readyCollections * miscVparitRuntime.defaultIntervalMs;
  const vparit = recoverLegacyVparitView(buildVparitRuntimeView(selfUserId, previousSale), stashes);
  return { stashes, vparit };
}

async function loadMonthlyPanel(client, sessionPath, selfUserId, readOptions, readWallet) {
  const [response, settings] = await Promise.all([
    client.get("/api/monthly/state", readOptions),
    ensureMiscAutomationLoaded(sessionPath),
  ]);
  const automation = buildMiscAutomationView(settings);
  checkGameAccount(selfUserId, automation.accountId);
  const payload = getGamePayload(response);
  if (!isSuccessfulGameResponse(response) || !payload || (payload.active !== false && !Array.isArray(payload.global?.days))) {
    throw new Error("Игра не вернула календарь. Обновите Делюги.");
  }
  const requirements = collectMonthlyEnergyRequirements(response, automation);
  if (!payload.active || (!requirements.masterIds.length && !requirements.prisonIds.length)) {
    return { monthly: normalizeMonthlyDashboard(response, automation) };
  }
  // An unavailable estimate shouldn't block rewards or the actual daily task.
  const [init, podogrevResponse, businessResponse, sources] = await Promise.all([
    readWallet(),
    client.podogrev.status(readOptions).catch(() => null),
    requirements.prisonIds.length ? client.business.all(readOptions).catch(() => null) : null,
    loadMonthlyEnergySources(client, requirements, selfUserId).catch(() => null),
  ]);
  const analysis = {
    ...sources,
    energy: Number(init?.energy || 0),
    maxEnergy: Number(init?.maxEnergy || 0),
    business: normalizeBusinessDashboard(businessResponse),
    ...freeEnergyBudget(init || {}, normalizePodogrevDashboard(podogrevResponse), millisecondsUntilNextGameDay()),
    energyUnknown: !init || !sources,
  };
  return { monthly: normalizeMonthlyDashboard(response, automation, analysis) };
}

async function loadMiniGamePanel(client, sessionPath, selfUserId, readOptions, readWallet, selected) {
  const include = kind => !selected || kind === selected;
  const readGame = async (kind, endpoint) => {
    if (!include(kind)) return null;
    try { return await client.get(endpoint, readOptions); }
    catch { return { ok: false, data: null }; }
  };
  const [
    cardResponse, pokerResponse, pokerDailyResponse, slotsResponse, wheelResponse, diceResponse,
    diceBetsResponse, pokerPayoutsResponse, wallet, fartovyAutoSpin, miniGameHistory,
  ] = await Promise.all([
    readGame("katala", "/api/card/state"),
    readGame("poker", "/api/poker/state"),
    readGame("poker", "/api/poker/daily/status"),
    readGame("fartovy", "/api/slots-game/info"),
    readGame("wheel", "/api/wheel/state"),
    readGame("dice", "/api/dice/state"),
    readGame("dice", "/api/dice/bets"),
    readGame("poker", "/api/poker/hand-payouts"),
    include("katala") || include("poker") ? readWallet() : null,
    include("fartovy") ? loadFartovyAutoSpinSettings(sessionPath) : null,
    loadMiniGameHistory(selfUserId),
  ]);
  const init = wallet || {};
  const fartovy = getMiniGameState(unwrapMiniGamePayload(slotsResponse));
  const cardPayload = unwrapMiniGamePayload(cardResponse);
  const katala = { ...cardPayload, ...getMiniGameState(cardPayload) };
  const poker = unwrapMiniGamePayload(pokerResponse);
  const available = (response, game) => isSuccessfulGameResponse(response)
    && Object.keys(game).length > 0 && game.available !== false && game.ok !== false && !game.error;
  const dice = getMiniGameState(unwrapMiniGamePayload(diceResponse));
  const wheel = getMiniGameState(unwrapMiniGamePayload(wheelResponse));
  const miniGameBalances = normalizeMiniGameBalances({
    currencies: init.currencies,
    fartovy,
    katala,
    poker,
    wheel,
    dice,
  });
  const games = {
    fartovy: {
      ...fartovy,
      available: available(slotsResponse, fartovy),
      grassPriceRubles: 1,
      betMin: 1,
      betMax: 10,
      balances: miniGameBalances.fartovy,
      autoSpin: fartovyAutoSpin,
    },
    katala: { ...katala, ...miniGameRules.katalaAvailability(katala), available: available(cardResponse, katala), balances: miniGameBalances.katala },
    poker: {
      ...poker,
      available: available(pokerResponse, poker),
      daily: unwrapMiniGamePayload(pokerDailyResponse),
      balances: miniGameBalances.poker,
      payouts: unwrapMiniGamePayload(pokerPayoutsResponse).rows || [],
    },
    wheel: { ...wheel, available: available(wheelResponse, wheel), balances: miniGameBalances.wheel, ticketPriceRubles: 10 },
    dice: {
      ...dice,
      balances: miniGameBalances.dice,
      available: available(diceResponse, dice),
      bets: unwrapMiniGamePayload(diceBetsResponse).bets || [],
    },
  };
  return {
    ...(selected ? { refreshedGame: selected } : {}),
    miniGames: {
      ...(selected ? { [selected]: games[selected] } : games),
      automation: buildMiniGameAutomationView(),
      history: recentGameEntries(miniGameHistory),
      dailyStats: buildMiniGameDailyStats(miniGameHistory),
    },
  };
}

function withLiveMiscRuntime(payload) {
  if (!payload || typeof payload !== "object") {
    return payload;
  }

  return {
    ...payload,
    vparit: payload.stashes
      ? recoverLegacyVparitView(buildVparitRuntimeView(payload.selfUserId, payload.vparit?.lastResult), payload.stashes)
      : payload.vparit,
    miniGames: payload.miniGames
      ? {
          ...payload.miniGames,
          automation: buildMiniGameAutomationView(),
        }
      : payload.miniGames,
  };
}

function invalidateMiscDashboardCache() {
  miscDashboardCache.clear();
  miscDashboardInflight.clear();
}

async function getMiscDashboard(options = {}, sessionPath) {
  const section = options.section || "all";
  if (!["all", "stashes", "deals", "games"].includes(section)) throw new Error("Неизвестный раздел.");
  const resolvedSessionPath = resolveSessionPath(sessionPath);
  const accountId = getSessionUserId(await loadSessionSnapshot(resolvedSessionPath));
  if (!accountId) throw new Error("Сначала выберите аккаунт.");
  if (options.game) {
    if (section !== "games" || !["katala", "poker", "wheel", "dice", "fartovy"].includes(options.game)) {
      throw new Error("Неизвестная игра.");
    }
    return loadMiscDashboard(resolvedSessionPath, section, accountId, options.game);
  }
  const forceRefresh = toBool(options.refresh ?? options.forceRefresh, false);
  const belongsToAccount = entry => entry?.sessionPath === resolvedSessionPath && entry.accountId === accountId;
  const cached = miscDashboardCache.get(section);
  const pending = miscDashboardInflight.get(section);
  if (!forceRefresh && belongsToAccount(pending)) return withLiveMiscRuntime(await pending.promise);
  if (!forceRefresh && belongsToAccount(cached) && Date.now() - cached.loadedAt < MISC_DASHBOARD_CACHE_TTL_MS
    && !miniGameRules.gameRunEnded(cached.payload.miniGames?.automation, buildMiniGameAutomationView())) {
    return withLiveMiscRuntime(cached.payload);
  }
  const promise = loadMiscDashboard(resolvedSessionPath, section, accountId);
  miscDashboardInflight.set(section, { sessionPath: resolvedSessionPath, accountId, promise });
  try {
    const payload = await promise;
    if (miscDashboardInflight.get(section)?.promise === promise) {
      miscDashboardCache.set(section, { sessionPath: resolvedSessionPath, accountId, loadedAt: Date.now(), payload });
    }
    return withLiveMiscRuntime(payload);
  } finally {
    if (miscDashboardInflight.get(section)?.promise === promise) miscDashboardInflight.delete(section);
  }
}

async function loadLootContainerWearableCatalog() {
  if (lootContainerWearableCatalogCache !== undefined) {
    return lootContainerWearableCatalogCache;
  }
  try {
    lootContainerWearableCatalogCache = await readWearableCatalogCache({ allowStale: true });
  } catch (error) {
    lootContainerWearableCatalogCache = null;
    logEvent("ui-service", "Loot container wearables will use server data because the catalog cache could not be read", {
      error: error && error.message,
    });
  }
  return lootContainerWearableCatalogCache;
}

async function loadLootContainersWithClient(client, options = {}) {
  const read = async operation => {
    try { return await operation(); }
    catch (error) {
      if (error?.code === "AUTH_SESSION_CHANGED") throw error;
      return { ok: false, status: 0 };
    }
  };
  const needParcel = options.only !== "baul";
  const needBaul = options.only !== "parcel";
  const [parcelResponse, baulResponse, initResponse] = await Promise.all([
    needParcel ? read(() => client.parcels.status({ rebuild: toBool(options.rebuild, false) })) : null,
    needBaul ? read(() => client.bauls.status()) : null,
    needBaul ? read(() => client.players.init()) : null,
  ]);
  const dashboard = buildLootContainersDashboard({
    parcelStatus: parcelResponse && getGamePayload(parcelResponse),
    baulStatus: baulResponse && getGamePayload(baulResponse),
    playerInit: isSuccessfulGameResponse(initResponse) ? getGamePayload(initResponse) : null,
  });
  dashboard.baul.pending = enrichLootRewardsWithCatalog(dashboard.baul.pending, options.catalog || null);
  for (const [result, target] of [[parcelResponse, dashboard.parcel], [baulResponse, dashboard.baul]]) {
    if (!isSuccessfulGameResponse(result)) {
      target.ok = false;
      target.canOpen = false;
    }
  }
  return dashboard;
}

function accountLootDashboard(selfUserId, dashboard, journal, catalog) {
  const history = journal.history.slice(0, 20).map(entry => enrichLootContainerEntryWithCatalog(entry, catalog));
  return { ...dashboard, selfUserId, lastOpen: history[0] || null, history, stats: journal.stats };
}

async function getLootContainersDashboard(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, options.expectedAccountId);
    const [catalog, journal] = await Promise.all([
      loadLootContainerWearableCatalog(),
      readLootHistory(getAccountArtifactPath(selfUserId, "loot-containers.json")),
    ]);
    const dashboard = await loadLootContainersWithClient(client, { rebuild: options.rebuild, catalog });
    return accountLootDashboard(selfUserId, dashboard, journal, catalog);
  });
}

function getLootContainerBlockedReason(kind, dashboard, options = {}) {
  const target = dashboard[kind];
  if (!target.ok) return kind === "parcel" ? "parcel_status_unavailable" : "baul_status_unavailable";
  if (options.expectedPreview != null && target.previewKey !== options.expectedPreview) return "preview_changed";
  if (kind === "parcel") return target.canOpen ? null : "not_enough_stew";
  if (!target.active) return "baul_not_active";
  if (!target.pending?.items.length) return "baul_no_pending_rewards";
  if (target.canAfford == null) return "soap_balance_unavailable";
  if (target.canAfford === false) return "not_enough_soap";
  if (target.belowMaxLevel && !toBool(options.allowBelowMax, false)) return "baul_below_max_level";
  return null;
}

async function openLootWithClient({ client, selfUserId }, options = {}) {
  const kind = String(options.kind || "").trim().toLowerCase();
  if (!["parcel", "baul"].includes(kind)) throw new Error("Выберите посылку или баул.");
  const dryRun = toBool(options.dryRun, true);
  if (!dryRun && (!toBool(options.confirmed, false) || !options.expectedPreview || !options.expectedAccountId)) {
    throw new Error("Обновите содержимое и подтвердите открытие.");
  }
  checkGameAccount(selfUserId, options.expectedAccountId);
  const file = getAccountArtifactPath(selfUserId, "loot-containers.json");
  return withLocalFileLock(file, async () => {
    const [catalog, journal] = await Promise.all([loadLootContainerWearableCatalog(), readLootHistory(file)]);
    const before = await loadLootContainersWithClient(client, { only: dryRun ? null : kind, catalog });
    const blockedReason = getLootContainerBlockedReason(kind, before, options);
    const target = before[kind];
    const summary = { kind, dryRun, opened: false, cost: target.cost, before };
    if (dryRun || blockedReason) {
      return { ...summary, reason: blockedReason || "preview", dashboard: before };
    }

    if (typeof options.stillAuthorized === "function" && !await options.stillAuthorized()) {
      return { ...summary, reason: "settings_changed", dashboard: before };
    }
    const noRetry = { retryOnRateLimit: false, retryOnAuth: false, rateLimitRetries: 0 };
    const response = kind === "parcel"
      ? await client.parcels.open(noRetry)
      : await client.bauls.open(target.baulId, noRetry);
    const result = enrichLootContainerEntryWithCatalog(
      kind === "parcel"
        ? normalizeParcelOpenResult(getGamePayload(response))
        : normalizeBaulOpenResult(getGamePayload(response), target.cost.amount),
      catalog,
    );
    if (!isSuccessfulGameResponse(response) || !result.success) {
      return { ...summary, reason: result.error || "opening_rejected", result, dashboard: before };
    }

    // The game has already charged the player. Preserve that fact even if
    // saving a local receipt or refreshing balances fails afterwards.
    const receipt = {
      kind, openedAt: result.openedAt, levelBefore: kind === "baul" ? target.level : null,
      spent: result.spent, remaining: result.remaining || null, rewards: result.rewards, tattooSets: result.tattooSets || [],
    };
    let saved;
    let warning = null;
    try {
      saved = await recordLootReceipt(file, journal, receipt);
    } catch {
      saved = { ...journal, history: [receipt, ...journal.history] };
      warning = "Игра выдала награду. Не удалось сохранить запись в журнале Pbot.";
    }
    const dashboard = await loadLootContainersWithClient(client, { catalog }).catch(() => ({
      parcel: { ok: false, canOpen: false }, baul: { ok: false, canOpen: false },
    }));
    return {
      ...summary, opened: true, reason: "opened", result, warning,
      dashboard: accountLootDashboard(selfUserId, dashboard, saved, catalog),
    };
  });
}

async function openLootContainer(options = {}, sessionPath) {
  return withContext(sessionPath, context => openLootWithClient(context, options));
}

async function getWearableCollection(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const optional = async route => {
      try {
        const reply = await client.get(route);
        return isSuccessfulGameResponse(reply) ? getGamePayload(reply) : null;
      } catch (error) {
        if (error?.code === "AUTH_SESSION_CHANGED") throw error;
        return null;
      }
    };
    const bossCatalog = await loadFallbackCatalog();
    const [catalog, inventory, bossBootstrap, cameraCatalog] = await Promise.all([
      loadWearableCatalog(client, {
        bossIds: bossCatalog?.bosses.map(boss => boss.id),
        allowStale: true,
        refreshOld: true,
        forceRefresh: toBool(options.forceRefresh ?? options.refresh, false),
      }),
      loadWearableInventory(client, { accountKey: selfUserId }),
      optional("/api/boss/bootstrap"),
      optional("/api/camera/all"),
    ]);
    return {
      ...buildWearableCollectionDashboard(catalog, inventory, {
        bossPlayerStats: bossBootstrap?.playerStats || null,
        bossCatalog, cameras: cameraCatalog?.cameras,
      }),
      selfUserId,
      inventoryOutdated: Boolean(inventory.outdated),
    };
  });
}

async function getPodogrevStatus(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => readFriendHeat(client, selfUserId));
}

async function collectPodogrev(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const result = await handleFriendHeat(client, selfUserId, "collect", options);
    if (!result.dryRun) economyStatusCache.delete(String(selfUserId));
    return result;
  });
}

async function sendPodogrev(options = {}, sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => handleFriendHeat(client, selfUserId, "send", options));
}

async function getFriendsList(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client }) => {
    const response = await client.friends.list();
    return response.data;
  });
}

function buildZarubaQueueTaskMetadata(task) {
  const execution = task && task.execution && typeof task.execution === "object"
    ? task.execution
    : {};
  return {
    taskLabel: task && task.label || null,
    strategy: execution.strategy || null,
    objective: task && task.objective || execution.objective || null,
    taskRequiredAmount: asNonNegativeInt(task && task.requiredAmount, 0),
    taskCurrentAmount: asNonNegativeInt(task && task.currentAmount, 0),
    plannedSteps: asNonNegativeInt(execution.steps, 0),
    plannedEnergy: asNonNegativeInt(execution.energy, 0),
    plannedPoints: asNonNegativeInt(execution.points, 0),
    plannedDamage: asNonNegativeInt(execution.plannedDamage, asNonNegativeInt(execution.remaining, 0)),
    profitRespect: asNonNegativeInt(execution.profitRespect, 0),
    waitingForProfit: execution.strategy === "wait_profit",
    planMode: execution.modeKey || null,
    imageUrl: task && task.imageUrl || execution.imageUrl || null,
    zarubaObjective: task && task.objective || execution.objective || null,
  };
}

async function loadLiveZarubaTaskWithClient(client, serverTaskId) {
  const normalizedTaskId = String(serverTaskId || "").trim();
  if (!normalizedTaskId || !client.zaruba || typeof client.zaruba.state !== "function") {
    return { checked: false, task: null };
  }
  const response = await client.zaruba.state();
  if (!isZarubaStateResponse(response)) {
    return { checked: false, task: null };
  }
  const state = normalizeZarubaState(response);
  if (!describeZarubaRound(state).active) return { checked: true, task: null };
  const tasks = normalizeZarubaTasks(state.active);
  if (!tasks.length) return { checked: false, task: null };
  return {
    checked: true,
    task: tasks.find((task) => String(task.taskId || "") === normalizedTaskId) || null,
  };
}

async function reconcileZarubaQueues(tasks = [], sessionPath) {
  const activeTasks = new Map(
    (Array.isArray(tasks) ? tasks : [])
      .filter((task) => task && task.taskId && !task.completed)
      .map((task) => [String(task.taskId), task]),
  );
  const prisonState = await getPrisonAutomationState(sessionPath);
  const reconcilePrisons = queue => queue.flatMap((item) => {
    if (String(item.origin || "") !== "zaruba") return [item];
    const task = activeTasks.get(String(item.serverTaskId || ""));
    if (!task || task.execution?.queueable === false) return [];
    return [{
      ...item,
      targetId: task.targetId || item.targetId,
      isDay: task.execution?.isDay ?? task.isDay ?? item.isDay,
      ...buildZarubaQueueTaskMetadata(task),
    }];
  });
  const prisonQueue = reconcilePrisons(prisonState.queue || []);
  let savedPrison = prisonState;
  if (JSON.stringify(prisonQueue) !== JSON.stringify(prisonState.queue || [])) {
    savedPrison = await updatePrisonAutomation({ queue: reconcilePrisons, expectedAccountId: prisonState.accountId }, sessionPath);
  }

  const bossState = await getBossAutomationState(sessionPath);
  const bossQueue = (bossState.queue || []).flatMap((item) => {
    const origin = String(item.origin || "");
    // Legacy background-created boss entries are removed once. Boss tasks are
    // now added only by an explicit user action and always after the user's queue.
    if (origin === "zaruba") return [];
    if (!origin.includes("zaruba") || !item.serverTaskId) return [item];
    const task = activeTasks.get(String(item.serverTaskId || ""));
    if (!task || task.kind !== "boss" || task.execution?.queueable === false) {
      const normalized = { ...item, origin: "manual" };
      for (const key of [
        "serverTaskId",
        "taskLabel",
        "taskRequiredAmount",
        "taskCurrentAmount",
        "plannedDamage",
        "zarubaObjective",
        "strategy",
        "objective",
      ]) {
        delete normalized[key];
      }
      return [normalized];
    }
    return [{
      ...item,
      ...buildZarubaQueueTaskMetadata(task),
    }];
  });
  let savedBoss = bossState;
  if (JSON.stringify(bossQueue) !== JSON.stringify(bossState.queue || [])) {
    savedBoss = await updateBossAutomation({
      queue: bossQueue,
      queueBaseRevision: bossState.queueRevision,
    }, sessionPath);
  }
  return {
    prison: {
      before: (prisonState.queue || []).length,
      after: (savedPrison.queue || []).length,
    },
    boss: {
      before: (bossState.queue || []).length,
      after: (savedBoss.queue || []).length,
    },
  };
}

async function executeZarubaDirectTask(task, options = {}, dependencies = {}) {
  const miniRequest = dependencies.performMiniGameRequest || performMiniGameRequest;
  const strategy = task && task.execution ? task.execution.strategy : null;
  const miniGameKind = strategy === "fartovy_spin"
    ? "fartovy"
    : strategy === "wheel_spin"
      ? "wheel"
      : strategy === "katala_cheap"
        ? "katala"
        : null;
  if (miniGameKind && options.serializedMiniGameKind !== miniGameKind) {
    if (getMiniGameAutomationRuntime(miniGameKind).running) {
      return {
        ok: true,
        executed: false,
        type: miniGameKind,
        reason: `${miniGameKind}_automation_running`,
      };
    }
    return runMiniGameSerialized(miniGameKind, () => executeZarubaDirectTask(task, {
      ...options,
      serializedMiniGameKind: miniGameKind,
    }, dependencies));
  }
  return (dependencies.withContext || withContext)(options.sessionPath, async ({ client, selfUserId }) => {
    if (strategy === "podogrev_free") {
      return collectPodogrevForActiveZaruba(client, selfUserId);
    }
    if (["collect_profit_first", "wait_profit"].includes(strategy)) {
      const status = normalizeBusinessDashboard(await client.business.all());
      if (!status.canCollect) {
        return { ok: true, executed: false, reason: "profit_not_ready", status };
      }
      const profitGate = await getZarubaProfitCollectionGate(client);
      if (!profitGate.canCollect) {
        return { ok: true, executed: false, reason: profitGate.reason, status, zaruba: profitGate };
      }
      const response = await requestBusinessProfitCollection(client);
      return {
        ok: isSuccessfulGameResponse(response),
        executed: true,
        type: "profit",
        before: status,
        response: sanitizeBossAutomationValue(getGamePayload(response)),
      };
    }
    if (strategy === "friend_send_stash") {
      const requestedCount = Math.max(
        1,
        Math.min(5, Number(task && task.execution && task.execution.remaining) || 1),
      );
      const transfer = await sendDuplicateStashes(client, selfUserId, requestedCount, options.stashRecipientId);
      const successes = transfer.successes.length;
      return {
        ok: successes === requestedCount,
        executed: successes > 0,
        type: "friend_send_stash",
        requestedCount,
        successes,
        failures: transfer.failures.length,
        reason: successes === requestedCount ? null : transfer.reason || "stash_transfer_incomplete",
      };
    }
    if (strategy === "friend_harknut") {
      const requestedCount = Math.max(
        1,
        Math.min(5, Number(task && task.execution && task.execution.remaining) || 1),
      );
      const interaction = await performMonthlyInteraction(
        client,
        selfUserId,
        "Harknut",
        requestedCount,
      );
      return {
        ok: interaction.successes.length > 0,
        executed: interaction.successes.length > 0,
        type: "friend_harknut",
        requestedCount,
        successes: interaction.successes.length,
        failures: interaction.failures.length,
        reason: interaction.successes.length > 0 ? null : "no_available_interaction_targets",
      };
    }
    if (strategy === "friend_fight") {
      const requestedCount = Math.max(
        1,
        Math.min(5, Number(task && task.execution && task.execution.remaining) || 1),
      );
      const interaction = await performMonthlyInteraction(
        client,
        selfUserId,
        "Fight",
        requestedCount,
      );
      return {
        ok: interaction.successes.length === requestedCount,
        executed: interaction.successes.length > 0,
        type: "friend_fight",
        requestedCount,
        successes: interaction.successes.length,
        failures: interaction.failures.length,
        reason: interaction.successes.length === requestedCount ? null : "no_available_interaction_targets",
      };
    }
    if (strategy === "fartovy_spin") {
      const requestedCount = Math.max(
        1,
        Math.min(5, Number(task && task.execution && task.execution.remaining) || 1),
      );
      if (
        options.serializedMiniGameKind !== "fartovy"
        && getMiniGameAutomationRuntime("fartovy").running
      ) {
        return {
          ok: true,
          executed: false,
          type: "fartovy_spin",
          requestedCount,
          successes: 0,
          reason: "fartovy_automation_running",
        };
      }

      const setBet = await miniRequest(
        client,
        "fartovy-set-bet-zaruba",
        "/api/slots-game/set-bet",
        { bet: 1 },
      );
      if (!setBet.ok) {
        return {
          ok: false,
          executed: true,
          type: "fartovy_spin",
          requestedCount,
          successes: 0,
          reason: getMiniGameFailureMessage(setBet, "slots_set_bet_failed"),
        };
      }

      let state = await getSlotsGameState(client);
      let successes = 0;
      let failure = null;
      if (state.bonusActive) {
        const bonus = await resolveZarubaSlotsBonus(client, state);
        state = bonus.state;
        if (!bonus.ok) failure = bonus.reason;
      }
      while (successes < requestedCount) {
        if (failure) break;
        const availability = getSlotsSpinAvailability(state, 1);
        if (!availability.canSpin) {
          if (!options.slotsBuyMatches) {
            failure = "waiting_free_slots_spin";
            break;
          }
          const reservation = options.reserveRubles
            ? await options.reserveRubles(1, "slots") : { allowed: false, reason: "rubles_purchase_disabled" };
          if (!reservation.allowed) { failure = reservation.reason; break; }
          const bought = await miniRequest(client, "fartovy-buy-zaruba", "/api/slots-game/buy-grass", { amount: 1 });
          if (!bought.ok || bought.data?.ok === false || bought.data?.error) { failure = getMiniGameFailureMessage(bought, "slots_purchase_failed"); break; }
          await reservation.confirm?.();
          state = await getSlotsGameState(client);
          if (!getSlotsSpinAvailability(state, 1).canSpin) { failure = "purchased_matches_not_credited"; break; }
        }
        const spun = await miniRequest(
          client,
          "fartovy-spin-zaruba",
          "/api/slots-game/spin",
          {},
          { rateLimitRetries: 3 },
        );
        if (!spun.ok) {
          failure = getMiniGameFailureMessage(spun, "slots_spin_failed");
          break;
        }
        successes += 1;
        state = await getSlotsGameState(client);
        if (state.bonusActive) {
          const bonus = await resolveZarubaSlotsBonus(client, state);
          state = bonus.state;
          if (!bonus.ok) {
            failure = bonus.reason;
            break;
          }
        }
      }
      return {
        ok: successes === requestedCount,
        executed: successes > 0,
        type: "fartovy_spin",
        requestedCount,
        successes,
        reason: successes === requestedCount ? null : failure || "fartovy_task_incomplete",
      };
    }
    if (strategy === "wheel_spin") {
      let state = await getWheelGameState(client);
      let tickets = Number(state.tickets ?? state.balances?.tickets ?? state.balances?.fortune_tickets) || 0;
      let hasPendingPrize = Boolean(state.pending || state.prizePending || state.hasPendingPrize);
      let settledPrize = false;
      let purchasedTickets = 0;
      let spentRubles = 0;

      if (hasPendingPrize) {
        const choice = await miniRequest(
          client,
          "wheel-cash-zaruba",
          "/api/wheel/prize-choice",
          { choice: "cash" },
        );
        if (!choice.ok) {
          return {
            ok: false,
            executed: true,
            type: "wheel",
            stage: "settle_pending_prize",
            reason: getMiniGameFailureMessage(choice, "wheel_prize_choice_failed"),
          };
        }
        settledPrize = true;
        state = await getWheelGameState(client);
        tickets = Number(state.tickets ?? state.balances?.tickets ?? state.balances?.fortune_tickets) || 0;
        hasPendingPrize = Boolean(state.pending || state.prizePending || state.hasPendingPrize);
      }

      if (tickets <= 0) {
        const rubles = Number(state.rubles ?? state.balances?.rubles) || 0;
        if (rubles < ZARUBA_WHEEL_TICKET_PRICE_RUBLES) {
          return {
            ok: true,
            executed: settledPrize,
            type: "wheel",
            reason: "not_enough_rubles_for_ticket",
            rubles,
            requiredRubles: ZARUBA_WHEEL_TICKET_PRICE_RUBLES,
          };
        }
        const reservation = options.reserveWheelTicket
          ? await options.reserveWheelTicket()
          : { allowed: false, reason: "wheel_purchase_policy_missing" };
        if (!reservation.allowed) {
          return { ok: true, executed: settledPrize, type: "wheel", reason: reservation.reason };
        }
        const purchase = await miniRequest(
          client,
          "wheel-buy-zaruba",
          "/api/wheel/buy-tickets",
          { count: 1 },
        );
        if (!purchase.ok || purchase.data?.ok === false || purchase.data?.error) {
          return {
            ok: false,
            executed: true,
            type: "wheel",
            stage: "buy_ticket",
            reason: getMiniGameFailureMessage(purchase, "wheel_ticket_purchase_failed"),
          };
        }
        await reservation.confirm?.();
        purchasedTickets = 1;
        spentRubles = ZARUBA_WHEEL_TICKET_PRICE_RUBLES;
        state = await getWheelGameState(client);
        tickets = Number(state.tickets ?? state.balances?.tickets ?? state.balances?.fortune_tickets) || 0;
        if (tickets <= 0) {
          return {
            ok: false,
            executed: true,
            type: "wheel",
            stage: "verify_ticket",
            reason: "purchased_ticket_not_credited",
            purchasedTickets,
            spentRubles,
          };
        }
      }

      const result = await miniRequest(client, "wheel-spin-zaruba", "/api/wheel/spin", {});
      if (!result.ok) {
        return {
          ok: false,
          executed: true,
          type: "wheel",
          stage: "spin",
          reason: getMiniGameFailureMessage(result, "wheel_spin_failed"),
          purchasedTickets,
          spentRubles,
        };
      }
      state = await getWheelGameState(client);
      hasPendingPrize = Boolean(state.pending || state.prizePending || state.hasPendingPrize);
      if (hasPendingPrize) {
        const choice = await miniRequest(
          client,
          "wheel-cash-zaruba",
          "/api/wheel/prize-choice",
          { choice: "cash" },
        );
        if (!choice.ok) {
          return {
            ok: false,
            executed: true,
            type: "wheel",
            stage: "settle_spin_prize",
            reason: getMiniGameFailureMessage(choice, "wheel_prize_choice_failed"),
            purchasedTickets,
            spentRubles,
            spun: true,
          };
        }
        settledPrize = true;
      }
      invalidateMiscDashboardCache();
      return {
        ok: true,
        executed: true,
        type: "wheel",
        ticketsBefore: tickets,
        purchasedTickets,
        spentRubles,
        settledPrize,
        spun: true,
        response: sanitizeBossAutomationValue(result.data),
      };
    }
    if (strategy === "katala_cheap") {
      return playKatalaQuestHand(client, {
        action: "katala-zaruba",
        reserveRubles: options.reserveRubles,
        writeHistory: dependencies.appendMiniGameHistory,
      });
    }
    return { ok: false, executed: false, reason: "unsupported_direct_task", strategy };
  });
}

async function prepareZarubaDamageWeapons(client, task, options = {}) {
  const successful = (response) => isSuccessfulGameResponse(response)
    && response.data?.ok !== false && !response.data?.error;
  const bootstrap = await client.bosses.bootstrap();
  if (!successful(bootstrap)) return { ok: false, reason: "weapon_state_unavailable" };
  const remaining = Math.max(0, Number(task.requiredAmount) - Number(task.currentAmount));
  const plan = selectZarubaDamageWeapon(normalizeZarubaWeaponStats(bootstrap), remaining,
    { allowPurchase: options.allowPurchase === true });
  if (!plan.sufficient) return { ok: false, reason: "no_suitable_weapon" };
  if (options.maxWeaponValue != null && plan.priceRubles > options.maxWeaponValue) {
    return { ok: false, reason: "weapon_rule_limit" };
  }
  if (plan.purchaseRubles > 0) {
    const reservation = options.reserveRubles
      ? await options.reserveRubles(plan.purchaseRubles, "weapon") : { allowed: false, reason: "rubles_purchase_disabled" };
    if (!reservation.allowed) return { ok: false, reason: reservation.reason };
    let confirmedRubles = 0;
    for (const [weaponType, count] of Object.entries(plan.purchases)) {
      const bought = await client.bosses.buyWeapon({ weaponType, count }, { rateLimitRetries: 0 });
      if (!successful(bought)) return { ok: false, reason: "weapon_purchase_failed" };
      confirmedRubles += BOSS_CONSUMABLE_PRICES_RUBLES[weaponType] * count;
      await reservation.confirm?.(confirmedRubles);
    }
    const verified = await client.bosses.bootstrap();
    if (!successful(verified)) return { ok: false, reason: "weapon_state_unavailable" };
    const inventory = normalizeZarubaWeaponStats(verified);
    if (plan.weapons.some((weapon) => inventory[weapon.key].count < weapon.uses)) {
      return { ok: false, reason: "purchased_weapons_not_credited" };
    }
  }
  return { ok: true, ...plan };
}

async function enqueueZarubaTask(task, metadata = {}, sessionPath) {
  const serverTaskId = String(task && task.taskId || "").trim();
  const targetId = asPositiveInt(task && task.targetId, null);
  if (!serverTaskId || !targetId) {
    throw new Error("Задание Зарубы не содержит подтверждённые taskId и targetId.");
  }
  const origin = String(metadata.origin || "manual+zaruba");
  const priority = Number(metadata.priority || 0);
  const taskMetadata = buildZarubaQueueTaskMetadata(task);
  let damageHitTypes = task.objective === "damage"
    ? normalizeBossAutomationHitTypes(task.execution && task.execution.hitTypes)
    : [];
  if (task.objective === "damage" && damageHitTypes.length === 0) {
    return { queued: false, reason: "no_suitable_weapon", queue: "boss" };
  }
  if (task.kind === "boss") {
    const current = await getBossAutomationState(sessionPath);
    if ((current.queue || []).some((item) => String(item.serverTaskId || "") === serverTaskId)) {
      return { queued: false, reason: "duplicate", queue: "boss" };
    }
    const existingBossIndex = (current.queue || [])
      .findIndex((item) => Number(item.bossId) === targetId);
    if (existingBossIndex >= 0) {
      if (origin === "zaruba") {
        // Automatic rules do not rewrite a boss already configured by the user.
        return { queued: false, reason: "boss_already_queued", queue: "boss" };
      }
      const queue = [...current.queue];
      const existing = queue[existingBossIndex];
      queue[existingBossIndex] = {
        ...existing,
        serverTaskId,
        origin: "manual+zaruba",
        priority: Number(existing.priority || 0),
        ...taskMetadata,
        ...(task.objective === "damage" && !existing.comboMode ? { hitTypes: damageHitTypes } : {}),
      };
      const saved = await updateBossAutomation({
        queue,
        queueBaseRevision: current.queueRevision,
      }, sessionPath);
      return {
        queued: true,
        reason: "tagged_existing",
        queue: "boss",
        queueItemId: queue[existingBossIndex].queueItemId,
        queueRevision: saved.queueRevision,
      };
    }
    if (task.objective === "damage") {
      const prepared = await withContext(sessionPath, async ({ client }) => {
        const live = await loadLiveZarubaTaskWithClient(client, serverTaskId);
        if (!live.checked) return { ok: false, reason: "zaruba_state_unavailable" };
        if (!live.task || live.task.completed) return { ok: false, reason: "zaruba_task_completed" };
        return prepareZarubaDamageWeapons(client, live.task, {
          allowPurchase: origin === "zaruba", reserveRubles: metadata.reserveRubles,
          maxWeaponValue: metadata.bossRule?.maxWeaponValue,
        });
      });
      if (!prepared.ok) return { queued: false, reason: prepared.reason, queue: "boss" };
      damageHitTypes = normalizeBossAutomationHitTypes(prepared.hitTypes);
    }
    const item = {
      bossId: targetId,
      mode: metadata.bossRule?.mode || null,
      zarubaMaxWeaponValue: metadata.bossRule?.maxWeaponValue ?? null,
      comboMode: "",
      label: task.label || `Заруба · босс #${targetId}`,
      queueItemId: `zaruba-boss-${serverTaskId}`,
      serverTaskId,
      origin,
      priority,
      ...taskMetadata,
      ...(task.objective === "damage" ? { hitTypes: damageHitTypes } : {}),
    };
    const saved = await updateBossAutomation({
      queue: metadata.insertPosition === "front"
        ? [...(current.queue || []).slice(0, current.enabled || current.running ? 1 : 0), item, ...(current.queue || []).slice(current.enabled || current.running ? 1 : 0)]
        : [...(current.queue || []), item],
      queueBaseRevision: current.queueRevision,
    }, sessionPath);
    return { queued: true, queue: "boss", queueItemId: item.queueItemId, queueRevision: saved.queueRevision };
  }
  if (task.kind === "prison" || task.kind === "master") {
    const current = await getPrisonAutomationState(sessionPath);
    if ((current.queue || []).some((item) => String(item.serverTaskId || "") === serverTaskId)) {
      return { queued: false, reason: "duplicate", queue: "prison" };
    }
    const item = {
      queueItemId: `zaruba-${task.kind}-${serverTaskId}`,
      targetType: task.kind,
      targetId,
      isDay: task.isDay !== false,
      repeatCount: 1,
      serverTaskId,
      origin,
      priority,
      ...taskMetadata,
    };
    const saved = await updatePrisonAutomation({
      expectedAccountId: current.accountId,
      queue: queue => queue.some(entry => String(entry.serverTaskId || "") === serverTaskId) ? queue : [item, ...queue],
    }, sessionPath);
    return { queued: true, queue: "prison", queueItemId: item.queueItemId, version: saved.version };
  }
  throw new Error(`Задание ${task.kind} нельзя поставить в существующую очередь.`);
}

const proPrisonFeaturesByAccount = new Map();

async function getProPrisonFeatures(sessionPath, expectedAccountId) {
  const context = await resolvePrisonAutomationAccountContext(sessionPath);
  assertBossAccount(context.accountId, expectedAccountId);
  let service = proPrisonFeaturesByAccount.get(context.accountId);
  if (!service) {
    service = createProPrisonFeatureService({
      stateDir: path.dirname(context.statePath),
      sessionPath: context.sessionPath,
      withContext: (requestedPath, callback) => withContext(requestedPath || context.sessionPath, active => {
        checkGameAccount(active.selfUserId, context.accountId);
        return callback(active);
      }),
      enqueueZarubaTask: (task, metadata) => enqueueZarubaTask(task, metadata, context.sessionPath),
      reconcileZarubaQueues: (tasks) => reconcileZarubaQueues(tasks, context.sessionPath),
      executeZarubaDirectTask: (task, options = {}) => executeZarubaDirectTask(task, {
        ...options,
        sessionPath: context.sessionPath,
      }),
      inviteCollected,
      acceptFriendRequests,
      getLootContainersDashboard: (options, requestedPath) => getLootContainersDashboard(
        { ...options, expectedAccountId: context.accountId }, requestedPath || context.sessionPath),
      openLootContainer: (options, requestedPath) => openLootContainer(
        { ...options, expectedAccountId: context.accountId }, requestedPath || context.sessionPath),
    });
    proPrisonFeaturesByAccount.set(context.accountId, service);
  }
  return service;
}

async function getZarubaDashboard(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getZarubaDashboard(sessionPath);
}

async function loadGameBagGroup(client, mode, { afterOpening = false } = {}) {
  const source = gameBagSources[mode];
  let state = null;
  try {
    const response = await client.get(source.path, { throttle: false, rateLimitRetries: 1 });
    const data = unwrapMiniGamePayload(response);
    const game = getMiniGameState(data);
    if (isSuccessfulGameResponse(response) && response.data?.ok !== false && data.ok !== false
      && !data.error && game.ok !== false && game.success !== false && game.available !== false
      && !game.error && Object.keys(game).length) state = game;
  } catch (error) {
    if (error?.code === "AUTH_SESSION_CHANGED" || (!afterOpening && error?.code === "AUTH_REQUIRED")) throw error;
    // A missing game must not prevent opening bags from another game.
  }
  const running = isMiniGameActionBlockedByAutomation(source.action, buildMiniGameAutomationView());
  const group = gameBagGroup(mode, state, running);
  for (const bag of group.bags) bag.stateVersion = stableVersion(bag);
  return group;
}

async function getBagsDashboard(sessionPath, family) {
  if (family === "games") {
    return withContext(sessionPath, async ({ client, selfUserId }) => {
      const groups = await Promise.all(Object.keys(gameBagSources).map(mode => loadGameBagGroup(client, mode)));
      return { selfUserId, generatedAt: new Date().toISOString(), games: { groups } };
    });
  }
  return (await getProPrisonFeatures(sessionPath)).getBagsDashboard(sessionPath);
}

async function getZarubaAutomationState(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getZarubaAutomation();
}

async function updateZarubaAutomation(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).updateZarubaAutomation(options);
}

async function runZarubaAutomationTick(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).runZarubaAutomationTick(options, sessionPath);
}

async function runZarubaAction(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).runZarubaAction(options, sessionPath);
}

async function openGameBag(options, sessionPath) {
  const { mode, bagId, expectedAccountId, expectedStateVersion } = options;
  if (options.action !== "open" || typeof mode !== "string" || !Object.hasOwn(gameBagSources, mode)) {
    throw new Error("Неизвестная игра или действие с сумкой.");
  }
  const dryRun = options.dryRun === true;
  if (!dryRun && (options.confirmed !== true || !expectedAccountId || !expectedStateVersion)) {
    throw new Error("Обновите сумки и подтвердите стоимость открытия.");
  }
  const source = gameBagSources[mode];
  if (isMiniGameActionBlockedByAutomation(source.action, buildMiniGameAutomationView())) {
    throw new Error("Сначала остановите автоплей этой игры.");
  }
  // Share the game's queue with manual play, quests and autoplay. Recheck
  // the exact offer and its balance after any previous action has finished.
  return runMiniGameSerialized(mode, () => withContext(sessionPath, async ({ client, selfUserId }) => {
    checkGameAccount(selfUserId, expectedAccountId);
    const group = await loadGameBagGroup(client, mode);
    if (group.issue) throw new Error(group.issue);
    const bag = group.bags.find(entry => entry.bagId === bagId);
    if (!bag) throw new Error("Эта сумка больше недоступна. Обновите список.");
    if (bag.lockReason) throw new Error(bag.lockReason);
    if (expectedStateVersion && expectedStateVersion !== bag.stateVersion) {
      throw Object.assign(new Error("Баланс спичек или цена изменились. Проверьте сумку ещё раз."), {
        code: "state_version_mismatch",
      });
    }
    if (!bag.canOpen) throw new Error("Не хватает спичек для открытия.");
    const [pathname, payload] = source.open(Number(bag.bagId));
    if (dryRun) return { executed: false, dryRun: true, bag, pathname, payload };
    const result = await performMiniGameRequest(client, source.action, pathname, payload, { bag });
    invalidateMiscDashboardCache();
    economyStatusCache.delete(String(selfUserId));
    if (!result.ok) throw new Error(`Игра не подтвердила открытие «${bag.title}». Проверьте баланс спичек.`);
    const updated = await loadGameBagGroup(client, mode, { afterOpening: true });
    return { executed: true, bag, group: updated, history: result.history };
  }));
}

async function runBagsAction(options = {}, sessionPath) {
  if (options.family === "games") return openGameBag(options, sessionPath);
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).runBagsAction(options, sessionPath);
}

async function buyBossWeapon(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).buyBossWeapon(options, sessionPath);
}

async function getBarygaShop(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getBarygaShop(sessionPath);
}

async function getGuildDashboard(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getGuildDashboard(sessionPath);
}

async function getBaulAutomationState(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getBaulAutomation();
}

async function updateBaulAutomation(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).updateBaulAutomation(options);
}

async function runBaulAutomationTick(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath, options.expectedAccountId)).runBaulAutomationTick(options, sessionPath);
}

async function getFriendsAutomationState(sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).getFriendsAutomation();
}

async function updateFriendsAutomation(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).updateFriendsAutomation(options);
}

async function runFriendsAutomationTick(options = {}, sessionPath) {
  return (await getProPrisonFeatures(sessionPath)).runFriendsAutomationTick(options, sessionPath);
}

const proPrisonAutomationRuntime = {
  timerId: null,
  running: false,
  lastRunAt: {
    zaruba: 0,
    baul: 0,
    friends: 0,
  },
};

async function runProPrisonBackgroundAutomations(sessionPath) {
  if (proPrisonAutomationRuntime.running) return;
  proPrisonAutomationRuntime.running = true;
  try {
    const now = Date.now();
    const [zaruba, baul, friends] = await Promise.all([
      getZarubaAutomationState(sessionPath),
      getBaulAutomationState(sessionPath),
      getFriendsAutomationState(sessionPath),
    ]);
    if ((zaruba.enabled || zaruba.autoClaimFree) && now - proPrisonAutomationRuntime.lastRunAt.zaruba >= 15_000) {
      proPrisonAutomationRuntime.lastRunAt.zaruba = now;
      await runZarubaAutomationTick({ dryRun: false }, sessionPath);
    }
    if (baul.enabled && now - proPrisonAutomationRuntime.lastRunAt.baul >= 60_000) {
      proPrisonAutomationRuntime.lastRunAt.baul = now;
      await runBaulAutomationTick({ dryRun: false }, sessionPath);
    }
    const friendsIntervalMs = Math.max(5, Number(friends.intervalMinutes || 30)) * 60_000;
    if (friends.enabled && now - proPrisonAutomationRuntime.lastRunAt.friends >= friendsIntervalMs) {
      proPrisonAutomationRuntime.lastRunAt.friends = now;
      await runFriendsAutomationTick({ dryRun: false }, sessionPath);
    }
  } catch (error) {
    await logEvent("pro_prison.background.error", {
      message: getErrorMessage(error),
    });
  } finally {
    proPrisonAutomationRuntime.running = false;
  }
}

async function initializeProPrisonAutomations(sessionPath) {
  if (proPrisonAutomationRuntime.timerId) {
    return { running: proPrisonAutomationRuntime.running, timerActive: true };
  }
  proPrisonAutomationRuntime.timerId = setInterval(() => {
    void runProPrisonBackgroundAutomations(sessionPath);
    // Paging through friends can take minutes. Keep other timers independent.
    void tickFriendDiscovery(sessionPath).catch(error => logEvent("friends.discovery.error", { code: error.code || "read" }));
  }, 15_000);
  proPrisonAutomationRuntime.timerId.unref?.();
  return { running: false, timerActive: true };
}

function calculateTalentProjection(status, options = {}) {
  const talentStatus = status && typeof status === "object" ? status : {};
  const currentPoints = Math.max(
    0,
    Math.trunc(asNumber(
      talentStatus.totalPoints,
      asNumber(talentStatus.spentPoints, 0) + asNumber(talentStatus.unspentPoints, 0),
    )),
  );
  const currentDamage = Math.max(0, Math.trunc(asNumber(talentStatus.currentDamage, 0)));
  const maxPoints = talentStatus.isMax ? currentPoints : Math.max(currentPoints, talentStatus.maxPoints || 999);
  const threshold = points => points === currentPoints && talentStatus.requiredDamage > 0
    ? talentStatus.requiredDamage : getRequiredTalentDamage(points, maxPoints);
  const targetPoints = Math.max(
    currentPoints,
    Math.min(maxPoints, options.targetPoints === undefined || options.targetPoints === ""
      ? currentPoints + 1 : Math.trunc(asNumber(options.targetPoints, currentPoints))),
  );
  let damageToTarget = 0;
  for (let points = currentPoints; points < targetPoints; points += 1) {
    const required = threshold(points);
    damageToTarget += points === currentPoints
      ? Math.max(0, required - currentDamage)
      : required;
  }

  let damageBudget = Math.max(0, Math.trunc(asNumber(options.damage, 0)));
  let simulatedDamage = currentDamage + damageBudget;
  let projectedPoints = currentPoints;
  while (projectedPoints < maxPoints) {
    const required = threshold(projectedPoints);
    if (simulatedDamage < required) {
      break;
    }
    simulatedDamage -= required;
    projectedPoints += 1;
  }
  return {
    currentPoints,
    currentDamage,
    targetPoints,
    damageToTarget,
    damageBudget,
    projectedPoints,
    gainedPoints: projectedPoints - currentPoints,
    remainingDamage: simulatedDamage,
    isMax: projectedPoints >= maxPoints,
    estimatedTarget: targetPoints > currentPoints + 1,
    estimatedGain: projectedPoints > currentPoints + 1,
    estimated: targetPoints > currentPoints + 1 || projectedPoints > currentPoints + 1,
  };
}

async function changeBeard(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    try { return await applyBeardAction(client, selfUserId, options); }
    finally { if (options.dryRun === false) economyStatusCache.delete(String(selfUserId)); }
  });
}

async function getTalentTree(sessionPath) {
  return withContext(sessionPath, ({ client, selfUserId }) => getTree(client, selfUserId));
}

async function upgradeTalent(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client, selfUserId }) => {
    const result = await investPoint(client, selfUserId, options);
    if (result.applied) economyStatusCache.delete(String(selfUserId));
    return result;
  });
}

async function getTalentCalculator(options = {}, sessionPath) {
  return withContext(sessionPath, async ({ client }) => {
    const response = await client.talents.status();
    const status = normalizeHeaderTalentStatus(response);
    if (!status) {
      throw new Error("Игровой сервер не вернул состояние талантов.");
    }
    const payload = getGamePayload(response) || {};
    return {
      status,
      projection: calculateTalentProjection(status, options),
      config: sanitizeBossAutomationValue(payload.config || null),
    };
  });
}

module.exports = {
  INTERACTION_TYPES,
  acceptFriendRequests,
  cancelFriendsBatch,
  buyBossKey,
  buyBossWeapon,
  buyMissingMasterItems,
  buyMonthlyDay,
  claimMonthlyTier,
  collectBusinessProfit,
  upgradeBusiness,
  cleanupFriends,
  collectIds,
  collectPodogrev,
  sendPodogrev,
  getBusinessStatus,
  getBagsDashboard,
  getBarygaShop,
  getBaulAutomationState,
  getDamageIntel,
  getDamageReport,
  getAuthStatus,
  getSavedAuthAccounts,
  getBossAutomationLog,
  getBossAutomationState,
  getEconomyStatus,
  getHeaderExtras,
  getLetsCookAutomationState,
  getLetsCookDashboard,
  getLootContainersDashboard,
  getFriendsList,
  getFriendStatuses,
  getFriendsAutomationState,
  getFriendsSummary,
  getFriendsBatchProgress,
  getFriendDiscovery,
  updateFriendDiscovery,
  getMiscAutomationState,
  getMiniGameAutomationState,
  getMiscDashboard,
  getGuildDashboard,
  getWearableCollection,
  getVparitStatus,
  getPodogrevStatus,
  getSponsorsDirectory,
  getBossBuffs,
  getBossDashboard,
  getBossState,
  getPrisonDetail,
  getPrisonDashboard,
  getPrisonAutomationState,
  getPrisonEnergyCosts,
  getPrisonStatus,
  getPrisonParts,
  assemblePrisonParts,
  getTalentCalculator,
  getTalentTree,
  upgradeTalent,
  changeBeard,
  getZarubaAutomationState,
  getZarubaDashboard,
  hitBoss,
  inviteCollected,
  inviteUsers,
  initializeBossAutomation,
  initializeDamageHistory,
  getPersonalBossHistory,
  getLocalPlayerDirectory,
  getShodnyakDashboard,
  getSeasonDashboard,
  getMerchantDashboard,
  runMerchantAction,
  getEventOffer,
  purchaseEventOffer,
  getPobegDashboard,
  runPobegAction,
  getShodnyakBonuses,
  runShodnyakAction,
  refreshDirectoryPlayers,
  initializeLetsCookAutomation,
  initializeMiscAutomation,
  initializeProPrisonAutomations,
  initializePrisonAutomation,
  initializeVpiAutomation,
  initializeDailyToiletPaperAutomation,
  keepAliveSavedAuthAccounts,
  loginByInitData,
  loginByTokens,
  loopBoss,
  openLootContainer,
  openVorkutaBox,
  probeBossKeyPrices,
  runFriendsAction,
  runFriendsAutomationTick,
  runMiniGameAction,
  runLetsCookAutomationTick,
  runMiscAutomationTick,
  runBossAutomationTick,
  runDamageHistoryTick,
  runPrison,
  runPrisonAutomationTick,
  runVpiAutoClaimTick,
  runBaulAutomationTick,
  runBagsAction,
  runZarubaAction,
  runZarubaAutomationTick,
  startVparitAll,
  runStashAction,
  stopVparitAll,
  startMiniGameAutomation,
  startBoss,
  startNextBossFromAutomationQueue,
  restoreBossMeleeCooldown,
  spendVpiDamage,
  switchSavedAuthAccount,
  surrenderBoss,
  claimBossReward,
  takeDamageSnapshot,
  updateBossAutomation,
  updateBaulAutomation,
  updateFriendsAutomation,
  updateFartovyAutoSpin,
  updateLetsCookAutomation,
  updateMiscAutomation,
  updatePrisonAutomation,
  updateZarubaAutomation,
  useBossWeaponBatch,
  stopMiniGameAutomation,
  __test: {
    buildBossKeyPriceView,
    evaluateAutoBuyKeyForBoss,
    checkFriendAccount,
    restrictFriendPlan,
    manualIncomingSelection,
    openPersonalFiles,
    invalidateFriendRoster,
    estimateBossComboRubles,
    assertBossComboAffordable,
    buildBossAutomationStartPayload,
    deferBossAutomationQueueHead,
    getBossAutomationStartConfirmation,
    reconcileBossAutomationStartConfirmation,
    getBossAutomationRunStatus,
    shouldRunBossAutomationQueue,
    getMoscowDateKey,
    isBossAutomationSkippableError,
    shouldBossAutomationChainAfterSettle,
    loadBossRuntimeSnapshot,
    normalizeBossAutomationState,
    normalizeBossAutomationHitTypes,
    normalizeBossAutomationQueueEntry,
    refreshBossQueueCombo,
    removeUnavailableBossAutomationQueueCombos,
    getBossAutomationQueueUpdateDecision,
    getAuthorityCandidateMeta,
    applyBossAutomationQueueOperations,
    areBossAutomationQueueItemsAddressableEqual,
    evaluateFriendCriteria,
    normalizeInteractionProgress,
    normalizeFriendCriteriaOptions,
    normalizeFriendCleanupCriteria,
    buildFriendCriteriaRecord,
    buildIncomingFriendRequestPlan,
    extractTalentPointsTotal,
    normalizeIncomingFriendRequestRecords,
    normalizeFriendProfileRecords,
    planFriendCleanup,
    selectFriendCleanupTargets,
    loadLowestAuthorityTargets,
    performMonthlyInteraction,
    pickNumeric,
    isBossConsumableShortageResponse,
    isNoVorkutaBoxesResponse,
    isPendingBossRewardResponse,
    isBossRateLimitedResponse,
    retryBossStartAfterPendingReward,
    claimPendingBossReward,
    settleBossRewardClaim,
    recordBossClaimResultActivity,
    getBossAutomationSessionLossRewardContext,
    markBossAutomationRewardSettlementExhausted,
    reconcileBossRewardSettlementPending,
    shouldPollBossAutomationUnsettledReward,
    doesBossRewardSettlementTaskMatch,
    trimBossAutomationEvents,
    buildBossAutomationClaimActivity,
    executeBossRunnerLoop,
    buildBossComboEconomy,
    resolveBossComboElapsedMs,
    prepareFastActiveBossHitPlan,
    prepareFastSoloBossFinisherPlan,
    shouldRunBossNeedleFinisher,
    shouldRunSoloBossFinisher,
    validateBossSurrenderRequest,
    mergeSoloBossComboAndFinisherResult,
    settleBossAutomationStartedItem,
    summarizeBossAutomationResponse,
    summarizeBossAutomationHitResult,
    sanitizeBossAutomationValue,
    mergeBossAutomationRecentActivityRecords,
    summarizeBossClaimRewards,
    summarizeBossHitCombo,
    summarizeBossComboReward,
    summarizeBossComboRun,
    selectCollectedInteractionTargets,
    selectFriendInteractionTargets,
    loadFriendAuthorityProfiles,
    loadFriendIds,
    selectDamageInteractionTargets,
    runFriendTargetBatch,
    isInteractionResponseSuccessful,
    isUnconfirmedInteraction,
    friendFightBudget,
    runFriendsBatchSerialized,
    tickFriendDiscovery,
    attachTalentPointsTotals,
    loadIncomingFriendRequestCandidates,
    openFriendCleanupProfilePages,
    openApprovedFriendCleanup,
    summarizeBossCheckSession,
    buildBossMeleeCooldowns,
    parseBossTimestampMs,
    parseBossCooldownReductionMs,
    summarizeBossFriendDamage,
    summarizeBossRewards,
    normalizeEconomyResourceSnapshot,
    normalizeHeaderWeaponStats,
    applyBossMeleeCooldownAfterHit,
    getRequiredTalentDamage,
    normalizeHeaderTalentStatus,
    normalizeDashboardExtraCurrencies,
    normalizeAchievementHeaderSummary,
    normalizeStashGearHeaderSummary,
    normalizeVpiHeaderSummary,
    collectVpiRewardIfReady,
    getVpiAutoClaimDelayMs,
    normalizeVpiDamageLeft,
    normalizeHeaderWeeklyTop,
    validateVpiDamageRequest,
    getBossNeedleFinisherDecision,
    executeBossNeedleFinisher,
    summarizeBossNeedleFinisher,
    shouldUseWeaponsAfterBossNeedleFinisher,
    mergeBossComboAndNeedleFinisherResult,
    shouldRunZarubaDamageFallback,
    buildLiveZarubaDamageWeaponPlan,
    isQueuedZarubaDamageTask,
    mergeZarubaDamageFallbackResult,
    buildEconomyTrends,
    buildStaleEconomyStatus,
    buildPersistedEconomyStatus,
    isUsableEconomyInitResponse,
    normalizeBossWeaponCounts,
    normalizeBossWeaponBatchOptions,
    validateBossActionTarget,
    validateManualBossHit,
    tryRestoreBossMeleeCooldown,
    buildBossWeaponDelta,
    loadBossRewards,
    buildBossRewardComboModes,
    enrichBossRewardItems,
    bossVictoryLoot,
    normalizeWearableInventoryResponse,
    loadWearableInventory,
    getKatalaAttemptDecision,
    getSlotsSpinAvailability,
    isMiniGameActionBlockedByAutomation,
    buildMiniGameWearableInventoryDelta,
    normalizeMiniGameWearableInventory,
    normalizeMiniGameOutcome,
    normalizeMiniGameBalances,
    resolveMiniGameWearableRefs,
    resolveMiniGameWearableRewards,
    normalizeFartovyAutoSpinSettings,
    shouldSetFartovyBet,
    buildMiniGameDailyStats,
    recentGameEntries,
    evaluatePokerHand,
    choosePokerReplacementIndexes,
    normalizePokerTargets,
    calculateTalentProjection,
    buildLootContainerStats,
    openLootWithClient,
    loadLootContainersWithClient,
    enqueueZarubaTask,
    prepareZarubaDamageWeapons,
    executeZarubaDirectTask,
    reconcileZarubaQueues,
    findDuplicateStash,
    sendDuplicateStashes,
    buildMonthlyPrisonQueueItem,
    getMonthlyQueueProgress,
    executeMonthlyCheapAction,
    collectMonthlyEnergyRequirements,
    advancePrisonAutomationQueue,
    observePrisonAutomationRun,
    getMasterRunCompletionCount,
    getPrisonAutomationUpdatedQueue,
    runMiniGameSerialized,
    validatePokerEntry,
    validateSlotsSpin,
    miniGameHistoryPath,
    checkGameAccount,
    buyMissingMasterItemsWithClient,
    getChefirRecoveryDecision,
    restorePrisonAutomationEnergyIfNeeded,
    getZarubaProfitCollectionGate,
    selectPodogrevTokensUpToCount,
    loadActiveZarubaPodogrevTask,
    collectPodogrevForActiveZaruba,
    getSessionSelfUserId,
    getAccountArtifactPath,
    assertZarubaStartedForProfitCollection,
    collectBusinessProfitAfterZarubaCheck,
    upgradeBusinessWithClient,
    loadPrisonAutomationState,
    writePrisonAutomationStateAtomically,
  },
};
