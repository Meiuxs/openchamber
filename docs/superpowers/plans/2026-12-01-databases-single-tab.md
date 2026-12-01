# 数据库设置单入口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把“数据库”和“共享数据库”合并为一个设置入口，页内切换项目作用域与全局共享库。

**Architecture:** `databases` 仍是唯一导航项；`shared-databases` 保留为内部 slug，只用于深链、标题与移动端路由。`SettingsView` 对两个 slug 渲染同一个 `DatabasePage`，用 `view` 区分；页内用 `SettingsChipGroup` 切换，共享库主体抽成 `SharedLibraryView`。

**Tech Stack:** TypeScript、React、zustand、bun:test。

**Spec:** `docs/superpowers/specs/2026-12-01-databases-single-tab-design.md`

## Global Constraints

- 导航只有 `databases` 一个入口；`home` 仍排除。
- `shared-databases` 不得从 `SETTINGS_PAGE_METADATA` 删除：`resolveSettingsSlug`、`pageTitle.ts`、移动端 `getPageTitle` 都依赖它。
- 作用域切换必须走 `useUIStore.getState().openSettingsAt(...)`，不用本地 state，保证深链与历史行为不变。
- 产品代码不写注释（`openchamber(no-comments)`）；组件文件不导出非组件（`react(only-export-components)`），纯函数放 `.ts`。
- 新增文案进入 `db-bindings.i18n.ts`：`en` 与 `zh-CN` 必须完整；其余 locale 已有 `...dbBindingsI18n.en` 回退。
- 测试运行方式：UI 用 `node scripts/run-isolated-tests.mjs <roots>` 或单文件 `bun test --conditions=openchamber-source <file>`。
- UI type-check 的既有基线是 19 个错误（`deepLinkNavigation.ts`、`useNativePushRegistration.ts`、`useTraySync.test.tsx`、`nativeNotifications*.ts`）；本次不得增加。
- 当前分支已合入 `main`；新工作从最新 `main` 拉新分支。

## Review Focus

1. **深链与刷新**：直接打开 `shared-databases` 必须落到共享视图；切回项目视图后刷新仍停在项目视图。
2. **移动端**：导航只有一个“数据库”；进入共享视图时头部标题显示“共享数据库”，返回回到导航列表。
3. **切换副作用**：切换作用域后滚动回到顶部；项目侧未关闭的对话框不会带到共享视图，也不会在切回时重新弹出。
4. **项目视图回归**：项目选择器、刷新、绑定卡片、可启用共享库区、各类对话框行为与今天一致。
5. **导航过滤边界**：过滤只影响导航列表，不影响页面渲染；其它设置页顺序与可见性不变。

---

## 文件结构

| 文件 | 责任 |
|---|---|
| `packages/ui/src/lib/settings/nav.ts`（新） | 哪些设置页进入导航列表 |
| `packages/ui/src/lib/settings/nav.test.ts`（新） | 导航过滤规则 |
| `packages/ui/src/components/views/SettingsView.tsx`（改） | 使用导航过滤；两个 slug 渲染同一页面 |
| `packages/ui/src/components/sections/database/databaseView.ts`（新） | slug → 视图的纯映射 |
| `packages/ui/src/components/sections/database/databaseView.test.ts`（新） | 映射测试 |
| `packages/ui/src/components/sections/database/SharedLibraryView.tsx`（新） | 共享库主体（无页面壳） |
| `packages/ui/src/components/sections/database/SharedDatabasesPage.tsx`（改后删） | 过渡期薄壳 |
| `packages/ui/src/components/sections/database/DatabaseScopeSwitcher.tsx`（新） | 页内作用域切换 |
| `packages/ui/src/components/sections/database/DatabasePage.tsx`（改） | 接收 `view`，渲染切换器与共享视图 |
| `packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts`（改） | 切换器文案 |

---

### Task 0: 从最新 main 拉分支

**Files:** 无代码改动

- [ ] **Step 1: 确认上一个分支已合入 main**

Run:
```bash
git merge-base --is-ancestor HEAD main && echo merged
```
Expected: `merged`

- [ ] **Step 2: 基于 main 建新分支**

Run:
```bash
git switch -c Meiuxs/数据库设置合并 main
```
Expected: `Switched to a new branch 'Meiuxs/数据库设置合并'`

- [ ] **Step 3: 确认工作区只有设计文档改动**

Run:
```bash
git status --porcelain
```
Expected: 只有 `docs/superpowers/specs/2026-12-01-databases-single-tab-design.md`（以及本计划文件）。

---

### Task 1: 导航过滤规则

**Files:**
- Create: `packages/ui/src/lib/settings/nav.ts`
- Create: `packages/ui/src/lib/settings/nav.test.ts`
- Modify: `packages/ui/src/components/views/SettingsView.tsx:250-259`

**Interfaces:**
- Produces: `isSettingsNavPage(page: SettingsPageMeta): boolean`、`settingsNavPages(pages: readonly SettingsPageMeta[]): SettingsPageMeta[]`

- [ ] **Step 1: 写失败测试**

```ts
// packages/ui/src/lib/settings/nav.test.ts
import { describe, expect, test } from 'bun:test';

import type { SettingsPageMeta } from './metadata';
import { getSettingsPageMeta } from './metadata';
import { isSettingsNavPage, settingsNavPages } from './nav';

const metaOf = (slug: string): SettingsPageMeta[] => {
  const meta = getSettingsPageMeta(slug);
  return meta ? [meta] : [];
};

describe('settings nav pages', () => {
  test('keeps databases and drops shared databases plus home', () => {
    const pages = ['home', 'databases', 'shared-databases', 'mcp'].flatMap(metaOf);
    expect(settingsNavPages(pages).map((page) => page.slug)).toEqual(['databases', 'mcp']);
  });

  test('reports shared databases as a non-nav page', () => {
    const shared = metaOf('shared-databases')[0];
    const databases = metaOf('databases')[0];
    if (!shared || !databases) throw new Error('metadata missing');
    expect(isSettingsNavPage(shared)).toBe(false);
    expect(isSettingsNavPage(databases)).toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
cd packages/ui && bun test --conditions=openchamber-source src/lib/settings/nav.test.ts
```
Expected: FAIL，`Cannot find module './nav'`

- [ ] **Step 3: 实现导航规则**

```ts
// packages/ui/src/lib/settings/nav.ts
import type { SettingsPageMeta, SettingsPageSlug } from './metadata';

const NON_NAV_PAGE_SLUGS: ReadonlySet<SettingsPageSlug> = new Set<SettingsPageSlug>([
  'home',
  'shared-databases',
]);

export const isSettingsNavPage = (page: SettingsPageMeta): boolean => !NON_NAV_PAGE_SLUGS.has(page.slug);

export const settingsNavPages = (pages: readonly SettingsPageMeta[]): SettingsPageMeta[] =>
  pages.filter(isSettingsNavPage);
```

- [ ] **Step 4: 在 SettingsView 使用它**

把 `visiblePages` 的第一个过滤换成 `settingsNavPages`：

```tsx
import { settingsNavPages } from '@/lib/settings/nav';
```

```tsx
const visiblePages = React.useMemo(() => {
  const allowedPages = visiblePageSlugs ? new Set<SettingsPageSlug>(visiblePageSlugs) : null;
  return settingsNavPages(SETTINGS_PAGE_METADATA)
    .filter((page) => !allowedPages || allowedPages.has(page.slug))
    .filter((page) => isPageAvailable(page, runtimeCtx))
    .filter((page) => !(runtimeCtx.isVSCode && page.slug === 'projects'))
    .filter((page) => !(isMobile && page.slug === 'shortcuts'));
}, [runtimeCtx, isMobile, visiblePageSlugs]);
```

- [ ] **Step 5: 运行测试确认通过**

Run:
```bash
cd packages/ui && bun test --conditions=openchamber-source src/lib/settings/nav.test.ts
```
Expected: PASS（2 个用例）

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/lib/settings/nav.ts packages/ui/src/lib/settings/nav.test.ts packages/ui/src/components/views/SettingsView.tsx
git commit -m "feat(ui): show one databases entry in settings"
```

---

### Task 2: slug → 视图映射

**Files:**
- Create: `packages/ui/src/components/sections/database/databaseView.ts`
- Create: `packages/ui/src/components/sections/database/databaseView.test.ts`

**Interfaces:**
- Produces: `type DatabaseSettingsView = 'project' | 'shared'`、`databaseViewOfSlug(slug: 'databases' | 'shared-databases'): DatabaseSettingsView`

- [ ] **Step 1: 写失败测试**

```ts
// packages/ui/src/components/sections/database/databaseView.test.ts
import { describe, expect, test } from 'bun:test';

import { databaseViewOfSlug } from './databaseView';

describe('database settings view', () => {
  test('maps the project and shared slugs', () => {
    expect(databaseViewOfSlug('databases')).toBe('project');
    expect(databaseViewOfSlug('shared-databases')).toBe('shared');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
cd packages/ui && bun test --conditions=openchamber-source src/components/sections/database/databaseView.test.ts
```
Expected: FAIL，`Cannot find module './databaseView'`

- [ ] **Step 3: 实现映射**

```ts
// packages/ui/src/components/sections/database/databaseView.ts
export type DatabaseSettingsView = 'project' | 'shared';

export const databaseViewOfSlug = (slug: 'databases' | 'shared-databases'): DatabaseSettingsView =>
  slug === 'shared-databases' ? 'shared' : 'project';
```

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
cd packages/ui && bun test --conditions=openchamber-source src/components/sections/database/databaseView.test.ts
```
Expected: PASS（1 个用例）

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/sections/database/databaseView.ts packages/ui/src/components/sections/database/databaseView.test.ts
git commit -m "feat(ui): map settings slugs to database views"
```

---

### Task 3: 抽出共享库主体

**Files:**
- Create: `packages/ui/src/components/sections/database/SharedLibraryView.tsx`
- Modify: `packages/ui/src/components/sections/database/SharedDatabasesPage.tsx`

**Interfaces:**
- Consumes: 现有 `useDbSharedStore`、`BindingDialog`、`emptySpec`
- Produces: `SharedLibraryView: React.FC`（不渲染 `SettingsPageLayout`）

- [ ] **Step 1: 迁移主体**

把 `SharedDatabasesPage.tsx` 第 42–190 行的组件体整体搬到新文件：

- 组件名改为 `SharedLibraryView`；
- 删除 `SettingsPageLayout` 的 import、`useI18n` 之外不再需要的页面标题引用；
- `return` 从 `<SettingsPageLayout …>` 改为 `<> … </>`，只保留原来布局内部的子节点（工具栏、错误态、空态、卡片网格、两个 Dialog）；
- 其余 store、状态、handlers 原样保留。

新文件结构（除下面列出的改名与外壳变化外，组件体逐行保留原内容）：

```tsx
import React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import {
  SETTINGS_CARD_GRID_CLASS,
  SettingsAddCard,
  SettingsCard,
  SettingsCardChip,
  SettingsCardIcon,
  SettingsCardPill,
  SettingsCardToolbar,
} from '@/components/sections/shared/SettingsCards';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import {
  specOfSharedDefinition,
  sharedInputOf,
  type DbBindingSpec,
  type SharedDbDefinition,
} from '@/lib/db-bindings/dsn';

import { BindingDialog } from './BindingDialog';
import { emptySpec } from './bindingSpec';

const relativeTimeOf = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

export const SharedLibraryView: React.FC = () => {
  // 这里放原 SharedDatabasesPage 第 43–93 行的 hooks 与 handlers，
  // 以及第 97–187 行的 JSX，但去掉 <SettingsPageLayout> 外壳。
};
```

- [ ] **Step 2: 页面改为薄壳**

```tsx
// packages/ui/src/components/sections/database/SharedDatabasesPage.tsx
import React from 'react';

import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { useI18n } from '@/lib/i18n';

import { SharedLibraryView } from './SharedLibraryView';

export const SharedDatabasesPage: React.FC = () => {
  const { t } = useI18n();
  return (
    <SettingsPageLayout title={t('settings.page.sharedDatabases.title')} namedBySidebar>
      <SharedLibraryView />
    </SettingsPageLayout>
  );
};
```

- [ ] **Step 3: 验证行为未变**

Run:
```bash
bun run --cwd packages/ui type-check
```
Expected: 仍是基线 19 个错误，`SharedLibraryView.tsx` / `SharedDatabasesPage.tsx` 无错误。

- [ ] **Step 4: 提交**

```bash
git add packages/ui/src/components/sections/database/SharedLibraryView.tsx packages/ui/src/components/sections/database/SharedDatabasesPage.tsx
git commit -m "refactor(ui): extract the shared database library view"
```

---

### Task 4: 页内切换器与双视图

**Files:**
- Create: `packages/ui/src/components/sections/database/DatabaseScopeSwitcher.tsx`
- Modify: `packages/ui/src/components/sections/database/DatabasePage.tsx`
- Modify: `packages/ui/src/components/views/SettingsView.tsx:654-657`
- Modify: `packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts`

**Interfaces:**
- Consumes: `DatabaseSettingsView`、`databaseViewOfSlug`
- Produces: `DatabaseScopeSwitcher: React.FC<{ view: DatabaseSettingsView }>`

- [ ] **Step 1: 加文案**

在 `en` 块内（`settings.page.sharedDatabases.title` 附近）加：

```ts
'settings.db.scope.aria': 'Database scope',
'settings.db.scope.project': 'This project',
'settings.db.scope.shared': 'Shared library',
```

在 `'zh-CN'` 块内对应位置加：

```ts
'settings.db.scope.aria': '数据库范围',
'settings.db.scope.project': '本项目',
'settings.db.scope.shared': '共享库',
```

- [ ] **Step 2: 写切换器组件**

```tsx
// packages/ui/src/components/sections/database/DatabaseScopeSwitcher.tsx
import React from 'react';

import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';

import type { DatabaseSettingsView } from './databaseView';

export const DatabaseScopeSwitcher: React.FC<{ view: DatabaseSettingsView }> = ({ view }) => {
  const { t } = useI18n();
  return (
    <SettingsChipGroup<DatabaseSettingsView>
      value={view}
      aria-label={t('settings.db.scope.aria')}
      className="mb-3"
      options={[
        { value: 'project', label: t('settings.db.scope.project') },
        { value: 'shared', label: t('settings.db.scope.shared') },
      ]}
      onChange={(next) => {
        useUIStore.getState().openSettingsAt(next === 'shared' ? 'shared-databases' : 'databases');
      }}
    />
  );
};
```

- [ ] **Step 3: DatabasePage 接收 view**

顶部 import：

```tsx
import { DatabaseScopeSwitcher } from './DatabaseScopeSwitcher';
import type { DatabaseSettingsView } from './databaseView';
import { SharedLibraryView } from './SharedLibraryView';
```

组件签名与关闭副作用：

```tsx
export const DatabasePage: React.FC<{ view: DatabaseSettingsView }> = ({ view }) => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  // …现有 hooks 不动…
```

在现有 `useEffect`（`ensureShared` 那个）之后加：

```tsx
  React.useEffect(() => {
    setDialogSpec(null);
    setDialogExistingName(null);
    setDeleteTarget(null);
    setEnableTarget(null);
    setPointerTarget(null);
  }, [view]);
```

共享视图早返回，放在所有 hooks 与 handlers 之后、原 `return` 之前：

```tsx
  if (view === 'shared') {
    return (
      <SettingsPageLayout
        key="shared"
        title={t('settings.page.databases.title')}
        namedBySidebar
      >
        <DatabaseScopeSwitcher view={view} />
        <SharedLibraryView />
      </SettingsPageLayout>
    );
  }
```

项目视图的 `SettingsPageLayout` 加 `key="project"`，并在布局内第一行插入切换器：

```tsx
    <SettingsPageLayout
      key="project"
      title={t('settings.page.databases.title')}
      namedBySidebar
    >
      <DatabaseScopeSwitcher view={view} />
      <SettingsCardToolbar
```

- [ ] **Step 4: SettingsView 渲染同一页面**

```tsx
import { databaseViewOfSlug } from '@/components/sections/database/databaseView';
```

```tsx
      case 'databases':
      case 'shared-databases':
        return <DatabasePage view={databaseViewOfSlug(slug)} />;
```

同时删除 `SharedDatabasesPage` 的 import（`packages/ui/src/components/views/SettingsView.tsx:35`）。

- [ ] **Step 5: 验证**

Run:
```bash
bun run --cwd packages/ui type-check
```
Expected: 仍为 19 个基线错误，数据库相关文件无错误。

Run:
```bash
cd packages/ui && node ../../scripts/run-isolated-tests.mjs src/components/sections/database src/lib/settings
```
Expected: 全部通过（`src/lib/settings` 的既有测试如受环境影响，与改动前一致）。

Run:
```bash
bun run --cwd packages/ui lint
```
Expected: 只有 `SourceBoardMetaEditors.tsx` 两个既有错误；新文件无错误。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/components/sections/database/DatabaseScopeSwitcher.tsx \
  packages/ui/src/components/sections/database/DatabasePage.tsx \
  packages/ui/src/components/views/SettingsView.tsx \
  packages/ui/src/lib/i18n/messages/db-bindings.i18n.ts
git commit -m "feat(ui): switch database scope inside one settings page"
```

---

### Task 5: 删除过渡外壳并收尾

**Files:**
- Delete: `packages/ui/src/components/sections/database/SharedDatabasesPage.tsx`

- [ ] **Step 1: 确认没有引用**

Run:
```bash
grep -rn "SharedDatabasesPage" packages/ui/src --include=*.ts --include=*.tsx
```
Expected: 无输出。

- [ ] **Step 2: 删除文件**

```bash
git rm packages/ui/src/components/sections/database/SharedDatabasesPage.tsx
```

- [ ] **Step 3: 全量验证**

Run:
```bash
bun run --cwd packages/ui type-check
```
Expected: 19 个基线错误，无新增。

Run:
```bash
cd packages/ui && node ../../scripts/run-isolated-tests.mjs src/components/sections/database src/lib/settings
```
Expected: 全部通过。

Run:
```bash
bun run --cwd packages/ui lint
```
Expected: 只有 `SourceBoardMetaEditors.tsx` 两个既有错误。

- [ ] **Step 4: 提交**

```bash
git add -A packages/ui/src/components/sections/database
git commit -m "refactor(ui): drop the standalone shared databases page"
```

- [ ] **Step 5: 手工检查清单**

- 设置导航只出现一个“数据库”，直接打开 `shared-databases`（`openSettingsAt`）落到共享视图；
- 共享视图 → 本项目：滚动回到顶部，项目选择器与刷新按钮出现；
- 打开项目卡片“编辑共享库”跳到共享视图，选中该定义；
- 移动端头部标题随作用域变化，返回回到导航列表；
- 项目视图加/改/删/设主/启用共享库流程与改动前一致。

---

## 合入与推送

- 全部任务完成后 `git switch main` 不可行（main 被主工作区占用），按仓库惯例在 `D:/Code/openchamber` 执行 `git merge --no-ff Meiuxs/数据库设置合并`；
- 合并后在 main 复跑 `bun run --cwd packages/ui type-check`、数据库隔离测试；
- `git -C D:/Code/openchamber push fork main`。
