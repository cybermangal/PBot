const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

const root = path.resolve(__dirname, "..", "..");
const windows = { skip: process.platform !== "win32", timeout: 20_000 };

async function launcherFixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const parent = await fs.mkdtemp(path.join(temp, "pbot-launch-"));
  t.after(async () => {
    const dir = await fs.realpath(parent);
    assert.equal(path.dirname(dir), temp);
    assert.match(path.basename(dir), /^pbot-launch-[\w-]+$/);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const dir = path.join(parent, "Тест Pbot (100%) & друзья!");
  await fs.mkdir(path.join(dir, "scripts"), { recursive: true });
  await fs.copyFile(path.join(root, "start-ui.bat"), path.join(dir, "start-ui.bat"));
  await fs.writeFile(path.join(dir, "VERSION"), "v1.0.0");
  // A stale helper may remain after an in-place upgrade. Never invoke it.
  await fs.writeFile(path.join(dir, "scripts", "resolve-node.bat"), "@echo UNEXPECTED_SYSTEM_FALLBACK\r\n@exit /b 1\r\n");
  return dir;
}

function launch(dir, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^path$/i.test(key)));
  env.Path = path.join(process.env.SystemRoot, "System32");
  env.NODE_OPTIONS = "--invalid-option-if-inherited";
  env.NODE_PATH = "invalid";
  env.PBOT_NODE_EXE = "invalid";
  return new Promise(resolve => {
    const child = execFile(process.env.ComSpec, ["/d", "/v:off", "/s", "/c",
      '""' + path.join(dir, "start-ui.bat") + '" ' + args + '"'], {
      env, cwd: path.dirname(dir), windowsHide: true, windowsVerbatimArguments: true, timeout: 12_000,
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end();
  });
}

test("portable launcher uses only the bundled executable from another working directory", windows, async t => {
  const folder = await launcherFixture(t);
  await fs.mkdir(path.join(folder, "runtime"));
  await fs.copyFile(process.execPath, path.join(folder, "runtime", "node.exe"));
  await fs.writeFile(path.join(folder, "scripts", "ui-server.js"), [
    'const assert = require("node:assert/strict");',
    'const path = require("node:path");',
    'assert.equal(process.cwd(), path.dirname(__dirname));',
    'assert.equal(process.execPath, path.resolve("runtime/node.exe"));',
    'assert.equal(process.env.NODE_PATH, undefined);',
    'assert.deepEqual(process.argv.slice(2), ["--no-open", "--port", "4312"]);',
    'console.log("LOCAL_RUNTIME_OK");',
  ].join("\n"));
  const result = await launch(folder, "--no-open --port 4312");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /LOCAL_RUNTIME_OK/);
  assert.doesNotMatch(result.stdout, /UNEXPECTED_SYSTEM_FALLBACK/);
});

test("incomplete portable extraction reports missing runtime instead of running a system installer", windows, async t => {
  const folder = await launcherFixture(t);
  const result = await launch(folder, "--no-open");
  assert.equal(result.code, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /Missing runtime\\node\.exe/);
  assert.doesNotMatch(result.stdout, /UNEXPECTED_SYSTEM_FALLBACK/);
});
