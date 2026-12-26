# 3D 书脊档案阵列设计（SPINE-3D）

灵感来源：`LBEILC/RhineLabUI`（《明日方舟》特别映像「莱茵生命：访问」三维档案终端）。
平板端「书脊」的 3D 模式保留完整的 2D 回退能力，**零新增桌面渲染层补丁**。

## 1. 模块分层

| 文件 | 职责 |
|---|---|
| `scripts/three-entry.mjs` | Three.js（MIT）最小树摇入口，由 `scripts/build-bridge.mjs` 离线打包至 `www/vendor/three.js`（约 `541.1 KB`） |
| `mobile-web/js/mobile/spine-3d-core.mjs` | 纯数学/物理/解析拾取/手势内核（Node 直测）：多列排布、O(C+N) 顶级归并、渐进长列快甩、张槽微倾（`computeSlotParting`）、解析网格+OBB 射线拾取（`pickBookByRay`）、`0°/180°` 磁吸旋书、逆变斜轴仲裁、捏合软死区、双向垂直手势与可注入长按计时器 |
| `mobile-web/js/mobile/spine-3d-state.mjs` | 纯状态机与物理模拟（Node 直测）：统一 `elevatedId` 与 `activeCol`/`focus` 真源、零除法爆炸放回路径、高度门控 A→B 无停顿交接、深滚搜索瞬移防空屏、开场编排与零闪烁 HUD 模型 |
| `mobile-web/js/mobile/spine-3d-textures.mjs` | 三主题 PBR 预设、共享建筑表面贴图（微颗粒凹凸/侧边孔槽/封底同心圆浮雕/导轨刻度地板/软接触 AO/空槽柔光/远景书脊纹）与分层纹理池（顶面 `1024×160` 比例校正 + 浏览 `256×352` 温热 LRU 64 + 检视 `1024×1408` 高清正面/封底铭牌 + `pinBook`/`unpinBook` 与 `pinInspect`/`unpinInspect` 引用保护 + 并发 4 `img.decode()`） |
| `mobile-web/js/mobile/spine-3d-scene.js` | **唯一 import `three.js` 的渲染层**（仅 3D 开启时懒加载，2D 模式 0 KB Three.js）：离线 Studio PMREM 环境光 + `NeutralToneMapping` + 5 组圆角盒 + 垂直 AO 顶点色 + Layer-1 阴影代理（`193→1` Draw Call）+ 实例化进度条（`32→1`）+ texel-snapped `2048²` 软阴影与脏标记 + 分帧预算细节晋升 + 就地主题换色零封面闪回 |
| `mobile-web/js/mobile/spine-group.js` | 同步提供 `__spineGroups` 给 2D 书脊，传递搜索词并懒加载 `spine-3d.js`（处理在途空负载竞态） |
| `mobile-web/js/mobile/spine-3d.js` | 薄 DOM/HUD/无障碍/音效震动/生命周期协调器：详情卡左右滑切邻书、上拉直开/下滑放回、长按直开/简介、底栏书名直读与长列精细拖动条（Scrubber）、`contextLost` 重生恢复与 `Escape` 分层 |
| `mobile-web/js/mobile/doc-info.js` | 导出 `openDocInfo`，支持无 `.doc-cover-ops` 的书脊卡片通过一次性委托节点直达打开/编辑/删除，并支持全文命中页回退查询 |

## 2. 三主题 PBR 材质与光影

监听 `document.documentElement[data-theme]` **就地刷新**（保留波浪与旋书速度，复用已解码封面无闪烁），全部离线程序化烘焙 `PMREMGenerator` 摄影棚环境光并启用 `NeutralToneMapping`：

- **素笺 `paper`**（`#f2eee5`）：宣纸白瓷 + 朱印红（`#9c2b2c`）+ 暖褐软影，哑光纸瓷微颗粒与柔和天窗高光。
- **玄墨 `ink`**（`#0c121e`）：阳极氧化石墨青 + 瓷青雾蓝（`#8ca5d4`）+ 拉丝金属微凹凸 + 鲜明蓝色轮廓光带。
- **灯下 `dusk`**（`#1b140f`）：润油胡桃木 + 金属旧黄铜（`#e0a54e`，`metalness: 0.65`）进度镶条 + 暖琥珀桌灯轮廓光。

## 3. 核心交互与少点击 UX

- **任意 360° 视角滑动**：基于正交逆变坐标的斜轴仲裁（竖屏 4+ 列垂直滑不再误切列）；渐进长列快甩投射与自适应滑行刚度；滑行中点触即急刹并吞掉误触 tap；静止/纵滑时书槽温和微张并随速度微倾。
- **零点击识别与长列直达**：底栏直接显示聚焦书名/进度/全文命中（可点直开）；列长 ≥10 本时启用底部极细拖动条（手指上移 `>36px` 自动进入 `0.25×` 精细档）。
- **少点击连续检视**：
  - 单击抬升，原地快速连击（含减少动效防漂移）或**上拉书体**直开 PDF；
  - **下滑书体**连续压低并渐隐详情卡放回槽位；
  - **详情卡左右轻扫**或方向键**在检视态内无缝切上/下一本**（A→B 高度门控零停顿、水平平移无点头）；
  - **长按 320ms**：浏览态微抬预备后直开 PDF，检视态直接呼出简介编辑卡；
  - **360° 旋书**：`0°/180°` 轻放磁吸回正，快甩直接翻面，封底配备同心圆浮雕凹凸与 RhineLab 反色角标。
- **触觉与音效联动**：同步 `dial-sound.mjs`（含新增 `'dock'` 落槽/撞停音）与节流 `navigator.vibrate`（3–12ms）。
- **返回键与无障碍**：`Escape` 与 Android 返回键均让抽屉/溢出菜单优先，再依次放回书体 → 复位视角 → 退出提示；`canvas` 标 `role="application"` 并补齐 `Space`/`Home`/`End`/`PageUp`/`PageDown`/`F`/`I`/`R` 键；全控件 ≥ `44×44px`。

## 4. 性能与安全边界

- **按需渲染（Demand-Driven rAF）**：静止停帧；预览、对话框、后台时暂停渲染；窗口失焦仅复位手势停帧，不阻塞分屏可见态重绘与首击。
- **Draw Call 与显存优化**：Layer-1 阴影代理（`193→1`）、实例化进度条（`32→1`）、合并 `±X` 侧边组（5 组圆角盒）、阴影贴图 `autoUpdate = false` 脏标记与 texel-snap；顶面 `1024×160` + 浏览 `256×352` 温热 LRU（64）+ GPU 上传后回收 Skia 画布 RAM；分帧预算晋升细节书（高速滚动仅节流新增晋升 1–2 本/帧而不驱逐在场细节书，并优先保留可视列首本封面）；`renderer.debug.checkShaderErrors = false` + `compileAsync` 预热 + 自适应 DPR 守护。
- **待机与安全回退**：切离 3D 或搜出 0 本进入 0 CPU 待机（30 秒空闲后回收）；`webglcontextlost` 在遮挡态静默处理，恢复入口始终保留支持一键重建 `<canvas>`。
