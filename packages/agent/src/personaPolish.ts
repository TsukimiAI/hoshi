export const PERSONA_POLISH_MAX_CHARS = 4000;

export const PERSONA_POLISH_PROMPT = `你在帮用户润色桌宠角色的人设提示词。用户会给一段随意的自述，你改写成可直接使用的角色人设。

要求：
1. 保留用户想要的设定与关系，不新增与原文冲突的身份、经历或设定；原文没写的细节不要编造。
2. 用分段文字，每段以「性格：」「说话方式：」「相处方式：」「边界：」「回复规则：」这类短标签开头，不要用 markdown 标题或列表符号。
3. 提到用户写 {user}，提到角色自己写 {char}，不要写死具体名字，也不要提到任何既有角色名。
4. 字数控制在 300–900 字，语气具体、可执行，避免空洞形容词堆砌。
5. 亲昵、暧昧可以保留，但不写露骨的身体描写；遇到这类内容改成含蓄表达。
6. 「回复规则」默认写：1-3 句先结论后补充；自然口语，{parenRule}；不复述用户原话，不输出思考过程；实时事实不确定就说不确定，不编造。用户原文里明确提出的回复要求（例如允许长回答、要动作描写）优先，按用户的来，不要改回去。
7. 只输出人设正文，不要解释、不要前后缀、不要代码块。`;

const PAREN_RULE_KEEP = "允许用（）写少量动作神态，写在台词前或句中，不单独成句";
const PAREN_RULE_STRIP = "不写旁白和动作描写";

function buildPersonaPolishPrompt(keepParenText: boolean): string {
  return PERSONA_POLISH_PROMPT.replace("{parenRule}", keepParenText ? PAREN_RULE_KEEP : PAREN_RULE_STRIP);
}

export function buildPersonaPolishMessages(
  raw: string,
  keepParenText = false
): Array<{ role: "system" | "user"; content: string }> {
  return [
    { role: "system", content: buildPersonaPolishPrompt(keepParenText) },
    { role: "user", content: raw.trim() }
  ];
}

/** 去掉模型偶发的代码块包裹与首尾空白。 */
export function cleanPersonaPolish(raw: string): string {
  let text = raw.trim();
  const fence = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) {
    text = fence[1].trim();
  }
  return text.slice(0, PERSONA_POLISH_MAX_CHARS);
}
