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

## 阶段 6 修复核验（Round 1）
- **Run ID**: `agy-skill-selector-20261207135050-10f59d`
- **Branch / HEAD**: `dual-ai/skill-selector-v1` @ `0bb6ff5357a906a5d9ad443862e18e22d61a3f25`
- **Codex Model**: `gpt-6.2-sol`
- **Codex Session ID**: `01a250f4-9ed0-7e20-9fd7-26faecc124ed`
- **Verification Verdict**: `fail`
- **Resolved IDs**: `APP-01`, `APP-03`, `APP-06`, `APP-08`, `PKG-01`
- **Remaining Open (incl. Regressions)**: Critical=0, High=1, Medium=11, Low=1
- **Verified At**: 2026-12-07T14:44:35.641Z
已对照 87ebeb0 增量核验 0bb6ff5。17 项原问题中确认关闭 5 项，12 项仍有缺口，另发现 1 项测试回归。现有插件包通过 Windows stdio 握手和资源读取，服务端包与内存重新打包结果逐字节一致。工作树核验前后均干净。
**核验说明**：独立执行 npm.cmd run typecheck，退出码 0。按源码展开参数化用例，共 8 个测试文件、38 项，未发现 skip、only 或 todo 标记。Vitest 缓存中 8 个文件均记录为未失败，交接记录含一次测试失败和随后一次退出码 0。缓存未记录逐用例结果或提交哈希。完整测试、磁盘构建和安装会写入文件，本轮遵守只读约束，未重跑这些命令。服务端内存打包结果与现有包一致，外部导入仅为 Node 内置模块。包内 HTML 为 305,942 字节，与现有 Vite 输出一致，未发现带 src 或 href 的外部脚本或样式标签。通过现有包实测 Windows stdio 握手、空参数调用、资源读取及工具元数据。Antigravity 桌面宿主与 POSIX 安装未实测。

### 未关闭问题

| ID | Severity | File | Problem | Impact | Suggestion | Verification | Status |
|---|---|---|---|---|---|---|---|
| SEC-01 | High | `src/server/skillScanner.ts:128` | 文件读取已绑定到同一句柄，但预期文件身份仍来自通过可变中间目录解析的 lstat。打开后的 realpath 只比较路径字符串，无法证明句柄属于受信任根。 | 中间目录在扫描期间发生变化时，越界读取风险仍未关闭。 | 使用可绑定可信目录与已打开文件句柄的打开方式，无法确认归属时拒绝读取。 | 静态核对第 119 至 149 行。现有链接测试覆盖静态路径，未覆盖查验期间的中间目录变化。 | Fixed |
| APP-02 | Medium | `src/app/ui.ts:434` | 宿主输入先覆盖 workspacePath，结果处理再用这个已覆盖的值判断工作区是否变化。全局 Skill 的 ID 和路径可以在两个工作区中完全相同。 | 工作区已切换时，旧选择和宿主挂载仍可保留。宿主结果抵达前，界面也可用新工作区处理旧列表中的选择。 | 保留最近一次成功提交的工作区，通过结果原子切换工作区和列表，并据此失效选择及上下文请求。 | 静态跟踪 onToolInput、onToolResult 和 applyListResult。现有工作区测试将 onToolInput 设为空操作，且两个同名 Skill 的路径不同。 | Fixed |
| APP-04 | Medium | `src/app/ui.ts:928` | 如果带筛选的非空结果在 connect 完成前抵达，结果处理因能力尚未初始化而跳过全量加载，连接完成后也只在列表为空时主动加载。 | 侧栏可继续用子集做本地搜索和来源计数，直到用户额外触发刷新。 | 连接完成后检查 listIsPartialSubset 并补发全量请求，同时保留初始筛选。 | 桥接在 await app.connect() 前注册结果处理器。控制器只在连接返回后设置能力，现有筛选用例覆盖连接完成后收到结果的路径。 | Fixed |
| APP-05 | Medium | `src/app/ui.ts:413` | 收藏保存确认后，较早生成的列表快照仍可覆盖 pinnedIds 和 confirmedPinnedIds。失败的收藏操作也可能留在后续已排队的整份收藏快照中。 | 已保存的收藏可从界面消失，并在下一次保存时被持久删除。已经报告失败的收藏也可能随后被写入。 | 按偏好版本拒绝旧快照，并在最新确认状态上逐个应用排队的收藏变更。 | 静态核对 mergeIncomingPreferences 和 persistPinnedIds。挂起列表响应直到收藏保存返回时，pendingPinnedSaves 已归零，旧快照会被接受。 | Fixed |
| APP-07 | Medium | `src/app/ui.ts:770` | 错误与取消已转发，但恢复逻辑只回滚工作区和筛选。宿主调用进行中仍可刷新，刷新可以先提交新列表。 | 调用失败或取消后，恢复的旧工作区可能配上新工作区的列表、偏好或已变化的选择。 | 把待处理的宿主输入与已提交视图隔离，并使失败和取消恢复同一份已提交状态。 | 静态跟踪宿主输入、随后启动并完成的手动刷新、最后抵达的错误或取消通知。恢复逻辑没有恢复 skills 或 selection。 | Fixed |
| MCP-01 | Medium | `src/server/mcpServer.ts:198` | 已提供有界文本摘要和文本模式提示，但 UI 元数据始终注册，客户端能力只改变摘要措辞。 | 原问题要求的能力协商仍未完成，纯文本客户端的工具列表仍带有打开面板的元数据。 | 保留 UI 客户端所需的 aux_pane 声明，并使工具列表按已协商的能力呈现 UI 元数据。 | 使用未声明 UI 扩展的真实 stdio 客户端调用 tools/list 和空参数 open_skill_picker。返回文本模式摘要，同时仍公布 resourceUri 和 aux_pane。 | Fixed |
| PKG-02 | Medium | `scripts/install-plugin.mjs:90` | 安装只检查 MCP 配置中是否有服务器条目。预检按硬编码路径导入模块，未使用配置的参数启动 MCP，也未验证插件清单能解析。 | 包含错误启动参数或无效清单的包仍可通过预检并替换可用安装。 | 校验清单及启动配置，再按实际安装配置启动暂存副本并完成 stdio 握手，成功后才替换。 | 静态核对 verifyStagedServer 与目录替换顺序。现有测试通过钩子主动抛错验证暂存失败，未验证错误启动参数或清单。 | Fixed |
| PKG-03 | Medium | `scripts/build-plugin.mjs:86` | 复制树已拒绝链接，但编译后的服务端入口及其本地模块交由 esbuild 读取，未应用同样的路径约束。 | 构建输入中的链接仍可能把预期构建目录外的内容打入发布包。 | 对服务端入口和本地模块解析施加统一的链接及真实路径校验，同时明确允许的依赖目录。 | 构建对 compiledServerEntry 仅执行 existsSync，随后直接交给 esbuild。现有 junction 用例只调用 copyTreeNoSymlinks。 | Fixed |
| SEC-02 | Medium | `src/server/skillScanner.ts:251` | MCP 层校验请求目录在允许根内，但扫描向上走到 Git 标记时未约束在相同授权根内。 | 仅授权仓库子目录时，工作区扫描仍可枚举其上级目录中的 Skill，详情和上下文也复用该范围。 | 将实际匹配的授权根传入扫描器，并在该边界内执行工作区向上发现。 | 静态跟踪 resolveAuthorizedWorkspace、scan 和 workspaceBases。后者以 Git 标记为停止条件，未收到授权根。 | Fixed |
| SEC-03 | Medium | `src/server/skillScanner.ts:292` | 单文件读取已限额，但扫描上限按最终保留的条目计数，重复或被跳过的候选仍可持续消耗读取预算。列表响应只裁剪 skills，warnings 和 preferences 仍可让结果超出预算。 | 大量候选仍可拖慢扫描，完整 MCP 结果也仍可能超过宿主的 1 MiB 限制。 | 为访问候选数和总读取字节设置独立预算，并按完整序列化响应限制偏好、警告和列表。 | 静态核对扫描循环和 enforcePayloadBudget。现有扫描上限用例覆盖成功保留的条目数。 | Fixed |
| STATE-01 | Medium | `src/server/preferencesStore.ts:96` | 正常写入已由跨进程锁串行化，但恢复逻辑仅按 mtime 删除锁。仍持有锁的慢进程可能被判过期，多个恢复者也可能分别删除原锁和后来获取的新锁。 | 慢写入或并发恢复时，多个进程仍可能同时进入读改写，导致独立字段更新丢失。 | 采用可确认所有者已退出且能安全接管的锁协议，或使用操作系统锁及事务存储。 | 静态核对 stat、rm 和锁持有者后续执行 atomicReplace 的路径。双进程用例覆盖正常争用，未覆盖过期接管。 | Fixed |
| PARSE-01 | Low | `src/server/frontmatterParser.ts:154` | 普通标量支持从键所在行开始折叠，但值从下一缩进行开始时会提前返回。 | 合法 Skill 元数据仍可能丢失描述，影响展示和搜索。 | 支持从首个缩进值行读取普通标量，并为 LF 和 CRLF 补充相应用例。 | 在内存中执行当前 TypeScript 源码。同一行开始的普通标量及跨行单双引号均返回 First second，值从下一缩进行开始时只返回正文。 | Fixed |

### 新增回归问题

| ID | Severity | File | Problem | Impact | Suggestion | Verification | Status |
|---|---|---|---|---|---|---|---|
| TEST-01 | Medium | `tests/server/packaging.test.ts:15` | 新增打包用例直接依赖仓库已有的 dist/server 和 dist/app，双进程偏好测试也直接导入 dist 中的 JavaScript。npm test 只执行 vitest run。 | 干净检出安装依赖后直接执行 npm test 会因缺少构建产物而失败。有旧产物时，部分测试还可能验证旧代码。 | 让测试从当前源码在隔离临时目录构建所需入口，或在测试命令中显式准备并使用本次构建的产物。 | 静态核对 package.json、buildPluginBundle 的输入存在性检查，以及 tests/server/preferencesStore.test.ts 第 68 行。只读核验未移除现有产物。 | Fixed |

## 阶段 6 修复核验（Round 1）
- **Run ID**: `agy-skill-selector-20261207135050-10f59d`
- **Branch / HEAD**: `dual-ai/skill-selector-v1` @ `a8f371aa147e30d99f803b3f2370b4997f7c3bd4`
- **Codex Model**: `gpt-6.2-sol`
- **Codex Session ID**: `01a250fe-6057-7a50-93e0-dee6c0512c87`
- **Verification Verdict**: `fail`
- **Resolved IDs**: `APP-02`, `APP-04`, `APP-07`, `MCP-01`, `PKG-02`, `PARSE-01`, `TEST-01`
- **Remaining Open (incl. Regressions)**: Critical=0, High=1, Medium=7, Low=0
- **Verified At**: 2026-12-07T14:55:21.794Z
已对分支 dual-ai/skill-selector-v1 的 a8f371aa147e30d99f803b3f2370b4997f7c3bd4 完成增量核验。13 项中确认关闭 7 项，6 项仍需修复，另发现 2 项新回归。工作树在核验前后均干净。
**核验说明**：独立执行 npm.cmd run typecheck，退出码 0。静态展开确认 8 个测试文件、43 项用例，核对打包和双进程测试从当前源码在临时目录生成所需入口。全程只读，因此未重跑会写文件的无 dist/ 测试或 npm run build。交接记录报告 npm test 先失败后通过、npm run build 通过，但未提供首次失败明细或证明通过时不存在 dist/ 的记录。独立实测现有 Windows 插件包的 stdio 握手、UI 能力协商、app-only 元数据与资源 MIME。包内 HTML 为 305,968 字节，与当前 dist/app 输出一致，未发现外部脚本或样式标签。基于当前 dist/server 的内存重打包与现有服务端包逐字节一致，外部导入仅为 Node 内置模块。另在内存中执行当前解析器，6 个 LF 和 CRLF 标量用例通过。实际 Antigravity 宿主与 POSIX 安装未运行。

### 未关闭问题

| ID | Severity | File | Problem | Impact | Suggestion | Verification | Status |
|---|---|---|---|---|---|---|---|
| SEC-01 | High | `src/server/skillScanner.ts:193` | 打开前后的目录身份检查都逐段按路径执行。叶节点身份与文件句柄绑定，但中间目录的身份没有与该句柄绑定。 | 目录在多次独立路径解析之间变化时，检查仍无法证明读取的文件属于受信任根。 | 使用操作系统支持的受限路径解析，基于已验证的目录句柄打开文件。无法确认归属时停止读取。 | 静态追踪 snapshotTrustedChain、open、handle.stat 和 verifyChainUnchanged。现有测试覆盖打开前换入 junction 后保持链接的情形。 | Open |
| APP-05 | Medium | `src/app/ui.ts:415` | 列表请求在收藏写入排队后发出时，会捕获本次变更的版本。如果服务端先读到旧偏好，列表响应又在保存确认后抵达，版本与待保存数量检查都会通过。 | 刚确认的收藏可被旧快照覆盖，下一次收藏操作可能把丢失写回磁盘。 | 用服务端偏好修订号拒绝旧快照，或在本地保存提交时使与其重叠的列表快照失效。 | 静态追踪 enqueuePinDelta、refreshSkills 和 mergeIncomingPreferences。现有用例覆盖列表请求先于收藏变更的顺序。 | Open |
| PKG-03 | Medium | `scripts/build-plugin.mjs:115` | 模块检查发生在 esbuild 的 onLoad 阶段。默认解析会折叠链接，加载回调可能只看到解析后的目标。检查也接受已解析的构建根和 HTML 父目录，未验证这些根本身。 | 默认拒绝构建输入链接的策略存在缺口，链接指向允许的依赖目录时可被当作普通依赖加载。 | 保留并校验模块解析的原始路径，检查构建根及 HTML 路径各段，并明确允许的依赖链接范围。 | 静态核对 esbuild 配置、onLoad 和 HTML 父目录检查。现有新增用例的链接目标位于所有允许根之外。 | Open |
| SEC-02 | Medium | `src/server/skillScanner.ts:325` | 正常路径已限定向上发现的范围。扫描器重新解析授权根失败时会清除边界并继续扫描，也未校验重新解析后的工作区仍位于该根内。 | 授权路径在检查和扫描之间变化时，扫描可能扩大范围。 | 授权根解析失败或工作区脱离授权根时终止工作区扫描，并在整个请求内使用同一已校验边界。 | 追踪 resolveAuthorizedWorkspace 到 scanSkills。realpath 失败分支将 authorizedRoot 设为 undefined，随后仍调用 workspaceBases。 | Open |
| SEC-03 | Medium | `src/server/skillScanner.ts:313` | 候选计数和读取字节预算限制了文件检查，但扫描仍在计数前一次性读取、过滤并排序目录的全部条目。插件根发现也在候选预算之外。 | 大型技能目录或插件目录仍可在触及候选预算之前消耗大量时间和内存。 | 把目录枚举和插件根发现计入预算，并采用有界的目录遍历。 | 静态核对 readdir、插件根发现与 visitedCandidates 的执行顺序。列表序列化预算和文件读取预算已有改善。 | Open |
| STATE-01 | Medium | `src/server/preferencesStore.ts:120` | 锁超过 60 秒即可回收，即使持有进程仍存活。回收时的内容复查与重命名也不是同一个原子操作。 | 慢写入或并发回收仍可能破坏互斥，使独立字段更新彼此覆盖。 | 采用操作系统锁或事务存储，或使用能保证只有已确认退出的所有者才会被安全接管的锁协议。 | 静态跟踪 hardExpired、readFile、rename 和提交前所有权检查。所有权检查与实际提交之间仍有间隔。 | Open |

### 新增回归问题

| ID | Severity | File | Problem | Impact | Suggestion | Verification | Status |
|---|---|---|---|---|---|---|---|
| PKG-04 | Medium | `scripts/install-plugin.mjs:131` | 新增 stdio 预检监听了子进程的 error，但没有监听 child.stdin 的 error。子进程提前退出时，握手写入产生的管道错误可绕过 Promise 的失败处理。 | 无效启动配置可能让安装进程异常退出，并遗留暂存目录或临时数据目录。 | 在首次写入前监听 stdin 错误，并将其交给预检的失败和清理流程。 | 静态核对 spawn 之后的监听器与 sendRpc。stdin.write 和 stdin.end 的异步流错误没有对应处理器。 | Open |
| STATE-02 | Medium | `src/server/mcpServer.ts:115` | 为满足列表响应预算，服务端可能裁剪 pinnedIds。前端将裁剪后的数组当成完整收藏状态。 | 偏好超出响应预算时，后续一次收藏操作可能永久删除本次响应省略的收藏。 | 让收藏工具接受单项变更，或明确标注列表中的偏好快照不完整，并禁止把它整表写回。 | 静态追踪 enforcePayloadBudget 的 pinnedIds.pop、前端 confirmedPinnedIds 更新和 app_save_preferences 的整数组提交。 | Open |

