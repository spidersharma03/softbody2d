import type { Shape } from '../geom/shapes'
import { polygonArea } from './AreaConstraint'
import type { ParticlePool } from './ParticlePool'
import { makeCluster, type Cluster } from './ShapeMatcher'
import { buildBoundaryMask, buildEdges } from './StretchLimit'

export interface SoftBodyOptions {
  /** mass per unit area */
  density?: number
  color?: number
  /**
   * Local cluster side length, as a fraction of the body's largest extent.
   * 0 (default) = one global cluster, which behaves like a rigid rest shape being
   * pulled at. Smaller fractions allow global bending, because each region matches
   * its own rest patch.
   */
  clusterFraction?: number
  /** how far neighbouring clusters overlap, as a fraction of the cluster side */
  clusterOverlap?: number
}

let nextId = 1

/**
 * A soft body: N point masses plus a stored rest shape. There are no springs —
 * all restoring behaviour comes from shape matching against `rest`.
 *
 * Particle state lives in the world's ParticlePool, not here. `x`, `v`, `mass`
 * and `invMass` are subarray VIEWS into that pool, indexed locally (0..n−1), so
 * everything body-local reads exactly as it did when bodies owned their arrays.
 * Constraints that span two bodies use `base + local` to address the pool
 * directly. Views must be refreshed whenever the pool reallocates.
 */
export class SoftBody {
  /**
   * Bounds on how far a single particle's mass may sit from the body mean.
   * See the mass distribution in the constructor for why this matters.
   */
  static readonly MASS_SPREAD_MIN = 0.25
  static readonly MASS_SPREAD_MAX = 4

  readonly id = nextId++
  readonly n: number
  readonly color: number

  /** current positions, flat xy — a view into the pool, local indexing */
  x!: Float64Array
  /** positions at the start of the current substep (for velocity update + friction) */
  prev!: Float64Array
  v!: Float64Array
  invMass!: Float64Array
  mass!: Float64Array

  /** rest positions, flat xy — body-owned; the reference it always returns to */
  readonly rest: Float64Array
  /** rest mass per particle — body-owned, copied into the pool on bind */
  readonly restMass: Float64Array

  /** the pool backing this body, and the index of its first particle */
  pool: ParticlePool | null = null
  base = 0

  readonly outline: Int32Array
  readonly tris: Uint32Array
  readonly restArea: number

  /** unique triangulation edges and their rest lengths — see StretchLimit */
  readonly edges: Uint32Array
  readonly edgeRest: Float64Array
  /** per-triangle 3-bit mask of which edges lie on the body's boundary */
  readonly triBoundary: Uint8Array

  clusters: Cluster[] = []
  private clusterFraction: number
  private clusterOverlap: number

  /** shape-matching goal accumulators */
  readonly goal: Float64Array
  readonly goalW: Float64Array

  /** per-particle pin flag; pinned particles have invMass 0 */
  readonly pinned: Uint8Array

  /**
   * True until the world has checked this body against everything else. A body
   * is fresh from the moment it is added until the next step. See
   * World.absorbEdits.
   */
  fresh = true
  /**
   * The outline currently crosses itself, so self collision is suspended for
   * this body until it has unfolded. Only possible when a body folded while
   * self collision was switched off, or was built from a crossed rest shape.
   */
  selfTangled = false

  /**
   * How close any particle of the rest shape comes to an outline edge it is not
   * an end of; −1 until the world has worked it out, 0 if the shape has no usable
   * answer. With `restFit` it lets the world prove, without looking at a single
   * pair, that a body which has not deformed much is not touching itself.
   */
  selfClearance = -1
  /** centre of the rest particles (x, y), then the inverse of their spread (xx, xy, yy) */
  readonly restFit = new Float64Array(5)

  /**
   * Current pressure — the body's area target as a multiple of rest area. It
   * follows the world's `pressure` setting at a limited rate instead of jumping
   * to it. A body is built at its rest area; asked to be 8% larger in a single
   * substep it gets there, and that jump divided by the substep is a velocity:
   * in a stack every box shoved the one above and the top one was thrown clear.
   */
  pressure = 1
  /**
   * Current size as a fraction of full size, for a body that was added where
   * there was no room and had to start small. Shape matching, the area target
   * and the edge limits all work against the rest shape scaled by this, so the
   * body grows into place instead of bursting out to full size at once.
   */
  growth = 1

  /**
   * Per-body overrides of the world's material settings. Left undefined, a body
   * uses the world's value — which is how every body behaves in the sandbox. A
   * game wants a wobbly character next to a firm crate, so each can be set here.
   */
  alpha: number | undefined = undefined
  beta: number | undefined = undefined
  /** pressure this body eases toward, instead of the world's */
  pressureTarget: number | undefined = undefined
  /** how fast it eases, in multiples of rest area per second */
  pressureRate: number | undefined = undefined

  /**
   * Velocity for this body's PINNED particles. A pinned particle normally never
   * moves; with this set it moves at exactly this velocity, inside the step, so
   * contacts see it coming and friction carries whatever rides on it. This is
   * how a moving platform or a door is built: pin every particle, set this.
   * Writing positions directly would also move it, but as a teleport, which the
   * step refuses whenever something is resting against it.
   */
  kinematic: { vx: number; vy: number } | null = null

  /** Multiplier on the world's gravity for this body: 1 falls, 0 floats, negative rises (a balloon). */
  gravityScale = 1

  /**
   * Collision filter. Two bodies collide only if their layers share a bit, and
   * never if they carry the same non-zero group. A group is for the parts of one
   * jointed thing (a creature's limbs, the planks of a bridge), which are held
   * together by joints and are allowed to overlap; a layer is for things that
   * live in different planes, like a tree trunk the player walks in front of.
   * The overlap guarantee is made per colliding pair, so it does not cover
   * pairs that are filtered out here.
   */
  layer = 1
  group = 0

  collidesWith(other: SoftBody): boolean {
    return (this.layer & other.layer) !== 0 && !(this.group !== 0 && this.group === other.group)
  }

  /** how many particles are pinned; when it equals `n` nothing in the body can deform */
  pinnedCount = 0

  /** body AABB, refreshed by updateAABB() */
  minX = 0; minY = 0; maxX = 0; maxY = 0

  constructor(shape: Shape, opts: SoftBodyOptions = {}) {
    const density = opts.density ?? 1
    this.color = opts.color ?? 0x6ea8ff
    this.n = shape.points.length / 2
    this.rest = Float64Array.from(shape.points)
    this.restMass = new Float64Array(this.n)
    this.goal = new Float64Array(this.n * 2)
    this.goalW = new Float64Array(this.n)
    this.pinned = new Uint8Array(this.n)
    this.tris = Uint32Array.from(shape.tris)

    // Normalise the outline to counter-clockwise. The area constraint compares a
    // SIGNED shoelace area against a positive rest area, so a clockwise outline
    // would report an error of −2A every step and try to turn the body inside out.
    // Round shapes are wound correctly by construction; a hand-authored outline
    // (the biped, say) is one sign slip away from that, so enforce it here rather
    // than trusting every shape author. Triangles are unaffected by outline order.
    const outline = Array.from(shape.outline)
    if (polygonArea(this.rest, outline) < 0) outline.reverse()
    this.outline = Int32Array.from(outline)

    this.restArea = polygonArea(this.rest, this.outline)

    // Unique mesh edges, for the stretch limits that keep a very soft body from
    // being shredded by contacts. See StretchLimit.
    const built = buildEdges(this.tris, this.rest)
    this.edges = built.edges
    this.edgeRest = built.edgeRest
    this.triBoundary = buildBoundaryMask(this.tris)

    // Distribute mass by the triangle area each particle touches, so a hub
    // particle is not artificially light next to the dense outline ring.
    for (let t = 0; t < this.tris.length; t += 3) {
      const a = this.tris[t], b = this.tris[t + 1], c = this.tris[t + 2]
      const area = Math.abs(
        (this.rest[b * 2] - this.rest[a * 2]) * (this.rest[c * 2 + 1] - this.rest[a * 2 + 1]) -
        (this.rest[b * 2 + 1] - this.rest[a * 2 + 1]) * (this.rest[c * 2] - this.rest[a * 2]),
      ) * 0.5
      const m = (area * density) / 3
      this.restMass[a] += m
      this.restMass[b] += m
      this.restMass[c] += m
    }
    // Bound the spread of particle masses within a body.
    //
    // Area-weighted mass is physically right for a uniform-density body, but ear
    // clipping a thin limb produces sliver triangles, and the particles on them
    // end up with almost no mass. The biped reached 270:1 inside a single body.
    // Every position-based correction is weighted by INVERSE mass, so a ratio
    // like that lets the area constraint move the featherweight particles two
    // orders of magnitude further than their neighbours — enough to drag a leg
    // through the body and leave the outline self-intersecting, with no collision
    // involved at all.
    //
    // Clamping the spread and rescaling keeps the body's total mass exactly
    // `area x density`, so gravity and momentum are unaffected; only the internal
    // distribution is made solvable.
    const total = this.restArea * density
    const mean = total / this.n
    const lo = mean * SoftBody.MASS_SPREAD_MIN
    const hi = mean * SoftBody.MASS_SPREAD_MAX
    let sum = 0
    for (let i = 0; i < this.n; i++) {
      this.restMass[i] = Math.min(hi, Math.max(lo, this.restMass[i]))
      sum += this.restMass[i]
    }
    const renorm = sum > 0 ? total / sum : 1
    for (let i = 0; i < this.n; i++) this.restMass[i] *= renorm

    this.clusterFraction = opts.clusterFraction ?? 0
    this.clusterOverlap = opts.clusterOverlap ?? 0.5
    this.rebuildClusters(this.clusterFraction, this.clusterOverlap)
  }

  // ---------------------------------------------------------------- pool binding

  /**
   * Attach to a pool at `base` and initialise the particle state from the rest
   * shape. The world calls this once, when the body is added.
   */
  bindTo(pool: ParticlePool, base: number): void {
    this.pool = pool
    this.base = base
    this.refreshViews()
    this.x.set(this.rest)
    this.prev.set(this.rest)
    this.v.fill(0)
    this.writeMassToPool()
    this.updateAABB()
  }

  /** Point at a new range without touching the data (used when the pool is compacted). */
  rebase(base: number): void {
    this.base = base
    this.refreshViews()
  }

  /**
   * Re-create the subarray views. Required after the pool reallocates, because
   * the old views still alias the old, discarded buffers.
   */
  refreshViews(): void {
    const p = this.pool
    if (!p) return
    const b = this.base
    const n = this.n
    this.x = p.x.subarray(b * 2, (b + n) * 2)
    this.prev = p.prev.subarray(b * 2, (b + n) * 2)
    this.v = p.v.subarray(b * 2, (b + n) * 2)
    this.mass = p.mass.subarray(b, b + n)
    this.invMass = p.invMass.subarray(b, b + n)
  }

  /** Flat pool index of a local particle — how constraints address this body. */
  particle(local: number): number {
    return this.base + local
  }

  /** Copy the body-owned rest masses into the pool and derive inverse masses. */
  writeMassToPool(): void {
    this.mass.set(this.restMass)
    for (let i = 0; i < this.n; i++) {
      this.invMass[i] = this.pinned[i] ? 0 : 1 / this.mass[i]
    }
  }

  /**
   * Rebuild the cluster decomposition.
   *
   * `fraction` = 0 gives one global cluster: the body then matches a single rigid
   * rest shape, which resists bending almost completely. Otherwise the rest shape
   * is tiled by overlapping square regions of side `fraction × body extent`, and
   * each region matches its own rest patch. Bending emerges because neighbouring
   * regions can rotate relative to one another while each stays locally rigid.
   *
   * The regions must be compact patches, not runs along the outline: a window of
   * consecutive boundary vertices on a beam is a collinear strip that never sees
   * the opposite face, so it constrains nothing across the thickness.
   *
   * @param fraction cluster side length as a fraction of the body's largest extent
   * @param overlap how far each region reaches past its cell, as a fraction of the cell
   */
  rebuildClusters(fraction: number, overlap: number): void {
    this.clusterFraction = fraction
    this.clusterOverlap = overlap
    this.clusters = []

    const all = Array.from({ length: this.n }, (_, i) => i)
    if (fraction <= 0) {
      this.clusters.push(makeCluster(all, this.rest, this.restMass))
      return
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < this.n; i++) {
      minX = Math.min(minX, this.rest[i * 2]); maxX = Math.max(maxX, this.rest[i * 2])
      minY = Math.min(minY, this.rest[i * 2 + 1]); maxY = Math.max(maxY, this.rest[i * 2 + 1])
    }
    const extent = Math.max(maxX - minX, maxY - minY)
    const cell = Math.max(1e-6, fraction * extent)
    const nx = Math.max(1, Math.ceil((maxX - minX) / cell))
    const ny = Math.max(1, Math.ceil((maxY - minY) / cell))
    if (nx * ny <= 1) {
      this.clusters.push(makeCluster(all, this.rest, this.restMass))
      return
    }

    const pad = cell * overlap
    const covered = new Uint8Array(this.n)
    const centres: { x: number; y: number }[] = []
    const members: number[][] = []

    for (let gy = 0; gy < ny; gy++) {
      for (let gx = 0; gx < nx; gx++) {
        const x0 = minX + gx * cell, y0 = minY + gy * cell
        const idx: number[] = []
        let core = 0
        for (let i = 0; i < this.n; i++) {
          const px = this.rest[i * 2], py = this.rest[i * 2 + 1]
          if (px >= x0 - pad && px <= x0 + cell + pad && py >= y0 - pad && py <= y0 + cell + pad) {
            idx.push(i)
            if (px >= x0 && px <= x0 + cell && py >= y0 && py <= y0 + cell) core++
          }
        }
        // A region needs a real 2D spread to define a rotation, and at least one
        // particle it is primarily responsible for.
        if (core === 0 || idx.length < 3 || SoftBody.isDegenerate(idx, this.rest)) continue
        for (const i of idx) covered[i] = 1
        centres.push({ x: x0 + cell / 2, y: y0 + cell / 2 })
        members.push(idx)
      }
    }

    if (members.length === 0) {
      this.clusters.push(makeCluster(all, this.rest, this.restMass))
      return
    }

    // Any particle the grid missed (thin tips, sparse corners) joins its nearest region.
    for (let i = 0; i < this.n; i++) {
      if (covered[i]) continue
      let best = 0, bestD = Infinity
      for (let k = 0; k < centres.length; k++) {
        const d = (centres[k].x - this.rest[i * 2]) ** 2 + (centres[k].y - this.rest[i * 2 + 1]) ** 2
        if (d < bestD) { bestD = d; best = k }
      }
      members[best].push(i)
    }

    for (const idx of members) this.clusters.push(makeCluster(idx, this.rest, this.restMass))
  }

  /** True when the points are (near) collinear — such a set has no stable 2D fit. */
  private static isDegenerate(idx: number[], rest: Float64Array): boolean {
    let cx = 0, cy = 0
    for (const i of idx) { cx += rest[i * 2]; cy += rest[i * 2 + 1] }
    cx /= idx.length; cy /= idx.length
    let a = 0, b = 0, d = 0
    for (const i of idx) {
      const px = rest[i * 2] - cx, py = rest[i * 2 + 1] - cy
      a += px * px; b += px * py; d += py * py
    }
    const trace = a + d
    if (trace < 1e-12) return true
    // Ratio of the smaller principal spread to the larger.
    const disc = Math.sqrt(Math.max(0, ((a - d) / 2) ** 2 + b * b))
    const small = trace / 2 - disc
    const large = trace / 2 + disc
    return small / large < 1e-4
  }

  get currentClusterFraction(): number { return this.clusterFraction }
  get currentClusterOverlap(): number { return this.clusterOverlap }

  setPinned(i: number, pinned: boolean): void {
    if ((this.pinned[i] === 1) !== pinned) this.pinnedCount += pinned ? 1 : -1
    this.pinned[i] = pinned ? 1 : 0
    // Not in a world yet: the flag is enough, the masses are written on binding.
    if (!this.pool) return
    this.invMass[i] = pinned ? 0 : 1 / this.mass[i]
    if (pinned) {
      this.v[i * 2] = 0
      this.v[i * 2 + 1] = 0
    }
  }

  /** Pin every particle: the body becomes fixed geometry (or a moving platform, with `kinematic`). */
  pinAll(): this {
    for (let i = 0; i < this.n; i++) this.setPinned(i, true)
    return this
  }

  get isStatic(): boolean { return this.pinnedCount === this.n }

  translate(dx: number, dy: number): void {
    for (let i = 0; i < this.n; i++) {
      this.x[i * 2] += dx
      this.x[i * 2 + 1] += dy
      this.prev[i * 2] += dx
      this.prev[i * 2 + 1] += dy
    }
    this.updateAABB()
  }

  /** Reset to the rest shape at its current centre of mass, zero velocity. */
  resetToRest(): void {
    let cx = 0, cy = 0, rx = 0, ry = 0, total = 0
    for (let i = 0; i < this.n; i++) {
      const m = this.mass[i]
      cx += this.x[i * 2] * m
      cy += this.x[i * 2 + 1] * m
      rx += this.rest[i * 2] * m
      ry += this.rest[i * 2 + 1] * m
      total += m
    }
    cx /= total; cy /= total; rx /= total; ry /= total
    for (let i = 0; i < this.n; i++) {
      this.x[i * 2] = this.rest[i * 2] - rx + cx
      this.x[i * 2 + 1] = this.rest[i * 2 + 1] - ry + cy
      this.prev[i * 2] = this.x[i * 2]
      this.prev[i * 2 + 1] = this.x[i * 2 + 1]
    }
    this.v.fill(0)
    this.updateAABB()
  }

  updateAABB(): void {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < this.n; i++) {
      const px = this.x[i * 2], py = this.x[i * 2 + 1]
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
    this.minX = minX; this.minY = minY; this.maxX = maxX; this.maxY = maxY
  }

  centreOfMass(out: { x: number; y: number }): void {
    let cx = 0, cy = 0, total = 0
    for (let i = 0; i < this.n; i++) {
      const m = this.mass[i]
      cx += this.x[i * 2] * m
      cy += this.x[i * 2 + 1] * m
      total += m
    }
    out.x = cx / total
    out.y = cy / total
  }
}
