# GitLab issue 与 MR 模板

这些文件是可复制的 GitLab 模板，不会自动生效。使用方按以下路径复制到目标仓库：

- 外部 Bug 模板：`docs/gitlab-issue-templates/Bug.md` -> `.gitlab/issue_templates/Bug.md`
- 外部 Feature 模板：`docs/gitlab-issue-templates/Feature.md` -> `.gitlab/issue_templates/Feature.md`
- 内部 Bug 模板：`docs/gitlab-issue-templates/Internal-Bug.md` -> `.gitlab/issue_templates/Internal-Bug.md`
- 内部 Feature 模板：`docs/gitlab-issue-templates/Internal-Feature.md` -> `.gitlab/issue_templates/Internal-Feature.md`
- 手动 MR 模板：`docs/gitlab-mr-templates/AI.md` -> `.gitlab/merge_request_templates/AI.md`

自动化创建的 MR 描述由 `packages/web/server/lib/gitlab-issues/mr-description.ts` 渲染，路径 `.gitlab/merge_request_templates/AI.md` 只用于人工新建 MR。

ui 内置模板与 `docs/gitlab-issue-templates/{Bug,Feature}.md` 的正文章节保持一致，`create-issue.mjs` 的默认骨架与各来源必填小节保持一致；修改任一处时同步修改另外两处并运行同步测试。
