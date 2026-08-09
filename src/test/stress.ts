/** Explosion hunter: run many configurations, report every one that misbehaves. */
import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { biped, blob, box, disk, lobed, pebble, regular } from '../geom/shapes'
import { polygonArea } from '../core/AreaConstraint'

export interface Verdict { bad: boolean; why: string[] }

/** Does the outline cross itself? That is the visual signature of a scrambled body. */
export function selfIntersects(x: ArrayLike<number>, outline: ArrayLike<number>): boolean {
  const n = outline.length
  const seg = (i: number) => {
    const a = outline[i] * 2, b = outline[(i + 1) % n] * 2
    return [x[a], x[a + 1], x[b], x[b + 1]]
  }
  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const [p0, p1, p2, p3] = seg(i)
      const [q0, q1, q2, q3] = seg(j)
      const d1 = cross(p2 - p0, p3 - p1, q0 - p0, q1 - p1)
      const d2 = cross(p2 - p0, p3 - p1, q2 - p0, q3 - p1)
      const d3 = cross(q2 - q0, q3 - q1, p0 - q0, p1 - q1)
      const d4 = cross(q2 - q0, q3 - q1, p2 - q0, p3 - q1)
      if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return true
    }
  }
  return false
}

/**
 * An EXPLOSION is the engine losing control: non-finite state, a body launched or
 * escaping the world, a body inverted or collapsed, or the CFL safety net firing
 * repeatedly. A soft body merely folding so that its outline crosses is a
 * different, non-explosive failure — the documented self-collision limit — so it
 * is reported separately rather than lumped in.
 */
export function inspect(world: World, bodies: SoftBody[], clamped: number, peakV: number): Verdict {
  const why: string[] = []
  for (const b of bodies) {
    for (let i = 0; i < b.n * 2; i++) {
      if (!Number.isFinite(b.x[i]) || !Number.isFinite(b.v[i])) { why.push('non-finite'); break }
    }
    if (why.length) break
    const ratio = polygonArea(b.x, b.outline) / b.restArea
    if (ratio < 0) why.push(`inverted (area ${ratio.toFixed(2)}x)`)
    else if (ratio < 0.45) why.push(`collapsed (area ${ratio.toFixed(2)}x)`)
    else if (ratio > 2.2) why.push(`ballooned (area ${ratio.toFixed(2)}x)`)
    if (selfIntersects(b.x, b.outline)) why.push('FOLD: outline self-intersects')
  }
  if (peakV > 500) why.push(`peakV ${peakV.toFixed(0)}`)
  if (clamped > 50) why.push(`clamp storm ${clamped}x`)
  const b = world.bounds
  for (const body of bodies) {
    for (let i = 0; i < body.n; i++) {
      if (body.x[i * 2] < b.minX - 1e-6 || body.x[i * 2] > b.maxX + 1e-6 ||
          body.x[i * 2 + 1] < b.minY - 1e-6 || body.x[i * 2 + 1] > b.maxY + 1e-6) { why.push('escaped'); break }
    }
  }
  return { bad: why.length > 0, why: [...new Set(why)] }
}

export function runScenario(build: (w: World) => SoftBody[], seconds = 10, tune?: (w: World) => void): Verdict {
  const world = new World()
  tune?.(world)
  const bodies = build(world)
  let clamped = 0, peakV = 0
  const steps = Math.round(seconds * 60)
  for (let s = 0; s < steps; s++) {
    world.step(1 / 60)
    clamped += world.stats.clamped
    for (const b of bodies) {
      for (let i = 0; i < b.n; i++) {
        const sp = Math.hypot(b.v[i * 2], b.v[i * 2 + 1])
        if (sp > peakV) peakV = sp
        if (!Number.isFinite(sp)) return { bad: true, why: ['non-finite'] }
      }
    }
  }
  return inspect(world, bodies, clamped, peakV)
}

export const SHAPES: Record<string, (cx: number, cy: number) => ReturnType<typeof disk>> = {
  disk: (x, y) => disk(x, y, 1.2, 20),
  box: (x, y) => box(x, y, 2.2, 1.5, 5, 4),
  regular: (x, y) => regular(x, y, 1.2, 6),
  pebble: (x, y) => pebble(x, y, 1.3, 24),
  blob: (x, y) => blob(x, y, 1.3, 24, 0.26),
  lobed: (x, y) => lobed(x, y, 1.3, 2, 0.36, 28),
  biped: (x, y) => biped(x, y, 1.4),
}

if ((globalThis as any).__STRESS_MAIN !== false) {
  const fails: string[] = []
  let total = 0

  // 1. each shape alone, dropped from height
  for (const [name, make] of Object.entries(SHAPES)) {
    total++
    const v = runScenario(w => [w.add(new SoftBody(make(0, 9)))], 10)
    if (v.bad) fails.push(`solo/${name}: ${v.why.join(', ')}`)
  }

  // 2. the actual default demo scene
  total++
  {
    const v = runScenario(w => [
      w.add(new SoftBody(disk(-4.5, 3.0, 1.3, 22))),
      w.add(new SoftBody(biped(0, 4.2, 1.5))),
      w.add(new SoftBody(box(4.2, 3.0, 2.4, 1.6, 5, 4))),
      w.add(new SoftBody(regular(0, 9.0, 1.2, 6, 0.3))),
    ], 15)
    if (v.bad) fails.push(`default demo scene: ${v.why.join(', ')}`)
  }

  // 3. every shape stacked on every other shape
  for (const [an, am] of Object.entries(SHAPES)) {
    for (const [bn, bm] of Object.entries(SHAPES)) {
      total++
      const v = runScenario(w => [w.add(new SoftBody(am(0, 3))), w.add(new SoftBody(bm(0.4, 8)))], 10)
      if (v.bad) fails.push(`stack/${an}+${bn}: ${v.why.join(', ')}`)
    }
  }

  console.log(`\n${total - fails.length}/${total} scenarios clean`)
  if (fails.length) {
    console.log(`\n${fails.length} FAILING:`)
    for (const f of fails) console.log('  ✗ ' + f)
  }
}
