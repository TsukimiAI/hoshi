import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export interface ExpressionRef {
  name: string;
  file: string;
}

export interface ModelJson {
  FileReferences?: {
    Moc?: unknown;
    Physics?: unknown;
    Pose?: unknown;
    Textures?: unknown;
    Motions?: Record<string, unknown>;
    Expressions?: Array<{ Name?: unknown; File?: unknown }>;
  };
  Groups?: Array<{ Name?: unknown; Ids?: unknown }>;
  HitAreas?: Array<{ Name?: unknown; Id?: unknown }>;
}

export interface ModelCapabilities {
  id: string;
  modelFile: string;
  modelUrl: string;
  /** model3.json 声明的 pose3 相对路径 */
  poseFile?: string;
  expressions: ExpressionRef[];
  /** 动作组 -> 文件；仅用于 idle/tap 与绑定校验 */
  motionGroups: Record<string, Array<{ file: string; sound?: string; loop: boolean }>>;
  hitAreas: string[];
  toggleIds: string[];
  lipSyncIds: string[];
  hasPhysics: boolean;
  hasPose: boolean;
  /** model3.json 自身是否声明了动作/表情（VTS 导出通常不声明，只靠目录扫描） */
  declaredMotions: boolean;
  declaredExpressions: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listModel3(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".model3.json")) {
      continue;
    }
    const file = join(dir, name);
    if (statSync(file).isFile()) {
      found.push(file);
    }
  }
  return found;
}

export function findModelFile(root: string): string {
  const abs = resolve(root);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error("模型目录不存在");
  }
  const runtime = join(abs, "runtime");
  let found: string[];
  if (existsSync(runtime) && statSync(runtime).isDirectory()) {
    found = listModel3(runtime);
  } else {
    found = listModel3(abs);
    if (found.length === 0) {
      for (const name of readdirSync(abs)) {
        const sub = join(abs, name);
        if (statSync(sub).isDirectory()) {
          found.push(...listModel3(sub));
        }
      }
    }
  }
  if (found.length === 0) {
    throw new Error("模型目录里没有可用的 model3");
  }
  if (found.length > 1) {
    throw new Error("模型目录里有多份 model3");
  }
  return found[0]!;
}

/**
 * VTS 导出的模型常把 exp3/motion3 直接放在 model3.json 同目录，
 * 也有放在子目录的；两边都扫，根目录排在最前。
 */
function listSiblingJson(modelFile: string, suffix: string): Array<{ folder: string; name: string }> {
  const root = dirname(modelFile);
  const found: Array<{ folder: string; name: string }> = [];
  const seen = new Set<string>();
  const readDir = (dir: string, folder: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    names.sort((a, b) => a.localeCompare(b));
    for (const name of names) {
      if (!name.endsWith(suffix) || !statSync(join(dir, name)).isFile()) {
        continue;
      }
      found.push({ folder, name });
    }
  };
  readDir(root, "");
  let folders: string[];
  try {
    folders = readdirSync(root);
  } catch {
    return found;
  }
  for (const folder of folders) {
    const dir = join(root, folder);
    if (!statSync(dir).isDirectory()) {
      continue;
    }
    const real = realpathSync(dir).toLowerCase();
    if (seen.has(real)) {
      continue;
    }
    seen.add(real);
    readDir(dir, folder);
  }
  found.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  return found;
}

function joinRel(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

function scanExpressions(modelFile: string): ExpressionRef[] {
  return listSiblingJson(modelFile, ".exp3.json").map((item) => ({
    name: basename(item.name, ".exp3.json"),
    file: joinRel(item.folder, item.name)
  }));
}

function scanMotions(modelFile: string): Record<string, Array<{ file: string; sound?: string; loop: boolean }>> {
  const groups: Record<string, Array<{ file: string; sound?: string; loop: boolean }>> = {};
  const root = dirname(modelFile);
  for (const item of listSiblingJson(modelFile, ".motion3.json")) {
    const base = basename(item.name, ".motion3.json");
    const group = /idle/i.test(base) ? "Idle" : base;
    const list = groups[group] ?? [];
    list.push(motionRef(root, joinRel(item.folder, item.name)));
    groups[group] = list;
  }
  return groups;
}

/** VTS 的动作音频与循环标记写在 motion3.json 的 Meta 里，model3.json 里没有。 */
function motionRef(root: string, rel: string): { file: string; sound?: string; loop: boolean } {
  let sound = "";
  let loop = false;
  try {
    const raw = JSON.parse(readFileSync(join(root, rel), "utf8")) as { Meta?: { Sound?: unknown; Loop?: unknown } };
    if (typeof raw.Meta?.Sound === "string") {
      sound = raw.Meta.Sound.trim().replace(/\\/g, "/");
    }
    loop = raw.Meta?.Loop === true;
  } catch {
    /* 动作文件读不了就当作没有音效、不循环 */
  }
  return sound ? { file: rel, sound, loop } : { file: rel, loop };
}

function motionGroupsFromJson(
  json: ModelJson,
  root: string
): Record<string, Array<{ file: string; sound?: string; loop: boolean }>> {
  const motions = json.FileReferences?.Motions;
  if (!isRecord(motions)) {
    return {};
  }
  const groups: Record<string, Array<{ file: string; sound?: string; loop: boolean }>> = {};
  for (const [group, list] of Object.entries(motions)) {
    if (!Array.isArray(list)) {
      continue;
    }
    const files: Array<{ file: string; sound?: string; loop: boolean }> = [];
    for (const item of list) {
      if (!isRecord(item) || typeof item.File !== "string" || !item.File.trim()) {
        continue;
      }
      const file = item.File.trim().replace(/\\/g, "/");
      const sound = typeof item.Sound === "string" && item.Sound.trim() ? item.Sound.trim() : undefined;
      const loop = motionRef(root, file).loop;
      files.push(sound ? { file, sound, loop } : { file, loop });
    }
    groups[group] = files;
  }
  return groups;
}

function enrichModel(modelFile: string, json: ModelJson): ModelJson {
  const refs = json.FileReferences ?? {};
  if (!Array.isArray(refs.Expressions) || refs.Expressions.length === 0) {
    const scanned = scanExpressions(modelFile);
    if (scanned.length > 0) {
      refs.Expressions = scanned.map((item) => ({ Name: item.name, File: item.file }));
    }
  }
  if (!isRecord(refs.Motions) || Object.keys(refs.Motions).length === 0) {
    const scanned = scanMotions(modelFile);
    if (Object.keys(scanned).length > 0) {
      refs.Motions = Object.fromEntries(
        Object.entries(scanned).map(([group, files]) => [
          group,
          files.map((item) => (item.sound ? { File: item.file, Sound: item.sound } : { File: item.file }))
        ])
      );
    }
  }
  json.FileReferences = refs;
  return json;
}

export function readModel(modelFile: string): ModelJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(modelFile, "utf8")) as unknown;
  } catch {
    throw new Error("model3.json 无法读取");
  }
  if (!isRecord(parsed)) {
    throw new Error("model3.json 无法读取");
  }
  return parsed as ModelJson;
}

export function patchModel3File(modelFile: string): string {
  return JSON.stringify(enrichModel(modelFile, readModel(modelFile)));
}

function expressionRefs(json: ModelJson, modelFile: string): ExpressionRef[] {
  const listed = json.FileReferences?.Expressions;
  if (Array.isArray(listed) && listed.length > 0) {
    const found: ExpressionRef[] = [];
    for (const item of listed) {
      if (!item || typeof item.File !== "string" || !item.File.trim()) {
        continue;
      }
      const file = item.File.trim().replace(/\\/g, "/");
      const name =
        typeof item.Name === "string" && item.Name.trim()
          ? item.Name.trim()
          : basename(file).replace(/\.exp3\.json$/i, "");
      found.push({ name, file });
    }
    if (found.length > 0) {
      return found;
    }
  }
  return scanExpressions(modelFile);
}

function toggleIds(modelFile: string, expressions: ExpressionRef[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const root = dirname(modelFile);
  for (const item of expressions) {
    const file = join(root, item.file);
    if (!existsSync(file) || !statSync(file).isFile()) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.Parameters)) {
      continue;
    }
    for (const param of parsed.Parameters) {
      if (!isRecord(param) || typeof param.Id !== "string" || param.Id.length === 0) {
        continue;
      }
      if (seen.has(param.Id)) {
        continue;
      }
      const blend = typeof param.Blend === "string" ? param.Blend.toLowerCase() : "add";
      const value = typeof param.Value === "number" ? param.Value : 0;
      if (blend === "add" && value !== 0) {
        seen.add(param.Id);
        ids.push(param.Id);
      }
    }
  }
  return ids;
}

function lipSyncIds(json: ModelJson): string[] {
  for (const group of json.Groups ?? []) {
    if (!group || group.Name !== "LipSync" || !Array.isArray(group.Ids)) {
      continue;
    }
    const ids = group.Ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (ids.length > 0) {
      return ids;
    }
  }
  return ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"];
}

function hitAreas(json: ModelJson): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const item of json.HitAreas ?? []) {
    if (!item || typeof item.Name !== "string") {
      continue;
    }
    const name = item.Name.trim();
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    found.push(name);
  }
  return found;
}

const ROOT_TOKEN = "@root-";

function live2dUrl(root: string, file: string): string {
  const abs = resolve(root);
  const rel = relative(abs, file).split(sep).join("/");
  const token = ROOT_TOKEN + Buffer.from(abs, "utf8").toString("base64url");
  return `hoshi-media://live2d/${token}/${rel
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/")}`;
}

export function live2dModelUrl(root: string, modelFile: string): string {
  return live2dUrl(root, modelFile);
}

export function live2dFileUrl(root: string, file: string): string {
  return live2dUrl(root, file);
}

export function resolveLive2dRequest(
  pathname: string,
  roots: string[]
): { root: string; rel: string } | null {
  const allowed = roots.map((item) => item.trim()).filter((item) => item.length > 0);
  if (allowed.length === 0) {
    return null;
  }
  const parts = pathname.split("/");
  if (parts.length > 1 && parts[0]!.startsWith(ROOT_TOKEN)) {
    let candidate = "";
    try {
      candidate = resolve(Buffer.from(parts[0]!.slice(ROOT_TOKEN.length), "base64url").toString("utf8"));
    } catch {
      return null;
    }
    const matched = allowed.find((item) => resolve(item) === candidate);
    if (!matched) {
      return null;
    }
    return { root: matched, rel: parts.slice(1).join("/") };
  }
  return { root: allowed[0]!, rel: pathname };
}

export function resolveLive2dFile(root: string, rel: string): string | null {
  if (!root || !rel || rel.includes("\0")) {
    return null;
  }
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.split("/").some((part) => part === "..")) {
    return null;
  }
  const absRoot = resolve(root);
  const abs = resolve(absRoot, normalized);
  const relCheck = relative(absRoot, abs);
  if (!relCheck || relCheck.startsWith("..") || relCheck.split(sep).includes("..")) {
    return null;
  }
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return null;
  }
  return abs;
}

export function buildCapabilities(root: string): ModelCapabilities {
  const abs = resolve(root);
  const modelFile = findModelFile(abs);
  const raw = readModel(modelFile);
  const declaredMotions =
    isRecord(raw.FileReferences?.Motions) && Object.keys(raw.FileReferences.Motions).length > 0;
  const declaredExpressions =
    Array.isArray(raw.FileReferences?.Expressions) && raw.FileReferences.Expressions.length > 0;
  const json = enrichModel(modelFile, raw);
  const expressions = expressionRefs(json, modelFile);
  const declared = motionGroupsFromJson(json, dirname(modelFile));
  const groups = Object.keys(declared).length > 0 ? declared : scanMotions(modelFile);
  const pose = typeof json.FileReferences?.Pose === "string" ? json.FileReferences.Pose.trim() : "";
  return {
    id: abs,
    modelFile,
    modelUrl: live2dModelUrl(abs, modelFile),
    poseFile: pose ? pose.replace(/\\/g, "/") : undefined,
    expressions,
    motionGroups: groups,
    hitAreas: hitAreas(json),
    toggleIds: toggleIds(modelFile, expressions),
    lipSyncIds: lipSyncIds(json),
    hasPhysics: typeof json.FileReferences?.Physics === "string" && json.FileReferences.Physics.trim() !== "",
    hasPose: typeof json.FileReferences?.Pose === "string" && json.FileReferences.Pose.trim() !== "",
    declaredMotions,
    declaredExpressions
  };
}
