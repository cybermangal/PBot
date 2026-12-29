"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { inspectStashes, checkTransfer, changeStashWish } = require("../lib/stash-tools");
const { __test } = require("../lib/ui-service");

const ok = data => ({ ok: true, data });
const item = { prisonId: 2, collectionId: 5, itemId: 1 };

function fixture() {
  const calls = [];
  const first = { 1: 0, 2: 3 };
  const full = { 1: 5, 2: 5 };
  const sets = [{ id: 5 }, { id: 6 }].map(set => ({ ...set, items: [{ id: 1 }, { id: 2 }] }));
  const records = {
    wishlistMaxItems: 1,
    collections: [{ prisonid: 2, prison: "Зона", collections: sets }],
    playerProgress: { data: { 2: { 5: { items: first }, 6: { items: full } } }, wishlist: [] },
  };
  const client = { collection: {
    full: async () => ok(records),
    wishlistAdd: async ({ userId, ...entry }) => {
      assert.equal(userId, "120");
      calls.push("add");
      records.playerProgress.wishlist.push(entry);
      return ok({ success: true });
    },
    wishlistRemove: async () => {
      calls.push("remove");
      records.playerProgress.wishlist.length = 0;
      return ok({ success: true });
    },
    give: async ({ toUserId, collectionId, itemId }) => {
      assert.equal(toUserId, "122");
      if (calls.length > 0) return ok({ success: false, message: "Лимит" });
      records.playerProgress.data[2][collectionId].items[itemId]--;
      calls.push({ collectionId, itemId });
      return ok({ success: true });
    },
  } };
  return { records, client, calls, first, full };
}

test("missing and already requested items are shown while owned extras stay off the list", () => {
  const { records } = fixture();
  const view = inspectStashes(ok(records));
  assert.equal(view.wishlist.limit, 1);
  assert.equal(view.duplicates, 10);
  assert.equal(view.wishlist.items.length, 1);
  assert.equal(view.wishlist.items[0].itemId, 1);
  assert.equal(view.totals.sellableCycles, 5);
  delete records.playerProgress.wishlist;
  assert.equal(inspectStashes(ok(records)).wishlist.available, false);
  assert.throws(() => inspectStashes({ ok: false, data: records }), /коллекции/);
  assert.throws(() => inspectStashes(ok({ collections: records.collections })), /коллекции/);
});

test("wishlist rechecks missing items and limit and can remove a wish after receiving it", async () => {
  const { client, records, calls, first } = fixture();
  const add = (patch = {}) => changeStashWish(client, "120", { ...item, wanted: true, ...patch });
  assert.equal((await add({ dryRun: true })).dryRun, true);
  assert.deepEqual(calls, []);
  await assert.rejects(add({ itemId: 2 }), /изменилась/);
  await add();
  assert.equal(inspectStashes(ok(records)).wishlist.items[0].wanted, true);
  await assert.rejects(add(), /изменилась/);
  first[2] = 0;
  await assert.rejects(add({ itemId: 2 }), /заполнен/);
  first[1] = 1;
  await add({ wanted: false });
  await assert.rejects(add({ wanted: false }), /изменилась/);
  assert.deepEqual(calls, ["add", "remove"]);
});

test("wishlist does not claim success when the game rejects a change", async () => {
  const { client } = fixture();
  client.collection.wishlistAdd = async () => ok({ success: false, message: "Слишком часто" });
  await assert.rejects(changeStashWish(client, "120", { ...item, wanted: true }), /Слишком часто/);
});

test("explicit gifts prefer extras outside complete sets and stop on the first refusal", async () => {
  const { client, calls, first, full } = fixture();
  const result = await __test.sendDuplicateStashes(client, "120", 5, "122");
  assert.equal(result.successes.length, 1);
  assert.equal(result.failures.length, 1);
  assert.deepEqual(calls, [{ collectionId: 5, itemId: 2 }]);
  assert.equal(first[2], 2);
  assert.equal(full[1], 5);
  assert.equal(result.reason, "stash_give_failed");
});

test("concurrent gifts do not both consume the last duplicate", async () => {
  const { client, first, full } = fixture();
  first[2] = 2;
  full[1] = full[2] = 1;
  const [a, b] = await Promise.all([1, 2].map(() => __test.sendDuplicateStashes(client, "120", 1, "122")));
  assert.equal(a.successes.length, 1);
  assert.equal(b.reason, "stash_busy");
  assert.equal((await __test.sendDuplicateStashes(client, "120", 2, "122")).reason, "no_duplicate_stashes");
  assert.equal(first[2], 1);
});

test("manual transfer requires another player and a positive integer quantity", () => {
  const attempt = (recipientId, count) => checkTransfer("120", { recipientId, count });
  for (const id of ["", "120", "0", "0120", "NaN", 120, "1e10"]) assert.throws(() => attempt(id, 1));
  for (const count of [0, -2, 1.5, 101, "2", null]) assert.throws(() => attempt("121", count));
  assert.doesNotThrow(() => attempt("121", 100));
});
