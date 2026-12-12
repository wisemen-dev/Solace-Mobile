# UI 配色与组件视觉体系设计书（UI-THEME-SYSTEM-DESIGN）

状态：**已实施验收**（2026-12，纯 CSS 移动适配层升级，覆盖三套主题与全站按钮/浮层/表单组件，PA2353 真机三主题验收通过）。

源码位置：`mobile-web/css/mobile.css`（覆写桌面 `www/css/style.css`，经 `node scripts/build-bridge.mjs` 同步至 `www/css/mobile.css`，不修改上游桌面样式与业务 HTML/JS）。

---

## 1. 设计目标与克制原则

在保留 Solace「书房文学气」与三套性格鲜明主题的前提下，消除以下视觉割裂点：

1. **去黑影脏感**：浅色主题（素笺）全面告别硬编码纯黑阴影，改用低不透明度暖褐漫射投影，纸面恢复轻盈通透。
2. **去硬线框与过饱和**：收敛玄墨的过暗底色与过亮分割线、降彩度提炼灯下的旧黄铜琥珀色，以「柔和面阶 + 1px 顶部微高光」替代厚重线框。
3. **统一阅读浮层色温**：标注工具栏、摘录托盘、拖选确认条、章节提醒、顶/底栏、目录/笔记面板与表冠滚轮全部纳入主题色温体系；「写入摘录 / 写总结」主动作跟随各主题 `--accent`（文字走 `--btn-primary-text` 保 AA/AAA 对比度），取消突兀的硬编码纯白与科技蓝。
4. **四级按钮层级与精致控件**：清晰区分主操作 / 次级表面 / 无框幽灵 / 危险动作；底栏缩放控件收拢为一体化分段胶囊；设置页原生复选框升级为纯 CSS 滑动开关（Toggle Switch）。

---

## 2. 三套主题色值与令牌体系

全套令牌均保证正文/背景 ≥11.9:1、次级文字 ≥4.9:1、强调色与主按钮文字 ≥6.4:1（WCAG AA+）。

### 2.1 基础表面、文字与语义色

| 令牌 | 玄墨 `ink`（沉静夜墨） | 素笺 `paper`（宣纸朱印） | 灯下 `dusk`（胡桃木夜灯） | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `--bg` | `#0a0f18` | `#f3efe6` | `#18120d` | 主画布与阅读底色 |
| `--panel` | `#101724` | `#ebe5d9` | `#221912` | 侧栏、弹窗、抽屉面板底 |
| `--card` | `#172030` | `#fbf9f4` | `#2d2219` | 卡片、输入框、次级控件表面 |
| `--card-hover` | `#202b3f` | `#ffffff` | `#382b20` | 悬停与按压提亮阶 |
| `--line` | `#253145` | `#ded7c9` | `#453629` | 柔化分割与描边 |
| `--text` | `#e6ebf2` | `#2f241d` | `#f0e8dc` | 主文字 |
| `--muted` | `#8f9db2` | `#6e5f52` | `#aa9a87` | 次级与提示文字 |
| `--accent` | `#8ca5d4` | `#9c2b2c` | `#e0a54e` | 雾蓝 / 朱印 / 旧黄铜 |
| `--accent-soft` | `rgba(140, 165, 212, 0.14)` | `rgba(156, 43, 44, 0.10)` | `rgba(224, 165, 78, 0.14)` | 强调柔底与焦点光晕 |
| `--accent-on-soft` | `#96afe0` | `#851e20` | `#e5ae5b` | 选中态文字压柔底专用 |
| `--btn-primary-text` | `#0a0f18` | `#fdfaf5` | `#18120d` | 主按钮文字（与 `--accent` 强对比） |
| `--danger` | `#df726a` | `#b52b35` | `#e97c68` | 统一危险色（收编原 `--danger-flat`） |
| `--danger-soft` | `rgba(223, 114, 106, 0.13)` | `rgba(181, 43, 53, 0.09)` | `rgba(233, 124, 104, 0.14)` | 危险按钮柔和底色 |
| `--warn` | `#dfb46a` | `#8c5608` | `#e3c164` | 警示色 |
| `--success` | `#6fc28e` | `#2f7a53` | `#79bc84` | 读毕进度环/条完成色 |
| `--cover-grad` | `160deg, #1d293b → #121a27` | `160deg, #e7e1d4 → #d9d0be` | `160deg, #3e2e21 → #291e16` | 无封面书卡渐变 |
| `--scrollbar-hover` | `#34445e` | `#c5bcae` | `#5a4838` | 滚动条悬停 |

### 2.2 材质、阴影与浮层令牌

| 令牌 | 玄墨 `ink` | 素笺 `paper` | 灯下 `dusk` | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| `--rim-top` | `rgba(226, 238, 255, 0.08)` | `rgba(255, 255, 255, 0.72)` | `rgba(255, 236, 208, 0.08)` | 卡片/弹窗/胶囊顶部 1px 内高光 |
| `--shadow-sm` | `0 2px 8px rgba(2, 6, 14, 0.28)` | `0 2px 8px rgba(48, 35, 25, 0.06)` | `0 2px 8px rgba(10, 6, 2, 0.30)` | 书卡常态轻影、按钮微影 |
| `--shadow-md` | `0 10px 28px rgba(2, 6, 14, 0.44)` | `0 10px 26px rgba(48, 35, 25, 0.12)` | `0 10px 28px rgba(10, 6, 2, 0.46)` | 悬浮菜单、胶囊、Toast、批量栏 |
| `--shadow-lg` | `0 18px 46px rgba(2, 6, 14, 0.58)` | `0 18px 42px rgba(48, 35, 25, 0.18)` | `0 18px 46px rgba(10, 6, 2, 0.60)` | 对话框、抽屉、目录/笔记面板 |
| `--overlay-dark` | `rgba(14, 20, 32, 0.86)` | `rgba(38, 31, 26, 0.88)` | `rgba(28, 21, 15, 0.88)` | 压在白纸上的创作深玻璃（标注栏/摘录托盘） |
| `--overlay-dark-line` | `rgba(220, 234, 255, 0.14)` | `rgba(255, 248, 236, 0.15)` | `rgba(255, 236, 208, 0.15)` | 创作深玻璃细边 |
| `--float-surface` | `rgba(16, 23, 36, 0.88)` | `rgba(251, 249, 244, 0.92)` | `rgba(34, 25, 18, 0.88)` | 拖选确认条/色板/章节提醒胶囊表面 |
| `--float-line` | `rgba(220, 234, 255, 0.14)` | `rgba(48, 35, 25, 0.12)` | `rgba(255, 236, 208, 0.14)` | 悬浮胶囊描边 |
| `--float-text` | `#e6ebf2` | `#2f241d` | `#f0e8dc` | 悬浮胶囊正文 |
| `--action` | `var(--accent)` | `var(--accent)` | `var(--accent)` | 阅读浮层主动作（选型 A：跟随主题） |

---

## 3. 按钮与核心组件规范

### 3.1 四级按钮权重体系
1. **主操作（`.btn-primary` / `.doc-info-open` / 浮层主动作）**：`--accent` 底色 + `--btn-primary-text` 字色 + 顶部 1px 微亮内高光 + 极轻底影；按压统一 `scale(0.975)`，去生硬 `brightness(1.1)`。
2. **次级表面（弹窗取消、设置操作钮、底栏控制钮、圆形图标钮）**：带轻表面承托（`color-mix(in srgb, var(--card) 78%, transparent)` 或 `--card`）+ 柔和 `--line` 描边 + `--text` 清晰字色，告别干瘪灰框。
3. **无框幽灵（主顶栏 `.topbar .btn-ghost`、阅读关闭 `#btnPreviewClose`）**：透明无框、常静默，按压浮现柔和微底片。
4. **危险操作（`.btn-danger`、`.doc-info-del`、`#btnLinkViewDelete`）**：统一使用 `--danger` + `--danger-soft` 轻底/细边，平板无 hover 下常态即可清晰辨识风险，且不过度扎眼。

### 3.2 阅读页控件精修
- **底栏缩放组（`.preview-zoom`）**：收拢为一体化圆角分段胶囊（Segmented Pill），`−` / 缩放态 / `＋` 共享外框与轻表面底色，内部以 1px 极淡竖线分隔，仍保留 ≥44px 触控高度与宽度。
- **页码跳转区（`.page-jump`）**：柔和圆角与柔光聚焦环（`0 0 0 3px var(--accent-soft)`）。
- **圆形触发器与菜单（`.tools-trigger`、`.tools-menu`、`.doc-info-ico`、`.link-view-dialog .dialog-foot button`）**：统一 `--shadow-md`、`--rim-top` 与按压缩放 `scale(0.93)`。

### 3.3 表单、卡片与开关
- **设置页滑动开关（Toggle Switch）**：对 `.settings-row input[type='checkbox']` 采用纯 CSS `appearance: none` 实现 **42×24px** 胶囊轨道 + **18px** 柔和圆形滑珠（配 `--shadow-sm` 轻影，开启态轨道切 `--accent`，兼容 `focus-visible` 与 `prefers-reduced-motion`），DOM 结构与 `checked` 逻辑零改动。
- **下拉框与输入框**：`.settings-select`、`.field input/select`、`.field-input`、`.search` 统一 10px 圆角（搜索框保持全圆胶囊）、柔和描边与 `0 0 0 3px var(--accent-soft)` 聚焦柔光环；下拉框配主题自适应细三角指示。
- **卡片与面板**：`.doc-card:not(.pile-card)` 增静态 `--shadow-sm`（书架 `.pile-card` 与书脊 `.spine-mode .doc-card` 显式压回 `box-shadow: none`），`.dialog` / `.toc-panel` / `.topbar-more-menu` / `.batch-bar` / `.toast` 统一 `--shadow-md / lg` + `--rim-top` 顶部 1px 内高光。
- **侧栏与设置导航选中态**：克制的 `2.5px` 左侧指示条 + 极轻 `var(--accent-soft)` 柔底与 `--accent-on-soft` 字色。
- **图书简介卡芯片分级**：分类芯片（`.doc-info-chip:not(.doc-info-tag):not(.doc-info-num)`）使用强调柔底，标签（`.doc-info-tag`）保持中性，统计（`.doc-info-num`）保持清晰无强调染色。

---

## 4. 守卫与兼容性

- **摘录 5 色通道锁定**：`--lnk-c0..4` 保持 5 通道不变，确保 `test/color-palette.test.js` 零冲突。
- **触控与隐藏守卫**：保留全部 44px 触控目标与 `[hidden] { display: none !important; }` 纪律。
- **前庭安全与旧 WebView 回退**：新增过渡/按压缩放全部进入文末 `@media (prefers-reduced-motion: reduce)` 关断块；每处行内 `color-mix()` 前均声明静态属性回退，并为无 `backdrop-filter` / `color-mix()` 的旧 WebView 提供 `@supports` 静态色回退。
