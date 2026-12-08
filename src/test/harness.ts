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
import { pointSegment, safeFraction, seg, segmentsCross } from '../collision/Proximity'
import { pairGap, selfGap } from '../collision/Validate'
import { audit, problems } from './audit'
import { DistanceKind } from '../core/constraints/DistanceSet'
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

  // With beta = 1 the goal is the least-squares fit of the current shape. For a
  // shape that is exactly a linear image of the rest shape that is the shape
  // itself: the goal asks nothing of the particles, so it can add no energy.
  // Keeping the area is the area constraint's job, not the goal's.
  for (const [sx, sy] of [[1.5, 1.5], [1, 0.7], [0.7, 1.3]]) {
    for (let i = 0; i < n; i++) {
      x[i * 2] = rest[i * 2] * sx + 0.3 * rest[i * 2 + 1]
      x[i * 2 + 1] = rest[i * 2 + 1] * sy
    }
    goal.fill(0); goalW.fill(0)
    matchCluster(cluster, x, mass, 1, goal, goalW)
    let off = 0
    for (let i = 0; i < n; i++) off = Math.max(off, Math.abs(goal[i * 2] / goalW[i] - x[i * 2]), Math.abs(goal[i * 2 + 1] / goalW[i] - x[i * 2 + 1]))
    ok(`linear goal leaves a ${sx}×${sy} sheared shape where it is`, off < 1e-9, `moved ${off}`)
  }
  // Crushed nearly flat, the goal turns back toward the rest shape instead of
  // holding the body there, and does so without a jump.
  {
    const height = (sy: number) => {
      for (let i = 0; i < n; i++) { x[i * 2] = rest[i * 2]; x[i * 2 + 1] = rest[i * 2 + 1] * sy }
      goal.fill(0); goalW.fill(0)
      matchCluster(cluster, x, mass, 1, goal, goalW)
      let lo = Infinity, hi = -Infinity
      for (let i = 0; i < n; i++) { const y = goal[i * 2 + 1] / goalW[i]; lo = Math.min(lo, y); hi = Math.max(hi, y) }
      let r0 = Infinity, r1 = -Infinity
      for (let i = 0; i < n; i++) { r0 = Math.min(r0, rest[i * 2 + 1]); r1 = Math.max(r1, rest[i * 2 + 1]) }
      return (hi - lo) / (r1 - r0)
    }
    ok('a body crushed to 2% is pulled most of the way back to its rest height', height(0.02) > 0.8, `${height(0.02).toFixed(3)}`)
    ok('a body turned inside out gets the rest shape as its goal', Math.abs(height(-0.5) - 1) < 1e-9, `${height(-0.5).toFixed(3)}`)
    let jump = 0
    for (let sy = -0.05; sy < 0.4; sy += 0.001) jump = Math.max(jump, Math.abs(height(sy + 0.001) - height(sy)))
    ok('the goal changes smoothly through a crush', jump < 0.01, `largest change per 0.1% of squash ${jump.toFixed(4)}`)
  }
}

// ---------------------------------------------------------------- narrow phase

section('collision geometry')
{
  // point vs segment: the three regions
  close('distance over the middle of a segment', pointSegment(1, 2, 0, 0, 4, 0), 2, 1e-12)
  close('… with the closest point directly below', seg.t, 0.25, 1e-12)
  ok('… and the side reported by the cross product', seg.cross > 0)
  close('distance past the end is to the endpoint', pointSegment(7, 4, 0, 0, 4, 0), 5, 1e-12)
  close('… clamped to that end', seg.t, 1, 0)
  close('a zero-length segment is a point', pointSegment(3, 4, 0, 0, 0, 0), 5, 1e-12)

  ok('crossing segments are detected', segmentsCross(0, 0, 2, 2, 0, 2, 2, 0))
  ok('parallel segments do not cross', !segmentsCross(0, 0, 2, 0, 0, 1, 2, 1))
  ok('segments that merely touch do not cross', !segmentsCross(0, 0, 2, 0, 1, 0, 1, 2))

  // The continuous test. Particle 0 is the point; particles 1 and 2 are the segment.
  const from = Float64Array.from([0, 1, -2, 0, 2, 0])
  const sf = (to: number[], floor = 0.01) => safeFraction(from, Float64Array.from(to), 0, 1, 2, floor)

  ok('no motion is safe', sf([0, 1, -2, 0, 2, 0]) === 1)
  ok('moving apart is safe', sf([0, 5, -2, 0, 2, 0]) === 1)
  ok('sliding along the segment is safe', sf([1.5, 1, -2, 0, 2, 0]) === 1)
  ok('the pair moving together is safe', sf([10, 11, 8, 10, 12, 10]) === 1)
  ok('an approach that stops short of the floor is safe', sf([0, 0.02, -2, 0, 2, 0]) === 1)

  // Straight through the segment: the point ends on the far side, and the
  // discrete state at the end looks perfectly fine. The test must still object.
  const through = sf([0, -1, -2, 0, 2, 0])
  ok('passing clean through is caught', through < 1, `${through}`)
  close('… at the moment the gap reaches the floor', through, 0.495, 1e-6)

  // The segment sweeping over a stationary point is the same event.
  const swept = sf([0, 1, -2, 2, 2, 2])
  ok('a segment sweeping over the point is caught', swept < 1, `${swept}`)
  close('… at the same gap', swept, 0.495, 1e-6)

  // A rotating segment: one end swings through the point.
  const swing = sf([0, 1, -2, 0, 2, 4])
  ok('a segment swinging through the point is caught', swing < 1, `${swing}`)

  // Around the end of the segment and behind it: never closer than the endpoint.
  const around = safeFraction(
    Float64Array.from([3, 1, -2, 0, 2, 0]), Float64Array.from([3, -1, -2, 0, 2, 0]), 0, 1, 2, 0.01,
  )
  ok('going around the end of a segment is safe', around === 1, `${around}`)

  // Whatever it returns must itself be safe: replay the motion to that fraction
  // and measure. Checked over a spread of random motions.
  let worst = Infinity
  let caught = 0
  let seed = 12345
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1
  for (let trial = 0; trial < 20000; trial++) {
    const a = Float64Array.from([rnd(), 0.3 + Math.abs(rnd()), -1 + rnd() * 0.3, rnd() * 0.2, 1 + rnd() * 0.3, rnd() * 0.2])
    const b = Float64Array.from([a[0] + rnd() * 2, a[1] + rnd() * 2, a[2] + rnd() * 2, a[3] + rnd() * 2, a[4] + rnd() * 2, a[5] + rnd() * 2])
    const d0 = pointSegment(a[0], a[1], a[2], a[3], a[4], a[5])
    const floor = Math.min(0.05, d0)
    const t = safeFraction(a, b, 0, 1, 2, floor)
    if (t < 1) caught++
    // sample the motion up to the reported fraction
    for (let k = 0; k <= 40; k++) {
      const u = (t * k) / 40
      const d = pointSegment(
        a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u,
        a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u,
        a[4] + (b[4] - a[4]) * u, a[5] + (b[5] - a[5]) * u,
      )
      worst = Math.min(worst, d - floor)
    }
  }
  ok('the reported fraction never lets the gap under the floor (20 000 random motions)', worst > -1e-9, `worst ${worst.toExponential(2)}`)
  ok('… and the sample did include real impacts', caught > 2000, `${caught}`)

  // Static referee used by the audit.
  const sq = (x: number, y: number) => ({ x: [x, y, x + 1, y, x + 1, y + 1, x, y + 1], n: 4, outline: [0, 1, 2, 3] })
  close('gap between two separate squares', pairGap(sq(0, 0), sq(1.5, 0)), 0.5, 1e-12)
  ok('overlapping squares are reported', pairGap(sq(0, 0), sq(0.5, 0.5)) < 0)
  ok('a square inside another is reported', pairGap(
    sq(0, 0), { x: [0.4, 0.4, 0.6, 0.4, 0.6, 0.6, 0.4, 0.6], n: 4, outline: [0, 1, 2, 3] },
  ) < 0)
  // A plus-shaped overlap has no vertex of either inside the other.
  ok('crossing outlines with no contained vertex are reported', pairGap(
    { x: [-2, -0.2, 2, -0.2, 2, 0.2, -2, 0.2], n: 4, outline: [0, 1, 2, 3] },
    { x: [-0.2, -2, 0.2, -2, 0.2, 2, -0.2, 2], n: 4, outline: [0, 1, 2, 3] },
  ) < 0)
  ok('a simple outline does not cross itself', selfGap(sq(0, 0)) > 0)
  ok('a bow-tie does', selfGap({ x: [0, 0, 1, 1, 1, 0, 0, 1], n: 4, outline: [0, 1, 2, 3] }) < 0)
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
  // With the area constraint off, as here, only the rigid share of the goal
  // (1 − β, four percent) pulls a stretch back, so give it time.
  run(world, 8.0)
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
    // Pure rotation goals: the linear-deformation blend would let even one
    // global cluster shear, which is not what this is measuring.
    world.params.beta = 0
    world.params.pressure = 1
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
    // Each end is moved as a rigid piece: every pinned particle keeps its place
    // relative to the others, so the clamp itself is never crushed.
    const x0 = ends.map(i => beam.x[i * 2])
    for (let s = 0; s < 300; s++) {
      const t = Math.min(1, s / 120)
      ends.forEach((i, k) => { beam.x[i * 2] = x0[k] - Math.sign(x0[k]) * 4.1 * t })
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
    for (let s = 0; s < 120; s++) { world.step(1 / 60); clamped += world.stats.clamped + world.stats.limited }
    const after = com()
    const drift = Math.hypot(after.x - before.x, after.y - before.y)

    ok('neither the speed clamp nor the displacement budget engaged (conservative regime)', clamped === 0, `${clamped} clamp events`)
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
    // With one iteration a substep, four substeps have not converged: the load
    // hangs about a tenth lower than at sixteen. From the default of eight
    // upward the answer settles, which is the claim worth holding tightly.
    ok('compliance is independent of substep count', Math.abs(soft4 - soft16) < 0.15 * Math.abs(soft4) + 0.01,
       `${soft4.toFixed(4)} vs ${soft16.toFixed(4)}`)
    const soft8 = hangStretch(8, 0.02)
    const soft32 = hangStretch(32, 0.02)
    ok('from eight substeps up the stretch has settled', Math.abs(soft8 - soft32) < 0.06 * Math.abs(soft8),
       `${soft8.toFixed(4)} vs ${soft32.toFixed(4)}`)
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

  // 5. Self collision must not fire on a body that is merely sitting there.
  //    Parts of an outline are close together by construction (the notch between
  //    the legs, the corners of the feet); a self contact keeps a pair half its
  //    REST distance apart at most, so the rest shape never touches itself.
  {
    const calm = new World()
    const c = calm.add(new SoftBody(biped(0, 4.2, 1.5)))
    run(calm, 5) // the landing itself may crush a foot corner — that is a real contact
    let calmSelf = 0
    for (let s = 0; s < 240; s++) {
      calm.step(1 / 60)
      for (let k = 0; k < calm.contactTotal; k++) {
        const ct = calm.contacts[k]
        if (ct.bj >= 0 && ct.bi === ct.bj) calmSelf++
      }
    }
    ok('a creature at rest reports no self contacts', calmSelf === 0, `${calmSelf}`)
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
      ends.forEach((i, k) => { beam.x[i * 2] = x0[k] - Math.sign(x0[k]) * 4.4 * t })
      world.step(1 / 60)
      for (let k = 0; k < world.contactTotal; k++) {
        const ct = world.contacts[k]
        if (ct.bj >= 0 && ct.bi === ct.bj) folded++
      }
    }
    ok('a beam doubled back on itself does report self contacts', folded > 100, `${folded}`)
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

section('low stiffness and stacking')
{
  // The engine's ONLY structural constraint is shape matching, whose strength is
  // exactly α. Turning α down to 5% therefore does not just soften a body, it
  // removes almost all of its internal structure while contacts keep acting at
  // full strength. Before the edge limits the worst triangulation edge in a
  // 19-body pile reached 106x its rest length and 18 of 19 bodies were shredded.
  //
  // No clamp fixes that: the failure is thousands of tiny inconsistent
  // corrections accumulating, not one oversized step. It needed a constraint.
  function pile(alpha: number, iterations: number, maxStretch: number) {
    const world = new World()
    world.params.alpha = alpha
    world.params.iterations = iterations
    world.params.maxStretch = maxStretch
    const makers = [
      (x: number, y: number) => disk(x, y, 1.1, 20),
      (x: number, y: number) => box(x, y, 2.0, 1.4, 5, 4),
      (x: number, y: number) => regular(x, y, 1.1, 6),
      (x: number, y: number) => lobed(x, y, 1.1, 2, 0.34, 26),
      (x: number, y: number) => blob(x, y, 1.1, 24, 0.24),
      (x: number, y: number) => biped(x, y, 1.2),
    ]
    const bodies: SoftBody[] = []
    // 19 bodies, biped included: the configuration that actually reproduced the
    // shredding. A smaller, lighter pile never loads the meshes hard enough.
    for (let i = 0; i < 19; i++) {
      bodies.push(world.add(new SoftBody(makers[i % makers.length](-7 + (i % 6) * 2.6, 2 + Math.floor(i / 6) * 3.0))))
    }
    run(world, 12)
    let worst = 1
    for (const b of bodies) {
      for (let e = 0; e < b.edges.length; e += 2) {
        const i = b.edges[e], j = b.edges[e + 1]
        const r = b.edgeRest[e / 2]
        if (r < 1e-9) continue
        worst = Math.max(worst, Math.hypot(b.x[i * 2] - b.x[j * 2], b.x[i * 2 + 1] - b.x[j * 2 + 1]) / r)
      }
    }
    return { worst, bodies }
  }

  const limited = pile(0.05, 4, 1.6)
  const unlimited = pile(0.05, 4, 0)
  console.log(`  · worst edge stretch at α=0.05: limits on ${limited.worst.toFixed(2)}x, off ${unlimited.worst.toFixed(2)}x`)
  ok('edge limits hold a very soft pile together', limited.worst < 2.0, `${limited.worst.toFixed(2)}x`)
  ok('… and they are what does it (off ⇒ clearly worse)', unlimited.worst > limited.worst * 1.5, `${unlimited.worst.toFixed(2)}x`)
  ok('a very soft pile stays finite', limited.bodies.every(finite))

  // Limits are INEQUALITIES: a normal body never touches them, so they add no
  // stiffness. A healthy body runs at about 1.04x.
  {
    const world = new World()
    const b = world.add(new SoftBody(disk(0, 5, 1.2, 20)))
    run(world, 5)
    let worst = 1
    for (let e = 0; e < b.edges.length; e += 2) {
      const i = b.edges[e], j = b.edges[e + 1]
      worst = Math.max(worst, Math.hypot(b.x[i * 2] - b.x[j * 2], b.x[i * 2 + 1] - b.x[j * 2 + 1]) / b.edgeRest[e / 2])
    }
    ok('a healthy body never reaches its stretch limit', worst < 1.2, `${worst.toFixed(3)}x`)
  }

  // Contacts act on the outline, and only on the outline. An interior edge of
  // the triangulation is never a collision surface, so there is nothing for a
  // particle to be pushed onto that would leave it inside the body.
  {
    const world = new World()
    const boxes: SoftBody[] = []
    for (let i = 0; i < 4; i++) boxes.push(world.add(new SoftBody(box(0, 0.6 + i * 1.22, 2.2, 1.2, 5, 3))))
    let offOutline = 0, total = 0
    for (let s = 0; s < 240; s++) {
      world.step(1 / 60)
      for (let c = 0; c < world.contactTotal; c++) {
        const k = world.contacts[c]
        if (k.bj < 0) continue
        total++
        const o = world.bodies[k.bj].outline
        let found = false
        for (let q = 0; q < o.length; q++) {
          if (o[q] === k.ea && o[(q + 1) % o.length] === k.eb) { found = true; break }
        }
        if (!found) offOutline++
      }
    }
    ok('a stack of boxes generates contacts', total > 0, `${total}`)
    ok('every contact acts on an outline edge', offOutline === 0, `${offOutline} of ${total}`)
  }

  // Penetration recovery must not manufacture energy. With restitution and
  // friction both zero, nothing in the step is allowed to add any.
  {
    const world = new World()
    world.params.restitution = 0
    world.params.friction = 0
    // Rest pressure: extra pressure reshapes a box into a taller one, which is a
    // real gain in potential energy and not what this is measuring.
    world.params.pressure = 1
    const boxes: SoftBody[] = []
    for (let i = 0; i < 4; i++) boxes.push(world.add(new SoftBody(box(0, 0.6 + i * 1.22, 2.2, 1.2, 5, 3))))
    const energy = () => {
      let e = 0
      for (const b of boxes) {
        for (let i = 0; i < b.n; i++) {
          e += 0.5 * b.mass[i] * (b.v[i * 2] ** 2 + b.v[i * 2 + 1] ** 2)
          e += b.mass[i] * world.params.gravity * b.x[i * 2 + 1]
        }
      }
      return e
    }
    const start = energy()
    let peak = start
    for (let s = 0; s < 600; s++) { world.step(1 / 60); peak = Math.max(peak, energy()) }
    console.log(`  · stack energy: start ${start.toFixed(0)}, peak ${peak.toFixed(0)} (${(peak / start).toFixed(2)}x)`)
    ok('a settling stack does not manufacture energy', peak < start * 1.2, `${(peak / start).toFixed(2)}x`)
  }
}

section('no penetration, no blow-up')
{
  // The audit re-derives overlap from particle positions alone, after every
  // frame. `npm run torture` runs the same referee over far nastier scenes.
  function watch(name: string, seconds: number, build: (w: World) => void, drive?: (w: World, f: number) => void) {
    const world = new World()
    build(world)
    let minGap = Infinity, peak = 0
    let first = ''
    const frames = Math.round(seconds * 60)
    for (let f = 0; f < frames && !first; f++) {
      drive?.(world, f)
      world.step(1 / 60)
      const a = audit(world)
      const why = problems(a)
      if (why.length) first = `frame ${f}: ${why.join(', ')}`
      minGap = Math.min(minGap, a.minGap)
      peak = Math.max(peak, a.peakSpeed)
    }
    ok(`${name}: nothing overlaps, escapes or goes non-finite`, first === '', first)
    return { minGap, peak, world }
  }

  const scene = (w: World) => {
    w.add(new SoftBody(disk(-4.5, 3.0, 1.3, 22)))
    w.add(new SoftBody(biped(0, 4.2, 1.5)))
    w.add(new SoftBody(box(4.2, 3.0, 2.4, 1.6, 5, 4)))
    w.add(new SoftBody(regular(0, 9.0, 1.2, 6, 0.3)))
  }

  const calm = watch('default scene', 10, scene)
  ok('… bodies rest a contact margin apart', calm.minGap > calm.world.params.contactMargin * 0.5, `min gap ${calm.minGap.toFixed(4)}`)
  ok('… and nothing moves faster than a fall from the ceiling', calm.peak < 20, `peak ${calm.peak.toFixed(1)}`)

  const dragged = watch('default scene, violent drag', 10, scene, (w, f) => {
    if (f === 0) w.grab = { body: w.bodies[1], particle: 12, x: 0, y: 6 }
    const t = f / 60
    w.grab!.x = Math.cos(t * 5.3) * 9.5
    w.grab!.y = 7 + Math.sin(t * 4.1) * 6.8
  })
  ok('… the gap never goes under the floor', dragged.minGap >= dragged.world.params.minSeparation * 0.999, `min gap ${dragged.minGap.toFixed(5)}`)

  // The case discrete collision detection cannot handle at all: a body that is
  // on one side of another at the start of a step and on the other at the end.
  const fast = watch('a small heavy body fired at a thin wall', 4, w => {
    w.params.gravity = 0
    // floor to ceiling, and pinned throughout: there is no way round it and it cannot give
    const wall = w.add(new SoftBody(box(2, 7, 0.2, 13.9, 1, 28)))
    for (let i = 0; i < wall.n; i++) wall.setPinned(i, true)
    const bullet = w.add(new SoftBody(disk(-8, 7, 0.4, 10), { density: 30 }))
    for (let i = 0; i < bullet.n; i++) bullet.v[i * 2] = 600
  })
  {
    const bullet = fast.world.bodies[1]
    let right = -Infinity
    for (let i = 0; i < bullet.n; i++) right = Math.max(right, bullet.x[i * 2])
    // Even held to the speed limit it covers about twice the wall's thickness every substep.
    ok('… and it is still on the side it started on', right < 1.9, `rightmost point x = ${right.toFixed(2)}`)
    ok('… having actually reached the wall', fast.minGap < 0.1, `closest approach ${fast.minGap.toFixed(3)}`)
  }

  // A body added squarely on top of another has no valid place to be. It must
  // be squeezed into the room there is rather than left overlapping.
  watch('bodies added on top of one another', 6, w => {
    for (let i = 0; i < 5; i++) w.add(new SoftBody(disk(0, 3, 1.2, 18)))
  })

  // Teleporting a pressed body to its rest shape would put it inside its
  // neighbours; the unchecked call must be caught, and the checked one refused.
  {
    const w = new World()
    const a = w.add(new SoftBody(box(0, 0.7, 3, 1.4, 6, 4)))
    const b = w.add(new SoftBody(disk(0, 2.6, 1.2, 20), { density: 12 }))
    run(w, 3)
    ok('the rest-shape request is refused when there is no room', !w.tryResetToRest(b) || problems(audit(w)).length === 0)
    a.resetToRest(); b.resetToRest()
    w.step(1 / 60)
    ok('a raw teleport into a neighbour is caught by the next step', problems(audit(w)).length === 0, problems(audit(w)).join(', '))
  }

  // A body is created at its rest shape, which is NOT its equilibrium once the
  // pressure setting is above 1. It has to ease into the new shape. Jumping
  // there in one frame threw a box clean off the floor.
  for (const [name, shape] of [
    ['box', box(0, 0.6, 2.2, 1.2, 5, 3)], ['creature', biped(0, 1.4, 1.5)],
    ['lobed', lobed(0, 1.3, 1.3, 2, 0.36, 28, Math.PI / 2)],
  ] as const) {
    const w = new World()
    const b = w.add(new SoftBody(shape))
    let peak = 0, lift = 0
    for (let s = 0; s < 600; s++) {
      w.step(1 / 60)
      let low = Infinity
      for (let i = 0; i < b.n; i++) {
        peak = Math.max(peak, Math.hypot(b.v[i * 2], b.v[i * 2 + 1]))
        low = Math.min(low, b.x[i * 2 + 1])
      }
      if (s > 30) lift = Math.max(lift, low)
    }
    ok(`a new ${name} at the default settings settles without jumping`, lift < 0.05 && peak < 4, `left the floor by ${lift.toFixed(3)}, peak |v| ${peak.toFixed(1)}`)
    let rest = 0
    for (let i = 0; i < b.n; i++) rest = Math.max(rest, Math.hypot(b.v[i * 2], b.v[i * 2 + 1]))
    ok(`… and comes fully to rest`, rest < 0.05, `max |v| ${rest.toFixed(4)}`)
  }

  // canPlace is what the UI asks before adding a body.
  {
    const w = new World()
    w.add(new SoftBody(disk(0, 3, 1.2, 18)))
    w.step(1 / 60)
    ok('canPlace refuses a spot that is taken', !w.canPlace(disk(0.5, 3.2, 1, 12)))
    ok('canPlace accepts a free one', w.canPlace(disk(5, 6, 1, 12)))
    ok('canPlace refuses a body that pokes through a wall', !w.canPlace(disk(9.6, 6, 1, 12)))
  }
}

section('collision filter, muscles and pulleys')
{
  const P = (b: SoftBody) => ({ x: b.x, n: b.n, outline: b.outline })
  const cy = (b: SoftBody) => { const c = { x: 0, y: 0 }; b.centreOfMass(c); return c.y }

  // Parts of one jointed thing share a group and pass through each other.
  {
    const w = new World()
    const a = w.add(new SoftBody(disk(0, 1.2, 1, 14)))
    const b = w.add(new SoftBody(disk(0.3, 4, 1, 14)))
    a.group = b.group = 5
    const c = w.add(new SoftBody(disk(0, 7.5, 1, 14)))
    run(w, 3)
    ok('two bodies in one group come to rest inside each other', pairGap(P(a), P(b), 0, 0.25) < 0 && Math.abs(cy(a) - cy(b)) < 0.3, `centres ${cy(a).toFixed(2)} and ${cy(b).toFixed(2)}`)
    ok('a body outside the group still collides with both', pairGap(P(a), P(c), 0, 0.25) > 0 && pairGap(P(b), P(c), 0, 0.25) > 0)
    ok('the audit does not count the filtered pair', problems(audit(w)).length === 0, problems(audit(w)).join(', '))
    ok('nothing blew up', finite(a) && finite(b) && finite(c))
  }

  // A body on no layer is scenery: everything goes through it.
  {
    const w = new World()
    const ghost = w.add(new SoftBody(box(0, 2, 6, 1, 4, 1)).pinAll())
    ghost.layer = 0
    const d = w.add(new SoftBody(disk(0, 6, 0.8, 14)))
    let lowest = Infinity
    for (let f = 0; f < 90; f++) { w.step(1 / 60); d.updateAABB(); lowest = Math.min(lowest, d.minY) }
    ok('a body falls through a ghost to the floor', lowest < 0.05, `got no lower than ${lowest.toFixed(2)}`)
    ok('… and the audit agrees that is allowed', problems(audit(w)).length === 0, problems(audit(w)).join(', '))
    const w2 = new World()
    w2.add(new SoftBody(box(0, 2, 6, 1, 4, 1)).pinAll())
    const e = w2.add(new SoftBody(disk(0, 6, 0.8, 14)))
    run(w2, 3)
    ok('the same slab on the default layer holds one up', cy(e) > 3.1, `rests at ${cy(e).toFixed(2)}`)
  }

  // Changing a joint's rest length moves what it holds: a muscle.
  {
    const w = new World()
    w.params.gravity = 0
    const a = w.add(new SoftBody(disk(-1.5, 6, 0.6, 12)))
    const b = w.add(new SoftBody(disk(1.5, 6, 0.6, 12)))
    const j = w.addDistance(a, 0, b, 0)
    run(w, 0.5)
    const d0 = Math.hypot(a.x[0] - b.x[0], a.x[1] - b.x[1])
    w.setDistanceRest(j, 5)
    run(w, 2)
    const d1 = Math.hypot(a.x[0] - b.x[0], a.x[1] - b.x[1])
    close('a joint starts at the separation it was made with', d0, 3, 0.02)
    close('lengthening its rest pushes the two apart to match', d1, 5, 0.05)
    w.setDistanceRest(j, NaN)
    run(w, 0.5)
    ok('a non-finite rest length is ignored', finite(a) && finite(b) && Math.abs(Math.hypot(a.x[0] - b.x[0], a.x[1] - b.x[1]) - 5) < 0.05)
  }

  // A pulley: one rope over two fixed wheels. The heavy side goes down, the
  // light side comes up by the same amount.
  {
    const w = new World()
    const heavy = w.add(new SoftBody(disk(-3, 5, 0.8, 14), { density: 3 }))
    const light = w.add(new SoftBody(disk(3, 5, 0.8, 14), { density: 1 }))
    const L = Math.hypot(heavy.x[0] + 3, heavy.x[1] - 11) + Math.hypot(light.x[0] - 3, light.x[1] - 11)
    w.addPulley(heavy, 0, light, 0, -3, 11, 3, 11)
    const h0 = heavy.x[1], l0 = light.x[1]
    let worst = 0
    // stop while the heavy one is still in the air: once it lands the rope goes
    // slack and the light one carries on up on its own
    for (let f = 0; f < 45; f++) {
      w.step(1 / 60)
      worst = Math.max(worst, Math.hypot(heavy.x[0] + 3, heavy.x[1] - 11) + Math.hypot(light.x[0] - 3, light.x[1] - 11) - L)
    }
    ok('the heavy side of a pulley descends and the light side rises', heavy.x[1] < h0 - 1 && light.x[1] > l0 + 1, `heavy ${(heavy.x[1] - h0).toFixed(2)}, light ${(light.x[1] - l0).toFixed(2)}`)
    close('what one side pays out the other takes in', (h0 - heavy.x[1]) - (light.x[1] - l0), 0, 0.15)
    ok('the rope never gets longer than it is', worst < 0.05, `stretched by ${worst.toFixed(3)}`)
  }

  // Per-body gravity: a balloon.
  {
    const w = new World()
    const up = w.add(new SoftBody(disk(-2, 3, 0.7, 12)))
    const down = w.add(new SoftBody(disk(2, 3, 0.7, 12)))
    up.gravityScale = -0.5
    run(w, 3)
    ok('a body with negative gravity rises while its neighbour stays down', cy(up) > 8 && cy(down) < 1.5, `${cy(up).toFixed(2)} and ${cy(down).toFixed(2)}`)
  }

  // The contact search sweeps along x; it must find what the old all-pairs
  // search found. A long row of bodies dropped together is the case where a
  // missed neighbour would show up as an overlap.
  {
    const w = new World()
    w.bounds = { minX: -40, maxX: 40, minY: 0, maxY: 14 }
    for (let i = 0; i < 40; i++) w.add(new SoftBody(disk(-36 + i * 1.85 + (i % 3) * 0.2, 1.5 + (i % 4) * 2.4, 0.85, 12)))
    let bad = 0
    for (let f = 0; f < 240; f++) { w.step(1 / 60); if (f % 4 === 0 && problems(audit(w)).length) bad++ }
    ok('forty bodies in a row, dropped in a heap, never overlap', bad === 0, `${bad} bad frames`)
  }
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
