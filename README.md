# Crosshair — 游戏屏幕准星覆盖程序

一个基于 Electron 的 Windows 准星覆盖工具：准星始终置顶、窗口透明、鼠标可穿透，适合 FPS 类游戏。支持内置样式、自定义图片导入、系统托盘与全局快捷键。

## 功能

- 全屏透明覆盖窗口，准星渲染在屏幕正中央（支持多显示器，每块屏幕各显示一个）
- 鼠标完全穿透，不影响游戏操作；窗口不抢占焦点
- 内置准星库（323 个图片：简单形状 / 复杂形状 / tiny / 字符形 + 10 款内置 SVG），默认启用经典十字、加号、圆点、圆环间隔加点；支持从准星库一键加入、导入 PNG / SVG
- 任何准星（含默认 4 款）都可删除，删除仅移除列表，准星库原件保留可随时重新加入
- 导入的准星会保存到准星库（`assets/准星图片/导入/`，与「简单形状」同级），误删后可重新加入
- 大小（0%–100%）、透明度（10%–100%）、清晰度（0%–100%，调低可柔化变淡）、水平/垂直位置偏移（±800px，最小步进 1px）实时调节
- 「以当前位置为中心」：把微调后的准星位置固化为新基准，之后「重置居中」回到该位置而非屏幕几何中心
- 自定义颜色：主色 + 描边色（可开关），弹窗内实时编辑，SVG 准星即时染色（PNG 准星保持原色）
- 系统托盘菜单：显示/隐藏、下一个准星、管理面板、开机启动、退出
- 全局快捷键：`Ctrl+Shift+X` 显示/隐藏，`Ctrl+Shift+Z` 循环切换准星
- 设置自动持久化，配置文件位于 `%APPDATA%\crosshair\config.json`，导入图片位于 `%APPDATA%\crosshair\user-crosshairs\`

## 使用

```bash
npm install     # 安装依赖
npm start       # 启动应用
```

启动后屏幕中央会出现准星，右下角托盘出现图标。

### 管理面板

- 托盘右键 →「管理准星」打开面板
- 点击任意准星卡片即可切换；顶部滑块可调大小、透明度、水平/垂直位置偏移，偏移可一键「重置居中」
- 「＋ 导入准星」或直接把 PNG/SVG 拖进窗口导入
- 自定义准星可点击左上角 ✕ 删除（内置准星不可删除）

## 打包

```bash
npm run pack    # 生成免安装目录包（dist/win-unpacked）
npm run dist    # 生成 NSIS 安装包（dist/Crosshair Setup *.exe）
```

> 国内网络下载 Electron 二进制较慢时，可设置镜像后重试：
>
> ```powershell
> $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
> $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
> ```

> 说明：`package.json` 中 `win.signAndEditExecutable` 已设为 `false`，因为提取
> electron-builder 的 winCodeSign 工具需要 Windows 管理员/开发者模式权限
> （普通用户会因无法创建符号链接而失败）。副作用是生成的 exe 不嵌入自定义图标，
> 但安装包本身仍使用自定义图标。如需带图标/签名的正式发布版，请在管理员权限或
> 开启「开发者模式」的环境中移除该选项后重新打包。

## 应用图标

`assets/icons/preview.png` 可预览全部款式，每款包含 `icon.png`（256×256，打包用）与 `tray.png`（32×32，托盘用）：

| 目录 | 样式 |
| --- | --- |
| `classic` | 经典白十字 |
| `custom` | 用户自定义（`assets/custom-icon.png` / `custom-tray.png`，当前默认，来自用户提供的图片） |
| `ring` | 蓝色圆环 |
| `gradient` | 紫蓝渐变十字 |
| `flat` | 扁平电竞蓝十字 |
| `neon` | 霓虹绿准星（暗底发光） |
| `reddot` | 红点准星 |

切换方式：

- 打包图标：修改 `package.json` 中 `build.win.icon` 指向 `assets/icons/<样式>/icon.png`
- 托盘图标：修改 `main.js` 顶部 `TRAY_ICON` 常量指向 `assets/icons/<样式>/tray.png`
- 重新生成：`npm run icons`（生成默认图标）；`node scripts/gen-icon-set.js`（生成全套）

## 项目结构

```
main.js             # Electron 主进程：窗口、托盘、快捷键、IPC、设置持久化
preload.js          # 预加载脚本（contextBridge 桥接）
src/overlay.*       # 准星覆盖窗口
src/manager.*       # 准星管理面板
crosshairs/         # 内置 SVG 准星预设
assets/             # 托盘与打包图标
scripts/gen-icons.js# 图标生成脚本
scripts/render-test.js  # 开发用渲染截图脚本
```

## 开发验证

```bash
npm run smoke      # 冒烟测试：启动 → 创建覆盖窗口 → 4 秒后自动退出
npm run icons      # 重新生成托盘/打包图标
```

## 游戏内准星不显示（如猎杀对决 Hunt: Showdown）的排障

## 更新记录

### v1.1.0
- 新增准星库：内置 300+ 图片，支持从库中搜索、分组浏览并加入。
- 默认准星精简为：经典十字、加号、圆点、圆环间隔加点；所有准星均可删除。
- 导入的准星会同时保存到准星库（`assets/准星图片/导入`），误删后可从库中重新加入。
- 修复管理面板准星缩略图全部无法显示、覆盖层空白的问题（SVG 读取白名单未包含启用目录）。
- 修复无法切换准星的问题（重构时遗漏了 `allCrosshairs` 定义）。
- 修复准星库「已加入」标记误判的问题（改为按文件内容哈希匹配，不再按名称）。
- 每个准星独立记忆大小、透明度、清晰度、位置与颜色，切换准星时自动恢复各自设置。
- 已加入的准星支持重命名。
- 图片格式（PNG）准星不可改色，颜色按钮自动置灰。
- 大小调节范围提升至 0–150%。
- 同一准星可从库中重复添加多份。
- 删除准星新增确认弹窗，可勾选「不再提示，下次直接删除」。
覆盖层自带「置顶守卫」（每 2 秒强制置顶，v1.0.1+）。若在游戏中仍看不到准星，按顺序检查：

1. **显示模式**：游戏内把「全屏 (Fullscreen)」改为「无边框窗口 (Borderless)」。独占全屏会独占显示层，任何第三方覆盖层都无法显示
2. **管理员权限**：带反作弊（如 EAC）的游戏若以管理员身份运行，其窗口层级高于普通程序。请**右键 Crosshair → 以管理员身份运行**
3. **全屏优化**：Windows 可能对游戏启用「全屏优化」，可在游戏 exe 属性 → 兼容性 → 勾选「禁用全屏优化」
4. **准星被隐藏**：按 `Ctrl+Shift+X` 确认准星处于显示状态

## 说明

- 若游戏以独占全屏运行，可能需要切换为「无边框窗口」模式才能让覆盖层显示
- 准星颜色固定为白色（带黑色描边，深浅背景下均可见）