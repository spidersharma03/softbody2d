/**
 * Contiguous storage for every particle in the world.
 *
 * Bodies used to own their particle arrays outright. Constraints between two
 * bodies made that awkward: a joint would have to carry (body, particle) pairs
 * and pay a double indirection on every access. Here the world owns one flat set
 * of arrays, each body is handed a range, and a constraint is just a pair of
 * integers.
 *
 * Bodies still see their own particles through `subarray` VIEWS with local
 * indexing, so body-local code (shape matching, area, rendering) is unchanged.
 * The views alias the same memory — writing through a view writes to the pool.
 *
 * The catch: growing the pool reallocates, which leaves every existing view
 * pointing at the old buffer. `version` ticks on every reallocation so the world
 * knows to refresh them.
 */
export class ParticlePool {
  /** positions, 2 per particle */
  x = new Float64Array(0)
  /** positions at the start of the current substep */
  prev = new Float64Array(0)
  /**
   * positions at the end of the last step — the last state the world checked
   * for overlap. Anything that differs from it at the start of a step was
   * changed from outside and has to be checked before it is trusted.
   */
  safe = new Float64Array(0)
  v = new Float64Array(0)
  mass = new Float64Array(0)
  invMass = new Float64Array(0)

  /** particles currently allocated */
  count = 0
  /** bumped whenever the backing arrays are replaced — views must be refreshed */
  version = 0

  private capacity = 0

  /** Reserve `n` consecutive particles and return the index of the first. */
  alloc(n: number): number {
    const base = this.count
    this.grow(this.count + n)
    this.count += n
    return base
  }

  /** Drop every allocation. Buffers are kept for reuse. */
  clear(): void {
    this.count = 0
  }

  private grow(need: number): void {
    if (need <= this.capacity) return
    let cap = Math.max(64, this.capacity)
    while (cap < need) cap *= 2

    const live = this.count
    const x = new Float64Array(cap * 2)
    const prev = new Float64Array(cap * 2)
    const safe = new Float64Array(cap * 2)
    const v = new Float64Array(cap * 2)
    const mass = new Float64Array(cap)
    const invMass = new Float64Array(cap)

    x.set(this.x.subarray(0, live * 2))
    prev.set(this.prev.subarray(0, live * 2))
    safe.set(this.safe.subarray(0, live * 2))
    v.set(this.v.subarray(0, live * 2))
    mass.set(this.mass.subarray(0, live))
    invMass.set(this.invMass.subarray(0, live))

    this.x = x
    this.prev = prev
    this.safe = safe
    this.v = v
    this.mass = mass
    this.invMass = invMass
    this.capacity = cap
    this.version++
  }
}
