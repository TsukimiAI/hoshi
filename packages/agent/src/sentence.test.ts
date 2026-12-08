import { describe, expect, it } from "vitest";
import { SentenceSplitter } from "./sentence";

describe("SentenceSplitter", () => {
  it("按标点切分句子", () => {
    const splitter = new SentenceSplitter();
    const out = splitter.push("你好。今天好吗？我很好！");
    expect(out).toEqual(["你好。", "今天好吗？"]);
    expect(splitter.flush()).toEqual(["我很好！"]);
  });

  it("跨 chunk 累积并在 flush 输出残句", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("你好，今")).toEqual([]);
    expect(splitter.push("天天气不错")).toEqual([]);
    expect(splitter.flush()).toEqual(["你好，今天天气不错"]);
  });

  it("句号后情绪标记归入同一句", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("好的。⟦happy⟧下一句。")).toEqual(["好的。⟦happy⟧"]);
    expect(splitter.flush()).toEqual(["下一句。"]);
  });

  it("情绪状态 marker 当句界，不拖慢正文", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push('好呀。#emotion_state#{"user":{"label":"happy"}}')).toEqual(["好呀。"]);
  });

  it("丢掉 think 块，不进句子", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("前面。<think>先想称呼</think>老师好。")).toEqual(["前面。"]);
    expect(splitter.flush()).toEqual(["老师好。"]);
  });

  it("丢弃 tool_call 块且不把残段当句子", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("前面。")).toEqual([]);
    expect(
      splitter.push(
        '<tool_call>\n{"name":"web_search","arguments":{"query":"今汐"}}\n</tool_call>后面。'
      )
    ).toEqual(["前面。"]);
    expect(splitter.flush()).toEqual(["后面。"]);
  });

  it("～emotion 作为句界且留给解析器", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("释放高倍率技能～happy剧情上她是令尹。～normal")).toEqual([
      "释放高倍率技能～happy",
      "剧情上她是令尹。～normal"
    ]);
  });

  it("不把标识符和文件名里的点当句号", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("看 is.")).toEqual([]);
    expect(splitter.push("has 这个字段。下一句。")).toEqual(["看 is.has 这个字段。"]);
    expect(splitter.flush()).toEqual(["下一句。"]);

    const file = new SentenceSplitter();
    expect(file.push("在 main.ts 里改。下一处。")).toEqual(["在 main.ts 里改。"]);
    expect(file.flush()).toEqual(["下一处。"]);
  });

  it("气温区间和换行不拆开", () => {
    const splitter = new SentenceSplitter();
    expect(
      splitter.push("实时气温各站点不太一致，大概在\n°C之间浮动，老师出门前再看一眼。下一句。")
    ).toEqual(["实时气温各站点不太一致，大概在°C之间浮动，老师出门前再看一眼。"]);
    expect(splitter.flush()).toEqual(["下一句。"]);

    const range = new SentenceSplitter();
    expect(range.push("大概在15~20°C之间浮动，老师出门前再看一眼。下一句。")).toEqual([
      "大概在15~20°C之间浮动，老师出门前再看一眼。"
    ]);
    expect(range.flush()).toEqual(["下一句。"]);
  });

  it("括号内的句号不切句", () => {
    const splitter = new SentenceSplitter(true);
    expect(splitter.push("（她把书合上。看向窗外。）老师好。下一句。")).toEqual([
      "（她把书合上。看向窗外。）老师好。"
    ]);
    expect(splitter.flush()).toEqual(["下一句。"]);
  });

  it("括号被 chunk 切开时也不切句", () => {
    const splitter = new SentenceSplitter(true);
    expect(splitter.push("（她把书合上。")).toEqual([]);
    expect(splitter.push("看向窗外。）老师好。下一句。")).toEqual([
      "（她把书合上。看向窗外。）老师好。"
    ]);
  });

  it("未闭合括号在 flush 时照常吐出", () => {
    const splitter = new SentenceSplitter(true);
    expect(splitter.push("（她把书合上。")).toEqual([]);
    expect(splitter.flush()).toEqual(["（她把书合上。"]);
  });

  it("默认不开启，括号内句号照旧切句", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("（她把书合上。看向窗外。）老师好。")).toEqual([
      "（她把书合上。",
      "看向窗外。"
    ]);
  });

  it("不把版本号小数点当句号", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("3.8前瞻的资料已经过时了。8版本日期不确定。")).toEqual([
      "3.8前瞻的资料已经过时了。"
    ]);
    expect(splitter.flush()).toEqual(["8版本日期不确定。"]);
  });
});