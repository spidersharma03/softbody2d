import type { ParticlePool } from '../ParticlePool'

/**
 * The constraint framework.
 *
 * Every constraint is a scalar function C(x) that should be zero (equality) or
 * non-negative (inequality), plus its gradient with respect to each particle it
 * touches. That is the ONLY thing a constraint type has to supply — the
 * projection maths below is identical for distance, angle, shear, bend, volume,
 * and anything else you add later.
 *
 * ── The XPBD projection ────────────────────────────────────────────────
 *
 *   α̃  = compliance / h²                  (compliance = inverse stiffness, m/N)
 *   Δλ = (−C − α̃·λ) / (Σ wᵢ|∇ᵢC|² + α̃)
 *   Δxᵢ = wᵢ · ∇ᵢC · Δλ
 *   λ += Δλ                                (reset once per substep)
 *
 * With compliance 0 this reduces exactly to classic PBD, and for a two-particle
 * distance constraint it reduces further to the familiar Verlet/Jakobsen
 * formula — the "simple" version is this one with the gradient pre-simplified.
 *
 * Why compliance rather than a raw stiffness factor: in classic PBD the
 * effective stiffness depends on how many iterations and substeps you run, so
 * moving the substeps slider silently changes the material. Compliance is a
 * physical constant; the same value behaves the same at any solver setting.
 *
 * ── Writing a new constraint type ──────────────────────────────────────
 *
 * 1. Write C(x) so that it is zero exactly when the constraint is satisfied.
 * 2. Differentiate it with respect to each participating particle.
 * 3. Check the invariants below. They catch almost every sign error.
 * 4. Store the constraint in FLAT TYPED ARRAYS and solve the whole set in one
 *    tight loop. One dispatch per set per iteration, not one per constraint.
 *
 * ── The invariants ─────────────────────────────────────────────────────
 *
 *   Σ ∇ᵢC = 0                     or the constraint invents linear momentum
 *   Σ (xᵢ − c) × ∇ᵢC = 0          or it invents angular momentum
 *
 * These are worth asserting in a test for every new type. A constraint that
 * fails the first one shows up as a body that accelerates itself across the
 * screen with nothing touching it. The second is what makes a three-particle
 * angle constraint's middle gradient forced: ∇b = −(∇a + ∇c).
 *
 * ── Sequencing ─────────────────────────────────────────────────────────
 *
 * Sets are solved Gauss-Seidel: corrections apply immediately, so a later
 * constraint sees the work of an earlier one. That converges considerably
 * faster than gathering everything and applying it at the end, at the cost of
 * being order-dependent. (Note this is a separate axis from the *gradient*
 * formulation — "Jacobian" describes the constraint, "Jacobi vs Gauss-Seidel"
 * describes the sweep.)
 */
export interface ConstraintSet {
  /** number of constraints, including any that have been dropped */
  readonly size: number

  /** Clear accumulated XPBD multipliers. Called once at the start of each substep. */
  reset(): void

  /** Drop every constraint in the set. */
  clear(): void

  /** Drop every constraint touching a body that is being removed. */
  removeForBody(bodyId: number): void

  /** How many constraints are still attached to live bodies. */
  readonly liveCount: number

  /**
   * One Gauss-Seidel sweep over the whole set.
   * @param maxCorrection furthest a single projection may move a particle; keeps a
   *   badly violated constraint from becoming a slingshot via Δx/h.
   */
  solve(pool: ParticlePool, h: number, maxCorrection: number): void

  /**
   * Re-resolve particle references after the pool has been rebuilt.
   * `resolve` maps (bodyId, localIndex) to a flat pool index, or −1 if that
   * body no longer exists — in which case the constraint is dropped.
   */
  rebind(resolve: (bodyId: number, local: number) => number): void
}

/**
 * Generic projection for a constraint over up to 4 particles.
 *
 * Use this when prototyping a new constraint type — it is the recipe above,
 * written out once. Hot constraint types should inline the same maths in their
 * own loop instead (see DistanceSet), because this signature needs caller-owned
 * scratch arrays and cannot be as tight.
 *
 * @param idx  flat pool indices of the participating particles
 * @param grad gradients, 2 per particle, in the same order as `idx`
 * @param c    the constraint value C(x)
 * @param lambda accumulated multiplier so far
 * @returns Δλ — add it to the caller's stored multiplier
 */
export function projectGeneric(
  pool: ParticlePool,
  idx: ArrayLike<number>,
  grad: ArrayLike<number>,
  count: number,
  c: number,
  compliance: number,
  lambda: number,
  h: number,
): number {
  const w = pool.invMass
  let denom = 0
  for (let k = 0; k < count; k++) {
    const gx = grad[k * 2], gy = grad[k * 2 + 1]
    denom += w[idx[k]] * (gx * gx + gy * gy)
  }
  const at = compliance / (h * h)
  denom += at
  if (denom < 1e-12) return 0

  const dl = (-c - at * lambda) / denom
  const x = pool.x
  for (let k = 0; k < count; k++) {
    const p = idx[k]
    const wi = w[p]
    if (wi === 0) continue
    x[p * 2] += grad[k * 2] * dl * wi
    x[p * 2 + 1] += grad[k * 2 + 1] * dl * wi
  }
  return dl
}
