import { EMOTIONS, isEmotion, type Emotion } from "./emotion";
import type {
  AvatarKind,
  Live2dAutoToggles,
  Live2dFramingSetting,
  Live2dModeSetting,
  VoiceSettings
} from "./settings";
import { resolveCosyVoicePair, WAKE_KEYWORD_PATTERN } from "./settings";

export const BUILTIN_CHARACTER_ID = "hoshina";
export const BUILTIN_PERSONA_ID = "default";
export const NEUTRAL_USER_TITLE = "老师";
export const NEUTRAL_CHAR_NAME = "星奈";

export const CHARACTER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const CHARACTER_USER_TITLE_MAX = 16;
export const CHARACTER_NAME_MAX = 32;

export interface CharacterSprite {
  /** builtin：包在 personas/<id>/sprites；否则为用户导入的 sprite-packs/<packId> */
  kind: "builtin" | "pack";
  id: string;
}

export interface CharacterLive2d {
  dir: string;
  fingerprint: string;
}

export interface CharacterAssets {
  sprite: CharacterSprite | null;
  live2d: CharacterLive2d | null;
}

/** 角色声线；空字符串表示继承全局设置。 */
export interface CharacterVoice {
  ttsBackend: "" | VoiceSettings["ttsBackend"];
  ttsModel: string;
  ttsVoice: string;
  gsvRefAudioPath: string;
  gsvEmotionRefAudio: string;
  gsvPromptText: string;
  gsvPromptLang: string;
  gsvGptWeights: string;
  gsvSovitsWeights: string;
}

export interface CharacterProfile {
  id: string;
  name: string;
  userTitle: string;
  /** builtin 角色只读，来自 personas/<id>/persona.json */
  prompt: string;
  defaultEmotion: Emotion;
  thinkingEmotion: Emotion;
  assets: CharacterAssets;
  avatar: AvatarKind;
  avatarScale: number;
  live2dMode: Live2dModeSetting;
  live2dFraming: Live2dFramingSetting;
  live2dAppearance: string[];
  live2dAuto: Live2dAutoToggles | null;
  voice: CharacterVoice;
  /** 留空则用全局 settings.wake.defaultKeyword */
  wakeKeyword: string;
  builtin: boolean;
  configured: boolean;
}

export interface CharacterSummary {
  id: string;
  name: string;
  avatar: AvatarKind;
  hasSprite: boolean;
  hasLive2d: boolean;
  active: boolean;
  configured: boolean;
  builtin: boolean;
}

/** 运行期只需要的最小角色信息：id 用于会话/记忆归属，name/userTitle 用于提示词与渲染。 */
export interface ActiveCharacterInfo {
  id: string;
  name: string;
  userTitle: string;
}

export const EMPTY_CHARACTER_VOICE: CharacterVoice = {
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

const PLACEHOLDER_PATTERN = /\{(\w+)\}/g;

export interface CharacterTextVars {
  userTitle: string;
  charName: string;
}

/** 渲染自定义角色提示词里的 {user} / {char}；未知或未闭合占位符原样保留。 */
export function renderCharacterText(text: string, vars: CharacterTextVars): string {
  if (!text) {
    return "";
  }
  return text.replace(PLACEHOLDER_PATTERN, (whole, name: string) => {
    if (name === "user") {
      return vars.userTitle || NEUTRAL_USER_TITLE;
    }
    if (name === "char") {
      return vars.charName || NEUTRAL_CHAR_NAME;
    }
    return whole;
  });
}

/**
 * 只替换「老师」出现在字符串开头或标点/空白之后的位置。
 * 避免「韩老师」这类用户名被改坏：紧挨 CJK 或字母数字时不替换。
 */
export function renderUserTitle(text: string, userTitle: string): string {
  const title = userTitle.trim();
  if (!text || !title || title === NEUTRAL_USER_TITLE) {
    return text;
  }
  let out = "";
  let index = 0;
  const needle = NEUTRAL_USER_TITLE;
  while (index < text.length) {
    const found = text.indexOf(needle, index);
    if (found < 0) {
      out += text.slice(index);
      break;
    }
    const prev = found === 0 ? "" : text[found - 1];
    const safeHead = found === 0 || !/[\p{L}\p{N}]/u.test(prev);
    out += text.slice(index, found);
    if (safeHead) {
      out += title;
    } else {
      out += needle;
    }
    index = found + needle.length;
  }
  return out;
}

/**
 * 把内部提示词里写死的「老师」「星奈」换成本角色的称呼与名字。
 * 称呼/名字仍是默认值时原样返回，保证旧角色 prompt 逐字不变。
 */
export function localizeCharacterTerms(text: string, vars: CharacterTextVars): string {
  if (!text) {
    return text;
  }
  const title = vars.userTitle.trim();
  const name = vars.charName.trim();
  let out = title && title !== NEUTRAL_USER_TITLE ? renderUserTitle(text, title) : text;
  if (name && name !== NEUTRAL_CHAR_NAME) {
    out = out.split(NEUTRAL_CHAR_NAME).join(name);
  }
  return out;
}

export function sanitizeUserTitle(raw: unknown): string {
  if (typeof raw !== "string") {
    return NEUTRAL_USER_TITLE;
  }
  const clean = raw.replace(/[\r\n\t]+/g, " ").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
  if (!clean) {
    return NEUTRAL_USER_TITLE;
  }
  return clean.slice(0, CHARACTER_USER_TITLE_MAX);
}

export function sanitizeCharacterName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") {
    return fallback;
  }
  const clean = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) {
    return fallback;
  }
  return clean.slice(0, CHARACTER_NAME_MAX);
}

export function mergeVoice(global: VoiceSettings, voice: CharacterVoice | null): VoiceSettings {
  if (!voice) {
    return { ...global };
  }
  const backend = voice.ttsBackend || global.ttsBackend;
  const model = voice.ttsModel.trim() || global.ttsModel;
  const name = voice.ttsVoice.trim() || global.ttsVoice;
  const pair = resolveCosyVoicePair(model, name);
  return {
    ...global,
    ttsBackend: backend,
    ttsModel: pair.model,
    ttsVoice: pair.voice,
    gsvRefAudioPath: voice.gsvRefAudioPath.trim() || global.gsvRefAudioPath,
    gsvEmotionRefAudio: voice.gsvEmotionRefAudio.trim() || global.gsvEmotionRefAudio,
    gsvPromptText: voice.gsvPromptText.trim() || global.gsvPromptText,
    gsvPromptLang: voice.gsvPromptLang.trim() || global.gsvPromptLang,
    gsvGptWeights: voice.gsvGptWeights.trim() || global.gsvGptWeights,
    gsvSovitsWeights: voice.gsvSovitsWeights.trim() || global.gsvSovitsWeights
  };
}

/** 角色唤醒词优先；非法（非 2–12 汉字）则回退全局默认。 */
export function resolveWakeKeyword(characterKeyword: string, defaultKeyword: string): string {
  const own = characterKeyword.trim();
  if (own && WAKE_KEYWORD_PATTERN.test(own)) {
    return own;
  }
  const fallback = defaultKeyword.trim();
  return WAKE_KEYWORD_PATTERN.test(fallback) ? fallback : NEUTRAL_CHAR_NAME;
}

export function isCharacterKeywordValid(keyword: string): boolean {
  return WAKE_KEYWORD_PATTERN.test(keyword.trim());
}

/**
 * 角色资产与 avatar 自洽：只有一种资产时强制用那种；都没有时回落 sprite（渲染层用内置立绘兜底）。
 */
export function resolveCharacterAvatar(
  avatarRaw: unknown,
  assets: CharacterAssets
): AvatarKind {
  const hasSprite = Boolean(assets.sprite);
  const hasLive2d = Boolean(assets.live2d);
  if (hasSprite && hasLive2d) {
    return avatarRaw === "live2d" ? "live2d" : "sprite";
  }
  if (hasLive2d) {
    return "live2d";
  }
  if (hasSprite) {
    return "sprite";
  }
  return "sprite";
}

export function characterAvatarFromAppearance(appearance: {
  avatar: AvatarKind;
  live2dDir: string;
}): AvatarKind {
  return appearance.avatar === "live2d" && appearance.live2dDir.trim() ? "live2d" : "sprite";
}

export function appearanceFromCharacterAvatar(
  appearance: {
    live2dDir: string;
    live2dMode: Live2dModeSetting;
    live2dFraming: Live2dFramingSetting;
    avatarScale: number;
  },
  character: CharacterProfile
): {
  avatar: AvatarKind;
  live2dDir: string;
  live2dMode: Live2dModeSetting;
  live2dFraming: Live2dFramingSetting;
  avatarScale: number;
} {
  return {
    avatar: character.avatar,
    live2dDir: character.assets.live2d?.dir || appearance.live2dDir,
    live2dMode: character.live2dMode,
    live2dFraming: character.live2dFraming,
    avatarScale: character.avatarScale
  };
}

function pickEmotion(value: unknown, fallback: Emotion): Emotion {
  return typeof value === "string" && isEmotion(value) ? value : fallback;
}

function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function readAssetSprite(raw: unknown): CharacterSprite | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const id = readString(rec.id).trim();
  const kind = rec.kind === "builtin" ? "builtin" : "pack";
  if (!id) {
    return null;
  }
  return { kind, id };
}

function readAssetLive2d(raw: unknown): CharacterLive2d | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const dir = readString(rec.dir).trim();
  if (!dir) {
    return null;
  }
  return { dir, fingerprint: readString(rec.fingerprint).trim() };
}

function readVoice(raw: unknown): CharacterVoice {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const backend = rec.ttsBackend;
  return {
    ttsBackend:
      backend === "dashscope" || backend === "gpt-sovits" ? backend : "",
    ttsModel: readString(rec.ttsModel).trim(),
    ttsVoice: readString(rec.ttsVoice).trim(),
    gsvRefAudioPath: readString(rec.gsvRefAudioPath).trim(),
    gsvEmotionRefAudio: readString(rec.gsvEmotionRefAudio).trim(),
    gsvPromptText: readString(rec.gsvPromptText).trim(),
    gsvPromptLang: readString(rec.gsvPromptLang).trim(),
    gsvGptWeights: readString(rec.gsvGptWeights).trim(),
    gsvSovitsWeights: readString(rec.gsvSovitsWeights).trim()
  };
}

/** 宽进严出：任何来源的角色 JSON 都过这里，非法字段回落到安全默认。 */
export function sanitizeCharacterProfile(raw: unknown, fallbackId: string): CharacterProfile {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const id = readString(rec.id).trim() || fallbackId;
  const assets: CharacterAssets = {
    sprite: readAssetSprite(rec.assets && (rec.assets as Record<string, unknown>).sprite),
    live2d: readAssetLive2d(rec.assets && (rec.assets as Record<string, unknown>).live2d)
  };
  const emotions = Array.isArray(rec.emotions)
    ? new Set(rec.emotions.filter((item): item is string => typeof item === "string"))
    : null;
  if (emotions) {
    for (const emotion of EMOTIONS) {
      emotions.add(emotion);
    }
  }
  const avatar = resolveCharacterAvatar(rec.avatar, assets);
  return {
    id,
    name: sanitizeCharacterName(rec.name, id),
    userTitle: sanitizeUserTitle(rec.userTitle),
    prompt: readString(rec.prompt),
    defaultEmotion: pickEmotion(rec.defaultEmotion, "normal"),
    thinkingEmotion: pickEmotion(rec.thinkingEmotion, "expect"),
    assets,
    avatar,
    avatarScale: (() => {
      const n = Number(rec.avatarScale);
      return Number.isFinite(n) ? Math.min(1.6, Math.max(0.6, Math.round(n * 100) / 100)) : 1;
    })(),
    live2dMode:
      rec.live2dMode === "emotion" || rec.live2dMode === "vts" || rec.live2dMode === "auto"
        ? rec.live2dMode
        : "auto",
    live2dFraming:
      rec.live2dFraming === "full" || rec.live2dFraming === "half" || rec.live2dFraming === "auto"
        ? rec.live2dFraming
        : "auto",
    live2dAppearance: Array.isArray(rec.live2dAppearance)
      ? rec.live2dAppearance.filter((item): item is string => typeof item === "string")
      : [],
    live2dAuto:
      rec.live2dAuto && typeof rec.live2dAuto === "object"
        ? (rec.live2dAuto as Live2dAutoToggles)
        : null,
    voice: readVoice(rec.voice),
    wakeKeyword: readString(rec.wakeKeyword).trim(),
    builtin: rec.builtin === true,
    configured: rec.configured !== false
  };
}
