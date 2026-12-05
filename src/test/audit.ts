/**
 * An independent referee for the two promises the engine makes: nothing
 * overlaps, and nothing blows up.
 *
 * It shares no state with the step. It looks only at particle positions and
 * re-derives everything with the static tests in collision/Validate, so a bug
 * in the contact list or the continuous test cannot hide itself here.
 */
import { polygonArea } from '../core/AreaConstraint'
import type { SoftBody } from '../core/SoftBody'
import type { World } from '../core/World'
import { pairGap, selfGap, type Poly } from '../collision/Validate'

export interface Audit {
  /** pairs of bodies whose outlines cross, or where one holds a point of the other */
  overlaps: number
  /** bodies whose own outline crosses itself (only counted while self collision is on) */
  selfCrossings: number
  /** smallest gap between any two bodies */
  minGap: number
  /** particles outside the world */
  escaped: number
  nonFinite: number
  /** bodies whose outline has turned inside out */
  inverted: number
  /** fastest particle */
  peakSpeed: number
  /** smallest and largest area relative to rest */
  minArea: number
  maxArea: number
}

const poly = (b: SoftBody): Poly => ({ x: b.x, n: b.n, outline: b.outline })

export function audit(world: World): Audit {
  const out: Audit = {
    overlaps: 0, selfCrossings: 0, minGap: Infinity, escaped: 0, nonFinite: 0,
    inverted: 0, peakSpeed: 0, minArea: Infinity, maxArea: -Infinity,
  }
  const bounds = world.bounds
  const bodies = world.bodies

  for (const b of bodies) {
    for (let i = 0; i < b.n; i++) {
      const px = b.x[i * 2], py = b.x[i * 2 + 1]
      const vx = b.v[i * 2], vy = b.v[i * 2 + 1]
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(vx) || !Number.isFinite(vy)) {
        out.nonFinite++
        continue
      }
      if (px < bounds.minX - 1e-9 || px > bounds.maxX + 1e-9 ||
          py < bounds.minY - 1e-9 || py > bounds.maxY + 1e-9) out.escaped++
      const sp = Math.hypot(vx, vy)
      if (sp > out.peakSpeed) out.peakSpeed = sp
    }
    const ratio = polygonArea(b.x, b.outline) / b.restArea
    if (ratio < out.minArea) out.minArea = ratio
    if (ratio > out.maxArea) out.maxArea = ratio
    if (world.params.selfCollision && !b.selfTangled) {
      if (ratio <= 0) out.inverted++
      if (!(selfGap(poly(b)) > 0)) out.selfCrossings++
    }
  }
  if (out.nonFinite > 0) return out

  for (let i = 0; i < bodies.length; i++) {
    const A = poly(bodies[i])
    for (let j = i + 1; j < bodies.length; j++) {
      // fixed bodies never collide with each other; level geometry is built from slabs that touch
      if (bodies[i].isStatic && bodies[j].isStatic) continue
      // pairs the collision filter excludes are allowed to overlap
      if (!bodies[i].collidesWith(bodies[j])) continue
      const g = pairGap(A, poly(bodies[j]), 0, 0.25)
      if (g < 0) out.overlaps++
      else if (g < out.minGap) out.minGap = g
    }
  }
  return out
}

/** One line per broken promise; empty when the state is sound. */
export function problems(a: Audit): string[] {
  const why: string[] = []
  if (a.nonFinite) why.push(`${a.nonFinite} non-finite`)
  if (a.overlaps) why.push(`${a.overlaps} overlapping pair(s)`)
  if (a.selfCrossings) why.push(`${a.selfCrossings} self-crossing`)
  if (a.inverted) why.push(`${a.inverted} inverted`)
  if (a.escaped) why.push(`${a.escaped} escaped`)
  if (!(a.minGap > 0)) why.push(`gap ${a.minGap}`)
  return why
}
