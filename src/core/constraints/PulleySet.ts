import type { ParticlePool } from '../ParticlePool'
import type { ConstraintSet } from './Constraint'

export interface PulleyOptions {
  /** total rope length; defaults to the length at the moment of creation */
  length?: number
  /** mechanical advantage — how much rope the second side takes per unit of the first */
  ratio?: number
  compliance?: number
}

/**
 * A rope of fixed total length running over two pulleys.
 *
 * Four particles: the two loads (a, b) and the two pulley anchors (p, q), which
 * are normally pinned. The rope cannot stretch, so
 *
 *   C = |a − p| + ratio·|b − q| − length
 *
 * and the gradients are the two rope directions:
 *
 *   ∇a = n₁,  ∇p = −n₁,  ∇b = ratio·n₂,  ∇q = −ratio·n₂
 *
 * They sum to zero, so momentum is conserved. `ratio` is the mechanical
 * advantage: at 2, the second load moves half as far as the first and feels
 * twice the force, which is exactly what a block and tackle does.
 *
 * This is the first constraint here that is not a simple pairwise relation — it
 * couples two separate distances into one scalar — which makes it a good test of
 * whether the framework really is general.
 */
export class PulleySet implements ConstraintSet {
  size = 0
  private cap = 0

  private bodies = new Int32Array(0) // 4 per constraint: a, p, b, q
  private locals = new Int32Array(0)
  private idx = new Int32Array(0)

  private length = new Float64Array(0)
  private ratio = new Float64Array(0)
  private compliance = new Float64Array(0)
  private lambda = new Float64Array(0)
  private alive = new Uint8Array(0)

  private ensure(need: number): void {
    if (need <= this.cap) return
    let cap = Math.max(16, this.cap)
    while (cap < need) cap *= 2
    const gi4 = (src: Int32Array) => { const a = new Int32Array(cap * 4); a.set(src); return a }
    const gf = (src: Float64Array) => { const a = new Float64Array(cap); a.set(src); return a }
    this.bodies = gi4(this.bodies)
    this.locals = gi4(this.locals)
    this.idx = gi4(this.idx)
    this.length = gf(this.length)
    this.ratio = gf(this.ratio)
    this.compliance = gf(this.compliance)
    this.lambda = gf(this.lambda)
    const au = new Uint8Array(cap); au.set(this.alive); this.alive = au
    this.cap = cap
  }

  /** @param order a, pulleyA, b, pulleyB */
  add(
    bodyIds: [number, number, number, number],
    locals: [number, number, number, number],
    globals: [number, number, number, number],
    length: number, ratio: number, compliance: number,
  ): number {
    this.ensure(this.size + 1)
    const i = this.size++
    for (let k = 0; k < 4; k++) {
      this.bodies[i * 4 + k] = bodyIds[k]
      this.locals[i * 4 + k] = locals[k]
      this.idx[i * 4 + k] = globals[k]
    }
    this.length[i] = length
    this.ratio[i] = ratio
    this.compliance[i] = compliance
    this.lambda[i] = 0
    this.alive[i] = 1
    return i
  }

  get liveCount(): number {
    let n = 0
    for (let i = 0; i < this.size; i++) if (this.alive[i]) n++
    return n
  }

  clear(): void { this.size = 0 }

  removeForBody(bodyId: number): void {
    for (let i = 0; i < this.size; i++) {
      for (let k = 0; k < 4; k++) if (this.bodies[i * 4 + k] === bodyId) this.alive[i] = 0
    }
  }

  reset(): void { this.lambda.fill(0, 0, this.size) }

  rebind(resolve: (bodyId: number, local: number) => number): void {
    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      for (let k = 0; k < 4; k++) {
        const g = resolve(this.bodies[i * 4 + k], this.locals[i * 4 + k])
        if (g < 0) { this.alive[i] = 0; break }
        this.idx[i * 4 + k] = g
      }
    }
  }

  /** Total rope length currently paid out. */
  static measure(pool: ParticlePool, a: number, p: number, b: number, q: number, ratio: number): number {
    const x = pool.x
    return Math.hypot(x[a * 2] - x[p * 2], x[a * 2 + 1] - x[p * 2 + 1]) +
      ratio * Math.hypot(x[b * 2] - x[q * 2], x[b * 2 + 1] - x[q * 2 + 1])
  }

  solve(pool: ParticlePool, h: number, maxCorrection: number): void {
    const x = pool.x
    const w = pool.invMass
    const invH2 = 1 / (h * h)

    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = this.idx[i * 4], p = this.idx[i * 4 + 1]
      const b = this.idx[i * 4 + 2], q = this.idx[i * 4 + 3]

      let n1x = x[a * 2] - x[p * 2], n1y = x[a * 2 + 1] - x[p * 2 + 1]
      let n2x = x[b * 2] - x[q * 2], n2y = x[b * 2 + 1] - x[q * 2 + 1]
      const l1 = Math.hypot(n1x, n1y)
      const l2 = Math.hypot(n2x, n2y)
      if (l1 < 1e-9 || l2 < 1e-9) continue
      n1x /= l1; n1y /= l1
      n2x /= l2; n2y /= l2

      const r = this.ratio[i]
      const cErr = l1 + r * l2 - this.length[i]

      const wa = w[a], wp = w[p], wb = w[b], wq = w[q]
      const denom = wa + wp + (wb + wq) * r * r
      if (denom < 1e-12) continue

      const at = this.compliance[i] * invH2
      let dl = (-cErr - at * this.lambda[i]) / (denom + at)
      const move = Math.abs(dl) * Math.max(wa, wp, (wb + wq) * r)
      if (move > maxCorrection) dl *= maxCorrection / move
      this.lambda[i] += dl

      if (wa > 0) { x[a * 2] += n1x * dl * wa; x[a * 2 + 1] += n1y * dl * wa }
      if (wp > 0) { x[p * 2] -= n1x * dl * wp; x[p * 2 + 1] -= n1y * dl * wp }
      if (wb > 0) { x[b * 2] += n2x * dl * r * wb; x[b * 2 + 1] += n2y * dl * r * wb }
      if (wq > 0) { x[q * 2] -= n2x * dl * r * wq; x[q * 2 + 1] -= n2y * dl * r * wq }
    }
  }

  /** Both rope segments of every live pulley — for drawing. */
  forEachLive(fn: (a: number, p: number, b: number, q: number) => void): void {
    for (let i = 0; i < this.size; i++) {
      if (this.alive[i]) fn(this.idx[i * 4], this.idx[i * 4 + 1], this.idx[i * 4 + 2], this.idx[i * 4 + 3])
    }
  }
}
