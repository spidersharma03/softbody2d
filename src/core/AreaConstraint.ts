/**
 * Single global area-preservation constraint (PBD).
 *
 * Shape matching alone lets a body lose area under sustained load — it happily
 * squashes flat because every particle is just pulled toward its own goal. One
 * scalar constraint C = A(x) − A₀ over the outline fixes that.
 *
 * A = ½ Σ (x_i × x_{i+1})   (shoelace)
 * ∂A/∂x_i = ½ (y_{i+1} − y_{i−1},  x_{i−1} − x_{i+1})
 */

let grad = new Float64Array(0)

export function solveArea(
  x: Float64Array,
  invMass: Float64Array,
  outline: Int32Array,
  restArea: number,
  stiffness: number,
  /** target area as a multiple of rest area — >1 inflates the body like a balloon */
  pressure: number,
): void {
  if (stiffness <= 0) return
  const n = outline.length
  if (n < 3) return
  if (grad.length < n * 2) grad = new Float64Array(n * 2)

  let area = 0
  for (let i = 0; i < n; i++) {
    const a = outline[i] * 2
    const b = outline[(i + 1) % n] * 2
    area += x[a] * x[b + 1] - x[b] * x[a + 1]
  }
  area *= 0.5

  const c = area - restArea * pressure
  if (c === 0) return

  // All gradients are evaluated against the SAME configuration, then applied
  // together — a Jacobi step. Evaluating them while x mutates would bias the
  // correction toward whichever vertex happened to be solved first.
  let denom = 0
  for (let i = 0; i < n; i++) {
    const p = outline[i]
    const prev = outline[(i + n - 1) % n] * 2
    const next = outline[(i + 1) % n] * 2
    const gx = 0.5 * (x[next + 1] - x[prev + 1])
    const gy = 0.5 * (x[prev] - x[next])
    grad[i * 2] = gx
    grad[i * 2 + 1] = gy
    denom += invMass[p] * (gx * gx + gy * gy)
  }
  if (denom < 1e-12) return

  const lambda = (c / denom) * stiffness
  for (let i = 0; i < n; i++) {
    const p = outline[i]
    const w = invMass[p]
    if (w === 0) continue
    x[p * 2] -= lambda * w * grad[i * 2]
    x[p * 2 + 1] -= lambda * w * grad[i * 2 + 1]
  }
}

/** Signed area of the outline in its current configuration. */
export function polygonArea(x: ArrayLike<number>, outline: ArrayLike<number>): number {
  let area = 0
  const n = outline.length
  for (let i = 0; i < n; i++) {
    const a = outline[i] * 2
    const b = outline[(i + 1) % n] * 2
    area += x[a] * x[b + 1] - x[b] * x[a + 1]
  }
  return area * 0.5
}
