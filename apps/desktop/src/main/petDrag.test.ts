import { describe, expect, it } from "vitest";
import { notePetDrag, petDragBlocksCapture } from "./petDrag";

describe("petDragBlocksCapture", () => {
  it("拖拽后的短时间内跳过截屏", () => {
    notePetDrag(1_000);
    expect(petDragBlocksCapture(1_500)).toBe(true);
    expect(petDragBlocksCapture(1_800)).toBe(false);
  });
});
