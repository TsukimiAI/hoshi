import type { BrowserWindow } from "electron";

export const PET_WINDOW_BASE = { width: 520, height: 360 };
const AVATAR_BASE = { width: 168, height: 280 };

export function petWindowSize(avatarScale: number): { width: number; height: number } {
  const scale = Number.isFinite(avatarScale) ? avatarScale : 1;
  return {
    width: Math.round(PET_WINDOW_BASE.width + (scale - 1) * AVATAR_BASE.width),
    height: Math.round(PET_WINDOW_BASE.height + (scale - 1) * AVATAR_BASE.height)
  };
}

/** 以左下角为锚点缩放桌宠窗口，避免立绘变化时整窗跳动。 */
export function scalePetWindow(win: BrowserWindow | null, avatarScale: number): void {
  if (!win || win.isDestroyed()) {
    return;
  }
  const size = petWindowSize(avatarScale);
  const bounds = win.getBounds();
  if (bounds.width === size.width && bounds.height === size.height) {
    return;
  }
  win.setBounds(
    {
      x: bounds.x,
      y: bounds.y + bounds.height - size.height,
      width: size.width,
      height: size.height
    },
    false
  );
}
