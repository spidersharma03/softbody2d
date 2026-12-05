/**
 * Geometry for the collision system: point-vs-segment distance, and a
 * conservative continuous test built on it.
 *
 * In 2D every collision between two outlines starts the same way: a vertex of
 * one touches an edge of the other. Two edges cannot begin to cross without an
 * endpoint passing through first. So "no vertex ever reaches an edge" is the
 * whole non-penetration guarantee, and point-vs-segment is the only primitive
 * the engine needs.
 */

/** Result of the last `pointSegment` call. Scratch — read it before calling again. */
export const seg = {
  /** distance from the point to the segment */
  d: 0,
  /** parameter of the closest point along the segment, clamped to [0, 1] */
  t: 0,
  /** e × (p − a): positive when the point is to the left of a→b */
  cross: 0,
  /** closest point on the segment */
  qx: 0,
  qy: 0,
}

export function pointSegment(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number,
): number {
  const ex = bx - ax, ey = by - ay
  const rx = px - ax, ry = py - ay
  const l2 = ex * ex + ey * ey
  let t = l2 > 1e-300 ? (rx * ex + ry * ey) / l2 : 0
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const qx = ax + ex * t, qy = ay + ey * t
  seg.t = t
  seg.cross = ex * ry - ey * rx
  seg.qx = qx
  seg.qy = qy
  seg.d = Math.hypot(px - qx, py - qy)
  return seg.d
}

/**
 * How far along a linear motion a point and a segment can travel before the
 * distance between them could drop below `floor`.
 *
 * Returns 1 when the whole motion is proven safe, otherwise a fraction t < 1
 * such that every time in [0, t] is safe. It never reports a time that is not.
 *
 * This is conservative advancement with a directional bound. Work in the frame
 * of the point, so only the segment moves. Take n, the unit direction from the
 * closest point on the segment to the point. For ANY point q on the segment,
 * |p − q| ≥ (p − q)·n, and (p − q)·n is linear along the segment, so it is
 * smallest at an endpoint:
 *
 *     distance(t) ≥ min( (p − a(t))·n , (p − b(t))·n )
 *
 * Both terms are linear in t because the endpoints move linearly. That gives a
 * time until which the distance provably stays above `floor`; step there, take
 * a fresh n, repeat. Motion that separates or slides (neither endpoint
 * approaching along n) is proven safe in a single step — which is what keeps
 * resting and sliding contact from being flagged as impacts.
 *
 * It is a root-free test: there is no polynomial to solve and no tolerance on a
 * root to get wrong. The only way it errs is by stopping early.
 *
 * @param from flat xy positions at the start of the motion
 * @param to   flat xy positions at the end
 * @param p, a, b  particle indices of the point and the segment's endpoints
 * @param floor the distance that must be kept; must not exceed the starting distance
 * @param d0 the starting distance, if the caller already has it. It buys a
 *   shortcut: a distance can close no faster than the endpoints move, so a pair
 *   that starts further above the floor than either endpoint travels is safe
 *   without looking at any geometry. Nearly every pair exits here.
 */
export function safeFraction(
  from: Float64Array, to: Float64Array,
  p: number, a: number, b: number,
  floor: number, d0 = -1,
): number {
  const p2 = p * 2, a2 = a * 2, b2 = b * 2
  const dpx = to[p2] - from[p2], dpy = to[p2 + 1] - from[p2 + 1]
  // segment endpoints relative to the point, and their relative motion
  const a0x = from[a2] - from[p2], a0y = from[a2 + 1] - from[p2 + 1]
  const b0x = from[b2] - from[p2], b0y = from[b2 + 1] - from[p2 + 1]
  const dax = to[a2] - from[a2] - dpx, day = to[a2 + 1] - from[a2 + 1] - dpy
  const dbx = to[b2] - from[b2] - dpx, dby = to[b2 + 1] - from[b2 + 1] - dpy

  // Nothing moved relative to anything: trivially safe.
  if (dax === 0 && day === 0 && dbx === 0 && dby === 0) return 1

  if (d0 > floor) {
    const room = d0 - floor
    const room2 = room * room
    if (dax * dax + day * day < room2 && dbx * dbx + dby * dby < room2) return 1
  }

  let t = 0
  for (let iter = 0; iter < 48; iter++) {
    const ax = a0x + dax * t, ay = a0y + day * t
    const bx = b0x + dbx * t, by = b0y + dby * t

    // closest point on the segment to the origin (the point)
    const ex = bx - ax, ey = by - ay
    const l2 = ex * ex + ey * ey
    let s = l2 > 1e-300 ? -(ax * ex + ay * ey) / l2 : 0
    if (s < 0) s = 0
    else if (s > 1) s = 1
    const qx = ax + ex * s, qy = ay + ey * s
    const d = Math.hypot(qx, qy)
    if (!(d > 1e-300)) return t

    // n points from the segment toward the point
    const nx = -qx / d, ny = -qy / d
    // (p − a)·n and (p − b)·n — both at least d
    const offA = -(ax * nx + ay * ny)
    const offB = -(bx * nx + by * ny)
    // rate at which each offset shrinks
    const rateA = dax * nx + day * ny
    const rateB = dbx * nx + dby * ny

    let step = Infinity
    if (rateA > 1e-14) step = (offA - floor) / rateA
    if (rateB > 1e-14) {
      const sb = (offB - floor) / rateB
      if (sb < step) step = sb
    }
    if (t + step >= 1) return 1
    if (!(step > 1e-9)) return t
    t += step
  }
  return t
}

/** Do the open segments (a, b) and (c, d) properly cross? Touching does not count. */
export function segmentsCross(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax)
  if ((d1 > 0) === (d2 > 0) || d1 === 0 || d2 === 0) return false
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx)
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx)
  if ((d3 > 0) === (d4 > 0) || d3 === 0 || d4 === 0) return false
  return true
}
