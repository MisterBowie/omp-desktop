# 文件引用 `path:line` 跳到指定行（R28）验证记录

日期：2026-11-16

## 来由

R27 把 PI-Desktop 上游的推荐项移植进来时，`path:line` 跳转（上游 `b08c588e`、`1676e721`、`d8ac99d0`、`eb4a0aaa`）因为本仓库的打开逻辑已经分化、
几乎所有片段都冲突而没有移植。用户 2026-11-16 要求补上：“path:line 跳到指定行 需要移植”。

此前行为：点击 `src/a.ts:42` 这类引用，行号在解析时被丢弃，文件在内置文件管理器里打开，停在顶部。

## 做法

不逐个套用上游补丁，而是按本仓库现有结构取上游的最终行为：

- 带位置的引用走主机只读 `file:` 标签页并滚动到该行；不带位置的仍走内置文件管理器。内置文件管理器（0.5.3-pi.1）没有跳行接口。
- 位置与路径分开携带（`ChatPreviewTarget.line/column`、`ChatFileOpenOptions.line/column`、`WorkPanelTab.line/column`、
  `fileRequest.line/column`），解析与文件管理器的 location 仍是纯路径。
- 工作面板的四条转换路径（打开、替换启动页、激活、关闭邻居）原来各自拼一份文件请求，现在统一走 `createWorkPanelFileRequest`，
  任何路径都不会再丢掉位置。
- `FilesTab` 的行标记 `data-line` 同时加在高亮渲染和纯文本渲染上；文件加载后在 effect 里滚动一次，带行号的 Markdown 保持源码视图。

与上游不同之处：

- 上游的定时滚动改为“文件绘制完成后的 effect”，行一定已存在；并保留本仓库 `FilesTab` 已有的会话作用域过期保护。
- 助手回复里最常见的是裸路径加行号（`linkifyMdastTree`）和行内代码，这两处也带上位置；链接 href 保留 `:line[:col]`，点击时拆回路径和位置。
- 位置之后的句末标点属于正文：`@src/a.ts:42,` 的逗号留在芯片之外（`splitChatText`）。
- 显式选择的去向（右键菜单的“在文件管理器中打开”等）不被位置覆盖。
- 同项目组其他文件夹、会话临时目录和附件里的带位置引用同样走主机标签页；核对过 `fsRead` 的额外放行根包含这些目录，不会从“能打开”退化成报错。
- 芯片仍显示叶子名，工具提示与无障碍名称带完整 `path:line:col`。

## 验证

环境：macOS arm64，Node v24.14.0，pnpm 10.34.5，Electron 43.6.0（从本机缓存解压）。全部使用本地夹具，没有真实模型调用，没有读写用户数据目录。

红绿对照：把 8 个源码文件临时换回 `main` 后运行新增测试，15 项失败（含 `chat-links.test.mjs` 因缺少新导出整文件无法加载），恢复后全部通过。
没有失败的几项是“不带位置时行为不变”的守护用例。

| 命令 | 结果 |
| --- | --- |
| `chat-links.test.mjs`（新增位置解析、`@` 引用、标点、芯片分段、链接 href） | 32/32 |
| `chat-file-open-with.test.mjs`（新增 8 项路由：带位置走主机标签页、HTML 与 Markdown、临时目录与同级文件夹、显式去向、不带位置不变、未解析、预览目标转发） | 31/31 |
| `work-panel-file-position.test.mjs`（真实 store：打开、同文件换行、不带位置清除旧行、再次激活、替换启动页、关闭邻居、后台会话） | 7/7 |
| `files-tab-line-reveal.test.mjs`（挂载 `FilesTab`：滚动到行且只一次、无行号不滚、行号越界、图片/二进制、Markdown 保持源码） | 6/6 |
| `pnpm test:e2e:file-ref-line-scroll`（真实 Chromium：消息芯片 → 解析 → 主机标签页 → 读文件 → 滚动） | 通过：`openedTabs` 为带 `line:65, column:4` 的主机文件标签页，`scrollCall` 为 `{line:"65",block:"center"}`，`scrollTop` 815.5，目标行在查看器内 |
| 同一脚本，8 个源码文件换回 `main` | 失败：点击进了内置文件管理器，主机查看器没有加载，`request:null` |
| `pnpm build:js`、`pnpm typecheck`、`pnpm lint`、`pnpm docs:check`、`node scripts/check-architecture.mjs`、`git diff --check` | 全部 exit 0 |

更新的既有测试（随新契约）：`transcript-file-chips`、`turn-changes-card`（`openFile` 多一个位置参数）、`work-panel`（请求序号只在
`nextFileRequest` 内递增，且四条路径都走它，比原断言更严）、`markdown-prose-style`、`open-http-url`（源码形状断言）。

### 桌面全量

`node --test --test-concurrency=4 test/*.test.mjs`：3387 项，3315 通过、34 失败、38 跳过。34 项失败分四类：

- 2 项是上面最后两个源码形状断言，首轮漏了；更新后 17/17。
- 2 项（`omp-desktop-capabilities`、`omp-runtime-launcher`）和 30 项 OMP 运行时 e2e：新工作树的 `upstream/` 两个子模块是空目录。
  把它们临时换成指向根检出同一 SHA 的符号链接后重跑这 16 个文件：49 项，19 通过、30 失败，与第一批在 `main` 基线上的结果（49/19/30）
  相同，文件集合也相同；30 项是 OMP 源码没有安装依赖，开发启动器起不来。随后恢复为空目录，未提交。

OMP 运行时 e2e 因此没有在本工作树验证；本次改动只在渲染层、工作面板 store 和文档，不涉及 OMP 运行时与 `packages/omp-runtime`。

## 局限

- 行号超过查看器的截断上限（`VIEWER_LINE_CAP`）时该行不存在，不滚动。
- 滚动到该行后居中，没有高亮标记；要高亮需要新的样式和规格，没有做。
- 单独的 `a.ts:42`（不带目录）在回复里仍按现有规则不识别为带行号的引用，沿用路径扫描的既有行为。
- `.html` 带行号时按源码打开，不再进侧边浏览器，这是有意的取舍（写进了 ADR 0262 与组件规格）。
- 没有在真实应用窗口里人工看过，只有上面的真实 Chromium 探针。
