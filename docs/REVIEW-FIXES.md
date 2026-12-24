# 2026-10-04 审查问题修复记录

本次修复上一轮全量审查的 9 项问题。版本号保持 0.5.1，变更记入 CHANGELOG 的 Unreleased；资料库格式不变，无迁移。已有未提交的补丁计数订正已保留。

| 审查项 | 修复行为 | 本地验证 |
|---|---|---|
| S1 · 存储故障被当作缺失 | exists 仅对明确缺失返回 false；其他故障上抛。rm 不再把 stat 故障报为成功，mkdirp 仅忽略已存在 | fs-adapter：磁盘、权限、缺失分类；初始化失败无覆盖写；删除和建目录错误 |
| S2 · 停用监视不取消旧扫描 | 停用使旧扫描代数失效，每个导入检查当前配置；已排队导入在原生复制前再核对 | olib-watch：稳定等待期间停用、已排队导入停用后不复制 |
| S3 · 删除失败污染后续保存 | 资料库变更串行，写库失败回滚；删书先提交，再尽力清缓存/文件，清理失败报告残留 | library-core：失败后改设置并重启仍保留书与 PDF；索引清理故障不误报逻辑删除失败 |
| S4 · 并发保存重新登记失败导入 | 所有资料库变更共用队列；界面只读取已提交状态，设置/进度不再读取导入中间态 | library-core：JS/原生暂存导入失败与设置保存并发；提交前不暴露条目 |
| S5 · 推库时旧应用覆盖新库 | 推送或 wipe 前先停止应用；停止失败立即中止 | push-library：替身执行真实脚本，核对停止在全部写入之前、失败不再执行后续命令 |
| F1 · 墨迹读取中或失败后覆盖旧笔迹 | 墨迹模型加载成功前禁止落笔与覆盖保存；失败可重试；修正 pendingWrite 清理 | mobile-regressions：真实墨迹控制器 + 真实数据层，慢读、EIO、重试、旧笔保留、新笔不重复 |
| F2 · 引用正文被解析器吞掉 | 头部首个空行终止摘录区，只移除生成器插入的一个分隔空行 | link-md：引用开头、全引用、正文开头空行及尾部换行往返保真 |
| F3 · 保存等待期间的新修改丢失 | 两类编辑器在保存期间冻结输入、摘录移除、关闭和重复保存；返回键/Esc 同样拦截；失败后恢复编辑 | mobile-regressions：两类真实控制器的等待保护、关闭拦截、重复保存和故障重试 |
| F4 · 损坏告示被剪除流程丢弃 | readPruned 一次读取、剪除并返回同一份数据，保留 notice | links-core：坏文件留档、notice 返回、剪除结果及无孤儿时不写盘 |

## 已完成验证

- `npm test`：91/91 通过，新增 22 项。
- 界面替身测试对修复前 HEAD 的只读对照：慢读覆盖、读取失败覆盖、两类编辑器等待保护四项失败；修复后六项全部通过。
- `npm run apk`：桥接层重新打包、Capacitor 同步及 Android debug 构建成功。
- 38 个源码模块语法检查通过；7 个自有网页资源与 `www` 副本一致。
- APK 内 4 个修改后的界面模块与桥接包均与当前 `www` 逐字节一致。
- 调试安装包：`android/app/build/outputs/apk/debug/app-debug.apk`。

界面测试使用 DOM 和原生接口替身，推库测试只记录命令，不连接设备。未执行真机、Android 模拟器或设备资料库操作；真实 SAF、触笔与系统返回键交互仍需后续设备验证。

## 第三轮（全量复审，2026-10-04）

五个并行分片全文精读 bridge / mobile-web / scripts / 原生插件 / 测试质量，关键发现经二次复核。修复按 P1 → P2 → 可验证 P3 分批执行，每批跑全量单测。

| 级别 | 发现 | 修复 | 验证 |
|---|---|---|---|
| P1 | index.json 读故障被当「不存在」返回空表，下一次落库整表覆盖（索引元数据静默清空） | readTextIndexMeta 按 isNotFoundError 分流，故障照抛（走启动错误页兜底） | library-core：EIO 下 init 照抛、恢复后条目仍在（对照 RED） |
| P1 | 旧索引搬迁的 exists 故障 reject 被永久缓存在 legacyMigration，索引功能整会话瘫痪 | 迁移失败即清缓存，下次调用重试 | library-core：首次 rejects、恢复后成功（对照 RED） |
| P1 | 墨迹 drawing 不记页码：画到一半翻页，旧页坐标整笔提交进新页且中途采点混入新页坐标 | 落笔记页，onMove/commitStroke 页码对账（与橡皮对称），变了即作废 | mobile-regressions：翻页后 move+up 不落新页、不置脏（对照 RED） |
| P2 | 分片读故障被当损坏，搜索删除该书 meta 条目并写盘 | readShardPages 分流：缺失→自愈，I/O 故障→上抛；搜索循环跳过不动 meta | library-core：EIO 下搜索返回空且条目保留、恢复后命中 |
| P2 | readNoteLinks 的笔记快照在 links 写队列外取，交错下误剪刚保存的锚点 | readPruned 接受 provider，快照在写队列任务内取实时集合（保存恒先 md 后锚点，结构性消除窗口） | links-core：provider 在队列内取实时集合不误剪 |
| P2 | 文本层缓存无淘汰，长会话逐页翻书内存只增不减 | 按页 LRU 封顶 24 页（get 重插、set 驱逐最旧） | 代码走查（纯缓存策略，无行为分支） |
| P2 | openEditor 的 await readNote 窗口内连点第二个标记 → 二次 showModal 抛 InvalidStateError | edOpening 防重入标志（try/finally 复位） | 代码走查 + 语法检查 |
| P2 | sync-www 无条件先删 www 再拷贝，--src 打错即清空产物 | 先校验桌面仓库渲染层/node_modules 存在再动手；--src 缺参显式报错 | 手工验证两种错误输入均拦截、www 未动 |
| P3 | 摘录 md 头正则不容忍 CRLF（Typora 保存误降级） | 正则加 \r? | link-md：CRLF 头解析 ok 且正文保真 |
| P3 | 删书不清 annotations/links 侧车，孤儿永久积留 | removeDoc 清理列表补两项（尽力清，失败报残留） | 代码走查（与既有清理同链） |
| P3 | 新建笔记模板非原子写；标注侧车入队后不复验不拷贝；封面非原子直写 | create 改原子写；write 入队前深拷贝快照（对齐 links setEntry）；新增 writeFileAtomicB64 | 全量单测回归 |
| P3 | 节流盲窗：t0 扫描被跳过 + 窗口内下载完成 + 用户不再离开应用 → 新书无限期缺席；lastScanAt 在枚举前置位烧窗 | 节流命中安排 30s 后一次性补扫；lastScanAt 移到扫描结束更新；scanning 防并发 | 全量单测回归（olib-watch 既有用例） |
| P3 | 原生 relPath 无包含性校验（../ 越界）；pickFolder 只取不放逼近授权上限；FileProvider 映射整个外部存储根 | libraryFile 规范路径校验；换目录释放旧持久化授权；删除无调用方的 FileProvider 与 file_paths.xml | gradle 构建通过（首次编译暴露 lambda 检查异常问题，改抛 IllegalStateException 后通过） |
| P3 | pickDirectory 异常上抛致渲染层 unhandled rejection；连按返回叠开确认框；工具栏 z-index 盖过面板；npm test 枚举漏新文件；--rebuild 链不含 mobile-web 副本；cdp-eval adb 失败报误导信息 | boot 层按取消返回+提示；requestEditorClose 防重入；z-index 7→4；test 改 glob；build-bridge 顺带刷新副本；adb status 显式检查 | 代码走查 + npm test（glob 模式 97/97） |

### 第三轮验证记录

- `npm test`：97/97 通过（本轮新增 6 项；其中索引读故障 ×3 与墨迹翻页 ×1 对修复前版本对照运行确认为 RED）。
- `npm run apk`：桥重建（含 mobile-web 副本刷新）、cap sync、gradle debug 构建成功。
- 未修（需真机/设备验证，留待后续）：下载停滞 >1.5s 的半截文件稳定判据（与桌面端同语义）、鼠标拖出预览的指针残留（触屏为主场景）、textDivs 与 items 一一对应假设（pdf.js 实测行为）。
- 真机与模拟器验证尚未执行。

## 第三轮真机验证（2026-10-04，小米平板）

- 安装启动零崩溃；首页 DOM 健康（书卡渲染、无错误浮层）。
- 索引正常路径：getTextIndexStatus / searchTextIndex（'latex' 命中第 1 页），迁移函数改动无回归。
- readNoteLinks（provider 快照版）：结构正常返回。
- **原生越界首版引入进程崩溃（真机抓到）**：libraryFile 的 IllegalStateException 从 copyAndHash/hashLibraryPath 的 lambda try 块外抛出，io 线程未捕获异常杀死进程（Java 层无单测、RuntimeException 编译不报，仅真机暴露）。已把 libraryFile 调用纳入 try 并对 dest 判空；修复后越界路径返回 error 响应（含「路径越出资料库」），应用存活，正常路径 64 位哈希返回。
- 预览打开（lshort 139 页）；标注模式工具栏 computed z-index=4，目录面板 6——遮挡关系修复生效。
- 墨迹翻页对账（P1）：第 22 页落笔画到一半，真实点击「下一页」翻至 23 页后抬手——两页笔画数 0→0 / 5→5，作废笔未落盘（修复前将作为新笔混入第 23 页）。
- 验证后退标注/预览复位；logcat 全程 FATAL 计数 0。
- 人工体验项留待日常使用：双指手势冲突、SAF 换目录授权释放、下载自动入库补扫节律。

## 第四轮（全量审查，2026-11-01）

双轴并行（规范轴 ×3 分片 + Spec 轴 ×3 分片）精读 bridge / mobile-web / scripts / 原生插件 / 测试质量，关键发现二次源码复核后修复。代码本体无 P1；历轮修复逐处核对零回退、同步一致性 18/18、测试起点 162/162 全绿。修复按严重程度分批执行，每批跑全量测试。

| 级别 | 发现 | 修复 | 验证 |
|---|---|---|---|
| P2 | searchTextIndex 桥层参数错位：渲染层实调三参 (kw, sessionId, seq)，桥只收 (kw, token)——seq 被丢、sessionId 被误当 token 且本端数据层无此字段恒 undefined，检查点中止机制在真机从未生效（单测直调 lib 掩盖） | boot.mjs 改 `(kw, _sessionId, seq)`；注释记载非数字会话号陷阱 | 桥/渲染层签名对照；真机冒烟待验 |
| P2 | dragSel 无页码/书对账（ink 同型 P1 第三轮已修、此处漏）：拖选中另一手点底栏翻页钮或目录跳页 → 旧页偏移画进新页、抬手混出跨页选区 | dragSel 补 {page, docId}；buildLayer 同步前缀 / pointermove / pointerup 三处对账作废 | mobile-regressions：翻页重建作废、页码不符 move 作废、换书 up 不落 dragPending |
| P2 | saveEditor 两段写仍「先 md 后侧车」，与 0.6.0 P2-5 定向的 commitAppend 相反：侧车失败留剪不掉的摘录头、edDirty 语义错乱 | 统一先侧车后 md；PORTING 保存管线段回填 | mobile-regressions：断言 createNote→setNoteLinkEntry→writeNote 顺序 |
| P2 | loadLinks 读失败回空表被当「无记录」：查看器误报已不存在、併入作废选集、章总结绕过幂等匹配新建同章第二份总结 | loadLinks 失败返回 null 严格分流；三处调用方中止并 toast 真实原因 | mobile-regressions：查看器/併入/章总结三条 IO 失败路径 |
| P2 | push-library 合并校验恒假（全库计数 vs 源数恒真；adb 故障也打通过）；wipe 换入 rm+mv 有空窗 | 合并改按源相对路径集合精确比对；wipe 改「旧库挪 -old → 换入 → 成功才清」单串 shell 保序 | push-library：未到达/无法枚举/换入失败三条失败路径断言 |
| P2 | sync-www 换入 rm+rename 非原子间隙（Windows 占用时半删态） | 先挪 .www-old 再换入，失败回滚，任何路径 www 完整无损 | 代码走查（Windows rename 语义） |
| P2 | spine-group topOf 无成环防护：损坏库的分类环渲染挂死（桌面同型已加 seen） | seen 集合，撞环归未分类 | spine-group：成环用例不挂死且归未分类 |
| P2 | olib-watch force 绕过 scanning 防重入：重叠扫描互相 ++scanSeq 作废、掐断导入批次 | force 等 scanningSettled 结算后再进（等待后重读设置） | olib-watch：在途未结算前 force 不进枚举、listFiles 峰值 1 |
| P2 | 旧索引迁移把瞬时 I/O 故障当损坏：一次 EIO 即 .corrupt 永不重试、整批索引被弃 | 仅 SyntaxError 才隔离；I/O 上抛走既有「失败不缓存」重试链 | library-core：EIO 照抛且不改名、恢复后迁移成功；真损坏仍隔离 |
| P2 | 迟到写防御两缺口：createNote 无守卫（复活 notes/<uuid>/ 孤儿目录）；查活在入队时非任务内 | isAlive 注入三数据核、查活下沉队列任务内；createNote 拒绝转译显式错误 | notes/links/annotations：isAlive=false 时 create/write/setEntry 拒绝且无文件 |
| P2 | takePersistableUriPermission 只 catch SecurityException：ROM 其他 RuntimeException 杀进程（第三轮真机 P1 同型未覆盖全入口） | 扩为 catch(Exception)，统一按「未持久化」处理 | gradle 构建；ROM 异常路径待真机 |
| P2 | cdp-touch 漂移：多设备/超时修复未同步（cdp-eval 已修）——Duplicated Code 的直接恶果 | 抽公共 scripts/cdp-conn.mjs，两脚本共用连接引导 | 语法/参数对照；多设备实测待真机 |
| P3 | reduced-motion 漏覆盖（章节小条/简介卡两钮/目录胶囊按压缩放、胶囊让位淡出、抽屉滑入）；.tools-bar 死 transition | 文末补跳过块（同特异性按源码序压过定义处）；死规则删除 | 规范轴对照 |
| P3 | 琥珀摘录色 8 处散落无令牌；--ink-red 未挂 .ink-dot；浮层注释与实现矛盾 | --lnk-amber/--lnk-drag/--lnk-picked/--lnk-amber-deep 令牌化；.ink-dot 用 var(--ink-red)；注释改写 | 规范轴对照 |
| P3 | linksCache 无淘汰（textCache 已 LRU24，此处漏网） | 换 makeLru(16)；lru-cache 补 delete | lru-cache：delete 不占驱逐名额 |
| P3 | ink onMove/onUp 缺退出/暂挂复查：退出标注后 pointer capture 仍采点并 commitStroke | drawing/erasing 分支复查 active/suspendDrawing，作废或结算 | 代码走查（vm 桩无 capture 语义，真机手势待验） |
| P3 | 章节小条在显时被直接覆盖；简介卡「总结 N」缺单位 | 已显示不触发守卫；「📝 总结 N 章」 | 代码走查 |
| P3 | mem-fs 原子写桩无 tmp 形态（*.tmp 清扫零覆盖）；build-bridge 覆盖刷新不清理目标 | 两桩补 tmp+rename 形态；www/js/mobile 先清再拷 | library-core：.tmp 残留随 init 清掉 |
| P2·真机 | **push-library wipe 校验的 shellCount 把 find 输出里路径中的 UUID 数字拼进计数**（`\D` 删除法）：真机 2 文件被数成 4e19，wipe 校验必假、永远中止——第三轮引入时 vm 测试回显纯数字掩盖，真机从未跑过 wipe（2026-11-02 真机验证抓到；中止保护本身生效，旧库未动） | wipe 校验改用 shellList 行级计数（合并模式已是行级无此问题）；vm 测试 find 回显改为带 UUID 数字的路径行 | npm test 179/179；真机 wipe 重跑「2 个文件校验通过，旧库已替换并清理」 |
| 文档 | Spec 轴文档滞后成片：併入写序/等高带/互斥让位/工具簇两项拍板/书脊计数等实现已演进、设计书未回填 | 七份设计书 + PLAN + PORTING 各追加修订记（见各文档文末） | 逐条代码依据核对 |

### 未修（本轮明示不动）

- `library-shared.cjs` getOpenStats 就地修改注入时钟（纯度违规）与 notes/links 文件名校验上移共享层——桌面仓库是唯一事实源，需在桌面修后 `npm run www` 搬运，本轮范围外
- importWith/importVia 四段同形（判断项 Duplicated Code）：导入内核是最重战损区，提核收益小于回归风险，维持现状
- ROM 特定 RuntimeException 的异常分支（Java catch 扩面）：无法程序化触发，仅验证正常路径零回归 + 与 copyAndHash 同款纪律的代码对照

### 第四轮真机验证（2026-11-02，vivo 平板 PA2353 / 400D8S01LU00000）

- **搜索令牌**：桥层并发双搜索（token 1 被 2 顶掉）→ 旧搜索检查点作废返回 0 命中、新搜索 15 命中；UI 真实链路（textindex.js 三参实调 → 桥 → 数据层）过滤结果一致。
- **拖选对账（cdp-touch 真触摸注入）**：正向对照——长按 520ms + 拖动 → 确认小条 + 蓝带出现（功能无回归）；翻页对照——拖选中点「下一页」→ `linkDragging` 翻页瞬间即被作废，旧指针后续 move×2 + 抬手零产出（无小条、无带、无待确认选区）。
- **推库（危险项零风险方案：真库 mv 旁路 + E 盘全库备份双保险）**：合并模式真跑「源 2 个文件全部就位，校验通过」（源相对路径集合比对）；wipe 真跑暴露 shellCount UUID 拼接 bug（见上表）→ 修复后重跑「旧库已替换并清理」、无 -old/-incoming 残留；真库 90 文件 mv 原样回归、27 本 + links/notes 完好。
- **SAF 授权（uiautomator 驱动系统选择器全程）**：pickDirectory → 选 Download/Olib → `persisted: true`、uri/name 正确——takePersistableUriPermission 正常路径在改动后的 Java 上零回归。
- **cdp 工具链**：`--serial` 与无参数默认路径均通。本机注意：宿主 9222 被 ZCode 自身 DevTools 占用、9223 被残留 node 占用——CDP 验证需 `CDP_PORT=9333`。
- 全程 logcat FATAL/AndroidRuntime 计数 0；恢复后启动 27 本、DOM 健康、无错误浮层。

### 第四轮验证记录

- `npm test`：**179/179** 通过（162 + 新增 17：搜索令牌对照之外的全部修复项均有锁定用例）。
- `npm run apk`：桥重建（www/js/mobile 先清再拷）、cap sync、gradle debug 构建通过。
- 同步一致性：www 副本 vs mobile-web 源逐字节 diff 一致。
- 真机全项见上节（2026-11-02）。

## 第五轮（全量代码审查，2026-12-12）

按 6 个模块（M1 数据桥 / M2 Android 原生 / M3 墨迹与摘录 / M4 表冠与交互 / M5 样式与构建 / M6 测试与文档）× 7 个维度并行深度审查，交叉去重后共定位 **0 P0 / 20 P1 / 29 P2 / 18 P3**，拆为批次 A–D 逐批修复并补齐回归测试与哨兵。

| 批次 | 覆盖编号 | 核心修复摘要 | 验证 |
|---|---|---|---|
| **批次 A** | `R5-11 ~ R5-18`、`R5-46 ~ R5-50` | 表冠换书 `lastDocId` 复位防清次书章节；toast 桥接跳过退场中 dialog；`dialog-motion` `WeakMap` 冲刷防双击/重开竞态；`immersive`/`mobile` `window` 级指针清理防手写笔离屏锁死；修 `.doc-info-chip`/`.pile-card`/飞跃档 AA 对比度/`.preview-head` z8/44px 缩放胶囊/`color-mix` 静态回退/`reduced-motion`/宽屏安全区 | `mobile-regressions` 新增回归与 CSS 哨兵 |
| **批次 B** | `R5-08 ~ R5-10`、`R5-31 ~ R5-45` + M3 P3 | 摘录段末 `hasEOL` 剥除空白恢复手柄；`ink` `settling`/双指前 `setPointerCapture` 防工具栏永隐、关预览释放 `staticCv`/`hlOff` 显存、`flushSave` `docId` 快照、窄屏工具栏断点；`link` `lostpointercapture`/翻页清 `linkDragging`/`commitAppend`/`saveEditor`/`openViewer`/`openEditor`/空白页保选集/右手柄 `b-1`；章节提醒守卫抑制在途旧页、回跳派发 `solace-dial-close`、胶囊互斥让位、表冠多指/吞配对 `click`、`dial-sound` 试听防叠音与 `closed` 重建 | `mobile-regressions` / `link-text` / `ink-zoom` / `dial-sound` |
| **批次 C** | `R5-01 ~ R5-07`、`R5-19 ~ R5-30`、`R5-51` + M1/M2/M5 P3 | 坏 JSON/非字符串索引分片主动删坏片自愈；`appStateChange` 等 `ready`、`loadRoot` 校验后写 `data`；`committedDocsById` 隔离回滚窗；`importVia` 出队复制；返回键按预览内层级收起 `#tocPanel`/`#notesPanel`；`olib-watch` 失败不烧节流窗；Android SAF 异常/空指针/`getColumnIndex`/环保护/`pickerInFlight`/`handleOnDestroy`/`Bridge.execute`/严格路径包含/Android 15 `adjustMarginsForEdgeToEdge: auto`；`sync-www` `dialSound` 幂等补丁与原子写共享层、`push-library --wipe` `&&` 短路、`build-apk` 条件 `GRADLE_USER_HOME` | `library-core` / `olib-watch` / `fs-adapter` / `push-library` + Gradle Java 编译 |
| **批次 D** | `R5-52`、`R5-53` + P3 | 补齐表冠惯性/刹停/自动收起/多指、缩放橡皮与收折圆钮淡隐、空白页保选集、`DIAL_SOUNDS` 五处跨层哨兵与 `mobile.css` 哨兵；修复 `color-palette.test.js` 死函数；同步更新 `PORTING.md` / `UI-THEME-SYSTEM-DESIGN.md` / `PAGE-DIAL-DESIGN.md` / `INK-V2-DESIGN.md` / `EXCERPT-LINK-DESIGN.md` / `README.md` / `CHANGELOG.md` | 全量 `npm test` + 真机 `PA2353` 构建推送实测 |

## 第六轮（全量代码审查，2026-12-18 审查 / 2026-12-20 修复）

对 v0.14.1 全树做两轴审查（规范轴：PORTING 不变量与各设计书；标准轴：实现缺陷）。子代理给的候选逐条回主会话读源码复核，去重后 **1 P1 / 4 P2 / 11 P3 + 规范轴 10 条**。按 P1 → P2 → P3 分批修复，每条补锁定用例并做修复前对照。

| 级别 | 发现 | 修复 | 验证 |
|---|---|---|---|
| P1 | `ink.js` 关预览不清 `lastLayout`：重开另一本书、首帧布局到达前进标注，沿用上一本书的布局，笔画写进上一本书的 `annotations/<id>.json` | `layoutLive` 会话守卫：布局事件置真、关预览置假；进入标注只在布局属于本会话时套用，`onDown` 同样拦截。不置空 `lastLayout`——冲刷收尾靠它的对象身份判断「冲刷期间已重开」 | mobile-regressions：重开另一本书后首帧进标注不归位旧书、不起笔，新书布局到达后正常（对照 RED） |
| P2 | `ink.js` 掌先落屏再落笔：笔的按下被当第二指吞掉，手掌不离屏一直写不了 | 笔落下即 `dropTouches`：作废此前登记的触控指针及其未提交笔画 | mobile-regressions：掌先笔后，笔落下即接管、掌不离屏连续书写（对照 RED） |
| P2 | `scratch-pad.js` 关预览时写盘在途：第二路 `flushSave` 见 `dirty=false` 即销毁书写面，写失败后的退避重试因书写面为空直接返回——草稿丢失 | `writing` 计数 + `maybeReleaseSurface`：有写在途/脏/打开中/保存中一律不释放，重试成功后才释放 | mobile-regressions：写在途关闭 → 写失败 → 退避重试仍落盘 → 成功后释放（对照 RED） |
| P2 | `scratch-pad.js` 首次读盘在途时关预览：读盘回调无条件置 `loaded`，下次打开不读盘，新笔覆盖旧草稿 | `surfaceSeq` 代数：读盘结果与发起时的书写面代数不符即作废并重读 | mobile-regressions：读盘在途关闭后再开，重新读盘并回灌旧草稿（对照 RED） |
| P2 | `link.js` 长按拖选可把已链接的句子再归入另一条记录（查重只看本会话与目标记录），违反设计书「归属独占」 | `overlapsForeignExcerpt`：入选前与本书其它记录在该页的摘录区间求交，有交即拒绝并保留待确认选区（提示收窄，或先去原记录移除那条摘录）；追加目标自身不算冲突。口径取设计书 §2 决策 6 与 §6.2（已链接句子不可选，想改归属先去原记录移除）：拒绝 + 提示，不自动释放、不合并 | mobile-regressions：重叠拒绝且保留选区、相邻区间放行、追加目标自身放行（对照 RED） |
| P3 | 摘录两段写的后半（md）失败留下「侧车新、md 与缓存旧」的半截；孤儿剪除只按 .md 是否存在整条剪，救不了单条摘录 | `restoreEntry` 回滚：併入回滚到追加前的条目；编辑器回滚到保存时的缓存条目（缓存不可用则退回打开编辑器时的快照），本次新建的记录回滚为删条目；回滚自身失败保持现状，由下次成功保存重建一致 | mobile-regressions：併入/编辑器/新建流 md 失败后的侧车写序、重试幂等、缓存不可用按快照回滚、回滚自身失败不抛（对照 RED） |
| P3 | 新建摘录记录 `createNote` 后保存失败、随后放弃：笔记列表留一条空骨架笔记 | `createdHere` 标记：始终没保存成功就关闭即 `trashNote` 清掉骨架并通知列表；保存成功过则不清 | mobile-regressions：失败后关闭清掉、成功后关闭不清（对照 RED） |
| P3 | 降级记录只改正文不写侧车，列表主行 `body0` 一直是旧首行 | 首行快照变了就写侧车；摘录与首行都没动仍不写（兑现「锚点保留不动」） | mobile-regressions：改首行写侧车、未改不写（对照 RED） |
| P3 | `loadLinks` 吞掉全部读错误：「未来版本」是保护性拒绝、重试无用，用户只看到「请重试」 | 读失败原因 toast 送达界面（4s），翻页路径 5 秒节流，失败仍不缓存 | mobile-regressions：原因送达、节流、不缓存（对照 RED） |
| P3 | 长按定时器不校验布局：托盘 ‹/›、缩放钮不经选词容器，清不掉定时器，400ms 后的旧坐标拿去新页建拖选 | 按下时记下布局对象，到点不符即作废 | mobile-regressions：按下后翻页不建拖选、旧待确认选区不被误清（对照 RED） |
| P3 | `ink.js` 缺 blur/visibilitychange 手势兜底（画板书写面引擎已有） | 模块级监听，失焦/转后台复位活动指针与未提交笔画 | mobile-regressions：blur 复位（对照 RED） |
| P3 | 删画板不清 `.corrupt-N.json` 留档；缩略图删除失败被丢弃，留下无人认领也无从重试的孤儿缩略图 | 留档随画板一并清（只清本画板的）；缩略图改在最前删，删不掉即中止，本体与索引原样保留可重试 | boards-core：留档全清且不误删其它画板/索引的留档；缩略图占用时中止、解除后重试成功（对照 RED） |
| P3 | 草稿写失败重试成功后书写面不释放（显存） | 并入 `maybeReleaseSurface`：重试成功即释放 | 同「写在途关闭」用例的末段断言 |
| P3 | 清单未声明 `VIBRATE`：`navigator.vibrate` 需宿主应用声明，否则调用被忽略 | `AndroidManifest.xml` 声明（普通权限，无运行时弹窗） | 合并后的清单含该权限；触感效果待真机确认 |
| P3 | `push-library --wipe` 无确认；合并模式整份覆盖平板 `library.json` 无提示 | 交互终端先确认（说明不可恢复的后果），非交互必须显式 `--yes`，确认放在停止应用之前；合并模式打印覆盖提示 | push-library：非交互缺 `--yes` 在任何 adb 调用前中止、合并模式提示（对照 RED） |
| 规范 | `link.js applyLayout` 用取整的 `offsetLeft/Top`，违反 PORTING「页面位置取精确值」 | 改取「容器内距 + 画布外边距」的计算值，读不到才退回取整值 | mobile-regressions：半像素定位与回退（对照 RED） |
| 规范 | `ink.js` 两个未使用的 import | 删除 | 全量测试 |
| 规范 | 文档滞后：README 命令面板两处与 Olib 步骤、`immersive.js` 头注释（顶底栏已是覆盖浮层）、`ink-live.mjs`（成稿 streamline/thinning 自 v0.14.0 另有取值）、`SKETCH-BOARD-DESIGN.md`（缩放已落地、双指滑翻页停用、草稿把手阅读态可用）、PORTING「约 35 个 Promise 方法」与「md 失败由孤儿剪除自愈」 | 逐处订正为现状；两份设计书补记本轮明确的口径（回滚与骨架清理、掌先笔后） | 人工比对源码 |

**未修（有意保留）**：
- 超大页捏合下限 0.2 与 `__previewZoomTo` 钳 0.25 不一致：根因在上游 `www/js/preview.js` 的 `clampZoom`，按 PORTING 纪律不在本仓库打补丁，应回桌面仓库修。
- `ink.js` 收尾逻辑两份、`sketch-surface.js` 的 `allowSwipePage` 死分支（F1 开启缩放后无人使用）：属重构，不在修复范围。

## 第六轮已完成验证

- `npm test`：365/365 通过（348 → 365，新增 17 项）。新增的 17 项逐条做过修复前对照：把对应实现文件临时换回提交版本后全部失败，换回后全部通过。
- `npm run apk`：桥接重新打包、`www/` 副本同步、Capacitor 同步与 debug 构建成功；合并后的清单含 `VIBRATE`；包内 436 个网页资源与 `www/` 逐字节一致；`apksigner verify` 通过（v1 + v2）。
- 构建中 `build-bridge` 换入 `www/js/mobile` 时遇到过一次 `EPERM` 重命名被拒（脚本自带回滚，目录完好），重试即过；未查出占用方。
- 未做真机验证。须真机复验：掌先笔后接管、失焦复位、关预览后重开另一本书进标注、摘录重叠拒绝提示、触感反馈是否生效。
- **提交前的完备性复核**（2026-12-20，用户另行组织，随提交 `33e29ce` 合入）：
  在上表之外补修 4 处，各带锁定用例，测试 365 → 369——
  ① 擦除中途失焦：结算已切掉的笔画并隐藏橡皮光圈（此前只复位指针）；
  ② 阅读中临时收起草稿、收起后保存成功，都不销毁书写面，只在退出阅读
  （`solace-ink-close`）后释放显存；
  ③ 摘录新建流正文未改且保存失败后按返回键：拦截关闭并清理空骨架笔记；
  ④ 画板/草稿书写面的掌先笔后接管与 PDF 标注口径对齐。

## 第七轮（全量代码审查，2026-12-23 审查 / 2026-12-24 修复）

对象是 v0.14.1（`8922555`）到 v0.15.0（`10c5d9b`）的四个提交（第六轮修复、
小字书写与动效打磨、长按圆环盘、发版）。两轴审查：规范轴查 PORTING 不变量与
各设计书，标准轴查实现缺陷。子代理按领域分片给候选，主会话逐条读源码或用
node 实测复核后才定级。结论 **4 P2 + 14 P3 + 规范轴 3 条硬性违规、5 份文档滞后**。

| 级别 | 发现 | 修复 | 验证 |
|---|---|---|---|
| P2 | `ink.js` 非沉浸态进出标注：底栏让位的内距走 280ms 过渡，墨迹层不跟随，页面有纵向余量时错位至多 27px（只影响显示，笔迹坐标按画布真实矩形换算）。根因是 `setActive` 不派发 `solace-preview-follow`，且跟随循环靠 `body.imm-resize` 退场——这个类自覆盖式沉浸起已无人置位，条件是死的 | `setActive` 进出都派发跟随事件，且**先起跟随再铺权威位置**（末位的 `applyLayout` 读到的是过渡初值）；退场条件换成跟随窗口走完；循环加同步 rAF 的重入保护 | mobile-regressions：进出标注各派发一次；过渡窗口内布局事件不中断跟随（对照 RED） |
| P2 | `radial-core.mjs` 扇区判定：起滑门槛量到按下点、死区量到钳制后的圆心。贴边长按圆心内移后按下点离圆心最远约 119px，一落就在死区外，漂移 12px 即锁扇区，原地微抖后松手会误触 | 加一道闸：还要离按下点滑出 `RADIAL_EDGE_MOVE_MIN`（20px）才选扇区（既挡 12–19px 微漂，又保证最左缘滑到左图标中心 26px 准确高亮；居中长按仍受 32px 死区约束） | radial-core：角落长按漂移 12/19px 不预选、20px 及最左缘滑到左图标中心 26px 命中、滑回按下点附近取消、居中长按 32px 行为不变 |
| P2 | `radial-menu.js` 圆盘被返回键/Esc/第二指收盘后，开盘那根手指还按着；它的抬手在打消费标记之前就返回，漏给 `mobile.js` 当成横滑翻页 | 记下跟踪过的指针：从开盘到它抬手/被取消，事件一律归圆盘消费；`resetAll`（失焦/切后台/关预览）同步清零防复用 `pointerId` 误吞 | mobile-regressions：收盘后抬手仍被消费、另一根指针不消费、blur 复位后同 id 抬手不误吞 |
| P2 | 落笔过程与成稿线宽不一致：成稿走「下限 0.24 → 0.85 次幂 → 低通 0.30 → thinning 0.38」，活动折线是「原始压感、线宽 = 笔宽 × (0.5 + 压感)」。中压抬笔粗约 12%、轻压 40%~60% | 压感链的一步抽成 `penPressureStep`，采样入列时记下链上取值（`trackPenPressure`）；`liveWidth` 与成稿同一条公式；下限/低通/thinning 只在 `ink-live.mjs` 的 `PEN_PRESSURE` 定义一处。两套书写引擎（PDF 标注、画板/草稿）都接上 | ink-live：逐点对拍 perfect-freehand 与 `easePenPressure`、参数两端同源；mobile-regressions：两套引擎记下的压感链与描边线宽、落盘不带链上取值（对照 RED + 定点变异） |
| P3 | 草稿把手「快速下甩 ≥12px 展开」不可达：速度只在跟手拖动（≥24px）中才记，12–23px 的甩松手时速度恒为 0 | 每一步移动都记速度；没过门槛时松手凭它判定，且只认松手前 100ms 内的末次移动；轻点守卫保留 `!d.dragging`（拉出 ≥24px 后推回起点仍可反悔取消） | mobile-regressions：一帧内甩 16px 展开到 22%、慢拖/停顿/取消不展开、拉出后推回取消、拉出 30px 照旧展开 |
| P3 | 磁吸边界漏吸：`0.4 + 0.03` 在双精度里比 0.03 大 2.8e-17，六个边界（0.37/0.43/0.57/0.63/0.87/0.93）恰好停在上面都不吸；判定散在三处，两处是裸写的 `0.03` | `isMagnetHit` 一处定义，留 1e-9 余量，三处共用 | scratch-core：六个边界都吸、出界一个步长不吸、非停靠档不算（对照 RED + 定点变异） |
| P3 | 抽屉底缘拖条拖动被系统取消（来电、分屏、系统手势）或抓取丢失：照取消事件带的坐标停靠，在低处会被误判成收起 | 取消类事件退回拖动前的高度，不收起；正常松手速度同步加 100ms 新鲜度窗口（上推停顿后再松手不被旧速度误收起） | mobile-regressions：`pointercancel`/`lostpointercapture` 后高度复原、正常松手收起、上推到 25% 停顿 300ms 再松手留在 25% |
| P3 | 拖选中翻页/换书：`buildLayer` 作废旧页拖选时，「已选 N 字」浮标与边缘滚动没收——拖选的那根手指还按着，浮标挂在翻过去的新页上 | 作废时一并收浮标、停边缘滚动；move 分支的同款作废同样处理 | mobile-regressions：重建与 move 两条路径作废后浮标收起、边缘滚动停掉（对照 RED） |
| P3 | 浮标字数两套口径：手动拖动不计空白，边缘滚动续选按偏移差直接数（换行、词间空白都算），续选时字数会跳 | `dragCharCount` 一处算法，三处共用 | mobile-regressions：去空白算法只出现一处、三处调用同源、不计空白、端点颠倒同值、文本未读出时退回偏移差（对照 RED） |
| P3 | `link.js` 缺失焦兜底（ink.js、sketch-surface 已有）：长按/拖选/手柄拖拽中切后台或拉通知栏，残留的 `linkDragging` 让 mobile.js 一直不翻页，残留的指针让下一根手指被当成第二指 | `resetGestures`：窗口失焦与页面转后台时复位进行中的手势，手柄拖拽按 D3 重算后收尾，待确认选区与选集保留 | mobile-regressions：blur 与 visibilitychange 后全部复位、手柄 text 按 a/b 重算、转回前台不作废进行中的拖选（对照 RED） |
| P3 | 圆环盘「笔记」是切换不是直达：`#btnNotes` 是开关，笔记面板已开时再选会把它关掉 | 面板已开则不动，否则点开关 | mobile-regressions：已开不再点、未开点一次（对照 RED） |
| P3 | 书脊视图漏屏蔽粘滞 `:hover`：桌面端「悬停抽书」的上浮与深投影在触屏上粘在上一本点过的书上（封面卡与书堆已屏蔽） | mobile.css 屏蔽 `.spine-mode .doc-card:hover .doc-cover` 的上浮与投影 | mobile-regressions：书脊视图 hover 屏蔽哨兵（对照 RED） |
| 规范 | 动效规范「缓动一律令牌、不用 overshoot」：v0.15.0 新增 19 处字面曲线 `cubic-bezier(0.22, 0.61, 0.36, 1)`、1 条过冲曲线 `cubic-bezier(0.2, 0.9, 0.3, 1.06)`、圆环盘里 12 处裸缓动关键字 | 定义 `--ease-out-soft` 令牌并替换全部字面曲线（保留 v0.15.0 的软曲线取值，不改观感）；开盘去掉过冲；圆环盘收盘/提交离场改 `--ease-in-expo`；盘内反馈统一 `--ease-out-soft`。PORTING 动效规范补 `--ease-out-soft` 的适用范围与「只写令牌」 | mobile-regressions「动效规范哨兵」：字面曲线只在令牌定义处、无过冲、时长后不跟缓动关键字（对照 RED） |
| 规范 | reduced-motion 被状态规则级联压掉：reduce 块只写了 `.preview-head`、`.preview-foot`、`#previewBody`、`.radial-wheel`，而 `body.preview-immersive .preview-head`、`.radial-wheel.is-closing` 这类状态规则优先级更高——开了「减弱动效」时顶底栏退场、正文内距、圆环盘离场照常播 | reduce 块按同样的选择器点名再压一次（共 7 条） | 同一哨兵的第 ④ 段：朴素解析样式表，逐条核对带过渡/动画的规则都有同名选择器的 `transition/animation: none`。这条断言初版的扫描范围漏了带状态类的 `.radial-*` 选择器，是变异对照查出来后修的（对照 RED：去掉哪一组，断言逐个点名） |
| 规范 | 文档滞后：圆环盘没有设计书；PORTING 的工具簇补丁说明、「覆盖式沉浸」条目与动效规范落后于 v0.15.0；五份设计书的数字对不上代码 | 新建 `RADIAL-MENU-DESIGN.md`（实况补记）；订正 PORTING、`EXCERPT-LINK-DESIGN` §6.2/§6.6、`ANNOTATION-DESIGN` §6.2/§7.1、`INK-V2-DESIGN` 决策 2/§4.1/§14、`SKETCH-BOARD-DESIGN` §5、`TOOLS-CLUSTER-DESIGN` 修订注、README | 人工比对源码 |

**未修（明示不动，待拍板）**：
- **键盘可达性落空（规范轴第 3 条硬性违规，未修）**：隐藏 `#toolsCluster` 后，外接键盘与开关控制用户进不了标注、摘录、笔记——核对过各模块的 `keydown`，除 Esc 外没有通向这三个功能的路径。补不补键盘入口是产品决策，已记入 `RADIAL-MENU-DESIGN.md` §8 与 `TOOLS-CLUSTER-DESIGN.md` 修订注。
- **标注 ↔ 摘录不能经圆环盘直接互切**：两种模式下圆盘都不出现，须先退出当前模式。交互决策。
- **窄屏下主题入口不在屏上**：v0.15.0 把主题切换从 `⋯` 菜单挪到左上角软件名（`.brand`），而窄屏（<900px）下侧栏整体收进抽屉，要先拉开抽屉才点得到。
- **点按上限 220ms 与长按 250ms 之间的 30ms 死区偏窄**；底栏 `+30ms` 错峰只在滑入时有意义（滑出时同样延迟）。只订正了文档数字，未改行为。
- **v0.15.0 未声明即改的笔迹参数**：已按代码回填 `INK-V2-DESIGN.md` §14。其中成稿 `streamline` 调到 0.22/0.26 后，初版「轮廓滞后小于最细笔宽（每采样 10 单位量）」的硬约束不再成立（实测 2.30/2.84，最细笔宽 1.8）；实际步长 3~5 单位时滞后 0.69~1.42。约束是否按新量法重定，待拍板。
- **重构类**：三套过渡跟随循环（ink / link / immersive）、三张笔宽表（`ink.js` / `scratch-pad.js` / `board-editor.js`）、`radial-core.mjs` 无人使用的 `RADIAL_SECTORS` 导出。
- **修复中顺带看到、未改**：画板/草稿书写面的活动折线不透明度是 0.95、成稿是 1.0（荧光笔 0.35），抬笔深浅有 5% 差；PDF 标注两端都是 1.0。
- 第六轮遗留 3 条仍未修：缩放下限 0.2/0.25（根因在上游 `www/js/preview.js`）、`ink.js` 收尾逻辑重复、`allowSwipePage` 死分支。

## 第七轮已完成验证

- `npm test`：388/388 通过（374 → 388，新增 14 项）。
- **修复前对照**：按文件分七组把源码临时换回提交版本（先备份、`git show` 取旧版，不用 stash），对应的锁定用例全部变红、其余不受影响；还原后 14 个文件校验和逐字节一致。
- **定点变异**（换回旧版会因测试文件整体导入失败而红，不足以说明问题时用）：线宽公式退回 `0.5 + p` → 4 条纯函数用例红；两套书写引擎任一处漏记压感链 → 对应接线用例红；成稿 thinning 与落笔脱钩 → 1 条红；磁吸边界不留余量 → 1 条红；去掉顶底栏/内距的 reduce 状态选择器 → 哨兵红并点名 5 条；去掉圆环盘离场的 → 哨兵红并点名 2 条。
- `npm run apk`：debug 构建成功；包内 `js/mobile/*`、`mobile.css`、`style.css`、桥接包与 `www/` 逐字节一致。
- **未做真机验证**（本轮不接触设备）。须真机复验：非沉浸态进出标注时墨迹层跟随；贴边/贴角长按圆环盘漂移不误选；开盘后按返回键再抬手不翻页；笔尖抬笔线宽不跳变（落笔过程会比 v0.15.0 略粗，中压约 +12%，与成稿一致）；草稿把手快甩展开、拖条被系统取消不收起；拖选切后台后仍能翻页；「减弱动效」下顶底栏与圆环盘直切；书脊视图悬停不粘滞。
