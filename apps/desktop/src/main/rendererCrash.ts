const RELOAD_REASONS = new Set(["crashed", "oom", "abnormal-exit", "launch-failed"]);
const WINDOW_MS = 30_000;
const MAX_IN_WINDOW = 3;

export function allowRendererReload(
  times: number[],
  now: number,
  reason: string,
  quitting: boolean,
  alive: boolean
): boolean {
  if (quitting || !alive || !RELOAD_REASONS.has(reason)) {
    return false;
  }
  while (times.length > 0 && now - times[0] > WINDOW_MS) {
    times.shift();
  }
  if (times.length >= MAX_IN_WINDOW) {
    return false;
  }
  times.push(now);
  return true;
}
