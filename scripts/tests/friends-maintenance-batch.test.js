const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const uiService = require("../lib/ui-service");
const { __test: service } = uiService;
const maintenance = require("../lib/friends-maintenance");
const batch = { update() {}, setPlan() {}, completeTarget() {} };
const pause = () => new Promise((resolve) => setImmediate(resolve));

// Run the real orchestration functions with an injected client and in-memory
// progress. These tests cannot load an account or send a game request.
function operation(name, client, directory = { players: {} }) {
  const source = fs.readFileSync(require.resolve("../lib/ui-service"), "utf8");
  const start = source.indexOf("async function " + name + "(");
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:async )?function /) + 1;
  const context = {
    ...maintenance, ...service,
    normalizeFriendCriteriaOptions: maintenance.normalizeCriteriaOptions,
    serializeFriendCriteria: maintenance.serializeCriteria,
    runFriendsBatchSerialized: async (_, fn) => fn(batch),
    withContext: async (_, fn) => fn({ client, selfUserId: "99999" }),
    INTERACTION_TYPES: new Set(["UpgradeBiceps", "Harknut", "Fight", "TossDroj"]),
    ONE_PER_DAY_INTERACTION_TYPES: new Set(["UpgradeBiceps", "Harknut", "TossDroj"]),
    readInteractionProgress: async () => service.normalizeInteractionProgress({}),
    saveInteractionProgress: async () => {},
    saveObservations: async () => {},
    openPersonalFiles: (api, options) => service.openPersonalFiles(api, {
      ...options, directory, filePath: null,
    }),
    economyStatusCache: new Map(),
    isSuccessfulGameResponse: (r) => r?.ok && r.data?.success !== false,
    FRIEND_CLEANUP_MIN_REMOVE_DELAY_MS: 600,
    isAlreadyPerformedInteractionResponse: () => false,
    markCompletedInteraction: (progress, type, id) => { progress.completedByType[type].push(id); return true; },
  };
  vm.createContext(context);
  vm.runInContext(rest.slice(0, end) + "\nthis.run = " + name, context);
  return (options) => context.run(options);
}

test("actions use only real friends by authority, never the weekly top; dry run sends no actions", async () => {
  let reads = 0;
  const client = {
    weekly: { top: async () => { throw new Error("Weekly top must not select friend actions"); } },
    friends: { profiles: async (page) => {
      reads++;
      return { ok: true, data: page === 0 ? Array.from({ length: 50 }, (_, i) => ({ userId: String(i + 1), authority: i + 1 })) : [] };
    } },
    interactions: { perform: async () => { throw new Error("Dry run must not send POST"); } },
  };
  const negative = await operation("runFriendsAction", client)({ type: "Harknut", max: 1000, dryRun: true });
  const positive = await operation("runFriendsAction", client)({ type: "UpgradeBiceps", max: 1000, dryRun: true });
  assert.equal(negative.selectedTotal, 50);
  assert.equal(negative.targets[0].userId, "1");
  assert.equal(positive.targets[0].userId, "50");
  assert.equal(positive.targets[49].userId, "1");
  assert.equal(negative.selection.shortfall, 950);
  assert.equal(reads, 4);
});

test("damage selection deduplicates, skips self and completed daily targets and reports shortage", () => {
  const progress = service.normalizeInteractionProgress({});
  progress.completedByType.Harknut.push("2");
  const rows = [1, 2, 3, 3, 4].map((id) => ({ userId: String(id), weeklyDamage: id === 4 ? null : id }));
  const result = service.selectDamageInteractionTargets(rows, { max: 10 }, "1", "Harknut", progress);
  assert.deepEqual(result.targets.map((row) => row.userId), ["3"]);
  assert.equal(result.selection.shortfall, 9);
  assert.equal(service.selectDamageInteractionTargets(rows, {}, "1", "Fight", progress).targets.length, 2);
});

test("personal-file helper stops at its limit with at most four reads in flight", async () => {
  let active = 0, peak = 0, reads = 0;
  const candidates = Array.from({ length: 4500 }, (_, i) => ({ userId: String(i + 1) }));
  const client = { friends: { achievementSummary: async () => {
    reads++; active++; peak = Math.max(peak, active); await pause(); active--;
    return { ok: true, data: { overview: { talentPointsTotal: 10 } } };
  } } };
  const criteria = service.normalizeFriendCleanupCriteria({ minTalents: 50 });
  const enriched = await service.attachTalentPointsTotals(client, candidates, batch, criteria, 50);
  assert.equal(reads, 52);
  assert.equal(peak, 4);
  assert.equal(enriched.unchecked, 4448);
  assert.equal(service.selectFriendCleanupTargets(enriched.candidates, criteria, 50).targets.length, 50);
});

test("damage failures skip talent reads and incoming missing talents use the personal file", async () => {
  let reads = 0;
  const client = { friends: { achievementSummary: async () => { reads++; return { ok: true, data: { overview: { talentPointsTotal: 50 } } }; } } };
  const criteria = maintenance.normalizeCriteriaOptions({ minTalents: 50, minWeeklyDamage: 100 });
  const enriched = await service.attachTalentPointsTotals(client, [
    { userId: "1", talentsCount: null, weeklyDamage: 10 },
    { userId: "2", talentsCount: null, weeklyDamage: 100 },
    { userId: "3", talentsCount: 70, weeklyDamage: 100 },
  ], batch, criteria);
  assert.equal(reads, 1);
  const plan = service.buildIncomingFriendRequestPlan(enriched.candidates, criteria, null);
  assert.deepEqual(plan.acceptedTargets.map((x) => x.userId), ["2", "3"]);
  assert.deepEqual(plan.rejectedTargets.map((x) => x.userId), ["1"]);
});

test("missing ranking entries and null talent totals are unknown, with inclusive minimum damage", () => {
  const criteria = maintenance.normalizeCriteriaOptions({ minWeeklyDamage: 100 });
  const rows = maintenance.attachWeeklyDamage([{ userId: "1", weeklyDamage: 0 }], new Map());
  assert.equal(maintenance.evaluateFriendCriteria(rows[0], criteria).unknown.length, 1);
  assert.equal(maintenance.evaluateFriendCriteria({ weeklyDamage: 100 }, criteria).passed, true);
  assert.equal(service.extractTalentPointsTotal({ overview: { talentPointsTotal: null } }), null);
});

test("failed or malformed ranking never turns into zero-damage players", async () => {
  for (const response of [{ ok: false, status: 500 }, { ok: true, data: { success: false } }, { ok: true, data: {} }]) {
    await assert.rejects(maintenance.loadWeeklyDamageMap({ weekly: { top: async () => response } }));
  }
});

test("incoming pagination handles a server page-size cap, outgoing-only pages and duplicate pages", async () => {
  const pages = [
    [{ userId: "1", isIncoming: "false" }],
    [{ userId: "2", isIncoming: true }],
    [{ userId: "3", isIncoming: true }],
  ];
  let reads = 0;
  const client = { friends: { requests: async ({ page }) => { reads++; return { ok: true, data: { data: { requests: pages[Math.min(page, 2)] } } }; } } };
  const result = await service.loadIncomingFriendRequestCandidates(client, { max: 1000 }, "999", batch, maintenance.normalizeCriteriaOptions({}));
  assert.deepEqual(result.map((x) => x.userId), ["2", "3"]);
  assert.equal(reads, 4);
});

test("batch writes are bounded, maintain result order and stop after throttling", async () => {
  let active = 0, peak = 0;
  const called = [];
  const result = await service.runFriendTargetBatch([1, 2, 3, 4, 5], {}, async (id) => {
    active++; peak = Math.max(peak, active); called.push(id); await pause(); active--;
    return { id, ok: id !== 2, status: id === 2 ? 429 : 200 };
  });
  assert.equal(peak, 3);
  assert.deepEqual(called, [1, 2, 3]);
  assert.deepEqual(result.map((x) => x.id), [1, 2, 3]);
});

test("stop-on-error dispatches exactly one failing action and waits for all in-flight work on exceptions", async () => {
  let count = 0;
  await service.runFriendTargetBatch([1, 2, 3], { continueOnError: false }, async () => { count++; return { ok: false }; });
  assert.equal(count, 1);
  let settled = 0, flushed = 0;
  await assert.rejects(service.runFriendTargetBatch([1, 2, 3, 4], { onChunk: async () => { flushed++; } }, async (id) => {
    if (id === 1) throw new Error("transport");
    await pause(); settled++; return { ok: true };
  }), /transport/);
  assert.equal(settled, 2);
  assert.equal(flushed, 1);
});

test("cleanup and incoming dry runs use real plans without any mutations", async () => {
  const client = { friends: {
    profiles: async (page) => ({ ok: true, data: page === 0 ? [{ userId: "1", talentsCount: 10 }] : [] }),
    requests: async ({ page }) => ({ ok: true, data: page === 0 ? [{ userId: "1", talentsCount: 10 }] : [] }),
    achievementSummary: async () => ({ ok: true, data: { overview: { talentPointsTotal: 10 } } }),
    remove: async () => { throw new Error("Unexpected mutation"); },
    acceptRequest: async () => { throw new Error("Unexpected mutation"); },
    declineRequest: async () => { throw new Error("Unexpected mutation"); },
  } };
  const cleanup = await operation("cleanupFriends", client)({ minTalents: 50, max: 50, dryRun: true });
  const incoming = await operation("acceptFriendRequests", client)({ minTalents: 50, max: 50, dryRun: true });
  assert.equal(cleanup.selectedTotal, 1);
  assert.equal(cleanup.delayMs, 0);
  assert.equal(incoming.declinedCount, 1);
});

test("cleanup removals are paced even when the requested extra delay is zero", async () => {
  let removals = 0;
  const client = { friends: {
    profiles: async (page) => ({ ok: true, data: page === 0 ? [{ userId: "1", authority: 1 }] : [] }),
    achievementSummary: async () => ({ ok: true, data: { overview: { talentPointsTotal: 10 } } }),
    remove: async () => { removals += 1; return { ok: true, status: 200, data: { success: true } }; },
  } };
  const result = await operation("cleanupFriends", client)({ minTalents: 50, max: 1, delayMs: 0 });
  assert.equal(result.delayMs, 600);
  assert.equal(result.okCount, 1);
  assert.equal(removals, 1);
});

test("rate-limited batches report HTTP 429 even if it was the final target", async () => {
  const result = await service.runFriendsBatchSerialized("cleanup", async (progress) => {
    progress.setPlan(1);
    progress.completeTarget("1", false);
    return { notAttemptedTotal: 0, results: [{ userId: "1", ok: false, status: 429 }] };
  });
  assert.equal(result.stoppedStatus, 429);
  assert.equal(uiService.getFriendsBatchProgress().last.status, "failed");
  assert.match(uiService.getFriendsBatchProgress().last.error, /HTTP 429/);
});

test("cleanup finds the last page and stops before reading earlier profiles", async () => {
  const pages = [];
  const summaries = [];
  const profiles = Array.from({ length: 2500 }, (_, index) => ({
    userId: String(index + 1), authority: 2500 - index,
  }));
  const client = { friends: {
    profiles: async (page, { pageSize }) => {
      pages.push(page);
      assert.equal(pageSize, 1000);
      return { ok: true, data: profiles.slice(page * pageSize, (page + 1) * pageSize) };
    },
    achievementSummary: async (userId) => {
      summaries.push(userId);
      return { ok: true, data: { overview: { talentPointsTotal: 10 } } };
    },
    remove: async () => { throw new Error("Dry run must not remove friends"); },
  } };

  const result = await operation("cleanupFriends", client)({ minTalents: 50, max: 2, dryRun: true });
  assert.deepEqual(pages, [0, 1, 2, 4, 3]);
  assert.deepEqual(summaries, ["2500", "2499"]);
  assert.deepEqual(Array.from(result.targets, (item) => item.userId), ["2500", "2499"]);
  assert.equal(result.evaluatedTotal, 2);
  assert.equal(result.scanComplete, false);
  assert.equal(result.talentTotalsLoaded, 2);
  assert.equal(result.requestedTotal, 2500);
});

test("cleanup checks talents in authority order and skips files for damage failures", async () => {
  const summaries = [];
  const client = {
    weekly: { top: async () => ({ ok: true, data: { top: [
      { userId: "1", damage: 1000 }, { userId: "2", damage: 1000 },
      { userId: "3", damage: 1000 }, { userId: "4", damage: 1000 },
      { userId: "5", damage: 10 },
    ] } }) },
    friends: {
      profiles: async (page) => ({ ok: true, data: page === 0
        ? [1, 2, 3, 4, 5].map((id) => ({ userId: String(id), authority: 600 - id * 100 }))
        : [] }),
      achievementSummary: async (userId) => {
        summaries.push(userId);
        return { ok: true, data: { overview: { talentPointsTotal: 10 } } };
      },
      remove: async () => { throw new Error("Dry run must not remove friends"); },
    },
  };
  const result = await operation("cleanupFriends", client)({
    minWeeklyDamage: 100, minTalents: 50, max: 2, dryRun: true,
  });
  assert.deepEqual(Array.from(result.targets, (item) => item.userId), ["5", "4"]);
  assert.deepEqual(summaries, ["4"]);
  assert.equal(result.evaluatedTotal, 2);
});

test("cancel stops scheduling friend mutations after the current request settles", async () => {
  let releaseFirst;
  let signalStarted;
  const firstStarted = new Promise((resolve) => { signalStarted = resolve; });
  const firstFinished = new Promise((resolve) => { releaseFirst = resolve; });
  const calls = [];
  const running = service.runFriendsBatchSerialized("action", async (progress) => {
    progress.setPlan(4);
    const results = await service.runFriendTargetBatch([1, 2, 3, 4], { delayMs: 5, batch: progress }, async (id) => {
      calls.push(id);
      if (id === 1) {
        signalStarted();
        await firstFinished;
      }
      progress.completeTarget(id, true);
      return { ok: true };
    });
    return { notAttemptedTotal: 4 - results.length, results };
  });
  await firstStarted;
  const id = uiService.getFriendsBatchProgress().active.id;
  assert.equal(uiService.cancelFriendsBatch(id + 1).accepted, false);
  assert.equal(uiService.cancelFriendsBatch(id).accepted, true);
  assert.equal(uiService.getFriendsBatchProgress().active.status, "cancelling");
  releaseFirst();
  const result = await running;
  assert.deepEqual(calls, [1]);
  assert.equal(result.cancelled, true);
  assert.equal(result.notAttemptedTotal, 3);
  assert.equal(uiService.getFriendsBatchProgress().last.status, "cancelled");
});

test("cancel stops a long cleanup preview after the in-flight talent checks", async () => {
  let cancelled = false;
  let reads = 0;
  const client = { friends: { achievementSummary: async () => {
    reads += 1;
    if (reads === 4) cancelled = true;
    return { ok: true, data: { overview: { talentPointsTotal: 10 } } };
  } } };
  const batch = { update() {}, isCancelled: () => cancelled };
  const candidates = Array.from({ length: 1000 }, (_, index) => ({
    userId: String(index + 1), authority: 1000 - index,
  }));
  const criteria = service.normalizeFriendCleanupCriteria({ minTalents: 50 });
  const plan = await service.planFriendCleanup(client, candidates, criteria, 500, batch);
  assert.equal(reads, 4);
  assert.equal(plan.scannedTotal, 4);
  assert.equal(plan.selection.targets.length, 4);
  assert.equal(plan.scanComplete, false);
});

test("manual incoming decisions ignore outgoing and stale requests and never replace them with other players", async () => {
  let inbox = [{ userId: "11", isIncoming: true }, { userId: "12", isIncoming: false }, { userId: "13" }, { userId: "14" }];
  const sent = [];
  const run = operation("acceptFriendRequests", { friends: {
    requests: async ({ page }) => ({ ok: true, data: page === 0 ? inbox : [] }),
    acceptRequest: async id => { sent.push("accept:" + id); return { ok: true }; },
    declineRequest: async id => { sent.push("decline:" + id); return { ok: true }; },
  } });
  const options = { expectedAccountId: "99999", manualRequest: { action: "decline", ids: ["11", "12", "13", "11"] } };
  const preview = await run({ ...options, dryRun: true });
  assert.equal(preview.declinedCount, 2);
  assert.equal(preview.acceptedCount, 0);
  assert.equal(preview.missingRequests, 1);
  assert.deepEqual(sent, []);
  inbox = inbox.slice(1).concat([{ userId: "15" }]);
  const confirmed = await run({ ...options, approved: [...preview.results, { userId: "14", action: "decline" }] });
  assert.equal(confirmed.declinedCount, 1);
  assert.deepEqual(sent, ["decline:13"]);
  await run({ ...options, manualRequest: { action: "accept", ids: ["15", "14"] }, approved: [{ action: "accept", userId: "15" }] });
  assert.deepEqual(sent, ["decline:13", "accept:15"]);
  await assert.rejects(run(options), /подтвердите/);
  await assert.rejects(run({ ...options, expectedAccountId: "1", dryRun: true }), /Аккаунт/);
  await assert.rejects(run({ ...options, max: 1, dryRun: true }), /отдельно/);
  await assert.rejects(run({ ...options, minTalents: 2, dryRun: true }), /отдельно/);
  await assert.rejects(run({ ...options, manualRequest: { action: "decline", ids: [] } }), /отдельно/);
  assert.equal(sent.length, 2);
});

test("an empty damage-only preview compares the live roster and top without paging thousands of profiles", async () => {
  const calls = [];
  const client = {
    weekly: { top: async () => {
      calls.push("top");
      return { ok: true, data: { top: [
        { userId: 1, damage: 100 }, { userId: 2, damage: 130 }, { userId: 3 },
        { userId: 8000, damage: 20 }, { userId: 99999, damage: 30 },
      ] } };
    } },
    friends: {
      list: async () => { calls.push("list"); return { ok: true, data: Array.from({ length: 5000 }, (_, i) => i + 1).concat(99999) }; },
      profiles: async () => assert.fail("Should not scan profile pages"),
      achievementSummary: async () => assert.fail("Should not fetch talents"),
      remove: async () => assert.fail("Should not delete"),
    },
  };
  const result = await operation("cleanupFriends", client)({ minWeeklyDamage: 100, dryRun: true });
  assert.equal(result.requestedTotal, 5000);
  assert.equal(result.evaluatedTotal, 5000);
  assert.equal(result.selectedTotal, 0);
  assert.equal(result.skippedUnknownCriteria, 4998);
  assert.equal(result.skippedPassed, 2);
  assert.equal(result.scanComplete, true);
  assert.deepEqual(result.friendWeeklyTotals, [100, 130]);
  assert.deepEqual(calls, ["top", "list"]);
});

test("eligible damage previews still check profiles, preserve order, and require approved IDs on final submission", async () => {
  const removed = [];
  let profiles = 0;
  let ranking = [200, 190, 100, 50];
  const client = {
    weekly: { top: async () => ({ ok: true, data: { top: ranking.map((damage, i) => ({ userId: i + 1, damage })) } }) },
    friends: {
      list: async () => ({ ok: true, data: [1, 2, 3, 5] }),
      profiles: async page => {
        profiles++;
        return { ok: true, data: page ? [] : [1, 2, 3, 5].map(id => ({ userId: id, authority: 100 - id })) };
      },
      remove: async id => { removed.push(id); return { ok: true, status: 200, data: { success: true } }; },
    },
  };
  const run = operation("cleanupFriends", client);
  const options = { minWeeklyDamage: 200, max: 10 };
  const preview = await run({ ...options, dryRun: true });
  assert.ok(profiles > 0);
  assert.deepEqual(removed, []);
  assert.deepEqual(Array.from(preview.targets, row => row.userId), ["3", "2"]);
  ranking = [100, 190, 250, 50];
  await run({ ...options, approved: [{ userId: "3", action: "remove" }] });
  assert.deepEqual(removed, []);
});

test("manual acceptance across pages stops when all picked requests are found without loading unrelated profiles", async () => {
  const calls = [];
  const inbox = Array.from({ length: 300 }, (_, i) => ({ userId: String(i + 1), isIncoming: true }));
  const run = operation("acceptFriendRequests", { friends: {
    requests: async ({ page, pageSize }) => {
      calls.push([page, pageSize]);
      return { ok: true, data: inbox.slice(page * pageSize, (page + 1) * pageSize) };
    },
  } });
  const ids = inbox.slice(0, 130).map((row) => row.userId).reverse();
  const response = await run({ expectedAccountId: "99999", manualRequest: { action: "accept", ids }, dryRun: true });
  assert.equal(response.acceptedCount, 130);
  assert.deepEqual(response.results.map((row) => row.userId), ids);
  assert.deepEqual(calls, [[0, 100], [1, 100]]);
});

test("confirmed cleanup at 5,000 friends checks only chosen IDs, re-reads talents and skips changed profiles", async () => {
  const calls = [];
  const client = {
    friends: {
      list: async () => ({ ok: true, data: Array.from({ length: 5000 }, (_, i) => String(i + 1)) }),
      profiles: async () => { throw new Error("no second scan"); },
      achievementSummary: async (id) => {
        calls.push(["profile", id]);
        return { ok: true, data: { overview: { talentPointsTotal: id === "4" ? 9 : 50 } } };
      },
      remove: async (id) => { calls.push(["remove", id]); return { ok: true, data: { success: true } }; },
    },
  };
  const clean = operation("cleanupFriends", client);
  const approved = ["4", "5000", "99999", "5001", "4"].map(userId => ({ userId, action: "remove" }));
  const options = { minTalents: 50, max: 5, dryRun: false, approved, expectedAccountId: "99999" };
  const result = await clean(options);
  assert.equal(result.requestedTotal, 5000);
  assert.equal(result.evaluatedTotal, 2);
  assert.equal(result.okCount, 1);
  assert.deepEqual(calls, [["profile", "4"], ["profile", "5000"], ["remove", "4"]]);
  await assert.rejects(clean({ ...options, approved: [{ userId: 3, action: "accept" }] }), /список/);
  await assert.rejects(clean({ ...options, max: 2 }), /число/);
  await assert.rejects(clean({ ...options, approved: [] }), /число/);
  assert.equal(calls.length, 3);
});

test("friend fights show the affordable subset, recheck currency and stop on ambiguous results", async () => {
  let balance = 215;
  let ambiguous = false;
  const spent = [];
  const ok = data => ({ ok: true, status: 200, data });
  const client = {
    friends: { profiles: async page => ok(page ? [] : Array.from({ length: 5 }, (_, i) => ({ userId: String(i + 1), authority: i + 1 }))) },
    players: { init: async () => ok({ currencies: { cigarettes: balance } }) },
    interactions: { perform: async payload => {
      spent.push(payload.toUserId);
      return ok(ambiguous ? {} : { success: true });
    } },
  };
  const fight = operation("runFriendsAction", client);
  const request = { type: "Fight", max: 5, dryRun: true, delayMs: 1 };
  const preview = await fight(request);
  assert.equal(preview.selectedTotal, 2);
  assert.equal(preview.selection.cost, 200);
  assert.equal(preview.selection.unaffordable, 3);
  assert.equal(spent.length, 0);
  const confirm = { ...request, dryRun: false, approved: [{ userId: "1", action: "Fight" }, { userId: "2", action: "Fight" }] };
  balance = 190;
  await assert.rejects(fight(confirm), /хватает папирос/);
  assert.equal(spent.length, 0);
  balance = 500;
  ambiguous = true;
  const failed = await fight(confirm);
  assert.equal(failed.okCount, 0);
  assert.equal(failed.notAttemptedTotal, 1);
  assert.deepEqual(spent, ["1"]);
  ambiguous = false;
  const final = await fight({ ...confirm, approved: [confirm.approved[1]] });
  assert.equal(final.selection.cost, 100);
  assert.equal(final.okCount, 1);
  assert.deepEqual(spent, ["1", "2"]);
});

test("authority-only cleanup ignores unknown, malformed and equal counters, with no summary or leaderboard", async () => {
  const values = [null, 100, false, " ", [], -1, "9oops", 101, 10.1, 0, "99", undefined];
  const profiles = values.map((authority, i) => ({ userId: i + 1, authority }));
  profiles.push({ userId: "99999", authority: 0 });
  const clean = operation("cleanupFriends", { friends: {
    profiles: async page => ({ ok: true, data: page ? [] : profiles }),
  } });
  const result = await clean({ "min-authority": "100", dryRun: true });
  assert.equal(result.criteria.minAuthority, 100);
  assert.equal(result.skippedUnknownCriteria, 8);
  assert.equal(result.skippedPassed, 2);
  assert.equal(result.talentTotalsRequested, 0);
  assert.deepEqual([...result.results].map(row => [row.userId, row.authority, ...row.failedCriteria]),
    [["10", 0, "authority"], ["11", 99, "authority"]]);
  for (const minAuthority of ["-", "10.5", "1e2", -1, 0, true, " "] ) {
    await assert.rejects(clean({ minAuthority, minTalents: 50, dryRun: true }), /авторитета/);
  }
});

test("damage remains independent when authority replaces unknown talents", async () => {
  const calls = [];
  const client = {
    weekly: { top: async () => ({ ok: true, data: [{ userId: 7, damage: 888 }] }) },
    friends: {
      list: async () => ({ ok: true, data: [1, 2, 3, 4] }),
      profiles: async page => ({ ok: true, data: page ? [] : [
        { userId: "1", authority: 5 }, { userId: "2", authority: 15 },
        { userId: "3", authority: null }, { userId: "4", authority: 18, talentsCount: 6 },
      ] }),
      achievementSummary: async id => {
        calls.push(id);
        return { ok: true, data: { overview: { talentPointsTotal: id === "2" ? 9 : null } } };
      },
    },
  };
  const clean = operation("cleanupFriends", client);
  const options = { minAuthority: 10, minWeeklyDamage: 100, dryRun: true };
  const basic = await clean(options);
  assert.deepEqual([...basic.results].map(row => row.userId), ["1"]);
  assert.deepEqual(calls, []);
  const combined = await clean({ ...options, minTalents: 10 });
  assert.deepEqual([...combined.results].map(row => row.userId), ["1", "4"]);
  assert.deepEqual(calls, []);
  assert.equal(combined.skippedUnknownCriteria, 2);
  assert.equal(combined.byAuthority, 2);
  assert.equal(combined.byTalents, 1);
});

test("combined cleanup prefers known totals, including zero and old data, without personal-file traffic", async () => {
  const rows = [
    { userId: 1, authority: 1 }, { userId: 2, authority: 999 },
    { userId: 3, authority: 49 }, { userId: 4, authority: 50 },
    { userId: 5 }, { userId: 6, authority: 8, talentPointsTotal: 10 },
    { userId: 7, authority: 1000, talentsCount: 9 }, { userId: 8, authority: 1000 },
  ];
  const directory = { players: {
    1: { talentPointsTotal: 101 }, 2: { talentPointsTotal: 0 },
    6: { talentPointsTotal: 1 }, 7: { talentPointsTotal: 100 },
    8: { metrics: { talentPointsTotal: { observedAt: "2020-01-01", value: 7 } } },
  } };
  const removed = [];
  let queries = 0;
  const clean = operation("cleanupFriends", { friends: {
    list: async () => ({ ok: true, data: rows.map(row => row.userId) }),
    profiles: async page => ({ ok: true, data: page ? [] : rows }),
    achievementSummary: async () => { queries++; throw new Error("No personal files"); },
    remove: async id => { removed.push(id); return { ok: true, status: 200, data: { success: true } }; },
  } }, directory);
  const options = { minAuthority: 50, minTalents: 10, max: 20, forceRefresh: true };
  const preview = await clean({ ...options, dryRun: true });
  assert.deepEqual([...preview.results].map(row => row.userId).sort(), ["2", "3", "7", "8"]);
  assert.equal(preview.byAuthority, 2);
  assert.equal(preview.byTalents, 5);
  assert.equal(preview.skippedUnknownCriteria, 1);
  assert.equal(preview.talentTotalsRequested, 0);
  // The new snapshot must protect a friend whose talents arrived between steps.
  directory.players[3] = { talentPointsTotal: 10 };
  rows[6].talentsCount = 10;
  const approved = ["3", "7", "8"].map(userId => ({ userId, action: "remove" }));
  await clean({ ...options, approved, expectedAccountId: "99999" });
  assert.deepEqual(removed, ["8"]);
  assert.equal(queries, 0);
});

test("approved cleanup reloads current authority at 5000 friends, preserves exclusions and stops at the selected pages", async () => {
  const removed = [], reads = [];
  let rosterReads = 0;
  const ids = Array.from({ length: 5000 }, (_, i) => i + 1);
  const clean = operation("cleanupFriends", { friends: {
    list: async () => { rosterReads++; return { ok: true, data: ids }; },
    profiles: async page => {
      reads.push(page);
      return { ok: true, data: ids.slice(page * 100, (page + 1) * 100).map(userId => ({
        userId, authority: userId === 4999 ? 300 : userId === 4998 ? null : 5000 - userId,
      })) };
    },
    remove: async id => { removed.push(id); return { ok: true, status: 200, data: { success: true } }; },
  } });
  const approved = ["4996", "4999", "4998", "5002", "99999"].map(userId => ({ userId, action: "remove", authority: 0 }));
  const result = await clean({ minAuthority: 300, approved, max: 5, expectedAccountId: "99999" });
  assert.deepEqual(removed, ["4996"]);
  assert.equal(result.results[0].authority, 4);
  assert.equal(result.skippedUnknownCriteria, 1);
  assert.equal(rosterReads, 1);
  assert.deepEqual(reads, [0, 49, 50]);
});

test("dual thresholds also take inline roster totals over stale cached values on a single page", async () => {
  const clean = operation("cleanupFriends", { friends: {
    list: async () => ({ ok: true, data: [
      { userId: "001", profile: { talentPointsTotal: 12 } }, { userId: 2, talentPointsTotal: 0 }, 3,
    ] }),
    profiles: async page => ({ ok: true, data: page ? [] : [
      { userId: 1, authority: 1 }, { userId: "02", authority: 99 }, { userId: "3", authority: 2 },
    ] }),
    achievementSummary: () => assert.fail("no personal files"),
  } }, { players: { 1: { talentPointsTotal: 1 }, 2: { talentPointsTotal: 12 } } });
  const result = await clean({ minTalents: 10, minAuthority: 10, dryRun: true });
  assert.equal(result.byTalents, 2);
  assert.equal(result.byAuthority, 1);
  assert.deepEqual([...result.results].map(row => [row.userId, ...row.failedCriteria]),
    [["3", "authority"], ["2", "talentPointsTotal"]]);
});
