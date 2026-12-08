import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WechatTodoFileKind } from "@hoshi/shared";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isTodoKind(value: unknown): value is WechatTodoFileKind {
  return value === "today" || value === "all" || value === "journal";
}

export interface TodoTarget {
  kind: WechatTodoFileKind;
  date: string;
  path: string;
  label: string;
}

export function resolveTodoTarget(
  workdir: string,
  kind: unknown,
  date: unknown
): TodoTarget | string {
  if (!isTodoKind(kind)) {
    return "待办文件无效：file 只能是 today / all / journal";
  }
  const ymd = typeof date === "string" ? date.trim() : "";
  if (kind === "journal") {
    if (!DATE_PATTERN.test(ymd)) {
      return "日期纪要需要 YYYY-MM-DD 的 date";
    }
    return { kind, date: ymd, path: join(workdir, "日期纪要", `${ymd}.md`), label: `日期纪要/${ymd}.md` };
  }
  if (kind === "today") {
    return { kind, date: ymd, path: join(workdir, "今日待办.md"), label: "今日待办.md" };
  }
  return { kind, date: ymd, path: join(workdir, "待办总表.md"), label: "待办总表.md" };
}

export function readTodo(target: TodoTarget): string {
  try {
    return readFileSync(target.path, "utf8");
  } catch {
    return `（${target.label} 还不存在）`;
  }
}

export function writeTodo(target: TodoTarget, content: string): string {
  mkdirSync(dirname(target.path), { recursive: true });
  writeFileSync(target.path, content.endsWith("\n") ? content : `${content}\n`);
  return `已写入 ${target.label}（${target.path}）`;
}
