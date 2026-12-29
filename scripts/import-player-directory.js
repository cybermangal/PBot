const path = require("node:path");
const { ROOT_DIR } = require("./lib/pbot");
const { getInstancePaths } = require("./lib/ui-instance");
const { importPlayerArchive } = require("./lib/player-directory");
const { installPlayerPack } = require("./lib/player-pack");

(async () => {
  const args = process.argv.slice(2);
  if (args.length) {
    const dryRun = args.includes("--dry-run");
    if (args[0] !== "--file" || !args[1] || args[1].startsWith("--") || args.length !== (dryRun ? 3 : 2)) {
      throw new Error("Укажите --file PBot-players.pbot [--dry-run]");
    }
    const result = await installPlayerPack(path.resolve(args[1]), { dryRun });
    console.log(dryRun ? "Проверка без записи" : "Импорт завершён");
    console.log(`Новых игроков: ${result.added}, обновлено: ${result.updated}, без изменений: ${result.unchanged}.`);
    if (result.backup) console.log("Резервная копия: " + result.backup);
    return;
  }
  const base = getInstancePaths(ROOT_DIR, 4311).artifactsDir;
  const fs = require("node:fs/promises");
  const instances = await fs.readdir(path.join(base, "instances"), { withFileTypes: true }).catch(() => []);
  const dirs = [path.join(base, "damage-history"), ...instances.filter((entry) => entry.isDirectory())
    .map((entry) => path.join(base, "instances", entry.name, "damage-history"))];
  const result = await importPlayerArchive(dirs, undefined, ({ filesRead, players }) => {
    process.stdout.write(`Прочитано снимков: ${filesRead}; уникальных игроков: ${players}\n`);
  });
  process.stdout.write(`Импорт завершён: ${result.players} игроков из ${result.filesRead} снимков.\n`);
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
