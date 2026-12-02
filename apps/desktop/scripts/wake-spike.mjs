// 任务 5 前置验证：sherpa-onnx 能否在 Electron 主进程与 worker 里加载并实时跑 KWS + VAD。
// 用法：
//   node scripts/wake-spike.mjs --download .local/wake-models
//   node scripts/wake-spike.mjs --models .local/wake-models [--worker]
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const require = createRequire(import.meta.url);

const KWS_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01.tar.bz2";
const VAD_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad_v4.onnx";
const RENAME = {
  "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx": "encoder.onnx",
  "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx": "decoder.onnx",
  "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx": "joiner.onnx",
  "tokens.txt": "tokens.txt"
};

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] && !process.argv[at + 1].startsWith("--")
    ? process.argv[at + 1]
    : fallback;
}

function has(name) {
  return process.argv.includes(`--${name}`);
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`download failed ${res.status} ${url}`);
  }
  const part = `${dest}.part`;
  const out = createWriteStream(part);
  for await (const chunk of res.body) {
    out.write(chunk);
  }
  await new Promise((ok, fail) => out.end((error) => (error ? fail(error) : ok())));
  renameSync(part, dest);
}

async function prepare(dir) {
  mkdirSync(dir, { recursive: true });
  const tar = join(dir, "kws.tar.bz2");
  if (!existsSync(tar)) {
    console.log(`[spike] downloading KWS to ${dir}`);
    await download(KWS_URL, tar);
  }
  const extract = join(dir, "extract");
  const marker = join(extract, "tokens.txt");
  if (!existsSync(marker)) {
    rmSync(extract, { recursive: true, force: true });
    mkdirSync(extract, { recursive: true });
    const tarResult = spawnSync("tar", ["-xjf", tar, "-C", extract], { stdio: "inherit" });
    if (tarResult.status !== 0) {
      throw new Error("tar extract failed");
    }
  }
  for (const [from, to] of Object.entries(RENAME)) {
    const dest = join(dir, to);
    if (existsSync(dest)) {
      continue;
    }
    const source = findFile(extract, from);
    if (!source) {
      throw new Error(`missing ${from} in archive`);
    }
    renameSync(source, dest);
  }
  const vad = join(dir, "silero_vad.onnx");
  if (!existsSync(vad)) {
    console.log(`[spike] downloading VAD to ${dir}`);
    await download(VAD_URL, vad);
  }
  for (const name of ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "silero_vad.onnx"]) {
    const path = join(dir, name);
    if (!existsSync(path)) {
      throw new Error(`missing ${name}`);
    }
    console.log(`[spike] ${name} ${statSync(path).size} bytes`);
  }
  return dir;
}

function findFile(root, name) {
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    const found = join(dir, name);
    if (existsSync(found)) {
      return found;
    }
    for (const entry of require("node:fs").readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        stack.push(join(dir, entry.name));
      }
    }
  }
  return null;
}

function keywordLine(sherpa, modelDirectory, keyword) {
  const { pinyin } = require("pinyin-pro");
  const tokens = new Set(
    require("node:fs")
      .readFileSync(join(modelDirectory, "tokens.txt"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(/\s+/)[0])
  );
  const syllables = pinyin(keyword, { type: "array", toneType: "symbol" });
  const out = [];
  for (const syllable of syllables) {
    const initial = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])/.exec(syllable)?.[0] ?? "";
    for (const token of [initial, syllable.slice(initial.length)].filter(Boolean)) {
      if (!tokens.has(token)) {
        throw new Error(`token ${token} missing in tokens.txt`);
      }
      out.push(token);
    }
  }
  return `${out.join(" ")} @${keyword}`;
}

function silence(frames, samples = 3200) {
  return Array.from({ length: frames }, () => new Float32Array(samples));
}

function bench(sherpa, modelDirectory, keyword, frames) {
  const line = keywordLine(sherpa, modelDirectory, keyword);
  const started = Date.now();
  const kws = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(modelDirectory, "encoder.onnx"),
        decoder: join(modelDirectory, "decoder.onnx"),
        joiner: join(modelDirectory, "joiner.onnx")
      },
      tokens: join(modelDirectory, "tokens.txt"),
      numThreads: 1,
      provider: "cpu",
      debug: 0
    },
    keywordsBuf: line,
    keywordsBufSize: Buffer.byteLength(line),
    keywordsThreshold: 0.25,
    keywordsScore: 1,
    numTrailingBlanks: 1,
    maxActivePaths: 4
  });
  const vad = new sherpa.Vad(
    {
      sampleRate: 16000,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
      sileroVad: {
        model: join(modelDirectory, "silero_vad.onnx"),
        threshold: 0.5,
        minSilenceDuration: 0.05,
        minSpeechDuration: 0.1,
        windowSize: 512,
        maxSpeechDuration: 120
      }
    },
    122
  );
  const initMs = Date.now() - started;
  const stream = kws.createStream();
  const worst = { kws: 0, vad: 0 };
  let total = 0;
  for (const frame of silence(frames)) {
    let at = performance.now();
    stream.acceptWaveform({ sampleRate: 16000, samples: frame });
    while (kws.isReady(stream)) {
      kws.decode(stream);
      kws.getResult(stream);
    }
    worst.kws = Math.max(worst.kws, performance.now() - at);
    at = performance.now();
    vad.acceptWaveform(frame);
    vad.isDetected();
    while (!vad.isEmpty()) {
      vad.pop();
    }
    worst.vad = Math.max(worst.vad, performance.now() - at);
    total += frame.length;
  }
  return {
    initMs,
    worstKwsMs: Number(worst.kws.toFixed(2)),
    worstVadMs: Number(worst.vad.toFixed(2)),
    audioSeconds: total / 16000,
    rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
  };
}

function workerProbe(modelDirectory, keyword) {
  const code = `
const { parentPort, workerData } = require('node:worker_threads');
try {
  const sherpa = require('sherpa-onnx-node');
  parentPort.postMessage({ ok: true, version: require('sherpa-onnx-node/package.json').version, vad: typeof sherpa.Vad });
} catch (error) {
  parentPort.postMessage({ ok: false, message: String(error && error.message || error) });
}
`;
  return new Promise((done) => {
    const worker = new Worker(code, { eval: true, workerData: { modelDirectory, keyword } });
    const timer = setTimeout(() => {
      void worker.terminate();
      done({ ok: false, message: "worker timeout" });
    }, 30000);
    worker.once("message", (message) => {
      clearTimeout(timer);
      void worker.terminate();
      done(message);
    });
    worker.once("error", (error) => {
      clearTimeout(timer);
      done({ ok: false, message: error.message });
    });
  });
}

async function main() {
  const downloadTo = arg("download", "");
  const models = downloadTo
    ? await prepare(resolve(downloadTo))
    : resolve(arg("models", ".local/wake-models"));
  if (!existsSync(join(models, "silero_vad.onnx"))) {
    throw new Error(`models missing in ${models}; run with --download ${models}`);
  }
  const keyword = arg("keyword", "星奈");
  let sherpa;
  try {
    sherpa = require("sherpa-onnx-node");
  } catch (error) {
    console.log(JSON.stringify({ ok: false, phase: "require", message: String(error.message) }));
    process.exit(1);
  }
  const version = require("sherpa-onnx-node/package.json").version;
  console.log(JSON.stringify({ ok: true, phase: "require", version }));
  if (has("worker")) {
    console.log(JSON.stringify({ phase: "worker", ...(await workerProbe(models, keyword)) }));
    return;
  }
  console.log(JSON.stringify({ phase: "bench", ...bench(sherpa, models, keyword, 10) }));
  console.log(JSON.stringify({ phase: "bench", ...bench(sherpa, models, keyword, 20) }));
  console.log(
    JSON.stringify({
      phase: "models",
      files: ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "silero_vad.onnx"].map(
        (name) => [name, basename(join(models, name)), statSync(join(models, name)).size]
      )
    })
  );
}

main().catch((error) => {
  console.log(JSON.stringify({ ok: false, message: String(error?.message ?? error) }));
  process.exit(1);
});
