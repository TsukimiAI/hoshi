import type { HoshiSettings } from "@hoshi/shared";
import type { LlmTool, PluginHost } from "../plugins/types";
import { resolveWechatConfig, runWechatCli } from "./cli";
import { collectWechatDigest } from "./digest";
import { readTodo, resolveTodoTarget, writeTodo } from "./todo";

const OUTPUT_MAX = 12_000;

const TOOLS: LlmTool[] = [
  {
    type: "function",
    function: {
      name: "wechat_sessions",
      description:
        "列出本机微信最近的会话（显示名、是否群聊、未读数、最后一条消息、时间）。要翻群通知、看最近谁找过用户时先调用。",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "返回会话数，默认 20，最多 100" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wechat_history",
      description:
        "读取某个微信会话的消息记录。用 wechat_sessions 拿到的显示名或 wxid 作为 chat。只读本机数据。",
      parameters: {
        type: "object",
        properties: {
          chat: { type: "string", description: "会话显示名 / wxid / 群 chatroom id" },
          limit: { type: "integer", description: "条数，默认 100，最多 1000" },
          startTime: { type: "string", description: "起始时间，如 2026-12-01 或 2026-12-01 08:00" },
          endTime: { type: "string", description: "结束时间，格式同 startTime" },
          format: { type: "string", description: "text（默认，便于阅读）或 json" }
        },
        required: ["chat"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wechat_search",
      description:
        "全库按关键词搜索微信消息。注意：微信 4.x 压缩存储的消息搜不到，找通知原文时若结果可疑，改用 wechat_sessions + wechat_history 逐个会话看。",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "关键词" },
          limit: { type: "integer", description: "命中条数，默认 30，最多 200" },
          chat: { type: "string", description: "可选，限定某个会话" }
        },
        required: ["keyword"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wechat_digest",
      description:
        "一次拿到最近的微信消息摘要：自动挑有未读或 24 小时内有动静的会话，压缩正文并标注催办关键词。整理待办优先用这个，别逐个会话翻 history。需要原文细节再换 wechat_history。",
      parameters: {
        type: "object",
        properties: {
          maxChats: { type: "integer", description: "最多取几个会话，默认 8，最多 20" },
          hours: { type: "integer", description: "时间窗口（小时），默认 24，最多 168" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wechat_todo",
      description:
        "读写微信待办工作区里的文件：today=今日待办.md，all=待办总表.md，journal=日期纪要/YYYY-MM-DD.md。整理完消息后用 save 落盘；继续之前的工作先 read。写待办只用绝对日期，待办总表按日期倒序，同一事项只留一条并取最新通知。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", description: "read 或 save" },
          file: { type: "string", description: "today / all / journal" },
          date: { type: "string", description: "journal 必填，YYYY-MM-DD" },
          content: { type: "string", description: "save 时的完整 markdown 正文" }
        },
        required: ["action", "file"]
      }
    }
  }
];

function clip(text: string): string {
  return text.length > OUTPUT_MAX ? `${text.slice(0, OUTPUT_MAX)}\n…（已截断）` : text;
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.min(n, max);
}

export class WechatToolHost implements PluginHost {
  constructor(
    private readonly getSettings: () => HoshiSettings,
    private readonly pathEnv?: string
  ) {}

  tools(): LlmTool[] {
    return this.getSettings().wechat.enabled ? TOOLS : [];
  }

  async execute(name: string, args: Record<string, unknown>): Promise<string> {
    const cfg = resolveWechatConfig(this.getSettings().wechat);
    if (!cfg.enabled) {
      return `工具不可用：${name}`;
    }
    if (name === "wechat_sessions") {
      return this.run(cfg.cliPath, ["sessions", "--limit", String(readInt(args.limit, 20, 100))]);
    }
    if (name === "wechat_history") {
      const chat = readText(args.chat);
      if (!chat) {
        return "失败：缺少 chat";
      }
      const argv = ["history", chat, "--limit", String(readInt(args.limit, 100, 1000))];
      const startTime = readText(args.startTime);
      const endTime = readText(args.endTime);
      if (startTime) {
        argv.push("--start-time", startTime);
      }
      if (endTime) {
        argv.push("--end-time", endTime);
      }
      argv.push("--format", args.format === "json" ? "json" : "text");
      return this.run(cfg.cliPath, argv);
    }
    if (name === "wechat_search") {
      const keyword = readText(args.keyword);
      if (!keyword) {
        return "失败：缺少 keyword";
      }
      const argv = ["search", keyword, "--limit", String(readInt(args.limit, 30, 200))];
      const chat = readText(args.chat);
      if (chat) {
        argv.push("--chat", chat);
      }
      return this.run(cfg.cliPath, argv);
    }
    if (name === "wechat_digest") {
      const result = await collectWechatDigest(cfg, this.pathEnv, {
        maxChats: readInt(args.maxChats, 8, 20),
        hours: readInt(args.hours, 24, 168)
      });
      if (!result.ok) {
        return `失败：${result.error}`;
      }
      const head = `扫描 ${result.digest.scanned.sessions} 个会话，取 ${result.digest.scanned.chats} 个、${result.digest.scanned.messages} 条消息\n`;
      return clip(`${head}${result.digest.text || "（这段时间没有可整理的消息）"}`);
    }
    if (name === "wechat_todo") {
      const target = resolveTodoTarget(cfg.workdir, args.file, args.date);
      if (typeof target === "string") {
        return `失败：${target}`;
      }
      if (args.action === "save") {
        const content = typeof args.content === "string" ? args.content : "";
        if (!content.trim()) {
          return "失败：content 为空";
        }
        return writeTodo(target, content);
      }
      return clip(readTodo(target));
    }
    return `工具不可用：${name}`;
  }

  private async run(cliPath: string, argv: string[]): Promise<string> {
    const result = await runWechatCli(cliPath, argv, undefined, this.pathEnv);
    if (!result.ok) {
      const detail = (result.stderr || result.stdout).trim();
      return `失败：${detail || "wechat-cli 无法执行，检查路径与解密密钥"}`;
    }
    return clip(result.stdout.trim() || "（没有输出）");
  }
}
