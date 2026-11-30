interface AvatarBindings {
  emotions: Record<string, string>;
  motions: Record<string, string>;
  idleGroup: string;
  tapGroup: string;
}

interface AvatarManifest {
  id: string;
  modelUrl: string;
  mode: "emotion" | "vts";
  expressions: Record<string, string>;
  bindings: AvatarBindings;
  toggleIds?: string[];
  lipSyncIds: string[];
}

interface AvatarManifestResult {
  ok: boolean;
  manifest?: AvatarManifest;
  error?: string;
}

let avatarSeq = 0;
let avatarLoader: (() => Promise<AvatarManifestResult>) | null = null;

function mountPetAvatar(options: {
  anchor: HTMLElement;
  img: HTMLImageElement;
  status: HTMLElement;
  loadManifest: () => Promise<AvatarManifestResult>;
}): void {
  avatarLoader = options.loadManifest;
  stageMount(options.anchor, options.img, options.status);
}

async function applyPetAvatar(kind: "sprite" | "live2d"): Promise<void> {
  const seq = ++avatarSeq;
  if (kind !== "live2d") {
    stageSetState("idle");
    stageSetSprite();
    return;
  }
  if (!avatarLoader) {
    stageFail("缺少 Live2D 配置");
    return;
  }
  const result = await avatarLoader();
  if (seq !== avatarSeq) {
    return;
  }
  if (!result.ok || !result.manifest) {
    stageFail(result.error || "Live2D 加载失败");
    return;
  }
  stageSetModel(result.manifest);
}

function petAvatarApply(kind: "sprite" | "live2d"): Promise<void> {
  return applyPetAvatar(kind);
}

function petAvatarLive(): boolean {
  return stageLive();
}

function petAvatarEmotion(emotion: string): void {
  stageSetEmotion(emotion);
}

function petAvatarState(state: Live2dDriverState): void {
  stageSetState(state);
}

function petAvatarAttention(): void {
  stageAttention();
}

function petAvatarTap(): void {
  stageTap();
}

function petAvatarLook(x: number, y: number): void {
  stageLook(x, y);
}

function petAvatarHit(x: number, y: number): boolean {
  return stageHit(x, y);
}

function petAvatarRegionHit(x: number, y: number): boolean {
  return stageRegionHit(x, y);
}

function petAvatarFeedPcm(samples: Float32Array, sampleRate: number, startEpochMs: number): void {
  stageFeedPcm(samples, sampleRate, startEpochMs);
}

function petAvatarMouthStop(): void {
  stageMouthStop();
}
