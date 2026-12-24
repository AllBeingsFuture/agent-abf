# Windows UI baseline

记录日期：2026-12-24。本文保存改动前的检查结果；本次实现与验证见 [Windows desktop adaptation](windows-ui.md)。

## 源码与构建

- 检查基于 `main` 的提交 `7f8a2c1f31bfb734bafa75c5705422d153f3f292`。
- 应用版本为 `0.1.2`，使用上游 `npm run package:win` 构建 Windows x64 NSIS 安装包。
- 构建前后没有修改上游源码和锁文件。
- 安装包 SHA256：`8138fc7aaa54e2da85cdb556d0ad513d8958237a2b415d025616a4c37615a992`。
- 安装包、依赖、缓存、运行数据、截图和完整日志保留在本地工作目录，不纳入版本控制。

## 已确认的界面问题

| 范围 | 观察结果 | 源码位置 |
| --- | --- | --- |
| 应用图标 | 用户反馈 Windows 桌面图标与应用 Logo 不一致。Windows 打包配置为 `win: {}`，构建日志显示 `default Electron icon is used`；应用界面及运行窗口使用 `abf.png`，仓库尚无 Windows `.ico` 资源。 | `scripts/package.mjs`、`public/abf.png`、`desktop/main.ts` |
| 窗口外壳 | 窗口统一使用 `hiddenInset` 和 macOS 红绿灯坐标，尚未按 Windows 单独适配。本机运行时仍显示原生菜单栏。 | `desktop/main.ts` |
| 内容空间 | 默认窗口为 1030 × 650，本机实际内容区域为 1014 × 585；侧栏仍保留 50px 的 macOS 红绿灯占位。 | `desktop/main.ts`、`src/style.css` |
| 字体 | 字体栈优先使用 Apple 系统字体与苹方。本机实际导航文字使用 Microsoft YaHei，声明的 500 和 600 字重均映射到 Semibold。 | `src/style.css` |
| 设置布局 | 设置主区域额外保留 46px 的拖动区域；默认尺寸下，设置侧栏内容高度超过可视区域。 | `src/settings.css` |
| 控件反馈 | 按钮已有 140ms 颜色等过渡；设置开关虽切换位置，但轨道及滑块没有过渡动画。 | `src/style.css`、`src/settings.css` |
| 页面切换 | 设置内容按 section 的 key 替换，尚无统一的页面切换动效。 | `src/Settings.tsx` |
| 平台操作 | 文件编辑器仅处理 Meta+S，提示显示 ⌘S；通知设置链接使用 macOS 系统设置协议。 | `src/Files.tsx`、`desktop/main.ts` |

模型菜单淡入、思考状态动画等已有实现由平台共享。当前证据不能证明 Mac 版拥有一套额外的网页动画实现。

## 验证与边界

- 本机环境为 Windows 10 Pro 19045，显示器为 2560 × 1440，缩放比例为 100%。
- 运行检查中 GPU 合成已启用，系统未请求减少动态效果。
- 已从安装包解出程序并启动，检查主页、设置、IPC 状态和两个 Agent 入口，没有捕获到页面脚本错误；未执行安装程序或发起真实 Agent 任务。
- 已核对包内 54 个后端编译文件及入口 HTML，与本次构建一致。
- 完整上游测试未通过且未完成：出现 Windows 临时目录清理 `EPERM`、等待断言失败及 `spawn gh ENOENT`，随后终止了持续未退出的本次测试进程。启动检查不能替代完整业务测试。
- 没有 Mac 实机或同版本录屏，尚未完成两平台动效与性能的实测比较。

后续在独立分支实施 Windows 窗口操作、字体、布局、快捷键及图标适配。动效由使用者另行实现，本次不新增动效。

基线阶段确认的新增修复目标：从现有品牌 Logo 制作 Windows 多尺寸图标，统一安装程序与应用 EXE，并供桌面快捷方式、开始菜单、任务栏及窗口使用。实现后已检查 EXE 与安装包内嵌资源；未执行系统安装，因此实际安装后的快捷方式仍待验收。
