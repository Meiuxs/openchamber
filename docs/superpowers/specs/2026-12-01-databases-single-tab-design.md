# 数据库设置入口合并设计

日期：2026-12-01
状态：待确认
范围：把“数据库”和“共享数据库”两个设置页合并为一个导航入口，页内切换作用域

## 1. 目标与原因

当前设置导航里有“数据库”（项目作用域）和“共享数据库”（全局作用域）两个入口。两者是同一个领域的两半：

- 数据库页：选项目 → 管理该项目启用的绑定，底部还会列出“可启用的共享库”；
- 共享数据库页：没有项目选择器 → 增删改全局共享定义。

用户要在两个 tab 之间来回跳才能完成“定义共享库 → 在项目里启用”。导航重复，作用域关系也不直观。

成功标准：

- 设置导航只剩一个“数据库”入口（桌面与移动端一致）；
- 在同一页内可在“本项目”和“共享库”之间切换；
- 原有深链 `openSettingsAt('shared-databases')` 仍然打开共享视图；
- 项目视图的现有功能（项目选择器、刷新、绑定卡片、可启用区）不变。

## 2. 非目标

- 不改共享库的数据模型、存储格式与服务端 API；
- 不合并项目绑定卡片与共享定义的卡片；
- 不改 SQL 执行、会话选择器、composer 公告等逻辑；
- 不改 MCP 设置页。

## 3. 已选方案

**A. 单页 + 页内作用域切换**：一个导航项，页内用分段控件切换“本项目 / 共享库”。

放弃的备选：

- **B. 上下堆叠**：两套工具栏、两套搜索语义混在一屏，页面过长；
- **C. 共享库管理弹窗**：条目一多就拥挤，且弹窗内再开编辑弹窗体验差。

## 4. 设计

1. **导航**：`shared-databases` 保留在 `SETTINGS_PAGE_METADATA`（slug 解析、标题、深链都依赖它），但从设置导航列表中过滤掉；`databases` 成为唯一入口。移动端 `MOBILE_SETTINGS_PAGES` 本来就只有 `databases`，无需改动。
2. **渲染**：`SettingsView` 对 `databases` 和 `shared-databases` 都渲染同一个页面组件，并传入视图：
   ```tsx
   case 'databases':
   case 'shared-databases':
     return <DatabasePage view={slug === 'shared-databases' ? 'shared' : 'project'} />;
   ```
3. **页内切换器**：新增 `DatabaseScopeSwitcher`，复用现有 `SettingsChipGroup`（`role="group"` + `aria-pressed`），两个选项「本项目」「共享库」。切换时调用 `openSettingsAt('databases' | 'shared-databases')`，继续由 slug 驱动，深链、历史与移动端 `mobileStage` 行为保持不变。
4. **共享视图**：把 `SharedDatabasesPage` 的主体抽成 `SharedLibraryView`（不含 `SettingsPageLayout`），保留搜索、空态、错误态、添加卡片、删除确认和 `BindingDialog mode="shared"`。`DatabasePage` 在 shared 视图渲染它；项目工具栏（刷新 + 项目选择器）只在 project 视图出现。
5. **标题**：整页统一使用 `settings.page.databases.title`，作用域由切换器表达；`settings.page.sharedDatabases.title` 复用为「共享库」标签。
6. **入口**：`DatabasePage.openSharedLibrary()` 继续调用 `openSettingsAt('shared-databases')`，与切换器走同一机制。
7. **保留**：项目视图底部“可启用的共享库”区保留，它是从库到项目的最短路径。
8. **可访问性**：切换器沿用 `SettingsChipGroup` 的分组语义，不引入新键盘行为。
9. **滚动重置**：两个 slug 渲染同一组件，滚动容器不会自动归零；给 `SettingsPageLayout` 加 `key={view}`，切换作用域时重置滚动（`DatabasePage` 自身状态保留，对话框状态在父组件）。
10. **移动端标题**：移动端头部用 `getPageTitle(slug)`，共享视图显示“共享数据库”、项目视图显示“数据库”，正好反映作用域；`SettingsPageLayout` 的标题在 `namedBySidebar` 下是 `sr-only`，标题逻辑不需要改。
11. **导航过滤的边界**：`visiblePages` 只影响导航列表；页面能否渲染由 `getSettingsPageMeta` + `isPageAvailable` 决定，所以深链 `shared-databases` 不受影响。设置搜索只来自 `SETTINGS_SEARCH_ITEMS`，其中没有数据库条目，过滤不会让搜索结果失效。
12. **移动端返回**：`handleBack` 对 single 页直接回导航列表，与今天从共享页返回的行为一致，不额外处理。

## 5. 涉及文件

- `packages/ui/src/components/views/SettingsView.tsx`：导航过滤、两个 slug 渲染同一页面并传 `view`；
- `packages/ui/src/components/sections/database/DatabasePage.tsx`：接收 `view`，渲染切换器与共享视图；
- `packages/ui/src/components/sections/database/SharedDatabasesPage.tsx`：主体迁移到 `SharedLibraryView` 后删除；
- `packages/ui/src/components/sections/database/SharedLibraryView.tsx`：新增；
- `packages/ui/src/components/sections/database/DatabaseScopeSwitcher.tsx`：新增；
- `packages/ui/src/components/sections/database/databaseView.ts`：slug → 视图的纯函数，便于测试；
- `packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts`：切换器标签（en + zh-CN，其余语言回退 en）。

## 6. 测试

- 导航规则抽成 `lib/settings/nav.ts` 的纯函数并单测：`databases` 保留、`shared-databases` 与 `home` 排除；
- `databaseView.ts` 的单元测试：`databases` → project，`shared-databases` → shared；
- 现有数据库目录隔离测试保持通过；
- UI type-check、lint 无新增错误；
- 手动检查：桌面与移动端切换、从项目卡片“编辑共享库”跳转、刷新页面后深链仍落在共享视图、切换后滚动位置回到顶部。

## 7. 权衡

`shared-databases` 仍是一个内部 slug，因此深链、搜索与移动端路由不需要迁移；代价是设置导航的过滤规则要显式排除它，未来若共享库需要独立窗口可再拆出。
