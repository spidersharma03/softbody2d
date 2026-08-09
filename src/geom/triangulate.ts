/**
 * Ear-clipping triangulation for simple polygons.
 *
 * The rest shape is triangulated ONCE. Topology never changes afterwards, so the
 * triangles stay valid (as a cover of the body) no matter how the body deforms —
 * that is the whole point of strategy A in PLAN.md.
 */

/** Signed area of the polygon described by `indices` into the flat `pts` array. */
export function signedArea(pts: ArrayLike<number>, indices: ArrayLike<number>): number {
  let a = 0
  for (let i = 0, n = indices.length; i < n; i++) {
    const i0 = indices[i] * 2
    const i1 = indices[(i + 1) % n] * 2
    a += pts[i0] * pts[i1 + 1] - pts[i1] * pts[i0 + 1]
  }
  return a * 0.5
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

function pointInTri(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
): boolean {
  const d1 = cross(ax, ay, bx, by, px, py)
  const d2 = cross(bx, by, cx, cy, px, py)
  const d3 = cross(cx, cy, ax, ay, px, py)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

/**
 * Triangulate a simple polygon by ear clipping.
 * @param pts flat xy coordinates of ALL particles
 * @param indices ordered outline indices into `pts`
 * @returns flat triples of indices, wound counter-clockwise
 */
export function earClip(pts: ArrayLike<number>, indices: number[]): number[] {
  const n = indices.length
  if (n < 3) return []

  // Work on a CCW copy so the ear test has a single orientation to worry about.
  const poly = indices.slice()
  if (signedArea(pts, poly) < 0) poly.reverse()

  const out: number[] = []
  let guard = poly.length * poly.length + 16

  while (poly.length > 3 && guard-- > 0) {
    let clipped = false

    for (let i = 0; i < poly.length; i++) {
      const ia = poly[(i + poly.length - 1) % poly.length]
      const ib = poly[i]
      const ic = poly[(i + 1) % poly.length]
      const ax = pts[ia * 2], ay = pts[ia * 2 + 1]
      const bx = pts[ib * 2], by = pts[ib * 2 + 1]
      const cx = pts[ic * 2], cy = pts[ic * 2 + 1]

      // Reflex vertex (or degenerate) — not an ear.
      if (cross(ax, ay, bx, by, cx, cy) <= 0) continue

      // An ear may not contain any other vertex of the polygon.
      let contains = false
      for (let j = 0; j < poly.length; j++) {
        const ij = poly[j]
        if (ij === ia || ij === ib || ij === ic) continue
        if (pointInTri(pts[ij * 2], pts[ij * 2 + 1], ax, ay, bx, by, cx, cy)) {
          contains = true
          break
        }
      }
      if (contains) continue

      out.push(ia, ib, ic)
      poly.splice(i, 1)
      clipped = true
      break
    }

    // Degenerate polygon (collinear run): fall back to a fan so we always return a cover.
    if (!clipped) break
  }

  if (poly.length === 3) {
    out.push(poly[0], poly[1], poly[2])
  } else if (poly.length > 3) {
    for (let i = 1; i < poly.length - 1; i++) out.push(poly[0], poly[i], poly[i + 1])
  }

  return out
}

/** Fan triangulation from a hub particle to a closed ring — used for disks. */
export function fanFromHub(hub: number, ring: number[]): number[] {
  const out: number[] = []
  for (let i = 0, n = ring.length; i < n; i++) {
    out.push(hub, ring[i], ring[(i + 1) % n])
  }
  return out
}
