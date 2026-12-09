/**
 * Where the time goes. Each scene is stepped until it has settled into the state
 * worth measuring, then profiled for a few seconds of simulated time.
 *
 *   npm run bench                 run every scene
 *   npm run bench -- --save       ...and keep the result as the baseline
 *   npm run bench -- pile         only scenes whose name contains "pile"
 *
 * With a baseline saved, every later run shows its speed against it and says
 * whether the simulation still ends in exactly the same state: a faster contact
 * search must find the same contacts in the same order, so the state must match
 * to the last bit.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cut } from '../car/Car'
import { Stage } from '../car/Stage'
import { STAGES } from '../car/stages'
import { SoftBody } from '../core/SoftBody'
import { newProfile, World, type Profile } from '../core/World'
import { box, disk, rotated } from '../geom/shapes'

interface Scene {
  name: string
  /** what it is meant to stress */
  about: string
  build: () => { world: World; tick?: () => void }
  /** simulated seconds stepped before measuring, and measured */
  warm: number
  run: number
}

const rnd = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

/** One long strip hung upright over a narrow floor, so it comes down in a heap on itself. */
function strip(segments: number): Scene['build'] {
  return () => {
    const world = new World()
    const length = segments * 0.25
    world.bounds = { minX: -5, maxX: 5, minY: 0, maxY: length + 6 }
    const shape = rotated(box(0, 0, length, 0.5, segments, 1), Math.PI / 2 + 0.04, 0, 0)
    for (let i = 0; i < shape.points.length; i += 2) shape.points[i + 1] += length / 2 + 2
    const body = new SoftBody(shape, { clusterFraction: Math.max(0.02, 3 / segments), clusterOverlap: 0.6 })
    body.alpha = 0.5
    body.beta = 0.5
    world.add(body)
    return { world }
  }
}

/** Small bodies poured into a bin. */
function pile(count: number): Scene['build'] {
  return () => {
    const world = new World()
    const r = rnd(count)
    const perRow = 11, rows = Math.ceil(count / perRow)
    world.bounds = { minX: -6.5, maxX: 6.5, minY: 0, maxY: rows * 1.15 + 4 }
    for (let i = 0; i < count; i++) {
      const x = -5.5 + (i % perRow) * 1.1 + (r() - 0.5) * 0.1, y = 1 + Math.floor(i / perRow) * 1.15
      world.add(new SoftBody(i % 2 ? disk(x, y, 0.45, 10) : box(x, y, 0.8, 0.8, 2, 2)))
    }
    return { world }
  }
}

/** A long hilly road with bodies spread along it. `slab` is the length of each fixed piece; 0 makes it one body. */
function road(length: number, slab: number, count: number): Scene['build'] {
  return () => {
    const world = new World()
    world.bounds = { minX: -2, maxX: length + 2, minY: -4, maxY: 30 }
    const h = (x: number) => 4 + Math.sin(x * 0.11) * 1.8 + Math.sin(x * 0.37) * 0.5
    const piece = slab > 0 ? slab : length
    for (let a = 0; a < length - 1e-6; a += piece) {
      const b = Math.min(length, a + piece)
      const n = Math.round(b - a)
      const pts = [a, 0, b, 0]
      for (let k = n; k >= 0; k--) { const x = a + ((b - a) * k) / n; pts.push(x, h(x)) }
      world.add(new SoftBody(cut(pts, 2.4)).pinAll())
    }
    const gap = (length - 8) / count
    for (let i = 0; i < count; i++) {
      const x = 4 + i * gap
      world.add(new SoftBody(i % 2 ? disk(x, h(x) + 1.4, 0.6, 14) : box(x, h(x) + 1.4, 1.1, 1.1, 3, 3)))
    }
    return { world }
  }
}

/** A real stage of Jellopy, driven flat out, with the game's own sleeping of far-off bodies. */
function jellopy(index: number): Scene['build'] {
  return () => {
    const stage = new Stage(STAGES[index], index + 1)
    return { world: stage.world, tick: () => { stage.update({ gas: 1, tilt: 0, hop: false }, 1 / 60); stage.events.length = 0 } }
  }
}

const SCENES: Scene[] = [
  { name: 'strip 80', about: 'self-collision, one body', build: strip(80), warm: 4, run: 3 },
  { name: 'strip 160', about: 'self-collision, one body', build: strip(160), warm: 5, run: 3 },
  { name: 'strip 320', about: 'self-collision, one body', build: strip(320), warm: 6, run: 3 },
  { name: 'pile 100', about: 'many bodies in contact', build: pile(100), warm: 4, run: 3 },
  { name: 'pile 250', about: 'many bodies in contact', build: pile(250), warm: 5, run: 3 },
  { name: 'pile 500', about: 'many bodies in contact', build: pile(500), warm: 6, run: 3 },
  { name: 'road slabs', about: '400-unit road in 7-unit pieces, 50 bodies', build: road(400, 7, 50), warm: 3, run: 3 },
  { name: 'road one piece', about: 'the same road as a single body', build: road(400, 0, 50), warm: 3, run: 3 },
  { name: 'jellopy 11', about: 'Demolition, as played', build: jellopy(10), warm: 2, run: 6 },
]

const PHASES = ['predict', 'match', 'constraints', 'broad', 'pairs', 'self', 'walls', 'solve', 'check', 'velocity'] as const

interface Result {
  name: string
  bodies: number
  particles: number
  ms: number
  phase: Record<(typeof PHASES)[number] | 'other', number>
  bodyPairs: number
  tests: number
  contacts: number
  selfSkipped: number
  hash: string
}

/** The exact state, as a short string: any difference in any coordinate changes it. */
function hash(world: World): string {
  const bytes = new Uint8Array(world.particles.x.buffer, world.particles.x.byteOffset, world.particles.count * 16)
  let a = 0x811c9dc5, b = 0x1b873593
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 16777619) >>> 0
    b = (Math.imul(b, 31) + bytes[i]) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

function measure(scene: Scene): Result {
  const { world, tick } = scene.build()
  const step = tick ?? (() => world.step(1 / 60))
  for (let i = 0; i < Math.round(scene.warm * 60); i++) step()
  // Best of three stretches: the scene carries on between them, so each is real work, and the fastest is the least disturbed.
  const frames = Math.round((scene.run * 60) / 3)
  let best = Infinity, prof: Profile = newProfile()
  for (let k = 0; k < 3; k++) {
    const p = newProfile()
    world.profile = p
    const t0 = performance.now()
    for (let i = 0; i < frames; i++) step()
    const ms = (performance.now() - t0) / frames
    world.profile = null
    if (ms < best) { best = ms; prof = p }
  }
  const sub = prof.steps * world.params.substeps
  const phase = {} as Result['phase']
  let sum = 0
  for (const k of PHASES) { phase[k] = prof[k] / prof.steps; sum += phase[k] }
  phase.other = Math.max(0, best - sum)
  return {
    name: scene.name, bodies: world.bodies.length, particles: world.particles.count, ms: best, phase,
    bodyPairs: prof.bodyPairs / sub, tests: prof.tests / sub, contacts: prof.found / sub, selfSkipped: prof.selfSkipped / sub, hash: hash(world),
  }
}

// ---------------------------------------------------------------------- run

const args = process.argv.slice(2)
const saving = args.includes('--save')
const filter = args.filter(a => !a.startsWith('--'))
const BASE = 'node_modules/.tmp/bench-baseline.json'
const baseline: Record<string, Result> = existsSync(BASE) ? JSON.parse(readFileSync(BASE, 'utf8')) : {}

const pad = (s: string | number, n: number) => String(s).padStart(n)
const num = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2))
const big = (v: number) => (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toFixed(0))

console.log('ms per frame (8 substeps), and the share of it spent in each phase\n')
console.log(`${'scene'.padEnd(16)}${pad('bodies', 7)}${pad('parts', 7)}${pad('ms', 8)} │${PHASES.map(p => pad(p.slice(0, 6), 7)).join('')}${pad('other', 7)} │${pad('pairs', 7)}${pad('tests', 8)}${pad('contacts', 9)}${pad('selfskip', 9)} │ vs baseline`)
const results: Record<string, Result> = {}
let changed = 0
for (const scene of SCENES) {
  if (filter.length && !filter.some(f => scene.name.includes(f))) continue
  const r = measure(scene)
  results[r.name] = r
  const base = baseline[r.name]
  let versus = ''
  if (base && !saving) {
    const same = base.hash === r.hash
    if (!same) changed++
    versus = `${(base.ms / r.ms).toFixed(2)}× ${same ? 'same state' : 'STATE DIFFERS'}`
  }
  const share = (v: number) => pad(((v / r.ms) * 100).toFixed(0) + '%', 7)
  console.log(`${r.name.padEnd(16)}${pad(r.bodies, 7)}${pad(r.particles, 7)}${pad(num(r.ms), 8)} │${PHASES.map(p => share(r.phase[p])).join('')}${share(r.phase.other)} │${pad(big(r.bodyPairs), 7)}${pad(big(r.tests), 8)}${pad(big(r.contacts), 9)}${pad(r.selfSkipped.toFixed(0), 9)} │ ${versus}`)
}
console.log('\npairs, tests, contacts: per substep. pairs = body pairs searched; tests = particle-edge box comparisons; contacts = contacts generated; selfskip = bodies proven clear of themselves without a search.')
if (saving) {
  mkdirSync('node_modules/.tmp', { recursive: true })
  writeFileSync(BASE, JSON.stringify({ ...baseline, ...results }, null, 1))
  console.log(`baseline saved to ${BASE}`)
} else if (!Object.keys(baseline).length) console.log('no baseline yet: run with --save to keep this one')
else if (changed) console.log(`${changed} scene(s) end in a different state than the baseline`)
