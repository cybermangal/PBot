const fs = require("node:fs/promises");
const { gzipSync, gunzipSync } = require("node:zlib");
const { locked, readJson, writeJson } = require("./local-store");
const { DIRECTORY_PATH, emptyDirectory, mergePlayer } = require("./player-directory");

const FORMAT = "pbot-players-v1";
const SOURCE = "historical-archive";
const FIELDS = ["nickname", "authority", "talentPointsTotal", "guildId",
  "achievementsUnlockedReward", "achievementsTotalReward", "bossWins"];
const THRESHOLDS = ["damage", "knife", "gunshot", "poison", "rubles"];
const MAX_BYTES = 64 * 1024 * 1024;

function check(valid) {
  if (!valid) throw new Error("Неверный формат каталога игроков. Скачайте файл ещё раз.");
}

function date(value) {
  check(typeof value === "string" && Number.isFinite(Date.parse(value)));
  return new Date(value).toISOString();
}

function counter(value) {
  check(Number.isSafeInteger(value) && value >= 0);
  return value;
}

function metricValue(key, value) {
  if (key === "nickname") {
    check(typeof value === "string" && value.trim() && value.length <= 150);
    return value;
  }
  if (key === "bossWins") {
    check(value && typeof value === "object" && !Array.isArray(value));
    return Object.fromEntries(Object.entries(value).map(([id, count]) => {
      check(/^\d+$/.test(id));
      return [id, counter(count)];
    }));
  }
  return counter(value);
}

// Project both outgoing and incoming data onto the same allowlist. In
// particular, friend lists, requests and the source of each stat stay local.
function portablePlayer(row) {
  const userId = row?.userId;
  check(typeof userId === "string" && /^[1-9]\d*$/.test(userId) && Number.isSafeInteger(Number(userId)));
  const player = { userId, firstSeenAt: date(row.firstSeenAt), lastSeenAt: date(row.lastSeenAt), metrics: {} };
  check(player.firstSeenAt <= player.lastSeenAt && row.metrics && typeof row.metrics === "object" && !Array.isArray(row.metrics));
  for (const key of FIELDS) {
    const metric = row.metrics[key];
    if (metric) player.metrics[key] = { observedAt: date(metric.observedAt), value: metricValue(key, metric.value) };
  }
  if (row.achievements) {
    player.achievements = { observedAt: date(row.achievements.observedAt) };
    for (const key of THRESHOLDS) {
      if (row.achievements[key] != null) player.achievements[key] = counter(row.achievements[key]);
    }
  }
  if (row.beard) {
    player.beard = { observedAt: date(row.beard.observedAt),
      startedAt: row.beard.startedAt === null ? null : date(row.beard.startedAt) };
  }
  return player;
}

function encodePlayers(directory) {
  check(directory?.schemaVersion === 1);
  const players = Object.entries(directory.players).map(([id, row]) => {
    check(id === row.userId);
    return portablePlayer(row);
  });
  const json = Buffer.from(JSON.stringify({ format: FORMAT, players }));
  check(players.length && json.length <= MAX_BYTES);
  return gzipSync(json, { level: 9 });
}

function decodePlayers(buffer) {
  let pack;
  try {
    pack = JSON.parse(gunzipSync(buffer, { maxOutputLength: MAX_BYTES }));
  } catch {
    throw new Error("Файл каталога повреждён или слишком большой. Скачайте его ещё раз.");
  }
  check(pack?.format === FORMAT && Array.isArray(pack.players) && pack.players.length);
  const rows = pack.players.map(portablePlayer);
  check(new Set(rows.map(row => row.userId)).size === rows.length);
  return rows;
}

function mergeRow(directory, row) {
  const old = directory.players[row.userId];
  const before = old && JSON.stringify(old);
  mergePlayer(directory, { userId: row.userId }, SOURCE, row.lastSeenAt);
  const player = directory.players[row.userId];
  if (Date.parse(row.firstSeenAt) < Date.parse(player.firstSeenAt)) player.firstSeenAt = row.firstSeenAt;
  for (const [key, metric] of Object.entries(row.metrics)) {
    const local = player.metrics[key];
    if (local && Date.parse(local.observedAt) >= Date.parse(metric.observedAt)) continue;
    player.metrics[key] = { ...metric, source: SOURCE };
    player[key] = metric.value;
  }
  for (const key of ["achievements", "beard"]) {
    if (!row[key] || (player[key] && Date.parse(player[key].observedAt) >= Date.parse(row[key].observedAt))) continue;
    if (key === "achievements" && player.achievements) {
      for (const field of THRESHOLDS) {
        const known = player.achievements[field];
        if (known > (row.achievements[field] || 0)) row.achievements[field] = known;
      }
    }
    player[key] = row[key];
  }
  return !old ? "added" : before === JSON.stringify(player) ? "unchanged" : "updated";
}

async function installPlayerPack(input, { filePath = DIRECTORY_PATH, dryRun = false } = {}) {
  check((await fs.stat(input)).size <= MAX_BYTES);
  const rows = decodePlayers(await fs.readFile(input));
  return locked(filePath, async () => {
    const directory = await readJson(filePath, emptyDirectory());
    check(directory?.schemaVersion === 1 && directory.players && typeof directory.players === "object" && !Array.isArray(directory.players));
    const result = { added: 0, updated: 0, unchanged: 0, backup: null };
    const hasLocal = Object.keys(directory.players).length > 0;
    for (const row of rows) result[mergeRow(directory, row)]++;
    if (!dryRun && (result.added || result.updated)) {
      if (hasLocal) {
        result.backup = filePath + "." + Date.now() + ".bak";
        await fs.copyFile(filePath, result.backup, fs.constants.COPYFILE_EXCL);
      }
      directory.updatedAt = new Date().toISOString();
      await writeJson(filePath, directory);
    }
    return result;
  });
}

module.exports = { encodePlayers, installPlayerPack };
