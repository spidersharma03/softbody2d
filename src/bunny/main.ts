import { Sound } from '../game/Sound'
import type { Abilities, BunnyInput } from './Bunny'
import { Draw } from './Draw'
import { Region, type RegionEvent } from './Region'
import { DISCOVERIES, REGIONS } from './regions'

// ----------------------------------------------------------------------- save

interface Save {
  /** regions finished */
  done: boolean[]
  /** most carrots / golden carrots ever carried through each region */
  carrots: number[]
  gold: number[]
  found: string[]
  sfx: boolean
  music: boolean
}
const KEY = 'hazel-save-v1'

function loadSave(): Save {
  const blank: Save = { done: REGIONS.map(() => false), carrots: REGIONS.map(() => 0), gold: REGIONS.map(() => 0), found: [], sfx: true, music: true }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Save> | null
    if (raw && Array.isArray(raw.done)) {
      return {
        done: REGIONS.map((_, i) => !!raw.done![i]),
        carrots: REGIONS.map((_, i) => raw.carrots?.[i] ?? 0),
        gold: REGIONS.map((_, i) => raw.gold?.[i] ?? 0),
        found: Array.isArray(raw.found) ? raw.found.filter(f => f in DISCOVERIES) : [],
        sfx: raw.sfx ?? true,
        music: raw.music ?? true,
      }
    }
  } catch { /* a broken save is the same as no save */ }
  return blank
}
const save = loadSave()
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)) } catch { /* private mode */ } }
const unlocked = (i: number) => i === 0 || save.done[i - 1]

/** What Hazel can do: whatever the burrows passed so far have taught. */
function abilities(): Abilities {
  const a: Abilities = { glide: false, thump: false, superHop: false }
  REGIONS.forEach((r, i) => { if (r.reward && save.done[i]) a[r.reward] = true })
  return a
}

const SKILLS: Record<keyof Abilities, [string, string]> = {
  glide: ['Ear glide', 'In the air, hold jump. Hazel spreads her ears and floats down.'],
  thump: ['Thump', 'In the air, press down. Trees drop everything; cracked stone breaks.'],
  superHop: ['Super hop', 'Hold down to crouch for a moment, then jump.'],
}

// ------------------------------------------------------------------------ dom

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = $<HTMLCanvasElement>('view')
const draw = new Draw(canvas)
const sound = new Sound()
sound.muted = !save.sfx
sound.music = save.music
const hud = $('hud'), tools = $('tools'), menu = $('menu'), done = $('done'), toasts = $('toasts')
const hudCarrots = $('hud-carrots')

const CARROT = '<svg class="ico" viewBox="0 0 20 20"><path d="M11 8c3 1 4 3 2 5L5 19c-2 1-4-1-3-3z" fill="#f5823a"/><path d="M12 8l2-6M13 8l5-3M12 7l-3-5" stroke="#4f8a4a" stroke-width="2" stroke-linecap="round" fill="none"/></svg>'
const GOLD = CARROT.replace('#f5823a', '#f2b92e').replace('#4f8a4a', '#9fc84a')

// ---------------------------------------------------------------------- state

type Mode = 'menu' | 'play' | 'done'
let mode: Mode = 'menu'
let index = 0
let region = new Region(REGIONS[0], abilities())
let doneFor = 0
let picked = 0

const keys = new Set<string>()
let jumpQueued = false
let downQueued = false
const touch = { left: false, right: false, jump: false, down: false, run: false }

function toast(title: string, text: string, skill = false): void {
  const el = document.createElement('div')
  el.className = `toast${skill ? ' skill-toast' : ''}`
  el.innerHTML = `<i>${skill ? '★' : '✿'}</i><div><small>${title}</small><span>${text}</span></div>`
  toasts.appendChild(el)
  setTimeout(() => el.remove(), 3700)
}

function refreshHud(): void {
  $('hud-name').textContent = region.spec.name
  $('hud-count').textContent = String(region.carrots)
  $('hud-need').textContent = `/ ${region.spec.need}`
  $('hud-gold').textContent = String(region.gold)
  $('hud-gold-of').textContent = `/ ${region.totalGold}`
  hudCarrots.classList.toggle('ready', region.carrots >= region.spec.need)
  const a = region.bunny.abilities
  for (const k of ['glide', 'thump', 'superHop'] as const) $(`sk-${k}`).classList.toggle('on', a[k])
}

function start(i: number): void {
  index = i
  region = new Region(REGIONS[i], abilities())
  mode = 'play'
  doneFor = 0
  jumpQueued = downQueued = false
  draw.snap()
  sound.setSong(3 + REGIONS[i].mood)
  menu.hidden = true
  done.hidden = true
  hud.hidden = false
  tools.hidden = false
  refreshHud()
}

/** Back to the last signpost. The world is put back; what was collected stays collected. */
function backToSign(): void {
  if (mode !== 'play') return
  region = new Region(REGIONS[index], abilities(), region.progress())
  draw.snap()
  refreshHud()
}

// ------------------------------------------------------------------------ map

/** Where each region sits on the map, and the stretch of road that leads to it. */
const STOPS: { x: number; y: number; road: string }[] = [
  { x: 170, y: 360, road: 'M40 440C90 440 120 375 170 360' },
  { x: 500, y: 205, road: 'M170 360C230 342 340 330 400 270S450 205 500 205' },
  { x: 760, y: 350, road: 'M500 205C550 205 610 230 650 300S700 350 760 350' },
  { x: 1040, y: 150, road: 'M760 350C830 350 900 340 930 260S980 160 1040 150' },
]
let mapStop = 0
/** how much road was open the last time the map was drawn, so a new stretch can be paved in front of the player */
let paved = -1

function drawMap(): void {
  const open = REGIONS.map((_, i) => unlocked(i))
  const reach = open.lastIndexOf(true)
  $('map-roads').innerHTML = STOPS.map((s, i) =>
    `<g class="seg${open[i] ? '' : ' locked'}${open[i] && paved >= 0 && i > paved ? ' fresh' : ''}">` +
    `<path class="bed" d="${s.road}"/><path class="top" pathLength="1" d="${s.road}"/><path class="mid" d="${s.road}"/></g>`).join('')
  paved = reach
  const stops = $('map-stops')
  stops.innerHTML = STOPS.map((s, i) => {
    const pips = [0, 1, 2].map(k => `<circle class="pip${k < save.gold[i] ? ' on' : ''}" cx="${(k - 1) * 13}" cy="62" r="4.2"/>`).join('')
    const mark = save.done[i]
      ? '<path d="M-8 0l6 6l11-12" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>'
      : `<text class="num" y="7">${i + 1}</text>`
    return `<g class="stop${open[i] ? '' : ' locked'}${save.done[i] ? ' done' : ''}" data-i="${i}" transform="translate(${s.x} ${s.y})" ` +
      `tabindex="${open[i] ? 0 : -1}" role="button" aria-label="${open[i] ? REGIONS[i].name : 'Locked'}">` +
      `<circle class="hit" r="58" cy="14"/><circle class="ring" r="30"/><circle class="dot" r="22"/>${mark}` +
      `<text class="name" y="48">${open[i] ? REGIONS[i].name : '· · ·'}</text><g class="pips">${pips}</g></g>`
  }).join('')
  REGIONS.forEach((_, i) => $(`biome-${i}`).classList.toggle('locked', !open[i]))
  stops.querySelectorAll<SVGGElement>('.stop').forEach(el => {
    const i = Number(el.dataset.i)
    el.addEventListener('click', () => {
      sound.wake()
      if (!unlocked(i)) { sound.locked(); select(i, false); return }
      if (i === mapStop) { sound.click(); start(i) } else { sound.click(); select(i, true) }
    })
  })
}

/** Point the map at one stop: Hazel hops over to it and the ticket below describes it. */
function select(i: number, hop: boolean): void {
  const open = unlocked(i)
  const spec = REGIONS[i]
  document.querySelectorAll('#map-stops .stop').forEach((el, k) => el.classList.toggle('sel', k === i))
  if (open) {
    const hazel = $('map-hazel')
    if (!hop) hazel.style.transition = 'none'
    hazel.style.transform = `translate(${STOPS[i].x}px, ${STOPS[i].y - 22}px)`
    if (!hop) { void hazel.getBoundingClientRect(); hazel.style.transition = '' }
    else if (i !== mapStop) {
      hazel.classList.remove('going')
      void hazel.getBoundingClientRect()
      hazel.classList.add('going')
    }
    mapStop = i
  }
  const ticket = $('ticket')
  ticket.className = `ticket m${spec.mood}${open ? '' : ' locked'}`
  const learn = spec.reward
    ? (save.done[i] ? `Learned <b>${SKILLS[spec.reward][0]}</b>` : `The burrow teaches <b>${SKILLS[spec.reward][0]}</b>`)
    : (save.done[i] ? 'Home.' : 'The last burrow is <b>home</b>')
  ticket.innerHTML =
    `<div class="sky"></div><span class="n">Stop ${i + 1} of ${REGIONS.length}${save.done[i] ? ' · <span class="done">done</span>' : ''}</span>` +
    `<h3>${open ? spec.name : '· · ·'}</h3>` +
    `<p>${open ? spec.blurb : 'The road does not go this far yet. The burrow before it is still shut.'}</p>` +
    (open
      ? `<div class="row"><div class="tally"><span>${CARROT}${save.carrots[i]}${save.done[i] ? '' : ` <small style="color:var(--soft)">/ ${spec.need}</small>`}</span><span>${GOLD}${save.gold[i]} / 3</span></div>` +
        `<button class="go" id="btn-go">${save.done[i] ? 'Visit again' : 'Hop in'}</button></div><div class="learn" style="margin-top:10px">${learn}</div>`
      : `<div class="row"><button class="go" disabled style="margin-left:0">Locked</button></div>`)
  document.getElementById('btn-go')?.addEventListener('click', () => { sound.wake(); sound.click(); start(i) })
}

function showMenu(): void {
  mode = 'menu'
  done.hidden = true
  hud.hidden = true
  tools.hidden = true
  menu.hidden = false
  const next = save.done.findIndex(d => !d)
  drawMap()
  select(next < 0 ? index : next, false)
  const stamps = $('stamps')
  stamps.innerHTML = ''
  for (const [id, text] of Object.entries(DISCOVERIES)) {
    const el = document.createElement('span')
    const on = save.found.includes(id)
    el.className = `stamp${on ? ' on' : ''}`
    el.textContent = on ? text : '? ? ?'
    stamps.appendChild(el)
  }
  $('notes-count').textContent = `${save.found.length} of ${Object.keys(DISCOVERIES).length} things discovered`
  sound.setSong(3 + REGIONS[Math.max(0, next)].mood)
}

function discover(id: string): void {
  if (save.found.includes(id) || !(id in DISCOVERIES)) return
  save.found.push(id)
  persist()
  toast('Field note', DISCOVERIES[id])
}

function finish(): void {
  mode = 'done'
  const first = !save.done[index]
  save.done[index] = true
  save.carrots[index] = Math.max(save.carrots[index], region.carrots)
  save.gold[index] = Math.max(save.gold[index], region.gold)
  persist()
  const last = index === REGIONS.length - 1
  if (last) discover('home')
  $('done-title').textContent = last ? 'Home.' : region.spec.name
  $('done-sub').textContent = last
    ? 'The little ones were waiting. Hazel has a lot to tell them.'
    : `The burrow opens. ${region.carrots} of the ${region.total} carrots here went in with you.`
  $('done-carrots').textContent = `${region.carrots} / ${region.total}`
  $('done-gold').textContent = `${region.gold} / ${region.totalGold}`
  const reward = region.spec.reward
  const gift = $('gift')
  gift.hidden = !(reward && first)
  if (reward) { $('gift-name').textContent = SKILLS[reward][0]; $('gift-how').textContent = SKILLS[reward][1] }
  const nextBtn = $('btn-next')
  nextBtn.hidden = last
  done.hidden = false
  hud.hidden = true
  tools.hidden = true
}

// ---------------------------------------------------------------------- input

function setMute(m: boolean): void {
  sound.muted = m
  save.sfx = !m
  persist()
  $('btn-mute').textContent = m ? 'sound off' : 'sound on'
}
function setMusic(on: boolean): void {
  sound.music = on
  save.music = on
  persist()
  $('btn-music').textContent = on ? 'music on' : 'music off'
}
setMute(!save.sfx)
setMusic(save.music)

window.addEventListener('keydown', e => {
  if (e.repeat) return
  sound.wake()
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  keys.add(k)
  if (k === ' ' || k === 'ArrowUp' || k === 'w') { jumpQueued = true; e.preventDefault() }
  if (k === 'ArrowDown' || k === 's') { downQueued = true; e.preventDefault() }
  if (k === 'r') backToSign()
  if (k === 'm') setMute(!sound.muted)
  if (k === 'n') setMusic(!sound.music)
  if (mode === 'menu') {
    if (k === 'ArrowRight' || k === 'd') { if (mapStop + 1 < REGIONS.length && unlocked(mapStop + 1)) { sound.click(); select(mapStop + 1, true) } else sound.locked() }
    if (k === 'ArrowLeft' || k === 'a') { if (mapStop > 0) { sound.click(); select(mapStop - 1, true) } }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); start(mapStop); return }
  }
  if (k === 'Escape') { if (mode === 'menu') { if (unlocked(index)) start(index) } else showMenu() }
  if (k === 'Enter' && mode === 'done') $('btn-next').hidden ? showMenu() : start(index + 1)
})
window.addEventListener('keyup', e => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key))
window.addEventListener('blur', () => keys.clear())
$('btn-menu').addEventListener('click', showMenu)
$('btn-back').addEventListener('click', backToSign)
$('btn-mute').addEventListener('click', () => setMute(!sound.muted))
$('btn-music').addEventListener('click', () => { sound.wake(); setMusic(!sound.music) })
$('btn-next').addEventListener('click', () => start(index + 1))
$('btn-map').addEventListener('click', showMenu)
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#touch button'))) {
  const k = b.dataset.k as keyof typeof touch
  const set = (on: boolean) => (e: Event) => {
    e.preventDefault()
    sound.wake()
    if (k === 'run') { if (on) { touch.run = !touch.run; b.classList.toggle('held', touch.run) } return }
    touch[k] = on
    b.classList.toggle('held', on)
    if (on && k === 'jump') jumpQueued = true
    if (on && k === 'down') downQueued = true
  }
  b.addEventListener('pointerdown', set(true))
  b.addEventListener('pointerup', set(false))
  b.addEventListener('pointerleave', set(false))
  b.addEventListener('pointercancel', set(false))
}

function readInput(): BunnyInput {
  const left = keys.has('ArrowLeft') || keys.has('a') || touch.left
  const right = keys.has('ArrowRight') || keys.has('d') || touch.right
  const input: BunnyInput = {
    move: (right ? 1 : 0) - (left ? 1 : 0),
    run: keys.has('Shift') || touch.run,
    jump: keys.has(' ') || keys.has('ArrowUp') || keys.has('w') || touch.jump,
    jumpPressed: jumpQueued,
    down: keys.has('ArrowDown') || keys.has('s') || touch.down,
    downPressed: downQueued,
  }
  jumpQueued = downQueued = false
  return input
}

// ----------------------------------------------------------------------- loop

function react(events: RegionEvent[]): void {
  for (const e of events) {
    switch (e) {
      case 'jump': sound.jump(); break
      case 'superjump': sound.bounce(); break
      case 'land': sound.land(); break
      case 'step': sound.hop(); break
      case 'carrot': case 'berry': sound.carrot(picked++); break
      case 'fruit': sound.star(); break
      case 'gold': sound.gold(); break
      case 'splash': sound.splash(); break
      case 'boing': sound.bounce(); break
      case 'rustle': sound.rustle(); break
      case 'shake': sound.rustle(); break
      case 'thump': sound.thump(); break
      case 'smash': sound.smash(); break
      case 'sign': sound.button(); break
      case 'glide': sound.whoosh(); break
      case 'locked': sound.locked(); toast('The burrow', `wants ${region.spec.need - region.carrots} more carrots`); break
      case 'home': sound.win(); draw.cheer(); break
    }
  }
}

const DT = 1 / 60
/** smoothed milliseconds: one step of the world, one frame drawn; and steps taken per frame */
const perf = { sim: 0, draw: 0, steps: 1, frame: 16.7 }
let slowFor = 0, perfTick = 0
/** bunny.html?perf puts the timings on screen, for a phone with no console */
const perfEl = location.search.includes('perf') ? document.body.appendChild(Object.assign(document.createElement('div'), {
  style: 'position:fixed;left:50%;bottom:6px;transform:translateX(-50%);z-index:9;padding:3px 10px;border-radius:999px;background:rgba(0,0,0,.6);color:#fff;font:700 11px ui-monospace,monospace;white-space:nowrap;pointer-events:none',
})) : null
let last = performance.now()
let acc = 0
let shownCarrots = -1, shownGold = -1

function frame(now: number): void {
  const elapsed = Math.min(0.1, (now - last) / 1000)
  last = now
  acc += elapsed
  let steps = 0
  const t0 = performance.now()
  // No catching up on a machine that cannot afford it: a slower game beats a jerky one.
  while (acc >= DT && steps < 3 && (steps === 0 || performance.now() - t0 + perf.sim < 13)) {
    acc -= DT
    steps++
    const input = mode === 'play' ? readInput() : { move: 0, run: false, jump: false, jumpPressed: false, down: false, downPressed: false }
    const events = region.update(input, DT)
    if (mode !== 'menu') react(events)
    if (mode === 'play') {
      for (const f of region.found) discover(f)
      if (region.done) { doneFor += DT; if (doneFor > 1.1) finish() }
    }
  }
  if (acc >= DT) acc = 0
  if (mode === 'play' && (region.carrots !== shownCarrots || region.gold !== shownGold)) {
    shownCarrots = region.carrots
    shownGold = region.gold
    refreshHud()
    hudCarrots.classList.remove('bump')
    void hudCarrots.offsetWidth
    hudCarrots.classList.add('bump')
  }
  const t1 = performance.now()
  draw.render(region, elapsed)
  const t2 = performance.now()
  perf.sim += ((t1 - t0) / Math.max(1, steps) - perf.sim) * 0.05
  perf.draw += (t2 - t1 - perf.draw) * 0.05
  perf.steps += (steps - perf.steps) * 0.05
  perf.frame += (elapsed * 1000 - perf.frame) * 0.05
  // A phone that cannot keep up gets a coarser picture before it gets a slower game.
  if (mode === 'play' && (perf.draw > 7 || perf.frame > 22)) {
    if (++slowFor > 90 && draw.maxDpr > 1) {
      draw.maxDpr = draw.maxDpr > 1.5 ? 1.5 : 1
      draw.resize()
      slowFor = 0
    }
  } else slowFor = 0
  if (perfEl && (perfTick++ & 15) === 0) {
    perfEl.textContent = `${Math.round(1000 / Math.max(1, perf.frame))} fps · physics ${perf.sim.toFixed(1)} ms × ${perf.steps.toFixed(1)} · draw ${perf.draw.toFixed(1)} ms · ${canvas.width}×${canvas.height}`
  }
  requestAnimationFrame(frame)
}

window.addEventListener('resize', () => draw.resize())
draw.resize()
showMenu()
requestAnimationFrame(frame)

// for looking at a region directly: bunny.html#2 opens the second, with everything learned
const direct = Number(location.hash.slice(1))
if (direct >= 1 && direct <= REGIONS.length) {
  for (let i = 0; i < direct - 1; i++) save.done[i] = true
  start(direct - 1)
}
;(window as unknown as { hazel: unknown }).hazel = {
  region: () => region, start, keys, perf,
  where: () => { const c = { x: 0, y: 0 }; region.bunny.centre(c); return draw.project(c.x, c.y) },
  /** open region i at signpost n, with everything learned */
  at: (i: number, n: number) => {
    start(i)
    region = new Region(REGIONS[i], { glide: true, thump: true, superHop: true }, { got: new Set(), fruit: 0, sign: n })
    draw.snap()
    refreshHud()
  },
}
