import { SoftBody } from './core/SoftBody'
import { World } from './core/World'
import { blob, box, disk, regular, type Shape } from './geom/shapes'
import { DebugDraw } from './render/DebugDraw'
import { Renderer } from './render/Renderer'
import { buttons, group, slider, toggle } from './ui/Controls'

const canvas = document.getElementById('view') as HTMLCanvasElement
const stage = document.getElementById('stage') as HTMLDivElement
const hud = document.getElementById('hud') as HTMLDivElement
const controls = document.getElementById('controls') as HTMLDivElement

const world = new World()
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

function dropBall(): void { spawn(disk(rand(-6, 6), rand(9, 12), rand(0.8, 1.4), 20)) }
function dropBlob(): void { spawn(blob(rand(-6, 6), rand(9, 12), rand(1.0, 1.5), 24, 0.26, rand(0, 6))) }
function dropBox(): void { spawn(box(rand(-6, 6), rand(9, 12), rand(1.6, 2.6), rand(1.2, 2.0), 5, 4)) }
function dropPoly(): void { spawn(regular(rand(-6, 6), rand(9, 12), rand(1.0, 1.5), 5 + Math.floor(rand(0, 3)), rand(0, 3))) }

function resetScene(): void {
  world.clear()
  colourCursor = 0
  spawn(disk(-4.5, 3.0, 1.3, 22))
  spawn(blob(0, 4.0, 1.5, 26, 0.24, 1.1))
  spawn(box(4.2, 3.0, 2.4, 1.6, 5, 4))
  spawn(regular(0, 9.0, 1.2, 6, 0.3))
  renderer.sync()
}

// --- controls -------------------------------------------------------------

const p = world.params
const pct = (v: number) => `${Math.round(v * 100)}%`

const gShape = group(controls, 'Shape matching')
slider(gShape, 'Stiffness α', { min: 0.02, max: 1, step: 0.01, value: p.alpha, format: pct }, v => { p.alpha = v })
slider(gShape, 'Deformation β', { min: 0, max: 1, step: 0.01, value: p.beta, format: pct }, v => { p.beta = v })
slider(
  gShape, 'Cluster size',
  { min: 0, max: 0.6, step: 0.05, value: clusterFraction, format: v => (v === 0 ? 'global' : `${Math.round(v * 100)}% of body`) },
  v => {
    clusterFraction = v
    for (const b of world.bodies) b.rebuildClusters(clusterFraction, CLUSTER_OVERLAP)
  },
)

const gArea = group(controls, 'Area')
slider(gArea, 'Stiffness', { min: 0, max: 1, step: 0.01, value: p.areaStiffness, format: pct }, v => { p.areaStiffness = v })
slider(gArea, 'Pressure', { min: 0.6, max: 1.6, step: 0.01, value: p.pressure, format: v => `${v.toFixed(2)}×` }, v => { p.pressure = v })

const gContact = group(controls, 'Contacts')
slider(gContact, 'Restitution', { min: 0, max: 0.9, step: 0.01, value: p.restitution, format: pct }, v => { p.restitution = v })
slider(gContact, 'Friction', { min: 0, max: 1.5, step: 0.01, value: p.friction, format: v => v.toFixed(2) }, v => { p.friction = v })
toggle(gContact, 'Self collision', p.selfCollision, v => { p.selfCollision = v })

const gSolver = group(controls, 'Solver')
slider(gSolver, 'Substeps', { min: 1, max: 16, step: 1, value: p.substeps }, v => { p.substeps = v })
slider(gSolver, 'Iterations', { min: 1, max: 8, step: 1, value: p.iterations }, v => { p.iterations = v })
slider(gSolver, 'Gravity', { min: 0, max: 30, step: 0.5, value: p.gravity, format: v => v.toFixed(1) }, v => { p.gravity = v })
slider(gSolver, 'Damping', { min: 0, max: 2, step: 0.01, value: p.damping, format: v => v.toFixed(2) }, v => { p.damping = v })

const gDebug = group(controls, 'Debug draw')
toggle(gDebug, 'Triangulation', debug.flags.triangles, v => { debug.flags.triangles = v })
toggle(gDebug, 'Particles', debug.flags.particles, v => { debug.flags.particles = v })
toggle(gDebug, 'Goal shape', debug.flags.goal, v => { debug.flags.goal = v })
toggle(gDebug, 'Contacts', debug.flags.contacts, v => { debug.flags.contacts = v })

const gScene = group(controls, 'Scene')
buttons(gScene, [
  { label: 'Ball', onClick: dropBall },
  { label: 'Blob', onClick: dropBlob },
  { label: 'Box', onClick: dropBox },
  { label: 'Polygon', onClick: dropPoly },
  { label: 'Rest shape', onClick: () => { for (const b of world.bodies) b.resetToRest() } },
  { label: 'Reset', onClick: resetScene },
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

canvas.addEventListener('pointerdown', e => {
  renderer.screenToWorld(e.clientX, e.clientY, canvas.getBoundingClientRect(), mouse)
  const hit = pickParticle(mouse.x, mouse.y)
  if (!hit) return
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
  else if (e.key === '.') { paused = true; stepOnce = true; playButton.textContent = 'Play' }
  else if (e.key === 'r') resetScene()
})

// --- loop -----------------------------------------------------------------

function resize(): void {
  renderer.resize(stage.clientWidth, stage.clientHeight)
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
    world.step(FIXED_DT)
    stepMs = performance.now() - t0
    stepOnce = false
  } else {
    accumulator += elapsed
    let steps = 0
    const t0 = performance.now()
    while (accumulator >= FIXED_DT && steps < 4) {
      world.step(FIXED_DT)
      accumulator -= FIXED_DT
      steps++
    }
    if (steps > 0) stepMs = (performance.now() - t0) / steps
  }

  smoothedMs += (stepMs - smoothedMs) * 0.1
  renderer.update()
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
    `step       ${smoothedMs.toFixed(2)} ms`

  requestAnimationFrame(frame)
}

resetScene()
resize()
requestAnimationFrame(frame)
