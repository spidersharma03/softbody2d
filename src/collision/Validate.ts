import { pointSegment, segmentsCross } from './Proximity'

/**
 * Static overlap tests on whole outlines.
 *
 * The step itself never needs these: it starts from a state with no overlap and
 * the continuous test keeps it that way. They exist for the moments something
 * OUTSIDE the step changes positions — a body is added, teleported back to its
 * rest shape, or has particles written directly — and for the test suite, which
 * uses them as an independent referee.
 */

/** A closed outline over a set of points. `n` counts every point, not just the outline's. */
export interface Poly {
  x: ArrayLike<number>
  n: number
  outline: ArrayLike<number>
}

/** Even-odd point-in-polygon test against the outline. */
export function pointInPoly(px: number, py: number, poly: Poly): boolean {
  const o = poly.outline, x = poly.x
  let inside = false
  for (let i = 0, m = o.length, j = m - 1; i < m; j = i++) {
    const xi = x[o[i] * 2], yi = x[o[i] * 2 + 1]
    const xj = x[o[j] * 2], yj = x[o[j] * 2 + 1]
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function bounds(poly: Poly, out: Float64Array): void {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (let i = 0; i < poly.n; i++) {
    const px = poly.x[i * 2], py = poly.x[i * 2 + 1]
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  out[0] = minX; out[1] = minY; out[2] = maxX; out[3] = maxY
}

const boxA = new Float64Array(4)
const boxB = new Float64Array(4)

/** Smallest distance from any point of `A` to any outline edge of `B`. */
function pointsToEdges(A: Poly, B: Poly, stopBelow: number): number {
  let best = Infinity
  const o = B.outline, m = o.length
  for (let i = 0; i < A.n; i++) {
    const px = A.x[i * 2], py = A.x[i * 2 + 1]
    for (let e = 0; e < m; e++) {
      const a = o[e] * 2, b = o[(e + 1) % m] * 2
      const d = pointSegment(px, py, B.x[a], B.x[a + 1], B.x[b], B.x[b + 1])
      if (d < best) {
        best = d
        if (best < stopBelow) return best
      }
    }
  }
  return best
}

/**
 * Smallest gap between two bodies, or −1 when they overlap (outlines cross, or
 * one holds a point of the other).
 *
 * @param stopBelow stop measuring as soon as a gap smaller than this is found
 * @param skipBeyond bodies whose bounding boxes are further apart than this are
 *   not measured exactly; the box gap, a lower bound, is returned instead
 */
export function pairGap(A: Poly, B: Poly, stopBelow = 0, skipBeyond = stopBelow): number {
  bounds(A, boxA)
  bounds(B, boxB)
  const gx = Math.max(boxA[0] - boxB[2], boxB[0] - boxA[2])
  const gy = Math.max(boxA[1] - boxB[3], boxB[1] - boxA[3])
  const boxGap = Math.max(gx, gy)
  if (boxGap > skipBeyond && boxGap > 0) return boxGap

  const oa = A.outline, ob = B.outline
  const ma = oa.length, mb = ob.length
  for (let i = 0; i < ma; i++) {
    const a0 = oa[i] * 2, a1 = oa[(i + 1) % ma] * 2
    for (let j = 0; j < mb; j++) {
      const b0 = ob[j] * 2, b1 = ob[(j + 1) % mb] * 2
      if (segmentsCross(
        A.x[a0], A.x[a0 + 1], A.x[a1], A.x[a1 + 1],
        B.x[b0], B.x[b0 + 1], B.x[b1], B.x[b1 + 1],
      )) return -1
    }
  }
  for (let i = 0; i < A.n; i++) if (pointInPoly(A.x[i * 2], A.x[i * 2 + 1], B)) return -1
  for (let i = 0; i < B.n; i++) if (pointInPoly(B.x[i * 2], B.x[i * 2 + 1], A)) return -1

  const d1 = pointsToEdges(A, B, stopBelow)
  if (d1 < stopBelow) return d1
  const d2 = pointsToEdges(B, A, stopBelow)
  return d1 < d2 ? d1 : d2
}

/**
 * Smallest gap between an outline and itself, or −1 when it crosses itself.
 * Each point is measured against every outline edge it is not an endpoint of.
 *
 * @param rest optional rest positions. Two parts of an outline can sit closer
 *   together at rest than any fixed tolerance (a notch, a thin limb), so when
 *   this is given each gap is reported relative to its own rest value, capped at
 *   one: the result is then "the worst fraction of its rest clearance any pair
 *   has kept", and 1 means untouched.
 */
export function selfGap(A: Poly, rest?: ArrayLike<number>): number {
  const o = A.outline, m = o.length
  for (let i = 0; i < m; i++) {
    const a0 = o[i] * 2, a1 = o[(i + 1) % m] * 2
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue
      const b0 = o[j] * 2, b1 = o[(j + 1) % m] * 2
      if (segmentsCross(
        A.x[a0], A.x[a0 + 1], A.x[a1], A.x[a1 + 1],
        A.x[b0], A.x[b0 + 1], A.x[b1], A.x[b1 + 1],
      )) return -1
    }
  }
  let best = Infinity
  for (let i = 0; i < A.n; i++) {
    const px = A.x[i * 2], py = A.x[i * 2 + 1]
    for (let e = 0; e < m; e++) {
      const ia = o[e], ib = o[(e + 1) % m]
      if (ia === i || ib === i) continue
      let d = pointSegment(px, py, A.x[ia * 2], A.x[ia * 2 + 1], A.x[ib * 2], A.x[ib * 2 + 1])
      if (rest) {
        const r = pointSegment(
          rest[i * 2], rest[i * 2 + 1],
          rest[ia * 2], rest[ia * 2 + 1], rest[ib * 2], rest[ib * 2 + 1],
        )
        d = r > 1e-12 ? Math.min(1, d / r) : 1
      }
      if (d < best) best = d
    }
  }
  return best
}
