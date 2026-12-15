const { spawn } = require("node:child_process");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");

const pid = Number(process.argv[2]);
const quitFile = process.argv[3] ?? "";
const execPath = process.argv[4] ?? "";
const stampFile = process.argv[5] ?? "";
const WINDOW_MS = 60_000;
const MAX_RESTARTS = 3;

function alive(target) {
  try {
    process.kill(target, 0);
    return true;
  } catch {
    return false;
  }
}

function quitRequested() {
  return quitFile.length > 0 && existsSync(quitFile);
}

function stamps() {
  try {
    const parsed = JSON.parse(readFileSync(stampFile, "utf8"));
    return Array.isArray(parsed) ? parsed.map((item) => Number(item)).filter((item) => Number.isFinite(item)) : [];
  } catch {
    return [];
  }
}

setInterval(() => {
  if (!Number.isInteger(pid) || pid <= 0 || !execPath) {
    process.exit(0);
  }
  if (quitRequested()) {
    process.exit(0);
  }
  if (alive(pid)) {
    return;
  }
  if (quitRequested()) {
    process.exit(0);
  }
  const now = Date.now();
  const recent = stamps().filter((item) => now - item < WINDOW_MS);
  if (recent.length >= MAX_RESTARTS) {
    process.exit(0);
  }
  recent.push(now);
  try {
    writeFileSync(stampFile, JSON.stringify(recent));
  } catch {
    process.exit(0);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(execPath, [], { detached: true, stdio: "ignore", env });
  child.unref();
  process.exit(0);
}, 1000);
