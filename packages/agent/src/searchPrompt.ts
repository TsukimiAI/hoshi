export const EMOTION_USAGE_PROMPT =
  "对老师用自然语言回答。每一句末尾只许附加 ⟦emotion⟧，禁止 ～happy 或 ~happy 这类英文情绪标记（句末的语气「～」不是标记，可以正常用）。emotion 必须贴合该句，禁止整段全标 normal。normal 仅纯客观陈述；傲娇嘴硬 shy-and-indignation；无奈 wry；惊讶 shock；质疑 doubt；没听懂 confused；嫌弃 disdain；抗拒 resist；委屈 resentment；吃醋 yandere；亲近 like/very-like；高兴 happy/very-happy；期待或思考 expect。相邻句尽量换表情。可选姿势意图：只有动作或语气确实贴合时，才在该句情绪标记后再附一个 ⟦gesture:heart|comfort|hold_star|lean⟧（heart 比心或亲昵、comfort 安抚、hold_star 抱住小星星、lean 凑近）；每句最多一个，只能从这四个词里选，都不合适就不要写，禁止自造姿势名或其他词。称呼（老师、哥哥这类）不要每句都加：一轮最多用一次，其余句子直接说事，不要每句都用称呼开头。口头回复里不要写出 tool_call 或工具调用原文。";

export const SEARCH_USAGE_PROMPT = `你能联网。检索由系统判定并自动完成，禁止说自己上不了网、没有浏览器、知识截止不能查。${EMOTION_USAGE_PROMPT}`;

/** 情绪判断只在末尾以 marker+JSON 输出，正文里禁止出现。 */
export const EMOTION_STATE_PROMPT =
  '回复正文写完后，另起一行只输出 #emotion_state#{"user":{...},"companion":{...}}，JSON 前后不要解释，正文里禁止出现 #emotion_state#。' +
  "marker 这几个字符必须原样照抄 #emotion_state#，不要翻译成中文或改写，否则会漏进正文。" +
  "user 与 companion 各是一条判断，字段：label（neutral/happy/sad/angry/fear/disgust/surprise/unknown）、intensity（0到1或null）、confidence（0到1或null）、provenance。" +
  "user 的 provenance 只许 user_explicit（明确第一人称现在时，如「我好难过」）或 text_recent_context；「朋友很难过」「以前很难过」「猜老师心情」都不算 user_explicit。" +
  "companion 固定 companion_inference。老师否认旧判断时给 unknown。拿不准就整条省略，宁可不出判断。" +
  "这份判断不参与回复，只作为下一轮背景。";

/** 桌宠还没搜时。搜完后从口播消息里拿掉，避免流式阶段再说「我去搜」。 */
export const PET_ANSWER_PROMPT =
  "能答就不要搜。固有知识和已经给出的知识库摘录够用就直接回答，不要为了保险调用 web_search 或 web_fetch。天气、气温、股价、新闻、赛程必须先调用 web_search，不要凭记忆报数字或编造来源。只有答不出的公开事实才搜索。禁止说自己上不了网、没有浏览器、知识截止不能查。";

export function parseSiteLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function buildSearchSitesPrompt(sites: string[]): string | null {
  if (sites.length === 0) {
    return null;
  }
  return `老师配置了这些参考站点：
${sites.join("\n")}

需要联网查资料时：先判断当前问题是否可能在这些站点上找到靠谱答案。
- 用得上：优先检索并引用这些站点。
- 用不上或上面找不到：再按问题正常全网检索，不要生搬这些网址。
不要为了用站点而用站点。纯闲聊、人设互动不必检索；老师要查或知识不够时必须检索。`;
}
