import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  BUILTIN_CHARACTER_ID,
  BUILTIN_PERSONA_ID,
  CHARACTER_ID_PATTERN,
  EMOTIONS,
  NEUTRAL_CHAR_NAME,
  NEUTRAL_USER_TITLE,
  isCharacterKeywordValid,
  renderCharacterText,
  resolveCharacterAvatar,
  pickAvailableEmotion,
  sanitizeCharacterName,
  sanitizeCharacterProfile,
  sanitizeUserTitle,
  type ActiveCharacterInfo,
  type AppearanceSettings,
  type AvatarKind,
  type CharacterProfile,
  type CharacterSprite,
  type CharacterSummary,
  type CharacterVoice,
  type Emotion,
  EMOTION_SET
} from "@hoshi/shared";
import { loadPersona, type PersonaConfig } from "@hoshi/agent";
import { buildLive2dManifest, findModelFile } from "./live2d/manifest";

const SPRITE_EXTS = [".png", ".webp", ".jpg", ".jpeg"];
const ACTIVE_VERSION = 1;

/** 自建角色没写提示词时的中性人设：只保证不串成星奈，不加多余设定。 */
function buildDefaultCharacterPrompt(userTitle: string, charName: string): string {
  return `你是「${charName}」，对用户的称呼是「${userTitle}」。用自然、简洁的中文口语聊天，默认 1-3 句，先结论后补充；不要自称或扮演其它角色，不要编造设定和经历。涉及日期、天气、新闻等实时事实，不确定就说不确定，不要编造。`;
}

export interface CharacterDataStats {
  sessions: number;
  memories: number;
}

export interface CharacterDataOps {
  stats: (characterId: string) => Promise<CharacterDataStats>;
  remove: (characterId: string) => Promise<CharacterDataStats>;
}

export interface CharacterStoreDeps {
  userDataDir: string;
  /** personas/default/persona.json：内置星奈人设与立绘来源。 */
  builtinPersonaPath: string;
  dataOps?: CharacterDataOps;
}

interface ActiveFile {
  version: number;
  activeId: string;
}

function sha256(...parts: Array<Buffer | string>): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(file: string, data: unknown): void {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

function listSpriteFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => {
      const abs = join(dir, name);
      return statSync(abs).isFile() && SPRITE_EXTS.includes(extname(name).toLowerCase());
    });
  } catch {
    return [];
  }
}

function fingerprintSpriteDir(dir: string): string {
  const files = listSpriteFiles(dir).sort();
  const parts: Array<Buffer | string> = [];
  for (const name of files) {
    parts.push(name.toLowerCase());
    parts.push(readFileSync(join(dir, name)));
  }
  return sha256(...parts);
}

function fingerprintLive2dDir(dir: string): { dir: string; fingerprint: string } {
  const abs = resolve(dir);
  const modelFile = findModelFile(abs);
  const raw = readFileSync(modelFile);
  const parts: Array<Buffer | string> = [raw];
  try {
    const json = readJson(modelFile) as {
      FileReferences?: Record<string, unknown>;
    };
    const refs = json.FileReferences ?? {};
    const files: string[] = [];
    const push = (value: unknown): void => {
      if (typeof value === "string" && value.trim()) {
        files.push(value.trim());
      }
    };
    push(refs.Moc);
    push(refs.Physics);
    push(refs.Pose);
    if (Array.isArray(refs.Textures)) {
      refs.Textures.forEach(push);
    }
    if (Array.isArray(refs.Expressions)) {
      for (const item of refs.Expressions) {
        const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
        push(rec?.File);
      }
    }
    if (refs.Motions && typeof refs.Motions === "object") {
      for (const list of Object.values(refs.Motions as Record<string, unknown>)) {
        if (!Array.isArray(list)) {
          continue;
        }
        for (const item of list) {
          const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
          push(rec?.File);
        }
      }
    }
    const base = dirname(modelFile);
    for (const rel of files) {
      const target = resolve(base, rel);
      parts.push(rel);
      if (existsSync(target) && statSync(target).isFile()) {
        parts.push(readFileSync(target));
      }
    }
  } catch {
    // model3.json 解析失败就只按主文件指纹
  }
  return { dir: abs, fingerprint: sha256(...parts) };
}

function emptyVoice(): CharacterVoice {
  return {
    ttsBackend: "",
    ttsModel: "",
    ttsVoice: "",
    gsvRefAudioPath: "",
    gsvEmotionRefAudio: "",
    gsvPromptText: "",
    gsvPromptLang: "",
    gsvGptWeights: "",
    gsvSovitsWeights: ""
  };
}

export class CharacterStore {
  readonly charactersDir: string;
  readonly spritePacksDir: string;
  readonly activePath: string;
  private spriteCache = new Map<string, Partial<Record<Emotion, string>>>();
  private builtinSpriteCache: Partial<Record<Emotion, string>> | null = null;

  constructor(private readonly deps: CharacterStoreDeps) {
    this.charactersDir = join(deps.userDataDir, "characters");
    this.spritePacksDir = join(deps.userDataDir, "sprite-packs");
    this.activePath = join(this.charactersDir, "active.json");
  }

  private profilePath(id: string): string {
    return join(this.charactersDir, id, "character.json");
  }

  private builtinPersona(): PersonaConfig {
    return loadPersona(this.deps.builtinPersonaPath);
  }

  private builtinProfile(settings: AppearanceSettings): CharacterProfile {
    const persona = this.builtinPersona();
    const live2dDir = settings.live2dDir.trim();
    let live2d: CharacterProfile["assets"]["live2d"] = null;
    if (live2dDir && existsSync(live2dDir)) {
      try {
        live2d = fingerprintLive2dDir(live2dDir);
      } catch {
        live2d = { dir: resolve(live2dDir), fingerprint: "" };
      }
    }
    const voice = emptyVoice();
    return sanitizeCharacterProfile(
      {
        id: BUILTIN_CHARACTER_ID,
        name: NEUTRAL_CHAR_NAME,
        userTitle: NEUTRAL_USER_TITLE,
        prompt: persona.systemPrompt,
        defaultEmotion: persona.defaultEmotion,
        thinkingEmotion: persona.thinkingEmotion,
        assets: { sprite: { kind: "builtin", id: BUILTIN_CHARACTER_ID }, live2d },
        avatar: settings.avatar,
        avatarScale: settings.avatarScale,
        live2dMode: settings.live2dMode,
        live2dFraming: settings.live2dFraming,
        live2dAppearance: live2d ? settings.live2dAppearance[live2d.dir] ?? [] : [],
        live2dAuto: live2d ? settings.live2dAuto[live2d.dir] ?? null : null,
        voice,
        wakeKeyword: "",
        builtin: true,
        configured: true
      },
      BUILTIN_CHARACTER_ID
    );
  }

  /**
   * 旧版本把全局百炼声线整份抄进了内置星奈的 voice，导致角色页「继承」也永远拿不到新的全局后端。
   * 一次性清空（marker 记录），之后用户在角色页显式选的本地后端不会再被抹掉。
   */
  private dropLegacyInheritedVoice(): void {
    const marker = join(this.charactersDir, ".voice-inherit-v1");
    if (existsSync(marker)) {
      return;
    }
    const builtin = this.read(BUILTIN_CHARACTER_ID);
    if (builtin) {
      builtin.voice.ttsBackend = "";
      builtin.voice.ttsModel = "";
      builtin.voice.ttsVoice = "";
      this.save(builtin);
    }
    try {
      writeFileSync(marker, new Date().toISOString());
    } catch {
      // 写不了就下次启动再试
    }
  }

  /** 内置星奈的提示词以 persona.json 为准；快照只是角色文件的结构占位。 */
  private syncBuiltinPrompt(): void {
    const builtin = this.read(BUILTIN_CHARACTER_ID);
    if (!builtin || !builtin.builtin) {
      return;
    }
    const prompt = this.builtinPersona().systemPrompt;
    if (builtin.prompt === prompt) {
      return;
    }
    builtin.prompt = prompt;
    this.save(builtin);
  }

  /** 旧设置迁移 + 内置星奈。只在 active.json 不存在时跑一次。 */
  ensureInitial(settings: AppearanceSettings, voice: CharacterVoice): void {
    ensureDir(this.charactersDir);
    ensureDir(this.spritePacksDir);
    this.dropLegacyInheritedVoice();
    this.syncBuiltinPrompt();
    if (existsSync(this.activePath)) {
      const active = this.readActive();
      if (active && this.read(active.activeId)) {
        return;
      }
      this.writeActive(BUILTIN_CHARACTER_ID);
      return;
    }
    const builtin = this.builtinProfile(settings);
    // 后端/模型/音色属于全局语音设置；抄进角色会让之后切换全局后端失效。
    builtin.voice = { ...voice, ttsBackend: "", ttsModel: "", ttsVoice: "" };
    this.save(builtin);
    const seen = new Set<string>();
    if (builtin.assets.live2d) {
      seen.add(builtin.assets.live2d.dir);
    }
    for (const raw of settings.live2dLibrary) {
      const dir = raw.trim();
      if (!dir || seen.has(dir) || !existsSync(dir)) {
        continue;
      }
      seen.add(dir);
      try {
        const live2d = fingerprintLive2dDir(dir);
        const id = this.uniqueId(this.idFromName(basename(dir)));
        this.save(
          sanitizeCharacterProfile(
            {
              id,
              name: basename(dir),
              assets: { sprite: null, live2d },
              avatar: "live2d",
              prompt: "",
              live2dAppearance: settings.live2dAppearance[live2d.dir] ?? [],
              live2dAuto: settings.live2dAuto[live2d.dir] ?? null,
              builtin: false,
              configured: false
            },
            id
          )
        );
      } catch {
        // 坏目录跳过，不阻塞启动
      }
    }
    this.writeActive(BUILTIN_CHARACTER_ID);
  }

  private readActive(): ActiveFile | null {
    try {
      const raw = readJson(this.activePath) as Partial<ActiveFile>;
      if (!raw || typeof raw.activeId !== "string" || !raw.activeId.trim()) {
        return null;
      }
      return { version: ACTIVE_VERSION, activeId: raw.activeId.trim() };
    } catch {
      return null;
    }
  }

  private writeActive(id: string): void {
    writeJsonAtomic(this.activePath, { version: ACTIVE_VERSION, activeId: id });
  }

  activeId(): string {
    const active = this.readActive();
    if (active && this.read(active.activeId)) {
      return active.activeId;
    }
    return BUILTIN_CHARACTER_ID;
  }

  list(): CharacterProfile[] {
    if (!existsSync(this.charactersDir)) {
      return [];
    }
    const out: CharacterProfile[] = [];
    for (const name of readdirSync(this.charactersDir)) {
      const file = this.profilePath(name);
      if (!existsSync(file)) {
        continue;
      }
      try {
        out.push(sanitizeCharacterProfile(readJson(file), name));
      } catch {
        // 单个坏文件跳过
      }
    }
    out.sort((a, b) => {
      if (a.builtin !== b.builtin) {
        return a.builtin ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return out;
  }

  summaries(): CharacterSummary[] {
    const activeId = this.activeId();
    return this.list().map((profile) => ({
      id: profile.id,
      name: profile.name,
      avatar: profile.avatar,
      hasSprite: Boolean(profile.assets.sprite),
      hasLive2d: Boolean(profile.assets.live2d),
      active: profile.id === activeId,
      configured: profile.configured,
      builtin: profile.builtin
    }));
  }

  read(id: string): CharacterProfile | null {
    const clean = id.trim();
    if (!CHARACTER_ID_PATTERN.test(clean)) {
      return null;
    }
    const file = this.profilePath(clean);
    if (!existsSync(file)) {
      return null;
    }
    try {
      return sanitizeCharacterProfile(readJson(file), clean);
    } catch {
      return null;
    }
  }

  active(): CharacterProfile {
    return this.read(this.activeId()) ?? this.builtinProfile({
      avatar: "sprite",
      live2dDir: "",
      live2dLibrary: [],
      live2dMode: "auto",
      avatarScale: 1,
      live2dAppearance: {},
      live2dFraming: "auto",
      live2dAuto: {},
      wallpaper: false
    });
  }

  private save(profile: CharacterProfile): void {
    const normalized = sanitizeCharacterProfile(profile, profile.id);
    writeJsonAtomic(this.profilePath(normalized.id), normalized);
  }

  update(id: string, patch: Partial<CharacterProfile>): CharacterProfile {
    const current = this.read(id);
    if (!current) {
      throw new Error("角色不存在");
    }
    const next = sanitizeCharacterProfile({ ...current, ...patch, id: current.id }, current.id);
    if (current.builtin) {
      next.name = current.name;
      next.prompt = current.prompt;
      next.builtin = true;
    }
    if (next.wakeKeyword && !isCharacterKeywordValid(next.wakeKeyword)) {
      throw new Error("唤醒词需为 2–12 个汉字");
    }
    next.avatar = resolveCharacterAvatar(next.avatar, next.assets);
    next.userTitle = sanitizeUserTitle(patch.userTitle ?? current.userTitle);
    next.name = sanitizeCharacterName(
      current.builtin ? current.name : patch.name ?? current.name,
      current.builtin ? next.name : current.id
    );
    this.save(next);
    return next;
  }

  setActive(id: string): CharacterProfile {
    const profile = this.read(id);
    if (!profile) {
      throw new Error("角色不存在");
    }
    this.writeActive(profile.id);
    return profile;
  }

  async remove(id: string): Promise<CharacterDataStats> {
    const profile = this.read(id);
    if (!profile) {
      throw new Error("角色不存在");
    }
    if (profile.builtin) {
      throw new Error("内置角色不能删除");
    }
    const stats = this.deps.dataOps ? await this.deps.dataOps.remove(profile.id) : { sessions: 0, memories: 0 };
    rmSync(join(this.charactersDir, profile.id), { recursive: true, force: true });
    this.gcSpritePack(profile);
    if (this.readActive()?.activeId === profile.id) {
      this.writeActive(BUILTIN_CHARACTER_ID);
    }
    return stats;
  }

  async stats(id: string): Promise<CharacterDataStats> {
    const profile = this.read(id);
    if (!profile || !this.deps.dataOps) {
      return { sessions: 0, memories: 0 };
    }
    return this.deps.dataOps.stats(profile.id);
  }

  create(name: string): CharacterProfile {
    const raw = name.trim() || "新角色";
    const id = this.uniqueId(this.idFromName(raw));
    const profile = sanitizeCharacterProfile(
      {
        id,
        name: raw,
        userTitle: NEUTRAL_USER_TITLE,
        prompt: "",
        assets: { sprite: null, live2d: null },
        avatar: "sprite",
        builtin: false,
        configured: false
      },
      id
    );
    profile.name = sanitizeCharacterName(raw, id);
    this.save(profile);
    return profile;
  }

  duplicate(id: string): CharacterProfile {
    const source = this.read(id);
    if (!source) {
      throw new Error("角色不存在");
    }
    const prompt = source.builtin ? this.builtinPersona().systemPrompt : source.prompt;
    const nextId = this.uniqueId(`${source.id}-copy`);
    const copy = sanitizeCharacterProfile(
      {
        ...source,
        id: nextId,
        name: `${source.name} 副本`,
        prompt,
        builtin: false,
        configured: true
      },
      nextId
    );
    this.save(copy);
    return copy;
  }

  exportTo(id: string, destPath: string): void {
    const profile = this.read(id);
    if (!profile) {
      throw new Error("角色不存在");
    }
    writeJsonAtomic(destPath, { version: 1, character: profile });
  }

  importFrom(srcPath: string): CharacterProfile {
    if (srcPath.split(/[\\/]/).includes("..")) {
      throw new Error("路径不合法");
    }
    const raw = readJson(srcPath) as unknown;
    const payload =
      raw && typeof raw === "object" && "character" in raw
        ? (raw as { character: unknown }).character
        : raw;
    const guess = payload && typeof payload === "object" ? (payload as { name?: unknown }).name : "";
    const base = this.idFromName(typeof guess === "string" ? guess : "character");
    const id = this.uniqueId(base);
    const profile = sanitizeCharacterProfile(payload, id);
    profile.id = id;
    profile.name = sanitizeCharacterName(profile.name, id);
    profile.builtin = false;
    // GSV 音频是绝对路径，跨机器导入后会失效，让用户重选。
    profile.configured = false;
    profile.voice.gsvRefAudioPath = "";
    profile.voice.gsvEmotionRefAudio = "";
    this.save(profile);
    return profile;
  }

  findBySprite(packId: string): CharacterProfile | null {
    const clean = packId.trim();
    if (!clean) {
      return null;
    }
    return (
      this.list().find(
        (item) => item.assets.sprite?.kind === "pack" && item.assets.sprite.id === clean
      ) ?? null
    );
  }

  findByLive2d(target: string): CharacterProfile | null {
    const cleaned = target.trim();
    if (!cleaned) {
      return null;
    }
    const abs = resolve(cleaned);
    return (
      this.list().find((item) => {
        const live2d = item.assets.live2d;
        return Boolean(live2d && (live2d.dir === abs || live2d.fingerprint === cleaned));
      }) ?? null
    );
  }

  importSpritePack(srcDir: string): {
    packId: string;
    missing: Emotion[];
    ignored: string[];
  } {
    const abs = resolve(srcDir);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new Error("立绘目录不存在");
    }
    const sources: Array<{ emotion: Emotion; file: string; name: string }> = [];
    const ignored: string[] = [];
    for (const name of listSpriteFiles(abs)) {
      const emotion = basename(name, extname(name)).toLowerCase();
      if (!EMOTION_SET.has(emotion)) {
        ignored.push(name);
        continue;
      }
      sources.push({ emotion: emotion as Emotion, file: join(abs, name), name });
    }
    if (!sources.some((item) => item.emotion === "normal")) {
      throw new Error("立绘缺少 normal");
    }
    const packId = `sp-${fingerprintSpriteDir(abs).slice(0, 16)}`;
    const destDir = join(this.spritePacksDir, packId, "sprites");
    if (!existsSync(destDir)) {
      ensureDir(destDir);
      for (const item of sources) {
        copyFileSync(item.file, join(destDir, item.name.toLowerCase()));
      }
    }
    this.spriteCache.delete(packId);
    const found = new Set(sources.map((item) => item.emotion));
    return {
      packId,
      missing: EMOTIONS.filter((emotion) => !found.has(emotion)),
      ignored
    };
  }

  ensureLive2d(dir: string): { dir: string; fingerprint: string; ownerId: string | null } {
    const fingerprint = fingerprintLive2dDir(dir);
    const owner = this.findByLive2d(fingerprint.fingerprint) ?? this.findByLive2d(fingerprint.dir);
    if (owner) {
      const live2d = owner.assets.live2d!;
      return { dir: live2d.dir, fingerprint: live2d.fingerprint, ownerId: owner.id };
    }
    return { dir: fingerprint.dir, fingerprint: fingerprint.fingerprint, ownerId: null };
  }

  /** 内置星奈立绘路径（缺失表情兜底用）。 */
  builtinSpritePaths(): Partial<Record<Emotion, string>> {
    if (!this.builtinSpriteCache) {
      this.builtinSpriteCache = this.builtinPersona().sprites;
    }
    return this.builtinSpriteCache;
  }

  spritePaths(profile: CharacterProfile): Partial<Record<Emotion, string>> {
    const sprite = profile.assets.sprite;
    if (!sprite) {
      return {};
    }
    if (sprite.kind === "builtin") {
      return this.builtinPersona().sprites;
    }
    const cached = this.spriteCache.get(sprite.id);
    if (cached) {
      return cached;
    }
    const out: Partial<Record<Emotion, string>> = {};
    const dir = join(this.spritePacksDir, sprite.id, "sprites");
    for (const name of listSpriteFiles(dir)) {
      const emotion = basename(name, extname(name)).toLowerCase();
      if (EMOTION_SET.has(emotion)) {
        out[emotion as Emotion] = join(dir, name);
      }
    }
    this.spriteCache.set(sprite.id, out);
    return out;
  }

  /** 该角色形象实际拥有的表情：立绘文件名 ∪ Live2D 表情绑定；内置星奈为全量。 */
  availableEmotions(profile: CharacterProfile): Emotion[] {
    if (profile.builtin) {
      return [...EMOTIONS];
    }
    const set = new Set<string>(Object.keys(this.spritePaths(profile)));
    const dir = profile.assets.live2d?.dir ?? "";
    if (dir) {
      try {
        const bindings = buildLive2dManifest(dir).bindings;
        for (const key of Object.keys(bindings.emotions ?? {})) {
          set.add(key);
        }
      } catch {
        // 模型读不出来就当没有表情差分
      }
    }
    const found = EMOTIONS.filter((emotion) => set.has(emotion));
    return found.length > 0 ? found : ["normal"];
  }

  toPersona(profile: CharacterProfile): PersonaConfig {
    const builtin = profile.builtin ? this.builtinPersona() : null;
    const userTitle = profile.userTitle || NEUTRAL_USER_TITLE;
    const charName = profile.name || NEUTRAL_CHAR_NAME;
    const prompt = profile.builtin
      ? profile.prompt || builtin?.systemPrompt || ""
      : renderCharacterText(profile.prompt, { userTitle, charName }) ||
        buildDefaultCharacterPrompt(userTitle, charName);
    const available = new Set<string>(this.availableEmotions(profile));
    const defaultEmotion = pickAvailableEmotion(profile.defaultEmotion, available);
    const thinkingEmotion = pickAvailableEmotion(profile.thinkingEmotion, available);
    const sprites = {} as Record<Emotion, string>;
    const own = this.spritePaths(profile);
    // 自建立绘缺表情时用同角色最近的；完全没有立绘才回退内置
    const spriteFallback: Partial<Record<Emotion, string>> =
      profile.assets.sprite ? {} : builtin?.sprites ?? {};
    for (const emotion of EMOTIONS) {
      const picked = pickAvailableEmotion(emotion, available, defaultEmotion);
      sprites[emotion] = own[picked] ?? spriteFallback[emotion] ?? "";
    }
    return {
      id: profile.builtin ? BUILTIN_PERSONA_ID : profile.id,
      name: charName,
      systemPrompt: prompt,
      defaultEmotion,
      thinkingEmotion,
      emotions: [...EMOTIONS],
      sprites,
      userTitle,
      charName
    };
  }

  toActive(profile: CharacterProfile): ActiveCharacterInfo {
    return {
      id: profile.id,
      name: profile.name,
      userTitle: profile.userTitle || NEUTRAL_USER_TITLE
    };
  }

  /** 把角色写进全局 appearance 的派生视图；live2dAppearance/live2dAuto 只提供本角色的 key。 */
  syncAppearance(profile: CharacterProfile): {
    avatar: AvatarKind;
    live2dDir: string;
    avatarScale: number;
    live2dMode: CharacterProfile["live2dMode"];
    live2dFraming: CharacterProfile["live2dFraming"];
    live2dAppearance: Record<string, string[]>;
    live2dAuto: Record<string, NonNullable<CharacterProfile["live2dAuto"]>>;
  } {
    const dir = profile.assets.live2d?.dir ?? "";
    return {
      avatar: profile.avatar,
      live2dDir: dir,
      avatarScale: profile.avatarScale,
      live2dMode: profile.live2dMode,
      live2dFraming: profile.live2dFraming,
      live2dAppearance: dir && profile.live2dAppearance.length > 0 ? { [dir]: profile.live2dAppearance } : {},
      live2dAuto: dir && profile.live2dAuto ? { [dir]: profile.live2dAuto } : {}
    };
  }

  private idFromName(raw: string): string {
    const slug = raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 40);
    if (slug && CHARACTER_ID_PATTERN.test(slug)) {
      return slug;
    }
    return `char-${sha256(raw).slice(0, 8)}`;
  }

  private uniqueId(base: string): string {
    const clean = CHARACTER_ID_PATTERN.test(base) ? base : this.idFromName(base);
    let id = clean;
    let n = 2;
    while (existsSync(join(this.charactersDir, id))) {
      id = `${clean}-${n}`;
      n += 1;
    }
    return id;
  }

  private gcSpritePack(profile: CharacterProfile): void {
    const sprite = profile.assets.sprite;
    if (!sprite || sprite.kind !== "pack") {
      return;
    }
    if (this.findBySprite(sprite.id)) {
      return;
    }
    rmSync(join(this.spritePacksDir, sprite.id), { recursive: true, force: true });
    this.spriteCache.delete(sprite.id);
  }
}

export function spriteAssetFromPack(packId: string): CharacterSprite {
  return { kind: "pack", id: packId };
}
