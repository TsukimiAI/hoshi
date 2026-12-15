# 上线后补齐

评测代码已在 main。下面两项等星见有公网地址后再做。不部署、不写密钥、不编题。

## 密钥

仓库 `TsukimiAI/hoshi` 已有 `HOSHI_API_KEY`、`HOSHI_BASE_URL`、`HOSHI_MODEL`。上线后补这三个，值先留空：

- `HOSHI_EVAL_INGEST_URL`：接收进程的公网根地址。定时任务把它交给 `packages/agent/src/eval/ingest.ts`，`POST /`，头 `X-Hoshi-Telemetry-Token`。
- `HOSHI_EVAL_INGEST_TOKEN`：与星见的 `HOSHIMI_TELEMETRY_TOKEN` 相同。这里不抄密钥。
- `HOSHIMI_WEBHOOK`：`.github/workflows/eval-live.yml` 在活测或守门失败时 `POST {"rule":"eval_failed","subject":"eval"}` 的地址。这是 Actions 往外发。星见 `.env` 里的 `HOSHIMI_WEBHOOK` 是星见自己往外发产品告警，两处不要写成同一个空位。没有通知地址可以先空着，任务仍以退出码 1 失败。对比页要靠前两个密钥，页面在 worker 的 `/eval`，调用链是 `/traces/:traceId`。

`hoshimi/docker-compose.yml` 现在把接收和查询绑在 `127.0.0.1`。上线时只把这两个端口放到反代后面。Postgres 和 Kafka 不公开。不要把 `127.0.0.1` 写进 GitHub。

## 真实问句

题集仍是 `packages/agent/src/eval/datasets` 里 8 篇讲义：检索 20 题，守门 `turns.json` version 3 共 8 题。星见「待标」只列非 `eval:` 会话的用户原文，不入库。

上线并有人用过之后，由人做：从待标抄一句进对应 json，标答只写环境期望（命不命中、该不该搜、记忆里有没有），不写标准回复。改 `expect` 就升该数据集 version。不改 `packages/agent/src/eval/baseline.json` 已有数字，除非确认能力变了。不用模型出题。负例和改写题不进现有 hit@k。桌宠和工作台仍是两套会话。
