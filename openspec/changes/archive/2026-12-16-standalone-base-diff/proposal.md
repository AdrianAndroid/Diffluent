## Why

Base Diff 的 Git 阅读流程值得脱离 IDE 使用，核心是持续查看一整个 changeset，而不是只比较两个文件。

## What Changes

- 新增本地桌面应用，可打开和切换 Git 仓库、选择基准与目标。
- 提供单一连续阅读视图、可搜索文件抽屉、并排/统一差异、阅读位置恢复、自动刷新和暂停。
- 提供 Git Blame、受保护的工作区编辑和单块还原；不执行暂存、提交或 push。

## Capabilities

### New Capabilities
- `git-review`: 独立的本地 Git changeset 阅读与受保护编辑。

### Modified Capabilities

无。

## Impact

新项目，不迁移插件代码、不改动现有 IDE。开发、验证和打包均在 Diffluent 目录内；首发以本机 macOS arm64 产物为准，不上传 GitHub。
