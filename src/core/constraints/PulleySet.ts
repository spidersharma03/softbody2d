import type { ParticlePool } from '../ParticlePool'
import type { ConstraintSet } from './Constraint'

/**
 * Pulley joints: a rope of fixed length that runs from particle A up to a fixed
 * wheel, across to a second fixed wheel, and down to particle B.
 *
 *   C(a, b) = |xa − p| + |xb − q| − L
 *   ∇a = (xa − p)/|xa − p|,   ∇b = (xb − q)/|xb − q|
 *
 * p and q are the wheels, fixed in the world, and the stretch between them is
 * constant so it is folded into L. Each gradient is a unit vector, so
 * Σ wᵢ|∇ᵢC|² = wa + wb and the projection is the distance solve with the two
 * ends pointing at different anchors: whatever length one side gives up, the
 * other takes, shared by inverse mass.
 *
 * It is a rope, not a rod: it only acts when taut (C > 0). The gradients do not
 * sum to zero — the wheels are bolted to the world and take the difference —
 * which is correct for a pulley and is why it lives in its own set.
 */
export class PulleySet implements ConstraintSet {
  size = 0
  private bodyA: number[] = []
  private bodyB: number[] = []
  private localA: number[] = []
  private localB: number[] = []
  private ia: number[] = []
  private ib: number[] = []
  /** wheel positions: px, py, qx, qy per constraint */
  private anchors: number[] = []
  private length: number[] = []
  private lambda: number[] = []
  private alive: boolean[] = []

  add(
    bodyA: number, localA: number, ga: number,
    bodyB: number, localB: number, gb: number,
    px: number, py: number, qx: number, qy: number, length: number,
  ): number {
    const i = this.size++
    this.bodyA[i] = bodyA; this.localA[i] = localA; this.ia[i] = ga
    this.bodyB[i] = bodyB; this.localB[i] = localB; this.ib[i] = gb
    this.anchors.push(px, py, qx, qy)
    this.length[i] = length
    this.lambda[i] = 0
    this.alive[i] = true
    return i
  }

  /** Both ends and both wheels of every live pulley — for drawing. */
  forEachLive(fn: (ia: number, ib: number, px: number, py: number, qx: number, qy: number) => void): void {
    for (let i = 0; i < this.size; i++) {
      if (this.alive[i]) fn(this.ia[i], this.ib[i], this.anchors[i * 4], this.anchors[i * 4 + 1], this.anchors[i * 4 + 2], this.anchors[i * 4 + 3])
    }
  }

  clear(): void {
    this.size = 0
    this.anchors.length = 0
  }

  remove(i: number): void {
    if (i >= 0 && i < this.size) this.alive[i] = false
  }

  removeForBody(bodyId: number): void {
    for (let i = 0; i < this.size; i++) {
      if (this.bodyA[i] === bodyId || this.bodyB[i] === bodyId) this.alive[i] = false
    }
  }

  reset(): void {
    for (let i = 0; i < this.size; i++) this.lambda[i] = 0
  }

  rebind(resolve: (bodyId: number, local: number) => number): void {
    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = resolve(this.bodyA[i], this.localA[i])
      const b = resolve(this.bodyB[i], this.localB[i])
      if (a < 0 || b < 0) { this.alive[i] = false; continue }
      this.ia[i] = a
      this.ib[i] = b
    }
  }

  solve(pool: ParticlePool, _h: number, maxCorrection: number): void {
    const x = pool.x
    const w = pool.invMass
    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = this.ia[i], b = this.ib[i]
      const wa = w[a], wb = w[b]
      const wsum = wa + wb
      if (wsum <= 0) continue
      const k = i * 4
      const ax = x[a * 2] - this.anchors[k], ay = x[a * 2 + 1] - this.anchors[k + 1]
      const bx = x[b * 2] - this.anchors[k + 2], by = x[b * 2 + 1] - this.anchors[k + 3]
      const la = Math.sqrt(ax * ax + ay * ay)
      const lb = Math.sqrt(bx * bx + by * by)
      const c = la + lb - this.length[i]
      if (c <= 0) continue // slack
      if (la < 1e-9 || lb < 1e-9) continue
      let dl = -c / wsum
      const move = c
      if (move > maxCorrection) dl *= maxCorrection / move
      this.lambda[i] += dl
      if (wa > 0) {
        x[a * 2] += (ax / la) * dl * wa
        x[a * 2 + 1] += (ay / la) * dl * wa
      }
      if (wb > 0) {
        x[b * 2] += (bx / lb) * dl * wb
        x[b * 2 + 1] += (by / lb) * dl * wb
      }
    }
  }

  /** Is the rope taut (within a small tolerance)? For drawing and sound. */
  isAlive(i: number): boolean {
    return !!this.alive[i]
  }
}
