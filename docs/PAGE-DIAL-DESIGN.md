# 翻页表盘设计书（PAGE-DIAL-DESIGN）

状态：**已实施验收**（0.10.0–0.12.0 为底部半圆仪表；2026-12 重构为**侧边表冠滚轮 Digital Crown** + 三套可选翻页音效，真机 `PA2353` 实测通过）。

代码构成：
- `mobile-web/js/mobile/dial-core.mjs`（纯函数：变速齿轮、增量滚动、圆柱 3D 透视刻度、指数衰减惯性、跨章与刻度检测）
- `mobile-web/js/mobile/dial-sound.mjs`（WebAudio 纯合成音效引擎：机械表冠 / 电子滴答 / 轻柔翻纸 + 试听）
- `mobile-web/js/mobile/dial.js`（DOM、手势、惯性、大纲联动、右缘直呼把手、回跳胶囊、设置试听）
- `mobile-web/css/mobile.css`（`#pageDial` / `#dialEdge` / `#dialReturn` / `.dial-sound-ctrl`）
- 单测：`test/dial-core.test.js`、`test/dial-sound.test.js`、`test/mobile-regressions.test.js`

## 1. 定位与入口

预览中的**右缘侧边翻页表冠**（不压页底正文、单手拇指自然拨动）：

- **入口一（沉浸态右缘直呼）**：屏幕右缘居中的极淡微光把手（`#dialEdge`，宽 **24px** 隐形触控热区 + **3.5×44px** 竖条微光指示）。按住上下划动 ≥6px 瞬间拉出滚轮并无缝接管同一指针连续滚动；挂 `body.dial-quick`（`immersive.js` 的 `working()` 放行，不弹开顶/底栏），松手惯性停稳 `1150ms` 后自动隐退（内嵌回跳后同样重排自动隐退）。
- **入口二（常驻展开）**：短点右缘把手 / 点底栏页码区（`.preview-total`「/ N 页」） / 长按底栏 `350ms`（位移 ≥10px 取消，不抢 `#pageJump` 输入框）。常驻态不自动收起，轻点滚轮上半区/下半区可微步 `-1` / `+1` 页。
- **收起**：点表盘外任意处（overlay 捕获并吞掉本次 `pointerdown` 及配对合成 `click`，防穿透翻页、误触按钮或切沉浸）/ 再点 `.preview-total` / Android 返回键（`window.__dialClose` 优先消费并冲刷在途跳页）/ 换书或关闭预览。
- **创作模式互斥**：`window.inkActive` 或 `window.linkSelecting` 期间拒绝唤出并调用 `clearOrigin()` 彻底清空出发页锚点；打开表盘时派发 `solace-dial-open`，收起章节总结小条；章节提醒弹出时派发 `solace-chapter-prompt-show` 令 `#dialReturn` 主动让位不重叠；点 `#btnDialReturnGo` 跳回前派发 `solace-dial-close` 避免误触章节总结。
- **收起态防隐身拦截**：CSS 强制 `#pageDial:not(.on), #pageDial:not(.on) * { pointer-events: none !important; }`，配合 JS 入口 `if (!open) return` 守卫，杜绝收起态拦截下方工具栏/托盘点击。

## 2. 形态与视觉

- **滚轮本体**（`#dialCrown`，`38×268px`）：半透明毛玻璃圆柱胶囊（`--dial-glass` + `backdrop-filter: blur(16px)` + 三主题自适应墨色，无 `backdrop-filter` 时 `@supports` 回退 `--panel`）。
  - **圆柱 3D 透视刻度**（`visibleTicks`）：围绕 `floatPage` 采样可视刻度，按 `sin(θ)` 投影纵向坐标、`cos(θ)` 压缩线长与透明度——中心最疏最亮、上下两端自然压缩淡隐；接近中心准星与章首页以 `--dial-hot` 点亮，章首附圆点长齿。
  - **右缘全书进度微轨**：极细全书进度线 + 章首微点 + 实时游标。
  - **中心固定准星**：左侧小三角 + 短指针线 + 轻底晕。
- **左侧轻盈读数胶囊**（`.dial-hud`）：随滚轮居中悬浮于其左侧，展示当前页 / 总页数、当前变速档位（`1×` / `5× 快翻` / `20× 飞跃`）、实时章节名（复用 `chapter-prompt.mjs` 的 `topChapters`/`chapterIndexAt`，跨章时短暂高亮）、细进度条，以及离开出发页 ≥2 页时的内嵌 `↩ 回到 P.xxx` 按钮。
- **收起后迷你回跳胶囊**（`#dialReturn`）：离开出发页 ≥2 页关闭滚轮后，在右下角留存 `8.5s` 自动淡出的 `↩ 回到 P.xxx` 胶囊（含手动关闭 `✕`）；点按一键飞回原位，手动翻回原页附近或切入标注/摘录时自动收起。

## 3. 相对滚动、三档变速与惯性

- **相对滚动**：向上拨 `dy > 0` 页码增大、向下拨页码减小，单格步距 `PX_PER_STEP = 14px`；全程增量积分 `applyCrownDelta`，任何档位切换零页码跳变。
- **左拉三档变速**（`gearForPull(pullX, total)`）：以落指 X 为基准，手指向左拉离滚轮时自动升档（按总页数自适应上限，短书不虚高）：
  - `pullX < 52px`：**1× 精调**（逐页）
  - `52px ≤ pullX < 118px`：**5×~10× 快翻**
  - `pullX ≥ 118px`：**15×~40× 飞跃**
- **指数衰减惯性**（`stepMomentum`）：松手按最近 90ms 采样计算初速度（夹在 ±280 页/秒），`exp(-5.8 * dt)` 阻尼滑行；撞首末页即停，速度低于阈值后吸附至最近整数页；滑行中轻触滚轮立即刹停。`prefers-reduced-motion: reduce` 下跳过惯性直落整页。

## 4. 翻页联动

- **实时翻页**：拨动与惯性期间通过 `120ms` 尾随节流复用 `jumpPage`（`page-jump.mjs` → `preview.js jumpTo`），阅读足迹、进度与恢复位置全走既有链路；松手、惯性结束或关闭表盘时立即冲刷 `flushJumpNow()`。
- **外部翻页同步**：`solace-ink-layout` 反向更新当前页与右缘把手显隐（仅单页文档隐藏把手）；换书时清空旧书章表、在途跳页与出发页锚点。

## 5. 三套可选翻页音效与设置

设置位于 **设置 → 阅读与索引**：
- **翻页表盘刻度音效**（`#setDialTick` / `dialTick`，默认关）：总开关。
- **翻页音效风格**（`#setDialSound` / `dialSound`，枚举白名单 `['mechanical', 'classic', 'paper']` 写入 `bridge/library-shared.cjs`）+ **试听**按钮（`#btnDialSoundPreview`）：切换风格自动试听「普通刻度 + 重刻度」两段声效，并通过 `solace-settings` 即时同步到 `dial.js`。

三套纯 WebAudio 合成音效（零外部音频文件，缓冲按采样率缓存复用）：
1. **机械表冠**（`mechanical`，默认）：带通滤波白噪声瞬态冲击（25ms 缓冲）+ 阻尼正弦微腔体共振，±3% 微频偏，28ms 非跨章冷却；逐页轻齿（3.6kHz）、整十页中齿（2.8kHz）、跨章双音落锁（2.3kHz + 26ms 回弹 3.4kHz）。
2. **电子滴答**（`classic`）：保留原方波合成音色，逐页 2350Hz 轻滴答，整段与跨章 1560Hz + 780Hz 低八度双音。
3. **轻柔翻纸**（`paper`）：3 阶 Kellet 粉红暖噪（180ms 缓冲、随机起播偏移）经高通 + 低 Q 扫频带通 + 高切滤除毛刺，模拟书页轻拂空气的柔和沙沙声，45ms 冷却防极速甩动变糊；跨章为「扬起扫风 + 柔和落定」两段。

## 6. 演进历史

- **0.10.0–0.12.0**：底部中央半圆仪表（两层级长按精调、玻璃化、中心表毂与双轨渐变读数弧）；形态探索原型归档于 `docs/prototype/page-dial-prototype.html`。因弧长短、遮挡页底正文、长按精调操作成本高，于 2026-12 重构为本设计书所述的侧边表冠滚轮。
