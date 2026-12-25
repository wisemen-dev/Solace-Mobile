# 空白画板与书写态下拉草稿 · 工程设计（v1.0）

## 0. 目标与范围

| 编号 | 功能 | 一句话定义 |
|---|---|---|
| F1 | 空白画板 | 与书籍无关的独立手写本。支持选背景（5 种纹样 × 4 种纸色 × 3 档间距），支持多页、钢笔、荧光笔、橡皮、撤销/重做与自动保存；具备画板库用于浏览、新建、重命名、删除 |
| F2 | 下拉草稿 | 在阅读页（阅读态与**手写标注模式**均可）下拉出临时草稿纸覆盖在页面上方，随手演算或记录，支持一键清空（含 5s 撤销）或保存为独立画板 |

**不做**：导出 PNG/PDF 分享、保存草稿时同步生成书籍笔记 `.md`、桌面端渲染画板。
（v1.0 原列「本期不做」的两项后来有变：画板内双指缩放平移已在后续迭代落地——双指捏合 0.5–5 倍 + 拖拽平移，内核 `sketch-zoom.mjs`；「画板加入命令面板搜索」随平板端移除命令面板而作废。）

**工程不变量：**
- **桌面端互通零影响**：全部持久化数据落在 `SolaceLibrary/boards/`，平板端专有，随整库搬运，桌面端静默忽略。
- **零 sync 补丁**：所有入口与 DOM 由 `mobile-web/` 运行时注入，`scripts/sync-www.mjs` 补丁数保持 15 处，不修改桌面仓库源码、`library-core.mjs` 与 Java 原生插件。
- **复用既有核心**：从 `ink.js` 与 `annotations-core.mjs` 抽取纯函数共用，不重写已在真机验收通过的手写采样与渲染管线。

---

## 1. 总体架构

```mermaid
flowchart TD
  subgraph UI["mobile-web（新增）"]
    BL["board-library.js 画板库"]
    BE["board-editor.js 画板编辑器"]
    SP["scratch-pad.js 下拉草稿"]
    SC["scratch-core.mjs 下拉/吸附纯函数"]
    SE["sketch-surface.js 书写面引擎（共用）"]
    BG["sketch-bg.mjs 背景纹样（纯函数）"]
    IR["ink-render.mjs 笔迹渲染（纯函数，自 ink.js 抽出）"]
  end
  INK["ink.js（手写标注，既有）"]
  BOOT["bridge/boot.mjs window.solace.*Board* / *Scratch*"]
  CORE["bridge/boards-core.mjs（新增）"]
  SCHEMA["bridge/stroke-schema.mjs（共用校验）"]
  FS["fs-adapter → SolaceLibrary/boards/"]

  BL --> BE
  BE --> SE
  SP --> SE
  SP --> SC
  SE --> IR
  SE --> BG
  INK --> IR
  BL & BE & SP --> BOOT --> CORE --> FS
  CORE --> SCHEMA
```

---

## 2. 数据设计

### 2.1 目录布局

```
SolaceLibrary/boards/
├── index.json            # 画板清单缓存（列表页只读这一份）
├── <uuid>.json           # 单个画板的全部内容
├── <uuid>.thumb.jpg      # 首页缩略图（约 320px 宽，JPEG，渲染层生成）
└── scratch.json          # 下拉草稿的未保存态（全局单份，防杀进程丢稿）
```

### 2.2 画板文件 `<uuid>.json`（version 1）

```json
{
  "version": 1,
  "id": "uuid",
  "title": "未命名画板",
  "createdAt": "ISO",
  "updatedAt": "ISO",
  "bg": { "pattern": "dot", "paper": "ivory", "spacing": 24 },
  "size": { "w": 1000, "h": 1414 },
  "origin": { "docId": "uuid", "docTitle": "…", "page": 12 },
  "pages": [ { "strokes": [ /* 同 annotations 的 stroke 结构 */ ] } ]
}
```

- **stroke 结构与 `annotations/` 完全一致**：`{ tool: 'pen' | 'hl', color, width, pressure: 0 | 1, pressureCurve?, stabilizer?, stabilizerScale?, pts: [x, y(, p)…] }`，共用 `bridge/stroke-schema.mjs` 校验与 `ink-render.mjs` / `ink-erase.mjs`。
- **坐标系**：页面单位空间（左上原点，y 向下）。竖版 A4 为 `1000 × 1414`，横版为 `1414 × 1000`；渲染时按 `k = 画布设备像素宽 / size.w` 等比映射。
- `origin` 可选，由 F2 保存时写入来源书目与页码；`bg` 仅存参数，换背景不改动已有笔迹。

### 2.3 清单缓存 `index.json`

`{ version: 1, boards: [{ id, title, createdAt, updatedAt, bg, size, pageCount, origin? }] }`，按 `updatedAt` 倒序。

- 缺失或损坏时（损坏文件留档为 `boards/index.corrupt-<n>.json`），自动扫描 `boards/<uuid>.json` 重建索引。
- 每次写画板、改名、删画板在同一串行队列内原子同步更新。

### 2.4 背景枚举

| pattern | 说明 | paper | 底色（默认笔色） |
|---|---|---|---|
| `blank` | 纯空白 | `white` 白纸 | `#ffffff`（`#212529`） |
| `lined` | 横线（行距 `spacing`） | `ivory` 米黄宣纸 | `#f6f0e1`（`#212529`） |
| `grid` | 方格（边长 `spacing`） | `green` 护眼绿 | `#e6f0e2`（`#212529`） |
| `dot` | 点阵（间距 `spacing`） | `slate` 夜间深板 | `#1e242c`（`#f1f3f5`） |
| `cornell` | 康奈尔（顶部标题线、左侧 28% 线索栏、底部 18% 总结栏 + 横线） | | |

- 纸色不随应用主题强制反转；深色纸张下默认色板首格为米白 `#f1f3f5`，其余纸色为 `#212529`。
- 间距三档：`18`（紧凑）、`24`（标准）、`32`（宽松）。

### 2.5 数据层 `bridge/boards-core.mjs` & `window.solace` API

- 全部读写操作共用单个 `createSerialQueue()`（读也进队列，避免损坏留档 rename 与写并发）。
- 原子写 `writeFileAtomicText` / `writeFileAtomicB64`；首次访问时自清 `boards/*.json.tmp` 与 `boards/*.thumb.jpg.tmp`。
- 损坏/未来版本保护复用 `sidecar-json.mjs`：`version > 1` 抛出 `futureVersion = true` 拒绝覆写。
- 体量保护：`MAX_BOARD_PAGES = 200`，`MAX_PAGE_STROKES = 20000`。
- `window.solace` 新增门控方法：
  - `listBoards()`、`createBoard({ title, bg, size, origin?, pages? })`、`readBoard(id)`、`writeBoard(id, board)`、`renameBoard(id, title)`、`deleteBoard(id)`
  - `setBoardThumb(id, dataUrl)`、`getBoardThumbUrl(id)`（`_capacitor_file_` 快路径）
  - `readScratch()`、`writeScratch(data)`、`clearScratch()`

---

## 3. 渲染抽取与书写面引擎

### 3.1 `ink-render.mjs` 抽取
从 `ink.js` 抽离纯渲染函数：`decodePts`、`encodeStroke`、`strokeOpts`、`strokeBox`、`fillPoly` 与 `createInkRenderer(getStroke)`。为避免 Node 测试环境缺少 `www/vendor/perfect-freehand.js`，`ink-render.mjs` 不直接导入 `perfect-freehand`，由调用方注入 `getStroke` 与 `getHlOff(w, h)` 离屏画布提供器。

### 3.2 `sketch-surface.js`
封装三层画布（背景纹样层 + 已提交静态层 + 活动笔画层）与橡皮光圈：
- 适应屏幕（F1 `fixedViewport: false`）与顶对齐定宽裁剪（F2 `fixedViewport: true`）两种布局模式；
- 活动笔画复用 `ink-live.mjs`（增量折线 + 收笔转 `perfect-freehand` 轮廓）；橡皮复用 `ink-erase.mjs`；
- 防手掌误触（`pointerType === 'pen'` 下忽略 `touch`）+ `lostpointercapture`/`window` 级指针清理；
- 按页可导出/恢复的会话级撤销重做栈；双指手势二选一（`allowZoom` / `allowSwipePage`）：前者捏合缩放 + 拖拽平移（F1 现用），后者双指左右滑翻页（F1 开启缩放后已不再使用，引擎保留）。

---

## 4. F1 · 空白画板

- **入口**：运行时插入顶栏溢出菜单 `#topbarMoreMenu` 首项「✎ 画板」。
- **画板库（`board-library.js`）**：全屏 `<dialog>`，展示缩略图（`_capacitor_file_` 或纹样兜底）、标题、页数、更新时间、来源角标 `📖 书名 P.页码`，支持新建（实时画布小样预览 5×4×3 + 竖/横版）、重命名、删除（永久删除二次确认）。
- **画板编辑器（`board-editor.js`）**：全屏 `<dialog>`，顶栏含返回、点按改名、背景切换、缩放钮（「整页」↔ 当前倍率）、翻页 `‹ n/m ›`、加页、页管理 `⋯`（删页/上下移页/空页切换横竖版）；底栏沿用 `.ink-toolbar` 风格（笔/荧光笔/橡皮/撤销/重做/色板/粗细/清页），工具记忆独立存于 `solace.board.tools`。变更防抖 1.5s 保存，翻页/关闭/回后台（`solace-board-flush` / `solace-ink-flush`）/返回键立即冲刷并更新首页缩略图。

---

## 5. F2 · 书写态下拉草稿

- **唤出与手柄**：预览打开期间（阅读态与标注态均可）于顶栏下方居中显示 `#scratchTab`（玻璃胶囊，沉浸态收小）；标注缩放中、表盘/工具簇展开、选词中、目录或笔记面板打开时让位隐藏。
  - **轻点**（<320ms、位移 <12px）：展开到上次的高度（默认 60%）。
  - **下拉**：位移 ≥24px 跟手拉出，松手按松手位置展开（不足 22% 按 22% 最小高度）。
  - **快甩**：没到 24px 但甩得快——位移 ≥12px 且松手前 100ms 内的末次移动 ≥0.45 px/ms——同样展开；同样位移慢慢拖不展开，甩完停顿再抬手也不算甩（v0.15.0 设计如此，但速度只在跟手拖动中才记，这条路径到 2026-12-24 修复后才真正可达）。
  - 阅读态另可双指下滑直接呼出（纵向 ≥48px、明显向下、非捏合）。
- **形态与持久化**：顶部覆盖抽屉（`z-index: 9`）。高度 **22%~94% 自由拖拽**（v0.15.0）：底缘拖条松手停在任意位置，贴近 40% / 60% / 90% 的 ±3% 内轻微磁吸并轻震一下；上推到 <12% 收起（高度 <32% 时快速上推也收起）；拖动被系统取消或抓取丢失时退回拖动前的高度，不收起。高度按横竖屏分别记忆（localStorage `solace.scratch.ratio.portrait` / `solace.scratch.ratio.landscape`）。内容全局持久化于 `boards/scratch.json`，跨翻页/退出标注/换书/杀进程保留，仅清空或保存后清除。
- **清空与保存**：
  - `🗑 清空`：直接清屏并在面板内弹出 5s 可点「已清空 · 撤销」胶囊；
  - `💾 保存`：以当前阅读《书名》P.页码 为 `origin` 生成新画板与缩略图，发送 `solace-boards-changed`，清空草稿并收起。
- **跨模块仲裁**：
  - 展开时给 `body` 挂 `scratch-open`：隐藏底部 `.ink-toolbar` 与 `#btnInkFab`（避开遮挡），暂停 `immersive.js` 自动沉浸，抑制 `chapter-prompt.js` 章节提醒，隐藏并禁用 `dial.js` 右缘把手；
  - 返回键链（`boot.mjs`）：预览内优先调用 `window.__scratchClose?.()` 收起草稿，再轮到退出标注与关闭预览；
  - 退出标注或关闭预览自动收起草稿并冲刷保存。

---

## 6. 测试与验收计划

- **单元测试（`npm test`）**：
  - `test/boards-core.test.js`：CRUD、索引损坏扫描重建、损坏留档、未来版本拒绝、路径穿越拒绝、并发串行、`.tmp` 自清、缩略图原子写与删除清理、草稿读写清、页/笔画上限。
  - `test/ink-render.test.js`：编解码往返、包围盒、`paintStrokes` 荧光笔 multiply 合成序列。
  - `test/sketch-bg.test.js`：5 种纹样几何、康奈尔比例、纸色/调色板切换、深浅纸默认笔色自适应。
  - `test/scratch-core.test.js`：下拉阈值、停靠/收起吸附与甩动偏置、纸面尺寸、默认纸色、标题格式化。
  - `test/mobile-regressions.test.js`：返回键优先级（`__scratchClose` 先于 `inkActive`）、草稿展开/收起/清空撤销/保存归档、退出标注自动收起、沉浸/章节提醒/表冠把手对 `scratch-open` 的让位、`#btnBoards` 注入菜单首项。
- **构建校验**：`npm test` 全绿，`npm run bridge` 成功打包 `solace-bridge.js` 与 `perfect-freehand.js` 并同步 `www/`，`sync-www.mjs` 保持零修改。
