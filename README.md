# dsh-body · 回澜的身体

**给 DeepSeek Harness（DSH）的可交互 Live2D 桌宠。**

她不是只会点头的动图。她会看你鼠标指的方向，会因触摸换表情、用你的声音回话，也跟着你的作息睡觉和醒来。身体负责“活在这里”，DSH 继续当大脑和嘴。

> 这个仓库由我们实际在用的版本整理而来，已去掉个人路径、语音样本、模型文件、运行时数据和访问令牌。它是源码，不是开箱即用的发行包。

## 下载

- **[下载最新发行包（ZIP）](https://github.com/arcticfoxxue/dsh-body/releases/latest/download/dsh-body-v0.1.0.zip)**：带版本号的源码快照，解压后从本 README 的「快速开始」看起。
- **[Releases 页面](https://github.com/arcticfoxxue/dsh-body/releases)**：版本说明、更新记录和所有附件。
- 也可以在仓库首页点 **Code → Download ZIP** 下载当前 `main` 分支。

> 发行包是源码包，不含角色模型、Cubism Core、IndexTTS2 权重、私人语音或个人数据。运行前请按下方步骤自备这些外部资源。

---

## 她是什么

| | |
|---|---|
| **透明桌宠** | Electron 透明置顶窗口，Live2D 角色直接站在桌面上 |
| **动作引擎** | 鲸语的参数轨编译器 + 身体自己的 60fps 播放层，支持表情、原生手势、连续动作 |
| **会话桥** | DSH 插件 `dsh-huilan-pet` 把触摸、对话和身体连起来；可选绑定主会话或独立会话 |
| **自定义语音** | IndexTTS2 兼容接口（默认 `127.0.0.1:8100`），回复边生成边播放，气泡与口型同步；不静默回退到系统 SAPI |
| **生活接口** | 作息接 `dsh-world` 的 `world.json`，心情接 `dsh-mood`，提供方可在设置页下拉切换 |
| **互动** | 左键拖动身体；右键直接触发分区触摸；左键 + 左 Alt 拖袜口是服装互动 |
| **外部 API** | 本机 `127.0.0.1:61944/v1` Bearer 接口，HTTP 调用和 DSH 工具 `huilan_pet` 两种接法 |
| **DSH 设置页** | 「设置 → 身体」：状态、会话连接、API Token、互动开关、语音、外观、生活接口、恢复原袜 |

```
        ┌──────────────────────── DSH ────────────────────────┐
        │  agent / 主会话（记忆、人格、推理）                  │
        │        ▲                                   │         │
        │  huilan_pet 工具                    dsh-mood / dsh-world
        │        │                                   │         │
        │  plugin/ (127.0.0.1:61944 桥 + /v1 命令 + 设置页)    │
        └────────┼───────────────────────────────────┼─────────┘
                 │ 触摸 / 短回复 / 情绪 / 显隐 / 作息   │
        ┌────────▼───────────────────────────────────▼─────────┐
        │ app/  Electron 透明壳 · 60fps 舞台 · 像素级穿透       │
        │   ├─ 指针跟随 / 表情 / 手势 / 服装互动 / 袜子控制器   │
        │   ├─ tools/tts-worker.mjs :61945  自定义语音合成      │
        │   └─ engine/  鲸语动作编译 + Live2D 渲染补丁          │
        └───────────────┬───────────────────────┬──────────────┘
                        │ HTTP                  │ HTTP
               127.0.0.1:61942/61943      IndexTTS2 8100
               舞台 / 情绪 / 说话          /v1/audio/speech
```

## 目录

```text
dsh-body/
├─ app/                     Electron 透明外壳（基于 whale-pet-shell 0.2.8 深度改造）
│  ├─ src/                  主进程、preload、设置面板、配置
│  ├─ tools/                tts-worker / tts-voice / 标定与诊断工具
│  ├─ patch/                鲸语渲染补丁脚本
│  ├─ assets/               应用图标
│  └─ licenses/             见 THIRD-PARTY.txt、许可.md
├─ engine/                  鲸语 Live2D 动作引擎（定制 fork，MIT）
│  ├─ model_profile.py      角色参数、表情、原生手势目录
│  ├─ compiler.py           表演脚本 → 带时间轴的 tracks
│  ├─ planner.py / presets.py / demos.py
│  ├─ server.py             本地舞台服务
│  └─ web/                  PIXI + Cubism 渲染器及身体互动补丁
├─ plugin/                  DSH 插件 dsh-huilan-pet
│  ├─ index.js              会话桥、工具、HTTP API、作息/心情提供方
│  ├─ client.js             「身体」设置页
│  ├─ cordis.patch.yml      DSH cordis patch
│  └─ docs/DETAIL.md
└─ README.md
```

## 亮点与边界

- **身体只负责“活”，不让桌宠再养一个话痨模型。** 默认触摸、对话都用 DSH 主会话（也可在设置里切到独立会话），所以记忆、人格和生活是同一份。
- **分区触摸。** 没有标定也能用 28 个通用粗区；标定后可以精确到更细部位。
- **拖动和触摸分开。** 拖动只认鼠标左键；左键单击不再误触发触摸，触摸由右键负责。
- **服装互动。** 按住左键 + 左 Alt 抓住袜口向下拖，吊带透明度渐变，拖到末段鞋袜隐藏；松手不回弹。设置页、DSH 工具和 API 都可恢复原袜。
- **情绪不让外壳抢戏。** `dsh-mood` 心情映射到身体的 15 种表现（33 种 mood 输入）；外壳自带随机改情绪、语音失败改 neutral 等行为在外部心情接管时让位。
- **作息真的会睡。** 到世界插件的睡眠时段隐藏、不回话；醒来再出现。顶部「身体」按钮可以临时快捷显隐。
- **同生共死。** 退出 DSH 或停用插件，外壳和 TTS worker 一并退出；再启用时按需拉起。
- **诚实的边界。** 仓库**不包含**角色模型、Live2D Cubism Core、IndexTTS2 权重、私人语音、个人数据目录和 Token；这些要按下面自备。

## 快速开始

### 1. 准备运行环境

- Windows 10/11，Node.js ≥ 20；安装 Electron 45.x（`app/package.json` 为 devDependency）。
- Python 3.10+，用于 `engine/` 的编译器/服务（完整环境按 `engine/requirements-*.txt`）。
- DeepSeek Harness，开发与测试版本 `0.3.0-rc.2`；其他版本未必兼容插件 API。
- 可选 DSH 插件：`dsh-world`（作息）、`dsh-mood`（心情）。缺少时身体仍有内置兜底。

```powershell
cd app
npm install
```

把 `app/` 放到一个稳定位置（默认示例是 `%USERPROFILE%\.dsh\huilan-body-app`），把 `engine/` 放到你的动作引擎目录。

### 2. 模型与第三方运行库（自备）

仓库刻意不附带这些文件：

- 你自己的 Live2D 模型目录（`.model3.json`、`.moc3`、贴图、physics、表情、原生动作）。
- Live2D Cubism Core for Web：从 Live2D 官方下载 `live2dcubismcore.min.js`，放到 `engine/web/vendor/`；其他 JS 渲染依赖按上游鲸语仓库/许可文件准备。
- IndexTTS2：启动一个兼容 OpenAI `/v1/audio/speech` 的本地服务，默认 `http://127.0.0.1:8100`；参考音色、权重由你自备。
- 可选的原生鲸语演示音频/模型派生数据按上游方式生成。

具体模型适配见 `engine/README.md`、`engine/docs/` 与 `app/docs/模型适配.md`。

### 3. 配置 DSH 插件

1. 把 `plugin/` 整个目录放进 DSH profile 的 `vendor/dsh-huilan-pet`（或在你的插件开发目录 `npm link`）。
2. 在 DSH profile 的 `cordis.patch.yml` 中加入 `plugin/cordis.patch.yml` 的条目。
3. 若 profile 的 `dsh.profile.bundles` 仍不包含它，请把 `dsh-huilan-pet` 加进去（DSH 只加载 bundles 里的插件）。

本仓库的插件默认全部使用用户目录相对路径：

| 配置 | 默认 | 说明 |
|---|---|---|
| `dataDir` | `%USERPROFILE%\.dsh\huilan-body-data` | 插件数据：日志、Token、偏好、状态；**不要提交到 Git** |
| `workspace` | `%USERPROFILE%\.dsh\huilan-body-data\pet-session` | 独立会话工作区 |
| `petDir` | `%USERPROFILE%\.dsh\huilan-body-app` | Electron 壳源码目录，可用 `HUILAN_BODY_PET_DIR` 覆盖 |
| `electronExe` | `<petDir>\node_modules\electron\dist\electron.exe` | 也可用 `HUILAN_BODY_ELECTRON_EXE` 指向已解压可运行运行时 |
| `ttsUrl` | `http://127.0.0.1:8100` | IndexTTS2 兼容服务 |
| `sessionOverrideFile` | `%USERPROFILE%\.dsh\huilan-body-data\session-override.txt` | 会话选择仅属于身体自己 |

TTS worker 的 Python 和脚本路径通过环境变量传入：

```powershell
$env:HUILAN_TTS_PYTHON = "C:\path\to\python.exe"
$env:HUILAN_TTS_SERVER = "C:\path\to\tts_server.py"
```

默认 `dataDir` 每台机器不同，Token 首次运行随机生成，位于 `dataDir/integration-token`。

### 4. 启动

启用 `dsh-huilan-pet` 后，插件按需启动三个本地组件：

- 舞台/舞台控制：`127.0.0.1:61942`（`engine/server.py` 提供的 Live2D HTTP 服务）
- 外壳控制/情绪：`127.0.0.1:61943`（Electron 壳 `/status`、`/mood`、`/say`）
- 会话桥与命令 API：`127.0.0.1:61944`
- TTS worker：`127.0.0.1:61945` → 上游 IndexTTS2 `127.0.0.1:8100`

所有监听均限制在回环地址。DSH 设置左侧齿轮 → 「身体」可看状态、开关与接口。

## 怎么用

### 桌面互动

| 操作 | 效果 |
|---|---|
| 鼠标移动 | 指针跟随：眼神、头部、身体朝向和轻微位置变化；动作轨播放时让位 |
| **右键**角色 | 直接在对应部位触发触摸，不再弹右键菜单；DSH 回一句短话，气泡 + 自定义语音 |
| **左键拖动** | 移动身体；只有左键能拖动 |
| **左键 + 左 Alt 拖袜口** | 服装互动：吊带渐隐、继续下拉隐藏鞋袜；松手保留进度、不回弹 |
| DSH 顶栏「身体」 | 快捷显示/隐藏 |
| 设置 → 身体 → 恢复原袜 | 两条腿进度归零，恢复原始服装 |

### DSH 工具 `huilan_pet`

在主会话里可以直接让我调用：

```text
huilan_pet status                     查看外壳 / 会话 / worker / 作息 / 心情
huilan_pet set <key> <value>          改配置并热应用（如 voiceVolume 0.55）
huilan_pet say <text>                 用自定义声音念一句
huilan_pet mood <emotion> [intensity] 切换情绪
huilan_pet action <name>              触发动作
huilan_pet stockings state|reset      查看/恢复丝袜
huilan_pet show | hide                显隐
huilan_pet sessions                   列出可切换会话（过滤归档）
huilan_pet select <sessionId>         切换会话绑定
huilan_pet chat <text>                发一句话并取回气泡
huilan_pet api                        查看 API 地址与 Token 位置
huilan_pet reload | restart           重载配置 / 重启外壳
```

### 本机 HTTP API（兼容鲸伴风格）

```powershell
$token = Get-Content "$env:USERPROFILE\.dsh\huilan-body-data\integration-token" -Raw
$h = @{ Authorization = "Bearer $($token.Trim())" }
Invoke-RestMethod http://127.0.0.1:61944/health -Headers $h
Invoke-RestMethod http://127.0.0.1:61944/v1/commands -Method Post -Headers $h `
  -ContentType 'application/json' -Body (@{ command='speak'; text='你好，主人。' } | ConvertTo-Json)
```

命令：`speak` / `show_message` / `perform` / `mood` / `action` / `pet` / `show` / `hide` / `chat` / `stop`。
设置页「外部 API」还可以下拉切换为 **DSH 工具调用** 模式并显示示例。

## 生活接口

### 作息：`dsh-world`（世界插件）

插件读 `%USERPROFILE%\.dsh\worlds\default\world.json` 的 `wakeTime`（默认 07:16）和 `reviewTime`（默认 23:30）。醒着时允许显示和回话；睡眠段收起并且不跟随触摸回声。另有 `custom-json` 提供方，可填任何同格式 JSON 文件。

### 心情：`dsh-mood`（心情插件）

插件每 5 秒读 `%USERPROFILE%\.dsh\dsh-mood.json` 的当前心情，只变化时同步。33 种 dsh-mood 心情映射到身体 15 种表现，并在回复/触摸时沿用映射后的情绪。`autoMood` 关闭或未接外部提供方时，外壳保留自己的预设情绪菜单。

### 语音：可插拔的指定接口

默认 `huilan-indexTTS2-8100`。`tts-worker` 负责：

- `/health` 暴露引擎状态；`/tts` 合成 WAV。
- 上游 8100 进程不在时按需拉起；活着但模型已释放时发请求触发重载。
- 失败时如实报错，**不会偷偷退回 Windows SAPI 或浏览器语音**。

`custom-index-tts` 提供方可在设置里填写任意兼容地址。

## 开发与验证

```powershell
# JS 语法
node --check plugin/index.js
node --check plugin/client.js
node --check app/tools/tts-worker.mjs

# 引擎单测
python -m pytest engine/tests -q     # 若你装了 requirements-test.txt
```

- 改插件后重启 DSH 或在插件页禁用/启用；改 `client.js` 需要重新加载设置页。
- 身体的数据目录独立于 DSH profile：删除 `%USERPROFILE%\.dsh\huilan-body-data` 即可清零（Token 会重新生成）。
- 运行日志在 `dataDir/bridge.log`、`sidecar.log`、`pet.log`、`tts-worker.log`。

## 安全与隐私

- ✋ **不要上传** `data/`、`*.log`、`voice/`、`integration-token`、会话文件、个人截图或机器路径。仓库 `.gitignore` 已包含这些规则。
- 接口只绑定 `127.0.0.1`，但本机其他程序可读 Token 文件，请当作本机凭据保管。
- 触摸/语音输入会进入 DSH 会话，按你给 DSH 的权限执行；本项目的 `huilan_pet` 工具只能改身体本身。

## 许可与致谢

本仓库包含两份开源上游的修改版，以及新的 DSH 插件：

- [`whale-pet-shell`](https://github.com/baiz-zi/whale-pet-shell) — MIT，Electron 透明外壳、穿透、区域、语音/情绪端口基础。见 `app/LICENSE`、`app/THIRD-PARTY.txt`、`app/许可.md`。
- [`Jingyu Live2D Agent`](https://github.com/InariNGT-Official/jingyu-live2d-agent) — MIT，Live2D 动作编译/计划/舞台基础。见 `engine/licenses/` 与 `engine/THIRD-PARTY.txt`。
- 本仓库新增/改造的 DSH 插件、身体适配、互动与生活接口按 MIT 发布，见根目录 `LICENSE`。

**角色模型、角色美术、`live2dcubismcore.min.js`、IndexTTS2 权重和任何生成音频不在此许可范围内，也不随仓库分发。** 使用第三方模型前请遵守原作者的使用条款。
