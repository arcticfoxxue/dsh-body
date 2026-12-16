# 鲸鱼桌宠 · DSH 插件（dsh-pet-bridge）

> 把一只 Live2D 桌宠挂到 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）上：
> 她住在桌面最上层，点她会把「主人刚刚摸了摸你的脑袋」投进 DSH 的一个专用会话，她的回复再回流成桌面气泡，
> 可选朗读、语音输入、看屏幕、自己说话、换装换表情。
>
> **本文按「一台新电脑 + 一个刚装好的 DSH」写**：先说清楚哪些东西必须你自己准备、哪些装完插件就自动就位，
> 再讲它到底做了什么、能做到什么、以及哪些功能需要额外动一下才能用。

> ⚠️ **兼容性先说清楚**：这个包是**对着 DSH Desktop 0.2.1-rc.2 的 Host API 写的**，鲸语只适配 **1.4.0-beta.3**，
> 并且只在 **Windows** 上实测过。别的 DSH/鲸语版本可能装上也起不来（补丁锚点对不上、或桥拿不到 `sessions` 服务）。
> 装完先看两处：`curl.exe -s http://127.0.0.1:61944/health` 有没有回 JSON、`~/.dsh/logs/pet-bridge.log` 末尾写了什么。

- 版本：**0.2.8**（2026-11-28）
- 形态：一个 npm 包（`dsh-pet-bridge`），桥是 DSH 插件入口，Electron 外壳作为包内资源
- 实测环境：Windows 11 + DSH Desktop **0.2.1-rc.2**，profile `desktop`
- 体积：包 **约 374 KB**、解包约 784 KB（纯代码，零 npm 依赖，不含 Electron / 模型 / Core）

![设置面板](docs/preview-settings.png)

---

## 目录

1. [这不是什么（先划边界）](#1-这不是什么先划边界)
2. [依赖三张表：自备 / 自动 / 需额外操作](#2-依赖三张表自备--自动--需额外操作)
3. [从零装一遍（新电脑最短路径）](#3-从零装一遍新电脑最短路径)
4. [它做了什么：进程、端口、文件](#4-它做了什么进程端口文件)
5. [它能做到什么：开箱即用 vs 需要额外行动](#5-它能做到什么开箱即用-vs-需要额外行动)
6. [和 DSH 的联动细节（点触 → 会话 → 气泡）](#6-和-dsh-的联动细节点触--会话--气泡)
7. [语音：朗读与语音输入](#7-语音朗读与语音输入)
8. [看屏幕 / 自己说话 / 换装](#8-看屏幕--自己说话--换装)
9. [换一个模型](#9-换一个模型)
10. [数据、隐私与安全](#10-数据隐私与安全)
11. [生命周期：启用即出现，退出即收尸](#11-生命周期启用即出现退出即收尸)
12. [卸载、升级、回滚](#12-卸载升级回滚)
13. [已知限制（别指望它做到的）](#13-已知限制别指望它做到的)
14. [排错速查](#14-排错速查)
15. [仓库结构与重新打包](#15-仓库结构与重新打包)
16. [许可与致谢](#16-许可与致谢)

---

## 1. 这不是什么（先划边界）

- **不是 Live2D 引擎**：渲染、动作编译、表情表都是「鲸语」（Jingyu Live2D Agent）在做，本包只给它套了一个透明窗口并接了 DSH。
- **不带模型、不带 Core、不带鲸语**：这三样是别人的版权物，本包**一律不分发**，只能自备（见 §2）。包里也没有 Electron 二进制、没有 `node_modules`。
- **不做开机自启**：不写注册表 `Run`、不放启动文件夹、不建计划任务。她的生死完全跟着 DSH 插件走。
- **不联网要数据**：除了首次启用时下载运行时（Electron / 可选 Python），运行期只在本机 `127.0.0.1` 上开端口，没有遥测、没有回调服务器。

---

## 2. 依赖三张表：自备 / 自动 / 需额外操作

### 2.1 必须你自己准备（本包不分发，也无法代你下载）

| 需要什么 | 具体要求 | 从哪来 | 怎么确认可用 |
|---|---|---|---|
| **鲸语 Jingyu Live2D Agent `1.4.0-beta.3`** | 目录里有 `server.py`、`web/app.mjs`、`web/engine.mjs`、`model_profile.py` | 作者仓库：**<https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent>** —— 在 Releases / 分支里找 **1.4.0-beta.3**。**该版本作者没有给出再分发许可**，所以只能你自己按作者条款获取；本包只提供 9 处补丁脚本，不含它的源码 | `node shell/patch/apply-jingyu.mjs --repo <鲸语目录> --check` 全绿（9/9）；或先 `python server.py` 用浏览器打开能出角色 |
| **Live2D 模型** | 一个目录，含 `*.model3.json`、`*.moc3`、贴图、`physics3.json`、可选 `Exp3/`、`Animation/` | 用你自己合法持有的模型；需要现成的话，作者在视频里给过配套模型和获取方式：**<https://www.bilibili.com/video/BV1KmxY66EZ3>**（**模型作者通常禁止再分发**，本包不带任何模型） | 官方 Cubism Viewer 能正常打开；`ls <模型目录>/*.model3.json` 有结果 |
| **Live2D Cubism Core** | 文件名必须是 `live2dcubismcore.min.js`（约 207 KiB） | 官方 SDK：<https://www.live2d.com/en/sdk/download/web/> | 放进 `<鲸语目录>/web/vendor/` 后，舞台能出画面；`Get-FileHash` 记下指纹方便换机比对 |

> Cubism Core 是 Live2D 的**专有软件**，只允许按官方 EULA 从官方渠道取得。任何「打包好的一键包」都违反它的许可，本包不提供。

### 2.2 装完插件就自动准备的（不需要你管）

| 东西 | 什么时候发生 | 装到哪 | 大小 |
|---|---|---|---|
| **Electron 运行时** | 首次启用、外壳第一次启动时后台下载（不阻塞 DSH 启动）。本机已有同版本会直接复制，不重下 | `%LOCALAPPDATA%\whale-pet\electron\electron.exe` | 约 240 MB（45.2.0） |
| **Python（兜底）** | 只有系统里一个 3.10+ 都探测不到时才下 | `<数据目录>\python\` | 约 11 MB（3.12.10 embeddable） |
| **配置默认值** | 首次启动自动写 11 个功能键 + 窗口位置等 | `~/.dsh/pets/<profile>/config.json` | 几 KB |
| **数据目录** | 自动挑一个**可写**的（见 §10.1），并把旧目录的配置/语音缓存迁过来 | `~/.dsh/pets/<profile>/` 优先 | 语音 wav 会慢慢长 |
| **TTS 服务（朗读用）** | 外壳启动时派生一个本地合成 worker，监听 `127.0.0.1:61945` | 无独立文件 | — |
| **DSH 会话与工作区** | 第一次点她时，在 DSH 里建/复用一个标题「桌宠互动」的会话；工作区「桌宠」按需创建 | DSH 自己的存储 | — |

### 2.3 装完还要「额外动一下」才能用的

| 功能 | 还需要什么 | 在哪做 |
|---|---|---|
| **朗读（她出声）** | Windows 要装有中文语音（默认 `Microsoft Huihui Desktop`）；菜单里「语音输出（回复时朗读）」要打开（默认关） | 右键她 → 语音 → 语音输出 / 音色 |
| **语音输入（按热键和她说话）** | DSH 里要启用**语音识别**并选中 **SenseVoice** provider（首次会下 231 MB 模型）；Windows 隐私设置里允许桌面应用用麦克风 | DSH 设置 → 语音识别；Windows 设置 → 隐私和安全性 → 麦克风 |
| **看屏幕** | 需要当前会话的模型**支持图片输入**（多模态）；屏幕截取走 PowerShell 脚本，仅 Windows | 右键她 → 互动 → 看屏幕（手动看一眼 / 自动） |
| **贴窗口（站到某个软件旁边）** | 需要填目标窗口标题里的**一段文字**（`config.json` 的 `dockTitle`，或设置面板），不同人窗口名不同 | 右键她 → 外观 → 贴窗口 |
| **换模型后的部位/表情** | 需要标定一份 `<模型目录>/pet-profile.json`；表情名/手势名通常还要按你的模型改 `src/preload.js` 顶部映射 | 见 §9 与 `docs/模型适配.md` |
| **换装 / 拆分** | 模型里得真有对应参数（本包自带的一套是「大肥鱼」模型的名字：脱鞋/裙子切换/体型…） | 右键她 → 外观 → 拆分 / 换装 |

---

## 3. 从零装一遍（新电脑最短路径）

> 全程在 **PowerShell**（普通终端）里跑，不要放在受限沙箱里——要写 `~/.dsh`、`%LOCALAPPDATA%`，还要起子进程。

**先把仓库拿到本地**（本仓库就是安装源，二选一）：

- 页面右上 **Code → Download ZIP**，解压到任意目录（路径里不带空格最省事）
- 或者克隆：`git clone https://github.com/baiz-zi/whale-pet-shell.git`

仓库自带 `dist/dsh-pet-bridge-0.2.8.tgz`，不用另外找安装包。下面所有命令都在这个目录里跑。

### 0）前置检查

- Windows 10/11 x64
- DSH Desktop 已装好并能正常进 Web 界面（实测版本 **0.2.1-rc.2**；其它版本可能对不上 Host API）
- 三样自备件就位：鲸语目录、模型目录、`live2dcubismcore.min.js` 已放进 `<鲸语>/web/vendor/`
  - 鲸语 1.4.0-beta.3：<https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent>
  - 模型（含作者视频里给的配套模型与获取方式）：<https://www.bilibili.com/video/BV1KmxY66EZ3>
  - Cubism Core：<https://www.live2d.com/en/sdk/download/web/>（放 `<鲸语>/web/vendor/`）
- 需要 `node`（**≥20**，与包里的 `engines` 一致）**或者** `dsh` 命令行（二选一，只用于装和体检；桌宠运行时不依赖系统 Node）
  - 没有 Node 就装一个 LTS：`winget install OpenJS.NodeJS.LTS`，或在 <https://nodejs.org> 下 LTS 版
- 你的 profile 名默认是 `desktop`。**如果你的不叫这个**，后面每条命令前加一句
  `$env:DSH_PROFILE="<你的 profile>"`，把路径里的 `desktop` 也换成它。

### 1）安装插件包

**推荐（这条路我们端到端实测过）**——在仓库/解压目录里：

```powershell
node scripts\pet-install.mjs            # 先看计划（dry-run）
node scripts\pet-install.mjs --yes      # 执行
```

> 只想要安装包、没有克隆仓库？从仓库文件页 `dist/dsh-pet-bridge-0.2.8.tgz` 下载，解包到任意目录，
> 然后用包里自带的脚本：`node <解包目录>\package\shell\scripts\pet-install.mjs --tgz <tgz 的完整路径> --yes`

**有 `dsh` 命令行也可以**（更方便，但我们这边没有 CLI，没法替你验证它是否顺手把插件登记进 bundles）：

```powershell
dsh plugin add .\dist\dsh-pet-bridge-0.2.8.tgz
node scripts\pet-install.mjs --check    # 装完务必验一下
```

安装脚本会做三件事，不碰别的东西：
1. 把 tarball 解包到 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-pet-bridge\`
2. 把包副本放到 `~/.dsh/dist/`，并把 profile 的依赖写成 `"dsh-pet-bridge": "file:…dsh-pet-bridge-0.2.8.tgz"`
3. 把 `dsh-pet-bridge` 补进 profile 的 `dsh.profile.bundles`

`--check` 里有一条 **「profile bundles 里有这个插件」**：用的是 `dsh plugin add` 的话，这条如果 ✘，再跑一次 `pet-install --yes` 补上即可（没有它会加载不到插件、桌宠不出现）。

> ⚠️ **不要**在这个 profile 里跑 `pnpm install`：`pnpm-lock.yaml` 里记录的是开发时的 `link:`，会把真实目录换回 junction，桌宠随之消失。

### 2）完整重启 DSH

插件是「DSH 启动时加载」的，装完必须重启一次。

### 3）跑首启向导（推荐，9 步）

装好后脚本在**已安装副本**里（不在解压出来的源码目录）：

```powershell
$pet = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-pet-bridge\shell"
node "$pet\tools\wizard.mjs"
```

九步分别做什么：

| 步 | 做什么 | 失败会怎样 |
|---|---|---|
| ① DSH 版本 | 读 `dsh --version`，不在 PATH 就记一条 warn，不拦 | 仅 warn |
| ② 鲸语 | 检查 `<repo>/server.py`、读 `beta.json` 版本 | 停在这一步，提示自己去下 1.4.0-beta.3 |
| ③ 打补丁 | 给鲸语打 **9 处** diff（见 §4.3），可 `--check` / `--revert` | 锚点对不上就报错，说明鲸语版本不对 |
| ④ 模型 | 找 `*.model3.json`，数 Exp3 / Animation | 拦下，让你填模型目录 |
| ⑤ Cubism Core | 查 `<鲸语>/web/vendor/live2dcubismcore.min.js` | 拦下 |
| ⑥ Python | 六级探测（`WHALE_PET_PYTHON` → DSH 运行时 → 自带 embeddable → `python` → `py -3` → 现下） | 现下兜底 |
| ⑦ Electron | 认两个位置（`%LOCALAPPDATA%\whale-pet\electron` 与旧数据目录），没有就下载 | 下载失败会带出原因 |
| ⑧ 写配置 | 补 `jingyuRepo` / `modelDir` / `pythonPath` 等，**只补空值，不覆盖你改过的** | — |
| ⑨ doctor | 跑 12 项体检 | 红项会给「怎么修」 |

也可以全自动（CI/复现用）：

```powershell
node "$pet\tools\wizard.mjs" --yes --json `
  --jingyu "D:\jingyu-live2d-agent" `
  --model  "D:\live2d-models\MyModel" `
  --core   "D:\jingyu-live2d-agent\web\vendor\live2dcubismcore.min.js" `
  --python "C:\Python312\python.exe"
```

### 4）再完整重启 DSH 一次

向导写完配置后必须再重启：**外壳可能在装插件那一刻就被 DSH 热加载起来了**，那时配置还是空的（`pet.log` 里会写 `config incomplete`），重启后才会用完整配置起鲸语舞台。

### 5）体检

```powershell
node "$pet\tools\doctor.mjs"                    # 12 项：✔ / ! 需人工 / ✘ 带「怎么修」
node scripts\pet-install.mjs --check            # 安装状态 8 项
```

正常时 doctor 是 **10 绿 / 2 需人工确认 / 0 红**（那 2 项是「语音识别 provider」和「麦克风权限」，它探测不到 DSH 内部设置和 Windows 隐私开关）。

### 6）验收（可照抄）

| # | 验什么 | 命令 | 期望 |
|---|---|---|---|
| A1 | 四件套在线 | `curl.exe -s http://127.0.0.1:61942/api/state`、`:61943/status`、`:61944/health`、`:61945/health` | 全 200。**注意 61942/61943 没有 `/health`**，别拿它探 |
| A2 | 桥 × 外壳同一份 | `:61944/health` 的 `desktop.pid` vs `:61943/status` 的 `pid` | 相同；`appRoot` 指向安装目录的 `shell` |
| A3 | 鲸语补丁 | `node "$pet\patch\apply-jingyu.mjs" --repo <鲸语> --check` | 9/9 ok |
| A4 | 舞台真在渲染 | `:61942/api/state` | `clients[].ready=true`，`driverStages` 含 `sticky` |
| A5 | 部位档案 | `:61943/status` 的 `profile`；`:61943/zone-selftest?per=20` | 精标；`missing` 空、`chars=27` |
| A6 | 气泡 | `POST :61943/say {"text":"验收"}` | 200，桌面出现气泡 |
| A7 | 换装/表情 | 右键 → 外观 → 拆分/换装 勾两项 | 立刻生效、可叠加、清空可复原 |
| A8 | 点触投会话 | 点她一下 | DSH 里「桌宠互动」收到「主人刚刚…」，并回话出气泡 |
| A9 | 朗读 | 菜单开「语音输出」后发一条短回复 | 出声 |
| A10 | 启用即出现 | 插件管理里启用（不重启） | 1–2 秒内出现 |
| A11 | 禁用即消失 | 插件管理里禁用（不重启） | 窗口消失、端口释放 |
| A12 | 禁用 + 重启不出现 | 禁用 → 完整重启 DSH | 四端口全静默、无残留进程 |
| A13 | 退出即收尸 | 启用状态完整退出 DSH | 桌宠消失，端口在 10 秒内全释放（0.2.4 实测 **2.2 秒**） |

---

## 4. 它做了什么：进程、端口、文件

### 4.1 运行时是四个进程 + 四个端口

```
DSH 主进程
 └─ 桥 dsh-pet-bridge（跑在 DSH 进程内，不是独立进程）…… 127.0.0.1:61944
      └─ 外壳 electron.exe（一个主进程 + 7~8 个子进程）… 127.0.0.1:61943（控制/气泡）、61945（TTS）
           └─ 鲸语 server.py（python）…………………… 127.0.0.1:61942（舞台）
                └─ dsh-watch.mjs / tts-worker.mjs（都是 electron 当 node 跑）
```

| 端口 | 谁在听 | 探活路径 | 用途 |
|---|---|---|---|
| 61942 | 鲸语（python，外壳拉起） | `GET /api/state` | Live2D 舞台页面与状态 |
| 61943 | 外壳 | `GET /status` | 情绪/气泡/尺寸/换装/语音等控制接口 |
| 61944 | 桥（在 DSH 进程里） | `GET /health` | 点触投递、会话列表、回声、看屏幕、语音输入 |
| 61945 | TTS worker（外壳派生） | `POST /tts` | 本地语音合成 |

**全部只绑 `127.0.0.1`**。端口被占（比如上次的非正常退出）时桥会报错并把原因写进日志。

### 4.2 它会写哪些文件

| 路径 | 内容 | 卸载时 |
|---|---|---|
| `~/.dsh/profiles/<profile>/node_modules/dsh-pet-bridge/` | 插件本体（含 `shell/` 全套） | 删 |
| `~/.dsh/profiles/<profile>/package.json` | 加一行 `file:` 依赖 + 一个 `bundles` 条目 | 撤回 |
| `~/.dsh/dist/dsh-pet-bridge-<ver>.tgz` | 包副本（依赖指向它） | 删 |
| `~/.dsh/pets/<profile>/` | `config.json`、`voice/`（朗读缓存）、`pet.log`、`watch.log`、Chromium 缓存 | `--purge-data` 才删 |
| `~/.dsh/pet-bridge.json` | 桥记住的会话 id（「桌宠互动」） | 删 |
| `~/.dsh/logs/pet-bridge.log` | 桥日志（投递、拉起、回声、错误） | 保留 |
| `%LOCALAPPDATA%\whale-pet\electron\` | Electron 运行时（约 240 MB） | `--purge-electron` 才删 |
| 鲸语仓库的 `web/app.mjs`、`web/engine.mjs`、`model_profile.py` | 被打了 9 处补丁，原文件备份成 `*.whale-pet-bak` | `--revert` 逐项还原 |

### 4.3 那 9 处补丁到底改了什么

鲸语本来是个「浏览器里的工作台」，本包需要它多提供几样东西，才给它打了这些补丁（全部可 `--check` 校验、`--revert` 逐项还原）：

| id | 作用 |
|---|---|
| `app:stage-mode` | 支持 `?stage=1`：去掉 UI，只留舞台（外加 search 定义与舞台 CSS） |
| `app:preserve` | `preserveDrawingBuffer`：让外壳能读到 alpha，做**像素级穿透** |
| `app:fps` | 锁帧（默认 60，`?fps=` 可调），避免高刷屏白烧 CPU |
| `app:clip-mask` | 遮罩缓冲 256 → 2048，修尾巴/发梢的蓝边毛边 |
| `app:expose` | 暴露 `__stageEngine`、指针订阅、`data-hit` 命中框（分区互动要用） |
| `app:fit` | 支持 `?fit=full`：外壳的「全身 / 近景」开关 |
| `engine:pointer` | 指针阶段：头 / 上身 / 前探 / 侧移 |
| `engine:sticky` | 常驻外观层（多槽位：不同参数可共存，同参数后者顶替）——换装/拆分的基础 |
| `model-profile:expressions` | `model_profile.py` 里导出 `profile.expressions`（表情名 → 参数表，23 项） |

> 补丁是**改你自己的鲸语副本**，不改官方仓库；不打补丁也能跑，但会缺像素穿透、分区命中、换装、全身/近景这些能力。

---

## 5. 它能做到什么：开箱即用 vs 需要额外行动

### 5.1 装完就能用（只要三样自备件齐）

| 能力 | 说明 |
|---|---|
| **透明置顶桌宠窗口** | 无边框、透明、置顶；点透明处穿透到下层窗口，点角色身上才算交互 |
| **像素级智能穿透** | 只认角色像素（依赖 `app:preserve` 补丁） |
| **拖动与热键** | `Alt + 左键` 拖动；`Ctrl+Alt+P` 显示/隐藏（没有托盘图标，这是叫回她的唯一入口） |
| **右键菜单** | 会话 / 动作 / 互动 / 语音 / 外观 / 情绪 / 设置 / 更多；面板一次开着一层层点，不会点一下就没 |
| **尺寸 / 帧率** | 预设小中大、滑杆微调、`Ctrl+滚轮` 在角色身上缩放；帧率 30/60/90/不限 |
| **指针追踪** | 全局鼠标位置持续喂给模型（视线、身体朝向） |
| **分区互动** | 头发/脑袋/脖子/胸口/腰/裙摆/腿/脚…各有反应和台词；同一处连点会「翻脸」 |
| **点触 → DSH 会话** | 一次点触 = 一条「（桌宠｜主人刚刚摸了摸你的脑袋）」投进专用会话，主会话不被打断 |
| **回话 → 桌面气泡** | 那个会话的回复回流成气泡；气泡位置可换（上/下/左竖/右竖） |
| **自己打字也冒泡** | 在**当前绑定**的会话里直接打字，回复同样出气泡 + 朗读（0.2.7 起，`echoAnyReply` 可关） |
| **情绪 / 表情 / 手势** | 菜单 8 种情绪 + 随机；HTTP/CLI 可让她做指定表情手势 |
| **换装 / 拆分** | 同模型内多槽位叠加、体型类互斥、可一键恢复默认 |
| **贴窗口** | 启动时/手动贴到指定窗口左右侧 |
| **控制接口 + CLI** | 61943 上 `POST /say`、`/mood`、`/size`、`/fit`、`/dock`、`/fps`、`/split` 等；`node shell/cli/pet.mjs say "…"` |

### 5.2 需要额外准备/设置才能用

| 能力 | 额外条件 | 说明 |
|---|---|---|
| **朗读（回声）** | 中文语音 + 菜单里打开；回复太长不念（默认 ≤80 字） | 合成要 3–10 秒，所以短句才念；合成期间气泡停在「…」 |
| **语音输入** | DSH 语音识别选 SenseVoice + 麦克风权限 | 热键说一句 → `/listen` → DSH 转文字 → 当普通消息投给桌宠会话 |
| **看屏幕** | 模型支持图片输入 | 手动「现在看一眼」或自动（有每小时/每天配额） |
| **自己说话** | 开启后配间隔/概率/每小时上限 | 两种模式：按会话人设即兴（耗 token）/ 本地台词池（0 token） |
| **贴窗口** | 填目标窗口标题片段 | 代码里不写死任何人的窗口名 |
| **换模型** | 标定 `pet-profile.json`，必要时改表情/手势映射 | 见 §9 |
| **换装/表情** | 模型真有对应参数 | 内置那套名字是按「大肥鱼」写的 |

---

## 6. 和 DSH 的联动细节（点触 → 会话 → 气泡）

1. 你点她 → 外壳判定命中部位（分区 + 动作词，比如「摸了摸」+「脑袋」）→ `POST 61944/event`。
2. 桥按**限流**决定要不要真的叫醒模型：
   - 同一部位 1.2 秒内连点 → 合并（她本地照样有反应，但不重复叫模型）
   - 每分钟最多 12 条，超了丢弃
3. 通过 `sessionController.prompt()` 投给一个**固定会话「桌宠互动」**（第一次点触时创建；工作区「桌宠」按需建）。
   —— 主会话完全不受影响，不会因为你摸她一下就在当前对话里凭空多出一条消息。
4. 模型回复 → 桥把 `say` 回推给外壳 → 桌面气泡（`echoVoice` 打开且够短时同时朗读）。
5. 你可以在右键菜单「会话」里**换绑**到任何一个已有会话（列表来自 DSH 当前工作区的会话，支持改名即时同步）。
6. **你自己在绑定会话里打字也算**：桥每 2.5 秒巡检一次绑定会话，出现新回复就冒泡 + 朗读（0.2.7 起；
   想只对点触冒泡就把 `echoAnyReply` 设成 `false`）。注意只有**当前绑定**的那一个会话会回声，别的会话不会。

**成本提醒**：每次真的投递 = 那个会话跑一轮 = 一次模型调用。限流和「自己说话」的配额就是为这个设的。

---

## 7. 语音：朗读与语音输入

### 7.1 朗读（她出声）

- 由外壳派生的本地 TTS worker 合成（Windows SAPI），默认音色 `Microsoft Huihui Desktop`，语速可调 0.8–1.2×。
- 两种模式：`script`（默认，本地 SAPI，61945）/ `browser`（渲染进程 `speechSynthesis`，多数机器上不可用）。
- 菜单：语音 → 语音输出（回复时朗读）、音色、语速、音量。
- 合成期间气泡显示「…」，合成好之后**文字、口型、声音同帧**出现。
- 没装中文语音时：`doctor` 第 9 项会报，换音色或装 Windows 语音包。

### 7.2 语音输入（和她说话）

- 前提：DSH 里启用语音识别并选 **SenseVoice**（首次 231 MB），Windows 允许麦克风。
- 热键说一句（`single`）或常开模式（`always`，回复完自动继续听）。
- 走 `POST 61944/listen`（base64 wav）→ DSH 的 `speechToText` 转文字 → 当普通用户消息投进桌宠会话。
- 麦克风权限在 DSH 设置和 Windows 隐私里；`doctor` 只能提示，探测不到。

---

## 8. 看屏幕 / 自己说话 / 换装

- **看屏幕**：PowerShell 截当前屏幕 → 作为图片消息投给会话（模型必须支持图片）。有手动/自动两档，自动有每小时、每天配额与静默时段，默认全关。
- **自己说话**：按间隔（1–120 分钟）掷概率（10–100%），有每小时上限；两种模式「按会话人设即兴」（耗 token）/「本地台词池」（0 token）。默认关。
- **换装/拆分**：外观 → 拆分/换装，多选可叠加；体型类互斥；「全部恢复默认」一键还原。也可以用 `POST :61943/split {"name":"脱鞋"}` / `{"clear":true}`。

---

## 9. 换一个模型

默认只保证「大肥鱼」那只（内置档案）。换模型三步：

1. **标定**：`node shell/tools/calibrate/make-kit.mjs --out paint-kit` → 按说明涂色 → `build-profile.mjs` 生成 `<模型目录>/pet-profile.json`
2. **放好**：把 `pet-profile.json` 放进模型目录（和 `*.model3.json` 同级）
3. **校验**：`GET :61943/zone-selftest?per=20` 的 `missing` 应为空；`/status` 的 `profile.status` 应为 `calibrated`

表情名、手势名、部位参数是**按模型写死**的，换模型通常要改 `shell/src/preload.js` 顶部的映射表。没有档案时会退化成「通用粗区」（大分区能用，细分部位不准），不会崩。

详见 `docs/模型适配.md`。

---

## 10. 数据、隐私与安全

### 10.1 数据目录（自动挑第一个**可写**的）

1. `WHALE_PET_DATA` 环境变量（你自己指定）
2. `~/.dsh/pets/<profile>/` ← 默认
3. `%LOCALAPPDATA%\whale-pet\<profile>\`
4. `<插件目录>/data/`

换目录时会把旧目录的 `config.json` 和 `voice/` 迁过来（只迁一次，不覆盖新配置）。**这就是为什么受限环境里也能跑起来**：探测到写不进去会自动降级，而不是崩在启动。

### 10.2 隐私

- 运行期**不联网**（除了首次下载 Electron/可选 Python，以及你自己触发的模型调用）。
- 所有 HTTP 只绑 `127.0.0.1`；**没有鉴权** —— 同一台机器上任何程序都能调 61942–61945 让她说话、读状态。多用户机器请注意。
- 会进模型的内容：点触文案（「主人刚刚…」）、你发的语音转写文字、看屏幕时的截图、以及她的回复。这些都发生在**你自己的 DSH 会话**里，遵循 DSH 的模型与计费设置。
- 日志里有本机路径、部位名、投递结果；不含密钥。

### 10.3 安全建议

- 别把 61942–61945 暴露到公网（默认只绑回环，别改）。
- 鲸语是第三方无 LICENSE 的代码，本包只给它打补丁；它的安全性由原作者决定，建议只在本机跑。

---

## 11. 生命周期：启用即出现，退出即收尸

| 动作 | 结果 |
|---|---|
| 插件**启用** | DSH 启动时桌宠跟着出现（首次先下 Electron，后台跑） |
| 插件**禁用** | 立刻退出并释放 61942–61945；之后重启 DSH 也不会出现 |
| **DSH 退出**（正常或强杀） | 外壳、鲸语、TTS、watcher 一起收掉，不留孤儿、不占端口（实测 **2.2 秒**） |
| 电脑重启 | 不会自己冒出来（没有自启）；开 DSH 才会 |
| 热切换「禁用 → 启用」 | 1 秒内消失/出现；同进程重复启用会先关旧实例，不会双实例抢端口（`EADDRINUSE` 已修） |

---

## 12. 卸载、升级、回滚

### 12.1 卸载（只删插件装出来的东西）

```powershell
node scripts\pet-uninstall.mjs                        # dry-run，先看计划
node scripts\pet-uninstall.mjs --yes                  # 保留数据（config/语音缓存）
node scripts\pet-uninstall.mjs --yes --purge-data     # 连数据一起删（真正的从零）
node scripts\pet-uninstall.mjs --yes --purge-data --purge-electron   # 连 Electron 一起删（下次重下 240 MB）
```

> 仓库删掉了也能卸载：脚本也在已安装副本里 ——
> `node "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-pet-bridge\shell\scripts\pet-uninstall.mjs" --yes`

**只想清语音缓存**：删掉 `<数据目录>/voice/` 里的 `*.wav` 即可（配置和会话不受影响；缓存会自己重建）。

**绝不碰**：鲸语仓库（补丁请用 `apply-jingyu.mjs --revert` 单独还原）、模型目录、Cubism Core、DSH 本体。

### 12.2 升级

```powershell
dsh plugin update dsh-pet-bridge      # 或再来一次 plugin add <新 tgz>
# 没有 CLI：node scripts\pet-install.mjs --yes
# 然后完整重启 DSH
```

升级只换 `node_modules` 里的代码，`~/.dsh/pets/<profile>/` 里的配置和语音缓存保留。

### 12.3 回滚到开发安装（`link:`）

只有在改代码调试时才需要：删掉 `node_modules\dsh-pet-bridge`，建一个指向源码的 junction，并把 profile 依赖改回 `link:`。

---

## 13. 已知限制（别指望它做到的）

- **只在 Windows 实测**：透明窗口用 `WS_EX_LAYERED`；全屏独占游戏会盖住她。
- **版本绑定**：适配 DSH **0.2.1-rc.2** 的 Host API 与鲸语 **1.4.0-beta.3** 的文件结构。DSH 大版本升级、鲸语改版都可能让桥或补丁失效（补丁 `--check` 会直接报锚点缺失）。
- **没有托盘图标**：隐藏后只能用 `Ctrl+Alt+P` 叫回来。
- **表情/手势/换装名是特定模型的**：换模型要改映射（§9）。
- **模型参数限制**：模型没有髋/腰参数就折不下去。
- **多显示器/DPI**：贴窗口按窗口矩形算；极端缩放组合可能要手动挪一次。
- **语音输入依赖 DSH 的 SenseVoice**：本包不做转写。
- **同一时间只跑一个实例**：绑固定端口，第二个 DSH/profile 同时开她会起不来。
- **profile 名默认 `desktop`**：安装/体检脚本认环境变量 `DSH_PROFILE`，但桥的「桌宠」工作区路径默认写成
  `~/.dsh/profiles/desktop`（还没跟着 profile 走）。换 profile 名时，在插件自己的 `cordis.patch.yml` 里加一行
  `petWorkspacePath: C:/Users/<你>/.dsh/profiles/<你的 profile>` 即可。
- **不做开机自启**（见 §1）。

---

## 14. 排错速查

| 症状 | 原因 | 处理 |
|---|---|---|
| 61942/61943「静默」 | 它们没有 `/health` | 61942 用 `/api/state`，61943 用 `/status` |
| 重启后桌宠不来，`desktop.error` 只有一句 | 可能是 Electron/python 起不来 | 看 `~/.dsh/logs/pet-bridge.log` 与 `~/.dsh/pets/<profile>/pet.log` |
| `desktop.error` 写「配置还不完整」 | 装插件时被热加载，配置还没写 | 完整重启 DSH |
| 数据目录写不进去（0x5） | 受限环境 | 会自动降级（§10.1）；也可设 `WHALE_PET_DATA` |
| 找不到 Electron | 包里不含二进制 | `node shell/tools/install-electron.mjs`（本机有就复制，不重下） |
| 装完在 profile 里跑了 `pnpm install` 后桌宠没了 | lock 里是 `link:`，把真实目录换回 junction | 重跑 `pet-install.mjs --yes`；不要跑 pnpm |
| `tar (child): Cannot connect to C: resolve failed` | 在 git-bash 里跑安装脚本，PATH 上的 GNU tar 把 `C:` 当远程主机 | 改用 PowerShell（用 Windows 自带 bsdtar） |
| 向导第 7 步报 Electron 下载失败但 Electron 明明在 | 0.2.4 已修（旧版只认旧位置） | 升级到 0.2.4+；旧版可加 `--electron <exe>` |
| 点她没反应 | 桥/外壳不是同一实例 | 看 `/health` 的 `desktop.status`；完整重启 DSH |
| 语音不响 | ① 没开朗读 ② 没中文音色 ③ 回复超过 80 字 ④**安装形态不对**（装着 junction/开发副本，配置里的 TTS 脚本路径失效） | 菜单开「语音输出」；`doctor` 第 9/10 项；`/status` 看 `voice.tts` 是否为 true；`pet-install --check` 看「安装目录是真实目录」「运行中的外壳来自安装副本」两条 |
| 在会话里打字，桌面没气泡 | 那个会话不是**当前绑定**的桌宠会话（回声只跟绑定会话） | 右键 → 会话 → 点它；`/health` 的 `petSessionId` 就是当前绑定的 |
| 语音输入 503 | DSH 没选 SenseVoice | DSH 设置 → 语音识别 |
| 改名后菜单里名字不更新 | 0.2.5 已修（旧版 15 秒缓存 + 8 秒轮询） | 升级到 0.2.5+ |

---

## 15. 仓库结构与重新打包

```
whale-pet-shell/                ← 源码（MIT）
├── src/                        外壳：窗口/气泡/菜单/语音/面板/穿透
│   ├── config.js               配置 + 数据目录探测 + Python 探测
│   ├── main.js                 主进程：生命周期、HTTP 接口、菜单、IPC
│   ├── preload.js              舞台注入：表情/手势/部位映射
│   └── pet-profile*.js/json    模型档案（精标/内置/通用三态）
├── bridge/dsh-pet-bridge/      桥：DSH 插件（投递、回声、会话、生命周期）
├── patch/apply-jingyu.mjs      鲸语 9 处补丁（--check/--revert/--json）
├── tools/                      wizard / doctor / install-electron / install-python / calibrate / TTS
├── scripts/                    pack-plugin / verify-bundle / pet-install / pet-uninstall
├── cli/pet.mjs                 命令行控制
├── dist/dsh-pet-bridge-0.2.8.tgz + SHA256SUMS.txt    ← 要分发的东西
└── docs/                       模型适配 / 设置面板截图
```

重新打包（改完源码后）：

```powershell
node scripts\pack-plugin.mjs      # → .build/dsh-pet-bridge-<version>.tgz
node scripts\verify-bundle.mjs    # 18 项结构自证（红线：不含模型/Core/鲸语/Electron/node_modules）
```

`verify-bundle` 会明确检查「包里没有 Cubism Core、没有鲸语、没有模型、没有 node_modules、体积 < 2 MB」——这几条是分发红线。

---

## 16. 许可与致谢

| 组件 | 许可 | 是否随本包分发 |
|---|---|---|
| 本包（外壳 + 桥，含对上游 `whale-pet-shell` 的大量改动） | **MIT**（见 `LICENSE`） | ✅ 分发 |
| Electron 运行时 | MIT | ❌ 首次启用时下载 |
| 鲸语 Jingyu Live2D Agent | 作者未给再分发许可 | ❌ 你自备；本包只发补丁脚本 |
| Live2D 模型 / 角色素材 | 各模型作者条款（多禁止再分发） | ❌ 你自备 |
| Live2D Cubism Core | Live2D 专有 EULA | ❌ 你自备 |
| PixiJS / pixi-live2d-display | MIT | ❌ 属于鲸语，不由本包分发 |

完整分类见 `THIRD-PARTY.txt` 与 `许可.md`。
