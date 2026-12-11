import test from 'node:test'
import assert from 'node:assert/strict'
import { DIAL_SOUNDS, DEFAULT_DIAL_SOUND, normalizeDialSound, createDialSoundPlayer } from '../mobile-web/js/mobile/dial-sound.mjs'

function makeMockAudioContext (log) {
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime (val) { this.value = val },
    linearRampToValueAtTime () {},
    exponentialRampToValueAtTime () {}
  })
  return class MockAudioContext {
    constructor () {
      this.sampleRate = 44100
      this.currentTime = 1.0
      this.state = 'running'
      this.destination = { kind: 'dest' }
      log.contexts += 1
    }
    resume () { this.state = 'running' }
    createBuffer (ch, len, rate) {
      log.buffers.push({ ch, len, rate })
      const data = new Float32Array(len)
      return { sampleRate: rate, duration: len / rate, getChannelData: () => data }
    }
    createBufferSource () {
      const node = {
        buffer: null,
        connect (next) { return next },
        start (t, off, dur) { log.sources.push({ t, off, dur }) },
        stop () {}
      }
      return node
    }
    createBiquadFilter () {
      const node = {
        type: 'lowpass',
        frequency: mkParam(1000),
        Q: mkParam(1),
        connect (next) { return next }
      }
      log.filters.push(node)
      return node
    }
    createOscillator () {
      const node = {
        type: 'sine',
        frequency: mkParam(440),
        connect (next) { return next },
        start (t) { log.oscs.push({ type: this.type, freq: this.frequency.value, t }) },
        stop () {}
      }
      return node
    }
    createGain () {
      return { gain: mkParam(1), connect (next) { return next } }
    }
  }
}

test('normalizeDialSound：仅接受三种合法音效，未知值回落 mechanical', () => {
  assert.deepEqual(DIAL_SOUNDS, ['mechanical', 'classic', 'paper'])
  assert.equal(DEFAULT_DIAL_SOUND, 'mechanical')
  for (const s of DIAL_SOUNDS) assert.equal(normalizeDialSound(s), s)
  assert.equal(normalizeDialSound('laser'), 'mechanical')
  assert.equal(normalizeDialSound(undefined), 'mechanical')
  assert.equal(normalizeDialSound(null), 'mechanical')
})

test('createDialSoundPlayer：三种音效（mechanical / classic / paper）合成路径与缓冲复用', () => {
  const log = { contexts: 0, buffers: [], sources: [], filters: [], oscs: [] }
  let now = 100
  const player = createDialSoundPlayer({
    getAudioContext: () => makeMockAudioContext(log),
    now: () => now,
    random: () => 0.5,
    schedule: (fn) => fn()
  })

  // 1. mechanical：白噪声瞬态 + 正弦腔体；跨章双响
  assert.equal(player.play('tick', 'mechanical'), true)
  assert.equal(log.buffers.length, 1, '首次机械音效建立白噪声缓冲')
  assert.equal(log.sources.length, 1)
  assert.equal(log.oscs.length, 1)
  assert.equal(log.oscs[0].type, 'sine')
  // 冷却期内普通 tick 被跳过，chapter 不受冷却限制
  now += 10
  assert.equal(player.play('tick', 'mechanical'), false)
  assert.equal(player.play('chapter', 'mechanical'), true)
  assert.equal(log.buffers.length, 1, '白噪声缓冲应复用')
  assert.equal(log.sources.length, 3, '跨章双响多发两记瞬态')

  // 2. classic（上一版）：纯方波，重刻度双音低八度
  const oscBefore = log.oscs.length
  now += 50
  assert.equal(player.play('tick', 'classic'), true)
  assert.equal(log.oscs.length, oscBefore + 1)
  assert.equal(log.oscs[oscBefore].type, 'square')
  now += 50
  assert.equal(player.play('major', 'classic'), true)
  assert.equal(log.oscs.length, oscBefore + 3, 'classic 重刻度为 1560Hz + 780Hz 双音')

  // 3. paper（轻柔翻纸）：纯粉红暖噪三阶滤波（不发方波/正弦音调）
  const oscBeforePaper = log.oscs.length
  const srcBeforePaper = log.sources.length
  now += 60
  assert.equal(player.play('tick', 'paper'), true)
  assert.equal(log.buffers.length, 2, '首次翻纸建立粉红噪声缓冲')
  assert.equal(log.oscs.length, oscBeforePaper, '轻柔翻纸不含振荡器音调')
  assert.equal(log.sources.length, srcBeforePaper + 1)
  // paper 冷却 45ms
  now += 35
  assert.equal(player.play('tick', 'paper'), false)
  now += 20
  assert.equal(player.play('chapter', 'paper'), true)
  assert.equal(log.sources.length, srcBeforePaper + 3, '跨章翻纸为扬起+落定两段')
  assert.equal(log.buffers.length, 2, '粉红噪声缓冲应复用')

  // 4. preview：强制试听（连续发出 tick + major 两记）
  const srcBeforePreview = log.sources.length
  assert.equal(player.preview('paper'), true)
  assert.equal(log.sources.length, srcBeforePreview + 3, 'paper preview = tick(1) + major(2)')
})

test('createDialSoundPlayer：无音频设备或构造抛错时静默返回 false', () => {
  const noAudio = createDialSoundPlayer({ getAudioContext: () => null })
  assert.equal(noAudio.play('tick', 'paper'), false)
  assert.equal(noAudio.preview('classic'), false)

  const broken = createDialSoundPlayer({
    getAudioContext: () => class { constructor () { throw new Error('blocked') } }
  })
  assert.equal(broken.play('tick', 'mechanical'), false)
})
