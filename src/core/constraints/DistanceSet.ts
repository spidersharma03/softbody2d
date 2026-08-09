import type { ParticlePool } from '../ParticlePool'
import type { ConstraintSet } from './Constraint'

/**
 * How a distance constraint behaves when the measured length differs from rest.
 *
 * `Equality` holds the length exactly — a rigid link or, with rest 0, a pin.
 * The inequality kinds only act in one direction, which is what you want for
 * limits: a rope that goes slack, or a spacer that resists being squashed but
 * not being pulled apart.
 */
export const enum DistanceKind {
  Equality = 0,
  /** only acts when stretched past rest — a rope or a max-stretch safety */
  Max = 1,
  /** only acts when squashed below rest — a spacer or minimum separation */
  Min = 2,
}

export interface DistanceOptions {
  /** length to hold; defaults to the separation at the moment of creation */
  rest?: number
  /** inverse stiffness in m/N. 0 is rigid; larger is springier. */
  compliance?: number
  /**
   * Damping along the constraint direction. With a non-zero compliance this
   * turns the link into a spring-damper: compliance sets how far it gives,
   * damping sets how quickly it stops ringing. Ignored when compliance is 0,
   * since a rigid link has no oscillation to damp.
   */
  damping?: number
  kind?: DistanceKind
}

/**
 * A batch of distance constraints, stored as flat parallel arrays.
 *
 * C(a, b) = |xa − xb| − rest
 * ∇a = n,  ∇b = −n     where n = (xa − xb)/|xa − xb|
 *
 * The gradients sum to zero, so the constraint conserves momentum: whatever it
 * does to one end it does equal and opposite to the other, scaled by inverse
 * mass. With Σwᵢ|∇ᵢ|² = wa + wb the projection collapses to the classic
 * position-based distance solve.
 *
 * Endpoints are stored twice: as (bodyId, local) so they survive a pool rebuild,
 * and as resolved flat indices so the solve loop is a single indirection.
 */
export class DistanceSet implements ConstraintSet {
  size = 0
  private cap = 0

  // authoring references — stable across pool rebuilds
  private bodyA = new Int32Array(0)
  private bodyB = new Int32Array(0)
  private localA = new Int32Array(0)
  private localB = new Int32Array(0)

  // resolved flat pool indices — what the solver actually reads
  private ia = new Int32Array(0)
  private ib = new Int32Array(0)

  private rest = new Float64Array(0)
  private compliance = new Float64Array(0)
  private damping = new Float64Array(0)
  private kind = new Uint8Array(0)
  private lambda = new Float64Array(0)
  private alive = new Uint8Array(0)

  private ensure(need: number): void {
    if (need <= this.cap) return
    let cap = Math.max(32, this.cap)
    while (cap < need) cap *= 2
    const gi = (src: Int32Array) => { const a = new Int32Array(cap); a.set(src); return a }
    const gf = (src: Float64Array) => { const a = new Float64Array(cap); a.set(src); return a }
    const gu = (src: Uint8Array) => { const a = new Uint8Array(cap); a.set(src); return a }
    this.bodyA = gi(this.bodyA); this.bodyB = gi(this.bodyB)
    this.localA = gi(this.localA); this.localB = gi(this.localB)
    this.ia = gi(this.ia); this.ib = gi(this.ib)
    this.rest = gf(this.rest); this.compliance = gf(this.compliance)
    this.damping = gf(this.damping)
    this.kind = gu(this.kind); this.alive = gu(this.alive)
    this.lambda = gf(this.lambda)
    this.cap = cap
  }

  /**
   * @param ga flat pool index of the first particle (already resolved)
   * @param gb flat pool index of the second
   * @returns the constraint's index in this set
   */
  add(
    bodyA: number, localA: number, ga: number,
    bodyB: number, localB: number, gb: number,
    rest: number, compliance: number, kind: DistanceKind, damping = 0,
  ): number {
    this.ensure(this.size + 1)
    const i = this.size++
    this.bodyA[i] = bodyA; this.localA[i] = localA; this.ia[i] = ga
    this.bodyB[i] = bodyB; this.localB[i] = localB; this.ib[i] = gb
    this.rest[i] = rest
    this.compliance[i] = compliance
    this.damping[i] = damping
    this.kind[i] = kind
    this.lambda[i] = 0
    this.alive[i] = 1
    return i
  }

  /** Number of constraints that are still connected to live bodies. */
  get liveCount(): number {
    let n = 0
    for (let i = 0; i < this.size; i++) if (this.alive[i]) n++
    return n
  }

  clear(): void {
    this.size = 0
  }

  /** Drop every constraint that touches this body. */
  removeForBody(bodyId: number): void {
    for (let i = 0; i < this.size; i++) {
      if (this.bodyA[i] === bodyId || this.bodyB[i] === bodyId) this.alive[i] = 0
    }
  }

  reset(): void {
    this.lambda.fill(0, 0, this.size)
  }

  rebind(resolve: (bodyId: number, local: number) => number): void {
    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = resolve(this.bodyA[i], this.localA[i])
      const b = resolve(this.bodyB[i], this.localB[i])
      if (a < 0 || b < 0) {
        this.alive[i] = 0
        continue
      }
      this.ia[i] = a
      this.ib[i] = b
    }
  }

  /**
   * @param maxCorrection furthest one constraint may move a particle in a single
   *   projection. A rigid constraint removes its entire error in one go, so a joint
   *   created far from its rest length (or a body teleported away from one) becomes
   *   a slingshot: the position jump turns into Δx/h of velocity. Capping spreads
   *   the repair over a few substeps instead.
   */
  solve(pool: ParticlePool, h: number, maxCorrection: number): void {
    const x = pool.x
    const prev = pool.prev
    const w = pool.invMass
    const invH2 = 1 / (h * h)

    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = this.ia[i]
      const b = this.ib[i]
      const wa = w[a]
      const wb = w[b]
      const wsum = wa + wb
      if (wsum <= 0) continue // both ends pinned — nothing to solve

      const dx = x[a * 2] - x[b * 2]
      const dy = x[a * 2 + 1] - x[b * 2 + 1]
      const len = Math.sqrt(dx * dx + dy * dy)
      if (len < 1e-9) continue // direction is undefined; already coincident

      const c = len - this.rest[i]
      const k = this.kind[i]
      if (k === DistanceKind.Max && c <= 0) continue // slack
      if (k === DistanceKind.Min && c >= 0) continue // already far enough apart

      const nx = dx / len
      const ny = dy / len

      const at = this.compliance[i] * invH2

      // XPBD damped constraint. gamma folds a velocity term into the projection:
      // the numerator gains the motion already made along the constraint this
      // substep, so the link resists opening and closing rather than only being
      // in the wrong place. gamma is zero for a rigid link, which has nothing to
      // damp, and the whole thing reduces to the undamped form.
      const gamma = at > 0 ? (at * this.damping[i]) / h : 0
      let numer = -c - at * this.lambda[i]
      let denom = wsum + at
      if (gamma > 0) {
        const dax = x[a * 2] - prev[a * 2], day = x[a * 2 + 1] - prev[a * 2 + 1]
        const dbx = x[b * 2] - prev[b * 2], dby = x[b * 2 + 1] - prev[b * 2 + 1]
        numer -= gamma * (nx * (dax - dbx) + ny * (day - dby))
        denom = (1 + gamma) * wsum + at
      }
      let dl = numer / denom

      // dl is a Lagrange multiplier; dl * wsum is the distance the pair closes.
      const move = Math.abs(dl) * wsum
      if (move > maxCorrection) dl *= maxCorrection / move
      this.lambda[i] += dl

      if (wa > 0) {
        x[a * 2] += nx * dl * wa
        x[a * 2 + 1] += ny * dl * wa
      }
      if (wb > 0) {
        x[b * 2] -= nx * dl * wb
        x[b * 2 + 1] -= ny * dl * wb
      }
    }
  }

  /** Endpoints of every live constraint, as flat pool indices — for drawing. */
  forEachLive(fn: (ia: number, ib: number, kind: DistanceKind) => void): void {
    for (let i = 0; i < this.size; i++) {
      if (this.alive[i]) fn(this.ia[i], this.ib[i], this.kind[i] as DistanceKind)
    }
  }
}
