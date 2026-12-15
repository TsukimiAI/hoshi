import { showNoticeToast } from "./remindToast";

export function capNotify(title: unknown, body: unknown): void {
  const t = String(title ?? "").trim().slice(0, 120) || "星奈";
  const b = String(body ?? "").trim().slice(0, 2000);
  showNoticeToast({ title: t, body: b, ttlMs: 8000 });
}
