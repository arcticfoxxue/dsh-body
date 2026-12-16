# 第三方来源与许可

`dsh-body` 是在两个开源项目之上继续改造的个人项目。感谢原作者和贡献者。

| 目录 | 上游 | 许可 | 本仓库的改动 |
|---|---|---|---|
| `app/` | [whale-pet-shell](https://github.com/baiz-zi/whale-pet-shell) 0.2.8 | MIT，原许可保留在 `app/LICENSE`、`app/THIRD-PARTY.txt`、`app/许可.md` | 自定义 IndexTTS2 worker（无 SAPI 回退）、指针/拖动/右键互动、分区触摸适配、丝袜控制器接线、外部心情让位、父子进程生命周期、许多设置项 |
| `engine/` | [Jingyu Live2D Agent](https://github.com/InariNGT-Official/jingyu-live2d-agent) 1.4.0-beta.3 源码 | MIT，见 `engine/licenses/` 与 `engine/THIRD-PARTY.txt` | 动作标题/元信息、贴合模型的参数目录、60fps 自定义渲染补丁、指针/身体/表情驱动、丝袜服装互动模块；去除了个人运行资产 |
| `plugin/` | 本项目新增 | MIT | DSH 会话桥、触摸/语音入口、作息/心情提供方、外部 API、设置页、DSH 工具 |

`engine/licenses/` 还列出了其依赖的 PIXI.js、Cubism Web Framework、pixi-live2d-display、SpoutGL 等第三方许可。

**不包含在开源许可内、也不在本仓库中的内容：**

- 角色模型（`.moc3`、贴图、`.model3.json` 等）及其角色美术；请从原作者处获取并遵守其使用条款。
- Live2D Cubism Core（`live2dcubismcore.min.js`）；请从 Live2D 官方获取并接受其许可。
- IndexTTS2 模型权重、参考音频、IndexTTS2 服务实现。
- 本机用户的声音采样、运行数据、访问令牌和截图。

本仓库的根目录 `LICENSE` 覆盖本项目新增的插件与改编部分；上游保留各自原许可。
