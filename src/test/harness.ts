/**
 * Headless checks for the solver. Run with `npm run test`.
 * These assert the physical invariants the design depends on — stability, shape
 * recovery, area preservation, non-penetration — not exact numbers.
 */
import { polygonArea } from '../core/AreaConstraint'
import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { biped, blob, box, disk, lobed, lobedConcaveThreshold, pebble, regular } from '../geom/shapes'
import { earClip, signedArea } from '../geom/triangulate'
import { pointInTriangle, triTriSAT } from '../collision/NarrowPhase'
import { BroadPhase } from '../collision/BroadPhase'
import { DistanceKind } from '../core/constraints/DistanceSet'
import { AngleKind, AngleSet } from '../core/constraints/AngleSet'
import { ParticlePool } from '../core/ParticlePool'
import { lattice, strand } from '../geom/shapes'
import { rope, truss } from '../scenes'
import { armScene, bridgeScene, pulleyScene, ropeScene, stackScene, towerScene } from '../scenes'
import { clampStretch, makeCluster, matchCluster, MAX_GOAL_STRETCH } from '../core/ShapeMatcher'

let failures = 0
let checks = 0

function ok(name: string, condition: boolean, detail = ''): void {
  checks++
  if (condition) {
    console.log(`  ✓ ${name}`)
  } else {
    failures++
    console.log(`  ✗ ${name}${detail ? `  — ${detail}` : ''}`)
  }
}

function close(name: string, got: number, want: number, tol: number): void {
  ok(name, Math.abs(got - want) <= tol, `got ${got.toFixed(4)}, want ${want.toFixed(4)} ±${tol}`)
}

function section(title: string): void {
  console.log(`\n${title}`)
}

function finite(b: SoftBody): boolean {
  for (let i = 0; i < b.n * 2; i++) if (!Number.isFinite(b.x[i]) || !Number.isFinite(b.v[i])) return false
  return true
}

function run(world: World, seconds: number, dt = 1 / 60): void {
  const steps = Math.round(seconds / dt)
  for (let i = 0; i < steps; i++) world.step(dt)
}

// ---------------------------------------------------------------- geometry

section('triangulation')
{
  for (const [name, shape] of [
    ['disk', disk(0, 0, 1, 20)],
    ['box', box(0, 0, 2, 1, 4, 3)],
    ['pentagon', regular(0, 0, 1, 5)],
    ['blob', blob(0, 0, 1, 24, 0.3)],
  ] as const) {
    const triCount = shape.tris.length / 3
    let area = 0
    for (let t = 0; t < shape.tris.length; t += 3) {
      area += Math.abs(signedArea(shape.points, [shape.tris[t], shape.tris[t + 1], shape.tris[t + 2]]))
    }
    const outlineArea = Math.abs(signedArea(shape.points, shape.outline))
    ok(`${name}: non-empty triangulation`, triCount > 0)
    close(`${name}: triangles cover the outline`, area, outlineArea, outlineArea * 1e-6)
  }

  // Ear clipping on a deliberately concave polygon (an L shape).
  const L = [0, 0, 3, 0, 3, 1, 1, 1, 1, 3, 0, 3]
  const tris = earClip(L, [0, 1, 2, 3, 4, 5])
  let lArea = 0
  for (let t = 0; t < tris.length; t += 3) {
    lArea += Math.abs(signedArea(L, [tris[t], tris[t + 1], tris[t + 2]]))
  }
  ok('concave L: 4 triangles from 6 vertices', tris.length / 3 === 4, `got ${tris.length / 3}`)
  close('concave L: area preserved', lArea, 5, 1e-9)
}

section('convexity')
{
  /** A polygon is convex when every consecutive turn has the same sign. */
  function isConvex(points: ArrayLike<number>, outline: ArrayLike<number>): boolean {
    const n = outline.length
    let sign = 0
    for (let i = 0; i < n; i++) {
      const a = outline[i] * 2
      const b = outline[(i + 1) % n] * 2
      const c = outline[(i + 2) % n] * 2
      const cross =
        (points[b] - points[a]) * (points[c + 1] - points[b + 1]) -
        (points[b + 1] - points[a + 1]) * (points[c] - points[b])
      if (Math.abs(cross) < 1e-12) continue // collinear run, no information
      const s = cross > 0 ? 1 : -1
      if (sign === 0) sign = s
      else if (s !== sign) return false
    }
    return true
  }

  // Sweep the whole parameter space, including past the clamp, because the claim
  // is that the shape is convex by construction rather than at tuned values.
  let worst = ''
  let convexCount = 0
  let total = 0
  for (const taper of [0, 0.1, 0.28, 0.5, 0.9, 2]) {
    for (const squash of [0.4, 0.7, 0.86, 1]) {
      for (const rot of [0, 0.55, 2.4]) {
        for (const segs of [8, 13, 24, 40]) {
          total++
          const p = pebble(0, 0, 1.4, segs, taper, squash, rot)
          if (isConvex(p.points, p.outline)) convexCount++
          else if (!worst) worst = `taper ${taper} squash ${squash} rot ${rot} segs ${segs}`
        }
      }
    }
  }
  ok(`pebble is convex across all ${total} parameter combinations`, convexCount === total, worst)

  // The hub must stay inside, or the fan triangulation is invalid.
  {
    const p = pebble(0, 0, 1.4, 24, 0.5, 0.5, 1.0)
    let area = 0
    for (let t = 0; t < p.tris.length; t += 3) {
      area += signedArea(p.points, [p.tris[t], p.tris[t + 1], p.tris[t + 2]])
    }
    close('pebble: the hub fan covers exactly the outline', Math.abs(area), Math.abs(signedArea(p.points, p.outline)), 1e-9)
  }

  ok('disk is convex', isConvex(disk(0, 0, 1, 20).points, disk(0, 0, 1, 20).outline))
  ok('regular polygon is convex', isConvex(regular(0, 0, 1, 7).points, regular(0, 0, 1, 7).outline))
  ok('box is convex', isConvex(box(0, 0, 2, 1, 4, 3).points, box(0, 0, 2, 1, 4, 3).outline))

  // blob is deliberately NOT convex — it is the shape that exercises the
  // concave-body collision path, which is the reason collision works on
  // triangles rather than whole polygons.
  const lumpy = blob(0, 0, 1.4, 24, 0.26)
  ok('blob is concave, on purpose', !isConvex(lumpy.points, lumpy.outline))

  // `lobed` states exactly where it stops being convex, so test the prediction
  // rather than a hand-picked value.
  for (const lobes of [2, 3, 4]) {
    const t = lobedConcaveThreshold(lobes)
    const below = lobed(0, 0, 1.4, lobes, t * 0.5, 64)
    const above = lobed(0, 0, 1.4, lobes, t * 2.0, 64)
    ok(`lobed(${lobes}): convex below the predicted threshold ${t.toFixed(3)}`, isConvex(below.points, below.outline))
    ok(`lobed(${lobes}): concave above it`, !isConvex(above.points, above.outline))
  }

  // The biped is the one hand-authored outline, and the only truly reflex shape:
  // the notch between its legs means no single interior point sees the whole
  // boundary, so it must go through ear clipping rather than a hub fan.
  {
    const c = biped(0, 0, 1.5)
    ok('biped is concave', !isConvex(c.points, c.outline))
    ok('biped outline is wound counter-clockwise', signedArea(c.points, c.outline) > 0)
    let tri = 0
    for (let t = 0; t < c.tris.length; t += 3) {
      tri += Math.abs(signedArea(c.points, [c.tris[t], c.tris[t + 1], c.tris[t + 2]]))
    }
    // Equal areas prove the polygon is simple and the triangles stay inside it —
    // a fan from a hub would spill across the notch and overshoot here.
    close('biped: ear clipping covers exactly the outline, no spill', tri, Math.abs(signedArea(c.points, c.outline)), 1e-9)

    const world = new World()
    const body = world.add(new SoftBody(biped(0, 4.2, 1.5)))
    run(world, 8.0)
    ok('biped settles and stays finite', finite(body))
    const kept = Math.abs(polygonArea(body.x, body.outline)) / body.restArea
    ok('biped keeps its area while standing', kept > 0.9 && kept < 1.1, `${(kept * 100).toFixed(1)}%`)
  }

  // A clockwise outline must be normalised, or the area constraint compares a
  // negative area against a positive rest area and tries to invert the body.
  {
    const src = disk(0, 0, 1, 16)
    const reversed = { points: src.points, outline: [...src.outline].reverse(), tris: src.tris }
    const body = new World().add(new SoftBody(reversed))
    ok('a clockwise outline is normalised on construction', signedArea(body.rest, body.outline) > 0)
    close('… and its rest area matches the original', body.restArea, Math.abs(signedArea(src.points, src.outline)), 1e-9)
  }
}

// ------------------------------------------------------------ shape matching

section('shape matching')
{
  const shape = regular(0, 0, 1, 8)
  const n = shape.points.length / 2
  const mass = new Float64Array(n).fill(1)
  const rest = Float64Array.from(shape.points)
  const cluster = makeCluster(Array.from({ length: n }, (_, i) => i), rest, mass)

  // A rigidly transformed configuration must be matched exactly: the goal should
  // land back on the input, meaning zero restoring force.
  const angle = 0.7
  const ca = Math.cos(angle), sa = Math.sin(angle)
  const x = new Float64Array(n * 2)
  for (let i = 0; i < n; i++) {
    x[i * 2] = ca * rest[i * 2] - sa * rest[i * 2 + 1] + 3
    x[i * 2 + 1] = sa * rest[i * 2] + ca * rest[i * 2 + 1] - 2
  }
  const goal = new Float64Array(n * 2)
  const goalW = new Float64Array(n)
  matchCluster(cluster, x, mass, 0, goal, goalW)
  let maxErr = 0
  for (let i = 0; i < n; i++) {
    maxErr = Math.max(maxErr, Math.abs(goal[i * 2] / goalW[i] - x[i * 2]), Math.abs(goal[i * 2 + 1] / goalW[i] - x[i * 2 + 1]))
  }
  ok('rigid motion is matched exactly (goal === current)', maxErr < 1e-9, `max err ${maxErr}`)

  // A uniformly scaled configuration: the rigid goal keeps the REST size, so the
  // goal must be the rest shape rotated into place, not the scaled one.
  const s = 1.5
  for (let i = 0; i < n; i++) {
    x[i * 2] = rest[i * 2] * s
    x[i * 2 + 1] = rest[i * 2 + 1] * s
  }
  goal.fill(0); goalW.fill(0)
  matchCluster(cluster, x, mass, 0, goal, goalW)
  let goalR = 0
  for (let i = 0; i < n; i++) goalR += Math.hypot(goal[i * 2] / goalW[i], goal[i * 2 + 1] / goalW[i]) / n
  close('rigid goal restores rest scale under uniform stretch', goalR, 1, 1e-9)

  // With beta = 1 the linear goal is area-normalised, so it also cannot inflate.
  goal.fill(0); goalW.fill(0)
  matchCluster(cluster, x, mass, 1, goal, goalW)
  let goalR2 = 0
  for (let i = 0; i < n; i++) goalR2 += Math.hypot(goal[i * 2] / goalW[i], goal[i * 2 + 1] / goalW[i]) / n
  close('linear goal is area-normalised', goalR2, 1, 1e-9)
}

// ---------------------------------------------------------------- narrow phase

section('narrow phase')
{
  const mtv = { nx: 0, ny: 0, depth: 0 }
  const A = Float64Array.from([0, 0, 2, 0, 1, 2])
  const far = Float64Array.from([10, 10, 12, 10, 11, 12])
  ok('separated triangles report no overlap', !triTriSAT(A, far, mtv))

  // B overlaps A from the right; the MTV must point from A toward B.
  const B = Float64Array.from([1.2, 0.2, 3.2, 0.2, 2.2, 2.2])
  ok('overlapping triangles are detected', triTriSAT(A, B, mtv))
  ok('MTV points from A toward B', mtv.nx > 0, `n = (${mtv.nx.toFixed(2)}, ${mtv.ny.toFixed(2)})`)
  ok('MTV depth is positive', mtv.depth > 0, `${mtv.depth}`)

  // A vertex just inside the bottom edge of a CCW triangle must be pushed DOWN,
  // out of the triangle. A sign error here would pull bodies together instead.
  for (const [name, tri] of [
    ['CCW', [0, 0, 4, 0, 2, 3]],
    ['CW (inverted)', [0, 0, 2, 3, 4, 0]],
  ] as const) {
    const hit = pointInTriangle(2, 0.1, tri[0], tri[1], tri[2], tri[3], tri[4], tri[5])
    ok(`${name} triangle: interior point is detected`, hit.hit)
    close(`${name} triangle: depth is the distance to the nearest edge`, hit.depth, 0.1, 1e-9)
    ok(`${name} triangle: normal points out of the triangle`, hit.ny < -0.99, `n = (${hit.nx.toFixed(2)}, ${hit.ny.toFixed(2)})`)
    // The anchor lies on the bottom edge, so its weights must sum to 1 with none on the apex.
    const sum = hit.w0 + hit.w1 + hit.w2
    close(`${name} triangle: barycentric weights sum to 1`, sum, 1, 1e-9)
  }

  const miss = pointInTriangle(10, 10, 0, 0, 4, 0, 2, 3)
  ok('exterior point is rejected', !miss.hit)
}

// ------------------------------------------------------------------ dynamics

section('free fall and rest recovery')
{
  const world = new World()
  world.params.gravity = 10
  world.params.damping = 0
  world.params.alpha = 0.9
  world.params.areaStiffness = 0
  world.bounds = { minX: -50, maxX: 50, minY: -1000, maxY: 1000 }
  const body = world.add(new SoftBody(disk(0, 0, 1, 16)))

  run(world, 1.0)
  const com = { x: 0, y: 0 }
  body.centreOfMass(com)
  // Semi-implicit Euler drops by ½g t² + ½ g h t of extra per-substep drift.
  close('free fall reaches ≈ ½gt²', com.y, -5, 0.15)
  ok('free fall stays finite', finite(body))

  // Deform hard, then let it recover with no gravity.
  world.params.gravity = 0
  for (let i = 0; i < body.n; i++) body.x[i * 2] *= 2.5
  body.v.fill(0)
  run(world, 3.0)
  let radius = 0
  body.centreOfMass(com)
  for (let i = 0; i < body.n; i++) {
    radius += Math.hypot(body.x[i * 2] - com.x, body.x[i * 2 + 1] - com.y) / body.n
  }
  // The hub particle sits at the centre, so the mean radius is below 1 by design.
  const restRadius = (16 * 1 + 0) / 17
  close('body returns to its rest shape after a 2.5× stretch', radius, restRadius, 0.02)
}

section('stability under extreme settings')
{
  for (const alpha of [0.02, 0.5, 1.0]) {
    for (const beta of [0, 1]) {
      const world = new World()
      world.params.alpha = alpha
      world.params.beta = beta
      world.params.gravity = 25
      const bodies = [
        world.add(new SoftBody(disk(-2, 3, 1.2, 18))),
        world.add(new SoftBody(blob(0, 6, 1.4, 24, 0.3))),
        world.add(new SoftBody(box(2, 9, 2.2, 1.5, 5, 4))),
      ]
      run(world, 4.0)
      const stable = bodies.every(finite)
      ok(`α=${alpha} β=${beta}: no NaN / blow-up over 4 s`, stable)
    }
  }
}

section('area preservation')
{
  const world = new World()
  world.params.gravity = 20
  world.params.alpha = 0.15 // very soft — shape matching alone would let it flatten
  world.params.areaStiffness = 1
  const body = world.add(new SoftBody(disk(0, 3, 1.2, 20)))
  run(world, 4.0)
  const area = Math.abs(polygonArea(body.x, body.outline))
  const ratio = area / body.restArea
  ok('soft body under load keeps ≥ 92% of its area', ratio > 0.92, `ratio ${ratio.toFixed(3)}`)
  ok('… and does not inflate past 108%', ratio < 1.08, `ratio ${ratio.toFixed(3)}`)

  world.params.areaStiffness = 0
  world.params.pressure = 1
  const soft = new World()
  soft.params.gravity = 20
  soft.params.alpha = 0.15
  soft.params.areaStiffness = 0
  const b2 = soft.add(new SoftBody(disk(0, 3, 1.2, 20)))
  run(soft, 4.0)
  const ratio2 = Math.abs(polygonArea(b2.x, b2.outline)) / b2.restArea
  ok('the constraint is what keeps the area (off ⇒ measurably lower)', ratio2 < ratio, `off ${ratio2.toFixed(3)} vs on ${ratio.toFixed(3)}`)
}

section('containment and non-penetration')
{
  const world = new World()
  world.params.gravity = 20
  world.params.restitution = 0.3
  const bodies = [
    world.add(new SoftBody(disk(-3, 4, 1.1, 18))),
    world.add(new SoftBody(disk(-3, 7, 1.1, 18))),
    world.add(new SoftBody(blob(3, 5, 1.3, 22, 0.25))),
    world.add(new SoftBody(box(0, 10, 2.4, 1.4, 5, 4))),
  ]
  run(world, 6.0)

  const b = world.bounds
  let worst = 0
  for (const body of bodies) {
    for (let i = 0; i < body.n; i++) {
      worst = Math.max(
        worst,
        b.minX - body.x[i * 2], body.x[i * 2] - b.maxX,
        b.minY - body.x[i * 2 + 1], body.x[i * 2 + 1] - b.maxY,
      )
    }
  }
  ok('every particle stays inside the walls', worst < 0.02, `worst escape ${worst.toFixed(4)}`)
  ok('stack stays finite', bodies.every(finite))

  // Bodies must not have merged: check pairwise centre distance against radii.
  const c1 = { x: 0, y: 0 }, c2 = { x: 0, y: 0 }
  bodies[0].centreOfMass(c1)
  bodies[1].centreOfMass(c2)
  const d = Math.hypot(c1.x - c2.x, c1.y - c2.y)
  ok('two stacked disks did not pass through each other', d > 1.4, `centre distance ${d.toFixed(3)}`)
}

section('containment under a large mass ratio')
{
  // A heavy body resting on a very soft one is the classic PBD failure case: one
  // solver pass leaves a large residual and particles used to be squeezed clean
  // out through the walls. Containment must hold regardless.
  for (const density of [1, 6, 20]) {
    const world = new World()
    world.params.alpha = 0.12
    world.params.gravity = 25
    const bodies = [
      world.add(new SoftBody(blob(0, 2, 1.6, 28, 0.28))),
      world.add(new SoftBody(box(0, 5, 3, 1.5, 6, 4), { density })),
      world.add(new SoftBody(box(0, 8, 3, 1.5, 6, 4), { density })),
    ]
    run(world, 8.0)
    const b = world.bounds
    let escape = -Infinity
    for (const body of bodies) {
      for (let i = 0; i < body.n; i++) {
        escape = Math.max(
          escape,
          b.minX - body.x[i * 2], body.x[i * 2] - b.maxX,
          b.minY - body.x[i * 2 + 1], body.x[i * 2 + 1] - b.maxY,
        )
      }
    }
    ok(`density ratio ${density}:1 — nothing escapes the world`, escape <= 1e-9, `escape ${escape.toFixed(4)}`)
    ok(`density ratio ${density}:1 — stays finite`, bodies.every(finite))
  }
}

section('broad phase robustness')
{
  // A single wildly stretched AABB must not be allowed to insert itself into
  // millions of hash cells. It should still be paired correctly.
  const bp = new BroadPhase(0.1)
  const aabb = Float64Array.from([
    -5000, -5000, 5000, 5000, // item 0: absurdly large
    0, 0, 0.2, 0.2,           // item 1: overlaps item 0
    900, 900, 900.2, 900.2,   // item 2: overlaps item 0 only
  ])
  const t0 = performance.now()
  bp.build(3, aabb, () => true)
  const ms = performance.now() - t0
  ok('an oversized AABB does not blow up the hash', ms < 500, `${ms.toFixed(1)} ms`)
  const found = new Set<string>()
  for (let i = 0; i < bp.pairs.length; i += 2) found.add(`${bp.pairs[i]}-${bp.pairs[i + 1]}`)
  ok('the oversized item is still paired with both overlapping items', found.has('0-1') && found.has('0-2'), [...found].join(' '))

  // A non-finite AABB must be skipped rather than hashed into NaN cells.
  const bad = Float64Array.from([NaN, NaN, NaN, NaN, 0, 0, 1, 1])
  bp.build(2, bad, () => true)
  ok('a non-finite AABB is skipped without throwing', true)
}

section('resting energy')
{
  const world = new World()
  world.params.gravity = 15
  world.params.restitution = 0
  const body = world.add(new SoftBody(disk(0, 3, 1.2, 20)))
  run(world, 8.0)
  let speed = 0
  for (let i = 0; i < body.n; i++) speed = Math.max(speed, Math.hypot(body.v[i * 2], body.v[i * 2 + 1]))
  ok('a settled body comes to rest (max |v| < 0.35)', speed < 0.35, `max |v| ${speed.toFixed(4)}`)
}

section('clusters')
{
  /**
   * How far the body has departed from ANY rigid placement of its rest shape:
   * fit one global rotation+translation and measure the leftover RMS error.
   * Zero means the body only translated and rotated; large means it truly bent.
   *
   * This is the honest way to test bending. Sag of a cantilever tip is not — a
   * globally matched body swings about the pin like a pendulum and moves just as
   * far, without deforming at all.
   */
  function rigidResidual(b: SoftBody): number {
    const one = makeCluster(Array.from({ length: b.n }, (_, i) => i), b.rest, b.mass)
    const goal = new Float64Array(b.n * 2)
    const goalW = new Float64Array(b.n)
    matchCluster(one, b.x, b.mass, 0, goal, goalW)
    let sum = 0
    for (let i = 0; i < b.n; i++) {
      sum += (goal[i * 2] / goalW[i] - b.x[i * 2]) ** 2 + (goal[i * 2 + 1] / goalW[i] - b.x[i * 2 + 1]) ** 2
    }
    return Math.sqrt(sum / b.n)
  }

  /** Cantilever: pin the left end, let gravity work on the free end. */
  function cantileverBend(clusterFraction: number): number {
    const world = new World()
    world.params.gravity = 12
    world.params.alpha = 1
    world.params.damping = 0.5
    world.bounds = { minX: -30, maxX: 30, minY: -30, maxY: 30 }
    const beam = new SoftBody(box(0, 8, 8, 1.0, 16, 2), { clusterFraction, clusterOverlap: 0.5 })
    world.add(beam)
    for (let i = 0; i < beam.n; i++) if (beam.x[i * 2] < -3.6) beam.setPinned(i, true)
    run(world, 3.0)
    ok(`clusters ${clusterFraction || 'global'}: beam stays finite`, finite(beam))
    return rigidResidual(beam)
  }

  const beam = new SoftBody(box(0, 8, 8, 1.0, 16, 2), { clusterFraction: 0.15 })
  ok('local clusters were built', beam.clusters.length > 1, `${beam.clusters.length} clusters`)
  {
    // Every particle must belong to at least one cluster, or it would be free.
    const seen = new Set<number>()
    for (const c of beam.clusters) for (const i of c.idx) seen.add(i)
    ok('every particle is covered by some cluster', seen.size === beam.n, `${seen.size}/${beam.n}`)
  }
  ok('global mode builds exactly one cluster', new SoftBody(box(0, 8, 8, 1, 16, 2)).clusters.length === 1)

  const globalBend = cantileverBend(0)
  const clusteredBend = cantileverBend(0.15)
  console.log(`  · non-rigid deformation: global ${globalBend.toFixed(4)}, clustered ${clusteredBend.toFixed(4)}`)
  ok('a globally matched cantilever stays essentially rigid', globalBend < 0.02, `residual ${globalBend.toFixed(4)}`)
  ok('clusters let the cantilever actually bend', clusteredBend > globalBend * 5, `${clusteredBend.toFixed(4)} vs ${globalBend.toFixed(4)}`)
}

section('self collision')
{
  /**
   * Drive the pinned ends of a thin beam together until it has to fold back over
   * itself. This is a deliberately violent case — a strip crushed to a fraction of
   * its length — so it is a test of robustness, not of fidelity.
   */
  function foldBeam(selfCollision: boolean) {
    const world = new World()
    world.params.selfCollision = selfCollision
    world.params.gravity = 12
    world.params.alpha = 0.5
    const beam = new SoftBody(box(0, 6, 10, 0.5, 30, 1), { clusterFraction: 0.08 })
    world.add(beam)

    const ends: number[] = []
    for (let i = 0; i < beam.n; i++) if (Math.abs(beam.x[i * 2]) > 4.6) ends.push(i)
    for (const i of ends) beam.setPinned(i, true)

    let selfContacts = 0
    let escape = -Infinity
    const b = world.bounds
    for (let s = 0; s < 300; s++) {
      const t = Math.min(1, s / 120)
      for (const i of ends) beam.x[i * 2] = Math.sign(beam.x[i * 2] || 1) * (5 - 4.4 * t)
      world.step(1 / 60)
      const list = world.contacts
      for (let c = 0; c < world.contactTotal; c++) {
        if (list[c].bj >= 0 && list[c].bi === list[c].bj) selfContacts++
      }
      for (let i = 0; i < beam.n; i++) {
        escape = Math.max(
          escape,
          b.minX - beam.x[i * 2], beam.x[i * 2] - b.maxX,
          b.minY - beam.x[i * 2 + 1], beam.x[i * 2 + 1] - b.maxY,
        )
      }
    }
    return { selfContacts, escape, body: beam }
  }

  const on = foldBeam(true)
  const off = foldBeam(false)
  console.log(`  \u00b7 self contacts: on ${on.selfContacts}, off ${off.selfContacts}`)
  ok('a folded beam generates self contacts', on.selfContacts > 0, `${on.selfContacts}`)
  ok('disabling self collision suppresses them entirely', off.selfContacts === 0, `${off.selfContacts}`)
  ok('self collision stays finite under a violent fold', finite(on.body))
  ok('a violent fold never leaves the world', on.escape <= 1e-9, `escape ${on.escape.toFixed(4)}`)
}

section('mouse grab')
{
  const world = new World()
  world.params.gravity = 0
  const body = world.add(new SoftBody(disk(0, 5, 1, 16)))
  world.grab = { body, particle: 1, x: 4, y: 8 }
  run(world, 1.5)
  const d = Math.hypot(body.x[1 * 2] - 4, body.x[1 * 2 + 1] - 8)
  ok('a grabbed particle tracks the cursor', d < 0.1, `distance ${d.toFixed(3)}`)
  ok('the rest of the body follows it', finite(body))
  const com = { x: 0, y: 0 }
  body.centreOfMass(com)
  ok('the whole body is dragged along', com.x > 2 && com.y > 6, `com (${com.x.toFixed(2)}, ${com.y.toFixed(2)})`)
}

section('particle pool')
{
  const world = new World()
  const a = world.add(new SoftBody(disk(-2, 5, 1, 12)))
  const b = world.add(new SoftBody(disk(2, 5, 1, 12)))

  ok('bodies get disjoint ranges', a.base + a.n <= b.base || b.base + b.n <= a.base,
     `a[${a.base},${a.base + a.n}) b[${b.base},${b.base + b.n})`)
  ok('pool holds every particle', world.particles.count === a.n + b.n)

  // The body view must alias pool memory, not copy it.
  b.x[4] = 123.5
  ok('body views alias the pool', world.particles.x[b.particle(2) * 2] === 123.5)
  world.particles.x[b.particle(2) * 2] = 7.25
  ok('… and the aliasing works both ways', b.x[4] === 7.25)

  // Adding many bodies forces the pool to grow and reallocate.
  const before = world.particles.version
  for (let i = 0; i < 40; i++) world.add(new SoftBody(disk(0, 5, 0.5, 12)))
  ok('the pool reallocated during growth', world.particles.version > before)
  a.x[0] = -99
  ok('views survive a reallocation', world.particles.x[a.particle(0) * 2] === -99)
}

section('distance constraint')
{
  // Momentum: the two gradients are equal and opposite, so a constraint acting
  // on two free bodies must not move their combined centre of mass — and neither
  // must shape matching or the area constraint. The whole position solve is
  // exactly conservative, so this should hold to machine precision.
  //
  // The one exception is the CFL speed clamp, which is not momentum conserving by
  // design. `stats.clamped` is asserted to be zero so this test proves the solver
  // is conservative rather than merely that this scenario stayed gentle.
  {
    const world = new World()
    world.params.gravity = 0
    world.params.damping = 0
    world.bounds = { minX: -50, maxX: 50, minY: -50, maxY: 50 }
    const a = world.add(new SoftBody(disk(-3, 5, 1, 16)))
    const b = world.add(new SoftBody(disk(3, 5, 1, 16)))
    world.addDistance(a, 1, b, 1, { rest: 5 })

    const com = () => {
      let mx = 0, my = 0, m = 0
      for (const body of [a, b]) {
        for (let i = 0; i < body.n; i++) {
          mx += body.x[i * 2] * body.mass[i]
          my += body.x[i * 2 + 1] * body.mass[i]
          m += body.mass[i]
        }
      }
      return { x: mx / m, y: my / m }
    }
    const gap = () => Math.hypot(a.x[1 * 2] - b.x[1 * 2], a.x[1 * 2 + 1] - b.x[1 * 2 + 1])

    const before = com()
    const gap0 = gap()
    let clamped = 0
    for (let s = 0; s < 120; s++) { world.step(1 / 60); clamped += world.stats.clamped }
    const after = com()
    const drift = Math.hypot(after.x - before.x, after.y - before.y)

    ok('the speed clamp never engaged (conservative regime)', clamped === 0, `${clamped} clamp events`)
    ok('the position solve conserves the centre of mass', drift < 1e-9, `drift ${drift.toExponential(2)}`)
    ok('the constraint pulled the bodies together', gap() < gap0 - 0.3, `${gap0.toFixed(2)} → ${gap().toFixed(2)}`)
    close('… and settled at the rest length', gap(), 5, 0.1)
  }

  // The clamp is a safety net, not part of normal operation: it must not fire in
  // an ordinary scene, or momentum would be quietly leaking all the time.
  {
    const world = new World()
    world.params.gravity = 12
    const bodies = [
      world.add(new SoftBody(disk(-4.5, 3.0, 1.3, 22))),
      world.add(new SoftBody(blob(0, 4.0, 1.5, 26, 0.24, 1.1))),
      world.add(new SoftBody(box(4.2, 3.0, 2.4, 1.6, 5, 4))),
    ]
    let clamped = 0
    for (let s = 0; s < 600; s++) { world.step(1 / 60); clamped += world.stats.clamped }
    ok('the speed clamp stays dormant in an ordinary scene', clamped === 0, `${clamped} clamp events`)
    ok('… while the scene runs normally', bodies.every(finite))
  }

  // A rigid joint holds its rest length under load.
  {
    const world = new World()
    world.params.gravity = 15
    const top = world.add(new SoftBody(disk(0, 11, 0.9, 16)))
    const hang = world.add(new SoftBody(disk(0, 8, 0.9, 16)))
    for (let i = 0; i < top.n; i++) if (top.x[i * 2 + 1] > 11.5) top.setPinned(i, true)
    const id = world.addDistance(top, 1, hang, 1, { rest: 2.5, compliance: 0 })
    void id
    run(world, 4.0)
    const d = Math.hypot(
      top.x[1 * 2] - hang.x[1 * 2],
      top.x[1 * 2 + 1] - hang.x[1 * 2 + 1],
    )
    close('a rigid joint holds its rest length under gravity', d, 2.5, 0.05)
  }

  // Compliance is a material constant: the SAME value must behave the same at
  // different solver settings. This is the whole reason for using XPBD rather
  // than a raw stiffness factor.
  {
    function hangStretch(substeps: number, compliance: number): number {
      const world = new World()
      world.params.gravity = 15
      world.params.substeps = substeps
      const anchor = world.add(new SoftBody(disk(0, 12, 0.7, 14)))
      const load = world.add(new SoftBody(disk(0, 9, 1.1, 16), { density: 3 }))
      for (let i = 0; i < anchor.n; i++) anchor.setPinned(i, true)
      world.addDistance(anchor, 1, load, 1, { rest: 2.0, compliance })
      run(world, 6.0)
      return Math.hypot(
        anchor.x[1 * 2] - load.x[1 * 2],
        anchor.x[1 * 2 + 1] - load.x[1 * 2 + 1],
      ) - 2.0
    }

    const soft4 = hangStretch(4, 0.02)
    const soft16 = hangStretch(16, 0.02)
    const stiff = hangStretch(8, 0.001)
    console.log(`  \u00b7 stretch: compliance 0.02 @4 substeps ${soft4.toFixed(4)}, @16 ${soft16.toFixed(4)}; compliance 0.001 ${stiff.toFixed(4)}`)
    ok('compliance is independent of substep count', Math.abs(soft4 - soft16) < 0.1 * Math.abs(soft4) + 0.01,
       `${soft4.toFixed(4)} vs ${soft16.toFixed(4)}`)
    ok('lower compliance stretches less', stiff < soft4, `${stiff.toFixed(4)} vs ${soft4.toFixed(4)}`)
  }

  // Inequality kinds act in one direction only.
  {
    const world = new World()
    world.params.gravity = 0
    world.params.damping = 0
    world.bounds = { minX: -50, maxX: 50, minY: -50, maxY: 50 }
    const a = world.add(new SoftBody(disk(-2, 5, 0.8, 14)))
    const b = world.add(new SoftBody(disk(2, 5, 0.8, 14)))
    const gap = () => Math.hypot(a.x[1 * 2] - b.x[1 * 2], a.x[1 * 2 + 1] - b.x[1 * 2 + 1])

    // Max with a rest far longer than the gap: the "rope" is slack, nothing happens.
    world.addDistance(a, 1, b, 1, { rest: 20, kind: DistanceKind.Max })
    const before = gap()
    run(world, 1.5)
    close('a slack max-distance constraint does nothing', gap(), before, 1e-6)
  }

  {
    const world = new World()
    world.params.gravity = 0
    world.params.damping = 0
    world.bounds = { minX: -50, maxX: 50, minY: -50, maxY: 50 }
    const a = world.add(new SoftBody(disk(-6, 5, 0.8, 14)))
    const b = world.add(new SoftBody(disk(6, 5, 0.8, 14)))
    const gap = () => Math.hypot(a.x[1 * 2] - b.x[1 * 2], a.x[1 * 2 + 1] - b.x[1 * 2 + 1])
    const before = gap()
    world.addDistance(a, 1, b, 1, { rest: 4, kind: DistanceKind.Max })
    let maxGapSeen = 0
    for (let s = 0; s < 180; s++) {
      world.step(1 / 60)
      if (s > 30) maxGapSeen = Math.max(maxGapSeen, gap())
    }
    ok('a taut max-distance constraint reels them in', gap() < before - 1, `${before.toFixed(2)} → ${gap().toFixed(2)}`)
    // The contract of a MAX constraint is an upper bound, not a resting length:
    // once inside the limit it goes slack, so with no damping the pair keeps
    // coasting inward and ends up touching. What must never happen is the gap
    // exceeding the limit.
    ok('… and never exceeds the limit thereafter', maxGapSeen <= 4 + 0.05, `max gap ${maxGapSeen.toFixed(2)}`)
  }
}

section('constraints across body removal')
{
  const world = new World()
  world.params.gravity = 10
  const a = world.add(new SoftBody(disk(-2, 9, 0.8, 14)))
  const b = world.add(new SoftBody(disk(0, 9, 0.8, 14)))
  const c = world.add(new SoftBody(disk(2, 9, 0.8, 14)))
  for (let i = 0; i < a.n; i++) a.setPinned(i, true)
  world.addDistance(a, 1, b, 1, { rest: 2 })
  world.addDistance(b, 1, c, 1, { rest: 2 })
  ok('two constraints are live', world.distance.liveCount === 2, `${world.distance.liveCount}`)

  run(world, 1.0)
  world.remove(b)
  ok('removing a body drops the constraints that touched it', world.distance.liveCount === 0, `${world.distance.liveCount}`)
  ok('the pool compacted to the survivors', world.particles.count === a.n + c.n)
  ok('surviving bodies keep valid views', a.x[0] === world.particles.x[a.particle(0) * 2] && c.x[0] === world.particles.x[c.particle(0) * 2])
  run(world, 2.0)
  ok('the world still steps after a removal', finite(a) && finite(c))

  // A constraint added after the rebuild must resolve against the new indices.
  world.addDistance(a, 1, c, 1, { rest: 3 })
  run(world, 3.0)
  const d = Math.hypot(a.x[1 * 2] - c.x[1 * 2], a.x[1 * 2 + 1] - c.x[1 * 2 + 1])
  close('a constraint added after a rebuild still works', d, 3, 0.15)
}

section('chain of joints')
{
  const world = new World()
  world.params.gravity = 14
  const links: SoftBody[] = []
  for (let i = 0; i < 5; i++) links.push(world.add(new SoftBody(disk(0, 12 - i * 1.6, 0.6, 14))))
  for (let i = 0; i < links[0].n; i++) links[0].setPinned(i, true)
  for (let i = 1; i < links.length; i++) world.addDistance(links[i - 1], 1, links[i], 1, { rest: 1.6 })

  run(world, 6.0)
  ok('the chain stays finite', links.every(finite))
  let worst = 0
  for (let i = 1; i < links.length; i++) {
    const d = Math.hypot(
      links[i - 1].x[1 * 2] - links[i].x[1 * 2],
      links[i - 1].x[1 * 2 + 1] - links[i].x[1 * 2 + 1],
    )
    worst = Math.max(worst, Math.abs(d - 1.6))
  }
  ok('every link holds its length', worst < 0.12, `worst error ${worst.toFixed(4)}`)
  ok('the chain hangs below its anchor', links[4].x[1 * 2 + 1] < links[0].x[1 * 2 + 1] - 4)
}

section('stability guards')
{
  // Each of these pins down a fix for a real explosion found by the stress sweep.

  // 1. Mass spread. Ear clipping a thin limb gives sliver triangles almost no
  //    mass; the biped once hit 270:1 inside one body, and since every correction
  //    is weighted by INVERSE mass, the featherweights got flung through the body.
  {
    let worstRatio = 0
    let worstName = ''
    for (const [name, shape] of [
      ['disk', disk(0, 0, 1.2, 20)], ['box', box(0, 0, 2.2, 1.5, 5, 4)],
      ['pebble', pebble(0, 0, 1.3, 24)], ['lobed', lobed(0, 0, 1.3, 2, 0.36, 28)],
      ['blob', blob(0, 0, 1.3, 24, 0.26)], ['biped', biped(0, 0, 1.4)],
    ] as const) {
      const b = new World().add(new SoftBody(shape))
      let mn = Infinity, mx = -Infinity, total = 0
      for (let i = 0; i < b.n; i++) { mn = Math.min(mn, b.mass[i]); mx = Math.max(mx, b.mass[i]); total += b.mass[i] }
      if (mx / mn > worstRatio) { worstRatio = mx / mn; worstName = name }
      close(`${name}: clamping preserves total mass`, total, b.restArea, b.restArea * 1e-9)
    }
    const bound = SoftBody.MASS_SPREAD_MAX / SoftBody.MASS_SPREAD_MIN
    ok('no body has a mass ratio above the bound', worstRatio <= bound + 1e-9, `worst ${worstName} ${worstRatio.toFixed(1)} > ${bound}`)
  }

  // 2. The linear-deformation goal. Normalising to unit determinant does NOT
  //    bound the transform: the singular values become √k and 1/√k for condition
  //    number k, so a body crushed flat produced goals 45x its own size.
  {
    const m = new Float64Array(4)
    let worst = 0
    for (const squash of [0.5, 0.1, 0.01, 0.001]) {
      // the normalised fit for a pure squash: diag(1/√s, √s)
      const s = Math.sqrt(squash)
      m[0] = 1 / s; m[1] = 0; m[2] = 0; m[3] = s
      clampStretch(m, MAX_GOAL_STRETCH)
      worst = Math.max(worst, Math.abs(m[0]), Math.abs(m[3]))
    }
    ok('a crushed body cannot produce a runaway goal', worst <= MAX_GOAL_STRETCH + 1e-9, `max stretch ${worst.toFixed(2)}`)

    for (const a of [0, 0.9, -2.1]) {
      const r = new Float64Array([Math.cos(a), -Math.sin(a), Math.sin(a), Math.cos(a)])
      const orig = Float64Array.from(r)
      clampStretch(r, MAX_GOAL_STRETCH)
      let d = 0
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(r[k] - orig[k]))
      ok(`rotation ${a} passes through the clamp untouched`, d < 1e-12, `${d}`)
    }
  }

  // 3. The mouse grab used to teleport: an unbounded position jump becomes Δx/h
  //    of velocity, launching the body and everything it touched.
  {
    const world = new World()
    world.params.gravity = 0
    const b = world.add(new SoftBody(disk(0, 5, 1, 16)))
    world.grab = { body: b, particle: 3, x: 9, y: 11 } // cursor a long way off
    world.step(1 / 60)
    let mv = 0
    for (let i = 0; i < b.n; i++) mv = Math.max(mv, Math.hypot(b.v[i * 2], b.v[i * 2 + 1]))
    ok('a distant grab does not launch the body', mv < 120, `max |v| ${mv.toFixed(0)}`)
    ok('… and does not trip the safety clamp', world.stats.clamped === 0, `${world.stats.clamped}`)
  }

  // 4. Contact stacking. Gauss-Seidel applies each contact's FULL correction in
  //    turn, so a particle caught between sixteen overlapping triangles was
  //    corrected sixteen times and launched.
  {
    const world = new World()
    const bodies = [
      world.add(new SoftBody(disk(0, 3, 1.2, 20))),
      world.add(new SoftBody(biped(0.4, 8, 1.4))),
    ]
    let peak = 0
    for (let s = 0; s < 600; s++) {
      world.step(1 / 60)
      for (const b of bodies) {
        for (let i = 0; i < b.n; i++) peak = Math.max(peak, Math.hypot(b.v[i * 2], b.v[i * 2 + 1]))
      }
    }
    ok('a creature landing on a disk does not spike', peak < 200, `peak |v| ${peak.toFixed(0)}`)
    ok('… and both bodies stay finite', bodies.every(finite))
  }

  // 5. Self-collision gating. Distance is measured in triangle HOPS along the
  //    mesh, and the hop graph must be built on shared EDGES: ear clipping leaves
  //    one vertex shared by many triangles, so a vertex graph has huge degree and
  //    two hops swallowed the entire mesh, silently disabling self collision.
  {
    // a body that merely settles must produce no self contacts at all
    const calm = new World()
    const c = calm.add(new SoftBody(biped(0, 4.2, 1.5)))
    let calmSelf = 0
    for (let s = 0; s < 480; s++) {
      calm.step(1 / 60)
      for (let k = 0; k < calm.contactTotal; k++) {
        const ct = calm.contacts[k]
        if (ct.bj >= 0 && ct.bi === ct.bj) calmSelf++
      }
    }
    ok('a settling creature reports no spurious self contacts', calmSelf === 0, `${calmSelf}`)
    ok('… and stays finite', finite(c))

    // a beam folded back on itself must still produce them
    const world = new World()
    world.params.gravity = 12
    world.params.alpha = 0.5
    const beam = world.add(new SoftBody(box(0, 7, 10, 0.5, 30, 1), { clusterFraction: 0.08 }))
    const ends: number[] = []
    for (let i = 0; i < beam.n; i++) if (Math.abs(beam.x[i * 2]) > 4.6) { ends.push(i); beam.setPinned(i, true) }
    const x0 = ends.map(i => beam.x[i * 2])
    let folded = 0
    for (let s = 0; s < 420; s++) {
      const t = Math.min(1, s / 180)
      ends.forEach((i, k) => { beam.x[i * 2] = x0[k] * (1 - t) + Math.sign(x0[k]) * 0.15 * t })
      world.step(1 / 60)
      for (let k = 0; k < world.contactTotal; k++) {
        const ct = world.contacts[k]
        if (ct.bj >= 0 && ct.bi === ct.bj) folded++
      }
    }
    ok('a beam doubled back on itself does report self contacts', folded > 1000, `${folded}`)
  }

  // 6. A badly violated rigid constraint used to resolve its whole error in one
  //    substep, the same teleport problem as the grab. The cap takes the peak from
  //    349 to 191 here; the residual is not the constraint but the rest of the body
  //    catching up to its displaced particle through shape matching, so tightening
  //    the budget further buys little (0.2 only reaches 115) and costs
  //    responsiveness. The threshold guards against losing the cap entirely.
  {
    const world = new World()
    world.params.gravity = 0
    world.params.damping = 0
    world.bounds = { minX: -50, maxX: 50, minY: -50, maxY: 50 }
    const a = world.add(new SoftBody(disk(-8, 5, 0.8, 14)))
    const b = world.add(new SoftBody(disk(8, 5, 0.8, 14)))
    world.addDistance(a, 1, b, 1, { rest: 1 }) // violated by ~15 units on creation
    let peak = 0
    for (let s = 0; s < 120; s++) {
      world.step(1 / 60)
      for (const body of [a, b]) {
        for (let i = 0; i < body.n; i++) peak = Math.max(peak, Math.hypot(body.v[i * 2], body.v[i * 2 + 1]))
      }
    }
    ok('a grossly violated joint does not slingshot', peak < 250, `peak |v| ${peak.toFixed(0)}`)
    ok('… and both bodies stay finite', finite(a) && finite(b))
  }
}

section('angle constraint')
{
  // Straight must read zero. Measuring the TURN rather than the included angle
  // keeps "straight" away from the wrap discontinuity at π, which is what makes
  // limits usable at all.
  const pool = new ParticlePool()
  const base = pool.alloc(3)
  const put = (i: number, x: number, y: number) => {
    pool.x[(base + i) * 2] = x; pool.x[(base + i) * 2 + 1] = y
    pool.prev[(base + i) * 2] = x; pool.prev[(base + i) * 2 + 1] = y
    pool.mass[base + i] = [1, 3, 7][i]  // unequal on purpose
    pool.invMass[base + i] = 1 / pool.mass[base + i]
  }
  put(0, 0, 0); put(1, 2, 0); put(2, 4, 0)
  close('a straight path has zero turn angle', AngleSet.measure(pool, base, base + 1, base + 2), 0, 1e-12)
  put(2, 2, 2)
  close('a quarter turn reads π/2', AngleSet.measure(pool, base, base + 1, base + 2), Math.PI / 2, 1e-12)
  put(2, 2, -2)
  close('the other way reads −π/2', AngleSet.measure(pool, base, base + 1, base + 2), -Math.PI / 2, 1e-12)

  // Gradients must sum to zero, or the constraint invents momentum. Checked
  // numerically rather than trusting the derivation.
  put(0, 0, 0); put(1, 2, 0); put(2, 3, 2)
  {
    const eps = 1e-6
    let sx = 0, sy = 0
    for (let i = 0; i < 3; i++) {
      const p = base + i
      const ox = pool.x[p * 2], oy = pool.x[p * 2 + 1]
      pool.x[p * 2] = ox + eps
      const up = AngleSet.measure(pool, base, base + 1, base + 2)
      pool.x[p * 2] = ox - eps
      const dn = AngleSet.measure(pool, base, base + 1, base + 2)
      pool.x[p * 2] = ox
      sx += (up - dn) / (2 * eps)
      pool.x[p * 2 + 1] = oy + eps
      const up2 = AngleSet.measure(pool, base, base + 1, base + 2)
      pool.x[p * 2 + 1] = oy - eps
      const dn2 = AngleSet.measure(pool, base, base + 1, base + 2)
      pool.x[p * 2 + 1] = oy
      sy += (up2 - dn2) / (2 * eps)
    }
    ok('Σ∇C = 0 (no invented momentum)', Math.hypot(sx, sy) < 1e-6, `(${sx.toExponential(1)}, ${sy.toExponential(1)})`)
  }

  // Solving in isolation with unequal masses must not move the centre of mass.
  {
    const set = new AngleSet()
    set.add([0, 0, 0], [0, 1, 2], [base, base + 1, base + 2], 0, 0, AngleKind.Equality)
    const com = () => {
      let mx = 0, my = 0, m = 0
      for (let i = 0; i < 3; i++) {
        const p = base + i
        mx += pool.x[p * 2] * pool.mass[p]; my += pool.x[p * 2 + 1] * pool.mass[p]; m += pool.mass[p]
      }
      return [mx / m, my / m]
    }
    const [x0, y0] = com()
    for (let k = 0; k < 200; k++) set.solve(pool, 1 / 480, 1e9)
    const [x1, y1] = com()
    ok('the angle solve conserves the centre of mass', Math.hypot(x1 - x0, y1 - y0) < 1e-9,
       `${Math.hypot(x1 - x0, y1 - y0).toExponential(2)}`)
    close('… and drives the angle to its rest value', AngleSet.measure(pool, base, base + 1, base + 2), 0, 1e-6)
  }
}

section('bending, shear, springs and pulleys')
{
  // BEND. A vertical rope is pulled straight by gravity whatever its stiffness,
  // so the only honest test is a horizontal cantilever.
  {
    const droop: number[] = []
    for (const bendCompliance of [undefined, 1e-2, 1e-4, 1e-6]) {
      const world = new World()
      const r = rope(world, -5, 10, 1, 10, { count: 13, bendCompliance })
      r.setPinned(0, true)
      r.setPinned(1, true) // two pins make a clamp; one is only a hinge
      run(world, 10)
      droop.push(10 - r.x[(r.n - 1) * 2 + 1])
      ok(`cantilever (bend ${bendCompliance ?? 'none'}) stays finite`, finite(r))
    }
    console.log(`  · cantilever tip droop: ${droop.map(d => d.toFixed(2)).join(' → ')}`)
    ok('stiffer bending droops less, monotonically',
       droop[0] > droop[1] && droop[1] > droop[2] && droop[2] > droop[3],
       droop.map(d => d.toFixed(2)).join(' '))
  }

  // SHEAR. A square lattice with only edge constraints is a mechanism: every
  // cell can shear into a parallelogram with all four edges keeping their
  // length. The load has to be OFF-CENTRE or the symmetric structure never
  // leans, and bolted on rather than rested on, because a lattice has no
  // triangulation and so takes part in no body-body collision.
  {
    const height = (b: SoftBody) => {
      let lo = Infinity, hi = -Infinity
      for (let i = 0; i < b.n; i++) { lo = Math.min(lo, b.x[i * 2 + 1]); hi = Math.max(hi, b.x[i * 2 + 1]) }
      return hi - lo
    }
    const settled: number[] = []
    for (const shear of [true, false]) {
      const world = new World()
      const t = truss(world, 0, 4.2, { cols: 3, rows: 8, spacing: 0.9, shear })
      const load = world.add(new SoftBody(box(1.8, 8.6, 1.8, 1.4, 4, 3), { density: 5 }))
      let nearest = 0
      for (let i = 0; i < load.n; i++) if (load.x[i * 2] < load.x[nearest * 2]) nearest = i
      world.addDistance(t.body, t.at(t.cols - 1, t.rows - 1), load, nearest, { rest: 0.2 })
      run(world, 15)
      settled.push(height(t.body))
      ok(`truss (shear ${shear}) stays finite`, finite(t.body))
    }
    console.log(`  · tower height braced ${settled[0].toFixed(2)} vs unbraced ${settled[1].toFixed(2)}`)
    ok('the braced tower keeps its height', settled[0] > 6, `${settled[0].toFixed(2)}`)
    ok('the unbraced one folds flat', settled[1] < settled[0] * 0.4, `${settled[1].toFixed(2)}`)
  }

  // SPRING. A spring is a compliant distance link, not a separate type.
  {
    const stretch: number[] = []
    for (const compliance of [1e-4, 1e-3, 1e-2]) {
      const world = new World()
      world.params.gravity = 15
      const anchor = world.add(new SoftBody(disk(0, 12, 0.7, 14)))
      for (let i = 0; i < anchor.n; i++) anchor.setPinned(i, true)
      const load = world.add(new SoftBody(disk(0, 9, 1.1, 16), { density: 3 }))
      world.addSpring(anchor, 1, load, 1, compliance, 0.5, 2)
      run(world, 8)
      stretch.push(Math.hypot(anchor.x[2] - load.x[2], anchor.x[3] - load.x[3]) - 2)
    }
    console.log(`  · spring stretch: ${stretch.map(s => s.toFixed(3)).join(' → ')}`)
    ok('a softer spring stretches further', stretch[0] < stretch[1] && stretch[1] < stretch[2],
       stretch.map(s => s.toFixed(3)).join(' '))
  }

  // Damping must remove energy, never add it.
  {
    const settle = (damping: number) => {
      const world = new World()
      world.params.gravity = 15
      const anchor = world.add(new SoftBody(disk(0, 12, 0.7, 14)))
      for (let i = 0; i < anchor.n; i++) anchor.setPinned(i, true)
      const load = world.add(new SoftBody(disk(0, 8, 1.1, 16), { density: 3 }))
      world.addSpring(anchor, 1, load, 1, 5e-3, damping, 2)
      run(world, 4)
      let v = 0
      for (let i = 0; i < load.n; i++) v = Math.max(v, Math.hypot(load.v[i * 2], load.v[i * 2 + 1]))
      return v
    }
    const undamped = settle(0)
    const damped = settle(2)
    console.log(`  · spring residual speed: undamped ${undamped.toFixed(3)}, damped ${damped.toFixed(3)}`)
    ok('damping settles a spring faster', damped < undamped, `${damped.toFixed(3)} vs ${undamped.toFixed(3)}`)
  }

  // PULLEY. Mechanical advantage lives on the ratio side: it feels r times the
  // tension and moves 1/r as far.
  {
    const world = new World()
    world.params.gravity = 15
    const mount = world.add(new SoftBody(box(0, 13.2, 9, 0.5, 6, 2)))
    for (let i = 0; i < mount.n; i++) mount.setPinned(i, true)
    let la = 0, ra = 0
    for (let i = 0; i < mount.n; i++) {
      if (mount.x[i * 2] < mount.x[la * 2]) la = i
      if (mount.x[i * 2] > mount.x[ra * 2]) ra = i
    }
    const effort = world.add(new SoftBody(box(-4, 9, 1.6, 1.6, 4, 4), { density: 1 }))
    const load = world.add(new SoftBody(box(4, 9, 1.6, 1.6, 4, 4), { density: 2.5 }))
    const top = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2 + 1] > b.x[k * 2 + 1]) k = i; return k }
    world.addPulley(effort, top(effort), mount, la, load, top(load), mount, ra, { ratio: 3 })
    const e0 = effort.x[top(effort) * 2 + 1], l0 = load.x[top(load) * 2 + 1]
    run(world, 15)
    const de = effort.x[top(effort) * 2 + 1] - e0
    const dl = load.x[top(load) * 2 + 1] - l0
    console.log(`  · pulley ratio 3: effort moved ${de.toFixed(2)}, load moved ${dl.toFixed(2)}`)
    ok('a 1x effort lifts a 2.5x load at 3:1 advantage', dl > 0.5 && de < -0.5, `${de.toFixed(2)} / ${dl.toFixed(2)}`)
    close('… and the load moves a third as far', Math.abs(de) / Math.abs(dl), 3, 0.5)
  }

  // ANGLE LIMIT. Holds at rest; a position-based solver overshoots transiently
  // under impact, and limits are only meaningful within ±π of rest.
  {
    const world = new World()
    const a = world.add(new SoftBody(box(-3, 9, 3, 0.6, 5, 2)))
    const b = world.add(new SoftBody(box(0.6, 9, 3, 0.6, 5, 2)))
    const lm = (bb: SoftBody) => { let k = 0; for (let i = 0; i < bb.n; i++) if (bb.x[i * 2] < bb.x[k * 2]) k = i; return k }
    const rm = (bb: SoftBody) => { let k = 0; for (let i = 0; i < bb.n; i++) if (bb.x[i * 2] > bb.x[k * 2]) k = i; return k }
    for (let i = 0; i < a.n; i++) a.setPinned(i, true)
    world.addPin(a, rm(a), b, lm(b))
    world.addAngle(a, lm(a), b, lm(b), b, rm(b), { rest: 0, kind: AngleKind.Min })
    run(world, 10)
    const final = AngleSet.measure(world.particles, a.particle(lm(a)), b.particle(lm(b)), b.particle(rm(b)))
    ok('a Min angle limit holds at rest', final > -0.02, `settled at ${final.toFixed(3)}`)
  }
}

section('constraint scenes')
{
  for (const [name, build] of [
    ['tower', towerScene], ['bridge', bridgeScene], ['rope', ropeScene],
    ['pulley', pulleyScene], ['arm', armScene], ['wrecking ball', stackScene],
  ] as const) {
    const world = new World()
    build(world)
    let clamped = 0
    for (let s = 0; s < 900; s++) { world.step(1 / 60); clamped += world.stats.clamped }
    ok(`${name}: every body stays finite`, world.bodies.every(finite))
    const b = world.bounds
    let escape = -Infinity
    for (const body of world.bodies) {
      for (let i = 0; i < body.n; i++) {
        escape = Math.max(escape,
          b.minX - body.x[i * 2], body.x[i * 2] - b.maxX,
          b.minY - body.x[i * 2 + 1], body.x[i * 2 + 1] - b.maxY)
      }
    }
    ok(`${name}: nothing escapes the world`, escape <= 1e-9, `${escape.toFixed(3)}`)
  }
}

section('lattice bodies')
{
  const world = new World()
  const l = world.add(new SoftBody(lattice(0, 6, 3, 3, 0.8), { particleMass: 0.4 }))
  ok('a lattice has no triangulation', l.isLattice && l.tris.length === 0)
  ok('… so shape matching is off by default', !l.shapeMatching)
  let ok2 = true
  for (let i = 0; i < l.n; i++) if (!(l.mass[i] > 0) || !Number.isFinite(l.invMass[i])) ok2 = false
  ok('… and its particles still have finite mass', ok2)

  const s = world.add(new SoftBody(strand(0, 8, 4, 8, 5), { particleMass: 0.3 }))
  ok('a strand is a lattice too', s.isLattice && s.n === 5)
  run(world, 5)
  ok('an unconstrained lattice just falls, without blowing up', finite(l) && finite(s))
}

section('performance')
{
  const world = new World()
  for (let i = 0; i < 24; i++) {
    world.add(new SoftBody(disk(-8 + (i % 8) * 2.2, 2 + Math.floor(i / 8) * 2.6, 0.9, 16)))
  }
  run(world, 1.0) // settle, then measure
  const t0 = performance.now()
  run(world, 1.0)
  const ms = (performance.now() - t0) / 60
  let tris = 0
  for (const b of world.bodies) tris += b.tris.length / 3
  console.log(`  · 24 bodies / ${tris} triangles: ${ms.toFixed(2)} ms per frame`)
  ok('24 bodies run comfortably under a 16 ms frame budget', ms < 16, `${ms.toFixed(2)} ms`)
}

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures > 0) process.exit(1)
