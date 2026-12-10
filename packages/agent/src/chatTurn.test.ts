import { describe, expect, it, vi } from "vitest";
import { runSessionChat } from "./chatTurn";
import { AgentRuntime } from "./runtime";
import { EMOTIONS, type AgentEvent, type Emotion } from "@hoshi/shared";
import type { PersonaConfig } from "./persona";

function persona(): PersonaConfig {
  const sprites = Object.fromEntries(EMOTIONS.map((emotion) => [emotion, `/tmp/${emotion}.png`])) as Record<
    Emotion,
    string
  >;
  return {
    id: "t",
    name: "t",
    systemPrompt: "t",
    defaultEmotion: "normal",
    thinkingEmotion: "expect",
    emotions: [...EMOTIONS],
    sprites,
    userTitle: "老师",
    charName: "星奈"
  };
}

class SilentLlm {
  async completeChat() {
    throw new Error("no complete");
  }
  async *streamChat() {
    return;
  }
}

function repoStub(deleted: string[]) {
  return {
    appendMessage: vi.fn(async () => "user-1"),
    titleFromFirstUserMessage: vi.fn(async () => undefined),
    deleteMessage: vi.fn(async (id: string) => {
      deleted.push(id);
    })
  };
}

describe("runSessionChat abort", () => {
  it("无助手则删用户消息", async () => {
    const deleted: string[] = [];
    const repo = repoStub(deleted);
    const ac = new AbortController();
    ac.abort();
    const runtime = new AgentRuntime({ persona: persona(), llm: new SilentLlm() as never });
    const events = [];
    for await (const event of runSessionChat({
      repo: repo as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime,
      llm: new SilentLlm() as never,
      chatSettings: {
        contextBudget: 8000,
        compactTriggerToken: 6000,
        compactTriggerMsgCount: 80,
        compactKeepRecent: 24,
        referenceSites: "",
        memoryAutoWrite: false,
        deepseekApiKey: "",
        searchBaseUrl: "",
        searchModel: ""
      },
      sessionId: "s",
      message: "hi",
      history: [],
      signal: ac.signal
    })) {
      events.push(event);
    }
    expect(deleted).toEqual(["user-1"]);
    expect(repo.deleteMessage).toHaveBeenCalledTimes(1);
  });

  it("有助手文本不删", async () => {
    const deleted: string[] = [];
    const repo = repoStub(deleted);
    const ac = new AbortController();
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "答。", emotion: "normal" as const, index: 0 } };
        ac.abort();
      }
    };
    for await (const _event of runSessionChat({
      repo: repo as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: {
        contextBudget: 8000,
        compactTriggerToken: 6000,
        compactTriggerMsgCount: 80,
        compactKeepRecent: 24,
        referenceSites: "",
        memoryAutoWrite: false,
        deepseekApiKey: "",
        searchBaseUrl: "",
        searchModel: ""
      },
      sessionId: "s",
      message: "hi",
      history: [],
      signal: ac.signal
    })) {
      // drain
    }
    expect(deleted).toEqual([]);
  });

  it("校验失败时带上 validationError", async () => {
    const events: AgentEvent[] = [];
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "没画成。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    for await (const event of runSessionChat({
      repo: repoStub([]) as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: {
        contextBudget: 8000,
        compactTriggerToken: 6000,
        compactTriggerMsgCount: 80,
        compactKeepRecent: 24,
        referenceSites: "",
        memoryAutoWrite: false,
        deepseekApiKey: "",
        searchBaseUrl: "",
        searchModel: ""
      },
      sessionId: "s",
      message: "hi",
      history: [],
      workspace: "desk",
      commitCanvas: () => ({
        items: [
          {
            id: "bad-chart",
            kind: "chart" as const,
            title: "气温",
            payload: { chartType: "line" as const, labels: [], series: [] },
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            z: 1,
            sourceSessionId: "s",
            createdAt: "",
            updatedAt: ""
          }
        ],
        validationError: "「气温」labels 为空"
      })
    })) {
      events.push(event);
    }
    const canvas = events.find((item) => item.event === "canvas");
    expect(canvas?.data?.validationError).toBe("「气温」labels 为空");
    expect(canvas?.data?.items?.map((item) => item.title)).toEqual(["气温"]);
  });

  it("done 前发出 canvas 快照", async () => {
    const events: AgentEvent[] = [];
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "好。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    for await (const event of runSessionChat({
      repo: repoStub([]) as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: {
        contextBudget: 8000,
        compactTriggerToken: 6000,
        compactTriggerMsgCount: 80,
        compactKeepRecent: 24,
        referenceSites: "",
        memoryAutoWrite: false,
        deepseekApiKey: "",
        searchBaseUrl: "",
        searchModel: ""
      },
      sessionId: "s",
      message: "hi",
      history: [],
      workspace: "desk",
      commitCanvas: () => ({ items: [] })
    })) {
      events.push(event);
    }
    const names = events.map((item) => item.event);
    expect(names[0]).toBe("turn");
    expect(names.indexOf("canvas")).toBeGreaterThan(-1);
    expect(names.indexOf("canvas")).toBeLessThan(names.indexOf("done"));
  });
});

function settings(memoryAutoWrite: boolean) {
  return {
    contextBudget: 8000,
    compactTriggerToken: 6000,
    compactTriggerMsgCount: 80,
    compactKeepRecent: 24,
    referenceSites: "",
    memoryAutoWrite,
    deepseekApiKey: "",
    searchBaseUrl: "",
    searchModel: ""
  };
}

describe("runSessionChat memory", () => {
  it("抽取不挡住开口，本轮注入看不到刚写入的名字", async () => {
    const order: string[] = [];
    const stored: Array<{ id: string; text: string }> = [];
    let injected: Array<string | { text: string }> = [];
    let extractCalls = 0;
    const runtime = {
      async *chat(_body: unknown, extra: { longTermMemories?: Array<string | { text: string }> }) {
        order.push("runtime");
        injected = extra.longTermMemories ?? [];
        yield { event: "sentence" as const, data: { text: "好的韩老师。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    const events: AgentEvent[] = [];
    for await (const event of runSessionChat({
      repo: repoStub([]) as never,
      memoryRepo: {
        listUnacked: async () => stored,
        listActive: async () => stored,
        markAcked: async () => undefined,
        retrieveForInject: async () => {
          order.push("retrieve");
          return [...stored];
        },
        neighborsForExtract: async () => [],
        similarForTexts: async () => new Map(),
        insert: async (text: string) => {
          order.push("insert");
          stored.push({ id: "n1", text });
        },
        updateText: async () => undefined,
        supersede: async () => undefined
      } as never,
      runtime: runtime as never,
      llm: {
        completeChat: async () => {
          extractCalls += 1;
          return {
            content:
              '{"ops":[{"action":"upsert","kind":"identity","topic":"name","text":"老师希望被叫做韩"}]}'
          };
        }
      } as never,
      chatSettings: settings(true),
      sessionId: "s",
      message: "我叫韩",
      history: []
    })) {
      events.push(event);
    }
    expect(order[0]).toBe("retrieve");
    expect(order.indexOf("runtime")).toBeLessThan(order.indexOf("insert") === -1 ? order.length : order.indexOf("insert"));
    expect(injected).toEqual([]);
    expect(events.some((item) => item.event === "progress" && item.data?.name === "记忆")).toBe(false);
    expect(events.some((item) => item.event === "sentence")).toBe(true);
    await vi.waitFor(() => {
      expect(extractCalls).toBe(1);
      expect(order).toContain("insert");
    });
  });

  it("好的韩老师只确认名字", async () => {
    const markAcked = vi.fn(async () => undefined);
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "好的韩老师。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    for await (const _event of runSessionChat({
      repo: repoStub([]) as never,
      memoryRepo: {
        listUnacked: async () => [
          { id: "name", text: "老师希望被叫做韩" },
          { id: "tea", text: "老师平时喜欢喝红茶" }
        ],
        listActive: async () => [],
        markAcked,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "你好",
      history: []
    })) {
      // drain
    }
    expect(markAcked).toHaveBeenCalledWith(["name"]);
  });

  it("只回好的不确认", async () => {
    const markAcked = vi.fn(async () => undefined);
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "好的。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    for await (const _event of runSessionChat({
      repo: repoStub([]) as never,
      memoryRepo: {
        listUnacked: async () => [
          { id: "name", text: "老师希望被叫做韩" },
          { id: "tea", text: "老师平时喜欢喝红茶" }
        ],
        listActive: async () => [],
        markAcked,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "你好",
      history: []
    })) {
      // drain
    }
    expect(markAcked).not.toHaveBeenCalled();
  });
});

describe("runSessionChat screen", () => {
  it("屏幕不进用户正文和图片表", async () => {
    const repo = repoStub([]);
    const saveMessageImages = vi.fn(async () => undefined);
    const screen = { mime: "image/jpeg" as const, data: "YQ==" };
    let seen: { images?: unknown; screen?: unknown } = {};
    const runtime = {
      async *chat(body: { images?: unknown; message?: string }, extra?: { screen?: unknown }) {
        seen = { images: body.images, screen: extra?.screen };
        yield { event: "sentence" as const, data: { text: "看过了。", emotion: "normal" as const, index: 0 } };
      }
    };
    for await (const _event of runSessionChat({
      repo: { ...repo, saveMessageImages } as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "这个报错什么意思",
      history: [],
      screen
    })) {
      // drain
    }
    expect(repo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: "user", content: "这个报错什么意思" })
    );
    expect(saveMessageImages).not.toHaveBeenCalled();
    expect(seen.images).toEqual([]);
    expect(seen.screen).toEqual(screen);
  });

  it("普通聊天不把屏幕送进模型", async () => {
    const repo = repoStub([]);
    const screen = { mime: "image/jpeg" as const, data: "YQ==" };
    let seen: unknown = "missing";
    const runtime = {
      async *chat(_body: unknown, extra?: { screen?: unknown }) {
        seen = extra?.screen ?? null;
        yield { event: "sentence" as const, data: { text: "在的。", emotion: "normal" as const, index: 0 } };
      }
    };
    for await (const _event of runSessionChat({
      repo: repo as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "句子切分还是不准",
      history: [],
      screen
    })) {
      // drain
    }
    expect(seen).toBeNull();
  });

  it("看屏区间里的接话会带上画面", async () => {
    const repo = repoStub([]);
    const screen = { mime: "image/jpeg" as const, data: "YQ==" };
    let seen: unknown = "missing";
    const runtime = {
      async *chat(_body: unknown, extra?: { screen?: unknown; glanceInterval?: boolean }) {
        seen = extra?.screen ?? null;
        expect(extra?.glanceInterval).toBe(true);
        yield { event: "sentence" as const, data: { text: "肉是一般。", emotion: "normal" as const, index: 0 } };
      }
    };
    for await (const _event of runSessionChat({
      repo: repo as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "你又懂了",
      history: [],
      screen,
      intervalId: "iv-1"
    })) {
      // drain
    }
    expect(seen).toEqual(screen);
    expect(repo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: "user", content: "你又懂了", intervalId: "iv-1" })
    );
    expect(repo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: "assistant", intervalId: "iv-1" })
    );
  });
});

describe("runSessionChat emotion state", () => {
  it("读旧状态、写本轮判断", async () => {
    const deleted: string[] = [];
    const repo = repoStub(deleted);
    const saveEmotionState = vi.fn(async () => undefined);
    const state = {
      user: { subject: "user" as const, label: "sad" as const, intensity: 0.6, confidence: null, provenance: "user_explicit" as const },
      companion: null
    };
    const getEmotionState = vi.fn(async () => state);
    let seenState: unknown = "missing";
    const runtime = {
      async *chat(_body: unknown, extra?: { emotionState?: unknown }) {
        seenState = extra?.emotionState ?? null;
        yield {
          event: "done" as const,
          data: {
            ok: true as const,
            emotionAssessment: {
              user: {
                subject: "user" as const,
                label: "happy" as const,
                intensity: 0.5,
                confidence: null,
                provenance: "user_explicit" as const
              },
              companion: null
            }
          }
        };
      }
    };
    for await (const _event of runSessionChat({
      repo: { ...repo, getEmotionState, saveEmotionState } as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "好多了",
      history: []
    })) {
      // drain
    }
    expect(seenState).toEqual(state);
    expect(saveEmotionState).toHaveBeenCalledTimes(1);
    expect(saveEmotionState).toHaveBeenCalledWith("s", expect.objectContaining({ user: expect.objectContaining({ label: "happy" }) }));
  });

  it("状态读写失败不影响回复", async () => {
    const deleted: string[] = [];
    const repo = repoStub(deleted);
    const runtime = {
      async *chat() {
        yield { event: "sentence" as const, data: { text: "在。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    const events = [];
    for await (const event of runSessionChat({
      repo: {
        ...repo,
        getEmotionState: async () => {
          throw new Error("boom");
        },
        saveEmotionState: async () => {
          throw new Error("boom");
        }
      } as never,
      memoryRepo: {
        listUnacked: async () => [],
        listActive: async () => [],
        markAcked: async () => undefined,
        retrieveForInject: async () => []
      } as never,
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "s",
      message: "在吗",
      history: []
    })) {
      events.push(event);
    }
    expect(events.some((item) => item.event === "sentence")).toBe(true);
    expect(events[events.length - 1]?.event).toBe("done");
  });
});

function memoryStub() {
  return {
    listUnacked: async () => [],
    listActive: async () => [],
    markAcked: async () => undefined,
    retrieveForInject: async () => []
  } as never;
}

const PHOEBE_IMAGE = { mime: "image/png" as const, data: "iVBORw0KGgo=" };

describe("runSessionChat vision", () => {
  it("不再预识图：图和屏幕原样交给 runtime", async () => {
    const events: AgentEvent[] = [];
    const repo = repoStub([]);
    let seen = {
      screen: undefined as unknown,
      lookback: undefined as unknown,
      images: undefined as unknown
    };
    const runtime = {
      async *chat(body: { images?: unknown }, extra: { screen?: unknown; lookback?: unknown }) {
        seen = { screen: extra.screen, lookback: extra.lookback, images: body.images };
        yield { event: "sentence" as const, data: { text: "看到了。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    const screen = { mime: "image/jpeg" as const, data: "SCREEN" };
    for await (const event of runSessionChat({
      repo: { ...repo, saveMessageImages: vi.fn(async () => undefined) } as never,
      memoryRepo: memoryStub(),
      runtime: runtime as never,
      llm: new SilentLlm() as never,
      chatSettings: settings(false),
      sessionId: "sv-pass",
      message: "这是谁",
      history: [],
      images: [PHOEBE_IMAGE],
      screen
    })) {
      events.push(event);
    }
    expect(seen.images).toEqual([PHOEBE_IMAGE]);
    expect(seen.screen).toEqual(screen);
    const phases = events
      .filter((item) => item.event === "progress")
      .map((item) => `${item.data?.phase}:${item.data?.name}`);
    expect(phases).not.toContain("tool_start:识图");
  });

  it("旧图追问交给 runtime 决定，chatTurn 不再自行识图", async () => {
    const repo = repoStub([]);
    let seen: { lookback?: unknown } = {};
    const runtime = {
      async *chat(_body: unknown, extra: { lookback?: unknown }) {
        seen = { lookback: extra.lookback };
        yield { event: "sentence" as const, data: { text: "菲比。", emotion: "normal" as const, index: 0 } };
        yield { event: "done" as const, data: { ok: true as const } };
      }
    };
    const lookback = { historyIndex: 0, images: [{ mime: "image/png", data: "iVBORw0KGgoBBBB=" }] };
    const llm = { completeChat: vi.fn(async () => ({ content: "{}" })) };
    for await (const _event of runSessionChat({
      repo: repo as never,
      memoryRepo: memoryStub(),
      runtime: runtime as never,
      llm: llm as never,
      chatSettings: settings(false),
      sessionId: "sv-ref",
      message: "这张图是谁",
      history: [],
      lookback
    })) {
      // drain
    }
    expect(seen.lookback).toEqual(lookback);
    expect(llm.completeChat).not.toHaveBeenCalled();
  });
});
