// 对话框进出场过渡（UI 优化 A1，2026-10-08；审查修复 2026-10-08）：进场
// 是纯 CSS——dialog[open] 的 animation 由 UA 摘挂 open 属性时自动触发，
// 零 JS。退场没有这份便利：原生 close() 立即摘 open，元素瞬间 display:none，
// 退场动画无处附着。故包装 HTMLDialogElement.prototype.close：先播退场
// （.dlg-leave 类），animationend 后再调原生 close。按钮 / Android 返回键
// （桥的对话框分支）/ 代码直调都汇入 close()，一处包装全局生效。
// **Esc 是漏网路径（代码审查发现）**：按 HTML 规范 Esc 走 requestClose →
// cancel 事件 → UA 内部关闭算法，不经过原型 close()。cancel 事件不冒泡，
// 在 document 捕获阶段拦截：preventDefault() 阻止 UA 瞬间关闭，改走
// 包装 close() 播退场——requestClose 的轻量确认流程不受影响（无确认
// 直接关的对话框行为不变）。
// 兜底与幂等：animationend 可能因元素重建而不来，160ms 定时器强制收尾
// （120ms 动画 + 裕量）；收尾对已关闭的 dialog 再调 close 是 no-op，双触发
// 无害。退场窗口内（120ms）若被再次 showModal 会抛 InvalidStateError
// ——doc-info 已有防重入先例，其余弹窗流程均先 close 后再开，窗口极小
// 可接受。reduced-motion：不安装包装（直接关），CSS 侧另有跳过块。
export function installDialogMotion () {
  if (typeof HTMLDialogElement === 'undefined') return // node 测试桩
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const origClose = HTMLDialogElement.prototype.close
  if (origClose.name === 'solaceWrappedClose') return // 防重复安装
  const origShowModal = HTMLDialogElement.prototype.showModal
  // 记录每个正在退场动画中的 dialog 对应的冲刷回调：二次 close() 或退场期内
  // 立即 showModal() 时先同步清掉旧定时器与 .dlg-leave，防止旧定时器强关新弹窗
  // 或因 open 仍为 true 触发 InvalidStateError（第五轮审查 R5-15）
  const pendingFinish = new WeakMap()

  const wrappedClose = function (...args) {
    if (pendingFinish.has(this)) {
      pendingFinish.get(this)(args)
      return
    }
    if (!this.open) return origClose.apply(this, args)
    this.dataset.leaving = '1'
    this.classList.add('dlg-leave')
    let done = false
    let timer = 0
    const finish = (overrideArgs) => {
      if (done) return
      done = true
      clearTimeout(timer)
      pendingFinish.delete(this)
      this.removeEventListener('animationend', onEnd)
      this.classList.remove('dlg-leave')
      delete this.dataset.leaving
      origClose.apply(this, overrideArgs || args)
    }
    // 只认 dlg-out（全量审查 P3）：对话框落在 180ms 进场动画内被关闭时，
    // 进场动画的 animationend 会先到——不校验名字会被它提前 finish、跳过
    // 退场动画直接消失；子元素动画同理（once 不再适用，手动摘除）
    const onEnd = (e) => { if (e.target === this && e.animationName === 'dlg-out') finish() }
    pendingFinish.set(this, finish)
    this.addEventListener('animationend', onEnd)
    timer = setTimeout(finish, 160)
  }
  const wrappedShowModal = function (...args) {
    if (pendingFinish.has(this)) {
      // 退场动画期内立即重开（如 promptBoardRename 点「重新输入」重开 #inputDialog）：
      // dialog.js 已在调用 showModal() 前绑好新 onclose，直接 origClose() 排入的旧 close 任务
      // 会把新弹窗误结算为 null。先暂存 onclose、吞掉该枚陈旧 close 后再恢复
      const savedOnClose = this.onclose
      this.onclose = null
      pendingFinish.get(this)()
      const ret = origShowModal.apply(this, args)
      const restore = () => { if (this.onclose === null) this.onclose = savedOnClose }
      const swallow = (ev) => {
        if (this.open) {
          ev.stopImmediatePropagation()
          restore()
        }
      }
      this.addEventListener('close', swallow, { once: true, capture: true })
      setTimeout(() => { this.removeEventListener('close', swallow, true); restore() }, 50)
      return ret
    }
    return origShowModal.apply(this, args)
  }
  // 具名便于上面的防重复安装判断（minifier 后仍稳定）
  Object.defineProperty(wrappedClose, 'name', { value: 'solaceWrappedClose' })
  HTMLDialogElement.prototype.close = wrappedClose
  HTMLDialogElement.prototype.showModal = wrappedShowModal
  // Esc/requestClose 路径：捕获相拦 cancel（不冒泡），交给包装 close 走退场
  document.addEventListener('cancel', (e) => {
    const dlg = e.target
    // data-cancel-guard 例外（全量审查 P1 修复）：自带 cancel 守卫的对话框
    // （笔记/摘录编辑器的「有未保存修改」确认链）完全放行——捕获相若抢先
    // preventDefault+close 会绕过确认直接丢内容（本模块曾引入的回归）；
    // 放行后由元素自身监听器接管，用户确认放弃时它自己调 close()，
    // 仍会走到本包装、退场动画不缺席
    // 注意判断的是属性存在而非真值：data-cancel-guard 是无值属性，
    // dataset 读出的是空串 ''，!'' 为 true——写真值判断会让守卫形同虚设
    // （真机验收抓到：标记过的编辑器仍被误拦强制关闭）
    if (dlg instanceof HTMLDialogElement && !('cancelGuard' in dlg.dataset)) {
      e.preventDefault()
      dlg.close()
    }
  }, true)
}

installDialogMotion()
