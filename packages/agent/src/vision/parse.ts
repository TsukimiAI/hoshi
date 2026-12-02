import type {
  VisionAttrs,
  VisionIdentifyResult,
  VisionMode,
  VisionNoteResult
} from "./types";
import { EMPTY_ATTRS } from "./types";
import { VISION_DESC_MAX, VISION_TEXT_MAX } from "./prompt";

/** 低于这个置信度就不许把识图结论当定论。 */
export const VISION_CONFIDENT = 0.9;
/** 联网核对通过后的上限：是「检索对上」，不是「亲眼看到」。 */
export const VISION_VERIFIED_CONFIDENT = 0.85;

/** 模型偶尔输出裸换行或半截 JSON；扫描一遍补全字符串与括号再解析。 */
function repairJson(text: string): string | null {
  const stack: string[] = [];
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
      out += ch;
      continue;
    }
    if (ch === "}" || ch === "]") {
      if (stack.length === 0) {
        break;
      }
      stack.pop();
      out += ch;
      continue;
    }
    out += ch;
  }
  if (inString) {
    out += '"';
  }
  out = out.replace(/[,:]\s*$/, "");
  while (stack.length > 0) {
    out += stack.pop();
  }
  return out;
}

export function jsonObject(raw: string): Record<string, unknown> | null {
  const text = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const start = text.indexOf("{");
  if (start < 0) {
    return null;
  }
  const end = text.lastIndexOf("}");
  const body = end > start ? text.slice(start, end + 1) : text.slice(start);
  for (const candidate of [body, repairJson(body)]) {
    if (!candidate) {
      continue;
    }
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 换下一种补全方式
    }
  }
  return null;
}

/** JSON 解析失败时只捞 desc：整段原文含 JSON 语法，塞给大脑等于喂噪声。 */
export function rawField(raw: string, key: string): string {
  const closed = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw);
  if (closed && closed[1]) {
    return closed[1].replace(/\\n/g, " ");
  }
  const open = new RegExp(`"${key}"\\s*:\\s*"([\\s\\S]*)$`).exec(raw);
  return open?.[1]?.replace(/\\n/g, " ") ?? "";
}

export function readText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export const ATTR_KEYS = [
  "eyeColor",
  "hairColor",
  "headwear",
  "hairStyle",
  "outfit",
  "accessories"
] as const;

export function parseAttrs(value: unknown): VisionAttrs {
  const rec = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
  const attrs: VisionAttrs = { ...EMPTY_ATTRS };
  if (!rec) {
    return attrs;
  }
  for (const key of ATTR_KEYS) {
    attrs[key] = readText(rec[key]).slice(0, 20);
  }
  return attrs;
}

/** 候选只用来兜底：name 空时才用它挑一个。 */
function parseCandidates(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const names: string[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const name = readText((item as Record<string, unknown>).name);
    if (name) {
      names.push(name);
    }
  }
  return names;
}

/** 新结构把角色信息收进 character；旧的扁平结构继续兼容。 */
function characterBlock(rec: Record<string, unknown>): Record<string, unknown> {
  const value = rec.character;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : rec;
}

/**
 * screen 模式下模型常省略 character：缺省按 other 处理，别拿代码截图的外观去反查。
 * image 模式反过来，缺省 anime 才不至于把角色图整段丢掉。
 */
export function parseVisionResult(raw: string, mode: VisionMode = "image"): VisionIdentifyResult | null {
  const rec = jsonObject(raw);
  if (!rec) {
    return null;
  }
  const who = characterBlock(rec);
  const desc = readText(rec.desc).slice(0, VISION_DESC_MAX);
  const text = readText(rec.text).slice(0, VISION_TEXT_MAX);
  const attrs = parseAttrs(who.attrs);
  const statedKind = readText(who.kind);
  const kind =
    statedKind === "other" || statedKind === "anime" ? statedKind : mode === "screen" ? "other" : "anime";
  const candidates = parseCandidates(who.candidates);
  let name = readText(who.name);
  const work = readText(who.work);
  // name 空但有候选时，用第一个候选兜底——宁可给个待核对的名字，也不要什么都不说。
  if (!name && candidates.length > 0) {
    name = candidates[0] ?? "";
  }
  if (kind === "other") {
    name = "";
  }
  const alt = readText(who.alt);
  const stated =
    typeof who.confidence === "number" && Number.isFinite(who.confidence)
      ? Math.min(1, Math.max(0, who.confidence))
      : name
        ? 0.5
        : 0;
  // 自己承认还有同作品角色排除不掉时，不能按高把握处理，交给主模型复核。
  const confidence = alt && alt !== name ? Math.min(stated, 0.45) : stated;
  if (!desc && !name && !text) {
    return null;
  }
  return { desc, text, name, work, alt, confidence, attrs, kind };
}

/** 外观值拆成可检索的子串；「不确定」这类占位词不能参与验收。 */
export function attrGroups(attrs: VisionAttrs): { key: string; terms: string[] }[] {
  const groups: { key: string; terms: string[] }[] = [];
  for (const key of ATTR_KEYS) {
    const value = attrs[key].replace(/[（）()]/g, " ").trim();
    if (!value || value === "不确定" || value === "无" || value === "没有") {
      continue;
    }
    const terms = value
      .split(/[、，,;；/\s]+/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 2 && part.length <= 12);
    if (terms.length > 0) {
      groups.push({ key, terms });
    }
  }
  return groups;
}

/** 用外观拼检索词，效果接近以图搜图。 */
export function appearanceQuery(result: VisionIdentifyResult): string {
  if (result.kind !== "anime") {
    return "";
  }
  const words = attrGroups(result.attrs).map((group) => group.terms[0]);
  const head = result.name
    ? [result.name, result.work].filter((part) => part.length > 0).join(" ")
    : "";
  if (head) {
    return `${head} ${words.join(" ")}`.trim();
  }
  if (words.length > 0) {
    return `${words.join(" ")} 动漫 游戏 角色 立绘`;
  }
  const desc = result.desc
    .replace(/[，。、；：,.;:（）()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (desc.length < 6) {
    return "";
  }
  return `${desc.slice(0, 60)} 角色 立绘 出自哪个作品`;
}

/** 资料里在讲外貌（发色、瞳色、服饰）时才拿外观词验收。 */
const APPEARANCE_MENTION = /发|瞳|眼|帽|服饰|服装|披风|高领|徽章/;

function workMentioned(work: string, evidence: string): boolean {
  // 「Fate系列」这类写法在资料里是「Fate/stay night」，取拉丁或汉字主干比对。
  return work
    .split(/[系列|篇|动画|游戏|\s/]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2 && part.length <= 12)
    .some((part) => evidence.includes(part));
}

/**
 * 资料验收走代码，不信模型自评。
 * 资料复述了外貌：至少两项外观词对上；只给身份（真名/登场/配音）：名字 + 作品采信。
 */
export function evidenceConfirms(
  result: VisionIdentifyResult,
  evidence: string,
  name: string
): boolean {
  const target = name.trim();
  if (!target || !evidence.includes(target)) {
    return false;
  }
  const groups = attrGroups(result.attrs);
  if (groups.length > 0 && APPEARANCE_MENTION.test(evidence)) {
    const matched = groups.filter((group) => group.terms.some((term) => evidence.includes(term))).length;
    return matched >= 2;
  }
  if (workMentioned(result.work, evidence)) {
    return true;
  }
  return evidence.split(target).length - 1 >= 2;
}

export function capVerified(confidence: number): number {
  return Math.min(Math.max(confidence, 0.7), VISION_VERIFIED_CONFIDENT);
}

/** 外观压成一行，给大脑组织语言用的素材，不塞整段 JSON。 */
function attrsLine(result: VisionIdentifyResult): string {
  const words = attrGroups(result.attrs).map((group) => group.terms[0]);
  return words.length > 0 ? `外观：${words.join("、")}。` : "";
}

export function buildVisionNote(result: VisionIdentifyResult, verified = false): string {
  const desc = result.desc.replace(/[。，、；：,.;:]+$/, "");
  const content = result.text ? `图里的文字内容：${result.text}。` : "";
  if (result.name) {
    const work = result.work ? `《${result.work}》的` : "";
    const alt =
      result.alt && result.alt !== result.name
        ? `同作品里外观接近的还有「${result.alt}」，注意别认错。`
        : "";
    const look = attrsLine(result);
    const self = "画面里的人不是你本人，不要把这个角色当成自己。";
    if (verified) {
      return `识图结果（已按外观检索核对过资料）：${work}角色「${result.name}」。画面：${desc || "没有额外细节"}。${content}${look}${alt}${self}`;
    }
    return `识图结果（未核对，可能认错）：${work}角色「${result.name}」。画面：${desc || "没有额外细节"}。${content}${look}${alt}可以说出这个名字，但必须带上「可能是」，不要当成定论。${self}`;
  }
  if (!desc && !content) {
    return "识图结果：这次没看清画面。";
  }
  return `识图结果：${desc || "没有额外细节"}。${content}可以说出来，但不要编画面里没有的内容。`;
}

/** 图里只要有可读内容，或结论没把握，就让主模型看原图。 */
export function keepOriginal(result: VisionIdentifyResult, verified: boolean): boolean {
  return result.text !== "" || (!verified && result.confidence < VISION_CONFIDENT);
}

export function noteResult(
  result: VisionIdentifyResult,
  verified: boolean
): VisionNoteResult {
  const hasIdentity = result.kind === "anime" && result.name !== "";
  const note = buildVisionNote(result, verified);
  const unverified = hasIdentity && !verified;
  return {
    note: unverified ? `${note}这轮没能按资料核对，名字可能不准。` : note,
    confidence: result.confidence,
    keepImage: keepOriginal(result, verified),
    verified,
    hasIdentity
  };
}
