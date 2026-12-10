import { describe, expect, it } from "vitest";
import type { WechatTodoItem } from "@hoshi/shared";
import { unstoredTodos } from "./wechatTodoSync";

function todo(patch: Partial<WechatTodoItem> & Pick<WechatTodoItem, "title">): WechatTodoItem {
  return {
    id: patch.title,
    due: "",
    priority: "normal",
    chat: "",
    source: "",
    done: false,
    ...patch
  };
}

describe("unstoredTodos", () => {
  it("已划掉的同一条不再提醒", () => {
    const stored = [todo({ title: "扫码报名百万英才汇南粤招聘会", priority: "high", done: true, chat: "招聘群" })];
    const incoming = [todo({ title: "扫码报名百万英才汇南粤招聘会", priority: "high", chat: "招聘群" })];
    expect(unstoredTodos(incoming, stored)).toEqual([]);
  });

  it("还开着的旧待办不再提醒", () => {
    const stored = [todo({ title: "交周报", chat: "工作" })];
    const incoming = [todo({ title: "交周报", chat: "工作" })];
    expect(unstoredTodos(incoming, stored)).toEqual([]);
  });

  it("同一段原文换了标题也不再提醒", () => {
    const stored = [todo({ title: "报名南粤招聘会", source: "扫码报名百万英才汇南粤招聘会，周五截止", done: true })];
    const incoming = [todo({ title: "周五前完成招聘会报名", source: "扫码报名百万英才汇南粤招聘会，周五截止" })];
    expect(unstoredTodos(incoming, stored)).toEqual([]);
  });

  it("只留下这次新记上的", () => {
    const stored = [todo({ title: "扫码报名百万英才汇南粤招聘会", done: true })];
    const incoming = [
      todo({ title: "扫码报名百万英才汇南粤招聘会", priority: "high" }),
      todo({ title: "周五前提交材料", priority: "high", chat: "工作" })
    ];
    expect(unstoredTodos(incoming, stored).map((item) => item.title)).toEqual(["周五前提交材料"]);
  });
});
