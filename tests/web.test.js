import assert from "node:assert/strict";
import { test } from "node:test";
import { startStatusServer } from "../src/web.js";

test("status endpoint exposes only public runtime fields and tracks cycle failures", async (t) => {
  const state = {
    dryRun: true, cycleStatus: "error", lastCycleAt: "2027-01-01T00:00:00.000Z",
    apiKey: "private-key", apiSecret: "private-secret", error: "private-account-detail",
  };
  const server = await startStatusServer({ port: 0, state });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = "http://127.0.0.1:" + server.address().port;
  const response = await fetch(base + "/api/status");
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.deepEqual(Object.keys(status).sort(), ["service", "status", "dryRun", "cycleStatus", "lastCycleAt", "uptimeSeconds"].sort());
  assert.equal(status.cycleStatus, "error");
  assert.equal(status.dryRun, true);
  state.cycleStatus = "ok";
  assert.equal((await (await fetch(base + "/api/status")).json()).cycleStatus, "ok");
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  for (const url of ["/.env", "/.git/config", "/src/config.js", "/api/trade"]) {
    assert.equal((await fetch(base + url)).status, 404);
  }
  assert.equal((await fetch(base + "/api/status", { method: "POST" })).status, 405);
  const page = await fetch(base + "/");
  assert.match(await page.text(), /Supermind LKF/);
  assert.equal((await fetch(base + "/status.js")).status, 200);
  assert.equal(await (await fetch(base + "/", { method: "HEAD" })).text(), "");
});

test("invalid web ports fail before binding", async () => {
  for (const port of ["abc", "-1", "65536", "3.5"]) {
    await assert.rejects(startStatusServer({ port, state: {} }), /WEB_PORT/);
  }
});
test("PM2-style ESM launcher serves status from dotenv without starting live trading", { timeout: 15000 }, async (t) => {
  const { spawn } = await import("node:child_process");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { startMockServer } = await import("../src/mockServer.js");
  const exchange = await startMockServer({ port: 0, apiKey: "web-test", apiSecret: "web-test-secret" });
  t.after(() => exchange.close());
  const dir = await mkdtemp(path.join(tmpdir(), "supermind-web-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, "test.env");
  await writeFile(envFile, [
    "NIYAM_API_KEY=web-test", "NIYAM_API_SECRET=web-test-secret",
    "NIYAM_FAPI_BASE_URL=" + exchange.baseUrl,
    "NIYAM_API_BASE_URL=" + exchange.baseUrl,
    "DRY_RUN=true", "PLACE_NEW_ORDER=false", "WEB_PORT=0", "WEB_HOST=127.0.0.1",
    "STATE_FILE=" + path.join(dir, "state.json"),
  ].join("\n"), { mode: 0o600 });
  const env = { ...process.env };
  // The fixture must use only its own fake credentials, never a developer's env.
  for (const key of ["NIYAM_API_KEY", "NIYAM_API_SECRET", "NIYAM_FAPI_BASE_URL", "NIYAM_API_BASE_URL", "WEB_PORT", "WEB_HOST", "DRY_RUN", "PLACE_NEW_ORDER", "STATE_FILE"]) delete env[key];
  const { fileURLToPath } = await import("node:url");
  env.pm_exec_path = fileURLToPath(new URL("../src/main.js", import.meta.url));
  const wrapper = path.join(dir, "pm2-wrapper.cjs");
  await writeFile(wrapper, "import(" + JSON.stringify(new URL("../src/main.js", import.meta.url).href) + ");");
  const child = spawn(process.execPath, [wrapper, "--env-file", envFile, "--dry-run"], {
    cwd: new URL("..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill();
      await closed;
    }
  });
  let output = "";
  const port = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.once("exit", (code) => reject(new Error("CLI exited: " + code + " " + output)));
    child.stdout.on("data", chunk => {
      output += chunk.toString();
      const match = output.match(/"port":(\d+)/);
      if (match) resolve(Number(match[1]));
    });
    child.stderr.on("data", chunk => { output += chunk.toString(); });
  });
  const status = await (await fetch("http://127.0.0.1:" + port + "/api/status")).json();
  assert.equal(status.dryRun, true);
  assert.ok(["running", "ok"].includes(status.cycleStatus));
});