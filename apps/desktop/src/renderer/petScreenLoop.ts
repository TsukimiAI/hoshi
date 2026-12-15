interface PetScreenTickShot {
  ok: boolean;
  reason?: "denied" | "restricted" | "no-source" | "failed" | "skipped";
  hash?: string;
}

interface PetScreenBusy {
  live: boolean;
  holding: boolean;
  draft: boolean;
  generating: boolean;
  typing: boolean;
  speaking: boolean;
  glancing: boolean;
}

interface PetScreenTickInput {
  enabled: boolean;
  shot: PetScreenTickShot;
  sessionId: string;
  now: number;
  lastSpokenAt: number;
  cooldownMs: number;
  busy: PetScreenBusy;
}

interface PetScreenTickPlan {
  upload: boolean;
  glance: boolean;
  status: string | null;
}

interface PetScreenMemory {
  sessionId: string;
  hash: string;
}

const PET_SCREEN_WATCHING = "正在看着桌面";

const PET_SCREEN_FAILURE = {
  permission: "需要允许录屏，才能看着桌面",
  missing: "没有找到屏幕，若刚允许录屏请重启 Hoshi",
  failed: "看桌面失败"
} as const;

function petScreenFailureText(reason: "denied" | "restricted" | "no-source" | "failed"): string {
  if (reason === "denied" || reason === "restricted") {
    return PET_SCREEN_FAILURE.permission;
  }
  if (reason === "no-source") {
    return PET_SCREEN_FAILURE.missing;
  }
  return PET_SCREEN_FAILURE.failed;
}

function isPetScreenFailureText(text: string): boolean {
  return (
    text === PET_SCREEN_FAILURE.permission ||
    text === PET_SCREEN_FAILURE.missing ||
    text === PET_SCREEN_FAILURE.failed
  );
}

function petScreenGlanceBlocked(input: Pick<PetScreenTickInput, "now" | "lastSpokenAt" | "cooldownMs" | "busy">): boolean {
  if (
    input.busy.live ||
    input.busy.holding ||
    input.busy.draft ||
    input.busy.generating ||
    input.busy.typing ||
    input.busy.speaking ||
    input.busy.glancing
  ) {
    return true;
  }
  return input.lastSpokenAt > 0 && input.now - input.lastSpokenAt < input.cooldownMs;
}

function planPetScreenTick(input: PetScreenTickInput): PetScreenTickPlan {
  if (!input.enabled) {
    return { upload: false, glance: false, status: null };
  }
  if (!input.shot.ok) {
    if (input.shot.reason === "skipped") {
      return { upload: false, glance: false, status: null };
    }
    return {
      upload: false,
      glance: false,
      status: petScreenFailureText(input.shot.reason ?? "failed")
    };
  }
  // 画面没变也要上报：服务端对同哈希只刷新帧时间，不上报静态桌面就会过期。
  return {
    upload: true,
    glance: !petScreenGlanceBlocked(input),
    status: PET_SCREEN_WATCHING
  };
}

/** 常驻标识：只要开关开着就必须能看见，出错时显示原因而不是假装在看。 */
interface PetScreenBadge {
  text: string;
  /** 悬停时给出完整说明，标本身只放得下短句。 */
  title: string;
  tone: "watching" | "warning";
}

const PET_SCREEN_BADGE_LABEL = "看着桌面";

function petScreenBadge(
  enabled: boolean,
  shot?: { ok: boolean; reason?: "denied" | "restricted" | "no-source" | "failed" | "skipped" }
): PetScreenBadge | null {
  if (!enabled) {
    return null;
  }
  if (shot && !shot.ok && shot.reason !== "skipped") {
    const detail = petScreenFailureText(shot.reason ?? "failed");
    return { text: "未在看桌面", title: detail, tone: "warning" };
  }
  return { text: PET_SCREEN_BADGE_LABEL, title: PET_SCREEN_WATCHING, tone: "watching" };
}

function commitPetScreenUpload(
  prev: PetScreenMemory,
  uploaded: { ok: boolean; sessionId: string; hash: string }
): PetScreenMemory {
  if (!uploaded.ok) {
    return prev;
  }
  return { sessionId: uploaded.sessionId, hash: uploaded.hash };
}

function notePetScreenSpoken(prevAt: number, spoke: boolean, now: number): number {
  return spoke ? now : prevAt;
}

(globalThis as unknown as {
  hoshiPetScreen: {
    planPetScreenTick: typeof planPetScreenTick;
    petScreenBadge: typeof petScreenBadge;
    commitPetScreenUpload: typeof commitPetScreenUpload;
    notePetScreenSpoken: typeof notePetScreenSpoken;
    isPetScreenFailureText: typeof isPetScreenFailureText;
  };
}).hoshiPetScreen = {
  planPetScreenTick,
  petScreenBadge,
  commitPetScreenUpload,
  notePetScreenSpoken,
  isPetScreenFailureText
};
