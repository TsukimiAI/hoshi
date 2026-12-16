interface Live2dPosePart {
  id: string;
  link: string[];
}

interface Live2dPoseCore {
  getPartIndex(id: string): number;
  getPartOpacityByIndex(index: number): number;
  setPartOpacityByIndex(index: number, opacity: number): void;
}

interface Live2dPoseController {
  update(core: Live2dPoseCore, delta: number): void;
  reset(): void;
}

function poseSeconds(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.min(10, n);
}

function readLink(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.trim()) {
        ids.push(item.trim());
      }
      continue;
    }
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const id = (item as Record<string, unknown>).Id;
      if (typeof id === "string" && id.trim()) {
        ids.push(id.trim());
      }
    }
  }
  return ids;
}

/** pose3.json：Groups 的每一项是一组互斥部件（数组），兼容单个对象的旧格式。 */
function parsePoseJson(value: unknown): { groups: Live2dPosePart[][]; fade: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const raw = Array.isArray(record.Groups) ? record.Groups : [];
  const groups: Live2dPosePart[][] = [];
  const readParts = (list: unknown[]): Live2dPosePart[] => {
    const parts: Live2dPosePart[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        continue;
      }
      const part = item as Record<string, unknown>;
      const id = typeof part.Id === "string" ? part.Id.trim() : "";
      if (id) {
        parts.push({ id, link: readLink(part.Link) });
      }
    }
    return parts;
  };
  // 标准格式是数组的数组；单层对象列表按同一组互斥部件处理。
  if (raw.length > 0 && raw.every((entry) => !Array.isArray(entry))) {
    const parts = readParts(raw);
    if (parts.length > 0) {
      groups.push(parts);
    }
  } else {
    for (const entry of raw) {
      if (!Array.isArray(entry)) {
        continue;
      }
      const parts = readParts(entry);
      if (parts.length > 0) {
        groups.push(parts);
      }
    }
  }
  if (groups.length === 0) {
    return null;
  }
  return { groups, fade: poseSeconds(record.FadeInTime, 0.5) };
}

function createPoseController(
  groups: readonly Live2dPosePart[][],
  fadeSeconds: number
): Live2dPoseController {
  const fade = poseSeconds(fadeSeconds, 0.5);
  const active = new Array<number>(groups.length).fill(-1);
  const weights = new Array<number[]>(groups.length);
  const indices = new Map<string, number>();
  const lastWritten = new Map<number, number>();

  const indexOf = (core: Live2dPoseCore, id: string): number => {
    const cached = indices.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const index = core.getPartIndex(id);
    indices.set(id, index);
    return index;
  };

  const initWeights = (core: Live2dPoseCore, groupIndex: number): number[] => {
    const group = groups[groupIndex]!;
    const list = group.map((part) => {
      const index = indexOf(core, part.id);
      return index >= 0 ? core.getPartOpacityByIndex(index) : 0;
    });
    weights[groupIndex] = list;
    return list;
  };

  return {
    update(core: Live2dPoseCore, delta: number): void {
      const step = Math.min(1, Math.max(0, delta) / fade);
      for (let i = 0; i < groups.length; i += 1) {
        const group = groups[i]!;
        const current = weights[i] ?? initWeights(core, i);
        // 只把「不是本控制器上帧写出的值」当作 motion 切换部件的信号。
        let external = false;
        for (let j = 0; j < group.length && !external; j += 1) {
          for (const id of [group[j]!.id, ...group[j]!.link]) {
            const index = indexOf(core, id);
            if (index < 0) {
              continue;
            }
            const written = lastWritten.get(index);
            if (written !== undefined && Math.abs(core.getPartOpacityByIndex(index) - written) > 1e-3) {
              external = true;
              break;
            }
          }
        }
        if (active[i]! < 0 || external) {
          let visible = -1;
          let visibleOpacity = 0.5;
          for (let j = 0; j < group.length; j += 1) {
            const index = indexOf(core, group[j]!.id);
            if (index < 0) {
              continue;
            }
            const opacity = core.getPartOpacityByIndex(index);
            if (opacity > visibleOpacity) {
              visible = j;
              visibleOpacity = opacity;
            }
          }
          if (active[i]! < 0) {
            active[i] = visible >= 0 ? visible : 0;
          } else if (visible >= 0 && visible !== active[i]) {
            active[i] = visible;
          }
        }
        for (let j = 0; j < group.length; j += 1) {
          const goal = j === active[i] ? 1 : 0;
          const from = current[j] ?? goal;
          const next = from < goal ? Math.min(goal, from + step) : Math.max(goal, from - step);
          current[j] = next;
          for (const id of [group[j]!.id, ...group[j]!.link]) {
            const index = indexOf(core, id);
            if (index >= 0) {
              core.setPartOpacityByIndex(index, next);
              lastWritten.set(index, next);
            }
          }
        }
      }
    },
    reset(): void {
      active.fill(-1);
      weights.length = 0;
      indices.clear();
      lastWritten.clear();
    }
  };
}

(globalThis as unknown as {
  hoshiLive2dPose: {
    parsePoseJson: typeof parsePoseJson;
    createPoseController: typeof createPoseController;
  };
}).hoshiLive2dPose = { parsePoseJson, createPoseController };
