import { describe, expect, it } from "vitest";
import "./live2dPose";

const lib = (
  globalThis as unknown as {
    hoshiLive2dPose: {
      parsePoseJson: typeof parsePoseJson;
      createPoseController: typeof createPoseController;
    };
  }
).hoshiLive2dPose;

function mockCore(initial: Record<string, number>) {
  const ids = Object.keys(initial);
  const external = ids.map((id) => initial[id]!);
  const values = [...external];
  return {
    ids,
    external,
    values,
    /** 模拟帧末 loadParameters：下一帧读到的是 motion 写入的值 */
    restore(): void {
      for (let i = 0; i < values.length; i += 1) {
        values[i] = external[i]!;
      }
    },
    set(id: string, value: number): void {
      const index = ids.indexOf(id);
      external[index] = value;
    },
    get(id: string): number {
      return values[ids.indexOf(id)];
    },
    getPartIndex(id: string): number {
      return ids.indexOf(id);
    },
    getPartOpacityByIndex(index: number): number {
      return values[index] ?? 0;
    },
    setPartOpacityByIndex(index: number, opacity: number): void {
      values[index] = opacity;
    }
  };
}

describe("parsePoseJson", () => {
  it("reads grouped and flat layouts", () => {
    const grouped = lib.parsePoseJson({
      FadeInTime: 0.25,
      Groups: [
        [{ Id: "A", Link: [{ Id: "A_LINK" }] }, { Id: "B", Link: [] }],
        [{ Id: "C" }]
      ]
    });
    expect(grouped?.fade).toBe(0.25);
    expect(grouped?.groups[0]?.map((part) => part.id)).toEqual(["A", "B"]);
    expect(grouped?.groups[0]?.[0]?.link).toEqual(["A_LINK"]);

    const flat = lib.parsePoseJson({ Groups: [{ Id: "A" }, { Id: "B" }] });
    expect(flat?.groups[0]?.map((part) => part.id)).toEqual(["A", "B"]);
  });

  it("rejects empty input", () => {
    expect(lib.parsePoseJson(null)).toBeNull();
    expect(lib.parsePoseJson({ Groups: [] })).toBeNull();
  });
});

describe("createPoseController", () => {
  it("hides the parts that are not active", () => {
    const core = mockCore({ A: 1, B: 1, A_LINK: 1, B_LINK: 1 });
    const pose = lib.createPoseController(
      [[{ id: "A", link: ["A_LINK"] }, { id: "B", link: ["B_LINK"] }]],
      0.5
    );
    for (let i = 0; i < 10; i += 1) {
      core.restore();
      pose.update(core, 0.1);
    }
    expect(core.get("A")).toBe(1);
    expect(core.get("A_LINK")).toBe(1);
    expect(core.get("B")).toBe(0);
    expect(core.get("B_LINK")).toBe(0);
  });

  it("switches when a hidden part becomes visible", () => {
    const core = mockCore({ A: 1, B: 0 });
    const pose = lib.createPoseController([[{ id: "A", link: [] }, { id: "B", link: [] }]], 0.5);
    core.restore();
    pose.update(core, 0.1);
    core.set("A", 0);
    core.set("B", 1);
    for (let i = 0; i < 10; i += 1) {
      core.restore();
      pose.update(core, 0.1);
    }
    expect(core.get("B")).toBe(1);
    expect(core.get("A")).toBe(0);
  });
});
