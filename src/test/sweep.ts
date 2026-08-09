;(globalThis as any).__STRESS_MAIN = false
import { SoftBody } from '../core/SoftBody'
import { World, type WorldParams } from '../core/World'
import { biped, box, disk, regular } from '../geom/shapes'
import { inspect, SHAPES } from './stress'

interface Case { name: string; why: string[] }
const fails: Case[] = []
let total = 0

function scene(w: World): SoftBody[] {
  return [
    w.add(new SoftBody(disk(-4.5, 3.0, 1.3, 22))),
    w.add(new SoftBody(biped(0, 4.2, 1.5))),
    w.add(new SoftBody(box(4.2, 3.0, 2.4, 1.6, 5, 4))),
    w.add(new SoftBody(regular(0, 9.0, 1.2, 6, 0.3))),
  ]
}

/** Run a scene, optionally dragging one particle along a path. */
function run(name: string, build: (w: World) => SoftBody[], tune: Partial<WorldParams>, drag: boolean, seconds = 8) {
  total++
  const w = new World()
  Object.assign(w.params, tune)
  const bodies = build(w)
  let clamped = 0, peak = 0
  const steps = Math.round(seconds * 60)
  // grab a particle on the second body (the creature in the default scene)
  const target = bodies[Math.min(1, bodies.length - 1)]
  if (drag) w.grab = { body: target, particle: (target.n * 0.6) | 0, x: 0, y: 6 }
  for (let s = 0; s < steps; s++) {
    if (drag && w.grab) {
      // a fast circular yank, the kind of thing a mouse does
      const t = s / 60
      w.grab.x = Math.cos(t * 4.5) * 6.5
      w.grab.y = 7 + Math.sin(t * 3.7) * 4.5
    }
    w.step(1 / 60)
    clamped += w.stats.clamped
    for (const b of bodies) {
      for (let i = 0; i < b.n; i++) {
        const sp = Math.hypot(b.v[i * 2], b.v[i * 2 + 1])
        if (!Number.isFinite(sp)) { fails.push({ name, why: ['non-finite'] }); return }
        if (sp > peak) peak = sp
      }
    }
  }
  const v = inspect(w, bodies, clamped, peak)
  if (v.bad) fails.push({ name, why: v.why })
}

// ---- 1. parameter grid on the default scene, no dragging
for (const alpha of [0.05, 0.31, 0.6, 1.0]) {
  for (const beta of [0, 0.25, 0.74, 1.0]) {
    for (const areaStiffness of [0, 0.6, 1.0]) {
      run(`grid a=${alpha} b=${beta} area=${areaStiffness}`, scene, { alpha, beta, areaStiffness }, false, 8)
    }
  }
}
// ---- 2. the exact settings from the report, with the drag
run('REPORTED a=0.31 b=0.74 + drag', scene, { alpha: 0.31, beta: 0.74, areaStiffness: 0.6, pressure: 0.9 }, true, 8)

// ---- 3. dragging under a range of stiffness
for (const alpha of [0.05, 0.31, 1.0]) {
  for (const beta of [0, 0.74]) {
    run(`drag a=${alpha} b=${beta}`, scene, { alpha, beta }, true, 8)
  }
}
// ---- 4. each shape alone, dragged hard
for (const [n, make] of Object.entries(SHAPES)) {
  run(`drag solo/${n}`, w => [w.add(new SoftBody(make(0, 5))), w.add(new SoftBody(make(2, 9)))], {}, true, 8)
}
// ---- 5. pressure / restitution / friction / damping extremes
for (const pressure of [0.6, 1.0, 1.6]) run(`pressure ${pressure}`, scene, { pressure, areaStiffness: 1 }, false)
for (const restitution of [0, 0.5, 0.9]) run(`restitution ${restitution}`, scene, { restitution }, false)
for (const friction of [0, 1.5]) run(`friction ${friction}`, scene, { friction }, false)
for (const damping of [0, 2]) run(`damping ${damping}`, scene, { damping }, false)
for (const gravity of [0, 30]) run(`gravity ${gravity}`, scene, { gravity }, false)
// ---- 6. solver settings
for (const substeps of [1, 2, 4, 16]) run(`substeps ${substeps}`, scene, { substeps }, false)
for (const iterations of [1, 4, 8]) run(`iterations ${iterations}`, scene, { iterations }, false)
run('self collision off', scene, { selfCollision: false }, false)
// ---- 7. clusters
for (const cf of [0.1, 0.2, 0.4]) {
  total++
  const w = new World()
  const bodies = scene(w)
  for (const b of bodies) b.rebuildClusters(cf, 0.5)
  let clamped = 0, peak = 0
  for (let s = 0; s < 480; s++) {
    w.step(1 / 60); clamped += w.stats.clamped
    for (const b of bodies) for (let i = 0; i < b.n; i++) peak = Math.max(peak, Math.hypot(b.v[i*2], b.v[i*2+1]))
  }
  const v = inspect(w, bodies, clamped, peak)
  if (v.bad) fails.push({ name: `clusterFraction ${cf}`, why: v.why })
}
// ---- 8. a crowded pile of every shape
run('crowded pile', w => {
  const out: SoftBody[] = []
  const makers = Object.values(SHAPES)
  for (let i = 0; i < 12; i++) out.push(w.add(new SoftBody(makers[i % makers.length](-6 + (i % 5) * 3, 2 + Math.floor(i / 5) * 3.2))))
  return out
}, { gravity: 20 }, false, 10)

console.log(`\n${total - fails.length}/${total} clean`)
if (fails.length) {
  console.log(`\n${fails.length} FAILING:`)
  const grouped = new Map<string, string[]>()
  for (const f of fails) {
    const k = f.why.sort().join(', ')
    if (!grouped.has(k)) grouped.set(k, [])
    grouped.get(k)!.push(f.name)
  }
  for (const [why, names] of grouped) {
    console.log(`\n  [${why}]  ${names.length} case(s)`)
    for (const n of names.slice(0, 8)) console.log(`      ${n}`)
    if (names.length > 8) console.log(`      ... and ${names.length - 8} more`)
  }
}
