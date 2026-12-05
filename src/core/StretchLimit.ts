import type { SoftBody } from './SoftBody'

/**
 * A structural floor for the mesh, independent of shape-matching stiffness.
 *
 * Shape matching is the ONLY thing in this engine that says "these particles
 * belong to one object". Its strength is exactly α — so turning α down to 5%
 * does not merely make a body soft, it removes almost all of the object's
 * internal structure. Contacts, gravity and the area constraint keep acting on
 * individual particles at full strength, and with nothing to hold the mesh
 * together the particles drift apart. Measured on a 19-body pile at α = 0.05
 * with 4 iterations, the worst triangulation edge reached 106× its rest length.
 *
 * Clamping cannot fix that. A clamp bounds how far something moves in one step;
 * this is thousands of small, mutually inconsistent corrections accumulating
 * over thousands of substeps, and every one of them is individually tiny. Making
 * the clamp tighter only makes the body less able to respond to contacts, which
 * looks just as wrong. The failure is a MISSING CONSTRAINT, not an oversized step.
 *
 * So here is the missing constraint: an edge may not stretch past `maxStretch`
 * or compress below `minStretch` of its rest length. Both are INEQUALITIES, so
 * they are completely inactive in normal operation — a healthy body runs at
 * about 1.04× — and they never argue with shape matching or add stiffness. They
 * simply make shredding impossible.
 */
export function solveStretchLimits(
  b: SoftBody, maxStretch: number, minStretch: number, maxCorrection: number,
): void {
  const edges = b.edges
  if (edges.length === 0) return
  const x = b.x
  const w = b.invMass
  const rest = b.edgeRest
  const growth = b.growth

  for (let e = 0, k = 0; e < edges.length; e += 2, k++) {
    const i = edges[e], j = edges[e + 1]
    const wi = w[i], wj = w[j]
    const sum = wi + wj
    if (sum <= 0) continue

    const dx = x[i * 2] - x[j * 2]
    const dy = x[i * 2 + 1] - x[j * 2 + 1]
    const len = Math.sqrt(dx * dx + dy * dy)
    if (len < 1e-9) continue

    const r = rest[k] * growth
    const hi = r * maxStretch
    const lo = r * minStretch
    // Inactive in the normal range — this is a limit, not a spring.
    let target: number
    if (len > hi) target = hi
    else if (len < lo) target = lo
    else continue

    let corr = (len - target) / sum
    if (corr > maxCorrection) corr = maxCorrection
    else if (corr < -maxCorrection) corr = -maxCorrection

    const nx = dx / len, ny = dy / len
    if (wi > 0) { x[i * 2] -= nx * corr * wi; x[i * 2 + 1] -= ny * corr * wi }
    if (wj > 0) { x[j * 2] += nx * corr * wj; x[j * 2 + 1] += ny * corr * wj }
  }
}

/**
 * Which edges of each triangle lie on the body's boundary, as a 3-bit mask
 * (bit e = the edge from local vertex e to e+1).
 *
 * An edge shared by two triangles is INTERIOR. Pushing a contact out through one
 * leaves the particle still inside the body — next substep it is inside the
 * neighbouring triangle and gets pushed again, and the repeated corrections
 * inject energy and drive the body sideways. Measured on a four-box stack, 68%
 * of contacts were resolving onto interior edges, and the tower walked apart.
 * Only a boundary edge is a real way out.
 */
export function buildBoundaryMask(tris: ArrayLike<number>): Uint8Array {
  const count = new Map<number, number>()
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + ((e + 1) % 3)]
      const key = Math.min(a, b) * 1e6 + Math.max(a, b)
      count.set(key, (count.get(key) ?? 0) + 1)
    }
  }
  const mask = new Uint8Array(tris.length / 3)
  for (let t = 0; t < tris.length; t += 3) {
    let m = 0
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + ((e + 1) % 3)]
      if (count.get(Math.min(a, b) * 1e6 + Math.max(a, b)) === 1) m |= 1 << e
    }
    mask[t / 3] = m
  }
  return mask
}

/** Unique undirected edges of a triangulation, with their rest lengths. */
export function buildEdges(tris: ArrayLike<number>, rest: Float64Array): {
  edges: Uint32Array
  edgeRest: Float64Array
} {
  const seen = new Set<number>()
  const list: number[] = []
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + ((e + 1) % 3)]
      if (a === b) continue
      const lo = Math.min(a, b), hi = Math.max(a, b)
      const key = lo * 1e6 + hi
      if (seen.has(key)) continue
      seen.add(key)
      list.push(lo, hi)
    }
  }
  const edges = Uint32Array.from(list)
  const edgeRest = new Float64Array(edges.length / 2)
  for (let k = 0; k < edgeRest.length; k++) {
    const i = edges[k * 2], j = edges[k * 2 + 1]
    edgeRest[k] = Math.hypot(rest[i * 2] - rest[j * 2], rest[i * 2 + 1] - rest[j * 2 + 1])
  }
  return { edges, edgeRest }
}
