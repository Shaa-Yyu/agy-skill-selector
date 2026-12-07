# Antigravity Skill Selector · 快捷技能选择器

[简体中文](./README.md) | [English](./README.en.md)

[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8%2B-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![MCP App](https://img.shields.io/badge/MCP_App-aux__pane-2563EB)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Antigravity Skill Selector** 是一个面向 Google Antigravity 的官方插件（Plugin + MCP App）。它在右侧辅助栏（`aux_pane`）提供一个精简的 **Skill 下拉选择器**，自动发现来自工作区、全局配置、已安装插件及内置目录的所有 Skills，支持搜索、来源筛选、星标置顶收藏、多选，并通过官方 `app.updateModelContext()` 自动挂载为原生聊天输入框的 **Context Pill（上下文胶囊）**，同时支持一键触发发送。

---

## 核心特性

- **全来源自动发现与优先级去重**：
  按 Antigravity 官方优先级扫描并去重（同名时高优先级覆盖低优先级）：
  1. **工作区 (`workspace`)**：当前工作区（支持向上追溯 `.git` 根目录）及 Antigravity 已注册项目（`~/.gemini/config/projects/*.json`）下的 `.agents/skills`、`.agent/skills`、`_agents/skills`、`_agent/skills`（支持 MCP `roots/list`）。
  2. **全局 (`global`)**：`~/.gemini/config/skills/*/SKILL.md`
  3. **插件 (`plugin`)**：`~/.gemini/config/plugins/*/skills/*/SKILL.md`
  4. **内置 (`builtin`)**：`~/.gemini/antigravity/builtin/skills/*/SKILL.md`
- **多选下拉与原生 Context Pill 联动**：
  勾选一个或多个 Skill 后，实时调用 `app.updateModelContext()` 生成精简的混合激活指令（含 `SKILL.md` 绝对路径与摘要），自动显示在输入框顶部作为上下文胶囊。
- **搜索、分类与持久化收藏**：
  支持关键字实时过滤、按来源标签切换、星标置顶收藏（`★`）与最近使用排序；偏好通过跨进程文件锁原子持久化在 `${PLUGIN_DATA}/preferences.json`。
- **一键触发与详情速览**：
  支持点击「详情」只读预览 `SKILL.md` 正文摘要，点击「一键触发」通过 `app.sendMessage()` 直接发起激活指令；对纯文本 CLI 客户端自动降级为可读文本列表并隐藏 UI 元数据。
- **自包含单文件打包 & 安全隔离**：
  前端通过 Vite + `vite-plugin-singlefile` 打包为单个无外部 CDN 依赖的 HTML；服务端通过 `esbuild` 打包为自包含 ESM 产物，安装到任意隔离目录无需额外 `npm install`。严格执行工作区根边界校验、ID 白名单访问与防符号链接/TOCTOU 校验。

> **关于 UI 位置的说明**：Antigravity 插件/MCP App 规范未开放向原生聊天输入框底栏（如 `Auto ∨` 旁）直接注入 DOM 控件的接口。本插件采用官方标准的 `aux_pane` 辅助栏 + `updateModelContext()` Context Pill 联动方案，确保客户端升级零破坏、安全合规。

---

## 快速安装与使用

### 前置要求
- **Node.js >= 20**（推荐 v22+）
- **Antigravity Desktop / IDE**

### 1. 构建与一键安装到本地 Antigravity

```bash
git clone https://github.com/<your-username>/agy-skill-selector.git
cd agy-skill-selector

npm install
npm run build
npm run install:plugin
```

`npm run install:plugin` 会：
1. 校验构建产物与 `plugin.json` / `mcp_config.json` 完整性；
2. 在隔离临时目录启动真实 stdio MCP 握手自检（`initialize` → `tools/list` → `resources/read`）；
3. 原子安装到 `~/.gemini/config/plugins/skill-selector/`（Windows 下如遇运行中 MCP 占用目录会自动安全原地更新）。

### 2. 在 Antigravity 中打开
1. 在 Antigravity 右侧辅助面板点击 **`+`** 菜单，选择 **`Skill Picker`**；或在对话中直接输入「打开 Skill Picker」。
2. 勾选需要的 Skills，它们会自动挂载到你的下一条消息上下文；点击 **「一键触发」** 即可立即激活执行。

---

## 开发与测试命令

```bash
# 类型检查（服务端 + 前端）
npm run typecheck

# 运行全部单元测试与集成测试（8 个测试文件，45 项用例，不依赖预构建产物）
npm test

# 启动本地独立浏览器预览（http://localhost:4173，带模拟宿主检查器）
npm run dev:app

# 完整构建（服务端 JS + 单文件 HTML + 自包含插件包 dist-plugin/）
npm run build
```

---

## 目录结构

```text
agy-skill-selector/
├── plugin/                         # Antigravity 插件清单、图标、引导 Skill 与 MCP 配置模板
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── assets/logo.svg
│   └── skills/skill-selector/SKILL.md
├── src/
│   ├── shared/types.ts             # 前后端共享类型与 MCP 资源常量
│   ├── server/                     # 本地 stdio MCP Server 核心
│   │   ├── index.ts                # CLI 参数解析与 stdio 入口
│   │   ├── mcpServer.ts            # 工具/资源注册、能力协商、授权边界与载荷预算
│   │   ├── skillScanner.ts         # 4 来源发现、优先级去重、项目发现与安全读取
│   │   ├── frontmatterParser.ts    # YAML frontmatter 解析（支持多行/引号/CRLF）
│   │   ├── preferencesStore.ts     # 跨进程文件锁 + 原子持久化
│   │   └── contextBuilder.ts       # 混合上下文文本与快捷指令构造
│   └── app/                        # 单文件 MCP App 前端 UI
│       ├── index.html
│       ├── styles.css
│       ├── hostBridge.ts           # ext-apps SDK 桥接与独立预览 Mock 桥接
│       ├── ui.ts                   # 下拉控制器、多选同步与增量偏好队列
│       └── main.ts
├── scripts/
│   ├── build-plugin.mjs            # 构建自包含 dist-plugin/（esbuild + vite-plugin-singlefile）
│   └── install-plugin.mjs          # 事务化本地插件安装脚本（含真实 stdio 预检）
└── tests/                          # Vitest 单元测试与 MCP 协议/打包集成测试
```

---

## MCP 工具与资源契约

| 类型 | 名称 / URI | 可见性 | 说明 |
| :--- | :--- | :--- | :--- |
| Resource | `ui://skill-selector/app.html` | Host | 单文件自包含 HTML（`text/html;profile=mcp-app`） |
| Tool | `open_skill_picker` | Model + App | 打开 `aux_pane` 面板并返回初始 Skill 列表（纯文本客户端返回可读列表） |
| Tool | `app_list_skills` | App-only | 按工作区/关键字/来源刷新列表与偏好 |
| Tool | `app_get_skill_detail` | App-only | 按已扫描 ID 白名单安全读取 `SKILL.md` 摘要 |
| Tool | `app_save_preferences` | App-only | 保存收藏（支持增量 `pinDelta`）与默认筛选器 |
| Tool | `app_build_context` | App-only | 生成上下文文本与快捷提示并更新最近使用记录 |

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
