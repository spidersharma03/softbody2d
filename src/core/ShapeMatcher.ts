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

/**
 * Match one cluster against the current positions and accumulate goal positions.
 *
 * @param beta blend toward the linear-deformation goal (0 = pure rotation/rigid,
 *             1 = full linear transform, area-normalised so it cannot inflate).
 * @param goal  accumulator, flat xy, += weighted goal
 * @param goalW accumulator, += weight (a particle in several clusters averages them)
 */
export function matchCluster(
  cl: Cluster,
  x: Float64Array,
  mass: Float64Array,
  beta: number,
  goal: Float64Array,
  goalW: Float64Array,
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
    // Normalise to unit determinant so the linear goal preserves area.
    const det = t00 * t11 - t01 * t10
    if (det > 1e-9) {
      const s = 1 / Math.sqrt(det)
      t00 *= s; t01 *= s; t10 *= s; t11 *= s
      g00 = beta * t00 + (1 - beta) * co
      g01 = beta * t01 + (1 - beta) * -si
      g10 = beta * t10 + (1 - beta) * si
      g11 = beta * t11 + (1 - beta) * co
    }
  }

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
