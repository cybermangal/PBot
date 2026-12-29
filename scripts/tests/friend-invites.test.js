const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { loadInviteLedger, runInviteBatch, inviteFromList } = require("../lib/friend-invites");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-invites-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, accountId: "123" };
}
const targets = ["1", "2", "3"].map((userId) => ({ userId }));

test("preview never sends or consumes targets, confirmed invitations persist per account", async (t) => {
  const options = await fixture(t);
  let sent = 0;
  const client = { friends: { sendRequest: async () => { sent++; return { ok: true, data: { success: true } }; } } };
  await runInviteBatch(client, targets, { ...options, dryRun: true });
  assert.equal(sent, 0);
  assert.deepEqual((await loadInviteLedger("123", options.directory)).sent, {});
  await runInviteBatch(client, targets, options);
  await runInviteBatch(client, targets, options);
  assert.equal(sent, 3);
  assert.deepEqual(Object.keys((await loadInviteLedger("123", options.directory)).sent), ["1", "2", "3"]);
  await runInviteBatch(client, [targets[0]], { ...options, accountId: "456" });
  assert.equal(sent, 4);
});

test("HTTP 200 rejections, throttling and transport failures stop the batch and remain retryable", async (t) => {
  const options = await fixture(t);
  for (const failure of [{ ok: true, status: 200, data: { success: false } }, { ok: true, status: 200, data: {} }, { ok: false, status: 429 }, new Error("transport")]) {
    let calls = 0;
    const rows = await runInviteBatch({ friends: { sendRequest: async () => { calls++; if (failure instanceof Error) throw failure; return failure; } } }, targets, options);
    assert.equal(calls, 1);
    assert.equal(rows[0].ok, false);
    assert.deepEqual((await loadInviteLedger("123", options.directory)).sent, {});
  }
});

test("concurrent local instances cannot send the same invitation twice", async (t) => {
  const options = await fixture(t);
  let sent = 0;
  const client = { friends: { sendRequest: async () => { sent++; await new Promise((resolve) => setImmediate(resolve)); return { ok: true, data: { success: true } }; } } };
  await Promise.all([runInviteBatch(client, targets, options), runInviteBatch(client, targets, options)]);
  assert.equal(sent, 3);
});

test("a full recipient skips just that row, stays out of sent IDs and is checked later", async (t) => {
  const options = { ...await fixture(t), delayMs: 0 };
  const sent = [], marks = [];
  const ok = data => ({ ok: true, status: 200, data });
  const client = { friends: {
    list: async () => ok([]), requests: async () => ok([]),
    sendRequest: async id => {
      sent.push(id);
      return id === "2" ? { ok: false, status: 400, data: { success: false,
        message: "У этого игрока уже максимальное количество друзей (5000)." } } : ok({ success: true });
    },
  } };
  const plan = await inviteFromList(client, targets, { ...options, batch: { setPlan() {}, completeTarget: (_, ok) => marks.push(ok) } });
  assert.deepEqual(sent, ["1", "2", "3"]);
  assert.deepEqual(marks, [true, null, true]);
  assert.deepEqual([plan.okCount, plan.skippedFull, plan.failCount, plan.notAttemptedTotal], [2, 1, 0, 0]);
  const ledger = await loadInviteLedger("123", options.directory);
  assert.deepEqual(Object.keys(ledger.sent), ["1", "3"]);
  assert.ok(ledger.fullUntil["2"] > Date.now());
  const repeat = await inviteFromList(client, [...targets, { userId: "4" }], { ...options, max: 1, dryRun: true });
  assert.deepEqual(repeat.targets, [{ userId: "4" }]);
  assert.equal(repeat.skippedFull, 1);
  ledger.fullUntil["2"] = Date.now() - 1;
  await fs.writeFile(path.join(options.directory, "123.json"), JSON.stringify(ledger));
  assert.deepEqual((await inviteFromList(client, targets, { ...options, dryRun: true })).targets, [targets[1]]);
});

test("a sender limit or rate limit stops invites, even with a similar recipient message", async (t) => {
  const options = await fixture(t);
  for (const [status, who] of [[400, "вас"], [429, "этого игрока"], [503, "этого игрока"]]) {
    const client = { friends: { sendRequest: async () => ({ status, ok: false,
      data: { message: "У " + who + " уже максимальное количество друзей (5000)." } }) } };
    const result = await runInviteBatch(client, targets, options);
    assert.equal(result.length, 1);
    assert.equal(result[0].ok, false);
  }
});

test("different ID spellings across lists, requests and rankings cannot create a second invitation", async t => {
  const options = await fixture(t);
  const client = { friends: {
    list: async () => ({ ok: true, data: ["001"] }),
    requests: async ({ page }) => ({ ok: true, data: page ? [] : [
      { fromUserId: "002", toUserId: 123 }, { fromUserId: 123, toUserId: "003" },
    ] }),
  } };
  const rows = ["1", "02", "3", 4, "004", "0123", 0].map(userId => ({ userId }));
  const r = await inviteFromList(client, rows, { ...options, dryRun: true });
  assert.deepEqual(r.targets, [{ userId: "4" }]);
  assert.deepEqual([r.skippedSelf, r.skippedExisting, r.skippedIncoming, r.skippedSent], [1, 1, 1, 1]);
});
