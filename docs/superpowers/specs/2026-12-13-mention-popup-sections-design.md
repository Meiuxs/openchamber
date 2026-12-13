# @ 提及弹窗分组标题与根目录浏览设计

日期：2026-12-13
状态：已评审，待实现
范围：聊天输入框 `@` 提及弹窗的展示层。分组标题、无查询时的项目根目录一层、空态文案；不改发送链路与目录引用语义。

## 1. 问题

`@` 弹窗（`packages/ui/src/components/chat/FileMentionAutocomplete.tsx`）把所有类别平铺在一起，只用分隔线隔开：子代理、最近打开、文件/目录搜索结果、会话、扩展条目。

- 用户无法一眼区分"这是代理还是文件"。
- 没有输入时不发起文件搜索（`fileMentionResults.ts` 的 `mentionSearchKey` 在查询为空时返回 `null`），唯一的文件来源是 Files 视图里打开过的标签。没打开过文件时，弹窗里只有代理，看起来"没有文件"。
- 没有输入且没有内容时显示"未找到匹配项"，把"还没搜索"说成"搜索无结果"。

## 2. 目标

- 每个非空类别前显示一个小标题。
- 输入为空时，文件组显示项目根目录一层（目录在前、文件在后），再与最近打开合并去重。
- 空查询且没有任何内容时，提示"输入以搜索"，而不是"未找到匹配项"。
- 键盘导航、搜索、发送行为保持不变；目录仍然作为目录引用发送。

## 3. 非目标

- 不做目录展开/下钻；选中目录仍写入 `@docs `。
- 不改目录 mention 的 mime（当前是 `text/plain`）与发送链路。
- 不改搜索结果的排序、去重、防抖与缓存。
- 不改移动端、VS Code、Electron 的独立分支：三者共用同一组件。

## 4. 现状事实

- 触发与查询提取：`composer/language/triggers.ts`、`fileMentionAutocompleteState.ts`。`@` 前必须是行首或空白；粘贴不触发；shell 模式禁用。
- 文件搜索：`useFileSearchStore.searchFiles` → `filesApi.search` / OpenCode `file.find`；`listDirectory` 返回**未排序、包含隐藏项**，`respectGitignore` 默认 `false`。
- 最近打开：`useFilesViewTabsStore` 的 `selectedPath` + `openPaths`，最多 6 条，`statFile` 校验后剔除失效项。
- 目录引用：选中写入 `@docs `；发送时 `extractInlineFileMentions` 生成 `file` part（`file://` URL）；同步层把 folder reference 当作无输入类型直接透传（`packages/ui/src/sync/DOCUMENTATION.md`）。
- i18n：`I18nKey` 是 `en.ts` 字典的 key 联合；`scripts/check-i18n-keys.mjs` 要求 key 出现在全部 17 个 locale。fork 私有文案放在 `*.i18n.ts` 片段（`fork-layering`）。

## 5. 设计

### 5.1 分组结构

顺序：智能体 → 文件 → 会话 → 扩展。标题只在组非空时渲染；标题不参与键盘索引。

```
智能体
  @designer ...
  输入以搜索更多智能体        ← 仅无查询且代理被截断时
文件
  docs/                      ← 目录
  packages/                  ← 目录
  .opencamber/issue-...md    ← 最近打开（文件）
  README.md                  ← 根目录文件
会话
  问候openchamber            ← 最近更新的会话（最多 5 条，本项目优先）
扩展
```

### 5.2 文件组排序

1. 输入为空：根目录目录 → 最近打开文件 → 根目录文件。
2. 有输入：保留现有两段（最近打开、搜索结果）顺序，不改变搜索排序。
3. 按路径去重：最近打开已出现的路径不再出现在根目录项里。
4. 根目录一层最多 20 条（目录 + 文件合计），超出滚动。
5. 同一小节内按名称排序（目录、文件各自）。

### 5.3 会话组

- 查询为空：列出最近更新的会话，本项目内的排在跨项目会话之前，最多 5 条。
- 排除规则与搜索一致：当前会话、子会话（`parentID`）、空标题会话不列出。
- 查询非空：保持现有行为——按标题字面匹配排序，本项目优先，最多 5 条。
- 会话标题只在搜索时参与空格续词判断（`hasSessionMention`），空查询的列表不改变这一行为。

### 5.4 根目录数据

- 条件：查询为空、`projectRoot` 存在、组件挂载。
- 调用 `filesApi.listDirectory(projectRoot, { respectGitignore: !showGitignored })`；`filesApi` 不可用时退回 `opencodeClient.listLocalDirectory`。
- 客户端过滤：`showHidden` 为 false 时去掉点开头项；排除与文件搜索一致的目录集合（`node_modules`、`.git`、`dist`、`build`、`.next`、`.turbo`、`.cache`、`coverage`、`tmp`、`logs`）。
- 读取失败、无权限、无项目目录：静默返回空，不影响其他组。
- 根目录行只在查询为空时参与渲染；查询非空时立即清空，不进入 `heldView`，避免打字时闪现。

### 5.5 空态

- 查询为空且总行数为 0：显示"输入以搜索文件或智能体"（新 key `chat.fileMentionAutocomplete.emptyIdle`）。
- 查询非空且无结果：继续显示现有 `chat.fileMentionAutocomplete.empty`（"未找到匹配项"）。
- 根目录加载中且没有任何行：沿用现有 loading 行；已有其他行时不显示 loading。

### 5.6 fork 分层与 seam

`FileMentionAutocomplete.tsx` 存在于 `upstream/main`，是 upstream-owned 文件。按 `fork-layering`：

- 新逻辑放进 fork-owned 模块：
  - `packages/ui/src/components/chat/fork/mentionPopupFork.tsx`：`MentionSectionLabel`（标题渲染）、`MentionEmptyState`（空态渲染）。
  - `packages/ui/src/components/chat/fork/mentionPopupModel.ts`：`mentionRootRows`（过滤、排序、限 20）、`mergeMentionFileRows`（最近打开 + 搜索结果 + 根目录行的合并、去重、排序）。
  - `packages/ui/src/hooks/useMentionRootFiles.ts`：根目录读取；查询门控也在 hook 内（查询非空时返回空行且不请求），effect 因此落在 `packages/ui/src/hooks` 允许的位置。
  - `packages/ui/src/components/chat/fork/recentSessionMentions.ts`：空查询时的最近会话排序（本项目优先、限 5）。
- upstream 文件只做：三次导入、一次 hook 调用、一次合并调用、四次标题渲染、一次空态渲染、一次选择重排。不写 fork 条件、fork 状态或业务逻辑。
- `sessionMentionResults.ts` 同样是 upstream-owned：空查询分支只做一次导入与一次调用（`recentSessionMentions(candidates, projectRoot, SESSION_MENTION_LIMIT)`），过滤与排序仍由 upstream 代码负责。
- 选择重排用 upstream 已有的 render-phase 状态修正模式（与 `heldView` 相同）：查询开始或结束时回到第一行，行数减少时收敛到有效范围，避免 pending 窗口里 Enter 选中不可见的行。
- 新增文案放 `fork-ui.i18n.ts` 的 17 个 locale 段，不写进 `en.ts`、`zh-CN.ts` 等 upstream 文件。
- 在 `.agents/skills/fork-layering/references/upstream-deltas.md` 记录 `FileMentionAutocomplete.tsx`、`sessionMentionResults.ts` 及其测试的 disposition 与 seam。
- 根目录与分组测试放 fork-owned 文件（`mentionPopupFork.test.ts`、`FileMentionAutocomplete.fork.test.tsx`）；空查询列会话改变了 upstream 既有断言，期望值在 `sessionMentionResults.test.ts` 就地更新并记录 delta。

### 5.7 已否决的方案

- **目录下钻**：写入 `@dir/` 并保持弹窗。现有语义是"引用目录"，下钻会改变用户预期，且带斜杠查询的搜索结果未验证。
- **无查询时调用一次空查询搜索**：会遍历项目（最多 10000 个文件），比一次 `readdir` 贵，且只得到扁平列表，表达不出目录结构。
- **把根目录行做成独立组件复制 marquee 逻辑**：会与 upstream 行渲染分叉，增加合并成本；改为复用现有行渲染块。
- **只加标题、不显示根目录**：不解决"没有打开文件时看不到文件"的主诉。

## 6. 测试计划

纯逻辑（`mentionPopupFork.test.ts`）：

- 目录排在文件前；同类按名称；最近打开优先于根目录文件。
- 路径去重；根目录限 20。
- 隐藏项与排除目录被过滤（`showHidden` / `showGitignored` 两组）。
- `listDirectory` 失败返回空，不抛错。
- 空查询列出最近更新的会话：本项目优先、最多 5 条、排除当前会话与子会话。

组件（`FileMentionAutocomplete.fork.test.tsx`）：

- 空查询渲染"文件"标题与根目录行。
- 标题只出现在非空组；组顺序正确。
- 键盘上下键跳过标题，Enter 选中正确行。
- 输入查询时根目录行立即消失，不残留。
- 查询开始时不沿用根目录行上的高亮位置，Enter 不会选中不可见的行。
- 空查询无内容显示 idle 文案；有查询无结果显示"未找到匹配项"。

行为场景（`scripts/verify/zones/composer.json` 的 `composer.autocomplete.mention-root`）：空查询 `@` 列出根目录的 `src` 与 `README.md`，继续输入 `retry` 后根目录行被搜索结果替换。

验证命令：`bun run --cwd packages/ui test -- <files>`、`bun run type-check:ui`、`bun run lint:ui`、`bun run verify -- composer.autocomplete`。

## 7. 验收标准

- 新开会话、未在 Files 视图打开任何文件时，输入 `@` 能看到项目根目录的目录与文件，且有分组标题。
- 输入 `@` 后不输入查询，也能看到最近更新的会话（本项目优先、最多 5 条），当前会话与子会话不出现。
- 输入查询时行为与改动前一致；清空查询后根目录行恢复，且不闪。
- 各分组标题在对应组为空时不出现。
- 17 个 locale 的 key 齐全，`check-i18n-keys` 通过。
- `fork-deltas --check` 通过（已记录 upstream 文件）。
