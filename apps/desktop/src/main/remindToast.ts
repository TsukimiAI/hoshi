import { BrowserWindow, ipcMain, screen } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getMainWindow } from "./hostUtils";
import { isPetScreenExcluded } from "./screenCapture";
import { getAvatarScale, spriteRect } from "./petWindow";

export const TOAST_W = 268;
export const TOAST_H = 128;

type ToastItem = { title: string; body: string; eventId: string; ttlMs?: number };

let toastWin: BrowserWindow | null = null;
let queued: ToastItem[] = [];
let visible = false;
let ipcReady = false;
let follow: (() => void) | null = null;
let followWin: BrowserWindow | null = null;
let pending: ToastItem | null = null;
let ttlTimer: NodeJS.Timeout | null = null;
let pageReady = false;
function toastHtml(): string {
  const dist = join(__dirname, "../renderer/remind-toast.html");
  if (existsSync(dist)) return dist;
  return join(__dirname, "../../src/renderer/remind-toast.html");
}

function toastBoundsFromPet(pet: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const wa = screen.getDisplayMatching({
    x: pet.x,
    y: pet.y,
    width: pet.width,
    height: pet.height
  }).workArea;
  const sprite = spriteRect(pet, getAvatarScale());
  let x = Math.round(sprite.x + sprite.width * 0.72);
  let y = Math.round(sprite.y + sprite.height * 0.06);
  if (x + TOAST_W > wa.x + wa.width) {
    x = wa.x + wa.width - TOAST_W;
  }
  if (x < wa.x) {
    x = wa.x;
  }
  if (y < wa.y) {
    y = wa.y;
  }
  if (y + TOAST_H > wa.y + wa.height) {
    y = Math.max(wa.y, wa.y + wa.height - TOAST_H);
  }
  return { x, y, width: TOAST_W, height: TOAST_H };
}

function layoutToast(): void {
  const main = getMainWindow();
  if (!main || main.isDestroyed() || !toastWin || toastWin.isDestroyed()) return;
  toastWin.setBounds(toastBoundsFromPet(main.getBounds()), false);
}

function unhookFollow(): void {
  if (followWin && follow && !followWin.isDestroyed()) {
    followWin.removeListener("move", follow);
    followWin.removeListener("moved", follow);
  }
  followWin = null;
  follow = null;
}

function hookFollow(win: BrowserWindow): void {
  unhookFollow();
  follow = () => layoutToast();
  followWin = win;
  win.on("move", follow);
  win.on("moved", follow);
}

function ensureIpc(): void {
  if (ipcReady) return;
  ipcReady = true;
  ipcMain.handle("hoshi:remind-toast-close", (event) => {
    if (!toastWin || event.sender !== toastWin.webContents) throw new Error("forbidden");
    hideToast();
  });
}

function pushPayload(): void {
  if (!toastWin || toastWin.isDestroyed() || !pageReady || !pending) return;
  toastWin.webContents.send("hoshi:remind-toast", {
    title: pending.title,
    body: pending.body
  });
  layoutToast();
  toastWin.setAlwaysOnTop(true, "floating");
  toastWin.showInactive();
  toastWin.moveTop();
  armTtl();
}

function armTtl(): void {
  if (ttlTimer) {
    clearTimeout(ttlTimer);
    ttlTimer = null;
  }
  const ttl = pending?.ttlMs ?? 0;
  if (ttl <= 0) return;
  ttlTimer = setTimeout(() => {
    ttlTimer = null;
    hideToast();
  }, ttl);
  ttlTimer.unref?.();
}

function hideToast(): void {
  visible = false;
  pending = null;
  if (ttlTimer) {
    clearTimeout(ttlTimer);
    ttlTimer = null;
  }
  if (toastWin && !toastWin.isDestroyed()) {
    toastWin.hide();
  }
  const next = queued.shift();
  if (next) {
    visible = true;
    void present(next);
  }
}

async function present(item: ToastItem, attempt = 0): Promise<void> {
  const main = getMainWindow();
  if (!main || main.isDestroyed()) {
    if (attempt < 20) {
      pending = item;
      setTimeout(() => {
        if (pending === item) void present(item, attempt + 1);
      }, 250).unref?.();
      return;
    }
    visible = false;
    pending = null;
    return;
  }
  pending = item;
  ensureIpc();
  try {
    if (!toastWin || toastWin.isDestroyed()) {
      pageReady = false;
      toastWin = new BrowserWindow({
        ...toastBoundsFromPet(main.getBounds()),
        frame: false,
        transparent: true,
        hasShadow: false,
        alwaysOnTop: true,
        resizable: false,
        skipTaskbar: true,
        show: false,
        webPreferences: {
          preload: join(__dirname, "../preload/remindToast.js"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          autoplayPolicy: "no-user-gesture-required"
        }
      });
      toastWin.setAlwaysOnTop(true, "floating");
      toastWin.setContentProtection(isPetScreenExcluded());
      toastWin.webContents.on("did-finish-load", () => {
        pageReady = true;
        pushPayload();
      });
      toastWin.on("closed", () => {
        toastWin = null;
        visible = false;
        pageReady = false;
        pending = null;
        unhookFollow();
      });
      await toastWin.loadFile(toastHtml());
    } else {
      pushPayload();
    }
    hookFollow(main);
    layoutToast();
  } catch {
    if (toastWin && !toastWin.isDestroyed()) {
      toastWin.destroy();
    }
    toastWin = null;
    pageReady = false;
    if (attempt < 3) {
      pending = item;
      setTimeout(() => {
        if (pending === item) void present(item, attempt + 1);
      }, 300).unref?.();
      return;
    }
    visible = false;
    pending = null;
  }
}

export function showingRemindEventId(): string {
  return visible && pending ? pending.eventId : "";
}

export function showRemindToast(item: ToastItem): void {
  if (visible && toastWin && !toastWin.isDestroyed()) {
    queued = queued.filter((row) => row.eventId !== item.eventId);
    pending = item;
    pushPayload();
    return;
  }
  visible = true;
  void present(item);
}

/**
 * 非日程的临时气泡（微信新消息等），到点自动消失。
 * 正在显示日程提醒时排队，避免把会错过的那条顶掉。
 */
export function showNoticeToast(item: { title: string; body: string; ttlMs?: number }): void {
  const notice: ToastItem = { title: item.title, body: item.body, eventId: "", ttlMs: item.ttlMs };
  if (visible && pending?.eventId) {
    queued = [...queued.filter((row) => row.body !== notice.body), notice].slice(-4);
    return;
  }
  if (visible && toastWin && !toastWin.isDestroyed()) {
    pending = notice;
    pushPayload();
    return;
  }
  visible = true;
  void present(notice);
}

export function refreshRemindToast(item: ToastItem): void {
  if (!visible || !pending || pending.eventId !== item.eventId) return;
  pending = item;
  pushPayload();
}

export function closeRemindToast(): void {
  queued = [];
  visible = false;
  pending = null;
  if (ttlTimer) {
    clearTimeout(ttlTimer);
    ttlTimer = null;
  }
  unhookFollow();
  if (toastWin && !toastWin.isDestroyed()) {
    toastWin.destroy();
  }
  toastWin = null;
}

export function relayoutRemindToast(): void {
  if (visible) layoutToast();
}

export function setRemindToastContentProtection(on: boolean): void {
  if (toastWin && !toastWin.isDestroyed()) {
    toastWin.setContentProtection(on);
  }
}
