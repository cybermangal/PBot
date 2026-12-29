const fs = require("node:fs/promises");
const path = require("node:path");

async function readJson(filePath, fallback) {
  try { return JSON.parse(await fs.readFile(filePath, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(value)}\n`, "utf8");
  try { await fs.rename(temp, filePath); }
  finally { await fs.unlink(temp).catch(() => {}); }
}

// Shared by all local UI instances. Reload data only after obtaining the lock.
async function locked(filePath, operation) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + 60_000;
  let handle;
  while (!handle) {
    try {
      handle = await fs.open(lockPath, "wx");
      try { await handle.writeFile(String(process.pid)); }
      catch (error) { await handle.close(); await fs.unlink(lockPath).catch(() => {}); throw error; }
    }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = Number(await fs.readFile(lockPath, "utf8").catch(() => ""));
      if (Number.isInteger(owner) && owner > 0) {
        let dead = false;
        try { process.kill(owner, 0); } catch (probeError) { dead = probeError.code === "ESRCH"; }
        if (dead) { await fs.unlink(lockPath).catch(() => {}); continue; }
      } else {
        const stat = await fs.stat(lockPath).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > 60_000) { await fs.unlink(lockPath).catch(() => {}); continue; }
      }
      if (Date.now() >= deadline) throw new Error("Локальное хранилище занято другим экземпляром.");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try { return await operation(); }
  finally { await handle.close(); await fs.unlink(lockPath); }
}

module.exports = { readJson, writeJson, locked };
