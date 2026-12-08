/**
 * Shape matching (Müller et al. 2005, "Meshless Deformations Based on Shape Matching").
 *
 * Pure functions — no state beyond the Cluster description that is built once from
 * the rest shape. Per step we find the best-fit transform of the rest shape onto the
 * current particles and produce a goal position for each particle. Because the goal
 * is always derived from the (rigid) rest shape, the body can never invert and the
 * scheme is unconditionally stable: no springs, no stiffness/timestep coupling.
 */

/** A group of particles matched together. A body has one global cluster, or many overlapping local ones. */
export interface Cluster {
  /** particle indices belonging to this cluster */
  idx: Int32Array
  /** rest positions relative to the cluster's rest centre of mass (2 per particle) */
  q: Float64Array
  /** Σ m over the cluster */
  totalMass: number
  /** inverse of Aqq = Σ m·q·qᵀ, row-major [a b; c d]; used by the linear-deformation goal */
  invAqq: [number, number, number, number]
}

/**
 * Build a cluster from a set of particle indices and the rest positions.
 * @param rest flat xy rest positions of all particles
 */
export function makeCluster(idx: ArrayLike<number>, rest: ArrayLike<number>, mass: ArrayLike<number>): Cluster {
  const n = idx.length
  const ids = new Int32Array(n)
  for (let i = 0; i < n; i++) ids[i] = idx[i]

  let mx = 0, my = 0, total = 0
  for (let i = 0; i < n; i++) {
    const p = ids[i]
    const m = mass[p]
    mx += rest[p * 2] * m
    my += rest[p * 2 + 1] * m
    total += m
  }
  const cx = mx / total, cy = my / total

  const q = new Float64Array(n * 2)
  let a = 0, b = 0, c = 0, d = 0 // Aqq
  for (let i = 0; i < n; i++) {
    const p = ids[i]
    const qx = rest[p * 2] - cx
    const qy = rest[p * 2 + 1] - cy
    q[i * 2] = qx
    q[i * 2 + 1] = qy
    const m = mass[p]
    a += m * qx * qx
    b += m * qx * qy
    c += m * qy * qx
    d += m * qy * qy
  }

  // Aqq is symmetric positive definite for any non-degenerate cluster, but a
  // collinear cluster makes it singular — fall back to identity there.
  const det = a * d - b * c
  const invAqq: [number, number, number, number] =
    Math.abs(det) > 1e-12
      ? [d / det, -b / det, -c / det, a / det]
      : [1, 0, 0, 1]

  return { idx: ids, q, totalMass: total, invAqq }
}

/** scratch for the goal transform, row-major [m00, m01, m10, m11] */
const T = new Float64Array(4)

/** Kept for callers that bound a transform themselves; the goal no longer needs it. */
export const MAX_GOAL_STRETCH = 2

/**
 * Below this fraction of its rest area a cluster's fit counts as crushed, and
 * its goal starts turning from "follow the deformation" to "be the rest shape".
 * Chosen by sweep: lower and bodies with the area constraint switched off sit
 * collapsed; higher and the takeover is abrupt enough to bounce them.
 */
export const FLAT_FIT = 0.55

/**
 * Clamp the singular values of a 2×2 matrix into [1/limit, limit].
 *
 * Uses the closed-form 2×2 SVD: write M in terms of
 *   e = (m₀₀+m₁₁)/2, f = (m₀₀−m₁₁)/2, g = (m₁₀+m₀₁)/2, h = (m₁₀−m₀₁)/2
 * then σ₁ = √(e²+h²) + √(f²+g²) and σ₂ = √(e²+h²) − √(f²+g²), with the two
 * rotations recovered from atan2(g, f) and atan2(h, e). Clamping σ and
 * rebuilding bounds the transform in every direction, not just in area.
 */
export function clampStretch(m: Float64Array, limit: number): void {
  // Writing M = R(φ)·diag(σ₁,σ₂)·R(θ)ᵀ and expanding gives
  //   e = (σ₁+σ₂)/2 · cos(φ−θ)      h = (σ₁+σ₂)/2 · sin(φ−θ)
  //   f = (σ₁−σ₂)/2 · cos(φ+θ)      g = (σ₁−σ₂)/2 · sin(φ+θ)
  // so the singular values and both angles fall straight out of two hypots and
  // two atan2s.
  const e = (m[0] + m[3]) * 0.5
  const f = (m[0] - m[3]) * 0.5
  const g = (m[2] + m[1]) * 0.5
  const h = (m[2] - m[1]) * 0.5

  const q = Math.hypot(e, h) // (σ₁+σ₂)/2
  const r = Math.hypot(f, g) // (σ₁−σ₂)/2
  const s1 = q + r
  const s2 = q - r

  const lo = 1 / limit
  if (s1 <= limit && s2 >= lo) return // already inside the band, leave it alone

  const c1 = Math.min(limit, Math.max(lo, s1))
  const c2 = Math.min(limit, Math.max(lo, s2))

  const diff = Math.atan2(h, e) // φ − θ
  const sum = Math.atan2(g, f)  // φ + θ
  const phi = (sum + diff) * 0.5
  const theta = (sum - diff) * 0.5
  const cp = Math.cos(phi), sp = Math.sin(phi)
  const ct = Math.cos(theta), st = Math.sin(theta)

  m[0] = c1 * cp * ct + c2 * sp * st
  m[1] = c1 * cp * st - c2 * sp * ct
  m[2] = c1 * sp * ct - c2 * cp * st
  m[3] = c1 * sp * st + c2 * cp * ct
}

/**
 * Match one cluster against the current positions and accumulate goal positions.
 *
 * @param beta blend toward the linear-deformation goal (0 = pure rotation/rigid,
 *             1 = the least-squares linear fit of the current shape).
 * @param goal  accumulator, flat xy, += weighted goal
 * @param goalW accumulator, += weight (a particle in several clusters averages them)
 * @param scale size of the goal shape relative to the rest shape — below 1 while
 *              a body is still growing into place
 */
export function matchCluster(
  cl: Cluster,
  x: Float64Array,
  mass: Float64Array,
  beta: number,
  goal: Float64Array,
  goalW: Float64Array,
  scale = 1,
): void {
  const ids = cl.idx
  const q = cl.q
  const n = ids.length

  // 1. current centre of mass
  let cx = 0, cy = 0
  for (let i = 0; i < n; i++) {
    const p = ids[i]
    const m = mass[p]
    cx += x[p * 2] * m
    cy += x[p * 2 + 1] * m
  }
  cx /= cl.totalMass
  cy /= cl.totalMass

  // 2. covariance A = Σ m·p·qᵀ  with p = x − c
  let a00 = 0, a01 = 0, a10 = 0, a11 = 0
  for (let i = 0; i < n; i++) {
    const p = ids[i]
    const m = mass[p]
    const px = x[p * 2] - cx
    const py = x[p * 2 + 1] - cy
    const qx = q[i * 2]
    const qy = q[i * 2 + 1]
    a00 += m * px * qx
    a01 += m * px * qy
    a10 += m * py * qx
    a11 += m * py * qy
  }

  // 3. best-fit rotation. In 2D the polar decomposition of A has a closed form:
  //    the rotation angle is atan2(A10 − A01, A00 + A11), so we just normalise
  //    that vector to get (cosθ, sinθ). No iterative polar decomposition needed.
  let co = a00 + a11
  let si = a10 - a01
  const len = Math.hypot(co, si)
  if (len > 1e-12) {
    co /= len
    si /= len
  } else {
    co = 1
    si = 0
  }

  // Goal transform: R, optionally blended with the linear transform T = A·Aqq⁻¹.
  let g00 = co, g01 = -si, g10 = si, g11 = co
  if (beta > 0) {
    const [i00, i01, i10, i11] = cl.invAqq
    let t00 = a00 * i00 + a01 * i10
    let t01 = a00 * i01 + a01 * i11
    let t10 = a10 * i00 + a11 * i10
    let t11 = a10 * i01 + a11 * i11

    // The linear goal is the least-squares fit itself, with no correction to its
    // area. Being a projection of where the particles already are, it cannot ask
    // any of them to move further than the body has actually been deformed, so
    // it cannot add energy.
    //
    // Müller's paper rescales the fit to unit determinant so that the goal keeps
    // the rest area. That makes the goal a lever: squeeze a body a little across
    // its thin axis and the rescaled goal lengthens the long axis by the aspect
    // ratio times as much, in one substep, at any speed. With the area
    // constraint inflating bodies to `pressure` at the same time the two fed
    // each other: a plank lying on the floor shrank to two thirds of its length
    // and stored enough strain to throw itself across the room when something
    // landed on it. Restoring the area by raising only the squashed axis was
    // tried and launches bent planks the same way. Area is the area
    // constraint's job; it does it locally and with a bounded step.
    //
    // `t` is measured against the size the body should be now, so a body still
    // growing into place is fitted as it is and scaled once, below.
    const inv = 1 / scale
    T[0] = t00 * inv; T[1] = t01 * inv; T[2] = t10 * inv; T[3] = t11 * inv
    const det = T[0] * T[3] - T[1] * T[2]
    if (Number.isFinite(det)) {
      // A fit that has lost half its area is a body being crushed, and one with
      // a negative determinant is a body turned inside out. Following either
      // would hold the body there, so the linear part fades out and the rigid
      // goal takes over. The fade is continuous: no small change of the
      // particles flips the goal.
      const k = det >= FLAT_FIT ? beta : det <= 0 ? 0 : beta * (det / FLAT_FIT)
      g00 = k * T[0] + (1 - k) * co
      g01 = k * T[1] + (1 - k) * -si
      g10 = k * T[2] + (1 - k) * si
      g11 = k * T[3] + (1 - k) * co
    }
  }

  if (scale !== 1) { g00 *= scale; g01 *= scale; g10 *= scale; g11 *= scale }

  // 4. goals g_i = G·q_i + c
  for (let i = 0; i < n; i++) {
    const p = ids[i]
    const qx = q[i * 2]
    const qy = q[i * 2 + 1]
    goal[p * 2] += g00 * qx + g01 * qy + cx
    goal[p * 2 + 1] += g10 * qx + g11 * qy + cy
    goalW[p] += 1
  }
}
