import type { SoftBody } from '../core/SoftBody'
import type { Contact } from './NarrowPhase'

/**
 * Contact resolution, in two parts.
 *
 * Position level: mass-weighted projection along the contact normal. Solved LAST
 * in the constraint iteration so contacts win over shape matching — a body may end
 * the step off its goal shape, but never inside the floor.
 *
 * Velocity level: restitution and Coulomb friction impulses, applied after the
 * positions are final and the velocities have been derived from them.
 */

/** Effective inverse mass of the triangle side of a contact, at its barycentric anchor. */
function triInvMass(b: SoftBody, c: Contact): number {
  return (
    c.w0 * c.w0 * b.invMass[c.t0] +
    c.w1 * c.w1 * b.invMass[c.t1] +
    c.w2 * c.w2 * b.invMass[c.t2]
  )
}

/** Current separation along the frozen contact normal. Negative means penetrating. */
function separation(bodies: SoftBody[], c: Contact): number {
  const A = bodies[c.bi]
  const px = A.x[c.pi * 2], py = A.x[c.pi * 2 + 1]
  // Static wall: the plane through (ax, ay) does not move.
  if (c.bj < 0) return (px - c.ax) * c.nx + (py - c.ay) * c.ny
  const B = bodies[c.bj]
  const ax = B.x[c.t0 * 2] * c.w0 + B.x[c.t1 * 2] * c.w1 + B.x[c.t2 * 2] * c.w2
  const ay = B.x[c.t0 * 2 + 1] * c.w0 + B.x[c.t1 * 2 + 1] * c.w1 + B.x[c.t2 * 2 + 1] * c.w2
  return (px - ax) * c.nx + (py - ay) * c.ny
}

/**
 * @param maxCorrection largest distance one contact may move a particle in a single
 *   projection. Particle-vs-triangle resolution pushes out through the NEAREST edge,
 *   which for a deeply penetrating particle can be the wrong way out; without a cap,
 *   one such contact teleports a particle and the velocity update (Δx/h) turns that
 *   into an enormous velocity. Capping keeps a bad contact merely wrong, not explosive.
 *
 * @param load how many contacts touch each particle this substep, indexed by flat
 *   pool index. Corrections are divided by the busiest particle in the contact.
 *
 *   Without this, constraints stack: the solve is Gauss-Seidel, so each contact
 *   applies its FULL correction in turn, and a particle caught between sixteen
 *   overlapping triangles gets corrected sixteen times and is launched. Scaling
 *   by the contact load is the standard averaging fix. Both sides are scaled by
 *   the SAME factor, so the correction stays equal and opposite and momentum is
 *   still conserved.
 */
export function solveContactPositions(
  bodies: SoftBody[], contacts: Contact[], count: number, maxCorrection: number,
  load: Int32Array, relaxation: number, push: Float64Array,
): void {
  for (let i = 0; i < count; i++) {
    const c = contacts[i]
    const A = bodies[c.bi]
    const wA = A.invMass[c.pi]

    let sep = separation(bodies, c) - c.restSep
    if (sep >= 0) continue

    // A wall plane is exact and its normal is never ambiguous, so always resolve it
    // fully — capping here would let a diverging particle escape the world.
    if (c.bj < 0) {
      if (wA === 0) continue
      // Walls stay uncapped and unaveraged: the plane is exact, and a particle
      // cannot be pressed into two opposing walls hard enough to matter.
      const dx = -sep * c.nx * relaxation
      const dy = -sep * c.ny * relaxation
      A.x[c.pi * 2] += dx
      A.x[c.pi * 2 + 1] += dy
      push[(A.base + c.pi) * 2] += dx
      push[(A.base + c.pi) * 2 + 1] += dy
      c.lambdaN += -sep * relaxation
      continue
    }

    if (sep < -maxCorrection) sep = -maxCorrection

    const B = bodies[c.bj]
    const wB = triInvMass(B, c)
    const sum = wA + wB
    if (sum <= 1e-12) continue

    const bb = B.base
    const busiest = Math.max(
      load[A.base + c.pi],
      load[bb + c.t0], load[bb + c.t1], load[bb + c.t2],
    )
    const lambda = ((-sep / sum) / Math.max(1, busiest)) * relaxation
    c.lambdaN += lambda

    if (wA > 0) {
      const dx = c.nx * lambda * wA
      const dy = c.ny * lambda * wA
      A.x[c.pi * 2] += dx
      A.x[c.pi * 2 + 1] += dy
      push[(A.base + c.pi) * 2] += dx
      push[(A.base + c.pi) * 2 + 1] += dy
    }
    const shove = (idx: number, w: number) => {
      const im = B.invMass[idx]
      if (im === 0 || w === 0) return
      const dx = -c.nx * lambda * w * im
      const dy = -c.ny * lambda * w * im
      B.x[idx * 2] += dx
      B.x[idx * 2 + 1] += dy
      push[(B.base + idx) * 2] += dx
      push[(B.base + idx) * 2 + 1] += dy
    }
    shove(c.t0, c.w0)
    shove(c.t1, c.w1)
    shove(c.t2, c.w2)
  }
}

/** Relative velocity of the contact pair, particle minus barycentric triangle point. */
function relativeVelocity(bodies: SoftBody[], c: Contact, out: { x: number; y: number }): void {
  const A = bodies[c.bi]
  out.x = A.v[c.pi * 2]
  out.y = A.v[c.pi * 2 + 1]
  if (c.bj < 0) return
  const B = bodies[c.bj]
  out.x -= B.v[c.t0 * 2] * c.w0 + B.v[c.t1 * 2] * c.w1 + B.v[c.t2 * 2] * c.w2
  out.y -= B.v[c.t0 * 2 + 1] * c.w0 + B.v[c.t1 * 2 + 1] * c.w1 + B.v[c.t2 * 2 + 1] * c.w2
}

/** Change the relative velocity along (dx, dy) by `delta`, split by inverse mass. */
function applyImpulse(bodies: SoftBody[], c: Contact, dx: number, dy: number, delta: number): void {
  const A = bodies[c.bi]
  const wA = A.invMass[c.pi]
  const wB = c.bj < 0 ? 0 : triInvMass(bodies[c.bj], c)
  const sum = wA + wB
  if (sum <= 1e-12) return
  const j = delta / sum

  if (wA > 0) {
    A.v[c.pi * 2] += dx * j * wA
    A.v[c.pi * 2 + 1] += dy * j * wA
  }
  if (c.bj >= 0) {
    const B = bodies[c.bj]
    const kick = (idx: number, w: number) => {
      const im = B.invMass[idx]
      if (im === 0 || w === 0) return
      B.v[idx * 2] -= dx * j * w * im
      B.v[idx * 2 + 1] -= dy * j * w * im
    }
    kick(c.t0, c.w0)
    kick(c.t1, c.w1)
    kick(c.t2, c.w2)
  }
}

const rel = { x: 0, y: 0 }

export function solveContactVelocities(
  bodies: SoftBody[],
  contacts: Contact[],
  count: number,
  restitution: number,
  friction: number,
  h: number,
): void {
  for (let i = 0; i < count; i++) {
    const c = contacts[i]
    if (c.lambdaN <= 0) continue

    relativeVelocity(bodies, c, rel)
    const vn = rel.x * c.nx + rel.y * c.ny

    // Restitution: aim for the reflected approach speed recorded before the solve.
    // Skip it for slow contacts, otherwise resting bodies jitter forever.
    const bounceThreshold = 2 * 9.81 * h
    let target = 0
    if (restitution > 0 && -c.preVn > bounceThreshold) target = -restitution * c.preVn
    const dvn = target - vn
    if (dvn > 0) applyImpulse(bodies, c, c.nx, c.ny, dvn)

    if (friction <= 0) continue

    // Coulomb friction. The positional correction already applied is the closest
    // thing we have to a normal impulse; lambdaN/h converts it to a velocity budget.
    relativeVelocity(bodies, c, rel)
    let tx = -c.ny, ty = c.nx
    let vt = rel.x * tx + rel.y * ty
    if (vt < 0) { tx = -tx; ty = -ty; vt = -vt }
    if (vt < 1e-9) continue

    const budget = (friction * c.lambdaN) / h
    const dvt = -Math.min(vt, budget)
    if (dvt < 0) applyImpulse(bodies, c, tx, ty, dvt)
  }
}
