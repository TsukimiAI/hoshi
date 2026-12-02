import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, chmodSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";

const KWS_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01.tar.bz2";
const VAD_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad_v4.onnx";

const KWS_TAR_BYTES = 32_654_866;
const VAD_BYTES = 1_807_522;
const TOTAL_BYTES = KWS_TAR_BYTES + VAD_BYTES;

interface ModelFile {
  /** 归档里的原始文件名；`null` 表示单独下载。 */
  from: string | null;
  to: string;
  bytes: number;
  sha256: string;
}

const MODEL_FILES: ModelFile[] = [
  {
    from: "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    to: "encoder.onnx",
    bytes: 4_777_666,
    sha256: "dd784973fc9d2fabb3b800d6dcd20fc3b0ca84f8e2415afe54b032878e447f4d"
  },
  {
    from: "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    to: "decoder.onnx",
    bytes: 181_069,
    sha256: "ed83454004d5bd16d831eaf00adcd181ed7734886aab6ef440f3ffa5aa3cfe3b"
  },
  {
    from: "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
    to: "joiner.onnx",
    bytes: 65_242,
    sha256: "f79760052b87239e325f0567c752ad3130b30d92effb847d4307743c20c59a24"
  },
  {
    from: "tokens.txt",
    to: "tokens.txt",
    bytes: 1_627,
    sha256: "72316508d9119696145abc6f1f8cdc46287535c34e5ce7e595f845cb1499cf2e"
  },
  {
    from: null,
    to: "silero_vad.onnx",
    bytes: VAD_BYTES,
    sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28"
  }
];

let downloading = false;
let progress = { loaded: 0, total: 0 };
const verified = new Map<string, true>();

export function wakeModelsDir(): string {
  return join(app.getPath("userData"), "wake-models");
}

export function wakeModelPath(name: string): string {
  return join(wakeModelsDir(), name);
}

export function isDownloadingWakeModels(): boolean {
  return downloading;
}

export function wakeProgress(): { loaded: number; total: number } {
  return progress;
}

async function sha256File(path: string): Promise<string> {
  const buf = await readFile(path);
  return createHash("sha256").update(buf).digest("hex");
}

function isPlainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

async function fileMatches(file: ModelFile): Promise<boolean> {
  const path = wakeModelPath(file.to);
  if (!isPlainFile(path)) {
    return false;
  }
  if (statSync(path).size !== file.bytes) {
    return false;
  }
  if (verified.has(path)) {
    return true;
  }
  const hash = await sha256File(path);
  if (hash !== file.sha256) {
    return false;
  }
  verified.set(path, true);
  return true;
}

/**
 * 每次启动 worker 前调用。已校验过的路径按绝对路径缓存，避免重复算 6.9MB 哈希。
 */
export async function verifyWakeModels(): Promise<{ ready: boolean; missing: string[] }> {
  const missing: string[] = [];
  for (const file of MODEL_FILES) {
    if (!(await fileMatches(file))) {
      missing.push(file.to);
    }
  }
  return { ready: missing.length === 0, missing };
}

export async function wakeModelsState(): Promise<{ ready: boolean; partialBytes: number; downloading: boolean; loaded: number; total: number }> {
  const { ready } = await verifyWakeModels();
  const dir = wakeModelsDir();
  const tarPart = isPlainFile(join(dir, "kws.tar.bz2.part")) ? statSync(join(dir, "kws.tar.bz2.part")).size : 0;
  const vadPart = isPlainFile(join(dir, "silero_vad.onnx.part")) ? statSync(join(dir, "silero_vad.onnx.part")).size : 0;
  return {
    ready,
    partialBytes: tarPart + vadPart,
    downloading,
    loaded: progress.loaded,
    total: progress.total || TOTAL_BYTES
  };
}

async function downloadTo(
  url: string,
  dest: string,
  expectedBytes: number,
  signal: AbortSignal | undefined,
  onLoaded: (partBytes: number, delta: number) => void
): Promise<void> {
  const part = `${dest}.part`;
  let offset = isPlainFile(part) ? statSync(part).size : 0;
  if (offset > expectedBytes) {
    rmSync(part, { force: true });
    offset = 0;
  }
  if (offset === expectedBytes && expectedBytes > 0) {
    rmSync(dest, { force: true });
    renameSync(part, dest);
    return;
  }
  const headers: Record<string, string> = offset > 0 ? { Range: `bytes=${offset}-` } : {};
  const res = await fetch(url, { headers, redirect: "follow", signal });
  if (res.status === 416 && offset > 0) {
    await res.body?.cancel();
    rmSync(part, { force: true });
    await downloadTo(url, dest, expectedBytes, signal, onLoaded);
    return;
  }
  if (!res.ok || !res.body) {
    throw new Error(`下载失败 HTTP ${res.status}`);
  }
  // 服务端不认 Range：退回整段重下。
  const appending = res.status === 206 && offset > 0;
  if (res.status === 200 && offset > 0) {
    rmSync(part, { force: true });
    offset = 0;
  }
  const out = createWriteStream(part, { flags: appending ? "a" : "w" });
  let written = offset;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (signal?.aborted) {
        throw new DOMException("aborted", "AbortError");
      }
      const buf = Buffer.from(value);
      if (!out.write(buf)) {
        await new Promise<void>((ok) => out.once("drain", () => ok()));
      }
      written += buf.length;
      onLoaded(written, buf.length);
    }
    await new Promise<void>((ok, fail) => out.end((error?: Error | null) => (error ? fail(error) : ok())));
  } catch (error) {
    out.destroy();
    // 中途失败保留 .part，下次接着下；只有校验不过才整段重来。
    throw error;
  }
  if (expectedBytes > 0 && statSync(part).size !== expectedBytes) {
    rmSync(part, { force: true });
    throw new Error("下载不完整，请重试");
  }
  rmSync(dest, { force: true });
  renameSync(part, dest);
}

function findFile(root: string, name: string): string | null {
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) {
      continue;
    }
    const found = join(dir, name);
    if (isPlainFile(found)) {
      return found;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        stack.push(join(dir, entry.name));
      }
    }
  }
  return null;
}

async function extractTar(tar: string, target: string, signal: AbortSignal | undefined): Promise<void> {
  await new Promise<void>((ok, fail) => {
    const child = spawn("tar", ["-xjf", tar, "-C", target]);
    const onAbort = (): void => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      fail(error);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        fail(new DOMException("aborted", "AbortError"));
        return;
      }
      if (code === 0) {
        ok();
      } else {
        fail(new Error(`解包失败（tar ${code ?? "?"}）`));
      }
    });
  });
}

function placeVerified(source: string, file: ModelFile): void {
  const dest = wakeModelPath(file.to);
  rmSync(dest, { force: true });
  renameSync(source, dest);
  chmodSync(dest, 0o600);
}

export async function downloadWakeModels(
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ skipped: boolean }> {
  const existing = await verifyWakeModels();
  if (existing.ready) {
    return { skipped: true };
  }
  const dir = wakeModelsDir();
  mkdirSync(dir, { recursive: true });
  downloading = true;
  progress = { loaded: 0, total: TOTAL_BYTES };
  const report = (loaded: number): void => {
    progress = { loaded, total: TOTAL_BYTES };
    onProgress?.(loaded, TOTAL_BYTES);
  };
  report(0);

  const tar = join(dir, "kws.tar.bz2");
  const vadPartPath = `${wakeModelPath("silero_vad.onnx")}.part`;
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}`);
  const resumeBytes = (): number =>
    (isPlainFile(`${tar}.part`) ? statSync(`${tar}.part`).size : 0) +
    (isPlainFile(vadPartPath) ? statSync(vadPartPath).size : 0);
  report(resumeBytes());
  try {
    if (!isPlainFile(tar) || statSync(tar).size !== KWS_TAR_BYTES) {
      rmSync(tar, { force: true });
      await downloadTo(KWS_URL, tar, KWS_TAR_BYTES, signal, (written) => report(written));
    } else {
      report(KWS_TAR_BYTES);
    }

    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    await extractTar(tar, tmp, signal);

    for (const file of MODEL_FILES) {
      if (file.from === null) {
        continue;
      }
      if (await fileMatches(file)) {
        continue;
      }
      const source = findFile(tmp, file.from);
      if (!source) {
        throw new Error(`模型包缺少 ${file.from}`);
      }
      placeVerified(source, file);
    }

    const vadPath = wakeModelPath("silero_vad.onnx");
    const vadFile = MODEL_FILES.find((file) => file.from === null);
    if (!vadFile) {
      throw new Error("缺少 VAD 白名单");
    }
    if (!(await fileMatches(vadFile))) {
      rmSync(vadPath, { force: true });
      await downloadTo(VAD_URL, vadPath, VAD_BYTES, signal, (written) => {
        report(KWS_TAR_BYTES + written);
      });
      chmodSync(vadPath, 0o600);
    }

    const result = await verifyWakeModels();
    if (!result.ready) {
      throw new Error(`模型校验失败：${result.missing.join("、")}`);
    }
    rmSync(tar, { force: true });
    rmSync(`${tar}.part`, { force: true });
    return { skipped: false };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    downloading = false;
    progress = { loaded: 0, total: 0 };
  }
}

export function deleteWakeModels(): number {
  const dir = wakeModelsDir();
  if (!existsSync(dir)) {
    return 0;
  }
  let removed = 0;
  for (const name of [
    ...MODEL_FILES.map((file) => file.to),
    ...MODEL_FILES.map((file) => `${file.to}.part`),
    "kws.tar.bz2",
    "kws.tar.bz2.part"
  ]) {
    const path = join(dir, name);
    if (isPlainFile(path)) {
      rmSync(path, { force: true });
      removed += 1;
    }
  }
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".tmp-")) {
      rmSync(join(dir, entry), { recursive: true, force: true });
    }
  }
  verified.clear();
  return removed;
}

export function modelDirForWorker(): string {
  return wakeModelsDir();
}
