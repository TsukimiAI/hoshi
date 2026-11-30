# 语音与陪伴能力增强方案

来源参考：`otherAgent/AAAAGENT`（mac TS 桌面陪伴 + Windows Electron）。本文件只记录「我们能拿得过来」的部分，按依赖顺序排列，逐个实现。

## 总览

| 序 | 能力 | 体量 | 依赖 | 用户可感知的变化 |
| --- | --- | --- | --- | --- |
| 1 | 麦克风直连 16k | XS | 无 | 省一层重采样，块边界不再有轻微失真 |
| 2 | 记忆活跃度衰减 | S | 无 | 昨天的事排在三个月前的琐事前面 |
| 3 | 情绪持续状态（双主体） | M | 无 | 模型记得「用户刚才很难过」，也维持自己的心情 |
| 4 | 情绪化 TTS 指令 | M | #3 | 声音跟着情绪变，而不只是立绘变 |
| 5 | 本地唤醒词 | L | 无（与 #6 共用 worker） | 「星奈」两个字就能唤起，不用点按钮 |
| 6 | 客户端 VAD | S | #5 | 实时只上有声段、PTT 静音自停、唤醒判定说完 |

降级/搁置项见文末。

---

## 1. 麦克风直连 16k

### 现状
`apps/desktop/src/renderer/voice/microphone.ts` 里 `openMicCapture` 用默认 `AudioContext()`（48k 或 44.1k），每帧走 `StreamingResampler` 降到 16k。

### 目标
优先让浏览器直接给 16k，成功就完全跳过重采样；失败自动回退现有路径。

### 改动
- `openMicCapture` 改为 `new AudioContext({ sampleRate: 16000 })`。
- 建完立刻校验 `context.sampleRate === 16000`；不等则改写 `MicCapture.sampleRate`，由 `VoiceClient.onMicFrame` 走 `StreamingResampler`（现有逻辑不动）。
- `StreamingResampler.configure` 已对 `fromRate === toRate` 短路，无需额外分支。

### 风险
部分 macOS 设备/虚拟声卡会忽略 `sampleRate`，必须靠校验兜底，不能假设构造参数生效。

---

## 2. 记忆活跃度衰减

### 现状
`packages/agent/src/memory/inject.ts` 纯按向量相似度排序，没有时间与重要性维度。

### 目标公式（来自 AAAAGENT `docs/MEMORY.md`）
```
活跃度半衰期  H = 30 × (1 + 2I) 天        I ∈ {0, 0.5, 1}
普通事件      A(t) = A₀ × 2^(-t / H)
稳定档案类    A(t) = 1
情绪强度      E(t) = E₀ × 2^(-t / 7)
```

### 改动
- 记忆表增加 `importance`（0 / 0.5 / 1）与 `kind` 里已有的档案类判定。
- 新增纯函数 `memoryScore({ similarity, importance, ageDays, emotion })`，放 `memory/score.ts` + 同目录测试。
- `inject.ts` 排序改为 `similarity` 与 `A(t)`/`E(t)` 的加权和，`MEMORY_ARCHIVE_MIN_SCORE` 及其余门槛保持不变。
- 抽取阶段给 importance 补默认值（旧数据一律 0）。

### 约束
- 不动 `expandHitContext`，不动 RAGAS 基线（`eval/baseline.json`）。
- 旧数据不重算，新算法只影响新排序。

---

## 3. 情绪持续状态（双主体）

### 现状
`packages/agent/src/emotion.ts` 纯正则从**助手回复文本**推表情，只服务 Live2D；模型不知道用户上一轮的情绪。

### 目标
每轮对话模型在正常回复之外附带一份情绪判断，作为下一轮「背景」注入。

### 数据形状（简化自 `contracts/emotion-state.ts`）
```ts
type EmotionSubject = "user" | "companion";
type EmotionProvenance = "user_explicit" | "text_recent_context" | "companion_inference";

interface EmotionObservation {
  subject: EmotionSubject;
  label: string;          // user: neutral|happy|sad|angry|fear|disgust|surprise|unknown
  intensity: number | null;  // 允许 null，不把类别换算成数字
  confidence: number | null;
  provenance: EmotionProvenance;
}
```

### 改动
- 提示词追加一段（取自 `providers/emotion-inference.ts` 的 `EMOTION_RESPONSE_RULES`），要求返回 `emotionAssessment{user, companion}`。
- 解析失败视为无判断，**绝不影响回复本身**（对应 `parseEmotionAssessment` 的容错）。
- 存到 sessions 表或新增 `emotion_state` 表，键 `(sessionId, subject)`，只留最新一条。
- 下一轮组装 context 时把两条背景拼成一行注入。
- 判据保留这三条：明确第一人称现在时才算 `user_explicit`；「朋友很难过」「以前很难过」不判；用户否认旧判断时 `unknown` 覆盖。

### 不做
票号/CAS/来源版本图（`EmotionTicket`、`SourceVersion`）——给多端一致性用的，本机单写者不需要。

---

## 4. 情绪化 TTS 指令

### 现状
`voice/tts.ts` 的 `speak(index, text)` 不带情绪，DashScope CosyVoice 与 GPT-SoVITS 都是中性发音。

### 改动
- `speak(index, text, emotion)` 透传，`TtsSession` / `ttsGateway` / `voice/client` 全链路加参数。
- DashScope 分支若有 instruct 类模型，按 AAAAGENT 的写法传：
  `instructions: "用${emotion}的情绪自然表达。"`（`providers/qwen-tts.ts:46`）。
- GPT-SoVITS 分支按情绪映射到不同参考音频（用户自备），未配置时保持现状。
- 情绪来源：优先 #3 的 `companion` 判断，缺省回落 `sentence.emotion`。

### 风险
新增 TTS 模型要单独配 Key/额度；instruct 模型的字级计费与现有模型不同，需实测一次成本。

---

## 5. 本地唤醒词

### 现状
无唤醒能力，进实时必须点按钮。

### 目标
常开一条低功耗唤醒流，命中关键词后自动 `live_start`。

### 组成（来自 `media/wake/`）
- `detector-worker.ts`：worker 线程跑 sherpa-onnx `KeywordSpotter`（transducer）+ `silero_vad.onnx`。
- `buffer.ts`：`PcmRing`（32000 样本 ≈ 2s）。等待态只写环形缓冲、不留音频；命中的瞬间把缓冲灌进 VAD 与录音，保证关键词不被切掉。
- `keywords.ts`：中文关键词拆「声母 + 带调韵母」token，先校验 token 存在于 `tokens.txt`。
- `models.ts` + `install-wake-models.mjs`：5 个模型文件按 sha256 + 字节数白名单校验；安装时拒绝 symlink、`flag: "wx"`、已存在且不同则保留待查。
- 敏感度：`sensitive 0.18 / standard 0.25 / strict 0.4`。

### 改动
- 新增 `apps/desktop/src/main/wake/`（worker + 模型校验）与渲染端一条独立采集流。
- 命中后走 `VoiceClient.startLive()`，唤醒词从转写结果里剥一次（`wake-transcript.ts` 语义：只剥开头，不模糊替换）。
- 设置页新增：开关、关键词（2–12 汉字）、敏感度、静音判定时长。

### 前置验证（先做，别先写业务）
1. `sherpa-onnx-node` 在 Electron 主进程/worker 里能加载。
2. macOS 打包后 onnxruntime dylib 能通过 `extraResources` 找到。
3. 空载常开时 CPU 占用与 8 小时耗电。

### 风险
打包是最大不确定项；未验证通过前不进入业务接线。

---

## 6. 客户端 VAD

### 现状
「说完了」完全依赖云端 ASR 的 `max_sentence_silence: 1000`（`voice/funAsr.ts:123`）。

### 改动
- 复用 #5 的 `silero_vad.onnx`（212KB）实例。
- 用途一：实时只上行有人声的段（替换现在 0.06 RMS 能量门控）。
- 用途二：PTT 静音 1.2s 自动收尾。
- 用途三：唤醒后判定一句话结束，配合 `barge` 逻辑。
- 现有 `BargeGate` 与 400ms 环形补发保留，#5/#6 落地后再评估是否合并。

---

## 搁置项与理由

| 项 | 为什么不拿 |
| --- | --- |
| `TemporalFrames` / 摄像头每秒抽帧 | 我们已有屏幕捕捉，语义重复 |
| 微信 / QQ 渠道、`windows/` 迁移包 | 需账号，工程量远超收益 |
| `MemoryDynamicsPolicy` 可调面板 | 等 #2 落地后再考虑暴露给设置页 |
| `TurnController` presentation 事件流 | 等价于我们已做的 `audioOutput → petAvatarFeedPcm` |
| `EmotionTicket` / `SourceVersion` CAS | 多端一致性用途，本机单写者不需要 |

## 实施顺序

1 → 2 → 3 → 4 → 5 → 6。每个都独立可发布，#5 的打包验证必须先于其业务接线。
