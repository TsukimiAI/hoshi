import { describe, expect, it } from "vitest";
import "./turnGate";

const { createTurnGate } = (
  globalThis as unknown as {
    hoshiTurnGate: {
      createTurnGate: () => {
        openTurn: (source: "chat" | "glance") => number;
        isCurrent: (token: number | null | undefined) => boolean;
        cancelCurrent: () => void;
        currentToken: () => number | null;
        currentSource: () => "chat" | "glance" | null;
      };
    };
  }
).hoshiTurnGate;

describe("turnGate", () => {
  it("令牌递增且旧令牌立即失效", () => {
    const gate = createTurnGate();
    const a = gate.openTurn("chat");
    expect(gate.isCurrent(a)).toBe(true);
    const b = gate.openTurn("glance");
    expect(b).toBeGreaterThan(a);
    expect(gate.isCurrent(a)).toBe(false);
    expect(gate.isCurrent(b)).toBe(true);
    expect(gate.currentSource()).toBe("glance");
  });

  it("取消后不接受任何令牌", () => {
    const gate = createTurnGate();
    const a = gate.openTurn("chat");
    gate.cancelCurrent();
    expect(gate.isCurrent(a)).toBe(false);
    expect(gate.currentToken()).toBeNull();
    expect(gate.isCurrent(null)).toBe(false);
    expect(gate.isCurrent(undefined)).toBe(false);
  });
});
