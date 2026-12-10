# 星见

星见（hoshimi）是星奈的观测后台，不是另一套 Agent。对话、记忆、检索、工具和语音仍在用户本机的 `@hoshi/agent` 里执行。星见负责把已经打出来的事件收下，按调用链查看，接到现有评测上，并在失控时告警。

客户端协议以 `packages/telemetry` 为准。后台不另发明字段，也不改 span 名字。行业里的 GenAI 语义只做查询时的映射。

## 形态

新仓库用 Python 实现，不放进星奈仓库。一台 Kafka，一台 Postgres。接收和消费分成两个进程，查询、清理、告警放在消费这一侧。

接收进程只做校验和写入 Kafka。Kafka 确认整批已经落下之后才回 `2xx`。Kafka 失败就回非 `2xx`，客户端会留在本地队列里重发。同一设备的事件用 `deviceId` 做消息键，保证一个设备在分区里顺序不变。

消费进程按批写入 Postgres，用事件 `id` 去重。查询不读 Kafka。

接收进程无状态，以后可以多开。库先不分。不上 Redis，也不把调用链放进 Elasticsearch。

上报密钥是服务端配置，不是用户设置。

## 和星奈的边界

用户只决定两件事：指标开不开（默认开），附带场景开不开（默认关）。接收地址和上报密钥写在 `apps/desktop/src/main/telemetryRelease.ts`。地址为空时只留在本机。

`deviceId` 是设备，不是人。没有登录账号。星奈不代付模型费用，后台不计算美元成本，用量只看 token。

`scene` 和 `replay` 只来自打开「附带场景」的人，不能当成全体用户。回放是客户端已经录下的原文，不是把温度调成 0 再跑一遍。

## 接收

`POST`，正文 `{ "events": [ ... ] }`，`Content-Type: application/json`。客户端不看响应正文。

密钥在 `X-Hoshi-Telemetry-Token`。不对回 `401`。

整批放进同一个事务，落库后才回 `2xx`。重复的 `id` 用 `ON CONFLICT DO NOTHING`，整批都是重复时也回 `2xx`。非 `2xx` 会让客户端一直重发，不要用 `413` 拒掉合法批次。

单批最多 5000 条。客户端本地队列超过 5000 会丢掉最旧的，后台看到的不是完整历史。不认识的 `name` 照存。同一设备按 `at` 排序，退出事件可能比下一次启动更晚到达。

`props` 只有字符串、数字、布尔。

每条都有：`id`、`at`（客户端 UTC）、`deviceId`、`appVersion`、`os`、`arch`、`locale`、`name`、`props`。`os` 是 `darwin 25.2.0` 这种自由文本。有调用链时还有 `traceId`、`sessionId`。入库时另记 `received_at`。

事件种类和字段：

- `app_start`：`voice` 是语音合成开关，`knowledge`、`screen`、`wechat`、`wake` 是对应开关，`pluginCount` 是已启用插件数。本机第一次另有 `first: true`。没有调用链。
- `app_exit`：`durationMs` 是本次进程运行时长。强杀可能没有这条。
- `app_crash`：`process` 为 `main` 或 `renderer`，`reason` 为 `crashed`、`oom`、`killed` 或 `exception`，`stack` 已在客户端裁过。渲染进程的 `stack` 经常只是原因和退出码。
- `model_result`：总有 `purpose`、`model`、`ok`、`durationMs`、`enableSearch`。`purpose` 只可能是 `chat`、`tool`、`compact`、`extract`、`asr`、`embed`、`vision`、`sync`。`ttftMs`、`temperature`、`promptTokens`、`completionTokens`、`cachedTokens` 有才出现。失败另有 `errorKind`（`timeout`、`http`、`abort`、`other`）和可选 `httpStatus`，没有服务商错误正文。人设润色的 `purpose` 仍是 `chat`。
- `span`：总有 `span`、`seq`、`offsetMs`、`durationMs`、`ok`。工具挂在当次思考下时有 `parentSeq`。`memory_extract` 成功时 `n` 是写入条数。`memory_retrieve` 的 `n` 是注入条数。`knowledge` 的 `n` 只表示有没有命中正文（0 或 1），命中条数在 `feature` 的 `knowledge_search` 上。`tool` 可有截到 64 字的名字。`tts` 可有 `ttsFirstMs`、`ttsTotalMs`。没有这条就是没走到。瀑布按 `offsetMs` 和 `durationMs` 画，同层用 `seq`，父子用 `parentSeq`。
- `feature`：`feature`、`ok`。`knowledge_search` 可有 `n`，`plugin_run` 可有 `pluginId`。唤醒和桌面侧的微信同步通常没有 `traceId`。采用率按设备去重。画布写入和插件运行可能各记一次以上，耗时以 `span` 为准。
- `scene`：`user`、`reply` 各最多 500 字，`purpose` 为 `chat` 或 `desk`，另有 `ok`。
- `replay`：`kind` 为 `model`、`tool` 或 `retrieval`。`model` 的 `messages` 是 JSON 字符串，另有 `output`。超长时客户端已只留系统提示开头和最后一轮。`tool` 有 `tool`、`args`、`output`。`retrieval` 有 `source`（`memory`、`knowledge`、`web`）和 `text`。解析失败就按原文留下。日志不要打印这段正文。

同一 `traceId` 是一轮。同一 `sessionId` 把多轮接起来。微信链的 `sessionId` 是 `wechat`，一次性转写可能是 `transcribe`。

允许的 `span`：`turn`、`first_sentence`、`memory_extract`、`memory_retrieve`、`compact`、`vision`、`knowledge`、`web_search`、`tool`、`model`、`canvas`、`tts`、`asr`、`wechat_read`、`wechat_model`。

允许的 `feature`：`knowledge_search`、`knowledge_ingest`、`canvas_write`、`voice_session`、`wake`、`wechat_sync`、`wechat_watch`、`plugin_run`、`screen_glance`。

## 映射

库里照存星奈的事件。查询和告警用一张固定映射，把环节对到 [GenAI 语义约定](https://github.com/open-telemetry/semantic-conventions-genai) 的操作名。映射写在后台，不改客户端。

| 星奈 | 映射 |
| --- | --- |
| `span` `turn` | `invoke_agent` |
| `span` `model`，以及 `model_result` | `inference`。`span` 是思考墙钟，`model_result` 是单次 HTTP |
| `span` `tool` | `execute_tool` |
| `span` `knowledge`、`memory_retrieve`、`web_search` | `retrieval`，用来源区分 |
| `span` `memory_extract` | `memory` |
| `model_result` 的 `purpose` | 留在用量上，不改写成别的 span |

`compact`、`vision`、`canvas`、`tts`、`asr`、`first_sentence`、`wechat_read`、`wechat_model` 保持星奈原名。它们没有稳定的通用操作名，硬套会把语音和微信算成模型调用。

## 存储

`events` 存指标、崩溃和环节，保留约 180 天。主键 `id`。索引：`(device_id, at)`、`(name, at)`、`(trace_id)`、`(app_version, at)`。

`scenes` 和 `replays` 分开，保留约 30 天。正文在这两张表里，不进 `events`。

`scenes`、`replays` 带 `trace_id`、`session_id`、`device_id`、`at`。

`daily` 按 `Asia/Shanghai` 的日期存计数：活跃设备、版本、模型成败、token 合计。耗时分位不写进这张表，查询时从 `events` 里的 `turn` 和 `first_sentence` 算。分位不能按天相加。

留存另用 `device_days(device_id, day, first)`。有 `first: true` 的那一天记下安装。次日和第七日是否出现，按设备查这张表，不从 `daily` 的合计里算。

星奈现在的 `pnpm eval:*` 不走桌面上报队列。第一版只收桌面真实使用。评测要和线上用同一套表，得由评测脚本按同一份 JSON 自己 `POST`，`sessionId` 以 `eval:` 开头。总览默认排除这些会话。这一步还没接到星奈里，星见先把接收口留好。

## 查询

查询进程只听本机。页面和 `/v1` 都不带密钥。

- `GET /v1/overview?from&to`：日活、留存、版本、系统、功能采用、模型成败和用量。
- `GET /v1/devices`：设备号，以及每台设备下的会话名、会话号和调用链数。
- `GET /v1/traces?deviceId=` 或 `sessionId=`：一轮一条，含开始时间、成败、token 合计和类型标签。`tag` 可重复，同时满足才返回。一次 50 条，用 `before` 和 `beforeId` 取更早的。异常和日志一次 100 条，用 `before` 取更早的。
- `GET /v1/traces/:traceId`：瀑布。环节用 `offsetMs`、`durationMs`、`seq`、`parentSeq`，并带上映射后的操作名。
- `GET /v1/replays/:traceId`：该轮的 `scene` 和 `replay`。没有打开附带场景就是空的。

界面先做两块：列表，一轮的树和时间线。评测对比等评测脚本真的把链送进来再做。对比看的是同一道题在两次 `eval:` 运行里，哪个环节变慢或失败。

## 评测

题目仍在星奈仓库，星见不重写数据集，也不在第一版里假装评测已经打通。

评测脚本接入之后，一次运行要能回答三件事：哪些题退了，退在哪个环节，对应哪次运行。做不到这三件，评测页就不要做。

## 告警

阈值写在配置里。通知只有一个 webhook。有 `traceId` 就带上。崩溃没有调用链，消息里带 `deviceId` 和 `appVersion`。同一条规则对同一设备有静默窗口，避免一分钟一条。

- 同一版本一小时内崩溃设备数升高。
- 某一 `purpose` 或模型的 `model_result` 失败率升高。
- `turn`、`first_sentence` 的耗时分位升高。
- 一轮里 `promptTokens` 与 `completionTokens` 之和超过配置的上限。
- 同一 `traceId` 里同名 `tool` 连续出现达到配置次数。没有回放时只能按工具名，不能按参数。
- `knowledge` 的 `n` 为 0，或 `knowledge_search` 的 `n` 为 0，且比例升高。这表示检索走过了但没有正文。

## 不做

登录账号、多租户、权限、美元成本、在线实验、把温度调成 0 再执行一遍、Redis、把调用链放进 Elasticsearch、分库，以及让用户填写接收地址或上报密钥。
