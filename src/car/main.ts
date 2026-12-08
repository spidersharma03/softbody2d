/**
 * Jellopy: the page around the truck game. Menu, heads-up display, results,
 * saving, input. The game itself is `Stage`; this file only feeds it input and
 * reacts to what it reports.
 */
import { Audio } from './Audio'
import type { CarInput } from './Car'
import { Draw } from './Draw'
import { Stage, type StageEvent, type StageSpec } from './Stage'
import { ENDLESS, STAGES } from './stages'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const STAR = '<svg class="star" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.5l-5.9 3.2 1.2-6.6-4.8-4.6 6.6-.9z" /></svg>'

// ------------------------------------------------------------------- saving

interface Save { done: number[]; best: number[]; road: number; roadDone: number; muted: boolean }
const KEY = 'jellopy-save-v1'
function load(): Save {
  const blank: Save = { done: STAGES.map(() => 0), best: STAGES.map(() => 0), road: 0, roadDone: 0, muted: false }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Save> | null
    if (!raw) return blank
    return {
      done: blank.done.map((_, i) => Number(raw.done?.[i]) || 0),
      best: blank.best.map((_, i) => Number(raw.best?.[i]) || 0),
      road: Number(raw.road) || 0, roadDone: Number(raw.roadDone) || 0, muted: !!raw.muted,
    }
  } catch { return blank }
}
const save = load()
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)) } catch { /* private mode: play on without saving */ } }
const bits = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1)
const unlocked = (i: number) => i === 0 || (save.done[i - 1] & 1) === 1

// -------------------------------------------------------------------- state

const canvas = $<HTMLCanvasElement>('view')
const draw = new Draw(canvas)
const audio = new Audio()
audio.muted = save.muted

type Mode = 'menu' | 'play' | 'result'
let mode: Mode = 'menu'
/** −1 is the open road */
let index = 0
let stage = new Stage(STAGES[0])
let endT = 0
let selected = 0
let shownDone = [false, false, false]
let lastProgress = ['', '', '']

const spec = (): StageSpec => (index < 0 ? ENDLESS : STAGES[index])

function setMode(m: Mode): void {
  mode = m
  document.body.classList.toggle('menu', m === 'menu')
  document.body.classList.toggle('play', m !== 'menu')
  document.body.classList.toggle('result', m === 'result')
  document.body.classList.toggle('endless', m !== 'menu' && index < 0)
}

// --------------------------------------------------------------------- menu

function buildMenu(): void {
  const grid = $('grid')
  grid.innerHTML = ''
  STAGES.forEach((s, i) => {
    const open = unlocked(i)
    const el = document.createElement('button')
    el.className = `sign plate${open ? '' : ' locked'}${i === selected ? ' sel' : ''}`
    el.style.animationDelay = `${i * 0.03}s`
    const stars = [0, 1, 2].map(k => STAR.replace('class="star"', (save.done[i] >> k) & 1 ? 'class="on"' : '')).join('')
    el.innerHTML = `<div class="no">${String(i + 1).padStart(2, '0')}</div><h3>${s.name}</h3><p>${open ? s.blurb : 'Reach the flag on the road before.'}</p>` +
      `<div class="row"><div class="stars">${stars}</div><div class="time">${save.best[i] ? save.best[i].toFixed(1) + ' s' : ''}</div></div>`
    if (open) el.addEventListener('click', () => { audio.wake(); audio.click(); goFullscreen(); start(i) })
    grid.appendChild(el)
  })
  const total = save.done.reduce((a, m) => a + bits(m), 0) + bits(save.roadDone)
  $('total-n').textContent = `${total} / ${STAGES.length * 3 + 3}`
  $('road-best').innerHTML = save.road ? `Best: ${Math.floor(save.road)} m &nbsp;${[0, 1, 2].map(k => ((save.roadDone >> k) & 1 ? '★' : '☆')).join('')}` : 'Best: — &nbsp;☆☆☆'
}

function showMenu(): void {
  setMode('menu')
  document.body.classList.remove('ready')
  selected = Math.max(0, index)
  buildMenu()
  audio.drive(0, 0, false)
}

// ---------------------------------------------------------------------- run

function start(i: number): void {
  index = i
  stage = new Stage(spec(), i < 0 ? 1 + Math.floor(Math.random() * 100000) : i + 1)
  draw.snap(stage)
  endT = 0
  shownDone = [false, false, false]
  lastProgress = ['', '', '']
  setMode('play')
  dropFingers()
  document.body.classList.add('ready')
  $('h-name').innerHTML = i < 0 ? ENDLESS.name : `<small>${String(i + 1).padStart(2, '0')}</small>${STAGES[i].name}`
  $('brief-name').textContent = spec().name
  $('brief-blurb').textContent = touch ? spec().blurb.replace(/\bSpace\b/g, 'Hop') : spec().blurb
  $('brief-jobs').innerHTML = spec().tasks.map(t => `<span>${Stage.taskText(t)}</span>`).join('')
  $('brief-keys').innerHTML = touch ? 'Right thumb <b>gas</b> and <b>brake</b> · left thumb <b>hop</b>, then slide to <b>lean</b>' : '<kbd>→</kbd> gas <kbd>←</kbd> brake <kbd>↑</kbd><kbd>↓</kbd> lean in the air <kbd>Space</kbd> hop'
  const tasks = $('tasks')
  tasks.innerHTML = ''
  for (const t of spec().tasks) {
    const el = document.createElement('div')
    el.className = 'sign task'
    el.innerHTML = `${STAR}<span>${Stage.taskShort(t)}</span><b></b>`
    el.title = Stage.taskText(t)
    tasks.appendChild(el)
  }
  refreshHud(true)
}

function refreshHud(force = false): void {
  const s = stage
  const time = index < 0 ? `${Math.floor(s.distance)} m` : s.time.toFixed(1)
  const hTime = $('h-time')
  if (hTime.textContent !== time) hTime.textContent = time
  const els = $('tasks').children
  spec().tasks.forEach((t, k) => {
    const el = els[k] as HTMLElement
    if (!el) return
    // jobs judged at the flag show how they stand now; the others tick as soon as they are done
    const atFlag = t.kind === 'finish' || t.kind === 'time' || t.kind === 'cargo'
    const done = atFlag ? s.state === 'won' && s.taskDone(t) : s.taskDone(t)
    const gone = (t.kind === 'time' && s.time > t.under) || (t.kind === 'cargo' && s.aboard < t.keep)
    if (done !== shownDone[k] || force) {
      shownDone[k] = done
      el.classList.toggle('done', done)
      if (done && !force && s.state !== 'won') { audio.star(k); draw.pop(cx(), cy() + 3, 'JOB DONE', '#ffc93c') }
    }
    el.classList.toggle('gone', gone && !done)
    const p = s.taskProgress(t)
    if (p !== lastProgress[k]) { lastProgress[k] = p; (el.lastElementChild as HTMLElement).textContent = p }
  })
  if (index < 0) {
    $('fuel-bar').style.transform = `scaleX(${s.fuel.toFixed(3)})`
    $('fuel').classList.toggle('low', s.fuel < 0.2 && s.state === 'running')
  }
}

const cc = { x: 0, y: 0 }
const cx = () => { stage.car.centre(cc); return cc.x }
const cy = () => { stage.car.centre(cc); return cc.y }

function react(events: StageEvent[]): void {
  for (const e of events) {
    switch (e.kind) {
      case 'coin': audio.coin(); draw.puff(e.x, e.y, 5, '#ffe58a', 3); break
      case 'fuel': audio.fuel(); draw.pop(cx(), cy() + 2.6, 'FUEL!', '#8fe388'); break
      case 'hop': buzz(12); audio.hop(); draw.puff(cx(), cy() - 1, 8, '#ffffff', 3); break
      case 'land':
        audio.land(e.hard)
        if (e.hard > 9) buzz(18)
        draw.puff(cx(), cy() - 1.1, Math.min(18, 4 + e.hard), '#f6e0c0', 2 + e.hard * 0.2)
        if (e.hard > 9) draw.bump(Math.min(0.5, e.hard / 40))
        if (e.air >= 1) draw.pop(cx(), cy() + 2.8, `AIR ${e.air.toFixed(1)}s`)
        break
      case 'flip': audio.flip(); draw.pop(cx(), cy() + 3.4, e.n > 1 ? `${e.n}× FLIP!` : 'FLIP!', '#ffc93c'); break
      case 'lost': buzz(30); audio.lost(); draw.pop(cx() - 3, cy() + 2, 'MELON OVERBOARD', '#ff8f7a'); break
      case 'smash': audio.smash(); break
      case 'won': audio.win(); break
      case 'failed': buzz(70); audio.fail(); draw.bump(0.3); break
    }
  }
  events.length = 0
}

function finish(): void {
  const s = stage, won = s.state === 'won'
  const tasks = spec().tasks
  const before = index < 0 ? save.roadDone : save.done[index]
  let mask = before
  tasks.forEach((t, k) => { if (s.taskDone(t)) mask |= 1 << k })
  let record = false
  const oldBest = index < 0 ? 0 : save.best[index]
  if (index < 0) {
    save.roadDone = mask
    if (s.distance > save.road) { record = save.road > 0; save.road = s.distance }
  } else {
    save.done[index] = mask
    if (won && (!save.best[index] || s.time < save.best[index])) { record = save.best[index] > 0; save.best[index] = s.time }
  }
  persist()

  $('card').classList.toggle('fail', !won && index >= 0)
  $('r-kicker').textContent = index < 0 ? 'Open Road' : `${String(index + 1).padStart(2, '0')} · ${spec().name}`
  $('r-title').textContent = index < 0 ? `${Math.floor(s.distance)} metres` : won ? ['Made it!', 'Nice haul!', 'Clean run!', 'Spotless!'][s.stars()] : s.failReason
  const starsEl = $('r-stars')
  starsEl.innerHTML = [0, 1, 2].map(() => STAR.replace('class="star"', '')).join('')
  $('r-tasks').innerHTML = tasks.map((t, k) => {
    const ok = s.taskDone(t), had = (before >> k) & 1
    return `<li class="${ok ? 'ok' : ''}${ok && !had ? ' new' : ''}"><span>${ok ? '★' : had ? '☆' : '·'} ${Stage.taskText(t)}</span><span>${s.taskProgress(t)}</span></li>`
  }).join('')
  $('r-line').innerHTML = index < 0
    ? (record ? `New best! &nbsp;` : '') + `<b>${s.failReason}</b> · best ${Math.floor(save.road)} m`
    : won ? `Time <b>${s.time.toFixed(1)} s</b>${record ? ' · new best!' : oldBest ? ` · best ${Math.min(oldBest, save.best[index]).toFixed(1)} s` : ''}` : 'The jobs you had already done still count.'
  const canNext = index >= 0 && index + 1 < STAGES.length && unlocked(index + 1)
  const next = $('r-next')
  next.style.display = won && canNext ? '' : 'none'
  $('r-retry').classList.toggle('go', !(won && canNext))
  setMode('result')
  // stars arrive one at a time: this run's, then the ones kept from before
  let n = 0
  tasks.forEach((t, k) => {
    if (!((mask >> k) & 1)) return
    const fresh = s.taskDone(t)
    setTimeout(() => {
      if (mode !== 'result') return
      starsEl.children[k]?.classList.add('on')
      if (fresh) audio.star(k)
    }, 260 + n++ * 240)
  })
}

// -------------------------------------------------------------------- input

const keys = new Set<string>()
/** what the thumbs are holding: `tilt` is −1 (lean back) … 1 (lean forward), and anything between */
const pads = { tilt: 0, brake: false, gas: false, hop: false }
let touch = matchMedia('(pointer: coarse)').matches
document.body.classList.toggle('touch', touch)

function readInput(): CarInput {
  const gas = keys.has('arrowright') || keys.has('d') || pads.gas ? 1 : keys.has('arrowleft') || keys.has('a') || pads.brake ? -1 : 0
  const tilt = keys.has('arrowdown') || keys.has('s') ? 1 : keys.has('arrowup') || keys.has('w') ? -1 : pads.tilt
  return { gas, tilt, hop: keys.has(' ') || pads.hop }
}

window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase()
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault()
  if (e.repeat) return
  audio.wake()
  if (k === 'm') { toggleSound(); return }
  if (mode === 'menu') {
    const cols = Math.max(1, Math.round($('grid').clientWidth / 228))
    if (k === 'arrowright') selected = Math.min(STAGES.length - 1, selected + 1)
    else if (k === 'arrowleft') selected = Math.max(0, selected - 1)
    else if (k === 'arrowdown') selected = Math.min(STAGES.length - 1, selected + cols)
    else if (k === 'arrowup') selected = Math.max(0, selected - cols)
    else if (k === 'enter' || k === ' ') { if (unlocked(selected)) start(selected); return } else if (k === 'o') { start(-1); return } else return
    buildMenu()
    return
  }
  if (k === 'r') { start(index); return }
  if (k === 'escape') { showMenu(); return }
  if (mode === 'result') {
    if (k === 'enter' || k === ' ') {
      if ($('r-next').style.display !== 'none') start(index + 1); else start(index)
    }
    return
  }
  keys.add(k)
})
window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()))
window.addEventListener('blur', () => { keys.clear(); dropFingers() })

// Touch. The screen is split down the middle and each half belongs to one thumb:
// the left hops (upper part) and leans (lower part, by how far the thumb is from
// the middle of the rocker), the right brakes and accelerates. A thumb is read by
// where it is, not by what it first landed on, so it can slide from brake to gas
// or from hop down into a lean without lifting, and it does not have to hit a button.
type Role = 'hop' | 'lean' | 'brake' | 'gas'
const fingers = new Map<number, { left: boolean; x: number; y: number }>()
const touchEl = $('touch'), keyEl = { hop: $('t-hop'), lean: $('t-lean'), brake: $('t-brake'), gas: $('t-gas') }
const buzz = (ms: number) => { try { navigator.vibrate?.(ms) } catch { /* not allowed here */ } }

function readFingers(): void {
  const lean = keyEl.lean.getBoundingClientRect(), hop = keyEl.hop.getBoundingClientRect()
  const brake = keyEl.brake.getBoundingClientRect(), gas = keyEl.gas.getBoundingClientRect()
  const was = { hop: pads.hop, brake: pads.brake, gas: pads.gas }
  pads.hop = pads.brake = pads.gas = false
  let tilt = 0, leaning = false
  for (const f of fingers.values()) {
    let role: Role
    if (f.left) role = f.y < (hop.bottom + lean.top) / 2 ? 'hop' : 'lean'
    else role = f.x < (brake.right + gas.left) / 2 ? 'brake' : 'gas'
    if (role === 'lean') {
      leaning = true
      const t = (f.x - (lean.left + lean.right) / 2) / (lean.width * 0.36)
      tilt = Math.abs(t) < 0.14 ? 0 : Math.max(-1, Math.min(1, t))
    } else pads[role] = true
  }
  pads.tilt = tilt
  keyEl.hop.classList.toggle('on', pads.hop)
  keyEl.brake.classList.toggle('on', pads.brake)
  keyEl.gas.classList.toggle('on', pads.gas)
  keyEl.lean.classList.toggle('on', leaning)
  keyEl.lean.style.setProperty('--tilt', tilt.toFixed(2))
  if ((pads.hop && !was.hop) || (pads.brake && !was.brake) || (pads.gas && !was.gas)) buzz(8)
}
function dropFingers(): void { fingers.clear(); readFingers() }

touchEl.addEventListener('pointerdown', e => {
  e.preventDefault()
  audio.wake()
  const w = window.innerWidth
  // the strip down the middle belongs to nobody: a stray palm there does nothing
  if (e.clientX > w * 0.46 && e.clientX < w * 0.54) return
  try { touchEl.setPointerCapture(e.pointerId) } catch { /* already gone */ }
  fingers.set(e.pointerId, { left: e.clientX < w / 2, x: e.clientX, y: e.clientY })
  readFingers()
})
touchEl.addEventListener('pointermove', e => {
  const f = fingers.get(e.pointerId)
  if (!f) return
  f.x = e.clientX; f.y = e.clientY
  readFingers()
})
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  touchEl.addEventListener(type, e => { if (fingers.delete(e.pointerId)) readFingers() })
}
touchEl.addEventListener('contextmenu', e => e.preventDefault())
// Safari's pinch and double-tap zoom would otherwise take the page out from under the thumbs
for (const type of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(type, e => e.preventDefault())
document.addEventListener('visibilitychange', dropFingers)

// Full screen. Android and desktop browsers can be asked for it; Safari on an
// iPhone cannot, and there the only way to lose the browser's bars is to open
// the page from the home screen, so the same button explains how.
type FsRoot = HTMLElement & { webkitRequestFullscreen?: () => void }
type FsDoc = Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
const fsRoot = document.documentElement as FsRoot, fsDoc = document as FsDoc
const fsApi = !!(fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen)
const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches
const isFull = () => !!(document.fullscreenElement || fsDoc.webkitFullscreenElement)
function showFull(): void {
  document.body.classList.toggle('can-full', !standalone && !isFull() && (fsApi || touch))
}
function enterFullscreen(): void {
  if (isFull() || standalone) return
  try {
    if (fsRoot.requestFullscreen) {
      fsRoot.requestFullscreen({ navigationUI: 'hide' })
        .then(() => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape'))
        .catch(() => { /* refused: the game plays the same without */ })
    } else fsRoot.webkitRequestFullscreen?.()
  } catch { /* same */ }
}
/** Starting a road on a phone takes the whole screen without being asked. */
function goFullscreen(): void { if (touch && fsApi) enterFullscreen() }
function fullButton(): void {
  audio.wake()
  if (fsApi) enterFullscreen()
  else document.body.classList.add('howto')
}
$('h-full').addEventListener('click', fullButton)
$('m-full').addEventListener('click', fullButton)
$('howto-ok').addEventListener('click', () => document.body.classList.remove('howto'))
for (const type of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(type, () => { showFull(); draw.resize() })

window.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch' && !touch) { touch = true; document.body.classList.add('touch'); showFull() }
}, { passive: true })

function toggleSound(): void {
  audio.wake()
  audio.muted = !audio.muted
  save.muted = audio.muted
  persist()
  showSound()
}
function showSound(): void {
  $('b-sound-text').textContent = audio.muted ? 'sound off' : 'sound on'
  $('b-sound-icon').textContent = audio.muted ? '×' : '♪'
}
showSound()
showFull()
$('b-sound').addEventListener('click', toggleSound)
$('b-retry').addEventListener('click', () => start(index))
$('b-menu').addEventListener('click', showMenu)
$('r-menu').addEventListener('click', showMenu)
$('r-retry').addEventListener('click', () => start(index))
$('r-next').addEventListener('click', () => start(index + 1))
$('road').addEventListener('click', () => { audio.wake(); audio.click(); goFullscreen(); start(-1) })

// --------------------------------------------------------------------- loop

const DT = 1 / 60
let last = performance.now(), acc = 0
let sim = 3, slowFor = 0, dustT = 0
const perfEl = location.search.includes('perf') ? document.body.appendChild(Object.assign(document.createElement('div'), {
  style: 'position:fixed;left:8px;bottom:8px;z-index:9;font:12px monospace;color:#fff;background:#000a;padding:4px 8px;border-radius:6px;pointer-events:none',
})) : null
const NOTHING: CarInput = { gas: 0, tilt: 0, hop: false }

function frame(now: number): void {
  const elapsed = Math.min(0.1, (now - last) / 1000)
  last = now
  acc += elapsed
  let steps = 0
  const t0 = performance.now()
  // No catching up on a machine that cannot afford it: a slower game beats a jerky one.
  while (acc >= DT && steps < 3 && (steps === 0 || performance.now() - t0 + sim < 13)) {
    acc -= DT
    steps++
    if (mode === 'menu') { stage.update(NOTHING, DT); stage.events.length = 0; continue }
    const input = mode === 'play' ? readInput() : NOTHING
    stage.update(input, DT)
    if (stage.state !== 'ready') document.body.classList.remove('ready')
    react(stage.events)
    if (mode === 'play' && (stage.state === 'won' || stage.state === 'failed')) {
      endT += DT
      if (endT > (stage.state === 'won' ? 1.3 : 0.9)) finish()
    }
    // dust from the driven wheels
    const car = stage.car
    if (car.grounded && Math.abs(car.throttle) > 0) {
      dustT += DT
      if (dustT > 0.07) {
        dustT = 0
        const w = car.wheels[0]
        if (Math.abs(car.spin(w)) > 4) draw.puff(w.x[0] - 0.3, w.x[1] - 0.6, 1, '#f1dcc0', 1.4)
      }
    }
  }
  if (acc >= DT) acc = 0
  const t1 = performance.now()
  if (mode !== 'menu') {
    refreshHud()
    const car = stage.car
    audio.drive(car.spin(car.wheels[0]), car.throttle, mode === 'play' && stage.state !== 'failed')
  }
  draw.render(stage, elapsed, mode === 'menu')
  const t2 = performance.now()
  if (steps) sim += ((t1 - t0) / steps - sim) * 0.05
  // A phone that cannot keep up gets a coarser picture before it gets a slower game.
  if (mode === 'play' && t2 - t1 > 8) {
    if (++slowFor > 90 && draw.maxDpr > 1) { draw.maxDpr = draw.maxDpr > 1.5 ? 1.5 : 1; draw.resize(); slowFor = 0 }
  } else slowFor = 0
  if (perfEl && (Math.round(now / 250) & 1) === 0) perfEl.textContent = `physics ${sim.toFixed(1)} ms × ${steps} · draw ${(t2 - t1).toFixed(1)} ms · ${canvas.width}×${canvas.height} · bodies ${stage.world.bodies.length}`
  requestAnimationFrame(frame)
}

window.addEventListener('resize', () => draw.resize())
// a phone reports its new size a moment after it has turned
window.addEventListener('orientationchange', () => { dropFingers(); setTimeout(() => draw.resize(), 300) })
window.visualViewport?.addEventListener('resize', () => draw.resize())
draw.resize()
draw.snap(stage)
buildMenu()
// for looking at a stage directly: car.html#4 opens the fourth, car.html#road the open road
const direct = location.hash.slice(1)
if (direct === 'road') start(-1)
else if (Number(direct) >= 1 && Number(direct) <= STAGES.length) start(Number(direct) - 1)
;(window as unknown as { jellopy: unknown }).jellopy = { start, get stage() { return stage }, pads, save, draw }
requestAnimationFrame(frame)
