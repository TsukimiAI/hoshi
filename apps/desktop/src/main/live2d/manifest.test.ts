import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLive2dManifest, findModelFile, patchModel3File, resolveLive2dFile, resolveLive2dRequest } from "./manifest";

function writeModel(dir: string, name: string, json: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(json));
}

const modelJson = {
  FileReferences: {
    Moc: "m.moc3",
    Motions: { Idle: [{}], Tap: [{}], Flick: [{}] }
  },
  Groups: [{ Name: "LipSync", Ids: ["PARAM_MOUTH_OPEN_Y"] }]
};

function modelUrlOf(root: string, rel: string): string {
  const token = "@root-" + Buffer.from(resolve(root), "utf8").toString("base64url");
  return `hoshi-media://live2d/${token}/${rel}`;
}

describe("live2d manifest", () => {
  it("有 runtime 时只用 runtime，并扫表情", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "skip.model3.json", modelJson);
    writeModel(join(root, "runtime"), "haru.model3.json", modelJson);
    mkdirSync(join(root, "runtime", "expressions"));
    for (const name of ["Smile", "Blushing", "Angry", "Sad", "Surprised", "Normal", "f01"]) {
      writeFileSync(join(root, "runtime", "expressions", `${name}.exp3.json`), "{}");
    }
    const manifest = buildLive2dManifest(root);
    expect(manifest.id).toBe(resolve(root));
    expect(manifest.modelUrl).toBe(modelUrlOf(root, "runtime/haru.model3.json"));
    expect(manifest.expressions.Smile).toBe("expressions/Smile.exp3.json");
    expect(manifest.bindings.emotions.happy).toBe("Smile");
    expect(manifest.bindings.emotions["very-happy"]).toBe("Smile");
    expect(manifest.bindings.emotions.shy).toBe("Blushing");
    expect(manifest.bindings.emotions.angry).toBe("Angry");
    expect(manifest.bindings.emotions.sad).toBe("Sad");
    expect(manifest.bindings.emotions.shock).toBe("Surprised");
    expect(manifest.bindings.emotions.normal).toBe("Normal");
    expect(manifest.bindings.emotions.expect).toBe("Smile");
    expect(manifest.bindings.emotions.doubt).toBe("Surprised");
    expect(manifest.bindings.motions).toEqual({});
    expect(manifest.bindings.idleGroup).toBe("Idle");
    expect(manifest.bindings.tapGroup).toBe("Tap");
    expect(manifest.lipSyncIds).toEqual(["PARAM_MOUTH_OPEN_Y"]);
    expect(manifest.layers?.face).toContain("Smile");
    expect(manifest.layers?.face).toContain("Normal");
    expect(manifest.layers?.pose).toEqual([]);
    expect(manifest.layers?.appearance).toEqual([]);
    expect(manifest.expressionUrls?.Smile).toBe(
      modelUrlOf(root, "runtime/expressions/Smile.exp3.json")
    );
  });

  it("同一层多份 model3 失败", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", modelJson);
    writeModel(root, "b.model3.json", modelJson);
    expect(() => buildLive2dManifest(root)).toThrow(/多份 model3/);
  });

  it("hoshi.live2d.json 覆盖别名", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", {
      FileReferences: { Motions: { Idle: [{}], Wave: [{}] } }
    });
    mkdirSync(join(root, "expressions"));
    writeFileSync(join(root, "expressions", "Smile.exp3.json"), "{}");
    writeFileSync(
      join(root, "hoshi.live2d.json"),
      JSON.stringify({
        emotions: { sad: "Smile" },
        motions: { happy: "Idle" },
        idleGroup: "Wave",
        tapGroup: "Missing"
      })
    );
    const manifest = buildLive2dManifest(root);
    expect(manifest.bindings.emotions).toEqual({ sad: "Smile" });
    expect(manifest.bindings.motions).toEqual({ happy: "Idle" });
    expect(manifest.bindings.idleGroup).toBe("Wave");
    expect(manifest.bindings.tapGroup).toBe("");
    expect(manifest.suggested.emotions.happy).toBe("Smile");
    expect(manifest.lipSyncIds).toEqual(["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"]);
  });

  it("拒绝跑出模型目录", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeFileSync(join(root, "a.txt"), "x");
    expect(resolveLive2dFile(root, "a.txt")).toBe(join(root, "a.txt"));
    expect(resolveLive2dFile(root, "../a.txt")).toBeNull();
    expect(resolveLive2dFile(root, "nested/../../a.txt")).toBeNull();
  });

  const haruRoot = join(process.cwd(), "example-live2d/haru_ja");
  const hasHaru = existsSync(haruRoot);

  it.skipIf(!hasHaru)("读取仓库里的 haru 样例", () => {
    const root = join(process.cwd(), "example-live2d/haru_ja");
    const manifest = buildLive2dManifest(root);
    expect(manifest.modelUrl).toBe(modelUrlOf(root, "runtime/haru.model3.json"));
    expect(manifest.bindings.idleGroup).toBe("Idle");
    expect(manifest.bindings.tapGroup).toBe("Tap");
    expect(manifest.lipSyncIds).toEqual(["PARAM_MOUTH_OPEN_Y"]);
    expect(manifest.bindings.emotions.happy).toBe("Smile");
    expect(manifest.bindings.motions.happy).toBeUndefined();
    expect(manifest.bindings.motions).not.toHaveProperty("Flick");
    expect(manifest.expressions.Smile).toBe("expressions/Smile.exp3.json");
    const patched = JSON.parse(patchModel3File(findModelFile(root))) as {
      FileReferences: { Expressions: Array<{ Name: string; File: string }> };
    };
    expect(
      patched.FileReferences.Expressions.some(
        (item) => item.Name === "Smile" && item.File === "expressions/Smile.exp3.json"
      )
    ).toBe(true);
  });

  it("按内容判定模式：haru 走表情，空模型走 VTS", () => {
    if (hasHaru) {
    const haru = buildLive2dManifest(haruRoot);
    expect(haru.mode).toBe("emotion");
    expect(haru.capabilities.expressions).toContain("Smile");
    expect(haru.capabilities.motionGroups.map((group) => group.name)).toEqual(
      expect.arrayContaining(["Idle", "Tap"])
    );
    expect(haru.capabilities.motionGroups.find((group) => group.name === "Tap")?.sound).toBe(true);
    expect(haru.capabilities.hasPhysics).toBe(true);
    expect(haru.capabilities.hasPose).toBe(true);
    expect(haru.poseUrl).toContain("haru.pose3.json");
    expect(haru.capabilities.lipSyncIds).toEqual(["PARAM_MOUTH_OPEN_Y"]);
    }

    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", { FileReferences: { Motions: { Idle: [{}] } } });
    const vts = buildLive2dManifest(root);
    expect(vts.mode).toBe("vts");
    expect(vts.capabilities.expressions).toEqual([]);
    expect(vts.capabilities.hasPhysics).toBe(false);
    expect(vts.capabilities.hasPose).toBe(false);
  });

  it("设置可以覆盖判定结果", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", { FileReferences: { Motions: { Idle: [{}] } } });
    expect(buildLive2dManifest(root, "emotion").mode).toBe("emotion");
    if (hasHaru) {
      expect(buildLive2dManifest(haruRoot, "vts").mode).toBe("vts");
    }
  });

  it("VTS 导出（model3 未声明动作与表情）走参数模式", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", {
      FileReferences: { Moc: "a.moc3", Physics: "a.physics3.json" },
      Groups: [{ Name: "LipSync", Ids: [] }]
    });
    mkdirSync(join(root, "motions"));
    writeFileSync(join(root, "motions", "Idle.motion3.json"), "{}");
    mkdirSync(join(root, "exp"));
    writeFileSync(join(root, "exp", "Smile.exp3.json"), "{}");
    const manifest = buildLive2dManifest(root);
    expect(manifest.mode).toBe("vts");
    expect(manifest.capabilities.motionGroups.map((group) => group.name)).toContain("Idle");
    expect(manifest.capabilities.expressions).toContain("Smile");
    expect(manifest.capabilities.lipSyncIds).toEqual(["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"]);
  });

  it.skipIf(!hasHaru)("模型 URL 可还原回登记的目录", () => {
    const root = haruRoot;
    const manifest = buildLive2dManifest(root);
    const url = new URL(manifest.modelUrl);
    const pathname = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    const target = resolveLive2dRequest(pathname, [root, "/tmp/other"]);
    expect(target?.root).toBe(resolve(root));
    expect(target?.rel).toBe("runtime/haru.model3.json");
    expect(resolveLive2dRequest(pathname, ["/tmp/other"])).toBeNull();
    expect(resolveLive2dRequest("runtime/haru.model3.json", [root])).toEqual({
      root,
      rel: "runtime/haru.model3.json"
    });
    expect(resolveLive2dRequest("runtime/haru.model3.json", [])).toBeNull();
  });

  it("表情与动作放在 model3 同目录也能扫到", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", { FileReferences: { Moc: "a.moc3" } });
    writeFileSync(
      join(root, "去水印.exp3.json"),
      JSON.stringify({ Parameters: [{ Id: "fase87", Value: 1, Blend: "Add" }] })
    );
    writeFileSync(join(root, "Scene1.motion3.json"), "{}");
    writeFileSync(join(root, "hoshi.live2d.json"), JSON.stringify({ defaults: { fase87: 1 } }));
    const manifest = buildLive2dManifest(root);
    expect(manifest.expressions["去水印"]).toBe("去水印.exp3.json");
    expect(manifest.capabilities.expressions).toContain("去水印");
    expect(manifest.capabilities.motionGroups.map((group) => group.name)).toContain("Scene1");
    expect(manifest.capabilities.toggleIds).toContain("fase87");
    expect(manifest.defaults.fase87).toBe(1);
    expect(manifest.mode).toBe("vts");
  });

  it("暴露命中区", () => {
    const root = mkdtempSync(join(tmpdir(), "hoshi-l2-"));
    writeModel(root, "a.model3.json", {
      FileReferences: { Motions: { Idle: [{}] } },
      HitAreas: [{ Id: "HitArea", Name: "Head" }, { Id: "HitArea2", Name: "Body" }]
    });
    expect(buildLive2dManifest(root).capabilities.hitAreas).toEqual(["Head", "Body"]);
  });
});
