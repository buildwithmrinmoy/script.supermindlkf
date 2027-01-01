/** Read-only HTTP status page. Never accepts trading commands or serves files. */
import http from "node:http";

const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Supermind LKF · Service status</title>
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#0c1214;color:#edf5f1}*{box-sizing:border-box}body{margin:0}
main{max-width:1020px;margin:auto;padding:48px 24px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #293936;padding-bottom:25px}
.brand{font-size:20px;font-weight:750;letter-spacing:-.6px}.tag{font-size:12px;color:#adbdba;border:1px solid #354540;border-radius:30px;padding:8px 12px}
.hero{padding:70px 0 40px}.eyebrow{font-size:12px;letter-spacing:2px;color:#88d5b0;text-transform:uppercase}
h1{font-size:clamp(36px,6vw,60px);letter-spacing:-2px;margin:16px 0}p{color:#a7b8b2;line-height:1.7;max-width:650px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.card{background:#131e1c;border:1px solid #2c3e37;border-radius:18px;padding:26px}
.label{font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#a7b8b2}.value{font-size:25px;font-weight:650;margin:16px 0 8px}
small{color:#a7b8b2}.notice{margin:26px 0;padding:24px;border-radius:18px;background:#182621;border:1px solid #354f41}
footer{margin-top:48px;display:flex;justify-content:space-between;gap:20px;color:#81978d;font-size:12px}
@media(max-width:650px){.grid{grid-template-columns:1fr}.hero{padding-top:45px}footer{flex-direction:column}}
</style><script src="/status.js" defer></script></head>
<body><main><header><div class="brand">Supermind LKF<span style="color:#88d5b0">.</span></div><span class="tag">Service status</span></header>
<section class="hero"><div class="eyebrow">Niyam trading bot</div><h1>A clear view of your runtime.</h1>
<p>This page shows the running service and its latest exchange cycle. It refreshes automatically.</p></section>
<section class="grid" aria-live="polite"><div class="card"><div class="label">Web service</div><div class="value" id="service">Connecting…</div><small id="uptime">Checking uptime</small></div>
<div class="card"><div class="label">Execution mode</div><div class="value" id="mode">—</div><small id="mode-note">Checking configuration</small></div>
<div class="card"><div class="label">Exchange cycle</div><div class="value" id="cycle">—</div><small id="checked">Waiting for an update</small></div></section>
<div class="notice"><strong>Read-only status</strong><p style="margin-bottom:0">Trading controls, credentials, balances, and logs are kept private. An online service does not by itself confirm a successful connection to the exchange.</p></div>
<footer><span>Supermind LKF · Niyam</span><span id="updated">Updating status…</span></footer></main></body></html>`;

const SCRIPT = `
const set = (id, value) => document.getElementById(id).textContent = value;
async function refresh() {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error("Status unavailable");
    const state = await response.json();
    set("service", "Online");
    set("uptime", "Uptime: " + Math.floor(state.uptimeSeconds / 60) + " minutes");
    set("mode", state.dryRun ? "Dry run" : "Live");
    set("mode-note", state.dryRun ? "Orders are disabled" : "Uses server trading configuration");
    set("cycle", { waiting: "Waiting", running: "In progress", ok: "Successful", error: "Needs attention" }[state.cycleStatus] || "Unknown");
    set("checked", state.lastCycleAt ? "Completed: " + new Date(state.lastCycleAt).toLocaleString() : "First cycle has not completed");
    set("updated", "Updated " + new Date().toLocaleTimeString());
  } catch {
    set("service", "Unavailable");
    set("uptime", "Unable to reach the status service");
    set("mode", "Unknown");
    set("mode-note", "Configuration unavailable");
    set("cycle", "Unknown");
    set("checked", "Latest cycle unavailable");
    set("updated", "Connection lost · retrying automatically");
  }
}
refresh();
setInterval(refresh, 15000);
`;

export async function startStatusServer({ port, host = "127.0.0.1", state }) {
  if (!/^\d+$/.test(String(port)) || Number(port) < 0 || Number(port) > 65535) {
    throw new Error("WEB_PORT must be an integer between 0 and 65535");
  }
  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end();
      return;
    }
    const pathname = (req.url || "/").split("?")[0];
    let body;
    if (pathname === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      body = HTML;
    } else if (pathname === "/status.js") {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      body = SCRIPT;
    } else if (pathname === "/api/status" || pathname === "/healthz") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      // Explicit fields prevent secrets, errors, or account data leaking via state.
      body = JSON.stringify({
        service: "supermindlkf", status: "online",
        dryRun: Boolean(state.dryRun), cycleStatus: state.cycleStatus,
        lastCycleAt: state.lastCycleAt,
        uptimeSeconds: Math.floor(process.uptime()),
      });
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      body = "Not found";
    }
    res.end(req.method === "HEAD" ? undefined : body);
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(port), host, resolve);
  });
  return server;
}