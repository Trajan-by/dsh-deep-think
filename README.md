# dsh-deep-think

[![CI](https://github.com/Trajan-by/dsh-deep-think/actions/workflows/ci.yml/badge.svg)](https://github.com/Trajan-by/dsh-deep-think/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Trajan-by/dsh-deep-think)](https://github.com/Trajan-by/dsh-deep-think/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-3c873a.svg)](package.json)

DeepSeek Harness (DSH) 插件：**运行中在输入框上方实时显示深度思考卡片**（自动翻译成中文，可切原文），回合结束即关闭；**每个已结束回合在对话尾部保留「已深度思考（用时 N 秒）」回顾**，可展开查看该回合随会话日志保存的思考过程。网页端与手机端共用同一套界面。

![界面预览](docs/preview.svg)

> 上图为 SVG 绘制的界面示意图，不含真实会话数据；实际配色跟随 DSH 主题。

## 功能

- **运行中实时思考卡片**：位于输入框上方，流式显示当前回合的思考内容；回合结束（进程结束）后卡片自动关闭，不再停留，避免栏位跳动。
- **自动中文翻译**：宿主调用当前会话的默认模型，以关闭思考模式的方式快速翻译（仅接受完整 `stop` 结果，截断译文不会缓存）；支持「中文 / 原文」分段切换，偏好保存在浏览器本地。
- **回合尾部思考回顾**：每个已结束回合在对话尾部显示一行「已深度思考（用时 N 秒）」，点击展开查看该回合的思考过程（中文 / 原文可切换）。优先读取界面快照；快照中没有时从宿主会话日志回退读取（`GET /deep-think/api/history`），因此历史回合也可回看。
- **与进度字幕融合**：当 `dsh-progress-caption` 的进度条紧邻卡片下方时，两者合并为同一张圆角卡片（`:has` 样式），不再出现两条冗余浮条。
- **贴近 DSH 默认风格**：使用 DSH 设计 token（中性表面、细边框、圆角、字号与焦点环），适配窄屏/移动端与 `prefers-reduced-motion`。
- **本地优先与隐私**：翻译缓存与偏好只保存在本机（`$DSH_HOME/deep-think/translations.json` 与 `localStorage`），不向外部服务上传会话内容；翻译请求只走 DSH 已配置的模型提供方。

## 安装

插件以 DSH bundle 形式提供（见 `package.json` 的 `dsh` 字段与 `cordis.patch.yml`），需要 DSH `0.2.0-rc.2` 或更新版本。

**方式一：从源码安装（插件管理器 / `install_bundle`）**

```bash
git clone https://github.com/Trajan-by/dsh-deep-think.git
```

然后在 DSH 插件管理器中安装该目录（agent 可调用 `plugin_manager` → `install_bundle`，`target` 填克隆下来的目录）。

**方式二：手动链接到 profile（开发/调试）**

```bash
# 在 DSH profile 目录下（示例路径按你的环境调整）
npm install --no-save link:<仓库目录>
```

并在该 profile 的 `cordis.patch.yml` 中引用本插件（本仓库的 `cordis.patch.yml` 会按包名注册一行）：

```yaml
- id: dsh-deep-think
  name: dsh-deep-think
```

> 也可以直接使用插件管理器安装，管理器会自动登记 bundle 行。

## 更新

```bash
cd dsh-deep-think && git pull
```

然后重启 DSH（或在插件管理器里重新加载 profile bundle）。浏览器端代码支持热加载，通常刷新页面即可生效；宿主 `index.js` 的改动需要重启宿主进程。

## 卸载

1. 在 DSH 插件管理器中卸载 `dsh-deep-think`（或从 profile 配置中移除对应的引用）。
2. 可选：删除本地缓存与偏好：

   ```bash
   # 翻译缓存（按你的 DSH_HOME 调整）
   rm -f "$DSH_HOME/deep-think/translations.json"
   ```

   浏览器偏好键：`localStorage["dsh-deep-think:mode"]`。

## 兼容性

| 项目 | 要求 |
| ---- | ---- |
| DSH | `0.2.0-rc.2` 及以上（Web 端与手机端共用界面） |
| 运行环境 | 插件运行在 DSH 宿主内；开发与测试需要 Node.js 20+ |
| 依赖 | 零运行时依赖、零开发依赖（测试使用 Node 内置 `node:test`） |
| 语言 | 简体中文 / English 界面文案（跟随 DSH locale） |

## 接口

插件在宿主注册三个本地 HTTP 路由（由 DSH Web 服务提供，同源访问）：

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET | `/deep-think/api/ping` | 健康检查：插件版本、缓存条数、当前解析到的模型路由 |
| POST | `/deep-think/api/translate` | 请求体 `{ text, sessionId? }`；返回 `{ ok, text, cached }` 或 `{ ok: false, error }` |
| GET | `/deep-think/api/history?session=<sessionId>` | 返回该会话各回合的思考记录（按回合升序，含起止时间与是否结束） |

## 开发与测试

```bash
npm run check   # 语法、JSON/YAML/XML(SVG)校验、打包字段/版本一致性/隐私检查
npm test        # 零依赖测试（node --test）
npm run ci      # check + test（CI 使用同一入口）
```

项目结构：

| 路径 | 说明 |
| ---- | ---- |
| `index.js` | 宿主插件：翻译缓存、模型调用串行队列、历史读取与 HTTP 路由 |
| `client.js` | 浏览器插件：实时思考卡片、回合尾部回顾、中文翻译与 DSH 风格样式 |
| `cordis.patch.yml` | bundle 清单（按包名注册插件行） |
| `test/` | 宿主与客户端测试（`node:test`，无外部依赖） |
| `scripts/check.mjs` | 工程化检查脚本 |
| `docs/preview.svg` | README 界面预览示意图 |

CI 见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)：Node.js 20 / 22 矩阵运行 `npm run check` 与 `npm test`。

## 参与贡献

欢迎提交 Issue 和 Pull Request！请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。报告安全问题时请使用私有漏洞报告渠道，见 [SECURITY.md](SECURITY.md)。

## License

[MIT](LICENSE) © 2026 Trajan-by

---

## English summary

**dsh-deep-think** is a plugin for [DeepSeek Harness](https://github.com/deepseek-ai): while a turn is running it shows a live reasoning card above the composer, automatically translated into Chinese with a Chinese / Original toggle. When the turn finishes, the live card closes and a per-turn review row ("已深度思考（用时 N 秒）") remains at the end of that turn in the conversation, expandable to read the reasoning saved with the session log. The plugin uses DSH design tokens, works on desktop and mobile, stores only local translation cache and preferences, and has zero runtime dependencies. Requires DSH `0.2.0-rc.2`+; development and tests need Node.js 20+. Run `npm run ci` to validate locally. Licensed under MIT.
