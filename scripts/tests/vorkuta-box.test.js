const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { normalizeBox, isNoVorkutaBoxesResponse, openBox } = require("../lib/vorkuta-box");
const { createApiClient } = require("../lib/api-client");

async function createFixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-vbox-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const counts = { available: 3, writes: 0, reads: 0 };
  const client = {
    players: { init: async () => {
      counts.reads++;
      return { ok: true, data: { success: true, currencies: { vbox: counts.available } } };
    } },
    vbox: { open: async () => {
      counts.writes++;
      counts.available--;
      const data = { success: true, newBalances: { vbox: counts.available }, rewards: { authority: 100 } };
      return { ok: true, data: counts.writes % 2 ? data : { success: true, data } };
    } },
  };
  const open = (expected, options) => openBox(client, "726", {
    expectedAccountId: "726", expectedCount: expected, dryRun: false, ...options,
  }, dir);
  return { client, counts, open };
}

test("Vorkuta reads only reward fields and resolves the local tattoo preview by id", () => {
  const data = {
    vboxLeft: null, newBalances: { vbox: "7", sugar: 55555, token: "secret" }, token: "secret",
    rewards: { authority: 100, SOAP: "3", sugar: -4, paper: null, hides: 3, nested: {}, token: 123 },
    stashGearReward: [{ id: 8, name: "Спальник", qty: 2, image: "assets/Test.webp", auth: "secret" },
      { id: 9, title: "Тапки", qty: 0, image: "javascript:alert(1)" }, null],
    hidesTotal: 3, tattooId: 7,
  };
  const box = normalizeBox(data, { items: [
    { type: "clothing", name: "Чужая вещь", id: 7 },
    { type: "tattoo", name: "Лёд", id: 7, imageUrl: "/assets/Ink.webp" },
  ] });
  assert.equal(box.vboxLeft, 7);
  assert.deepEqual(box.rewards, { authority: 100, soap: 3 });
  assert.equal(box.hidesTotal, 3);
  assert.deepEqual(box.stashGearReward.map(r => [r.name, r.qty]), [["Спальник", 2], ["Тапки", 1]]);
  assert.match(box.stashGearReward[0].image, /\/assets\/Test\.webp$/);
  assert.equal(box.stashGearReward[1].image, null);
  assert.equal(box.tattoo.name, "Лёд");
  assert.match(box.tattoo.image, /\/assets\/Ink\.webp$/);
  assert.doesNotMatch(JSON.stringify(box), /token|secret|auth"|55555/);
  const fromResult = normalizeBox({ tattoo: { id: "19", title: "Лес", cardPreviewUrl: "assets/A.webp" } });
  assert.equal(fromResult.tattoo.name, "Лес");
  assert.equal(fromResult.tattoo.id, 19);
  assert.equal(fromResult.vboxLeft, null);
});

test("rewards use the same currency keys as the wallet for either game naming scheme", () => {
  const result = normalizeBox({ rewards: {
    blackMatches: 1, black_matches: 2, condensedMilk: "4", fortuneTickets: 6, SOAP: 12, authToken: 9,
  } });
  assert.deepEqual(result.rewards, { black_matches: 3, condensed_milk: 4, fortune_tickets: 6, soap: 12 });
});

test("the Vorkuta catalog shortcut follows actual boss drops and their modes", async () => {
  const catalog = [{ id: 39, title: "Беспредел", victoryLoot: { drops: [
    { type: "vbox", mode: "avtoritetny" }, { type: "vbox", mode: "avtoritetny" },
  ] } }, { id: 60, title: "Ява", victoryLoot: { drops: [{ type: "tattoo" }] } }];
  const context = { getBossCatalogItems: () => catalog, formatBossModeLabel: () => "Авторитетный" };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, "../../ui/vorkuta.js"), "utf8"), context);
  const get = () => Array.from(context.vorkutaSources(), entry => [entry.id, entry.label]);
  assert.deepEqual(get(), [[39, "Беспредел · Авторитетный"]]);
  catalog[0].victoryLoot.drops.length = 0;
  assert.deepEqual(get(), []);
  catalog[1].victoryLoot.drops.push({ type: "vbox", mode: "all" });
  assert.deepEqual(get(), [[60, "Ява · Все режимы"]]);
});

test("unknown balance, final success and authentication errors are distinct from an empty stock", () => {
  for (const value of ["", null, undefined, -1, false]) {
    assert.equal(isNoVorkutaBoxesResponse({ ok: false, status: 400, data: {
      success: false, vboxLeft: value, newBalances: null,
    } }), false);
  }
  for (const status of [401, 403, 429, 500, 503]) {
    assert.equal(isNoVorkutaBoxesResponse({ ok: false, status, data: { success: false, vboxLeft: 0 } }), false);
  }
  assert.equal(isNoVorkutaBoxesResponse({ ok: true, data: { success: true, vboxLeft: 0 } }), false);
  assert.equal(isNoVorkutaBoxesResponse({ ok: true, data: { data: { success: false, code: "no_vbox" } } }), true);
  assert.equal(isNoVorkutaBoxesResponse({ ok: false, status: 400, data: { message: "Ящики Воркуты закончились" } }), true);
});

test("one balance check for the series, one opening per box and a live read after restocking", async t => {
  const { open, counts } = await createFixture(t);
  for (let i = 3; i > 0; i--) {
    const result = await open(i, { continuing: i < 3 });
    assert.equal(result.opened, true);
    assert.equal(result.vboxLeft, i - 1);
    assert.equal(result.rewards.authority, 100);
  }
  assert.deepEqual(counts, { available: 0, reads: 1, writes: 3 });
  assert.equal((await open(1)).reason, "no_vbox");
  counts.available = 1;
  assert.equal((await open(1)).opened, true);
  assert.deepEqual(counts, { available: 0, reads: 3, writes: 4 });
});

test("previews, invalid account, unknown count and stale balances cannot spend a box", async t => {
  const { open, counts } = await createFixture(t);
  await assert.rejects(open(3, { expectedAccountId: 23 }), /Аккаунт/);
  await assert.rejects(open(null), /количество/);
  assert.equal(counts.reads, 0);
  assert.equal((await open(3, { dryRun: undefined })).allowed, true);
  assert.equal((await open(2)).reason, "balance_changed");
  counts.available = null;
  await assert.rejects(open(1), /количество/);
  assert.equal(counts.writes, 0);
});

test("two tabs on the same initial stock do not open the same amount twice", async t => {
  const { open, counts } = await createFixture(t);
  const results = await Promise.all([open(3), open(3)]);
  assert.equal(results.filter(r => r.opened).length, 1);
  assert.equal(results.find(r => !r.opened).reason, "balance_changed");
  assert.equal(counts.writes, 1);
});

test("a missing remainder is read separately, a lost response never replays the write", async t => {
  const { open, counts, client } = await createFixture(t);
  client.vbox.open = async () => {
    counts.writes++;
    counts.available--;
    if (counts.writes === 2) throw new Error("sensitive");
    return { ok: true, data: { success: true, vboxLeft: null } };
  };
  assert.equal((await open(3)).vboxLeft, 2);
  assert.equal(counts.reads, 2);
  await assert.rejects(open(2, { continuing: true }), /мог открыться/);
  assert.equal((await open(2, { continuing: true })).reason, "balance_changed");
  assert.equal(counts.writes, 2);
  client.vbox.open = async () => ({ ok: true, data: {} });
  await assert.rejects(open(1), /не подтвердила/);
});

test("Vorkuta never retries a write rejected due to rate limiting", async t => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return new Response('{"success":false}', { status: 429, headers: { "content-type": "application/json", "retry-after": "0" } });
  };
  const api = await createApiClient({ baseUrl: "https://pbot.test", persistSession: false,
    session: { game: { accessToken: "test-token" } }, minRequestIntervalMs: 0 });
  assert.equal((await api.vbox.open({ rateLimitRetries: 3 })).status, 429);
  assert.equal(calls, 1);
});

test("the result groups duplicate items without merging a tattoo with a camera item of the same id", async () => {
  const context = { CURRENCY_LABELS: { authority: "Авторитет" }, BOSS_STASH_ICON_URL: "/icon" };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, "../../ui/vorkuta.js"), "utf8"), context);
  const rows = new Map();
  const result = normalizeBox({ rewards: { authority: 40 }, hidesTotal: 3,
    stashGearReward: [{ id: 8, name: "Вещь", qty: 3 }], tattoo: { id: 8, name: "Сова" } });
  for (let i = 0; i < 2; i++) context.addVorkutaRewards(rows, result);
  assert.deepEqual([...rows.values()].map(row => [row.label, row.amount]), [
    ["Авторитет", 80], ["Нычки", 6], ["Вещь", 6], ["Наколка · Сова", 2],
  ]);
});
