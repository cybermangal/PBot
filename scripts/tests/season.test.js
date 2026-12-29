"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readSeason, seasonOffers, readBoardBonuses } = require("../lib/season");
const { loadLetsCookState } = require("../lib/lets-cook");
const ok = data => ({ ok: true, data });
const now = Date.parse("2026-12-24T00:00:00Z");
const sec = now / 1000;

test("missing and empty seasons are distinct, and an empty feed adds no extra calls", async () => {
  const calls = [];
  const c = { get: async endpoint => { calls.push(endpoint); return ok({ events: [] }); } };
  assert.deepEqual((await readSeason(c, now)).events, []);
  assert.deepEqual(calls, ["/api/events/active"]);
  await assert.rejects(readSeason({ get: () => ok({}) }), /не вернула/);
  await assert.rejects(readSeason({ get: () => ({ status: 503, data: { error: "no_event" } }) }), /не вернула/);
  assert.deepEqual((await readSeason({ get: () => ({ status: 404, data: { error: "no_event" } }) })).events, []);
});

test("current, upcoming and claim windows use server deadlines and only project game fields", async () => {
  const events = [
    { type: "sani", status: "active", endsAt: sec + 60 },
    { type: "battle_train", status: "active", endsAt: sec - 6, claimUntil: sec + 70 },
    { type: "otrabotka", status: "active", startsAt: sec + 2, endsAt: sec + 300 },
    { type: "door_breaker", status: "finished", endsAt: sec + 200 },
    { type: "old", status: "claim", claimUntil: sec - 2 },
    { type: "future", title: "Новый праздник", status: "active", endsAt: new Date(now + 10000).toISOString() },
  ];
  const c = { get: async path => path === "/api/events/active" ? ok({ events }) : ok({
    runId: 7, phase: "active", level: 2, activeUntil: sec + 30, breath: 40, points: 240,
    sled: { durability: 12, maxDurability: 80 }, tokens: { a: 12, b: 4 }, race: { opponents: ["private"] },
  }) };
  const page = await readSeason(c, now);
  assert.deepEqual(page.events.map(e => [e.title, e.phase, e.until]), [
    ["Санки", "active", now + 30000], ["По этапу", "claim", now + 70000],
    ["Отработка", "upcoming", now + 2000], ["Новый праздник", "active", now + 10000],
  ]);
  assert.equal(page.events[0].progress.tokens, 16);
  assert.equal(page.events[0].progress.racing, true);
  assert.ok(!JSON.stringify(page).includes("private"));
});

test("a missing race is not an error and transient race errors preserve other events", async () => {
  const event = { type: "sani", status: "active", endsAt: sec + 60 };
  const make = status => ({ get: path => path.endsWith("active") ? ok({ events: [event] }) : { status, data: { error: "no_event" } } });
  assert.equal((await readSeason(make(404), now)).events.length, 0);
  assert.equal((await readSeason(make(503), now)).events[0].progress, null);
  assert.deepEqual(seasonOffers({ optWholesale: null, raid: { active: false } }), []);
  assert.deepEqual(seasonOffers({ raid: { isActive: true, endsAt: sec + 10, extra: 25 } }, now),
    [{ type: "raid", title: "Рейд", phase: "active", until: now + 10000 }]);
});

test("board bonuses use game-provided ranges and text", async () => {
  const c = { shodnyak: { buffs: () => ok({ active: { buffId: "x" }, catalog: [{
    fromPlace: 4, toPlace: 10, options: [{ title: "Отрава", buffId: "x", description: "+500", durationSeconds: 604800 }],
  }] }) } };
  const b = await readBoardBonuses(c);
  assert.deepEqual(b.catalog, [{ from: 4, to: 10, options: [{ title: "Отрава", description: "+500", duration: 604800, active: true }] }]);
});

test("cooking never treats missing data and service errors as a normal end", async () => {
  const response = status => ({ get: async () => ({ ok: false, status, data: { error: "no_event" } }) });
  assert.equal((await loadLetsCookState(response(404))).inactive, true);
  await assert.rejects(loadLetsCookState(response(503)));
  await assert.rejects(loadLetsCookState({ get: () => ok({}) }));
  assert.equal((await loadLetsCookState({ get: () => ok({ phase: "claim_only" }) })).inactive, false);
});
