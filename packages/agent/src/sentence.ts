import { CN_EMOTION_WORDS } from "./emotion";

const TOOL_CALL_BLOCK_RE = /<tool_call\b[\s\S]*?<\/tool_call\s*>/gi;
const TOOL_CALL_OPEN_RE = /<tool_call\b/i;
const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?<\/think\s*>/gi;
const THINK_OPEN_RE = /<think\b/i;
const CN_MARK = [...CN_EMOTION_WORDS].sort((left, right) => right.length - left.length).join("|");
/** 英文标记与已知中文情绪词才算标记；「～哥哥」这种正文里的称呼不能当标记吞掉。 */
const EMOTION_MARK = String.raw`(?:⟦\s*[\w:：-]+\s*⟧|[～~]\s*(?:[A-Za-z][\w-]*|${CN_MARK})\s*[～~]?)`;
export const EMOTION_MARK_RE = new RegExp(EMOTION_MARK, "g");
// 点号后面还连着字母或数字时是标识符、文件名或版本号，不是句号。单个换行不当句号。
const SENTENCE_END = String.raw`(?:[。！？!?]|…|\.{3,}|\.(?![A-Za-z0-9_])|\n{2,}|#emotion_state#)`;
const CONTENT_CHAR = String.raw`[^\s。！？!?….~～⟦⟧]`;
const SENTENCE_RE = new RegExp(
  String.raw`^(\s*(?:${EMOTION_MARK}\s*)*${CONTENT_CHAR}[\s\S]*?(?:${SENTENCE_END}\s*(?:${EMOTION_MARK}\s*)*|${EMOTION_MARK}))`
);

export function stripToolCallBlocks(text: string): string {
  return text.replace(TOOL_CALL_BLOCK_RE, "").replace(THINK_BLOCK_RE, "");
}

export function hasSpeechContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(EMOTION_MARK_RE, ""));
}

function joinSoftBreaks(text: string): string {
  return text.replace(/[ \t]*\n[ \t]*/g, (gap, offset, all) => {
    const prev = all[offset - 1] ?? "";
    const next = all[offset + gap.length] ?? "";
    if (/[\u4e00-\u9fff\d~～\-－—]/.test(prev) && /[°℃\d\u4e00-\u9fff]/.test(next)) {
      return "";
    }
    if (/[\u4e00-\u9fff]/.test(prev) && /[\u4e00-\u9fff]/.test(next)) {
      return "";
    }
    return " ";
  });
}

function openToolCallIndex(text: string): number {
  const tool = text.match(TOOL_CALL_OPEN_RE);
  const think = text.match(THINK_OPEN_RE);
  const toolAt = tool && tool.index !== undefined ? tool.index : -1;
  const thinkAt = think && think.index !== undefined ? think.index : -1;
  if (toolAt < 0) {
    return thinkAt;
  }
  if (thinkAt < 0) {
    return toolAt;
  }
  return Math.min(toolAt, thinkAt);
}

/**
 * 把括号内的字符全部换掉，长度不变，用于断句扫描。
 * 不能在原始文本上按括号切分：流式 chunk 可能把括号切在两个 chunk 里。
 */
function maskParenSpans(text: string): string {
  let depth = 0;
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "（" || char === "(") {
      depth += 1;
      out += char;
      continue;
    }
    if (char === "）" || char === ")") {
      if (depth > 0) {
        depth -= 1;
      }
      out += char;
      continue;
    }
    out += depth > 0 ? "木" : char;
  }
  return out;
}

export class SentenceSplitter {
  private buffer = "";

  /** parenAware：括号内的句号不当句界，用于气泡显示括号描写的场景。 */
  constructor(private readonly parenAware = false) {}

  push(chunk: string): string[] {
    this.buffer += chunk;
    this.buffer = stripToolCallBlocks(this.buffer);
    const openAt = openToolCallIndex(this.buffer);
    const ready = openAt >= 0 ? this.buffer.slice(0, openAt) : this.buffer;
    const held = openAt >= 0 ? this.buffer.slice(openAt) : "";
    this.buffer = ready;
    const out: string[] = [];

    while (true) {
      this.buffer = this.buffer.replace(/^[\s。！？!?…]+/, "");
      if (!this.buffer) {
        break;
      }
      const scan = this.parenAware ? maskParenSpans(this.buffer) : this.buffer;
      const match = scan.match(SENTENCE_RE);
      if (!match) {
        break;
      }
      const length = match[1].length;
      const raw = this.buffer.slice(0, length);
      const rest = this.buffer.slice(length);
      if (!rest && !new RegExp(String.raw`(?:${EMOTION_MARK})\s*$`).test(raw)) {
        break;
      }
      const sentence = joinSoftBreaks(raw).trim();
      this.buffer = rest;
      if (sentence && hasSpeechContent(sentence)) {
        out.push(sentence);
      }
    }

    this.buffer = this.buffer + held;
    return out;
  }

  flush(): string[] {
    this.buffer = stripToolCallBlocks(this.buffer);
    if (openToolCallIndex(this.buffer) >= 0) {
      this.buffer = this.buffer.slice(0, openToolCallIndex(this.buffer)).trim();
    }
    const rest = joinSoftBreaks(this.buffer.replace(/^[\s。！？!?…]+/, "")).trim();
    this.buffer = "";
    return rest && hasSpeechContent(rest) ? [rest] : [];
  }
}
