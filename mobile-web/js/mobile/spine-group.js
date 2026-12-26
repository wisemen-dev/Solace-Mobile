// 书脊分组钩子：把纯函数挂到 window.__spineGroups，供 app.js 的移动补丁
// （renderSpineShelves 内）调用。index.html 里 mobile.js 模块先于 app.js
// 执行，钩子注册必然就位；缺席属异常时序，app 侧补丁退化为空陈列
// （显式暴露问题，优于按桌面口径静默错排）。
import { groupSpines } from './spine-group.mjs'

let update3d
let load3d
let pendingPayload

window.__spineGroups = (docs, categories, keyword) => {
  const res = groupSpines(docs, categories, keyword)
  const payload = { categories, keyword: keyword || '', res }
  if (update3d) update3d(payload)
  else if (load3d) pendingPayload = payload
  else if (docs.length && update3d !== null) {
    pendingPayload = payload
    load3d = import('./spine-3d.js').then(({ initSpine3d }) => {
      update3d = initSpine3d()
      if (pendingPayload) update3d?.(pendingPayload)
    }).catch((error) => {
      update3d = null
      console.warn('3D 书脊加载失败', error)
    }).finally(() => {
      load3d = null
      pendingPayload = null
    })
  }
  return res
}
