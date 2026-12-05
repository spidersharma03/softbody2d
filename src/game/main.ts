import { Draw, STYLES } from './Draw'
import { Level, type GameEvent } from './Level'
import { CHAPTERS, LEVELS } from './levels'
import { Sound } from './Sound'

// ----------------------------------------------------------------------- save

interface Save { stars: number[]; best: (number | null)[]; deaths: number; style: number; music: boolean }
const KEY = 'gloop-save-v1'

function loadSave(): Save {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Save | null
    if (raw && Array.isArray(raw.stars)) {
      return {
        stars: LEVELS.map((_, i) => raw.stars[i] ?? -1),
        best: LEVELS.map((_, i) => raw.best?.[i] ?? null),
        deaths: raw.deaths ?? 0,
        style: raw.style ?? 0,
        music: raw.music ?? true,
      }
    }
  } catch { /* a broken save is the same as no save */ }
  return { stars: LEVELS.map(() => -1), best: LEVELS.map(() => null), deaths: 0, style: 0, music: true }
}
const save = loadSave()
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)) } catch { /* private mode */ } }
/** A level is open once the one before it has been finished. */
const unlocked = (i: number) => i === 0 || save.stars[i - 1] >= 0

// ------------------------------------------------------------------------ dom

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = $<HTMLCanvasElement>('view')
const draw = new Draw(canvas)
const sound = new Sound()
const hudLevel = $('hud-level'), hudName = $('hud-name'), hudTime = $('hud-time')
const hudStars = $('hud-stars'), hudDeaths = $('hud-deaths'), hint = $('hint')
const menu = $('menu'), grid = $('grid'), total = $('total')
const win = $('win'), winTitle = $('win-title'), winStars = $('win-stars'), winTime = $('win-time'), winBest = $('win-best')
const banner = $('banner')
const wardrobe = $('wardrobe')
const totalStars = () => save.stars.reduce((a, s) => a + Math.max(0, s), 0)
sound.music = save.music
draw.style = STYLES[save.style] && totalStars() >= STYLES[save.style].stars ? STYLES[save.style] : STYLES[0]

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
const starRow = (n: number, of = 3) => Array.from({ length: of }, (_, i) => `<i class="${i < n ? 'on' : ''}">★</i>`).join('')

// ---------------------------------------------------------------------- state

type Mode = 'menu' | 'play' | 'won' | 'dead'
let mode: Mode = 'menu'
let index = 0
let level = new Level(LEVELS[0])
let deathsHere = 0
let deadFor = 0

const keys = new Set<string>()
let jumpQueued = false
const touch = { left: false, right: false, jump: false, squish: false }

function start(i: number, fresh = true): void {
  index = i
  level = new Level(LEVELS[i])
  if (fresh) deathsHere = 0
  mode = 'play'
  jumpQueued = false
  sound.setSong(LEVELS[i].chapter ?? 0)
  menu.hidden = true
  win.hidden = true
  banner.hidden = true
  hudLevel.textContent = String(i + 1).padStart(2, '0')
  hudName.textContent = LEVELS[i].name
  hint.textContent = LEVELS[i].hint
  hint.classList.remove('fade')
  void hint.offsetWidth
  hint.classList.add('fade')
}

function showMenu(): void {
  mode = 'menu'
  win.hidden = true
  banner.hidden = true
  menu.hidden = false
  const next = Math.max(0, save.stars.findIndex(s => s < 0))
  grid.innerHTML = ''
  let n = 0
  CHAPTERS.forEach((chapter, c) => {
    const first = n
    const open = unlocked(first)
    const head = document.createElement('div')
    head.className = `chapter${open ? '' : ' locked'}`
    const got = chapter.levels.reduce((a, _, k) => a + Math.max(0, save.stars[first + k]), 0)
    head.innerHTML =
      `<span class="chap-num">Chapter ${c + 1}</span><h3>${chapter.name}</h3>` +
      `<span class="chap-blurb">${open ? chapter.blurb : 'Finish the chapter before to open this one'}</span>` +
      `<span class="chap-stars"><b>${got}</b> / ${chapter.levels.length * 3} ★</span>`
    grid.appendChild(head)
    const row = document.createElement('div')
    row.className = 'cards'
    chapter.levels.forEach(spec => {
      const i = n++
      const isOpen = unlocked(i)
      const card = document.createElement('button')
      card.className = `card c${c}${isOpen ? '' : ' locked'}${i === next && isOpen ? ' next' : ''}`
      card.style.setProperty('--i', String(i % 10))
      card.disabled = !isOpen
      const best = save.best[i]
      card.innerHTML =
        `<span class="num">${String(i + 1).padStart(2, '0')}</span>` +
        `<span class="name">${isOpen ? spec.name : '???'}</span>` +
        `<span class="stars">${starRow(Math.max(0, save.stars[i]))}</span>` +
        `<span class="best">${best !== null ? fmt(best) : isOpen ? 'not cleared' : 'locked'}</span>`
      card.addEventListener('click', () => { sound.click(); start(i) })
      row.appendChild(card)
    })
    grid.appendChild(row)
  })
  const got = totalStars()
  total.innerHTML = `<b>${got}</b> / ${LEVELS.length * 3} stars`

  // the wardrobe: looks that open up as the stars come in
  wardrobe.innerHTML = ''
  STYLES.forEach((st, k) => {
    const has = got >= st.stars
    const el = document.createElement('button')
    el.className = `look${has ? '' : ' locked'}${draw.style === st ? ' on' : ''}`
    el.style.setProperty('--c', st.color)
    el.disabled = !has
    el.title = has ? st.name : `${st.name} — ${st.stars} stars`
    el.innerHTML = `<i></i><span>${has ? st.name : st.stars + ' ★'}</span>`
    el.addEventListener('click', () => { sound.click(); draw.style = st; save.style = k; persist(); showMenu() })
    wardrobe.appendChild(el)
  })
  sound.setSong(LEVELS[next].chapter ?? 0)
}

function finish(): void {
  mode = 'won'
  const t = level.time
  const prevBest = save.best[index]
  const newBest = prevBest === null || t < prevBest
  if (newBest) save.best[index] = t
  const oldStars = save.stars[index]
  save.stars[index] = Math.max(save.stars[index], level.starsGot)
  persist()

  const last = index === LEVELS.length - 1
  const chapterDone = LEVELS[index + 1] !== undefined && LEVELS[index + 1].chapter !== LEVELS[index].chapter
  const before = totalStars() - Math.max(0, save.stars[index]) + Math.max(0, oldStars)
  const unlockedLook = STYLES.find(st => st.stars > before && st.stars <= totalStars())
  winTitle.textContent = last ? 'Home at last!' : chapterDone ? 'Chapter clear!' : ['Wobbled it!', 'Smooth!', 'Jiggly good!', 'Gloop gloop!'][index % 4]
  $('win-unlock').textContent = unlockedLook ? `New look unlocked: ${unlockedLook.name}!` : ''
  winStars.innerHTML = starRow(level.starsGot)
  winTime.textContent = fmt(t)
  winBest.textContent = newBest ? (prevBest === null ? 'first clear' : 'new best!') : `best ${fmt(prevBest!)}`
  winBest.classList.toggle('new', newBest && prevBest !== null)
  $('win-next').textContent = last ? 'All levels' : 'Next level'
  win.hidden = false
  win.classList.remove('pop'); void win.offsetWidth; win.classList.add('pop')
}

function next(): void {
  if (index === LEVELS.length - 1) showMenu()
  else start(index + 1)
}

// ---------------------------------------------------------------------- input

const JUMP = new Set(['Space', 'ArrowUp', 'KeyW', 'KeyZ'])
window.addEventListener('keydown', e => {
  if (e.repeat) { if (JUMP.has(e.code) || e.code.startsWith('Arrow')) e.preventDefault(); return }
  keys.add(e.code)
  if (JUMP.has(e.code)) { jumpQueued = true; e.preventDefault() }
  if (e.code.startsWith('Arrow')) e.preventDefault()
  sound.wake()
  if (e.code === 'KeyM') { sound.muted = !sound.muted; $('btn-mute').textContent = sound.muted ? 'sound off' : 'sound on' }
  if (e.code === 'KeyN') toggleMusic()
  if (mode === 'menu') {
    if (e.code === 'Enter') start(Math.max(0, save.stars.findIndex(s => s < 0)))
    return
  }
  if (e.code === 'KeyR') start(index, false)
  if (e.code === 'Escape') showMenu()
  if (mode === 'won' && (e.code === 'Enter' || e.code === 'Space')) next()
})
window.addEventListener('keyup', e => keys.delete(e.code))
window.addEventListener('blur', () => keys.clear())

for (const [id, key] of [['t-left', 'left'], ['t-right', 'right'], ['t-jump', 'jump'], ['t-squish', 'squish']] as const) {
  const el = $(id)
  const set = (v: boolean) => (e: Event) => {
    e.preventDefault()
    touch[key] = v
    if (v && key === 'jump') jumpQueued = true
  }
  el.addEventListener('pointerdown', set(true))
  el.addEventListener('pointerup', set(false))
  el.addEventListener('pointercancel', set(false))
  el.addEventListener('pointerleave', set(false))
}

function toggleMusic(): void {
  sound.music = !sound.music
  save.music = sound.music
  persist()
  $('btn-music').textContent = sound.music ? 'music on' : 'music off'
}
$('btn-music').textContent = sound.music ? 'music on' : 'music off'
$('btn-music').addEventListener('click', toggleMusic)
window.addEventListener('pointerdown', () => sound.wake())
$('btn-retry').addEventListener('click', () => start(index, false))
$('btn-menu').addEventListener('click', () => showMenu())
$('btn-mute').addEventListener('click', () => { sound.muted = !sound.muted; $('btn-mute').textContent = sound.muted ? 'sound off' : 'sound on' })
$('win-next').addEventListener('click', () => { sound.click(); next() })
$('win-retry').addEventListener('click', () => { sound.click(); start(index) })
$('win-menu').addEventListener('click', () => { sound.click(); showMenu() })
$('play').addEventListener('click', () => { sound.click(); start(Math.max(0, save.stars.findIndex(s => s < 0))) })

// ----------------------------------------------------------------------- loop

const com = { x: 0, y: 0 }
function react(events: GameEvent[]): void {
  for (const e of events) {
    level.player.centre(com)
    if (e === 'jump') sound.jump()
    else if (e === 'land') { sound.land(); draw.dust(com.x, level.player.body.minY, 1); draw.thump(0.12) }
    else if (e === 'button') sound.button()
    else if (e === 'bounce') { sound.bounce(); draw.dust(com.x, level.player.body.minY, 1.4) }
    else if (e === 'pop') sound.pop()
    else if (e === 'smash') sound.smash()
    else if (e === 'snip') sound.snip()
    else if (e === 'splash') sound.splash()
    else if (e === 'unlock') sound.unlock()
    else if (e === 'sizzle') sound.sizzle()
    else if (e === 'star') {
      sound.star()
      draw.burst(com.x, com.y + 0.3, 14, ['#ffc93c', '#fff3c4', '#ffb000'], 5, 9)
    } else if (e === 'die') {
      sound.die()
      draw.burst(com.x, com.y, 34, [draw.style.color, '#ffffff', draw.style.color], 8, 18, 0.16)
      draw.thump(0.5)
      mode = 'dead'
      deadFor = 0
      deathsHere++
      save.deaths++
      persist()
      banner.textContent = level.deathCause + '!'
      banner.hidden = false
    } else if (e === 'win') {
      sound.win()
      const g = level.spec.goal
      draw.burst(g.x, g.y, 46, ['#ff8fb3', '#ffc93c', '#59c9a5', '#4fb6e8', '#b48cf2'], 9, 12, 0.13)
      finish()
    }
  }
}

const STEP = 1 / 60
let acc = 0
let last = performance.now()

function frame(now: number): void {
  const elapsed = Math.min((now - last) / 1000, 0.1)
  last = now
  acc += elapsed

  let steps = 0
  while (acc >= STEP && steps < 3) {
    acc -= STEP
    steps++
    const playing = mode === 'play'
    const move = playing
      ? ((keys.has('ArrowRight') || keys.has('KeyD') || touch.right) ? 1 : 0) -
        ((keys.has('ArrowLeft') || keys.has('KeyA') || touch.left) ? 1 : 0)
      : 0
    const jumpHeld = playing && ([...JUMP].some(k => keys.has(k)) || touch.jump)
    const events = level.update({
      move,
      jump: jumpHeld,
      jumpPressed: playing && jumpQueued,
      squish: playing && (keys.has('ArrowDown') || keys.has('KeyS') || touch.squish),
    }, STEP)
    jumpQueued = false
    react(events)

    if (mode === 'dead') {
      deadFor += STEP
      // straight back in: dying should cost a second, not a menu
      if (deadFor > 0.75) start(index, false)
    }
  }
  if (steps === 3) acc = 0

  draw.render(level, elapsed)
  if (mode !== 'menu') {
    hudTime.textContent = fmt(level.time)
    hudStars.innerHTML = starRow(level.starsGot)
    hudDeaths.textContent = deathsHere ? `${deathsHere} oops` : ''
  }
  requestAnimationFrame(frame)
}

// a handle for poking at the running game from the console
;(window as unknown as { gloop: unknown }).gloop = { get level() { return level }, start, save }

window.addEventListener('resize', () => draw.resize())
draw.resize()
showMenu()
requestAnimationFrame(frame)
