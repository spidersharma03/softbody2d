/**
 * Narrow phase: triangle-vs-triangle SAT, then contact generation that maps the
 * overlap back onto particles via barycentric weights.
 */

export interface Contact {
  /** body holding the colliding particle */
  bi: number
  pi: number
  /** body holding the triangle the particle is pressed into; −1 for a static wall */
  bj: number
  t0: number; t1: number; t2: number
  /** barycentric weights of the anchor point on that triangle */
  w0: number; w1: number; w2: number
  /** anchor point of the contact plane — static contacts only (bj === −1) */
  ax: number; ay: number
  /** unit normal; the direction the particle is pushed */
  nx: number; ny: number
  /** penetration at the moment of detection (recomputed while solving) */
  depth: number
  /**
   * Separation the contact is solved toward. Zero for ordinary contacts; the
   * edge-edge fallback uses it to encode an overlap the anchor geometry alone
   * cannot express.
   */
  restSep: number
  /** normal-relative velocity before the solve — drives restitution */
  preVn: number
  /** accumulated positional correction along the normal — the friction budget */
  lambdaN: number
}

export function makeContact(): Contact {
  return {
    bi: 0, pi: 0, bj: -1,
    t0: 0, t1: 0, t2: 0,
    w0: 0, w1: 0, w2: 0,
    ax: 0, ay: 0,
    nx: 0, ny: 0, depth: 0, restSep: 0, preVn: 0, lambdaN: 0,
  }
}

const EPS = 1e-12

/**
 * 2D triangle-vs-triangle SAT. Six candidate axes (one per edge); a separating
 * axis on any of them means no overlap.
 *
 * @param A flat [ax, ay, bx, by, cx, cy]
 * @param mtv receives the minimum translation vector, pointing from A toward B
 */
export function triTriSAT(
  A: Float64Array, B: Float64Array,
  mtv: { nx: number; ny: number; depth: number },
): boolean {
  let bestDepth = Infinity
  let bestX = 0, bestY = 0

  for (let tri = 0; tri < 2; tri++) {
    const T = tri === 0 ? A : B
    for (let e = 0; e < 3; e++) {
      const i0 = e * 2
      const i1 = ((e + 1) % 3) * 2
      const ex = T[i1] - T[i0]
      const ey = T[i1 + 1] - T[i0 + 1]
      let nx = -ey, ny = ex
      const len = Math.hypot(nx, ny)
      if (len < EPS) continue
      nx /= len; ny /= len

      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity
      for (let k = 0; k < 3; k++) {
        const pa = A[k * 2] * nx + A[k * 2 + 1] * ny
        if (pa < minA) minA = pa
        if (pa > maxA) maxA = pa
        const pb = B[k * 2] * nx + B[k * 2 + 1] * ny
        if (pb < minB) minB = pb
        if (pb > maxB) maxB = pb
      }

      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB)
      if (overlap <= 0) return false
      if (overlap < bestDepth) {
        bestDepth = overlap
        bestX = nx
        bestY = ny
      }
    }
  }

  // Orient the axis from A's centroid toward B's centroid.
  const acx = (A[0] + A[2] + A[4]) / 3, acy = (A[1] + A[3] + A[5]) / 3
  const bcx = (B[0] + B[2] + B[4]) / 3, bcy = (B[1] + B[3] + B[5]) / 3
  if ((bcx - acx) * bestX + (bcy - acy) * bestY < 0) {
    bestX = -bestX
    bestY = -bestY
  }

  mtv.nx = bestX
  mtv.ny = bestY
  mtv.depth = bestDepth
  return true
}

export interface PointHit {
  hit: boolean
  nx: number; ny: number
  depth: number
  w0: number; w1: number; w2: number
}

const scratchHit: PointHit = { hit: false, nx: 0, ny: 0, depth: 0, w0: 0, w1: 0, w2: 0 }

/**
 * Is the point inside triangle (a, b, c)? If so, report the way out: a BOUNDARY
 * edge of the body, its
 * outward normal, the depth, and the barycentric weights of the exit point (the
 * third weight is zero — the anchor sits on an edge).
 *
 * Which edge is not simply the nearest one. Near a corner, the geometrically
 * closest edge is often a SIDE face, and pushing out through it sends the
 * particle sideways. On a stack of boxes that is fatal: roughly half the contact
 * normals came out horizontal, and the tower walked itself apart and upward
 * instead of settling.
 *
 * Only boundary edges count. An edge shared with the neighbouring triangle is
 * interior, and pushing a particle onto one leaves it inside the body — see
 * buildBoundaryMask for what that did to a stack of boxes.
 *
 * Among the boundary edges, when the particle is moving, prefer one whose normal opposes
 * that motion — the face it actually came in through. `mvx, mvy` is the
 * particle's motion relative to the triangle over this substep. When there is no
 * meaningful motion the particle is resting, penetration is shallow, and the
 * nearest edge is the face it entered anyway, so the plain heuristic is used.
 */
export function pointInTriangle(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  mvx = 0, mvy = 0, boundaryMask = 7,
): PointHit {
  const out = scratchHit
  out.hit = false

  const d0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
  const d1 = (cx - bx) * (py - by) - (cy - by) * (px - bx)
  const d2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx)
  const hasNeg = d0 < 0 || d1 < 0 || d2 < 0
  const hasPos = d0 > 0 || d1 > 0 || d2 > 0
  if (hasNeg && hasPos) return out

  // Winding sign: the triangle may have inverted while the body deformed.
  const sign = d0 + d1 + d2 >= 0 ? 1 : -1

  const ds = [d0, d1, d2]
  const ex = [bx - ax, cx - bx, ax - cx]
  const ey = [by - ay, cy - by, ay - cy]
  const lens = [Math.hypot(ex[0], ey[0]), Math.hypot(ex[1], ey[1]), Math.hypot(ex[2], ey[2])]

  let best = Infinity
  let bestEdge = -1
  let opposed = Infinity
  let opposedEdge = -1
  const moving = mvx * mvx + mvy * mvy > 1e-12

  // A fully interior triangle has no real exit; fall back to any edge there.
  const mask = boundaryMask === 0 ? 7 : boundaryMask

  for (let e = 0; e < 3; e++) {
    if (lens[e] < EPS) continue
    if ((mask & (1 << e)) === 0) continue // interior edge: not a way out
    const dist = Math.abs(ds[e]) / lens[e]
    if (dist < best) { best = dist; bestEdge = e }
    if (!moving) continue
    // outward normal of this edge, same convention as the exit normal below
    const nx = (sign * ey[e]) / lens[e]
    const ny = (-sign * ex[e]) / lens[e]
    // normal opposes the motion => this is the face the particle came in through
    if (nx * mvx + ny * mvy < 0 && dist < opposed) { opposed = dist; opposedEdge = e }
  }
  if (opposedEdge >= 0) { bestEdge = opposedEdge; best = opposed }
  if (bestEdge < 0 || !isFinite(best)) return out

  // Endpoints of the nearest edge.
  const ex0 = bestEdge === 0 ? ax : bestEdge === 1 ? bx : cx
  const ey0 = bestEdge === 0 ? ay : bestEdge === 1 ? by : cy
  const ex1 = bestEdge === 0 ? bx : bestEdge === 1 ? cx : ax
  const ey1 = bestEdge === 0 ? by : bestEdge === 1 ? cy : ay

  const dx = ex1 - ex0, dy = ey1 - ey0
  const l2 = dx * dx + dy * dy
  let t = l2 > EPS ? ((px - ex0) * dx + (py - ey0) * dy) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t

  // Outward normal of a CCW edge (dx, dy) is (dy, −dx); flip for CW triangles.
  const invLen = 1 / Math.sqrt(l2 > EPS ? l2 : 1)
  out.nx = sign * dy * invLen
  out.ny = -sign * dx * invLen
  out.depth = best

  out.w0 = 0; out.w1 = 0; out.w2 = 0
  const wA = 1 - t, wB = t
  if (bestEdge === 0) { out.w0 = wA; out.w1 = wB }
  else if (bestEdge === 1) { out.w1 = wA; out.w2 = wB }
  else { out.w2 = wA; out.w0 = wB }

  out.hit = true
  return out
}

/**
 * Closest point on a triangle to an external point. Used for the edge-edge case,
 * where two triangles overlap but neither contains a vertex of the other.
 */
export function closestOnTriangle(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  out: { dist: number; w0: number; w1: number; w2: number },
): void {
  let best = Infinity
  out.w0 = 1; out.w1 = 0; out.w2 = 0

  for (let e = 0; e < 3; e++) {
    const x0 = e === 0 ? ax : e === 1 ? bx : cx
    const y0 = e === 0 ? ay : e === 1 ? by : cy
    const x1 = e === 0 ? bx : e === 1 ? cx : ax
    const y1 = e === 0 ? by : e === 1 ? cy : ay
    const dx = x1 - x0, dy = y1 - y0
    const l2 = dx * dx + dy * dy
    let t = l2 > EPS ? ((px - x0) * dx + (py - y0) * dy) / l2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const qx = x0 + dx * t, qy = y0 + dy * t
    const d = Math.hypot(px - qx, py - qy)
    if (d < best) {
      best = d
      out.w0 = 0; out.w1 = 0; out.w2 = 0
      const wA = 1 - t, wB = t
      if (e === 0) { out.w0 = wA; out.w1 = wB }
      else if (e === 1) { out.w1 = wA; out.w2 = wB }
      else { out.w2 = wA; out.w0 = wB }
    }
  }
  out.dist = best
}
