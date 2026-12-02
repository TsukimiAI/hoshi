import { createHash } from "node:crypto";
import type { VisionImage, VisionMode } from "./types";
import { focusTail } from "./prompt";

/** 结论不能永久复用：模型偶尔会认错，过一段时间要重新看。 */
export const VISION_CACHE_TTL_MS = 10 * 60 * 1000;
/** focus 进 key 后同图会派生多条结论，条目太少会抖到不命中。 */
export const VISION_CACHE_MAX = 64;

/** key 带模型和会话：换识图模型、或换个会话都不能沿用旧结论。 */
export function visionKey(input: {
  mode: VisionMode;
  model: string;
  sessionId?: string;
  question: string;
  focus?: string;
  images: VisionImage[];
}): string {
  const hash = createHash("sha256");
  hash.update(input.mode);
  hash.update("\0");
  hash.update(input.model.trim());
  hash.update("\0");
  hash.update(input.sessionId?.trim() ?? "");
  hash.update("\0");
  hash.update(input.question.replace(/\s+/g, " ").trim());
  hash.update("\0");
  hash.update(focusTail(input.focus));
  hash.update("\0");
  for (const image of input.images) {
    hash.update(image.mime);
    hash.update("\0");
    hash.update(image.data);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** 同 key 的并发请求合并成一次；结果按 TTL 复用，失败不写缓存。 */
export class VisionCache<T> {
  private readonly entries = new Map<string, { value: T; at: number }>();
  private readonly inflight = new Map<string, Promise<T>>();

  constructor(
    private readonly ttlMs = VISION_CACHE_TTL_MS,
    private readonly max = VISION_CACHE_MAX
  ) {}

  get(key: string): T | null {
    const hit = this.entries.get(key);
    if (hit === undefined) {
      return null;
    }
    if (Date.now() - hit.at > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return hit.value;
  }

  set(key: string, value: T): void {
    if (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (typeof oldest === "string") {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, { value, at: Date.now() });
  }

  run(key: string, job: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key);
    if (running) {
      return running;
    }
    const promise = job().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }
}
