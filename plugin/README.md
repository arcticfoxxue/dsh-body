# dsh-huilan-pet · 「身体」DSH 插件

把回澜的身体接到 DeepSeek Harness：触摸/语音 → DSH 会话 → 短回复气泡 + 自定义 IndexTTS2 发声；同时把身体的显隐、情绪、作息和外观控制接到 DSH 设置页与工具里。

## 能力

- **会话桥**：本地 `127.0.0.1:61944`。默认绑定主会话，也可在设置页选择其它会话（自动过滤归档）或独立会话。
- **触摸**：外壳右键角色直接 POST `/event`；桥把触摸部位和动作转成短提示，向当前会话取一句回复，再发给外壳 `/say`（气泡 + voice worker）。
- **DSH 工具** `huilan_pet`：`status/set/mood/action/say/stockings/show/hide/menu_list/menu_click/sessions/select/chat/api/bind/reload/restart`。
- **外部 HTTP API**：`/v1/commands`，Bearer Token 自动生成在 `<dataDir>/integration-token`；命令 `speak/show_message/perform/mood/action/pet/show/hide/chat/stop`。只监听回环地址。
- **生活接口**：作息读取 `dsh-world` 的 `world.json`（或自定义 JSON）；心情读取 `dsh-mood`；语音指向 IndexTTS2 兼容地址。可在客户端设置下拉切换。
- **设置页**：`client.js` 自注册为「设置 → 身体」，不修改 DSH 源码。
- **生命周期**：按需拉起 `app` 的 TTS worker / Electron 外壳，并把父 PID 传给它们；停用插件或 DSH 退出时一并收走。

## 安装与配置

见仓库根 [README](../README.md)。最简：

1. 把本目录放入 DSH profile 的 `vendor/dsh-huilan-pet`；
2. 把 `cordis.patch.yml` 的条目并入 profile 的 `cordis.patch.yml`；
3. 确保 profile 的 `dsh.profile.bundles` 包含 `dsh-huilan-pet`；
4. 准备 `app/`、`engine/`、模型与 IndexTTS2，设置 `HUILAN_BODY_PET_DIR` / `HUILAN_BODY_ELECTRON_EXE` 等环境变量或 cordis 配置。

所有可变数据（`bridge.log`、Token、`interfaces.json`、`config.json` 副本等）都在 `dataDir`，默认 `%USERPROFILE%\.dsh\huilan-body-data`。**不要把 dataDir 或 Token 提交到 Git。**

详细接口与实现说明：`docs/DETAIL.md`。
