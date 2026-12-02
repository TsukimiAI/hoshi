import { screen, type BrowserWindow } from "electron";

export const AVATAR_BASE = { width: 168, height: 280 };

export const PET_WINDOW_MIN = { width: 48, height: 48 };
export const PET_WINDOW_MAX = { width: 1200, height: 1200 };

export type Rect = { x: number; y: number; width: number; height: number };

let avatarScaleCache = 1;

export function setAvatarScale(scale: number): void {
  avatarScaleCache = Number.isFinite(scale) && scale > 0 ? scale : 1;
}

export function getAvatarScale(): number {
  return avatarScaleCache;
}

/** 窗口只包住立绘；聊天框打开时由渲染层测量后 fit 放大。 */
export function petWindowSize(avatarScale: number): { width: number; height: number } {
  const scale = Number.isFinite(avatarScale) ? avatarScale : 1;
  return { width: Math.ceil(AVATAR_BASE.width * scale), height: Math.ceil(AVATAR_BASE.height * scale) };
}

/** 立绘在窗口里的位置：贴左下角。 */
export function spriteRect(bounds: Rect, avatarScale: number): Rect {
  const scale = Number.isFinite(avatarScale) ? avatarScale : 1;
  const width = AVATAR_BASE.width * scale;
  const height = AVATAR_BASE.height * scale;
  return {
    x: bounds.x,
    y: bounds.y + bounds.height - height,
    width,
    height
  };
}

export function clampPetWindowSize(width: number, height: number): { width: number; height: number } {
  const fallback = petWindowSize(avatarScaleCache);
  const w = Number.isFinite(width) ? Math.round(width) : fallback.width;
  const h = Number.isFinite(height) ? Math.round(height) : fallback.height;
  return {
    width: Math.min(PET_WINDOW_MAX.width, Math.max(PET_WINDOW_MIN.width, w)),
    height: Math.min(PET_WINDOW_MAX.height, Math.max(PET_WINDOW_MIN.height, h))
  };
}

/** 所有屏幕工作区的并集：用并集才能让窗口在显示器之间移动。 */
export function petWorkArea(): Rect {
  const areas = screen.getAllDisplays().map((display) => display.workArea);
  if (areas.length === 0) {
    const wa = screen.getPrimaryDisplay().workArea;
    return { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const area of areas) {
    left = Math.min(left, area.x);
    top = Math.min(top, area.y);
    right = Math.max(right, area.x + area.width);
    bottom = Math.max(bottom, area.y + area.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 保持尺寸，把窗口整体夹进工作区。 */
export function clampPetBounds(bounds: Rect, area: Rect): Rect {
  const maxX = area.x + area.width - bounds.width;
  const maxY = area.y + area.height - bounds.height;
  return {
    x: Math.round(Math.min(Math.max(bounds.x, area.x), Math.max(area.x, maxX))),
    y: Math.round(Math.min(Math.max(bounds.y, area.y), Math.max(area.y, maxY))),
    width: bounds.width,
    height: bounds.height
  };
}

let petClamp = { visibleHeight: AVATAR_BASE.height };

/** 渲染层每次 fit 时同步可见立绘高度。 */
export function setPetClamp(visibleHeight: number): void {
  petClamp = {
    visibleHeight:
      Number.isFinite(visibleHeight) && visibleHeight > 0
        ? visibleHeight
        : AVATAR_BASE.height * avatarScaleCache
  };
}

/**
 * 窗口底部贴着立绘脚底，只保证可见立绘落在工作区内，
 * 允许窗口顶部伸出屏幕：窗口比立绘高时也能把角色拖到顶。
 */
export function clampPetFrame(bounds: Rect, area: Rect): Rect {
  const visible = Math.min(bounds.height, Math.max(1, Math.round(petClamp.visibleHeight)));
  const maxTop = Math.max(area.y, area.y + area.height - visible);
  const top = Math.min(Math.max(bounds.y + bounds.height - visible, area.y), maxTop);
  return {
    ...clampPetBounds(bounds, area),
    y: Math.round(top + visible - bounds.height)
  };
}

/** 以左下角为锚点缩放桌宠窗口，避免立绘变化时整窗跳动。 */
export function scalePetWindow(win: BrowserWindow | null, avatarScale: number): void {
  setAvatarScale(avatarScale);
  if (!win || win.isDestroyed()) {
    return;
  }
  const size = petWindowSize(avatarScale);
  const bounds = win.getBounds();
  if (bounds.width === size.width && bounds.height === size.height) {
    return;
  }
  win.setBounds(
    clampPetFrame(
      {
        x: bounds.x,
        y: bounds.y + bounds.height - size.height,
        width: size.width,
        height: size.height
      },
      petWorkArea()
    ),
    false
  );
}
