import { SoftBody } from './core/SoftBody'
import { DEMOS, Sandbox } from './demos/demos'
import { biped, box, disk, lobed, regular, type Shape } from './geom/shapes'
import { DebugDraw } from './render/DebugDraw'
import { Renderer } from './render/Renderer'
import { buttons, group, slider, toggle } from './ui/Controls'

const canvas = document.getElementById('view') as HTMLCanvasElement
const stage = document.getElementById('stage') as HTMLDivElement
const hud = document.getElementById('hud') as HTMLDivElement
const controls = document.getElementById('controls') as HTMLDivElement
const title = document.getElementById('title') as HTMLDivElement
const list = document.getElementById('demos') as HTMLDivElement

const sandbox = new Sandbox()
const world = sandbox.world
const renderer = new Renderer(canvas, world)
const debug = new DebugDraw(renderer.scene, world)

const PALETTE = [0x6ea8ff, 0xffb454, 0x74d99f, 0xff7a9c, 0xb490ff, 0x5fd8e0]
let colourCursor = 0
const nextColour = () => PALETTE[colourCursor++ % PALETTE.length]

/** Cluster side length as a fraction of body extent, shared by every body; 0 = one global cluster. */
let clusterFraction = 0
const CLUSTER_OVERLAP = 0.5

function spawn(shape: Shape, colour = nextColour()): SoftBody {
  const body = new SoftBody(shape, { color: colour, density: 1, clusterFraction, clusterOverlap: CLUSTER_OVERLAP })
  world.add(body)
  renderer.sync()
  return body
}

const rand = (a: number, b: number) => a + Math.random() * (b - a)

/**
 * Drop a new body somewhere it fits. A body is never created on top of another:
 * the shape is tried at random spots near the top of the world, then anywhere,
 * and if the world is too full to take it nothing is added.
 */
function drop(make: (x: number, y: number) => Shape): void {
  for (let attempt = 0; attempt < 60; attempt++) {
    const shape = attempt < 30
      ? make(rand(-6, 6), rand(9, 12))
      : make(rand(-8, 8), rand(2, 12))
    if (!world.canPlace(shape)) continue
    spawn(shape)
    return
  }
  flash('no room for another body')
}

function dropBall(): void { const r = rand(0.8, 1.4); drop((x, y) => disk(x, y, r, 20)) }
function dropCreature(): void { const s = rand(1.1, 1.6); drop((x, y) => biped(x, y, s)) }
function dropLumpy(): void {
  const r = rand(1.0, 1.5), lobes = Math.random() < 0.5 ? 2 : 3, depth = rand(0.3, 0.42), rot = rand(0, 6)
  drop((x, y) => lobed(x, y, r, lobes, depth, 28, rot))
}
function dropBox(): void { const w = rand(1.6, 2.6), h = rand(1.2, 2.0); drop((x, y) => box(x, y, w, h, 5, 4)) }
function dropPoly(): void {
  const r = rand(1.0, 1.5), sides = 5 + Math.floor(rand(0, 3)), rot = rand(0, 3)
  drop((x, y) => regular(x, y, r, sides, rot))
}

/** Load a demo: the world is rebuilt, the camera refitted, and the panel shown what the demo set. */
function loadDemo(i: number): void {
  sandbox.load(i)
  colourCursor = 0
  clearPendingLink()
  renderer.sync()
  for (const [key, set] of Object.entries(sync)) set(p[key as keyof typeof p] as number)
  const d = sandbox.demo
  title.innerHTML = `<small>${String(sandbox.index + 1).padStart(2, '0')} · ${d.group}</small><b>${d.name}</b><p>${d.blurb}</p>${d.hint ? `<i>${d.hint}</i>` : ''}`
  resize()
  list.querySelectorAll('button').forEach((el, k) => el.classList.toggle('on', k === sandbox.index))
  list.querySelector('button.on')?.scrollIntoView({ block: 'nearest' })
  history.replaceState(null, '', `#${sandbox.index + 1}`)
}
const resetScene = () => loadDemo(sandbox.index)

// --- controls -------------------------------------------------------------

const p = world.params
/** sliders that show a world setting, so a demo that changes one can move its slider */
const sync: Record<string, (v: number) => void> = {}
const pct = (v: number) => `${Math.round(v * 100)}%`

const gShape = group(controls, 'Shape matching')
sync.alpha = slider(gShape, 'Stiffness α', { min: 0.02, max: 1, step: 0.01, value: p.alpha, format: pct }, v => { p.alpha = v }).set
sync.beta = slider(gShape, 'Deformation β', { min: 0, max: 1, step: 0.01, value: p.beta, format: pct }, v => { p.beta = v }).set
slider(
  gShape, 'Cluster size',
  { min: 0, max: 0.6, step: 0.05, value: clusterFraction, format: v => (v === 0 ? 'global' : `${Math.round(v * 100)}% of body`) },
  v => {
    clusterFraction = v
    for (const b of world.bodies) b.rebuildClusters(clusterFraction, CLUSTER_OVERLAP)
  },
)

const gArea = group(controls, 'Area')
sync.areaStiffness = slider(gArea, 'Stiffness', { min: 0, max: 1, step: 0.01, value: p.areaStiffness, format: pct }, v => { p.areaStiffness = v }).set
sync.pressure = slider(gArea, 'Pressure', { min: 0.6, max: 1.6, step: 0.01, value: p.pressure, format: v => `${v.toFixed(2)}×` }, v => { p.pressure = v }).set

const gJoint = group(controls, 'Joints')
let jointCompliance = 0
slider(
  gJoint, 'Compliance',
  { min: 0, max: 0.05, step: 0.001, value: jointCompliance, format: v => (v === 0 ? 'rigid' : v.toFixed(3)) },
  v => { jointCompliance = v },
)

const gContact = group(controls, 'Contacts')
sync.restitution = slider(gContact, 'Restitution', { min: 0, max: 0.9, step: 0.01, value: p.restitution, format: pct }, v => { p.restitution = v }).set
sync.friction = slider(gContact, 'Friction', { min: 0, max: 1.5, step: 0.01, value: p.friction, format: v => v.toFixed(2) }, v => { p.friction = v }).set
toggle(gContact, 'Self collision', p.selfCollision, v => { p.selfCollision = v })

const gSolver = group(controls, 'Solver')
sync.substeps = slider(gSolver, 'Substeps', { min: 1, max: 16, step: 1, value: p.substeps }, v => { p.substeps = v }).set
sync.iterations = slider(gSolver, 'Iterations', { min: 1, max: 8, step: 1, value: p.iterations }, v => { p.iterations = v }).set
sync.gravity = slider(gSolver, 'Gravity', { min: 0, max: 30, step: 0.5, value: p.gravity, format: v => v.toFixed(1) }, v => { p.gravity = v }).set
sync.damping = slider(gSolver, 'Damping', { min: 0, max: 2, step: 0.01, value: p.damping, format: v => v.toFixed(2) }, v => { p.damping = v }).set

const gDebug = group(controls, 'Debug draw')
toggle(gDebug, 'Triangulation', debug.flags.triangles, v => { debug.flags.triangles = v })
toggle(gDebug, 'Particles', debug.flags.particles, v => { debug.flags.particles = v })
toggle(gDebug, 'Goal shape', debug.flags.goal, v => { debug.flags.goal = v })
toggle(gDebug, 'Contacts', debug.flags.contacts, v => { debug.flags.contacts = v })

const gScene = group(controls, 'Scene')
buttons(gScene, [
  { label: 'Ball', onClick: dropBall },
  { label: 'Creature', onClick: dropCreature },
  { label: 'Box', onClick: dropBox },
  { label: 'Polygon', onClick: dropPoly },
  { label: 'Lumpy', onClick: dropLumpy },
  { label: 'Rest shape', onClick: () => { for (const b of world.bodies) world.tryResetToRest(b) } },
  { label: 'Restart', onClick: resetScene },
])

const gRun = group(controls, 'Run')
let paused = false
let stepOnce = false
const [playButton] = buttons(gRun, [
  { label: 'Pause', onClick: () => togglePause() },
  { label: 'Step', onClick: () => { paused = true; stepOnce = true; playButton.textContent = 'Play' } },
])

function togglePause(): void {
  paused = !paused
  playButton.textContent = paused ? 'Play' : 'Pause'
}

// --- interaction ----------------------------------------------------------

const mouse = { x: 0, y: 0 }

/** A short notice in the HUD, for when a request cannot be honoured. */
let notice = ''
let noticeUntil = 0
function flash(text: string): void {
  notice = text
  noticeUntil = performance.now() + 2500
}

function pickParticle(wx: number, wy: number): { body: SoftBody; particle: number } | null {
  let best: { body: SoftBody; particle: number } | null = null
  let bestD = 0.7 * 0.7
  for (const b of world.bodies) {
    for (let i = 0; i < b.n; i++) {
      const dx = b.x[i * 2] - wx
      const dy = b.x[i * 2 + 1] - wy
      const d = dx * dx + dy * dy
      if (d < bestD) {
        bestD = d
        best = { body: b, particle: i }
      }
    }
  }
  return best
}

/** First endpoint of a joint being drawn, waiting for its second click. */
let pendingLink: { body: SoftBody; particle: number } | null = null

function clearPendingLink(): void {
  pendingLink = null
  renderer.setPendingLink(null)
}

canvas.addEventListener('pointerdown', e => {
  renderer.screenToWorld(e.clientX, e.clientY, canvas.getBoundingClientRect(), mouse)
  const hit = pickParticle(mouse.x, mouse.y)
  if (!hit) {
    if (e.altKey) clearPendingLink()
    return
  }

  // Alt+click picks two particles and joins them — the two may be on different
  // bodies (a joint) or the same one (a stiffener).
  if (e.altKey) {
    if (!pendingLink) {
      pendingLink = hit
      renderer.setPendingLink(hit.body.x[hit.particle * 2], hit.body.x[hit.particle * 2 + 1])
    } else if (pendingLink.body === hit.body && pendingLink.particle === hit.particle) {
      clearPendingLink()
    } else {
      world.addDistance(pendingLink.body, pendingLink.particle, hit.body, hit.particle, {
        compliance: jointCompliance,
      })
      clearPendingLink()
    }
    return
  }

  if (e.shiftKey) {
    hit.body.setPinned(hit.particle, !hit.body.pinned[hit.particle])
    return
  }
  world.grab = { body: hit.body, particle: hit.particle, x: mouse.x, y: mouse.y }
  canvas.classList.add('dragging')
  canvas.setPointerCapture(e.pointerId)
})

canvas.addEventListener('pointermove', e => {
  if (!world.grab) return
  renderer.screenToWorld(e.clientX, e.clientY, canvas.getBoundingClientRect(), mouse)
  world.grab.x = mouse.x
  world.grab.y = mouse.y
})

const releaseGrab = () => {
  world.grab = null
  canvas.classList.remove('dragging')
}
canvas.addEventListener('pointerup', releaseGrab)
canvas.addEventListener('pointercancel', releaseGrab)

window.addEventListener('keydown', e => {
  if (e.code === 'Space') { e.preventDefault(); togglePause() }
  else if (e.key === 'Escape') clearPendingLink()
  else if (e.key === '.') { paused = true; stepOnce = true; playButton.textContent = 'Play' }
  else if (e.key === 'r') resetScene()
  else if (e.key === ']') loadDemo(sandbox.index + 1)
  else if (e.key === '[') loadDemo(sandbox.index - 1)
  sandbox.keys.add(e.key.toLowerCase())
  if (e.key.startsWith('Arrow')) e.preventDefault()
})
window.addEventListener('keyup', e => sandbox.keys.delete(e.key.toLowerCase()))
window.addEventListener('blur', () => sandbox.keys.clear())

// --- loop -----------------------------------------------------------------

function resize(): void {
  renderer.resize(stage.clientWidth, stage.clientHeight, title.offsetHeight + 22, 34)
}
window.addEventListener('resize', resize)

const FIXED_DT = 1 / 60
let accumulator = 0
let last = performance.now()
let stepMs = 0
let smoothedMs = 0

function frame(now: number): void {
  const elapsed = Math.min((now - last) / 1000, 0.1)
  last = now

  if (paused && !stepOnce) {
    accumulator = 0
  } else if (stepOnce) {
    const t0 = performance.now()
    sandbox.step(FIXED_DT)
    stepMs = performance.now() - t0
    stepOnce = false
  } else {
    accumulator += elapsed
    let steps = 0
    const t0 = performance.now()
    while (accumulator >= FIXED_DT && steps < 4) {
      sandbox.step(FIXED_DT)
      accumulator -= FIXED_DT
      steps++
    }
    if (steps > 0) stepMs = (performance.now() - t0) / steps
  }

  smoothedMs += (stepMs - smoothedMs) * 0.1
  if (pendingLink) {
    renderer.setPendingLink(
      pendingLink.body.x[pendingLink.particle * 2],
      pendingLink.body.x[pendingLink.particle * 2 + 1],
    )
  }
  renderer.update()
  renderer.setWater(sandbox.water)
  debug.update()
  renderer.render()

  let particles = 0
  let tris = 0
  for (const b of world.bodies) {
    particles += b.n
    tris += b.tris.length / 3
  }
  hud.textContent =
    `bodies     ${world.bodies.length}\n` +
    `particles  ${particles}\n` +
    `triangles  ${tris}\n` +
    `contacts   ${world.contactTotal}\n` +
    `joints     ${world.distance.liveCount}\n` +
    (sandbox.water ? `water      ${sandbox.water.n}\n` : '') +
    `step       ${smoothedMs.toFixed(2)} ms` +
    (now < noticeUntil ? `\n\n${notice}` : '')

  requestAnimationFrame(frame)
}

// the demo list, grouped
let lastGroup = ''
DEMOS.forEach((d, i) => {
  if (d.group !== lastGroup) {
    lastGroup = d.group
    const h = document.createElement('h3')
    h.textContent = d.group
    list.appendChild(h)
  }
  const b = document.createElement('button')
  b.innerHTML = `<span>${String(i + 1).padStart(2, '0')}</span>${d.name}`
  b.addEventListener('click', () => { loadDemo(i); b.blur() })
  list.appendChild(b)
})
document.getElementById('prev')!.addEventListener('click', () => loadDemo(sandbox.index - 1))
document.getElementById('next')!.addEventListener('click', () => loadDemo(sandbox.index + 1))
;(window as unknown as { sandbox: unknown }).sandbox = { load: loadDemo, host: sandbox, pause: () => { paused = true } }

const wanted = Number(location.hash.slice(1))
loadDemo(wanted >= 1 && wanted <= DEMOS.length ? wanted - 1 : 0)
requestAnimationFrame(frame)
