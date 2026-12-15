const DRAG_SKIP_MS = 800;

let lastDragAt = 0;

export function notePetDrag(now = Date.now()): void {
  lastDragAt = now;
}

export function petDragBlocksCapture(now = Date.now()): boolean {
  return lastDragAt > 0 && now - lastDragAt < DRAG_SKIP_MS;
}
