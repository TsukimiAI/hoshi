import type { ParenSpeech } from "@hoshi/shared";
import { EMOTION_MARK_RE } from "../sentence";

const URL_RE = /https?:\/\/\S+/gi;
const MD_LINK_RE = /\[([^\]]+)\]\([^)]+\)/g;
const WEB_BLOCK_RE = /\[webpage[^\]]*\][\s\S]*?\[\/?webpage[^\]]*\]/gi;
const CITE_RE = /【(?:网页|来源|搜索|\d+)[^】]*】|\[[0-9]+\]/g;
const PAREN_RE = /[（(]([^（）()]*)[）)]/g;

export type { ParenSpeech } from "@hoshi/shared";

/** 术语解释、译名、原名、出处：必须念，否则句子缺一块。 */
const GLOSSARY_RE =
  /意为|意思是|意思就是|指的是|指的就是|也就是说|也就是|即(?!便|将|刻|使)|例如|比如|譬如|全称|简称|又称|又名|原名|别名|别称|俗称|通称|注[:：]|英文|日文|日语|罗马音|拉丁|读作|译作|音译|意译|缩写|全名|出自|典出|详见|见第|笔者注/;

/** 动作、神态、语气。位置类动词一律用两字形式，避免「坐标」「站点」这类名词误伤。 */
const ACTION_RE = new RegExp(
  [
    // 触觉 / 亲密
    "蹭",
    "抱|搂|拥抱",
    "牵",
    "握",
    "捏|揉|摸|抚|捶",
    "敲",
    "推",
    "拍|拍打",
    "拉|扯|拽|揪",
    "晃|摇|甩|挥",
    "吻|亲|舔|咬|吹气",
    "捂|挡",
    // 表情
    "眨眼|眨了眨",
    "眯",
    "瞪|瞥|瞟",
    "笑",
    "哭|哽咽",
    "叹|轻叹|叹了",
    "哼",
    "嘟囔|嘀咕|呢喃|小声|轻声|低声|压低声音|语声|语气|尾音",
    "别过脸|别过头|移开视线",
    // 位置 / 体态
    "抬头|抬眼|抬手|抬起|抬头看",
    "低头|低下|低垂",
    "歪头|歪着|偏头",
    "点头|摇头|摇了摇头|点了点头",
    "转身|转过身|回头",
    "俯身|弯腰|弯下|蹲|跪下",
    "凑近|靠近|贴近|挨近",
    "靠着|倚|靠上|扑|倒在|钻进",
    "站在|坐在|躺在|趴在|跳|蹦|跑|走过|走到|迈",
    "后退|退后|跪",
    // 手上动作
    "递|接过|接住|拿起|拿着|拿过|放下|放在|放到|端|端着|塞|绑|系上|系好|解开|解下",
    "打开|关上|推开|敲响|踩|踢|捡|折|撕|写|画",
    "指着|指向|指了指|戳",
    "伸手|伸出|收回|缩回",
    "看向|望向|望着|注视|盯着|看着",
    // 状态
    "沉默|顿住|怔|愣|僵住|发愣|停顿|颤抖|发抖"
  ].join("|")
);

/** 身体部位与呼吸声：和动作一起出现时基本是舞台说明。 */
const BODY_RE =
  /肩膀|肩头|肩|脑袋|头|手指|指尖|手心|手掌|手臂|胳膊|脸颊|脸蛋|脸|眼角|眼睛|眼尾|眼|瞳|嘴角|唇|额头|脖子|耳根|耳朵|耳尖|发丝|头发|胸口|心口|后背|腰|腿|膝|脚|衣角|衣袖|袖口|裙摆|下摆|声音|声线|语气|尾音|呼吸|气息|心跳/;

/** 环境旁白。 */
const SCENE_RE =
  /窗外|房间|屋里|四周|周围|远处|天边|夜色|夜空|晚风|雨声|下雨|雨滴|风吹|风掠|阳光|月光|灯光|空气|街上|门外|楼下|天色|夕阳|晨光|雪花|雷声|车内|街道|灯火/;

/** 内心活动，属于旁白。 */
const MENTAL_RE =
  /心想|心道|暗想|默念|心声|内心|脑子里|心中|暗暗|忍不住想|OS[:：]|意识到|回想起|想起/;

/** 单独成括号的情绪 / 状态标签，如（害羞）（沉默）。 */
const EMOTION_TAG_RE =
  /^(?:害羞|开心|高兴|难过|伤心|生气|愤怒|委屈|紧张|慌乱|尴尬|无奈|疑惑|惊讶|震惊|害怕|心虚|失落|兴奋|得意|撒娇|赌气|认真|温柔|疲惫|困倦|茫然|无措|沉默|安静|无言)$|^[\u4e00-\u9fff]{1,4}(?:地|的)$/;

/** 纯英文的舞台说明。 */
const EN_STAGE_RE =
  /^(?:sighs?|smiles?|smiling|laughs?|laughing|chuckles?|grins?|grinning|waves?|nods?|shakes? head|whispers?|blushes?|pauses?|exhales?|coughs?|silence|beat|giggles?|pouts?|gently|softly)$/i;

const UNIT_RE = /\d+(?:\.\d+)?(?:%|％|℃|°|度|元|岁|年|月|日|米|km|km|kg|克|个|人|次|万|亿|分|秒|章|卷|集|层|楼|号)/;

/** 把/被 字句开头基本都是动作。 */
const OBJECT_MARK_RE = /^[把将被让给]/;

/**
 * 括号里的话要不要念。
 *
 * 角色模型习惯用（）写动作神态，念出来很怪；但普通对话里的（）多是术语解释、
 * 译名或作品名，不念又会让句子缺意思。先认明确的注释信号（必念），再排除动作、
 * 神态、环境、内心（不念），剩下的按短句默认念。
 */
export function shouldSpeakParen(inner: string): boolean {
  const content = inner.replace(/\s+/g, "");
  if (!content || !/[\p{L}\p{N}]/u.test(content)) {
    return false;
  }
  // 1. 注释、译名、作品名、数字：念
  if (GLOSSARY_RE.test(content) || UNIT_RE.test(content)) {
    return true;
  }
  if (/《[^》]*》|「[^」]*」|『[^』]*』/.test(content)) {
    return true;
  }
  if (/^[A-Za-z][A-Za-z0-9 .\-]*$/.test(content)) {
    return !EN_STAGE_RE.test(content);
  }
  if (/[A-Za-z]{2,}/.test(content)) {
    return true;
  }
  if (/^\d/.test(content) && content.length <= 12) {
    return true;
  }
  // 2. 舞台说明、旁白：不念
  if (EMOTION_TAG_RE.test(content)) {
    return false;
  }
  if (OBJECT_MARK_RE.test(content)) {
    return false;
  }
  if (ACTION_RE.test(content) || SCENE_RE.test(content) || MENTAL_RE.test(content)) {
    return false;
  }
  if (BODY_RE.test(content) && content.length <= 24) {
    return false;
  }
  // 3. 剩下的多半是专名或短注释
  return true;
}

/** 括号被句子边界切断时只剩半截：「（笑了笑。」或「走近）说吧」。 */
function trimDanglingParens(text: string): string {
  let out = text;
  const close = Math.max(out.indexOf("）"), out.indexOf(")"));
  if (close >= 0) {
    out = out.slice(close + 1);
  }
  const open = Math.max(out.lastIndexOf("（"), out.lastIndexOf("("));
  if (open >= 0) {
    out = out.slice(0, open);
  }
  return out;
}

/**
 * 去掉括号内容。trimDangling 只给「可能被句子切开的单句」用：
 * 整段历史消息里括号是完整的，再按首尾括号截断会误删正文。
 */
export function stripParenText(raw: string, mode: ParenSpeech, trimDangling = true): string {
  const strip = (text: string): string => (trimDangling ? trimDanglingParens(text) : text);
  if (mode === "always") {
    return strip(raw.replace(PAREN_RE, "$1"));
  }
  if (mode === "never") {
    return strip(raw.replace(PAREN_RE, " "));
  }
  return strip(
    raw.replace(PAREN_RE, (_whole: string, inner: string) =>
      shouldSpeakParen(inner) ? inner : " "
    )
  );
}

export function sanitizeTtsText(raw: string, parenSpeech: ParenSpeech = "auto"): string {
  let text = raw.replace(WEB_BLOCK_RE, " ");
  text = text.replace(EMOTION_MARK_RE, " ");
  text = text.replace(MD_LINK_RE, "$1");
  text = text.replace(URL_RE, " ");
  text = text.replace(CITE_RE, " ");
  text = text.replace(/[`*_#]+/g, " ");
  text = stripParenText(text, parenSpeech);
  return text.replace(/\s+/g, " ").trim();
}
