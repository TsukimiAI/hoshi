import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CharacterStore } from "./characters";

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hoshi-char-"));
  created.push(dir);
  return dir;
}

const personaPath = resolve(__dirname, "../../../../personas/default/persona.json");

function emptyAppearance() {
  return {
    avatar: "sprite" as const,
    live2dDir: "",
    live2dLibrary: [] as string[],
    live2dMode: "auto" as const,
    avatarScale: 1,
    live2dAppearance: {},
    live2dFraming: "auto" as const,
    live2dAuto: {},
    wallpaper: false
  };
}

function emptyVoice() {
  return {
    ttsBackend: "",
    ttsModel: "",
    ttsVoice: "",
    gsvRefAudioPath: "",
    gsvEmotionRefAudio: "",
    gsvPromptText: "",
    gsvPromptLang: "",
    gsvGptWeights: "",
    gsvSovitsWeights: ""
  };
}

function makeStore(root: string, dataOps?: ConstructorParameters<typeof CharacterStore>[0]["dataOps"]) {
  return new CharacterStore({ userDataDir: root, builtinPersonaPath: personaPath, dataOps });
}

afterEach(() => {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("CharacterStore", () => {
  it("生成内置星奈，名称固定", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const builtin = store.active();
    expect(builtin.id).toBe("hoshina");
    expect(builtin.name).toBe("星奈");
    expect(builtin.builtin).toBe(true);
    expect(store.update("hoshina", { name: "别人的名字", prompt: "改我" }).name).toBe("星奈");
  });

  it("旧 live2dDir 挂进星奈槽，其余目录生成待配置角色并去重", () => {
    const root = tempDir();
    const extra = join(root, "extra-model");
    mkdirSync(extra, { recursive: true });
    writeFileSync(
      join(extra, "m.model3.json"),
      JSON.stringify({ FileReferences: { Moc: "m.moc3", Textures: ["t.png"] } })
    );
    const appearance = emptyAppearance();
    appearance.live2dLibrary = [extra, extra];
    const store = makeStore(root);
    store.ensureInitial(appearance, emptyVoice());
    const list = store.list();
    expect(list).toHaveLength(2);
    const custom = list.find((item) => !item.builtin);
    expect(custom?.configured).toBe(false);
    expect(custom?.assets.live2d?.dir).toBe(resolve(extra));
  });

  it("立绘导入缺 normal 拒绝，重复导入复用同一 pack", () => {
    const root = tempDir();
    const src = join(root, "sprites");
    mkdirSync(src, { recursive: true });
    const store = makeStore(root);
    expect(() => store.importSpritePack(src)).toThrow();
    writeFileSync(join(src, "normal.png"), "normal");
    writeFileSync(join(src, "happy.png"), "happy");
    writeFileSync(join(src, "unknown.png"), "x");
    const first = store.importSpritePack(src);
    const second = store.importSpritePack(src);
    expect(first.packId).toBe(second.packId);
    expect(first.missing).not.toContain("normal");
    expect(first.ignored).toContain("unknown.png");
  });

  it("同资产不能挂两个角色的判定依赖 findBySprite/findByLive2d", () => {
    const root = tempDir();
    const src = join(root, "sprites");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "normal.png"), "normal");
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const { packId } = store.importSpritePack(src);
    const copy = store.duplicate("hoshina");
    store.update(copy.id, { assets: { sprite: { kind: "pack", id: packId }, live2d: null } });
    expect(store.findBySprite(packId)?.id).toBe(copy.id);
    store.update(copy.id, { assets: { sprite: null, live2d: null } });
    expect(store.findBySprite(packId)).toBeNull();
  });

  it("只有 normal/happy 的立绘按就近映射，不借用星奈的脸", () => {
    const root = tempDir();
    const src = join(root, "sprites");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "normal.png"), "normal");
    writeFileSync(join(src, "happy.png"), "happy");
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const { packId } = store.importSpritePack(src);
    const profile = store.create("小星");
    const withSprite = store.update(profile.id, {
      assets: { sprite: { kind: "pack", id: packId }, live2d: null },
      defaultEmotion: "expect",
      thinkingEmotion: "shock"
    });
    expect(store.availableEmotions(withSprite)).toEqual(["normal", "happy"]);
    const persona = store.toPersona(withSprite);
    expect(persona.defaultEmotion).toBe("happy");
    expect(persona.thinkingEmotion).toBe("normal");
    expect(persona.sprites["very-happy"]).toBe(persona.sprites.happy);
    expect(persona.sprites.sad).toBe(persona.sprites.normal);
    expect(persona.sprites.angry).toBe(persona.sprites.normal);
  });

  it("空提示词用中性默认人设，不继承星奈", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const profile = store.create("洋装少女");
    const persona = store.toPersona(profile);
    expect(persona.systemPrompt).toContain("洋装少女");
    expect(persona.systemPrompt).toContain("老师");
    expect(persona.systemPrompt).not.toContain("星奈");
    expect(persona.systemPrompt).not.toContain("青梅竹马");
  });

  it("create 生成未配置自建角色，重名自动加后缀", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const a = store.create("小星");
    const b = store.create("小星");
    expect(a.builtin).toBe(false);
    expect(a.configured).toBe(false);
    expect(a.id).not.toBe(b.id);
    expect(a.name).toBe("小星");
    expect(store.list()).toHaveLength(3);
  });

  it("复制不复制会话，删除级联回调并回退星奈", async () => {
    const root = tempDir();
    const removed: string[] = [];
    const store = makeStore(root, {
      stats: async () => ({ sessions: 2, memories: 3 }),
      remove: async (id) => {
        removed.push(id);
        return { sessions: 2, memories: 3 };
      }
    });
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const copy = store.duplicate("hoshina");
    store.setActive(copy.id);
    expect(store.activeId()).toBe(copy.id);
    expect(await store.stats(copy.id)).toEqual({ sessions: 2, memories: 3 });
    await store.remove(copy.id);
    expect(removed).toEqual([copy.id]);
    expect(store.activeId()).toBe("hoshina");
    expect(store.read(copy.id)).toBeNull();
  });

  it("syncAppearance 只暴露本角色 key", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const profile = store.update("hoshina", {
      avatar: "sprite",
      avatarScale: 1.2,
      live2dMode: "emotion",
      live2dFraming: "half"
    });
    const synced = store.syncAppearance(profile);
    expect(synced.avatar).toBe("sprite");
    expect(synced.avatarScale).toBe(1.2);
    expect(synced.live2dMode).toBe("emotion");
    expect(synced.live2dFraming).toBe("half");
    expect(synced.live2dDir).toBe("");
  });

  it("自建角色提示词支持占位符，非法唤醒词拒绝", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const copy = store.duplicate("hoshina");
    const updated = store.update(copy.id, {
      userTitle: "哥哥",
      prompt: "叫我 {user}，你是 {char}",
      wakeKeyword: "小星"
    });
    const persona = store.toPersona(updated);
    expect(persona.systemPrompt).toBe("叫我 哥哥，你是 星奈 副本");
    expect(persona.userTitle).toBe("哥哥");
    expect(() => store.update(copy.id, { wakeKeyword: "hi" })).toThrow();
  });

  it("导入导出保留人设但不带内置标记", () => {
    const root = tempDir();
    const store = makeStore(root);
    store.ensureInitial(emptyAppearance(), emptyVoice());
    const copy = store.duplicate("hoshina");
    store.update(copy.id, { userTitle: "哥哥", name: "小助手" });
    const file = join(root, "export.json");
    store.exportTo(copy.id, file);
    const imported = store.importFrom(file);
    expect(imported.id).not.toBe(copy.id);
    expect(imported.builtin).toBe(false);
    expect(imported.configured).toBe(false);
    expect(imported.userTitle).toBe("哥哥");
  });
});
