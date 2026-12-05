/**
 * Torture run: try to make the engine overlap two bodies or blow up, and audit
 * the state after EVERY frame. Run with `npm run torture`.
 *
 * Every scenario starts from the default parameters. The fuzz scenarios then
 * walk the whole range of every slider in the UI, mid-run, while dragging,
 * pinning, spawning and resetting bodies.
 */
import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { biped, blob, box, disk, lobed, pebble, regular, type Shape } from '../geom/shapes'
import { audit, problems } from './audit'

/** Small seeded generator, so a failing scenario can be replayed exactly. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const MAKERS: ((x: number, y: number, r: () => number) => Shape)[] = [
  (x, y, r) => disk(x, y, 0.8 + r() * 0.6, 20),
  (x, y, r) => box(x, y, 1.6 + r(), 1.2 + r() * 0.8, 5, 4),
  (x, y, r) => regular(x, y, 1 + r() * 0.5, 5 + Math.floor(r() * 3), r() * 3),
  (x, y, r) => lobed(x, y, 1 + r() * 0.5, r() < 0.5 ? 2 : 3, 0.3 + r() * 0.12, 28, r() * 6),
  (x, y, r) => biped(x, y, 1.1 + r() * 0.5),
  (x, y, r) => blob(x, y, 1.1 + r() * 0.3, 24, 0.24),
  (x, y, r) => pebble(x, y, 1.1 + r() * 0.3, 24),
]

interface Result {
  name: string
  frames: number
  fails: string[]
  minGap: number
  peak: number
  hard: number
  truncated: number
  limited: number
  ms: number
}

const results: Result[] = []

function scenario(
  name: string, seconds: number,
  setup: (w: World, r: () => number) => void,
  drive?: (w: World, frame: number, r: () => number) => void,
  seed = 1,
): void {
  const r = rng(seed)
  const w = new World()
  setup(w, r)
  const frames = Math.round(seconds * 60)
  const res: Result = { name, frames, fails: [], minGap: Infinity, peak: 0, hard: 0, truncated: 0, limited: 0, ms: 0 }
  const t0 = performance.now()
  let stepMs = 0
  for (let f = 0; f < frames; f++) {
    drive?.(w, f, r)
    const s0 = performance.now()
    w.step(1 / 60)
    stepMs += performance.now() - s0
    res.hard += w.stats.hard
    res.truncated += w.stats.truncated
    res.limited += w.stats.limited
    const a = audit(w)
    if (a.minGap < res.minGap) res.minGap = a.minGap
    if (a.peakSpeed > res.peak) res.peak = a.peakSpeed
    const why = problems(a)
    if (why.length) {
      res.fails.push(`frame ${f}: ${why.join(', ')}`)
      if (res.fails.length >= 3) break
    }
  }
  void t0
  res.ms = stepMs / frames
  results.push(res)
}

function defaultScene(w: World): SoftBody[] {
  return [
    w.add(new SoftBody(disk(-4.5, 3.0, 1.3, 22))),
    w.add(new SoftBody(biped(0, 4.2, 1.5))),
    w.add(new SoftBody(box(4.2, 3.0, 2.4, 1.6, 5, 4))),
    w.add(new SoftBody(regular(0, 9.0, 1.2, 6, 0.3))),
  ]
}

function pile(w: World, r: () => number, count: number): void {
  for (let i = 0; i < count; i++) {
    const make = MAKERS[i % MAKERS.length]
    w.add(new SoftBody(make(-7.5 + (i % 6) * 3, 1.8 + Math.floor(i / 6) * 3.1, r)))
  }
}

/** Add a body the way the UI does: only where it fits. */
function dropIfRoom(w: World, r: () => number): void {
  const make = MAKERS[Math.floor(r() * MAKERS.length)]
  for (let k = 0; k < 20; k++) {
    const shape = make(-7 + r() * 14, 2 + r() * 10, r)
    if (w.canPlace(shape)) { w.add(new SoftBody(shape)); return }
  }
}

/** A cursor that thrashes around the whole world, holding one particle. */
function thrash(w: World, f: number, r: () => number, every = 90): void {
  if (w.bodies.length === 0) return
  if (f % every === 0) {
    const body = w.bodies[Math.floor(r() * w.bodies.length)]
    w.grab = { body, particle: Math.floor(r() * body.n), x: 0, y: 7 }
  }
  if (w.grab) {
    const t = f / 60
    w.grab.x = Math.cos(t * 5.3) * 9.5
    w.grab.y = 7 + Math.sin(t * 4.1) * 6.8
  }
}

// ------------------------------------------------------------------ scenarios

scenario('default scene, 30 s', 30, w => { defaultScene(w) })

scenario('default scene, thrashing drag', 30, w => { defaultScene(w) }, (w, f, r) => thrash(w, f, r))

scenario('drag one body through the others', 20, w => { defaultScene(w) }, (w, f) => {
  const b = w.bodies[1]
  if (f === 0) w.grab = { body: b, particle: 5, x: 0, y: 0 }
  // sweep back and forth along the floor, straight through everything
  w.grab!.x = Math.sin(f / 25) * 9
  w.grab!.y = 0.5 + Math.abs(Math.sin(f / 60)) * 2
})

scenario('pile of 18', 20, (w, r) => pile(w, r, 18))
scenario('pile of 18, thrashing drag', 20, (w, r) => pile(w, r, 18), (w, f, r) => thrash(w, f, r, 60))
scenario('pile of 30, gravity 30', 15, (w, r) => { pile(w, r, 30); w.params.gravity = 30 })

scenario('rain of bodies', 30, () => {}, (w, f, r) => { if (f % 12 === 0 && w.bodies.length < 45) dropIfRoom(w, r) })

scenario('head-on at top speed', 6, w => {
  const a = w.add(new SoftBody(disk(-7, 6, 1.2, 20)))
  const b = w.add(new SoftBody(box(7, 6, 2.2, 1.6, 5, 4)))
  const c = w.add(new SoftBody(biped(0, 11, 1.4)))
  a.v.fill(0); b.v.fill(0)
  for (let i = 0; i < a.n; i++) a.v[i * 2] = 400
  for (let i = 0; i < b.n; i++) b.v[i * 2] = -400
  for (let i = 0; i < c.n; i++) c.v[i * 2 + 1] = -400
})

scenario('bullet through a wall of bodies', 8, (w, r) => {
  for (let i = 0; i < 5; i++) w.add(new SoftBody(box(2, 0.9 + i * 1.9, 1.2, 1.7, 3, 4)))
  const bullet = w.add(new SoftBody(disk(-8, 5, 0.5, 12), { density: 20 }))
  for (let i = 0; i < bullet.n; i++) bullet.v[i * 2] = 500
  void r
})

scenario('heavy on soft, α = 2%', 15, w => {
  w.params.alpha = 0.02
  w.add(new SoftBody(blob(0, 2, 1.6, 28, 0.28)))
  w.add(new SoftBody(box(0, 5, 3, 1.5, 6, 4), { density: 20 }))
  w.add(new SoftBody(box(0, 8, 3, 1.5, 6, 4), { density: 20 }))
})

scenario('one substep, one iteration', 20, (w, r) => { pile(w, r, 14); w.params.substeps = 1 }, (w, f, r) => thrash(w, f, r))

scenario('pressure 1.6 in a full box', 20, (w, r) => {
  pile(w, r, 24)
  w.params.pressure = 1.6
  w.params.areaStiffness = 1
})

scenario('crusher: a pinned body driven through the pile', 15, (w, r) => {
  pile(w, r, 12)
  const ram = w.add(new SoftBody(box(-9, 12.5, 1.5, 1.5, 3, 3)))
  for (let i = 0; i < ram.n; i++) ram.setPinned(i, true)
}, (w, f) => {
  // written straight into the particle arrays, bypassing the solver entirely
  const ram = w.bodies[w.bodies.length - 1]
  const dx = 0.08 * Math.cos(f / 40), dy = -0.06 * Math.sin(f / 30)
  for (let i = 0; i < ram.n; i++) { ram.x[i * 2] += dx; ram.x[i * 2 + 1] += dy }
})

scenario('bodies added on top of each other', 12, () => {}, (w, f, r) => {
  // deliberately ignores canPlace: every body lands on the same spot
  if (f % 30 === 0 && w.bodies.length < 14) {
    w.add(new SoftBody(MAKERS[w.bodies.length % MAKERS.length](r() - 0.5, 3 + r(), r)))
  }
})

scenario('rest-shape button while piled', 15, (w, r) => pile(w, r, 18), (w, f) => {
  if (f % 45 === 44) for (const b of w.bodies) w.tryResetToRest(b)
})

scenario('raw teleports to rest shape while piled', 15, (w, r) => pile(w, r, 18), (w, f) => {
  // the unchecked call, as an outside caller might make it
  if (f % 45 === 44) for (const b of w.bodies) b.resetToRest()
})

scenario('self collision toggled while folding', 20, w => {
  w.params.alpha = 0.05
  w.add(new SoftBody(box(0, 6, 9, 0.6, 24, 1), { clusterFraction: 0.1 }))
  w.add(new SoftBody(biped(-5, 3, 1.5)))
  w.add(new SoftBody(lobed(5, 3, 1.4, 3, 0.4, 28)))
}, (w, f, r) => {
  if (f % 80 === 0) w.params.selfCollision = !w.params.selfCollision
  thrash(w, f, r, 50)
})

scenario('chain and bridge with joints', 20, w => {
  const links: SoftBody[] = []
  for (let i = 0; i < 6; i++) links.push(w.add(new SoftBody(disk(-6, 12.5 - i * 1.7, 0.6, 14))))
  for (let i = 0; i < links[0].n; i++) links[0].setPinned(i, true)
  for (let i = 1; i < links.length; i++) w.addDistance(links[i - 1], 1, links[i], 1, { rest: 1.7 })
  const planks: SoftBody[] = []
  for (let i = 0; i < 5; i++) planks.push(w.add(new SoftBody(box(-1 + i * 2.3, 6, 1.9, 0.6, 4, 2))))
  for (let i = 1; i < planks.length; i++) w.addDistance(planks[i - 1], 5, planks[i], 0, { rest: 0.45 })
  for (let i = 0; i < planks[0].n; i++) if (planks[0].x[i * 2] < -1.6) planks[0].setPinned(i, true)
  w.add(new SoftBody(disk(3, 12, 1.0, 18)))
  w.add(new SoftBody(disk(5, 10, 1.0, 18), { density: 8 }))
}, (w, f, r) => thrash(w, f, r, 120))

// ---- fuzz: every slider in the UI, across its whole range, changed mid-run
for (let seed = 1; seed <= 24; seed++) {
  scenario(`fuzz #${seed}`, 14, (w, r) => {
    const n = 4 + Math.floor(r() * 16)
    for (let i = 0; i < n; i++) dropIfRoom(w, r)
  }, (w, f, r) => {
    const p = w.params
    if (f % 40 === 0) {
      const pick = Math.floor(r() * 14)
      if (pick === 0) p.alpha = 0.02 + r() * 0.98
      else if (pick === 1) p.beta = r()
      else if (pick === 2) { const cf = Math.floor(r() * 13) * 0.05; for (const b of w.bodies) b.rebuildClusters(cf, 0.5) }
      else if (pick === 3) p.areaStiffness = r()
      else if (pick === 4) p.pressure = 0.6 + r()
      else if (pick === 5) p.restitution = r() * 0.9
      else if (pick === 6) p.friction = r() * 1.5
      else if (pick === 7) p.selfCollision = r() < 0.7
      else if (pick === 8) p.substeps = 1 + Math.floor(r() * 16)
      else if (pick === 9) p.iterations = 1 + Math.floor(r() * 8)
      else if (pick === 10) p.gravity = r() * 30
      else if (pick === 11) p.damping = r() * 2
      else if (pick === 12) dropIfRoom(w, r)
      else if (w.bodies.length > 0) {
        const b = w.bodies[Math.floor(r() * w.bodies.length)]
        const i = Math.floor(r() * b.n)
        b.setPinned(i, !b.pinned[i])
      }
    }
    if (f % 200 === 199) for (const b of w.bodies) w.tryResetToRest(b)
    if (r() < 0.004 && w.bodies.length > 3) w.remove(w.bodies[Math.floor(r() * w.bodies.length)])
    if (f % 300 < 220) thrash(w, f, r, 70)
    else w.grab = null
  }, seed)
}

// --------------------------------------------------------------------- report

let bad = 0
let frames = 0
for (const r of results) {
  frames += r.frames
  const ok = r.fails.length === 0
  if (!ok) bad++
  console.log(
    `${ok ? '✓' : '✗'} ${r.name.padEnd(46)} gap ${r.minGap === Infinity ? '   —   ' : r.minGap.toFixed(5)}` +
    `  peak ${r.peak.toFixed(0).padStart(4)}  hard ${String(r.hard).padStart(6)}  cut ${String(r.truncated).padStart(5)}` +
    `  ${r.ms.toFixed(2)} ms`,
  )
  for (const f of r.fails) console.log(`      ${f}`)
}
console.log(`\n${results.length - bad}/${results.length} scenarios clean over ${frames} audited frames`)
if (bad > 0) process.exit(1)
