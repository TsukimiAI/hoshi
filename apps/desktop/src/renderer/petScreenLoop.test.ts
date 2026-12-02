import { describe, expect, it } from "vitest";
import "./petScreenLoop";

const { planPetScreenTick, petScreenBadge, commitPetScreenUpload, notePetScreenSpoken, isPetScreenFailureText } = (
  globalThis as unknown as {
    hoshiPetScreen: {
      planPetScreenTick: (input: {
        enabled: boolean;
        shot: { ok: boolean; reason?: "denied" | "restricted" | "no-source" | "failed"; hash?: string };
        sessionId: string;
        now: number;
        lastSpokenAt: number;
        cooldownMs: number;
        busy: {
          live: boolean;
          holding: boolean;
          draft: boolean;
          generating: boolean;
          typing: boolean;
          speaking: boolean;
          glancing: boolean;
        };
      }) => { upload: boolean; glance: boolean; status: string | null };
      petScreenBadge: (
        enabled: boolean,
        shot?: { ok: boolean; reason?: "denied" | "restricted" | "no-source" | "failed" }
      ) => { text: string; title: string; tone: "watching" | "warning" } | null;
      commitPetScreenUpload: (
        prev: { sessionId: string; hash: string },
        uploaded: { ok: boolean; sessionId: string; hash: string }
      ) => { sessionId: string; hash: string };
      notePetScreenSpoken: (prevAt: number, spoke: boolean, now: number) => number;
      isPetScreenFailureText: (text: string) => boolean;
    };
  }
).hoshiPetScreen;

const idle = {
  live: false,
  holding: false,
  draft: false,
  generating: false,
  typing: false,
  speaking: false,
  glancing: false
};

function tick(
  patch: Partial<{
    enabled: boolean;
    shot: { ok: boolean; reason?: "denied" | "restricted" | "no-source" | "failed"; hash?: string };
    sessionId: string;
    now: number;
    lastSpokenAt: number;
    cooldownMs: number;
    busy: typeof idle;
  }>
) {
  return planPetScreenTick({
    enabled: patch.enabled ?? true,
    shot: patch.shot ?? { ok: true, hash: "bbbbbbbbbbbbbbbb" },
    sessionId: patch.sessionId ?? "s",
    now: patch.now ?? 100_000,
    lastSpokenAt: patch.lastSpokenAt ?? 0,
    cooldownMs: patch.cooldownMs ?? 60_000,
    busy: patch.busy ?? idle
  });
}

describe("petScreenBadge", () => {
  it("关闭时不显示", () => {
    expect(petScreenBadge(false)).toBeNull();
  });

  it("开启后即使还没截到图也标明在查看", () => {
    expect(petScreenBadge(true)).toEqual({ text: "看着桌面", title: "正在看着桌面", tone: "watching" });
    expect(petScreenBadge(true, { ok: true, hash: "aaaaaaaaaaaaaaaa" })?.tone).toBe("watching");
  });

  it("截图失败时标红并给出原因，不假装在看", () => {
    expect(petScreenBadge(true, { ok: false, reason: "denied" })).toEqual({
      text: "未在看桌面",
      title: "需要允许录屏，才能看着桌面",
      tone: "warning"
    });
    expect(petScreenBadge(true, { ok: false, reason: "no-source" })?.title).toBe(
      "没有找到屏幕，若刚允许录屏请重启 Hoshi"
    );
    expect(petScreenBadge(true, { ok: false })?.title).toBe("看桌面失败");
  });
});

describe("planPetScreenTick", () => {
  it("开关关着什么都不做", () => {
    expect(tick({ enabled: false })).toEqual({ upload: false, glance: false, status: null });
  });

  it("截图失败不上传，也不替换已记住的哈希", () => {
    const prev = { sessionId: "s", hash: "aaaaaaaaaaaaaaaa" };
    const plan = tick({ shot: { ok: false, reason: "denied" } });
    expect(plan.upload).toBe(false);
    expect(plan.glance).toBe(false);
    expect(plan.status).toBe("需要允许录屏，才能看着桌面");
    expect(commitPetScreenUpload(prev, { ok: false, sessionId: "s", hash: "bbbbbbbbbbbbbbbb" })).toEqual(prev);
    expect(isPetScreenFailureText(plan.status ?? "")).toBe(true);
  });

  it("画面没变也上报：服务端靠这次上报续期帧", () => {
    expect(tick({ shot: { ok: true, hash: "aaaaaaaaaaaaaaaa" } })).toEqual({
      upload: true,
      glance: true,
      status: "正在看着桌面"
    });
  });

  it("画面没变但空闲被占用时仍然只上传", () => {
    const plan = tick({ shot: { ok: true, hash: "aaaaaaaaaaaaaaaa" }, busy: { ...idle, draft: true } });
    expect(plan.upload).toBe(true);
    expect(plan.glance).toBe(false);
  });

  it("空闲被占用时只上传", () => {
    const plan = tick({ busy: { ...idle, draft: true } });
    expect(plan.upload).toBe(true);
    expect(plan.glance).toBe(false);
  });

  it("glance 还没结束时仍上传", () => {
    const plan = tick({ busy: { ...idle, glancing: true } });
    expect(plan.upload).toBe(true);
    expect(plan.glance).toBe(false);
  });

  it("冷却内只上传", () => {
    const plan = tick({ lastSpokenAt: 50_000, now: 100_000, cooldownMs: 60_000 });
    expect(plan.upload).toBe(true);
    expect(plan.glance).toBe(false);
  });

  it("空闲且过了冷却才 glance", () => {
    const plan = tick({ lastSpokenAt: 40_000, now: 100_000, cooldownMs: 60_000 });
    expect(plan).toEqual({ upload: true, glance: true, status: "正在看着桌面" });
    expect(notePetScreenSpoken(40_000, false, 100_000)).toBe(40_000);
    expect(notePetScreenSpoken(40_000, true, 100_000)).toBe(100_000);
  });
});
