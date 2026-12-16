# Diffluent 开发进度

此文件按阶段更新；可用需求以 OpenSpec 为准。

- [x] 盘点现有 Base Diff，确认工作区/分支语义和独立版范围：[功能盘点](BASE-DIFF.md)。
- [x] 初始化 OpenSpec CLI 1.17.0，写入 `standalone-base-diff` 的提案、设计、规格和任务。
- [x] Git 引擎、桌面入口与安全写回已实现，真实 Git fixture 首轮 3 项通过。
- [x] 连续阅读、文件抽屉、位置恢复与编辑已实现；Vite 构建通过，进入桌面验收。
- [x] 验证和打包完成：本地 Git fixture 3/3，开发态及最终 `.app` 隐藏窗口 E2E 通过；OpenSpec 主规格 strict 校验通过。

## 交付

- 应用：`release/Diffluent-darwin-arm64/Diffluent.app`，0.1.0，macOS arm64，约 252 MiB。本地 ad-hoc 签名通过 `codesign --verify --deep --strict`；没有 Developer ID 公证。
- 审查辅助：[实际界面截图](preview.png)，内容来自临时测试仓库。
- OpenSpec 主规格：`openspec/specs/git-review/spec.md`；提案、设计和勾选后的计划已归档至 `openspec/changes/archive/2026-12-16-standalone-base-diff/`。
- 本地 Git 仓库已初始化；无提交、无远端、无上传。未启动前台窗口，未修改插件或 IDE。

## 验收过程

- 首次打包得到 arm64 `.app`；严格签名校验发现原始 Electron 签名失效，改为打包后执行本地 ad-hoc 签名并复验。
- 隐藏窗口验收发现：跳回已驱逐缓存的文件时，旧的视口通知和加载标记会阻止重新加载；占位块若把锚点夹到最底，重开时会误判为下一个文件。两处已修复，导航、冻结/刷新、有冲突时保留草稿、重开恢复块内位置、分支只读及 Blame 的隐藏窗口验收全部通过。

## 决策记录

- 选择 Electron，复用开源 diff 和语法高亮组件，而不是 fork Diverge；不继承目录比较、同步、批量覆盖功能。
- 不修改插件；不建远端仓库、不上传。测试不打开用户 IDE 或抢占桌面焦点。
