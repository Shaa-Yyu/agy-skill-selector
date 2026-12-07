# Code Review Report (`docs/REVIEW.md`)

> Generated deterministically by `codex-bridge` from Codex read-only structured review output.

## 元信息

- **Run ID**: `agy-skill-selector-20261207135050-10f59d`
- **Review Round**: 1
- **Branch**: `dual-ai/skill-selector-v1`
- **Base Commit**: `f8f277b028873baf04be5b4a62bc3e260a82b641`
- **Reviewed HEAD**: `87ebeb0e244392816091d5ae9391af8e7a79a9b5`
- **Codex Model**: `gpt-6.2-sol`
- **Codex Session ID**: `01a250e7-fa34-7960-bec8-584e7056b86a`
- **Verdict**: `changes_requested`
- **Open Findings**: Critical=0, High=3, Medium=12, Low=2 (Total Open=17)
- **Updated At**: 2026-12-07T14:34:14.193Z

## 审查摘要

已只读审查 `dual-ai/skill-selector-v1` 的 `87ebeb0e244392816091d5ae9391af8e7a79a9b5`，工作树干净。发现 3 项 High、12 项 Medium、2 项 Low。独立通过前后端无输出类型检查，并通过现有 Windows 构建产物的 stdio 检查确认 `ui://` URI、MIME、`aux_pane`、空参数和 app-only 元数据符合约定。前端监听器在连接前注册。现有 HTML 为 302,047 字节，未引用外部脚本或样式。内存验证重现了错误发送、工作区状态混用、筛选和收藏问题。后端测试包含真实文件系统和 MCP 交互。受全程只读约束，本次没有重跑会创建文件的测试、构建和安装，也没有实测 Antigravity 桌面宿主或 POSIX。协议及安装行为依据 [Antigravity MCP Apps 文档](https://antigravity.google/docs/mcp-apps/) 和 [插件构建文档](https://antigravity.google/docs/build-plugins/) 核对。

## 问题清单

| ID | Severity | File | Problem | Impact | Suggestion | Verification | Status |
|---|---|---|---|---|---|---|---|
| APP-01 | High | `src/app/ui.ts:530` | 一键触发在当前上下文构建失败、结果失效或返回空提示时，仍可回退到 `lastQuickSendPrompt`。上下文上传失败前也会写入这个缓存。 | 用户可能向会话发送上一次选择对应的指令，或在本次上下文未挂载时发出指令。发送期间重绘还会重新启用发送按钮。 | 把发送绑定到点击时的工作区和选择版本。仅在当前构建有效且所需上下文更新成功后发送一次，并让所有重绘遵守同一个发送中状态。 | 内存验证先成功同步 A，再选中 B 并让构建失败。界面显示已选两个 Skill，实际仍发送了 A 的旧指令。 | Fixed |
| PKG-01 | High | `scripts/build-plugin.mjs:44` | 构建产物只声明 MCP SDK 和 Zod 依赖，没有随包提供依赖。只有仓库自带的安装脚本会执行 `npm install`。 | 将 `dist-plugin` 用官方流程安装到隔离目录后，stdio 入口缺少运行依赖，无法启动。仓库里的包可以向上解析到项目的 `node_modules`，掩盖此问题。 | 随发布包提供服务端运行依赖，并将官方安装方式与仓库脚本指向同一份可独立运行的产物。用隔离目录中的 stdio 握手验证发布包。 | 现有 `dist-plugin` 没有本地 `node_modules`。包内 SDK 解析落到仓库根目录，仓库内的 stdio 检查因此能够通过。官方流程见 [Antigravity 插件构建文档](https://antigravity.google/docs/build-plugins/)。 | Fixed |
| SEC-01 | High | `src/server/skillScanner.ts:161` | `realpath` 和 `stat` 验证完成后，`readFile` 按路径重新打开文件。两次操作之间的目录项变化可使读取目标脱离原先验证的范围。 | 可被其他进程修改的工作区存在越界读取风险。读到的内容可能经 `app_get_skill_detail` 返回。 | 让路径约束、文件身份验证和读取绑定到同一已打开的文件对象，并确保中间目录的解析也受信任根约束。无法确认归属时拒绝读取。 | 静态确认第 154 至 161 行执行独立的路径解析、检查和打开。现有 junction 用例验证静态链接，未覆盖扫描期间的目录变化。 | Fixed |
| APP-02 | Medium | `src/app/ui.ts:367` | 列表刷新只按 ID 保留选择。工作区 Skill 的 ID 由来源和规范化名称构成，同名文件切换后仍可保留原勾选，而且刷新不会重新同步已挂载路径。 | 面板可以显示当前工作区的 Skill，聊天上下文却仍指向之前的文件。后续一键触发也可能使用用户没有为当前工作区选中的同名文件。 | 绑定选择与工作区及规范文件身份。切换工作区或文件身份变化时清理旧选择和宿主上下文，并使旧请求失效。 | 内存验证在两个工作区之间切换同一 ID。界面保留勾选，最后写入宿主的上下文仍包含旧工作区。 | Fixed |
| APP-03 | Medium | `src/app/ui.ts:510` | 刷新只和其他刷新共享 `listSeq`。宿主下发的新调用结果走第 610 至 612 行的独立路径，没有使旧刷新失效。 | 持久侧栏收到新工作区的结果后，旧刷新仍能恢复旧列表和 `workspacePath`。之后的详情和上下文请求会使用过期工作区。 | 让宿主调用与手动刷新共享工作区版本，并且只应用当前版本的结果。刷新按钮状态应按所属请求独立恢复。 | 内存验证先挂起旧工作区刷新，再下发新工作区结果。旧刷新完成后，面板重新显示旧列表。 | Fixed |
| APP-04 | Medium | `src/app/ui.ts:354` | 携带 `query` 或 `source` 的 `open_skill_picker` 返回服务端过滤后的子集。前端将这个子集保存为完整列表，搜索清空和筛选切换只操作本地数组。 | 用户无法通过清空搜索或切回「全部」看到被初始条件排除的 Skill，直到额外发起一次刷新。来源计数也只反映当前子集。 | 把初始筛选条件独立保存，并为本地筛选加载完整列表。若改用服务端筛选，每次条件变化都发起对应查询并保留全量计数。 | 内存验证接收预填搜索的单项结果后清空搜索，列表仍只显示被预筛选的那一项。 | Fixed |
| APP-05 | Medium | `src/app/ui.ts:443` | 上下文、列表和保存请求都用整份偏好快照覆盖前端状态，各自的请求序号无法保护另一路正在保存的收藏。保存失败也不会恢复此前的收藏状态。 | 已点击的收藏可能消失，下一次收藏操作还会把这一过期状态作为完整 `pinnedIds` 写回，造成持久化丢失。 | 按字段应用偏好更新。上下文结果只更新 recents，并在保存确认前保留待提交的收藏操作。保存失败时回退或重新读取权威状态。 | 内存验证挂起收藏 A 的保存，随后应用旧的上下文偏好并收藏 B。发出的两次 `pinnedIds` 分别为 `[A]` 和 `[B]`。 | Fixed |
| APP-06 | Medium | `src/app/ui.ts:187` | 桥接层对 `serverTools` 有保护，但界面仍启用依赖它的刷新、详情、收藏和选择操作。一键触发的可用性只看 `message` 和选中数量。 | 宿主未提供 `serverTools` 时，刷新没有反馈，收藏看似成功但不会保存，选择或一键触发进入错误状态。 | 按功能所需能力统一渲染和保护控件。保留现有列表的只读浏览，在受限视图中明确说明哪些操作可用。 | 内存验证关闭 `serverTools` 并保留 `message`。刷新与一键触发仍启用，选中条目后显示上下文挂载失败。 | Fixed |
| APP-07 | Medium | `src/app/hostBridge.ts:97` | `ontoolresult` 直接丢弃错误结果，桥接也没有转发 `ontoolcancelled`。控制器收到输入后已将状态设为扫描中，并可能已应用新的工作区和筛选条件。 | 已打开的侧栏在重复调用失败或取消时可能一直显示扫描中，并保留旧列表和本次调用的新输入。 | 将成功、错误和取消统一交给控制器。失败时结束加载、反馈错误，并恢复最近一次成功的工作区和列表状态。 | 静态核对桥接处理器和 `ui.ts` 第 595 至 612 行。补充已挂载侧栏收到失败结果和取消通知的测试。通知定义见 [MCP Apps 规范](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)。 | Fixed |
| MCP-01 | Medium | `src/server/mcpServer.ts:87` | `open_skill_picker` 的纯文本只报匹配数量，并声称已打开面板。服务端也没有根据客户端能力提供适合纯文本宿主的工具行为。 | Antigravity CLI 直接读取 `content`，因此只能看到数量和一条面板已打开的提示，无法从这个工具获取匹配项。 | 返回有大小上限的可读结果，包含匹配项和来源。对不支持 UI 的客户端提供文本模式，并按客户端公布的能力处理 UI 元数据。 | 现有 MCP 测试第 51 至 52 行固定断言这条纯文本。用不公布 UI 扩展的客户端验证文本结果。参见 [Antigravity MCP Apps 文档](https://antigravity.google/docs/mcp-apps/) 和 [MCP Apps 规范](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#clientserver-capability-negotiation)。 | Fixed |
| PKG-02 | Medium | `scripts/install-plugin.mjs:30` | 安装脚本先递归删除现有插件，再复制、解析配置和安装依赖。源目录只检查是否存在。 | 构建不完整、配置无效、磁盘错误或依赖下载失败都可能移除原本可用的安装，并留下半成品。 | 先在同一文件系统的临时目录中验证并准备安装，确认入口能启动后再替换现有版本。替换失败时恢复原目录。 | 静态确认删除发生在配置解析及 npm 操作之前。对 Windows 和 POSIX 添加隔离安装测试，断言准备阶段失败时旧版本仍可启动。 | Fixed |
| PKG-03 | Medium | `scripts/build-plugin.mjs:11` | 构建和安装的递归复制都用 `statSync` 跟随源链接，没有将解析后的路径约束在复制根内。应用 HTML 也按源路径直接复制。 | 输入包含符号链接或 Windows junction 时，包可能收录复制根之外的本地文件。目录链接形成循环时，构建或安装可能失败。 | 对所有复制入口执行一致的链接策略，默认拒绝符号链接和 junction。允许链接时验证目标归属并处理循环。 | 静态确认构建脚本第 11、42 行和安装脚本第 18 行的读取方式。当前提交没有跟踪链接。用临时目录验证越界链接被拒绝且原安装保持可用。 | Fixed |
| SEC-02 | Medium | `src/server/mcpServer.ts:39` | 工具调用可用任意 `workspacePath` 覆盖服务端配置的工作区。扫描器随后把调用方选择的目录视为信任根，详情和上下文工具也基于该目录重新构建 ID 查找表。 | 调用方可以枚举当前项目之外、进程有权访问且符合发现规则的 Skill，并获取路径、元数据或正文预览。ID 检查无法保证这些文件属于活跃工作区。 | 从可信宿主或启动配置取得允许的工作区根，对工具提交的规范路径做归属检查。列表、详情和上下文使用同一授权范围。 | 现有 MCP 测试第 68 至 69 行明确断言可扫描配置工作区之外的另一个目录。补充隔离用例，区分已授权的第二工作区和未经授权的目录。 | Fixed |
| SEC-03 | Medium | `src/server/skillScanner.ts:161` | 列出、预览和构建上下文都把扫描范围内每个 Skill 的整份正文读入内存。详情的 4,000 字符限制在读取完成后才生效，打开选择器的结果也没有总量限制。 | 大文件或大量 Skill 可拖慢所有工具、耗尽进程内存，或让初始工具结果超出 Antigravity 的 1 MiB 持久化上限。 | 限制单文件与单次扫描读取量，列表只读取有界元数据，详情按需读取预览，并为初始列表设置响应大小上限或分页。 | 现有详情测试只检查输出截断。增加有界读取和大列表测试，断言扫描可完成且初始响应保持在宿主限制内。上限见 [Antigravity MCP Apps 文档](https://antigravity.google/docs/mcp-apps/#antigravity-host-limits-and-notes)。 | Fixed |
| STATE-01 | Medium | `src/server/preferencesStore.ts:63` | `pending` 只串行化单个 `PreferencesStore` 实例的写入。多个进程共享同一数据目录时，可以各自读取同一旧快照并独立替换文件。 | 即使每次重命名都是原子的，两个独立字段更新也可能互相覆盖。共享插件数据目录的会话、App 与 CLI 都可能遇到。 | 用跨进程事务或互斥保护完整的读取、更新和替换过程，并处理失败恢复。 | 现有并发用例第 35 至 46 行只使用同一实例。增加共享临时数据目录的双进程用例，并发更新不同字段后断言两者都保留。 | Fixed |
| APP-08 | Low | `src/app/ui.ts:270` | 行级键盘处理器会接收内嵌详情和收藏按钮的冒泡事件。它对 Enter 和空格调用 `preventDefault()`，随后切换整行的勾选。 | 键盘用户尝试查看详情或收藏时，可能意外改变 Skill 的挂载状态。 | 仅当行本身触发键盘事件时切换勾选，保留内嵌按钮的原生键盘操作。 | 静态确认行级键盘处理器不检查事件目标，而内嵌按钮只阻止 `click` 冒泡。修复后验证键盘操作不会改变选择或上下文。 | Fixed |
| PARSE-01 | Low | `src/server/frontmatterParser.ts:97` | 带引号的 YAML 字符串只在首行解析。合法的跨行引号字段会被丢弃，跨行普通标量也只保留首行。 | 有效 Skill 可以丢失描述或显示回退名称，导致按完整名称或描述搜索时漏项。 | 按 YAML 规则读取这些标量，保留现有错误降级和正文提取行为，并对元数据输入设限。 | 对现有构建运行内存解析，合法跨行双引号描述被省略。增加 LF 和 CRLF 的跨行单引号、双引号及普通标量用例。 | Fixed |
