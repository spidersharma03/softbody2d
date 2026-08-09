import type { ParticlePool } from '../ParticlePool'
import type { ConstraintSet } from './Constraint'

/** Equality holds the angle; Max is an upper limit; Min is a lower limit. */
export const enum AngleKind {
  Equality = 0,
  /** only acts when the angle opens past rest — an upper joint stop */
  Max = 1,
  /** only acts when the angle closes below rest — a lower joint stop */
  Min = 2,
}

export interface AngleOptions {
  /** angle to hold, in radians; defaults to the angle at the moment of creation */
  rest?: number
  /** inverse stiffness. 0 is rigid; larger lets the hinge give. */
  compliance?: number
  kind?: AngleKind
}

/** Wrap to (−π, π] so the constraint always takes the short way round. */
function wrap(a: number): number {
  return a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2))
}

/**
 * The TURN angle at a hinge particle: how far the path a → b → c deviates from
 * going straight on.
 *
 * With u = b − a and v = c − b:
 *
 *   θ  = atan2(u×v, u·v)          0 when straight, ± when it turns
 *   C  = wrap(θ − rest)
 *   ∇a = (−uy,  ux) / |u|²
 *   ∇c = (−vy,  vx) / |v|²
 *   ∇b = −(∇a + ∇c)
 *
 * Measuring the turn rather than the included angle (u = a − b) matters more
 * than it looks. The included angle is π when straight, which is exactly the
 * branch cut of the wrap — so a straight chain sits on the discontinuity, rest
 * angles read as 3.14159, and a limit meant to stop hyperextension lands on the
 * wrong side of the wrap and drives the joint the wrong way. With the turn
 * angle, straight is 0, limits are symmetric about it, and the wrap is a long
 * way from anywhere useful.
 *
 * The 1/|u|² falloff is the part hand-derivation gets wrong: a particle further
 * from the hinge needs to move LESS to turn the joint by the same angle. ∇b is
 * not derived separately — translation invariance forces it, which is also the
 * cheapest correctness check available (Σ∇C = 0, so no momentum is invented).
 *
 * This one type covers three jobs. As an equality between three particles of the
 * same body it is a BENDING constraint. Between particles of different bodies it
 * is an angular joint. With Min/Max it is a joint limit — a knee that bends one
 * way only.
 */
export class AngleSet implements ConstraintSet {
  size = 0
  private cap = 0

  private bodies = new Int32Array(0)  // 3 per constraint
  private locals = new Int32Array(0)  // 3 per constraint
  private idx = new Int32Array(0)     // 3 resolved flat pool indices

  private rest = new Float64Array(0)
  private compliance = new Float64Array(0)
  private kind = new Uint8Array(0)
  private lambda = new Float64Array(0)
  private alive = new Uint8Array(0)

  private ensure(need: number): void {
    if (need <= this.cap) return
    let cap = Math.max(32, this.cap)
    while (cap < need) cap *= 2
    const gi3 = (src: Int32Array) => { const a = new Int32Array(cap * 3); a.set(src); return a }
    const gf = (src: Float64Array) => { const a = new Float64Array(cap); a.set(src); return a }
    const gu = (src: Uint8Array) => { const a = new Uint8Array(cap); a.set(src); return a }
    this.bodies = gi3(this.bodies)
    this.locals = gi3(this.locals)
    this.idx = gi3(this.idx)
    this.rest = gf(this.rest)
    this.compliance = gf(this.compliance)
    this.kind = gu(this.kind)
    this.lambda = gf(this.lambda)
    this.alive = gu(this.alive)
    this.cap = cap
  }

  /** @param bodyIds/locals/globals arrays of three, in order (a, hinge b, c) */
  add(
    bodyIds: [number, number, number],
    locals: [number, number, number],
    globals: [number, number, number],
    rest: number, compliance: number, kind: AngleKind,
  ): number {
    this.ensure(this.size + 1)
    const i = this.size++
    for (let k = 0; k < 3; k++) {
      this.bodies[i * 3 + k] = bodyIds[k]
      this.locals[i * 3 + k] = locals[k]
      this.idx[i * 3 + k] = globals[k]
    }
    this.rest[i] = rest
    this.compliance[i] = compliance
    this.kind[i] = kind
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
      for (let k = 0; k < 3; k++) if (this.bodies[i * 3 + k] === bodyId) this.alive[i] = 0
    }
  }

  reset(): void { this.lambda.fill(0, 0, this.size) }

  rebind(resolve: (bodyId: number, local: number) => number): void {
    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      for (let k = 0; k < 3; k++) {
        const g = resolve(this.bodies[i * 3 + k], this.locals[i * 3 + k])
        if (g < 0) { this.alive[i] = 0; break }
        this.idx[i * 3 + k] = g
      }
    }
  }

  /** Current turn angle at the hinge, in radians. Zero means a → b → c is straight. */
  static measure(pool: ParticlePool, a: number, b: number, c: number): number {
    const x = pool.x
    const ux = x[b * 2] - x[a * 2], uy = x[b * 2 + 1] - x[a * 2 + 1]
    const vx = x[c * 2] - x[b * 2], vy = x[c * 2 + 1] - x[b * 2 + 1]
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  }

  solve(pool: ParticlePool, h: number, maxCorrection: number): void {
    const x = pool.x
    const w = pool.invMass
    const invH2 = 1 / (h * h)

    for (let i = 0; i < this.size; i++) {
      if (!this.alive[i]) continue
      const a = this.idx[i * 3], b = this.idx[i * 3 + 1], c = this.idx[i * 3 + 2]
      const wa = w[a], wb = w[b], wc = w[c]
      if (wa + wb + wc <= 0) continue

      const ux = x[b * 2] - x[a * 2], uy = x[b * 2 + 1] - x[a * 2 + 1]
      const vx = x[c * 2] - x[b * 2], vy = x[c * 2 + 1] - x[b * 2 + 1]
      const uu = ux * ux + uy * uy
      const vv = vx * vx + vy * vy
      // A collapsed edge has no direction, so the angle is undefined.
      if (uu < 1e-12 || vv < 1e-12) continue

      const theta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
      const cErr = wrap(theta - this.rest[i])
      const k = this.kind[i]
      if (k === AngleKind.Max && cErr <= 0) continue
      if (k === AngleKind.Min && cErr >= 0) continue

      const gax = -uy / uu, gay = ux / uu
      const gcx = -vy / vv, gcy = vx / vv
      const gbx = -(gax + gcx), gby = -(gay + gcy)

      const denom =
        wa * (gax * gax + gay * gay) +
        wb * (gbx * gbx + gby * gby) +
        wc * (gcx * gcx + gcy * gcy)
      if (denom < 1e-12) continue

      const at = this.compliance[i] * invH2
      let dl = (-cErr - at * this.lambda[i]) / (denom + at)

      // Cap the largest particle move this projection would make.
      const move = Math.abs(dl) * Math.sqrt(Math.max(
        wa * wa * (gax * gax + gay * gay),
        wb * wb * (gbx * gbx + gby * gby),
        wc * wc * (gcx * gcx + gcy * gcy),
      ))
      if (move > maxCorrection) dl *= maxCorrection / move
      this.lambda[i] += dl

      if (wa > 0) { x[a * 2] += gax * dl * wa; x[a * 2 + 1] += gay * dl * wa }
      if (wb > 0) { x[b * 2] += gbx * dl * wb; x[b * 2 + 1] += gby * dl * wb }
      if (wc > 0) { x[c * 2] += gcx * dl * wc; x[c * 2 + 1] += gcy * dl * wc }
    }
  }

  /** Hinge particle of every live constraint, as a flat pool index — for drawing. */
  forEachLive(fn: (a: number, b: number, c: number) => void): void {
    for (let i = 0; i < this.size; i++) {
      if (this.alive[i]) fn(this.idx[i * 3], this.idx[i * 3 + 1], this.idx[i * 3 + 2])
    }
  }
}
