# Whale Pet for DeepSeek Harness (`dsh-pet-bridge`)

A Live2D desktop pet for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH):
a transparent always-on-top Electron window rendering a Live2D "stage", plus a DSH plugin (bridge)
that turns touches into messages in a dedicated DSH session and the model's replies into desktop bubbles.

**Version 0.2.8** · tested on Windows 11 + DSH Desktop 0.2.1-rc.2 · ~374 KB package, zero npm dependencies.

> **This English file is only a summary. [`README.md`](README.md) (Chinese) is the authoritative, detailed guide** —
> it covers prerequisites, the 9-step wizard, process/port layout, capabilities, privacy, limits and troubleshooting.

## You must supply these yourself (not distributed)

| Item | Where to get it | How to verify |
|---|---|---|
| **Jingyu Live2D Agent `1.4.0-beta.3`** | Author's repo: **<https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent>** — grab **1.4.0-beta.3** (no redistribution license; this package ships only a 9-hunk patch script) | `node shell/patch/apply-jingyu.mjs --repo <dir> --check` → 9/9 ok |
| **A Live2D model** | Your own licensed copy (`*.model3.json` + moc3 + textures); the author's video also points at matching models: **<https://www.bilibili.com/video/BV1KmxY66EZ3>** (models are usually not redistributable) | Opens in Cubism Viewer |
| **Live2D Cubism Core** `live2dcubismcore.min.js` | Official SDK <https://www.live2d.com/en/sdk/download/web/> | Placed in `<jingyu>/web/vendor/` |

Electron (~240 MB) and, when needed, a Python embeddable runtime are downloaded on first use — never part of the package.

## Install

```powershell
dsh plugin add .\dist\dsh-pet-bridge-0.2.8.tgz
# no dsh CLI?  node scripts\pet-install.mjs --yes
# then fully restart DSH
```

First-run wizard (9 steps: DSH version → Jingyu → patch → model → Core → Python → Electron → config → doctor):

```powershell
$pet = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-pet-bridge\shell"
node "$pet\tools\wizard.mjs"     # health check: node "$pet\tools\doctor.mjs"
```

Restart DSH once more after the wizard — the shell may have been hot-loaded before the config existed.

## What it can do

Out of the box: transparent click-through window, pixel-accurate hit testing, drag (`Alt+LMB`), show/hide hotkey
(`Ctrl+Alt+P`), right-click menu, size/FPS control, pointer tracking, per-body-part reactions, touch → message in a
dedicated "桌宠互动" session, replies → desktop bubbles, moods/expressions/gestures, outfit "splits", dock next to a
chosen window, local HTTP control API + CLI.

Needs extra setup: reply text-to-speech (Windows Chinese voice + menu toggle), voice input (DSH SenseVoice + mic
permission), screen looking (vision-capable model), self-talk quotas, `pet-profile` calibration for a new model.

Lifecycle: enable → appears; disable → gone; DSH exit → everything reaped (measured 2.2 s), no orphans, no auto-start.

## Limits

Windows only; pinned to DSH 0.2.1-rc.2 and Jingyu 1.4.0-beta.3; expression/gesture names are model-specific;
one instance at a time; no tray icon (hidden pet comes back with `Ctrl+Alt+P`).

## License

MIT for this package (`LICENSE`). Electron: MIT (downloaded at runtime). Jingyu, the Live2D model and Cubism Core are
**not** distributed here and remain under their own terms. See `THIRD-PARTY.txt` and `许可.md`.
