# 设计书：阅读页长按圆环交互盘（radial-menu）

> 状态：**已实施**（v0.15.0，2026-12-23 发版）。本文是实况补记——功能实现并发版时
> 没有配套设计书，2026-12-24 第七轮代码审查修复时按代码回填，规格以本文与代码为准。
> 代码：`mobile-web/js/mobile/radial-core.mjs`（纯函数几何内核，无 DOM）、
> `radial-menu.js`（DOM、指针与状态，全部包在 `initRadialMenu()` 里）、
> `mobile.css` 的 `.radial-*` 段。零补丁，`mobile.js` 一行 `import` 挂载。
> 相关设计书：`TOOLS-CLUSTER-DESIGN.md`（被接管的顶栏入口）、
> `ANNOTATION-DESIGN.md`、`EXCERPT-LINK-DESIGN.md`、`SKETCH-BOARD-DESIGN.md`。

## 1. 目标与非目标

**目标**

- 阅读（含沉浸）时在正文任意位置**长按 → 滑动 → 松手**，一步直达四个高频动作：
  上·手写标注 / 左·摘录链接 / 右·小画板草稿 / 下·阅读笔记。
- 贴边、贴角长按时圆盘自动内移，整盘可见；不因圆心内移而误选扇区。
- 与翻页、中区点按切沉浸、点击已存摘录开查看器、双指下拉草稿、返回键零冲突。

**非目标**

- 不替代各功能自身的界面（标注工具栏、选词托盘、草稿抽屉、笔记面板照旧）。
- 不做扇区自定义、不做二级菜单。
- 不提供键盘可达性（见 §8）。

## 2. 结构与视觉

| 项 | 取值 | 说明 |
|---|---|---|
| 挂载 | `#radialOverlay.radial-overlay`（`position:fixed; inset:0; z-index:45; pointer-events:none`） | 懒建，首次开盘时 append 到 `#previewOverlay` |
| 圆盘 | `.radial-wheel` 184×184 CSS px，`margin: -92px` | `left/top` = 圆心，`backdrop-filter: blur(18px)` |
| 外半径 `RADIAL_OUTER_RADIUS` | 92 | 决定贴边钳制范围 |
| 主环底轨 `RADIAL_TRACK_RADIUS` | 84 | 扇区高亮面与强调弧到这里的 0.5px 内 |
| 中心取消圆 `RADIAL_INNER_RADIUS` | 32 | 直径 64px |
| 图标中心 `RADIAL_ICON_RADIUS` | 58 | 四枚 19px 线框图标，位于各扇区角平分线 |
| 分割线 | ±45°、±135°，自内圆 +2 到主环 −2 | 0.9px |
| 中心 | 未选态一枚 6px 同心小圆点；选中扇区时换成两字功能名 | `.radial-hub-dot` / `.radial-hub-label` |

SVG 分层（自下而上）：外环柔光底圈 → 主环底轨 → 四扇区高亮面 → 外缘强调弧 →
分割线 → 主环顶部高光描边 → 中心双层同心圆。盘体渐变是固定深色
（`#radialHaloGrad` / `#radialTrackGrad` / `#radialRimGrad` / `#radialHubGrad`），
强调色走主题令牌：

| 令牌 | 玄墨 ink | 素笺 paper | 灯下 dusk |
|---|---|---|---|
| `--radial-accent`（弧线、标签点） | `#8ca5d4` | `#d96b5f` | `#e0a54e` |
| `--radial-sector-fill`（扇区高亮面） | `rgba(140,165,212,.24)` | `rgba(217,107,95,.24)` | `rgba(224,165,78,.25)` |
| `--radial-glow`（弧线辉光） | `rgba(140,165,212,.55)` | `rgba(217,107,95,.50)` | `rgba(224,165,78,.52)` |

可访问性：`.radial-wheel` 标 `role="menu"` + `aria-label="阅读快捷工具盘"`；
SVG `aria-hidden`。盘体 `pointer-events:none`——指针全程由 window 捕获跟踪，
不落在盘上。

## 3. 几何内核（`radial-core.mjs`）

| 常量 | 值 | 含义 |
|---|---|---|
| `RADIAL_EDGE_MARGIN` | 12 | 圆盘距视口边的最小留白 |
| `RADIAL_ARM_SLOP_PX` | 12 | 起滑门槛：相对**按下点**的位移 |
| `RADIAL_HYSTERESIS_DEG` | 6 | 扇区跨界滞回 |
| `RADIAL_LONG_PRESS_MS` | 320 | 长按唤盘 |
| `RADIAL_PRESS_SLOP_PX` | 14 | 唤盘前的移动容差，超过即认定是滚动/翻页 |

**`clampRadialCenter(px, py, vw, vh, safe)`**：把按下点钳成圆心
`[边距 + 安全区 + 92, 视口 − 边距 − 安全区 − 92]`；视口窄到放不下完整圆盘时
退化为视口居中。返回 `{ cx, cy, shifted }`。安全区取 `:root` 上的
`--sat/--sab/--sal/--sar`（即 `env(safe-area-inset-*)`）。

**`angleToSector(dx, dy, prev, 滞回)`**：相对圆心的极角映射四象限
（top −135°~−45°，right −45°~45°，bottom 45°~135°，left 其余）。已有选中扇区
且极角离它的中心不超过 45° + 6° 时保持不变——手指在 45° 分界附近微抖不闪跳。

**`resolveRadialSector({ x, y, px, py, cx, cy, armed, prevSector })`** 三道闸，
返回 `{ armed, sector, distFromCenter }`：

1. 相对按下点位移 < 12px：`armed = false`、不预选（防微抖）。
2. `armed = true` 之后，**两个距离都要够**才选扇区：
   - 相对圆心 ≥ 32px（落回中心取消圆即取消）；
   - 相对按下点 ≥ 20px（`RADIAL_EDGE_MOVE_MIN`，挡住贴边微漂同时保证最左缘滑到左图标中心 26px 必亮）。
3. 过闸后按圆心方位取扇区，带滞回；滑出外圈仍按方位锁定（图标在盘内，
   手指滑过头不丢）。

> 第 2 条的第二个距离是第七轮审查补的：贴边长按时圆心被内移，按下点离圆心
> 最远约 119px，一落就在取消圆之外——只看「离圆心的距离」的话，起滑门槛 12px
> 一过就预选扇区，原地微抖后松手会误触。

## 4. 手势与状态机

```
空闲 ──单指按下──► 按压中(320ms 定时)
  ▲                   │移动 ≥14px / 第二指落下 / 抬手 / 失焦 → 作废回空闲
  │                   ▼ 320ms 到点且仍单指
  │                 开盘(armed=false) ──移动 ≥12px──► armed
  │                                                   │ 离圆心 ≥32px 且离按下点 ≥20px
  │                                                   ▼
  └──收盘◄──松手：有扇区=提交，无扇区=取消────── 选中扇区 ⇄ 换扇区（带滞回）
```

- **唤盘条件 `canSummon()`**：预览打开；不在标注态（`window.inkActive`）与
  选词态（`window.linkSelecting`）；`body` 无 `scratch-open` / `dial-open` /
  `ink-zooming`；没有打开的 `<dialog>`。鼠标只认主键。
- **监听**：`pointerdown` 在 `#previewBody` 捕获阶段；开盘后 `pointermove /
  pointerup / pointercancel` 在 `window` 捕获阶段跟踪。不用 `setPointerCapture`
  ——触屏子元素向父层交接捕获会派发 `lostpointercapture`，摘录拖选在这一点上
  踩过坑。
- **锁滚动**：开盘期间 `#previewBody` 的非被动 `touchmove` 调 `preventDefault()`，
  否则上下滑选扇区会被原生滚动转成 `pointercancel`。
- **系统长按菜单**：开盘中或按压中 `contextmenu` 一律 `preventDefault`。
- **第二指落下**：作废未开盘的长按；已开盘则收盘（把双指让给下拉草稿）。
- **收口**：返回键（`boot.mjs` 的 backButton 链里 `window.__radialClose()` 排在
  `__scratchClose` 与 `inkActive` 之前）、Esc、窗口失焦、页面转后台、
  `solace-ink-close` 都立即收盘并清空按压。
- **消费标记**：从开盘到那根被跟踪的指针抬手/被取消，它的 `pointerup` /
  `pointercancel` 一律打 `e.__consumedByRadial = true`。**圆盘先被返回键、Esc
  或第二指收掉时这根手指往往还按着**，标记照打——否则这次抬手会漏给
  `mobile.js` 当成一次横滑翻页（第七轮审查 P2）。别的指针不受影响。
- **触感**：开盘振 12ms；每换入一个扇区振 8ms（需宿主声明 `VIBRATE`）。

## 5. 与既有手势层的仲裁

| 同屏手势 | 谁让位 | 依据 |
|---|---|---|
| 单指横滑翻页、边缘点按翻页（`mobile.js`） | 翻页让位 | `window.radialOpen` 时不建翻页手势；抬手带 `__consumedByRadial` 即清状态返回 |
| 中区点按切沉浸（`immersive.js`） | 沉浸切换让位 | 抬手带消费标记即返回；另要求按压 <300ms 且位移 <12px，长按本就不够格 |
| 点已存摘录开查看器（`link.js` `onLayerTap`） | 查看器让位 | 抬手带消费标记即返回 |
| 双指下滑呼草稿（`scratch-pad.js`） | 圆盘让位 | 第二指落下即作废长按/收盘 |
| 标注态、选词态 | 圆盘不出现 | `canSummon()` 为假（换功能须先退出当前模式，见 §8） |
| 返回键 | 圆盘先收 | `boot.mjs` backButton 链顺序：对话框 → 圆盘 → 草稿 → 表盘 → 工具簇 → 摘录 → 标注 → 目录/笔记 → 关闭预览 |
| 原生纵向滚动 | 唤盘前放行，开盘后锁止 | 320ms 内移动 ≥14px 即让给滚动 |

## 6. 动效、触感与减弱动效

缓动一律写令牌（`PORTING.md` 动效规范；`test/mobile-regressions.test.js`
「动效规范哨兵」锁定）：

| 环节 | 时长 / 缓动 |
|---|---|
| 开盘出场（scale 0.8→1，淡入） | transform 160ms `--ease-out-expo`；opacity 140ms `--ease-out-soft`。**不过冲** |
| 收盘（未选，scale →0.86） | transform 120ms / opacity 110ms，`--ease-in-expo` |
| 提交离场（选中，scale →1.06） | transform 130ms / opacity 120ms，`--ease-in-expo`；150ms 后摘类并隐藏 |
| 盘内选中反馈（扇区填充、弧线、图标缩放与提亮、中心点/标签） | 115~130ms，`--ease-out-soft` |

`prefers-reduced-motion: reduce` 下：以上过渡全部 `transition: none`，选中图标
不再缩放。**状态类规则（`.is-closing` / `.is-committed`）优先级高于基础规则，
必须在 reduce 块里按选择器点名再压一次**，只写 `.radial-wheel` 压不住它们。

## 7. 四个直达动作

| 扇区 | 动作 | 实现 |
|---|---|---|
| 上 | 手写标注 | `#btnInk.click()`（顶栏原钮，DOM 仍在） |
| 左 | 摘录链接 | `#btnLink.click()` |
| 右 | 小画板草稿 | `window.__scratchOpen()` |
| 下 | 阅读笔记 | **直达不是切换**：`#notesPanel` 已开则不动，否则 `#btnNotes.click()` |

动作在 `setTimeout(…, 0)` 里执行，让本次抬手的清理链（含 `mobile.js` 的
指针账本）先落定；届时预览已关闭则不执行。

**与沉浸的衔接**：圆盘不改变沉浸态。从沉浸态选标注/摘录/草稿，各模式按
`immersive.js` 的既有规则在沉浸下保持全屏（工作态不自动切出），完成后留在
沉浸阅读。

**与顶栏工具簇的关系**：v0.15.0 起 `#toolsCluster` 经 mobile.css 隐藏
（`display: none !important`），四个入口里标注、摘录、笔记改由圆盘承担；
补丁与 DOM 保留，圆盘程序化点击的正是这三个原钮。

## 8. 可访问性与已知边界

- **键盘/开关控制不可达**：圆盘是纯指针手势；被接管的工具簇是 `display:none`，
  不再可聚焦，其 `:focus-visible` 路径随隐藏一并消失（`TOOLS-CLUSTER-DESIGN.md`
  §7 见修订注）。核对过各模块的 `keydown` 处理：除 Esc 外没有通向标注、摘录、
  笔记的键盘路径——外接键盘与开关控制用户目前进不了这三个功能。是否补一个
  常驻的键盘入口，待定。
- **标注 ↔ 摘录不能直接互切**：两种模式下 `canSummon()` 均为假，须先
  「✕ 完成」退出当前模式再长按。换功能的步数比工具簇时代多一步。
- **窄视口**：放不下 184px + 两侧留白时圆心退化为视口居中，按下点可能落在
  盘外，需滑动更长才过 32px 门槛。
- **触感依赖 `VIBRATE` 权限**，无振动模块时静默跳过。

## 9. 测试与判据

- `test/radial-core.test.js`：钳制（居中不动、贴角、含安全区、窄视口退化）、
  象限映射与 ±6° 滞回、三道闸（含贴边长按的小幅滑动不预选）。
- `test/mobile-regressions.test.js`：
  - 「阅读页长按圆环交互盘」：顶栏隐藏 `#toolsCluster`、`mobile.js` 挂载、
    三处消费标记、`touchmove.preventDefault`、返回键链顺序；
  - 「收盘后抬手仍归圆盘消费」（第七轮 P2）；
  - 「笔记是直达不是切换」（第七轮 P3）；
  - 「动效规范哨兵」：缓动只写令牌、无过冲、reduce 块按选择器压住每条带过渡的
    圆盘规则。
- 真机判据：v0.15.0 发版时在 vivo 平板实测的是圆盘的基本流程（唤出、选扇区、
  四个动作、与翻页/草稿的互斥）。下面几条对应第七轮修复，**写本文时尚未上真机**，
  验收时逐条看：
  - 贴四角长按，整盘可见；原地微抖后松手不触发；
  - 贴边长按后漂移 12~19px，扇区不高亮；滑满 20px（含直接滑到最左缘左图标中心 26px）准确高亮；
  - 开盘后另一只手按返回键，拖动的那根手指抬起时不翻页；
  - 笔记面板已开时选「笔记」，面板不被关掉；
  - 系统开了「减弱动效」时，圆盘进出与顶底栏滑移都是直切。

## 10. 修订记

- **2026-12-23（v0.15.0）**：实现并发版。
- **2026-12-24（第七轮代码审查修复）**：
  1. 扇区判定加「相对按下点 ≥ 20px（`RADIAL_EDGE_MOVE_MIN`）」的闸，贴边长按漂移 12~19px 不再预选，且保证滑到最左缘可见图标中心（26px）准确高亮（§3）；
  2. 跟踪过的指针在圆盘被返回键/Esc/第二指收盘后，抬手仍打消费标记；`resetAll`（失焦/切后台/关预览）同步清零防复用 `pointerId` 误吞（§4）；
  3. 「笔记」改为直达：面板已开不再点开关把它关掉（§7）；
  4. 缓动令牌化：开盘去掉过冲曲线，收盘/提交离场改 `--ease-in-expo`，
     盘内反馈统一 `--ease-out-soft`；reduced-motion 块补上状态类选择器（§6）；
  5. 补本文。
