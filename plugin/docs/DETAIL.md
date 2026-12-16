# dsh-huilan-pet 细节

## 数据流

```
Electron 壳 (61942 stage / 61943 mood) --右键触摸 POST /event--> 桥 (61944)
桥 --绑定会话 prompt--> DSH agent --> 短回复
桥 --POST /say--> 壳 --> 气泡 + /tts worker(61945) --> IndexTTS2(8100)
dsh-mood.json --每5秒读--> 桥 --POST /mood--> 壳
world.json --排作息--> 桥 --sh /mood/hide--> 壳
DSH 扩展设置页/工具/外部 API --> 桥 --> 壳或会话
```

## 端口

| 端口 | 所有者 | 用途 |
|---|---|---|
| 61942 | `engine/server.py` | 动作舞台 / Live2D 页面与状态 |
| 61943 | Electron 壳 | `/status`、`/mood`、`/say`、`/pet` 显隐等控制 |
| 61944 | 本插件 | `/health`、`/event`、`/sessions`、`/select`、`/v1/commands` 等 |
| 61945 | `app/tools/tts-worker.mjs` | `/health`、`/tts`；转发 8100 |
| 8100 | 用户自备 IndexTTS2 兼容服务 | `/v1/audio/speech` |

## 作息与心情

- `followSchedule` 默认开。`wakeTime`/`reviewTime` 来自 `worldFile`；醒着显示、睡眠收起且不回声。
- `scheduleProvider`：`dsh-world` / `custom-json`；对应可在设置里覆盖 `worldFile`。
- `followMood` 默认开。`moodProvider` 默认 `dsh-mood`，每 5 秒轮询，只变化时同步。
- 外壳自己的随机情绪在 `externalMood: true` 且 `moodProvider: "dsh-mood"` 时让位；手动 `/mood`、右键情绪菜单仍有效。

## 外部 API

- `GET /health`：桥状态、最近接触/回复/错误。
- `GET /v1/sessions`：可用会话（已过滤归档）。
- `POST /v1/commands`：需要 `Authorization: Bearer <token>`，JSON body `{ "command": "...", ... }`。
- Token 存在 `<dataDir>/integration-token`，首次启动随机生成，重启不变。

## 安全

- 所有服务绑定回环地址，不要暴露到公网。
- `dataDir` 包含会话 id、日志、Token，被 `.gitignore` 排除。
- 插件只操作自己的身体外壳和绑定会话，不读取其它会话正文。
