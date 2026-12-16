# Diffluent

**一个不依赖 IDE 的本地 Git 差异阅读器。** 选基准和目标，在同一个窗口连续读完整组改动；代码不会上传。

## 打开应用

macOS Apple Silicon：打开 [`release/Diffluent-darwin-arm64/Diffluent.app`](release/Diffluent-darwin-arm64/Diffluent.app)，点「打开仓库」，选择本机 Git 仓库。目标默认是**工作区**（含暂存、未暂存和未忽略的未跟踪文件）；切到其他分支后，比较两边最新提交，只读。不用 merge-base，也不会自动 fetch。

- **文件**（`⌥B`）：展开抽屉，搜索路径，点文件直接跳到对应段落；「定位」反查当前可见文件，可「钉住」抽屉。
- **阅读**：并排/统一、忽略空白、展开未修改行；用 `J` / `K` 或顶部箭头跳下一处/上一处差异。
- **刷新**：默认每约 2 秒检查一次；「快照」暂停；「刷新」保留位置，「重新加载」主动回到开头。
- **编辑**：工作区文件标题点「编辑工作区」，或者在某个改动片段点「还原此处…」，确认再保存。不修改 Git 暂存区。文件已经被外部修改时，保存会拒绝覆盖，草稿留在当前应用会话中。
- **Blame**：在差异区域右键打开，默认关闭，仅显示作者名和日期，不展示邮箱。

也可从终端打开仓库并定位变化文件（`--file` 为仓库相对路径）：

```bash
open -n release/Diffluent-darwin-arm64/Diffluent.app --args --repo /path/to/repo --file src/example.ets
```

## 开发与验证

需要 macOS、系统 Git 和 Node.js 22.12+。初始化与打包需下载构建依赖和 Electron；已打包应用不需要 Node.js 或网络。

```bash
npm ci
npm test
npm run test:ui
npm run package:mac
```

- `npm test` 使用临时目录内的真实 Git 仓库。
- `npm run test:ui` 驱动真实 Electron 隐藏窗口，不使用或重启现用 IDE。
- `npm run package:mac` 生成本机 arm64 `.app`，不包含 Developer ID 签名或公证，不用于未经验证的公开分发。

## 当前边界

只读磁盘已保存内容；不读取 IDE 未保存缓冲区，也不接管 IDE 右键菜单。超过 512 KiB、二进制、非 UTF-8、链接及子模块降级显示；`.ets` 用 TypeScript 高亮。非工作区比较无法编辑；工作区不创建已删除的文件。混合换行符文件进入文本编辑器时按 LF 保存；全 CRLF 文件保留 CRLF。应用不做 Git 写操作、拉取远端、三方合并或提交历史浏览。

- [Base Diff 功能盘点](docs/BASE-DIFF.md)
- [开发进度与验收记录](docs/PROGRESS.md)
- [OpenSpec 需求](openspec/)
