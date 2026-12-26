// 翻页表盘音效合成器（WebAudio 纯合成，零音频文件依赖）：
// - 'mechanical' 机械表冠：短带通白噪声瞬态冲击 + 阻尼正弦微腔体共振（默认）
// - 'classic'    电子滴答：上一版方波清脆滴答，整段/跨章低八度双音
// - 'paper'      轻柔翻纸：粉红暖噪 + 低 Q 扫频带通 + 柔和起落包络，模拟纸页轻拂
//
// 抽离为独立模块便于 dial.js 与设置面板试听共用，同时支持在 Node 环境下注入
// mock AudioContext 做单元测试。

export const DIAL_SOUNDS = ['mechanical', 'classic', 'paper']
export const DEFAULT_DIAL_SOUND = 'mechanical'

export function normalizeDialSound (value) {
  return DIAL_SOUNDS.includes(value) ? value : DEFAULT_DIAL_SOUND
}

export function createDialSoundPlayer (opts = {}) {
  const getAudioCtxCtor = opts.getAudioContext || (() => (
    typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null
  ))
  const nowFn = opts.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const rand = opts.random || Math.random
  const schedule = opts.schedule || ((fn, ms) => setTimeout(fn, ms))

  let ac = null
  let whiteBuf = null // 25ms 白噪声缓冲（机械棘齿瞬态）
  let pinkBuf = null  // 180ms 粉红暖噪缓冲（柔和纸页摩擦）
  let lastPlayAt = 0
  let previewGen = 0

  function ensureCtx () {
    const Ctor = getAudioCtxCtor()
    if (!Ctor) return null
    // R5-45：AudioContext 若被系统/WebView 置为 closed 则重建并作废旧噪声缓冲
    if (!ac || ac.state === 'closed') {
      ac = new Ctor()
      whiteBuf = null
      pinkBuf = null
    }
    if (ac.state === 'suspended') Promise.resolve(ac.resume?.()).catch(() => {})
    return ac
  }

  function ensureWhiteBuf (ctx) {
    if (whiteBuf && whiteBuf.sampleRate === ctx.sampleRate) return whiteBuf
    const len = Math.max(64, Math.ceil(ctx.sampleRate * 0.025))
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < len; i++) ch[i] = rand() * 2 - 1
    whiteBuf = buf
    return buf
  }

  // 3 阶 Kellet 近似粉红滤波：压低尖锐高频嘶声，保留纸纤维的自然暖质感
  function ensurePinkBuf (ctx) {
    if (pinkBuf && pinkBuf.sampleRate === ctx.sampleRate) return pinkBuf
    const len = Math.max(256, Math.ceil(ctx.sampleRate * 0.18))
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const ch = buf.getChannelData(0)
    let b0 = 0, b1 = 0, b2 = 0
    let peak = 0.001
    for (let i = 0; i < len; i++) {
      const w = rand() * 2 - 1
      b0 = 0.99765 * b0 + w * 0.0990460
      b1 = 0.96300 * b1 + w * 0.2965164
      b2 = 0.57000 * b2 + w * 1.0526913
      const v = b0 + b1 + b2 + w * 0.1848
      ch[i] = v
      const a = Math.abs(v)
      if (a > peak) peak = a
    }
    const norm = 0.9 / peak
    for (let i = 0; i < len; i++) ch[i] *= norm
    pinkBuf = buf
    return buf
  }

  /* ---- 1. 机械表冠（当前版） ---- */
  function mechStrike (ctx, t, { noiseFreq, q, noiseGain, noiseDur, bodyF0, bodyF1, bodyGain, bodyDur }) {
    const jitter = 0.97 + rand() * 0.06
    const src = ctx.createBufferSource()
    src.buffer = ensureWhiteBuf(ctx)
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.setValueAtTime(noiseFreq * jitter, t)
    bp.Q.value = q
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(noiseGain, t + 0.0005)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + noiseDur)
    src.connect(bp).connect(ng).connect(ctx.destination)
    src.start(t)
    src.stop(t + noiseDur + 0.004)

    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(bodyF0 * jitter, t)
    osc.frequency.exponentialRampToValueAtTime(bodyF1 * jitter, t + bodyDur)
    const bg = ctx.createGain()
    bg.gain.setValueAtTime(0.0001, t)
    bg.gain.linearRampToValueAtTime(bodyGain, t + 0.0008)
    bg.gain.exponentialRampToValueAtTime(0.0001, t + bodyDur)
    osc.connect(bg).connect(ctx.destination)
    osc.start(t)
    osc.stop(t + bodyDur + 0.005)
  }

  function playMechanical (ctx, t, kind) {
    if (kind === 'dock') {
      mechStrike(ctx, t, {
        noiseFreq: 1450, q: 1.6, noiseGain: 0.13, noiseDur: 0.009,
        bodyF0: 420, bodyF1: 210, bodyGain: 0.085, bodyDur: 0.024
      })
    } else if (kind === 'chapter') {
      mechStrike(ctx, t, {
        noiseFreq: 2300, q: 1.9, noiseGain: 0.22, noiseDur: 0.008,
        bodyF0: 820, bodyF1: 380, bodyGain: 0.11, bodyDur: 0.02
      })
      mechStrike(ctx, t + 0.026, {
        noiseFreq: 3400, q: 2.3, noiseGain: 0.095, noiseDur: 0.005,
        bodyF0: 1180, bodyF1: 640, bodyGain: 0.048, bodyDur: 0.012
      })
    } else if (kind === 'major') {
      mechStrike(ctx, t, {
        noiseFreq: 2800, q: 2.0, noiseGain: 0.17, noiseDur: 0.007,
        bodyF0: 1050, bodyF1: 520, bodyGain: 0.075, bodyDur: 0.015
      })
    } else {
      mechStrike(ctx, t, {
        noiseFreq: 3600, q: 2.4, noiseGain: 0.115, noiseDur: 0.005,
        bodyF0: 1400, bodyF1: 720, bodyGain: 0.045, bodyDur: 0.01
      })
    }
  }

  /* ---- 2. 电子滴答（上一版） ---- */
  function playClassic (ctx, t, kind) {
    const heavy = kind === 'major' || kind === 'chapter'
    const one = (freq, vol, at, dur) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'square'
      o.frequency.value = freq
      g.gain.setValueAtTime(vol, t + at)
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + dur)
      o.connect(g).connect(ctx.destination)
      o.start(t + at)
      o.stop(t + at + dur + 0.01)
    }
    if (kind === 'dock') {
      one(620, 0.06, 0, 0.036)
      return
    }
    one(heavy ? 1560 : 2350, heavy ? 0.09 : 0.05, 0, heavy ? 0.05 : 0.028)
    if (heavy) one(780, 0.07, 0.055, 0.05)
  }

  /* ---- 3. 轻柔翻纸（新增） ----
     物理建模思路：单张哑光书页拂过空气没有固定音高，而是柔和的暖频段空气摩擦——
     低 Q 扫频带通模拟纸张扬起→拱起→落定的频谱微移，再经高切柔化毛刺。 */
  function paperBrush (ctx, t, { f0, fPeak, f1, q, lpFreq, gain, attack, dur }) {
    const jitter = 0.94 + rand() * 0.12
    const buf = ensurePinkBuf(ctx)
    const src = ctx.createBufferSource()
    src.buffer = buf

    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.setValueAtTime(340, t)

    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = q
    bp.frequency.setValueAtTime(f0 * jitter, t)
    bp.frequency.exponentialRampToValueAtTime(fPeak * jitter, t + attack)
    bp.frequency.exponentialRampToValueAtTime(f1 * jitter, t + dur)

    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(lpFreq, t)

    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(gain, t + attack)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)

    src.connect(hp).connect(bp).connect(lp).connect(g).connect(ctx.destination)
    // 随机微偏移起播位置，让每次翻纸纹理略微不同
    const maxOffset = Math.max(0, (buf.duration || 0.18) - dur - 0.01)
    const offset = maxOffset > 0 ? rand() * Math.min(0.05, maxOffset) : 0
    src.start(t, offset, dur + 0.01)
  }

  function playPaper (ctx, t, kind) {
    if (kind === 'dock') {
      paperBrush(ctx, t, {
        f0: 560, fPeak: 480, f1: 310, q: 0.9, lpFreq: 2100,
        gain: 0.22, attack: 0.014, dur: 0.065
      })
    } else if (kind === 'chapter') {
      // 跨章：整页掀翻（扬起扫风）+ 柔和落回书页堆
      paperBrush(ctx, t, {
        f0: 760, fPeak: 1880, f1: 960, q: 0.8, lpFreq: 3800,
        gain: 0.38, attack: 0.022, dur: 0.10
      })
      paperBrush(ctx, t + 0.048, {
        f0: 660, fPeak: 580, f1: 420, q: 0.9, lpFreq: 2600,
        gain: 0.20, attack: 0.014, dur: 0.072
      })
    } else if (kind === 'major') {
      // 整十/整五十页：稍饱满的单页拂动 + 轻尾韵
      paperBrush(ctx, t, {
        f0: 880, fPeak: 1720, f1: 900, q: 0.85, lpFreq: 3800,
        gain: 0.32, attack: 0.016, dur: 0.082
      })
      paperBrush(ctx, t + 0.024, {
        f0: 700, fPeak: 640, f1: 500, q: 0.95, lpFreq: 2800,
        gain: 0.12, attack: 0.01, dur: 0.042
      })
    } else {
      // 逐页轻拂：短促柔和的纸边掠过声
      paperBrush(ctx, t, {
        f0: 1120, fPeak: 1820, f1: 980, q: 0.95, lpFreq: 4200,
        gain: 0.24, attack: 0.012, dur: 0.056
      })
    }
  }

  function play (kind = 'tick', style = DEFAULT_DIAL_SOUND, playOpts = {}) {
    const s = normalizeDialSound(style)
    const cooldown = s === 'paper' ? 45 : 28
    const now = nowFn()
    if (!playOpts.force && kind !== 'chapter' && now - lastPlayAt < cooldown) return false
    lastPlayAt = now
    try {
      const ctx = ensureCtx()
      if (!ctx) return false
      const t = ctx.currentTime
      if (s === 'classic') playClassic(ctx, t, kind)
      else if (s === 'paper') playPaper(ctx, t, kind)
      else playMechanical(ctx, t, kind)
      return true
    } catch {
      return false
    }
  }

  // 设置页试听：先播一记普通逐页声，155ms 后补一记重刻度声；用代数防连点/快切叠音（R5-45）
  function preview (style = DEFAULT_DIAL_SOUND) {
    const s = normalizeDialSound(style)
    const gen = ++previewGen
    const ok = play('tick', s, { force: true })
    if (ok) schedule(() => { if (gen === previewGen) play('major', s, { force: true }) }, 155)
    return ok
  }

  return { play, preview }
}
