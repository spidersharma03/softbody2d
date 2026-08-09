import { BroadPhase } from '../collision/BroadPhase'
import {
  closestOnTriangle, makeContact, pointInTriangle, triTriSAT,
  type Contact,
} from '../collision/NarrowPhase'
import { solveContactPositions, solveContactVelocities } from '../collision/ContactSolver'
import { solveArea } from './AreaConstraint'
import { AngleKind, AngleSet, type AngleOptions } from './constraints/AngleSet'
import type { ConstraintSet } from './constraints/Constraint'
import { DistanceKind, DistanceSet, type DistanceOptions } from './constraints/DistanceSet'
import { PulleySet, type PulleyOptions } from './constraints/PulleySet'
import { ParticlePool } from './ParticlePool'
import { matchCluster } from './ShapeMatcher'
import type { SoftBody } from './SoftBody'

export interface WorldParams {
  gravity: number
  substeps: number
  iterations: number
  /** shape-match stiffness, expressed per frame — see stepOnce() for the substep correction */
  alpha: number
  /** blend toward the linear-deformation goal */
  beta: number
  areaStiffness: number
  /** target area as a multiple of rest area */
  pressure: number
  restitution: number
  friction: number
  /** velocity damping, per second */
  damping: number
  selfCollision: boolean
}

export interface Bounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export interface Grab {
  body: SoftBody
  particle: number
  x: number
  y: number
}

export class World {
  /**
   * How many steps apart two triangles must be in the mesh before they are
   * allowed to collide with each other. See `selfExclude` for why this is
   * measured along the material rather than through space.
   */
  static readonly SELF_COLLISION_HOPS = 2

  /**
   * Per-substep movement budgets, as fractions of the CFL step (one broad-phase
   * cell per substep). Contacts get the largest allowance because they have to
   * clear real penetration quickly; a dragged particle and a violated joint do
   * not, and both become slingshots at the full budget — velocity is Δx/h, so a
   * whole cell per substep is already ~190 units/s.
   */
  static readonly GRAB_BUDGET = 0.25
  static readonly CONSTRAINT_BUDGET = 0.5

  readonly bodies: SoftBody[] = []

  /** every particle in the world, contiguously — bodies hold views into this */
  readonly particles = new ParticlePool()
  /** distance / spring links; they may span two bodies, which is what makes joints work */
  readonly distance = new DistanceSet()
  /** angle constraints — bending, angular joints, and joint limits */
  readonly angle = new AngleSet()
  /** rope-over-pulleys constraints */
  readonly pulley = new PulleySet()

  private readonly sets: ConstraintSet[] = [this.distance, this.angle, this.pulley]
  bounds: Bounds = { minX: -10, maxX: 10, minY: 0, maxY: 14 }

  params: WorldParams = {
    gravity: 12,
    substeps: 8,
    iterations: 1,
    alpha: 0.85,
    beta: 0.25,
    areaStiffness: 0.6,
    pressure: 1,
    restitution: 0.1,
    friction: 0.4,
    damping: 0.15,
    selfCollision: true,
  }

  grab: Grab | null = null

  /**
   * Diagnostics for the safety guards. `clamped` counts particle-substeps where
   * the CFL speed limit engaged — it is the one operation in the step that is not
   * momentum conserving, so a non-zero value explains centre-of-mass drift.
   */
  readonly stats = { clamped: 0 }

  // --- flattened triangle soup, rebuilt whenever the body set changes ---
  private triCount = 0
  private triBody = new Int32Array(0)
  private triIdx = new Uint32Array(0)
  private triAABB = new Float64Array(0)
  private triDegenerate = new Uint8Array(0)
  /**
   * Triangle pairs that may never self-collide, keyed as i*triCount + j (i < j).
   *
   * Self collision means the body FOLDED: two patches far apart IN THE MATERIAL
   * have met in space. Nearness in space is not the test — a bent elbow puts
   * neighbouring triangles close together, and that is deformation, not a fold.
   *
   * Distance is therefore measured along the mesh, in triangle hops. Euclidean
   * rest distance looks equivalent and is not: the biped's two legs sit a few
   * millimetres apart in rest space but are a long way apart along the material,
   * so a distance gate wide enough to silence the notch also stops the legs from
   * ever colliding, and a whipped creature puts one leg straight through the
   * other. Hop distance separates the two cases correctly.
   */
  private selfExclude = new Set<number>()
  private broad = new BroadPhase(1)
  private topologyDirty = true

  // --- contact pool: contacts are recycled every substep, never reallocated ---
  private contactPool: Contact[] = []
  private contactCount = 0
  /** live contact list — read `contactTotal` entries; the array itself is reused */
  get contacts(): readonly Contact[] { return this.contactPool }
  get contactTotal(): number { return this.contactCount }

  /** contacts touching each particle this substep, by flat pool index */
  private contactLoad = new Int32Array(0)

  private mtv = { nx: 0, ny: 0, depth: 0 }
  private near = { dist: 0, w0: 0, w1: 0, w2: 0 }
  private TA = new Float64Array(6)
  private TB = new Float64Array(6)

  add(body: SoftBody): SoftBody {
    // alloc first: it may reallocate the pool, which invalidates every existing view.
    const base = this.particles.alloc(body.n)
    this.bodies.push(body)
    body.bindTo(this.particles, base)
    this.refreshViews()
    this.topologyDirty = true
    return body
  }

  remove(body: SoftBody): void {
    const i = this.bodies.indexOf(body)
    if (i < 0) return
    this.bodies.splice(i, 1)
    for (const set of this.sets) set.removeForBody(body.id)
    this.rebuildParticles()
    this.topologyDirty = true
  }

  clear(): void {
    this.bodies.length = 0
    for (const set of this.sets) set.clear()
    this.particles.clear()
    this.topologyDirty = true
    this.grab = null
  }

  private refreshViews(): void {
    for (const b of this.bodies) b.refreshViews()
  }

  /**
   * Compact the pool after a removal. Particle state is snapshotted, the pool is
   * re-laid-out, and every constraint is re-resolved against the new indices —
   * constraints whose body is gone are dropped.
   */
  private rebuildParticles(): void {
    const snaps = this.bodies.map(b => ({ x: Float64Array.from(b.x), v: Float64Array.from(b.v) }))
    this.particles.clear()
    for (const b of this.bodies) b.rebase(this.particles.alloc(b.n))
    this.refreshViews()
    this.bodies.forEach((b, i) => {
      b.x.set(snaps[i].x)
      b.prev.set(snaps[i].x)
      b.v.set(snaps[i].v)
      b.writeMassToPool()
    })
    const byId = new Map(this.bodies.map(b => [b.id, b]))
    const resolve = (bodyId: number, local: number) => {
      const b = byId.get(bodyId)
      return b ? b.particle(local) : -1
    }
    for (const set of this.sets) set.rebind(resolve)
  }

  // ------------------------------------------------------------------ constraints

  /**
   * Connect two particles with a distance constraint. The two may belong to
   * different bodies — that is a joint — or to the same body, which stiffens it.
   * Rest length defaults to their current separation, so calling this never
   * jolts the scene.
   */
  addDistance(a: SoftBody, la: number, b: SoftBody, lb: number, opts: DistanceOptions = {}): number {
    const ga = a.particle(la)
    const gb = b.particle(lb)
    const x = this.particles.x
    const rest = opts.rest ?? Math.hypot(x[ga * 2] - x[gb * 2], x[ga * 2 + 1] - x[gb * 2 + 1])
    return this.distance.add(
      a.id, la, ga, b.id, lb, gb,
      rest, opts.compliance ?? 0, opts.kind ?? DistanceKind.Equality, opts.damping ?? 0,
    )
  }

  /** Weld two particles together — a distance constraint with zero rest length. */
  addPin(a: SoftBody, la: number, b: SoftBody, lb: number, compliance = 0): number {
    return this.addDistance(a, la, b, lb, { rest: 0, compliance })
  }

  /**
   * A spring between two particles: a distance link that is allowed to give.
   * There is no separate spring type — a spring IS a compliant distance
   * constraint, and saying so keeps one code path instead of two.
   */
  addSpring(
    a: SoftBody, la: number, b: SoftBody, lb: number,
    compliance: number, damping = 0, rest?: number,
  ): number {
    return this.addDistance(a, la, b, lb, { rest, compliance, damping })
  }

  /**
   * Constrain the angle at `hinge` between the arms to `a` and `c`.
   * Within one body this is a bending constraint; across bodies it is an
   * angular joint; with a Min or Max kind it is a joint limit.
   */
  addAngle(
    a: SoftBody, la: number,
    hinge: SoftBody, lh: number,
    c: SoftBody, lc: number,
    opts: AngleOptions = {},
  ): number {
    const ga = a.particle(la), gh = hinge.particle(lh), gc = c.particle(lc)
    const rest = opts.rest ?? AngleSet.measure(this.particles, ga, gh, gc)
    return this.angle.add(
      [a.id, hinge.id, c.id], [la, lh, lc], [ga, gh, gc],
      rest, opts.compliance ?? 0, opts.kind ?? AngleKind.Equality,
    )
  }

  /**
   * A rope of fixed total length from `a` over pulley `p`, and from `b` over
   * pulley `q`. The pulley particles are normally pinned.
   */
  addPulley(
    a: SoftBody, la: number, p: SoftBody, lp: number,
    b: SoftBody, lb: number, q: SoftBody, lq: number,
    opts: PulleyOptions = {},
  ): number {
    const ga = a.particle(la), gp = p.particle(lp)
    const gb = b.particle(lb), gq = q.particle(lq)
    const ratio = opts.ratio ?? 1
    const length = opts.length ?? PulleySet.measure(this.particles, ga, gp, gb, gq, ratio)
    return this.pulley.add(
      [a.id, p.id, b.id, q.id], [la, lp, lb, lq], [ga, gp, gb, gq],
      length, ratio, opts.compliance ?? 0,
    )
  }

  /** Total live constraints across every set. */
  get constraintCount(): number {
    let n = 0
    for (const set of this.sets) n += set.liveCount
    return n
  }

  markTopologyDirty(): void {
    this.topologyDirty = true
  }

  private rebuildTriangles(): void {
    let count = 0
    for (const b of this.bodies) count += b.tris.length / 3
    this.triCount = count
    this.triBody = new Int32Array(count)
    this.triIdx = new Uint32Array(count * 3)
    this.triAABB = new Float64Array(count * 4)
    this.triDegenerate = new Uint8Array(count)

    let t = 0
    let edgeSum = 0
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi]
      for (let k = 0; k < b.tris.length; k += 3) {
        this.triBody[t] = bi
        this.triIdx[t * 3] = b.tris[k]
        this.triIdx[t * 3 + 1] = b.tris[k + 1]
        this.triIdx[t * 3 + 2] = b.tris[k + 2]
        const a = b.tris[k] * 2, c = b.tris[k + 1] * 2, d = b.tris[k + 2] * 2
        edgeSum += Math.max(
          Math.abs(b.rest[c] - b.rest[a]), Math.abs(b.rest[d] - b.rest[a]),
          Math.abs(b.rest[c + 1] - b.rest[a + 1]), Math.abs(b.rest[d + 1] - b.rest[a + 1]),
        )

        const cx = (b.rest[a] + b.rest[c] + b.rest[d]) / 3
        const cy = (b.rest[a + 1] + b.rest[c + 1] + b.rest[d + 1]) / 3
        const rad = Math.sqrt(Math.max(
          (b.rest[a] - cx) ** 2 + (b.rest[a + 1] - cy) ** 2,
          (b.rest[c] - cx) ** 2 + (b.rest[c + 1] - cy) ** 2,
          (b.rest[d] - cx) ** 2 + (b.rest[d + 1] - cy) ** 2,
        ))
        const restArea = Math.abs(
          (b.rest[c] - b.rest[a]) * (b.rest[d + 1] - b.rest[a + 1]) -
          (b.rest[c + 1] - b.rest[a + 1]) * (b.rest[d] - b.rest[a]),
        ) * 0.5
        // Ear clipping a shape with collinear runs (the biped's straight legs)
        // can leave slivers. Their edge normals are numerical noise, so they are
        // excluded from collision rather than allowed to emit garbage contacts.
        this.triDegenerate[t] = restArea < rad * rad * 1e-3 ? 1 : 0
        t++
      }
    }
    // A cell about the size of one triangle keeps buckets short in both directions.
    // The same length also sets the CFL budgets used all over the step, so a world
    // made only of trusses and ropes — which have no triangles at all — must still
    // produce a sensible number. Fall back to the particle spacing there, or every
    // budget silently keys off an arbitrary 1.0.
    let scaleSum = edgeSum
    let scaleCount = count
    for (const b of this.bodies) {
      if (!b.isLattice || b.n < 2) continue
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (let i = 0; i < b.n; i++) {
        minX = Math.min(minX, b.rest[i * 2]); maxX = Math.max(maxX, b.rest[i * 2])
        minY = Math.min(minY, b.rest[i * 2 + 1]); maxY = Math.max(maxY, b.rest[i * 2 + 1])
      }
      scaleSum += Math.max(maxX - minX, maxY - minY) / Math.sqrt(b.n)
      scaleCount += 1
    }
    this.broad.cellSize = scaleCount > 0 ? Math.max(0.05, scaleSum / scaleCount) : 1
    this.buildSelfExclusions()
    this.topologyDirty = false
  }

  /** Flood out `SELF_COLLISION_HOPS` triangles from each triangle and bar those pairs. */
  private buildSelfExclusions(): void {
    this.selfExclude.clear()
    const count = this.triCount
    let base = 0

    for (const body of this.bodies) {
      const nTris = body.tris.length / 3

      // Adjacency must be built on shared EDGES, not shared vertices. Ear clipping
      // routinely leaves one vertex shared by a dozen triangles, so a vertex graph
      // has huge degree and two hops swallows the whole mesh — which silently
      // disabled self collision entirely. The edge graph is the triangulation's
      // dual: degree at most three, and hop count actually measures distance
      // along the material. Triangles sharing only a vertex are still excluded,
      // by the direct test in the accept callback.
      const byEdge = new Map<number, number[]>()
      const adjacency: number[][] = []
      for (let k = 0; k < nTris; k++) adjacency.push([])
      for (let k = 0; k < nTris; k++) {
        for (let c = 0; c < 3; c++) {
          const v0 = this.triIdx[(base + k) * 3 + c]
          const v1 = this.triIdx[(base + k) * 3 + ((c + 1) % 3)]
          const key = v0 < v1 ? v0 * 1e6 + v1 : v1 * 1e6 + v0
          let list = byEdge.get(key)
          if (list === undefined) byEdge.set(key, list = [])
          for (const other of list) {
            adjacency[k].push(other)
            adjacency[other - base].push(base + k)
          }
          list.push(base + k)
        }
      }

      for (let k = 0; k < nTris; k++) {
        const seed = base + k
        const seen = new Set<number>([seed])
        let frontier = [seed]
        for (let hop = 0; hop < World.SELF_COLLISION_HOPS; hop++) {
          const next: number[] = []
          for (const t of frontier) {
            for (const other of adjacency[t - base]) {
              if (!seen.has(other)) { seen.add(other); next.push(other) }
            }
          }
          frontier = next
        }
        for (const other of seen) {
          if (other > seed) this.selfExclude.add(seed * count + other)
        }
      }
      base += nTris
    }
  }

  private updateTriangleAABBs(margin: number): void {
    for (let t = 0; t < this.triCount; t++) {
      const b = this.bodies[this.triBody[t]]
      const i0 = this.triIdx[t * 3] * 2
      const i1 = this.triIdx[t * 3 + 1] * 2
      const i2 = this.triIdx[t * 3 + 2] * 2
      const x0 = b.x[i0], y0 = b.x[i0 + 1]
      const x1 = b.x[i1], y1 = b.x[i1 + 1]
      const x2 = b.x[i2], y2 = b.x[i2 + 1]
      this.triAABB[t * 4] = Math.min(x0, x1, x2) - margin
      this.triAABB[t * 4 + 1] = Math.min(y0, y1, y2) - margin
      this.triAABB[t * 4 + 2] = Math.max(x0, x1, x2) + margin
      this.triAABB[t * 4 + 3] = Math.max(y0, y1, y2) + margin
    }
  }

  /**
   * Broad phase, run once per frame on slightly inflated AABBs so the candidate
   * set stays valid across every substep.
   */
  private broadPhase(): void {
    if (this.topologyDirty) this.rebuildTriangles()
    for (const b of this.bodies) b.updateAABB()
    this.updateTriangleAABBs(this.broad.cellSize * 0.35)

    const selfCollision = this.params.selfCollision
    this.broad.build(this.triCount, this.triAABB, (i, j) => {
      const bi = this.triBody[i]
      const bj = this.triBody[j]
      if (this.triDegenerate[i] || this.triDegenerate[j]) return false

      if (bi === bj) {
        if (!selfCollision) return false
        // Neighbouring triangles always "overlap" at their shared vertex.
        for (let a = 0; a < 3; a++) {
          for (let b = 0; b < 3; b++) {
            if (this.triIdx[i * 3 + a] === this.triIdx[j * 3 + b]) return false
          }
        }
        // Nearby along the material is deformation, not a fold. See `selfExclude`.
        return !this.selfExclude.has(i < j ? i * this.triCount + j : j * this.triCount + i)
      }
      const A = this.bodies[bi]
      const B = this.bodies[bj]
      return !(A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY)
    })
  }

  private nextContact(): Contact {
    if (this.contactCount === this.contactPool.length) this.contactPool.push(makeContact())
    const c = this.contactPool[this.contactCount++]
    c.lambdaN = 0
    c.restSep = 0
    return c
  }

  private loadTri(t: number, out: Float64Array): SoftBody {
    const b = this.bodies[this.triBody[t]]
    for (let k = 0; k < 3; k++) {
      const p = this.triIdx[t * 3 + k] * 2
      out[k * 2] = b.x[p]
      out[k * 2 + 1] = b.x[p + 1]
    }
    return b
  }

  /** Relative normal velocity of a prospective contact, recorded for restitution. */
  private preVn(A: SoftBody, pi: number, B: SoftBody | null, t: number, w0: number, w1: number, w2: number, nx: number, ny: number): number {
    let vx = A.v[pi * 2]
    let vy = A.v[pi * 2 + 1]
    if (B) {
      const j0 = this.triIdx[t * 3], j1 = this.triIdx[t * 3 + 1], j2 = this.triIdx[t * 3 + 2]
      vx -= B.v[j0 * 2] * w0 + B.v[j1 * 2] * w1 + B.v[j2 * 2] * w2
      vy -= B.v[j0 * 2 + 1] * w0 + B.v[j1 * 2 + 1] * w1 + B.v[j2 * 2 + 1] * w2
    }
    return vx * nx + vy * ny
  }

  /** Particle-vs-triangle contact, with the particle taken from triangle `ta`. */
  private emitVertexContacts(ta: number, tb: number, A: Float64Array, B: Float64Array): boolean {
    const bodyA = this.bodies[this.triBody[ta]]
    const bodyB = this.bodies[this.triBody[tb]]
    let emitted = false

    for (let k = 0; k < 3; k++) {
      const pi = this.triIdx[ta * 3 + k]
      if (bodyA.invMass[pi] === 0) continue
      const hit = pointInTriangle(
        A[k * 2], A[k * 2 + 1],
        B[0], B[1], B[2], B[3], B[4], B[5],
      )
      if (!hit.hit) continue

      const c = this.nextContact()
      c.bi = this.triBody[ta]
      c.pi = pi
      c.bj = this.triBody[tb]
      c.t0 = this.triIdx[tb * 3]
      c.t1 = this.triIdx[tb * 3 + 1]
      c.t2 = this.triIdx[tb * 3 + 2]
      c.w0 = hit.w0; c.w1 = hit.w1; c.w2 = hit.w2
      c.nx = hit.nx; c.ny = hit.ny
      c.depth = hit.depth
      c.preVn = this.preVn(bodyA, pi, bodyB, tb, hit.w0, hit.w1, hit.w2, hit.nx, hit.ny)
      emitted = true
    }
    return emitted
  }

  private narrowPhase(): void {
    this.contactCount = 0

    const pairs = this.broad.pairs
    for (let p = 0; p < pairs.length; p += 2) {
      const ta = pairs[p]
      const tb = pairs[p + 1]
      this.loadTri(ta, this.TA)
      this.loadTri(tb, this.TB)
      if (!triTriSAT(this.TA, this.TB, this.mtv)) continue

      let any = this.emitVertexContacts(ta, tb, this.TA, this.TB)
      any = this.emitVertexContacts(tb, ta, this.TB, this.TA) || any
      if (any) continue

      // Edge-edge crossing: the triangles overlap but neither holds a vertex of
      // the other. Fall back to the SAT minimum translation vector, anchored at
      // the closest point on B to A's deepest vertex.
      let bestK = 0
      let bestProj = Infinity
      for (let k = 0; k < 3; k++) {
        const proj = this.TA[k * 2] * this.mtv.nx + this.TA[k * 2 + 1] * this.mtv.ny
        if (proj < bestProj) { bestProj = proj; bestK = k }
      }
      const pi = this.triIdx[ta * 3 + bestK]
      const bodyA = this.bodies[this.triBody[ta]]
      if (bodyA.invMass[pi] === 0) continue

      const px = this.TA[bestK * 2], py = this.TA[bestK * 2 + 1]
      closestOnTriangle(px, py, this.TB[0], this.TB[1], this.TB[2], this.TB[3], this.TB[4], this.TB[5], this.near)

      const nx = -this.mtv.nx
      const ny = -this.mtv.ny
      const c = this.nextContact()
      c.bi = this.triBody[ta]
      c.pi = pi
      c.bj = this.triBody[tb]
      c.t0 = this.triIdx[tb * 3]
      c.t1 = this.triIdx[tb * 3 + 1]
      c.t2 = this.triIdx[tb * 3 + 2]
      c.w0 = this.near.w0; c.w1 = this.near.w1; c.w2 = this.near.w2
      c.nx = nx; c.ny = ny
      c.depth = this.mtv.depth
      // Encode "separate by mtv.depth" relative to wherever the anchor sits now.
      const ax = this.TB[0] * c.w0 + this.TB[2] * c.w1 + this.TB[4] * c.w2
      const ay = this.TB[1] * c.w0 + this.TB[3] * c.w1 + this.TB[5] * c.w2
      c.restSep = (px - ax) * nx + (py - ay) * ny + this.mtv.depth
      c.preVn = this.preVn(bodyA, pi, this.bodies[this.triBody[tb]], tb, c.w0, c.w1, c.w2, nx, ny)
    }

    // Emitted last so the solver resolves walls after body-body contacts: a body
    // may be pushed out of another body, but never out of the world.
    this.collideBounds()
    this.updateContactLoad()
  }

  private updateContactLoad(): void {
    const n = this.particles.count
    if (this.contactLoad.length < n) this.contactLoad = new Int32Array(n * 2)
    this.contactLoad.fill(0, 0, n)
    for (let i = 0; i < this.contactCount; i++) {
      const c = this.contactPool[i]
      this.contactLoad[this.bodies[c.bi].base + c.pi]++
      if (c.bj < 0) continue
      const bb = this.bodies[c.bj].base
      this.contactLoad[bb + c.t0]++
      this.contactLoad[bb + c.t1]++
      this.contactLoad[bb + c.t2]++
    }
  }

  private collideBounds(): void {
    const { minX, maxX, minY, maxY } = this.bounds
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi]
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        const px = b.x[i * 2], py = b.x[i * 2 + 1]
        this.wall(bi, b, i, px, py, py - minY, 0, 1, px, minY)
        this.wall(bi, b, i, px, py, maxY - py, 0, -1, px, maxY)
        this.wall(bi, b, i, px, py, px - minX, 1, 0, minX, py)
        this.wall(bi, b, i, px, py, maxX - px, -1, 0, maxX, py)
      }
    }
  }

  private wall(
    bi: number, b: SoftBody, i: number, _px: number, _py: number,
    sep: number, nx: number, ny: number, ax: number, ay: number,
  ): void {
    if (sep >= 0) return
    const c = this.nextContact()
    c.bi = bi
    c.pi = i
    c.bj = -1
    c.t0 = c.t1 = c.t2 = 0
    c.w0 = c.w1 = c.w2 = 0
    c.ax = ax; c.ay = ay
    c.nx = nx; c.ny = ny
    c.depth = -sep
    c.preVn = b.v[i * 2] * nx + b.v[i * 2 + 1] * ny
  }

  private shapeMatch(alphaSub: number): void {
    const beta = this.params.beta
    for (const b of this.bodies) {
      if (!b.shapeMatching) continue
      b.goal.fill(0)
      b.goalW.fill(0)
      for (const cl of b.clusters) matchCluster(cl, b.x, b.mass, beta, b.goal, b.goalW)

      for (let i = 0; i < b.n; i++) {
        const w = b.goalW[i]
        if (w === 0 || b.invMass[i] === 0) continue
        const gx = b.goal[i * 2] / w
        const gy = b.goal[i * 2 + 1] / w
        b.x[i * 2] += alphaSub * (gx - b.x[i * 2])
        b.x[i * 2 + 1] += alphaSub * (gy - b.x[i * 2 + 1])
      }
    }
  }

  /**
   * Pull the grabbed particle toward the cursor.
   *
   * The correction is capped. Without a cap this is a teleport: the cursor can be
   * anywhere, and moving a particle there in one substep produces a velocity of
   * Δx/h, which at eight substeps means a 5-unit cursor jump becomes a speed of
   * over 2000. That launches the body and everything it touches. Capping to the
   * same CFL budget the rest of the step uses turns the grab into a strong drag
   * rather than a slingshot.
   */
  private solveGrab(maxStep: number): void {
    const g = this.grab
    if (!g) return
    const i = g.particle
    if (g.body.invMass[i] === 0) return
    let dx = 0.6 * (g.x - g.body.x[i * 2])
    let dy = 0.6 * (g.y - g.body.x[i * 2 + 1])
    const d = Math.hypot(dx, dy)
    if (d > maxStep) {
      const s = maxStep / d
      dx *= s
      dy *= s
    }
    g.body.x[i * 2] += dx
    g.body.x[i * 2 + 1] += dy
  }

  /** One full frame: broad phase once, then `substeps` XPBD substeps. */
  step(dt: number): void {
    const p = this.params
    const substeps = Math.max(1, Math.floor(p.substeps))
    const iterations = Math.max(1, Math.floor(p.iterations))
    const h = dt / substeps

    // The α slider means "fraction of the way to the goal per frame". Correct it
    // for the number of projections so changing substeps does not change feel.
    const projections = substeps * iterations
    const alpha = Math.min(0.9999, Math.max(0, p.alpha))
    const alphaSub = 1 - Math.pow(1 - alpha, 1 / projections)

    this.stats.clamped = 0
    this.broadPhase()

    // Both limits are tied to the broad-phase cell size, which tracks triangle size.
    const cell = this.broad.cellSize
    const maxCorrection = cell * 2
    const maxSpeed = cell / h
    const cflStep = maxSpeed * h

    for (let s = 0; s < substeps; s++) {
      // predict
      const dampFactor = Math.max(0, 1 - p.damping * h)
      for (const b of this.bodies) {
        for (let i = 0; i < b.n; i++) {
          b.prev[i * 2] = b.x[i * 2]
          b.prev[i * 2 + 1] = b.x[i * 2 + 1]
          if (b.invMass[i] === 0) {
            b.v[i * 2] = 0
            b.v[i * 2 + 1] = 0
            continue
          }
          b.v[i * 2] *= dampFactor
          b.v[i * 2 + 1] = b.v[i * 2 + 1] * dampFactor - p.gravity * h
          b.x[i * 2] += b.v[i * 2] * h
          b.x[i * 2 + 1] += b.v[i * 2 + 1] * h
        }
      }

      this.narrowPhase()

      // XPBD multipliers accumulate within a substep and start fresh in the next.
      for (const set of this.sets) set.reset()

      for (let it = 0; it < iterations; it++) {
        this.shapeMatch(alphaSub)
        // Structural constraints come after shape matching, so a joint is not
        // immediately torn apart by each body pulling toward its own rest pose.
        const budget = cflStep * World.CONSTRAINT_BUDGET
        for (const set of this.sets) set.solve(this.particles, h, budget)
        for (const b of this.bodies) {
          solveArea(b.x, b.invMass, b.outline, b.restArea, p.areaStiffness, p.pressure)
        }
        this.solveGrab(cflStep * World.GRAB_BUDGET)
        // Contacts last: they must win over shape matching.
        solveContactPositions(this.bodies, this.contactPool, this.contactCount, maxCorrection, this.contactLoad)
      }

      const invH = 1 / h
      for (const b of this.bodies) {
        for (let i = 0; i < b.n; i++) {
          if (b.invMass[i] === 0) continue
          let vx = (b.x[i * 2] - b.prev[i * 2]) * invH
          let vy = (b.x[i * 2 + 1] - b.prev[i * 2 + 1]) * invH
          // CFL-style speed limit: a particle that crosses more than one broad-phase
          // cell per substep can tunnel through geometry the broad phase never paired.
          // The same cap stops a runaway contact from compounding frame over frame.
          // Only the velocity is clamped — rewriting the position from the clamped
          // velocity would undo the contact resolution that produced the large Δx,
          // pushing an escaping particle straight back out through the wall.
          const speed = Math.hypot(vx, vy)
          if (speed > maxSpeed) {
            const s = maxSpeed / speed
            vx *= s
            vy *= s
            this.stats.clamped++
          }
          b.v[i * 2] = vx
          b.v[i * 2 + 1] = vy
        }
      }

      solveContactVelocities(this.bodies, this.contactPool, this.contactCount, p.restitution, p.friction, h)
    }

    this.enforceBounds()
    for (const b of this.bodies) b.updateAABB()
  }

  /**
   * Final containment guard. The contact solver does the real work — it is what
   * gives walls friction and restitution — but it is an iterative solver, and under
   * a large mass ratio (something heavy resting on something very soft) a single
   * pass can leave a particle outside. The world is a closed box, so make that an
   * invariant rather than something the solver merely approaches.
   */
  private enforceBounds(): void {
    const { minX, maxX, minY, maxY } = this.bounds
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        const px = b.x[i * 2], py = b.x[i * 2 + 1]
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue
        if (px < minX) { b.x[i * 2] = minX; if (b.v[i * 2] < 0) b.v[i * 2] = 0 }
        else if (px > maxX) { b.x[i * 2] = maxX; if (b.v[i * 2] > 0) b.v[i * 2] = 0 }
        if (py < minY) { b.x[i * 2 + 1] = minY; if (b.v[i * 2 + 1] < 0) b.v[i * 2 + 1] = 0 }
        else if (py > maxY) { b.x[i * 2 + 1] = maxY; if (b.v[i * 2 + 1] > 0) b.v[i * 2 + 1] = 0 }
      }
    }
  }
}
