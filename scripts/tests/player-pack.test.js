const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync, gzipSync } = require("node:zlib");
const { emptyDirectory, mergePlayer, asCollected } = require("../lib/player-directory");
const { encodePlayers, installPlayerPack } = require("../lib/player-pack");

const start = "2026-01-01T00:00:00.000Z";
const middle = "2026-01-02T00:00:00.000Z";
const end = "2026-01-03T00:00:00.000Z";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbot-pack-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "PBot-players.pbot");
  const filePath = path.join(dir, "player-directory.json");
  const directory = emptyDirectory();
  mergePlayer(directory, { userId: "1", nickname: "Иван", authority: 25 }, "incoming-requests", start);
  mergePlayer(directory, { userId: "1", talentPointsTotal: 12, achievements: { knife: 5 } }, "personal-file", middle);
  mergePlayer(directory, { userId: "2", talentPointsTotal: 0 }, "friend-profiles", middle);
  directory.imports.archive = { path: "private" };
  directory.players["1"].token = "private";
  directory.players["1"].metrics.authority.initData = "private";
  directory.players["1"].achievements.extra = "private";
  const bytes = encodePlayers(directory);
  await fs.writeFile(input, bytes);
  return { input, filePath, bytes };
}

test("player pack contains only game stats, preserves zeroes and can seed a clean installation", async t => {
  const { input, filePath, bytes } = await fixture(t);
  assert.doesNotMatch(gunzipSync(bytes).toString(), /private|token|initData|incoming-requests|friend-profiles|personal-file|sourceSeenAt/);
  const result = await installPlayerPack(input, { filePath });
  assert.deepEqual(result, { added: 2, updated: 0, unchanged: 0, backup: null });
  const directory = JSON.parse(await fs.readFile(filePath));
  assert.equal(directory.players["2"].talentPointsTotal, 0);
  assert.equal(directory.players["1"].achievements.knife, 5);
  assert.equal(directory.players["1"].metrics.authority.observedAt, start);
  assert.deepEqual(asCollected(directory, { sources: "all", search: "иван" }).uniqueIds.ids, ["1"]);
});

test("import merges by field, backs up once, respects dry-run and skips repeat writes", async t => {
  const { input, filePath } = await fixture(t);
  const local = emptyDirectory();
  mergePlayer(local, { userId: "1", talentPointsTotal: 1 }, "friend-profiles", start);
  mergePlayer(local, { userId: "1", authority: 50, achievements: { knife: 10 } }, "personal-file", end);
  mergePlayer(local, { userId: "3", nickname: "Местный" }, "friend-list", start);
  const original = JSON.stringify(local);
  await fs.writeFile(filePath, original);
  const preview = await installPlayerPack(input, { filePath, dryRun: true });
  assert.deepEqual(preview, { added: 1, updated: 1, unchanged: 0, backup: null });
  assert.equal(await fs.readFile(filePath, "utf8"), original);
  const result = await installPlayerPack(input, { filePath });
  assert.equal(await fs.readFile(result.backup, "utf8"), original);
  const { players } = JSON.parse(await fs.readFile(filePath));
  assert.equal(players["1"].authority, 50);
  assert.equal(players["1"].achievements.knife, 10);
  assert.equal(players["1"].talentPointsTotal, 12);
  assert.equal(players["3"].nickname, "Местный");
  assert.deepEqual(await installPlayerPack(input, { filePath }), { added: 0, updated: 0, unchanged: 2, backup: null });
});

test("malformed packs and duplicate IDs leave the existing directory untouched", async t => {
  const { input, filePath, bytes } = await fixture(t);
  const pack = JSON.parse(gunzipSync(bytes));
  await fs.writeFile(filePath, JSON.stringify(emptyDirectory()));
  for (const id of ["__proto__", "1", "0", "03"]) {
    pack.players[1].userId = id;
    await fs.writeFile(input, gzipSync(JSON.stringify(pack)));
    await assert.rejects(installPlayerPack(input, { filePath }), /формат/);
  }
  await fs.writeFile(input, bytes.subarray(0, 12));
  await assert.rejects(installPlayerPack(input, { filePath }), /повреждён/);
  assert.deepEqual(JSON.parse(await fs.readFile(filePath)), emptyDirectory());
});
