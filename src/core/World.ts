import { BroadPhase } from '../collision/BroadPhase'
import {
  closestOnTriangle, makeContact, pointInTriangle, triTriSAT,
  type Contact,
} from '../collision/NarrowPhase'
import { solveContactPositions, solveContactVelocities } from '../collision/ContactSolver'
import { solveArea } from './AreaConstraint'
import { DistanceKind, DistanceSet, type DistanceOptions } from './constraints/DistanceSet'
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
  readonly bodies: SoftBody[] = []

  /** every particle in the world, contiguously — bodies hold views into this */
  readonly particles = new ParticlePool()
  /** distance constraints; they may span two bodies, which is what makes joints work */
  readonly distance = new DistanceSet()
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
  private broad = new BroadPhase(1)
  private topologyDirty = true

  // --- contact pool: contacts are recycled every substep, never reallocated ---
  private contactPool: Contact[] = []
  private contactCount = 0
  /** live contact list — read `contactTotal` entries; the array itself is reused */
  get contacts(): readonly Contact[] { return this.contactPool }
  get contactTotal(): number { return this.contactCount }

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
    this.distance.removeForBody(body.id)
    this.rebuildParticles()
    this.topologyDirty = true
  }

  clear(): void {
    this.bodies.length = 0
    this.distance.clear()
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
    this.distance.rebind((bodyId, local) => {
      const b = byId.get(bodyId)
      return b ? b.particle(local) : -1
    })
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
      rest, opts.compliance ?? 0, opts.kind ?? DistanceKind.Equality,
    )
  }

  /** Weld two particles together — a distance constraint with zero rest length. */
  addPin(a: SoftBody, la: number, b: SoftBody, lb: number, compliance = 0): number {
    return this.addDistance(a, la, b, lb, { rest: 0, compliance })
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
        t++
      }
    }
    // A cell about the size of one triangle keeps buckets short in both directions.
    this.broad.cellSize = count > 0 ? Math.max(0.05, edgeSum / count) : 1
    this.topologyDirty = false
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
      if (bi === bj) {
        if (!selfCollision) return false
        // Neighbouring triangles always "overlap" at their shared vertex.
        for (let a = 0; a < 3; a++) {
          for (let b = 0; b < 3; b++) {
            if (this.triIdx[i * 3 + a] === this.triIdx[j * 3 + b]) return false
          }
        }
        return true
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

  private solveGrab(): void {
    const g = this.grab
    if (!g) return
    const i = g.particle
    if (g.body.invMass[i] === 0) return
    g.body.x[i * 2] += 0.6 * (g.x - g.body.x[i * 2])
    g.body.x[i * 2 + 1] += 0.6 * (g.y - g.body.x[i * 2 + 1])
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
      this.distance.reset()

      for (let it = 0; it < iterations; it++) {
        this.shapeMatch(alphaSub)
        // Structural constraints come after shape matching, so a joint is not
        // immediately torn apart by each body pulling toward its own rest pose.
        this.distance.solve(this.particles, h)
        for (const b of this.bodies) {
          solveArea(b.x, b.invMass, b.outline, b.restArea, p.areaStiffness, p.pressure)
        }
        this.solveGrab()
        // Contacts last: they must win over shape matching.
        solveContactPositions(this.bodies, this.contactPool, this.contactCount, maxCorrection)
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
