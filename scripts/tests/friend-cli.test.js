const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

// Isolate the CLI's shared ledger and the per-account action history.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbot-command-check-"));
process.env.PBOT_DATA_ROOT = root;
test.after(() => fs.rmSync(root, { force: true, recursive: true }));

const api = require("../lib/api-client");
const ok = (data) => ({ ok: true, status: 200, data });
const calls = [];
const mutation = async (target) => { calls.push(target); return ok({ success: true }); };
const client = {
  friends: {
    list: async () => ok([2, 8, 9]),
    requests: async ({ page }) => ok(page ? [] : [
      { userId: 3, isIncoming: true }, { userId: 4, isIncoming: false },
    ]),
    sendRequest: mutation, remove: mutation,
    profiles: async (page) => ok(page ? [] : [
      { userId: 2, authority: 90 }, { userId: 8, authority: 30 }, { userId: 9, authority: 15 },
    ]),
    top100: async () => ok([1, 2, 3, 4, 5, 6, 8].map((id) => ({ userId: id, rank: id, authority: 900 - id }))),
  },
  interactions: { perform: mutation },
};
api.createApiClient = async () => client;
api.loadSessionSnapshot = async () => ({ telegram: { initDataUnsafe: { user: { id: 1 } } } });
const cli = require("../api-cli").__test;
const args = (...flags) => cli.parseArgs(flags);

test("explicit CLI dry runs never send a request, remove a friend or perform an interaction", async () => {
  const options = args("--ids", "1,2,3,4,5,5", "--type", "Fight", "--dry-run", "--delay-ms=0");
  const add = await cli.handleBulk("friends:add", options, client, "1");
  assert.deepEqual(add.targets.map((row) => row.userId), ["5"]);
  assert.deepEqual([add.skippedSelf, add.skippedExisting, add.skippedIncoming, add.skippedSent], [1, 1, 1, 1]);
  const remove = await cli.handleBulk("friends:remove", options, client, "1");
  assert.deepEqual(remove.results, [{ id: "2", dryRun: true }]);
  assert.equal((await cli.handleInteraction({ ...options, to: "5" }, client, "1")).dryRun, true);
  assert.equal((await cli.handleInteractionBatch(options, client, "1")).results.every((r) => r.dryRun), true);
  await assert.rejects(cli.handleInteraction({ ...options, to: "5", "dry-run": "typo" }, client, "1"), /dry-run/);
  assert.deepEqual(calls, []);
});

test("CLI leaderboard batches apply the cap after pending requests and intersect actions with the live roster", async () => {
  const options = args("--sources", "authority-top", "--max", "1", "--type", "Harknut", "--dry-run");
  const plan = await cli.handleCollectedInviteBatch(options, client, "1");
  assert.equal(plan.selectedTotal, 1);
  assert.equal(plan.targets[0].userId, "5");
  const interaction = await cli.handleCollectedInteractionBatch(options, client, "1");
  assert.equal(interaction.targets[0].userId, "8");
  assert.equal(interaction.dryRun, true);
  assert.deepEqual(calls, []);
});

test("CLI invitations honor previous sends, stop on a nested failure and fail closed if the roster disappears", async () => {
  const options = args("--ids", "10,11,12", "--delay-ms=0");
  const posted = [];
  const c = { friends: {
    ...client.friends,
    sendRequest: async (id) => {
      posted.push(id);
      return ok({ data: { success: id !== "11" } });
    },
  } };
  const batch = await cli.handleBulk("friends:add", options, c, "1");
  assert.deepEqual(posted, ["10", "11"]);
  assert.equal(batch.failCount, 1);
  assert.equal(batch.notAttemptedTotal, 1);
  const review = await cli.handleBulk("friends:add", { ...options, "dry-run": true }, c, "1");
  assert.deepEqual(review.targets.map((row) => row.userId), ["11", "12"]);
  c.friends.list = async () => ({ ok: false, status: 503 });
  await assert.rejects(cli.handleBulk("friends:add", options, c, "1"), /503/);
  assert.deepEqual(posted, ["10", "11"]);
});

test("CLI talents shares the batch cache, excludes self, requires an explicit scope and never writes to the game", async () => {
  const reads = [];
  client.friends.achievementSummary = async id => { reads.push(id); return ok({ overview: { talentPointsTotal: +id * 20 } }); };
  const run = (...flags) => cli.handleFriendTalents(args(...flags), "1");
  const mutations = calls.length;
  await assert.rejects(run(), /--ids/);
  await assert.rejects(run("--scope", "friends", "--force"), /--force/);
  await assert.rejects(run("--scope", "all"), /--scope/);
  await assert.rejects(run("--ids", "1,2,3", "--scope", "friends"), /--scope/);
  await assert.rejects(run("--ids", "1,2,3", "--dry-run", "invalid"), /dry-run/);
  assert.equal((await run("--scope", "friends", "--dry-run")).total, 3);
  assert.deepEqual(reads, []);
  const first = await run("--ids", "1,2,2,8");
  assert.deepEqual(first.knownTalents, { 2: 40, 8: 160 });
  assert.equal(first.skippedSelf, true);
  assert.equal((await run("--scope", "friends")).total, 1);
  assert.equal((await run("--scope", "friends")).total, 0);
  assert.deepEqual(reads, ["2", "8", "9"]);
  await run("--ids", "2", "--force");
  assert.deepEqual(reads, ["2", "8", "9", "2"]);
  assert.equal(calls.length, mutations);
});
