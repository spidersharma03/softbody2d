import {
  makeContact, solveContactPositions, solveContactVelocities, type Contact,
} from '../collision/ContactSolver'
import { pointSegment, safeFraction, seg } from '../collision/Proximity'
import { pairGap, pointInPoly, selfGap, type Poly } from '../collision/Validate'
import type { Shape } from '../geom/shapes'
import { polygonArea, solveArea } from './AreaConstraint'
import { solveStretchLimits } from './StretchLimit'
import { DistanceKind, DistanceSet, type DistanceOptions } from './constraints/DistanceSet'
import { PulleySet } from './constraints/PulleySet'
import { ParticlePool } from './ParticlePool'
import { matchCluster } from './ShapeMatcher'
import type { SoftBody } from './SoftBody'

import { BoxGrid } from './BoxGrid'

export interface WorldParams {
  gravity: number
  substeps: number
  iterations: number
  /** shape-match stiffness, expressed per frame — see step() for the substep correction */
  alpha: number
  /** blend toward the linear-deformation goal */
  beta: number
  areaStiffness: number
  /** target area as a multiple of rest area */
  pressure: number
  restitution: number
  friction: number
  /**
   * Friction on steep surfaces, if it should differ. A character that jumps
   * while pressed against a wall is held back by ordinary friction; a game sets
   * this low so walls are slippery and floors are not. Undefined = same as `friction`.
   */
  wallFriction?: number
  /** velocity damping, per second */
  damping: number
  selfCollision: boolean
  /**
   * Hard bounds on how far a triangulation edge may stretch or compress,
   * as a multiple of its rest length. These are inequality limits, inactive in
   * normal operation, and they do NOT add stiffness — they exist so that a body
   * with almost no shape-matching stiffness still cannot be shredded into
   * spikes by contacts. Set maxStretch to 0 to disable.
   */
  maxStretch: number
  minStretch: number
  /**
   * Gap the contact solver keeps between surfaces. Bodies rest this far apart.
   * It is the working room that lets contacts act before anything touches.
   */
  contactMargin: number
  /**
   * Gap the continuous test refuses to let any pair go below — the hard floor
   * under `contactMargin`. Must be smaller than it, and greater than zero.
   */
  minSeparation: number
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

/**
 * The world, and the step that advances it.
 *
 * NON-PENETRATION IS AN INVARIANT, NOT A TARGET. Every substep starts from a
 * state in which no outline crosses another, and ends in one:
 *
 *  1. Contacts are speculative. Every particle/edge pair that could come within
 *     reach this substep gets a contact that keeps the pair `contactMargin`
 *     apart. Approaches are stopped before they become overlaps.
 *
 *  2. The solver's result is then CHECKED, pair by pair, by a conservative
 *     continuous test over the whole motion from the start of the substep
 *     (`safeFraction`). It proves the motion safe or says how far it is safe.
 *
 *  3. A pair that fails gets hard constraints and the contacts are re-solved.
 *     Whatever still fails after that is not negotiated with: the bodies
 *     involved have their motion for this substep cut back to the part that was
 *     proven safe. Cutting back can only remove motion, so it terminates, and a
 *     body that does not move at all is always safe.
 *
 * Step 3 is what makes this a guarantee rather than a tendency: an iterative
 * solver can always fail to converge, and here failing to converge costs a
 * little momentum instead of an overlap.
 *
 * The same check guards against explosions from the other direction. No
 * particle may move further in a substep than its body's displacement budget,
 * so velocity — which is derived as Δx/h — is bounded by construction.
 */
/**
 * Where a step's time goes, in milliseconds, summed over every step taken while
 * it is attached to `World.profile`. Nothing is measured unless one is attached.
 */
export interface Profile {
  steps: number
  /** applying gravity and moving every particle forward */
  predict: number
  /** shape matching */
  match: number
  /** joints, pulleys, stretch limits, area, the grab */
  constraints: number
  /** contact search: boxes around every body and edge, and the sweep that pairs bodies up */
  broad: number
  /** contact search: particles of one body against the edges of another */
  pairs: number
  /** contact search: particles of a body against its own edges */
  self: number
  /** contact search: particles against the world's walls */
  walls: number
  /** holding particles to their budget and solving contact positions */
  solve: number
  /** checking the substep's result and repairing it where it is not safe */
  check: number
  /** velocities from positions, restitution and friction */
  velocity: number
  /** body pairs handed to the particle-edge test (a body against itself counts as one) */
  bodyPairs: number
  /** particle-edge pairs that passed the body-level culling and had their boxes compared */
  tests: number
  /** contacts generated, summed over substeps */
  found: number
  /** bodies proven clear of themselves without a search, summed over substeps */
  selfSkipped: number
}

export function newProfile(): Profile {
  return { steps: 0, predict: 0, match: 0, constraints: 0, broad: 0, pairs: 0, self: 0, walls: 0, solve: 0, check: 0, velocity: 0, bodyPairs: 0, tests: 0, found: 0, selfSkipped: 0 }
}

/** Fill in `selfClearance` and `restFit` for a body: both depend only on its rest shape. */
function measureSelfClearance(b: SoftBody): void {
  const R = b.rest, n = b.n, o = b.outline
  let cx = 0, cy = 0
  for (let i = 0; i < n; i++) { cx += R[i * 2]; cy += R[i * 2 + 1] }
  cx /= n; cy /= n
  let xx = 0, xy = 0, yy = 0
  for (let i = 0; i < n; i++) {
    const rx = R[i * 2] - cx, ry = R[i * 2 + 1] - cy
    xx += rx * rx; xy += rx * ry; yy += ry * ry
  }
  const det = xx * yy - xy * xy
  b.restFit[0] = cx; b.restFit[1] = cy
  // a shape with no spread in some direction has no affine fit worth the name
  if (!(det > 1e-12 * (xx + yy) * (xx + yy)) || !Number.isFinite(det)) { b.selfClearance = 0; return }
  b.restFit[2] = yy / det; b.restFit[3] = -xy / det; b.restFit[4] = xx / det
  let least = Infinity
  for (let e = 0; e < o.length; e++) {
    const a = o[e], c = o[(e + 1) % o.length]
    for (let i = 0; i < n; i++) {
      if (i === a || i === c) continue
      const d = pointSegment(R[i * 2], R[i * 2 + 1], R[a * 2], R[a * 2 + 1], R[c * 2], R[c * 2 + 1])
      if (d < least) least = d
    }
  }
  b.selfClearance = Number.isFinite(least) ? least : 0
}

export class World {
  /** Gauss-Seidel sweeps over the contacts per solver iteration. */
  static readonly CONTACT_SWEEPS = 3
  /** Times the solver is given a chance to fix a failed pair before its motion is cut back. */
  static readonly RESOLVE_PASSES = 2

  /**
   * Per-substep movement budgets, as fractions of the CFL step. A dragged
   * particle and a violated joint both become slingshots at the full budget —
   * velocity is Δx/h, so a whole cell per substep is already ~190 units/s.
   */
  static readonly GRAB_BUDGET = 0.25
  static readonly CONSTRAINT_BUDGET = 0.5

  /**
   * A body may move this much further in a substep than its velocity alone
   * would carry it, as a fraction of the mean length of ITS OWN boundary edges.
   * The allowance is what lets a resting body respond to a push; the cap is what
   * stops a bad correction from becoming a launch.
   *
   * It is the body's own edge, not the world's average, because the contact
   * search has to reach as far as the budget does: measured against a road's
   * long edges, a small crate was given room to move half its own width per
   * substep, and so was searched against itself, and everything near it, out to
   * that distance. A fixed body gets no allowance at all: it cannot be pushed.
   */
  static readonly DISPLACEMENT_SLACK = 0.2
  /**
   * …plus this multiple of the distance it has already covered in the substep.
   * A fast body needs room to be deflected, not only stopped. At 0.5 a dragged
   * pile had its motion cut back in 18% of substeps; at 1 it is about 1%, for
   * about a quarter more contact work.
   */
  static readonly DISPLACEMENT_GAIN = 1
  /**
   * A body with at least this many outline edges is searched through a grid
   * over them. Below it, the plain loop over the edges is quicker than building one.
   */
  static readonly GRID_EDGES = 24
  /** ...and one with at least this many particles through a grid over those. */
  static readonly GRID_PARTICLES = 64

  /**
   * How fast a body's pressure follows the setting, in multiples of rest area
   * per second. Slow on purpose: with a high β a body has almost no resistance
   * to changing its proportions, and extra pressure reshapes it (a 2.2 × 1.2 box
   * at 1.08× settles nearer 2.0 × 1.65). Let that happen in a tenth of a second
   * and the box throws itself off the floor; over most of a second it just
   * settles into its new shape.
   */
  static readonly PRESSURE_RATE = 0.15
  /** How fast a body that started small grows, in fractions of full size per second. */
  static readonly GROWTH_RATE = 1.5

  readonly bodies: SoftBody[] = []
  /** attach a `newProfile()` to have every step's time accounted for; null costs nothing */
  profile: Profile | null = null

  /** every particle in the world, contiguously — bodies hold views into this */
  readonly particles = new ParticlePool()
  /** distance constraints; they may span two bodies, which is what makes joints work */
  readonly distance = new DistanceSet()
  readonly pulleys = new PulleySet()
  bounds: Bounds = { minX: -10, maxX: 10, minY: 0, maxY: 14 }

  params: WorldParams = {
    gravity: 12,
    substeps: 8,
    iterations: 1,
    alpha: 0.43,
    beta: 0.96,
    areaStiffness: 0.61,
    pressure: 1.08,
    restitution: 0.1,
    friction: 0.4,
    damping: 0.15,
    selfCollision: true,
    maxStretch: 1.6,
    minStretch: 0.4,
    contactMargin: 0.025,
    minSeparation: 0.0025,
  }

  grab: Grab | null = null

  /** Bumped whenever a body is added or removed, so views can resync. */
  revision = 0

  /**
   * Diagnostics for the safety guards, reset every step.
   *
   * `clamped`   particle-substeps where the speed limit engaged
   * `limited`   particle-substeps where the displacement budget engaged
   * `hard`      pairs the continuous test caught and the solver then fixed
   * `truncated` substeps in which some body's motion had to be cut back
   * `rejected`  bodies dropped because there was no free space to put them in
   */
  readonly stats = { clamped: 0, limited: 0, hard: 0, truncated: 0, rejected: 0 }

  // --- collision topology, rebuilt whenever the body set changes ---
  /** boundary edges of every body, as flat pool indices; a→b runs along the outline */
  private edgeA = new Int32Array(0)
  private edgeB = new Int32Array(0)
  /** first edge of each body; one extra entry holds the total */
  private edgeStart = new Int32Array(1)
  /** mean boundary edge length — the length scale of the collision geometry */
  private scale = 1
  /** mean triangle extent — the length scale of the speed limits */
  private cell = 1
  private topologyDirty = true

  // --- per-substep scratch ---
  /**
   * Where each particle stood after the first solver pass of the substep, and
   * how far from there its body's particles may still end up. Together they
   * bound the substep's motion: a particle starts at `prev` and finishes within
   * `bodyR` of `mid`, so its whole path lies in the box around those two points.
   */
  private mid = new Float64Array(0)
  private bodyR = new Float64Array(0)
  /** furthest any particle of the body is from `prev` at `mid` — in the world, and relative to the body's own drift */
  private bodyFar = new Float64Array(0)
  private bodyFarRel = new Float64Array(0)
  /** 1 where this substep's search has proven a body clear of itself */
  private selfClear = new Uint8Array(0)
  /** mean rest length of each body's outline edges */
  private bodyEdge = new Float64Array(0)
  private bodyDrift = new Float64Array(0)
  private edgeBoxSelf = new Float64Array(0)
  private bodyBox = new Float64Array(0)
  private edgeBox = new Float64Array(0)
  private edgePick = new Int32Array(0)
  /** One grid over the edge boxes of each body with enough edges to need one: [body * 2] against others, [body * 2 + 1] against itself. */
  private grids: (BoxGrid | undefined)[] = []
  private searchId = 0
  private particleGrids: (BoxGrid | undefined)[] = []
  private pathBox = new Float64Array(0)
  private disp = new Float64Array(0)
  private parent = new Int32Array(0)
  private groupMin = new Float64Array(0)
  private bodyScale = new Float64Array(0)
  private sweepLo = new Float64Array(0)
  private sweepHi = new Float64Array(0)
  private sweepOrder = new Int32Array(0)
  private sweepPairs = new Float64Array(64)
  private pscale = new Float64Array(0)

  // --- contact pool: contacts are recycled every substep, never reallocated ---
  private contactPool: Contact[] = []
  private contactCount = 0
  private active: Contact[] = []
  private activeCount = 0
  /** contacts that pushed during the last substep — read `contactTotal` entries */
  get contacts(): readonly Contact[] { return this.active }
  get contactTotal(): number { return this.activeCount }

  private lastSelfCollision = true

  add(body: SoftBody): SoftBody {
    // alloc first: it may reallocate the pool, which invalidates every existing view.
    const base = this.particles.alloc(body.n)
    this.bodies.push(body)
    body.bindTo(this.particles, base)
    // Not yet part of the checked state: the next step decides how it enters.
    body.fresh = true
    this.refreshViews()
    this.topologyDirty = true
    this.revision++
    return body
  }

  remove(body: SoftBody): void {
    const i = this.bodies.indexOf(body)
    if (i < 0) return
    this.bodies.splice(i, 1)
    this.distance.removeForBody(body.id)
    this.pulleys.removeForBody(body.id)
    if (this.grab?.body === body) this.grab = null
    this.rebuildParticles()
    this.topologyDirty = true
    this.revision++
  }

  clear(): void {
    this.bodies.length = 0
    this.distance.clear()
    this.pulleys.clear()
    this.particles.clear()
    this.topologyDirty = true
    this.grab = null
    this.activeCount = 0
    this.contactCount = 0
    this.revision++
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
    const snaps = this.bodies.map(b => ({
      x: Float64Array.from(b.x),
      v: Float64Array.from(b.v),
      safe: Float64Array.from(this.particles.safe.subarray(b.base * 2, (b.base + b.n) * 2)),
    }))
    this.particles.clear()
    for (const b of this.bodies) b.rebase(this.particles.alloc(b.n))
    this.refreshViews()
    this.bodies.forEach((b, i) => {
      b.x.set(snaps[i].x)
      b.prev.set(snaps[i].x)
      b.v.set(snaps[i].v)
      this.particles.safe.set(snaps[i].safe, b.base * 2)
      b.writeMassToPool()
    })
    const byId = new Map(this.bodies.map(b => [b.id, b]))
    const resolve = (bodyId: number, local: number) => {
      const b = byId.get(bodyId)
      return b ? b.particle(local) : -1
    }
    this.distance.rebind(resolve)
    this.pulleys.rebind(resolve)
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

  /** Change the length a distance constraint holds — a muscle, a winch. */
  setDistanceRest(index: number, rest: number): void {
    this.distance.setRest(index, rest)
  }

  /** Drop one distance constraint — a rope being cut. */
  removeDistance(index: number): void {
    this.distance.remove(index)
  }

  /**
   * A rope from particle A over two fixed wheels, at (px, py) and (qx, qy), down
   * to particle B. `length` is the rope on the two hanging sides only; it
   * defaults to what is there now, so the rope starts exactly taut.
   */
  addPulley(
    a: SoftBody, la: number, b: SoftBody, lb: number,
    px: number, py: number, qx: number, qy: number, length?: number,
  ): number {
    const ga = a.particle(la), gb = b.particle(lb)
    const x = this.particles.x
    const len = length ??
      Math.hypot(x[ga * 2] - px, x[ga * 2 + 1] - py) + Math.hypot(x[gb * 2] - qx, x[gb * 2 + 1] - qy)
    return this.pulleys.add(a.id, la, ga, b.id, lb, gb, px, py, qx, qy, len)
  }

  /** Weld two particles together — a distance constraint with zero rest length. */
  addPin(a: SoftBody, la: number, b: SoftBody, lb: number, compliance = 0): number {
    return this.addDistance(a, la, b, lb, { rest: 0, compliance })
  }

  markTopologyDirty(): void {
    this.topologyDirty = true
  }

  private rebuildTopology(): void {
    const nb = this.bodies.length
    let edges = 0
    for (const b of this.bodies) edges += b.outline.length
    this.edgeA = new Int32Array(edges)
    this.edgeB = new Int32Array(edges)
    this.edgeStart = new Int32Array(nb + 1)
    this.edgeBox = new Float64Array(edges * 4)
    this.edgePick = new Int32Array(edges)
    this.bodyR = new Float64Array(nb)
    this.bodyFar = new Float64Array(nb)
    this.bodyFarRel = new Float64Array(nb)
    this.selfClear = new Uint8Array(nb)
    this.bodyEdge = new Float64Array(nb)
    this.bodyDrift = new Float64Array(nb * 2)
    this.edgeBoxSelf = new Float64Array(edges * 4)
    this.bodyBox = new Float64Array(nb * 4)
    this.parent = new Int32Array(nb)
    this.groupMin = new Float64Array(nb)
    this.bodyScale = new Float64Array(nb)

    let k = 0
    let lengthSum = 0
    let extentSum = 0
    let tris = 0
    for (let bi = 0; bi < nb; bi++) {
      const b = this.bodies[bi]
      const o = b.outline
      if (b.selfClearance < 0) measureSelfClearance(b)
      this.edgeStart[bi] = k
      const before = lengthSum
      for (let i = 0; i < o.length; i++) {
        const a = o[i], c = o[(i + 1) % o.length]
        this.edgeA[k] = b.base + a
        this.edgeB[k] = b.base + c
        lengthSum += Math.hypot(b.rest[a * 2] - b.rest[c * 2], b.rest[a * 2 + 1] - b.rest[c * 2 + 1])
        k++
      }
      this.bodyEdge[bi] = o.length > 0 ? Math.max(0.02, (lengthSum - before) / o.length) : 1
      for (let t = 0; t < b.tris.length; t += 3) {
        const a = b.tris[t] * 2, c = b.tris[t + 1] * 2, d = b.tris[t + 2] * 2
        extentSum += Math.max(
          Math.abs(b.rest[c] - b.rest[a]), Math.abs(b.rest[d] - b.rest[a]),
          Math.abs(b.rest[c + 1] - b.rest[a + 1]), Math.abs(b.rest[d + 1] - b.rest[a + 1]),
        )
        tris++
      }
    }
    this.edgeStart[nb] = k
    this.scale = edges > 0 ? Math.max(0.02, lengthSum / edges) : 1
    this.cell = tris > 0 ? Math.max(0.05, extentSum / tris) : 1
    this.topologyDirty = false
  }

  // ------------------------------------------------------------------ contacts

  private nextContact(): Contact {
    if (this.contactCount === this.contactPool.length) this.contactPool.push(makeContact())
    const c = this.contactPool[this.contactCount++]
    c.lambdaN = 0
    c.hard = false
    c.near = true
    return c
  }

  /**
   * Create a contact for every particle/edge pair that could come within
   * `margin` of each other during a motion in which every particle starts at
   * `from` and finishes no further than its body's `bodyR` from `mid`.
   *
   * This list is also exactly the set of pairs the continuous test has to look
   * at. A particle's whole path lies inside the box around its `from` and `mid`
   * positions, grown by `bodyR`; an edge's inside the box around its endpoints'.
   * If those boxes are further apart than the margin, the pair cannot get close,
   * let alone cross.
   *
   * Boxes follow the motion instead of surrounding it. A body dragged half a
   * unit in one substep sweeps a thin lane, not a disc a unit across — and a
   * disc that size pairs it with half the scene. For pairs within ONE body the
   * boxes are taken relative to the body's own average motion, which is what
   * matters there: a body flying across the world is not moving relative to
   * itself.
   *
   * Every particle of a body is tested, not only those on its outline, so an
   * interior particle cannot be squeezed out into a neighbour either.
   */
  private findContacts(from: Float64Array, mid: Float64Array, margin: number): void {
    const nb = this.bodies.length
    const selfOn = this.params.selfCollision
    const bodyBox = this.bodyBox
    const edgeBox = this.edgeBox
    const edgeBoxSelf = this.edgeBoxSelf
    const prof = this.profile
    let clock = prof ? performance.now() : 0
    this.searchId++

    for (let bi = 0; bi < nb; bi++) {
      const b = this.bodies[bi]
      const g0 = b.base * 2, g1 = (b.base + b.n) * 2
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      let mx = 0, my = 0, far = 0
      for (let g = g0; g < g1; g += 2) {
        const px = from[g], py = from[g + 1], qx = mid[g], qy = mid[g + 1]
        if (px < minX) minX = px
        if (px > maxX) maxX = px
        if (py < minY) minY = py
        if (py > maxY) maxY = py
        if (qx < minX) minX = qx
        if (qx > maxX) maxX = qx
        if (qy < minY) minY = qy
        if (qy > maxY) maxY = qy
        const dx = qx - px, dy = qy - py
        mx += dx; my += dy
        const d2 = dx * dx + dy * dy
        if (d2 > far) far = d2
      }
      mx /= b.n; my /= b.n
      bodyBox[bi * 4] = minX; bodyBox[bi * 4 + 1] = minY
      bodyBox[bi * 4 + 2] = maxX; bodyBox[bi * 4 + 3] = maxY
      this.bodyFar[bi] = Math.sqrt(far)
      this.bodyDrift[bi * 2] = mx
      this.bodyDrift[bi * 2 + 1] = my

      // (a fixed body cannot fold into itself: nothing in it moves)
      let withSelf = selfOn && !b.selfTangled && !b.isStatic
      this.selfClear[bi] = 0
      if (withSelf) {
        let rel = 0
        for (let g = g0; g < g1; g += 2) {
          const dx = mid[g] - from[g] - mx, dy = mid[g + 1] - from[g + 1] - my
          const d2 = dx * dx + dy * dy
          if (d2 > rel) rel = d2
        }
        this.bodyFarRel[bi] = Math.sqrt(rel)
        if (this.provenClear(b, from, 2 * (this.bodyFarRel[bi] + this.bodyR[bi]) + margin)) {
          this.selfClear[bi] = 1
          withSelf = false
          if (prof) prof.selfSkipped++
        }
      }

      const R = this.bodyR[bi]
      for (let e = this.edgeStart[bi], end = this.edgeStart[bi + 1]; e < end; e++) {
        const a = this.edgeA[e] * 2, c = this.edgeB[e] * 2
        const ax = from[a], ay = from[a + 1], cx = from[c], cy = from[c + 1]
        const lox = ax < cx ? ax : cx, hix = ax > cx ? ax : cx
        const loy = ay < cy ? ay : cy, hiy = ay > cy ? ay : cy
        const ux = mid[a], uy = mid[a + 1], vx = mid[c], vy = mid[c + 1]
        edgeBox[e * 4] = Math.min(lox, ux, vx) - R
        edgeBox[e * 4 + 1] = Math.min(loy, uy, vy) - R
        edgeBox[e * 4 + 2] = Math.max(hix, ux, vx) + R
        edgeBox[e * 4 + 3] = Math.max(hiy, uy, vy) + R
        if (withSelf) {
          edgeBoxSelf[e * 4] = Math.min(lox, ux - mx, vx - mx) - R
          edgeBoxSelf[e * 4 + 1] = Math.min(loy, uy - my, vy - my) - R
          edgeBoxSelf[e * 4 + 2] = Math.max(hix, ux - mx, vx - mx) + R
          edgeBoxSelf[e * 4 + 3] = Math.max(hiy, uy - my, vy - my) + R
        }
      }
    }

    // Sweep along one axis instead of trying every body against every other,
    // and check the other axis before keeping a pair. A pair can only matter if
    // the extents of the two motions, each grown by its budget and half the
    // margin, overlap on both axes — which is the box test in `pairContacts`,
    // so nothing that test would let through is skipped here.
    if (this.sweepLo.length < nb * 2) {
      this.sweepLo = new Float64Array(nb * 4)
      this.sweepHi = new Float64Array(nb * 4)
    }
    if (this.sweepOrder.length !== nb * 2) {
      // one order per axis, kept from search to search: it barely changes
      this.sweepOrder = new Int32Array(nb * 2)
      for (let bi = 0; bi < nb; bi++) this.sweepOrder[bi] = this.sweepOrder[nb + bi] = bi
    }
    // The sweep runs along the axis the bodies are more spread out on (a tall
    // heap is swept bottom to top), with the other axis as the second check.
    let sumX = 0, sumY = 0, sqX = 0, sqY = 0
    for (let bi = 0; bi < nb; bi++) {
      // (a hair extra, so rounding here can never be stricter than the test it stands in for)
      const grow = this.bodyR[bi] + margin * 0.5 + 1e-9
      this.sweepLo[bi * 2] = bodyBox[bi * 4] - grow
      this.sweepLo[bi * 2 + 1] = bodyBox[bi * 4 + 1] - grow
      this.sweepHi[bi * 2] = bodyBox[bi * 4 + 2] + grow
      this.sweepHi[bi * 2 + 1] = bodyBox[bi * 4 + 3] + grow
      const cx = bodyBox[bi * 4] + bodyBox[bi * 4 + 2], cy = bodyBox[bi * 4 + 1] + bodyBox[bi * 4 + 3]
      sumX += cx; sumY += cy; sqX += cx * cx; sqY += cy * cy
    }
    const axis = sqY - (sumY * sumY) / nb > sqX - (sumX * sumX) / nb ? 1 : 0
    const other = 1 - axis
    const lo = this.sweepLo, hi = this.sweepHi
    const order = this.sweepOrder.subarray(axis * nb, axis * nb + nb)
    for (let i = 1; i < nb; i++) {
      const b = order[i], key = lo[b * 2 + axis]
      let j = i - 1
      while (j >= 0 && lo[order[j] * 2 + axis] > key) { order[j + 1] = order[j]; j-- }
      order[j + 1] = b
    }
    // Collect the pairs, then visit them in the order the plain double loop
    // would: body by body, partner by partner. The contact list is solved in
    // sequence, so its order is part of the result, and it should not depend on
    // where things happen to be along x.
    let count = 0
    let pairs = this.sweepPairs
    const push = (key: number) => {
      if (count === pairs.length) {
        const grown = new Float64Array(Math.max(64, pairs.length * 2))
        grown.set(pairs)
        pairs = this.sweepPairs = grown
      }
      pairs[count++] = key
    }
    for (let i = 0; i < nb; i++) {
      const bi = order[i]
      const A = this.bodies[bi]
      // (a fixed body cannot fold into itself: nothing in it moves)
      if (selfOn && !A.selfTangled && !A.isStatic && !this.selfClear[bi]) push(bi * nb + bi)
      const reach = hi[bi * 2 + axis]
      const lo2 = lo[bi * 2 + other], hi2 = hi[bi * 2 + other]
      for (let j = i + 1; j < nb; j++) {
        const bj = order[j]
        if (lo[bj * 2 + axis] > reach) break
        if (lo[bj * 2 + other] > hi2 || hi[bj * 2 + other] < lo2) continue
        const B = this.bodies[bj]
        // two fixed bodies have nothing to solve; filtered pairs are not pairs at all
        if (A.isStatic && B.isStatic) continue
        if (!A.collidesWith(B)) continue
        push(bi * nb + bj)
        push(bj * nb + bi)
      }
    }
    const sorted = pairs.subarray(0, count).sort()
    if (!prof) {
      for (let k = 0; k < count; k++) {
        const key = sorted[k]
        const bi = Math.floor(key / nb)
        this.pairContacts(bi, key - bi * nb, from, mid, margin)
      }
      return
    }
    let now = performance.now()
    prof.broad += now - clock
    clock = now
    prof.bodyPairs += count
    const before = this.contactCount
    for (let k = 0; k < count; k++) {
      const key = sorted[k]
      const bi = Math.floor(key / nb), bj = key - bi * nb
      this.pairContacts(bi, bj, from, mid, margin)
      now = performance.now()
      if (bi === bj) prof.self += now - clock
      else prof.pairs += now - clock
      clock = now
    }
    prof.found += this.contactCount - before
  }

  /**
   * Is every particle of `b` certainly further than `reach` from every outline
   * edge of `b` it is not an end of? If so, searching the body against itself
   * would find nothing, and can be skipped without changing the result.
   *
   * The proof needs no pair. Fit one affine map to the body: positions ≈ F·rest + t.
   * An affine map takes segments to segments and shrinks no distance by more than
   * its smallest stretch, so under the fit alone every particle-edge distance is
   * at least that stretch times the rest shape's clearance. The real particles
   * sit within `e` of the fitted ones, which can bring a particle and an edge
   * closer by 2e at most. What is left is a floor under every distance in the
   * body; if the floor is above `reach`, the body is clear.
   *
   * Two passes over the particles, against particles × edges for the search. It
   * succeeds for a body that is stretched, squashed, sheared or turned as a
   * whole, and gives up (correctly) on one that is bending.
   */
  private provenClear(b: SoftBody, from: Float64Array, reach: number): boolean {
    const D = b.selfClearance
    if (!(D > reach)) return false
    const R = b.rest, n = b.n, g0 = b.base * 2
    const cx = b.restFit[0], cy = b.restFit[1]
    let sx = 0, sy = 0, a00 = 0, a01 = 0, a10 = 0, a11 = 0
    for (let i = 0; i < n; i++) {
      const x = from[g0 + i * 2], y = from[g0 + i * 2 + 1]
      const rx = R[i * 2] - cx, ry = R[i * 2 + 1] - cy
      sx += x; sy += y
      a00 += x * rx; a01 += x * ry
      a10 += y * rx; a11 += y * ry
    }
    sx /= n; sy /= n
    const i00 = b.restFit[2], i01 = b.restFit[3], i11 = b.restFit[4]
    const f00 = a00 * i00 + a01 * i01, f01 = a00 * i01 + a01 * i11
    const f10 = a10 * i00 + a11 * i01, f11 = a10 * i01 + a11 * i11
    // the smaller singular value of F
    const stretch = Math.abs(Math.hypot(f00 + f11, f10 - f01) - Math.hypot(f00 - f11, f01 + f10)) / 2
    // how far a particle may sit from its fitted place before the floor reaches `reach` (with a hair to spare for rounding)
    const room = (stretch * D - reach * (1 + 1e-9) - 1e-12) / 2
    if (!(room > 0)) return false
    const room2 = room * room
    for (let i = 0; i < n; i++) {
      const rx = R[i * 2] - cx, ry = R[i * 2 + 1] - cy
      const dx = from[g0 + i * 2] - sx - f00 * rx - f01 * ry
      const dy = from[g0 + i * 2 + 1] - sy - f10 * rx - f11 * ry
      if (!(dx * dx + dy * dy < room2)) return false
    }
    return true
  }

  /** Contacts between the particles of body `bi` and the outline edges of body `bj`. */
  private pairContacts(bi: number, bj: number, from: Float64Array, mid: Float64Array, margin: number): void {
    const W = this.particles.invMass
    const V = this.particles.v
    const floorSep = this.params.minSeparation
    const bodyBox = this.bodyBox
    const edgeBox = this.edgeBox
    const edgeBoxSelf = this.edgeBoxSelf
    const A = this.bodies[bi]
    const padV = this.bodyR[bi] + margin
    const same = bi === bj
    const B = this.bodies[bj]

    // No pair can start further apart than the two budgets and the margin.
    const reach = same
      ? 2 * (this.bodyFarRel[bi] + this.bodyR[bi]) + margin
      : this.bodyFar[bi] + this.bodyFar[bj] + padV + this.bodyR[bj]
    const boxes = same ? edgeBoxSelf : edgeBox
    const driftX = same ? this.bodyDrift[bi * 2] : 0
    const driftY = same ? this.bodyDrift[bi * 2 + 1] : 0

    // A body with many edges is searched through a grid over their boxes
    // instead of edge by edge. The grid applies the same box test and hands the
    // edges back in the same order, so the contacts come out identical.
    const e0 = this.edgeStart[bj], e1 = this.edgeStart[bj + 1]
    const grid = e1 - e0 >= World.GRID_EDGES ? this.edgeGrid(bj, same, boxes) : null
    let list = this.edgePick
    let picked = 0
    // one grid query per particle, rather than every particle against the picked edges
    let each = false
    // the box around the picked edges: a particle whose path misses it can meet none of them
    let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity
    if (same) {
      if (grid) each = true
      else {
        for (let e = e0; e < e1; e++) list[picked++] = e
        ux0 = uy0 = -Infinity; ux1 = uy1 = Infinity
      }
    } else {
      // Only B's edges that reach A's box can pair with any of A's particles.
      const ax0 = bodyBox[bi * 4] - padV, ay0 = bodyBox[bi * 4 + 1] - padV
      const ax1 = bodyBox[bi * 4 + 2] + padV, ay1 = bodyBox[bi * 4 + 3] + padV
      const rB = this.bodyR[bj]
      if (bodyBox[bj * 4] - rB > ax1 || bodyBox[bj * 4 + 2] + rB < ax0 ||
          bodyBox[bj * 4 + 1] - rB > ay1 || bodyBox[bj * 4 + 3] + rB < ay0) return
      if (grid) {
        picked = grid.query(ax0, ay0, ax1, ay1)
        list = grid.out
        // (a particle's box lies inside A's, so asking per particle finds no edge this did not)
        if (picked >= World.GRID_EDGES) each = true
      } else {
        for (let e = e0; e < e1; e++) {
          if (edgeBox[e * 4] > ax1 || edgeBox[e * 4 + 2] < ax0 ||
              edgeBox[e * 4 + 1] > ay1 || edgeBox[e * 4 + 3] < ay0) continue
          list[picked++] = e
        }
      }
      if (picked === 0) return
      if (!each) {
        for (let q = 0; q < picked; q++) {
          const e = list[q]
          if (edgeBox[e * 4] < ux0) ux0 = edgeBox[e * 4]
          if (edgeBox[e * 4 + 1] < uy0) uy0 = edgeBox[e * 4 + 1]
          if (edgeBox[e * 4 + 2] > ux1) ux1 = edgeBox[e * 4 + 2]
          if (edgeBox[e * 4 + 3] > uy1) uy1 = edgeBox[e * 4 + 3]
        }
      }
    }
    let tests = 0

    // Likewise for a body with many particles against a few edges: ask a grid
    // over its particles' path boxes which of them reach the picked edges.
    let some: Int32Array | null = null
    let count = A.n
    if (!same && !each && A.n >= World.GRID_PARTICLES) {
      const pg = this.particleGrid(bi, from, mid, padV)
      if (pg) {
        count = pg.query(ux0, uy0, ux1, uy1)
        some = pg.out
      }
    }

    for (let k = 0; k < count; k++) {
      const gp = some ? some[k] : A.base + k
      const i = gp - A.base
      const px = from[gp * 2], py = from[gp * 2 + 1]
      const qx = mid[gp * 2] - driftX, qy = mid[gp * 2 + 1] - driftY
      // the box this particle's path lies in
      const lox = (px < qx ? px : qx) - padV, hix = (px > qx ? px : qx) + padV
      const loy = (py < qy ? py : qy) - padV, hiy = (py > qy ? py : qy) + padV
      const wp = W[gp]

      if (each) {
        picked = grid!.query(lox, loy, hix, hiy)
        list = grid!.out
      } else if (hix < ux0 || lox > ux1 || hiy < uy0 || loy > uy1) continue
      tests += picked

      for (let q = 0; q < picked; q++) {
        const e = list[q]
        if (!each && (hix < boxes[e * 4] || lox > boxes[e * 4 + 2] ||
            hiy < boxes[e * 4 + 1] || loy > boxes[e * 4 + 3])) continue
        const ga = this.edgeA[e], gb = this.edgeB[e]
        if (same && (gp === ga || gp === gb)) continue
        // Nothing in this pair can move: there is nothing to solve or to check.
        if (wp === 0 && W[ga] === 0 && W[gb] === 0) continue

        const d0 = pointSegment(px, py, from[ga * 2], from[ga * 2 + 1], from[gb * 2], from[gb * 2 + 1])
        if (!(d0 <= reach)) continue
        const t0 = seg.t

        let m = margin
        if (same) {
          // Parts of one outline can sit closer at rest than the margin (a
          // notch, a thin limb). Never ask a body to hold itself further
          // apart than half of what it was built with.
          const la = ga - B.base, lb = gb - B.base
          const r = pointSegment(
            A.rest[i * 2], A.rest[i * 2 + 1],
            B.rest[la * 2], B.rest[la * 2 + 1], B.rest[lb * 2], B.rest[lb * 2 + 1],
          )
          if (r * 0.5 < m) m = r * 0.5
          // restore the scratch values for the pair itself
          pointSegment(px, py, from[ga * 2], from[ga * 2 + 1], from[gb * 2], from[gb * 2 + 1])
        }

        const c = this.nextContact()
        c.bi = bi; c.pi = i; c.bj = bj
        c.ea = ga - B.base; c.eb = gb - B.base
        c.gp = gp; c.ga = ga; c.gb = gb
        c.t = t0
        c.d0 = d0
        // Above the floor a pair may close down to it. Already below it (a
        // squeeze the solver could not resolve), it may not close at all —
        // the sliver of slack only keeps rounding from reading as approach.
        c.floor = d0 >= floorSep ? floorSep : d0 * 0.999999
        c.margin = m
        c.side = t0 > 0 && t0 < 1 ? (seg.cross > 0 ? 1 : seg.cross < 0 ? -1 : 0) : 0

        if (d0 > 1e-12) {
          c.n0x = (px - seg.qx) / d0
          c.n0y = (py - seg.qy) / d0
        } else {
          const ex = from[gb * 2] - from[ga * 2], ey = from[gb * 2 + 1] - from[ga * 2 + 1]
          const len = Math.hypot(ex, ey) || 1
          c.n0x = ey / len
          c.n0y = -ex / len
        }
        c.nx = c.n0x
        c.ny = c.n0y

        const u = 1 - t0
        c.preVn =
          (V[gp * 2] - V[ga * 2] * u - V[gb * 2] * t0) * c.n0x +
          (V[gp * 2 + 1] - V[ga * 2 + 1] * u - V[gb * 2 + 1] * t0) * c.n0y
      }
    }
    if (this.profile) this.profile.tests += tests
  }

  /** The grid over body `bj`'s edge boxes for this search, built the first time it is asked for. */
  private edgeGrid(bj: number, self: boolean, boxes: Float64Array): BoxGrid | null {
    const k = bj * 2 + (self ? 1 : 0)
    const grid = this.grids[k] ?? (this.grids[k] = new BoxGrid())
    if (grid.builtFor !== this.searchId) {
      grid.builtFor = this.searchId
      grid.build(boxes, this.edgeStart[bj], this.edgeStart[bj + 1])
    }
    return grid.ok ? grid : null
  }

  /** The grid over the path boxes of body `bi`'s particles for this search, built the first time it is asked for. */
  private particleGrid(bi: number, from: Float64Array, mid: Float64Array, pad: number): BoxGrid | null {
    const grid = this.particleGrids[bi] ?? (this.particleGrids[bi] = new BoxGrid())
    if (grid.builtFor !== this.searchId) {
      grid.builtFor = this.searchId
      const A = this.bodies[bi]
      if (this.pathBox.length < this.particles.count * 4) this.pathBox = new Float64Array(this.particles.count * 4)
      const box = this.pathBox
      for (let gp = A.base, end = A.base + A.n; gp < end; gp++) {
        const px = from[gp * 2], py = from[gp * 2 + 1], qx = mid[gp * 2], qy = mid[gp * 2 + 1]
        // exactly the box `pairContacts` gives the particle
        box[gp * 4] = (px < qx ? px : qx) - pad
        box[gp * 4 + 1] = (py < qy ? py : qy) - pad
        box[gp * 4 + 2] = (px > qx ? px : qx) + pad
        box[gp * 4 + 3] = (py > qy ? py : qy) + pad
      }
      grid.build(box, A.base, A.base + A.n)
    }
    return grid.ok ? grid : null
  }

  /** Wall contacts for every particle that could reach a wall this substep. */
  private findWallContacts(from: Float64Array): void {
    const { minX, maxX, minY, maxY } = this.bounds
    const W = this.particles.invMass
    const V = this.particles.v
    const box = this.bodyBox
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi]
      // The body box was filled by findContacts and already spans the motion so far.
      const R = this.bodyR[bi]
      if (box[bi * 4] - R > minX && box[bi * 4 + 2] + R < maxX &&
          box[bi * 4 + 1] - R > minY && box[bi * 4 + 3] + R < maxY) continue
      const D = this.bodyFar[bi] + R
      for (let i = 0; i < b.n; i++) {
        const gp = b.base + i
        if (W[gp] === 0) continue
        const px = from[gp * 2], py = from[gp * 2 + 1]
        if (py - minY <= D) this.wall(bi, i, gp, 0, 1, px, minY, V)
        if (maxY - py <= D) this.wall(bi, i, gp, 0, -1, px, maxY, V)
        if (px - minX <= D) this.wall(bi, i, gp, 1, 0, minX, py, V)
        if (maxX - px <= D) this.wall(bi, i, gp, -1, 0, maxX, py, V)
      }
    }
  }

  private wall(
    bi: number, i: number, gp: number,
    nx: number, ny: number, ax: number, ay: number, V: Float64Array,
  ): void {
    const c = this.nextContact()
    c.bi = bi; c.pi = i; c.bj = -1
    c.ea = c.eb = 0
    c.gp = gp; c.ga = c.gb = gp
    c.t = 0
    c.ax = ax; c.ay = ay
    c.nx = c.n0x = nx
    c.ny = c.n0y = ny
    c.d0 = 0; c.floor = 0; c.side = 0; c.margin = 0
    c.preVn = V[gp * 2] * nx + V[gp * 2 + 1] * ny
  }

  /** Keep every particle inside the world. The box is convex, so this never lengthens a move. */
  private clampToBounds(): void {
    const { minX, maxX, minY, maxY } = this.bounds
    const X = this.particles.x
    const W = this.particles.invMass
    for (let g = 0, n = this.particles.count; g < n; g++) {
      if (W[g] === 0) continue
      const px = X[g * 2], py = X[g * 2 + 1]
      if (px < minX) X[g * 2] = minX
      else if (px > maxX) X[g * 2] = maxX
      if (py < minY) X[g * 2 + 1] = minY
      else if (py > maxY) X[g * 2 + 1] = maxY
    }
  }

  /**
   * Hold every particle to its body's displacement budget, and replace anything
   * non-finite. After this, the contact list is known to cover every pair that
   * could have come close.
   *
   * The budget is a capsule: within `bodyR` of the straight line from where the
   * particle started (`prev`) to where the first solver pass put it (`mid`).
   * The line matters. A contact's whole job is often to push a particle BACK
   * the way it came, and a budget drawn only around `mid` would forbid exactly
   * that, leaving the particle stuck inside whatever it ran into.
   */
  private limitDisplacement(count: boolean): void {
    const X = this.particles.x
    const Q = this.particles.prev
    const M = this.mid
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi]
      // (nothing moves a fixed body's particles, so there is nothing to hold back)
      if (b.isStatic) continue
      const R = this.bodyR[bi]
      const R2 = R * R
      for (let g = b.base * 2, end = (b.base + b.n) * 2; g < end; g += 2) {
        const px = X[g], py = X[g + 1]
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          X[g] = Q[g]
          X[g + 1] = Q[g + 1]
          continue
        }
        // closest point on the segment prev → mid
        const ex = M[g] - Q[g], ey = M[g + 1] - Q[g + 1]
        const l2 = ex * ex + ey * ey
        let t = l2 > 0 ? ((px - Q[g]) * ex + (py - Q[g + 1]) * ey) / l2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const cx = Q[g] + ex * t, cy = Q[g + 1] + ey * t
        const dx = px - cx, dy = py - cy
        const d2 = dx * dx + dy * dy
        if (d2 <= R2) continue
        const s = R / Math.sqrt(d2)
        X[g] = cx + dx * s
        X[g + 1] = cy + dy * s
        if (count) this.stats.limited++
      }
    }
  }

  /** Is every pair in the contact list proven safe over the motion prev → x? */
  private flagUnsafe(): boolean {
    const X = this.particles.x
    const Q = this.particles.prev
    let any = false
    for (let i = 0; i < this.contactCount; i++) {
      const c = this.contactPool[i]
      if (c.bj < 0) continue
      if (safeFraction(Q, X, c.gp, c.ga, c.gb, c.floor, c.d0) < 1) {
        if (!c.hard) { c.hard = true; this.stats.hard++ }
        any = true
      }
    }
    return any
  }

  private find(i: number): number {
    const p = this.parent
    while (p[i] !== i) {
      p[i] = p[p[i]]
      i = p[i]
    }
    return i
  }

  /**
   * The last line of defence: cut motion back until every pair is proven safe.
   *
   * For a failing pair the continuous test reports a fraction t of the motion
   * that IS safe. Scaling both bodies' motion by the same factor ≤ t replays a
   * prefix of that motion, which is safe by definition. Bodies that fail
   * together are therefore grouped and scaled together.
   *
   * Scaling one group changes how it moves relative to everything outside it,
   * so the whole list is re-tested and groups merge as new failures appear.
   * Scales only ever go down, and after a few rounds a failing group is simply
   * stopped — a body that does not move cannot fail against another that does
   * not move — so the loop ends with every pair safe, always.
   *
   * This whole-body form is used for changes made from outside the step, where
   * the motion is a teleport or a body growing into place and its shape must
   * survive being cut back. Inside a substep `truncate` is used instead.
   *
   * @returns true when anything had to be cut back
   */
  private truncateBodies(): boolean {
    const X = this.particles.x
    const Q = this.particles.prev
    const nb = this.bodies.length
    const n2 = this.particles.count * 2
    if (this.disp.length < n2) this.disp = new Float64Array(n2 * 2)
    const disp = this.disp
    let prepared = false
    let cut = false

    for (let pass = 0; pass < nb + 8; pass++) {
      let any = false
      for (let i = 0; i < this.contactCount; i++) {
        const c = this.contactPool[i]
        if (c.bj < 0) continue
        const t = safeFraction(Q, X, c.gp, c.ga, c.gb, c.floor, c.d0)
        if (t >= 1) continue

        if (!prepared) {
          for (let k = 0; k < n2; k++) disp[k] = X[k] - Q[k]
          for (let b = 0; b < nb; b++) { this.parent[b] = b; this.bodyScale[b] = 1 }
          prepared = true
        }
        if (!any) { this.groupMin.fill(1); any = true }

        const ra = this.find(c.bi), rb = this.find(c.bj)
        let m = this.groupMin[ra] < this.groupMin[rb] ? this.groupMin[ra] : this.groupMin[rb]
        if (t < m) m = t
        if (ra !== rb) this.parent[rb] = ra
        this.groupMin[ra] = m
      }
      if (!any) return cut
      cut = true

      for (let bi = 0; bi < nb; bi++) {
        const g = this.groupMin[this.find(bi)]
        if (g >= 1) continue
        // Leave headroom below the proven-safe fraction, and stop outright once
        // gentler cuts have had their chance.
        let f = pass >= 4 ? 0 : g * 0.9
        if (f < 1e-4) f = 0
        const s = (this.bodyScale[bi] *= f)
        const b = this.bodies[bi]
        for (let k = b.base * 2, end = (b.base + b.n) * 2; k < end; k++) {
          X[k] = s === 0 ? Q[k] : Q[k] + disp[k] * s
        }
      }
    }
    return cut
  }

  /**
   * The last line of defence inside a substep: cut motion back, particle by
   * particle, until every pair is proven safe.
   *
   * For a failing pair the continuous test reports a fraction t of the motion
   * that IS safe. Scaling the motion of its three particles by the same factor
   * ≤ t replays a prefix of that motion, which is safe by definition. Doing so
   * changes how those particles move relative to their other neighbours, so the
   * list is re-tested until a whole pass comes back clean.
   *
   * Scales only ever go down, and after a few rounds a failing pair's particles
   * are simply put back where they started — three particles that have not
   * moved cannot fail — so the loop ends with every pair safe, always. Only the
   * particles actually in trouble are held; the rest of the body keeps moving.
   *
   * @returns true when anything had to be cut back
   */
  private truncate(): boolean {
    const X = this.particles.x
    const Q = this.particles.prev
    const W = this.particles.invMass
    const total = this.particles.count
    if (this.disp.length < total * 2) this.disp = new Float64Array(total * 4)
    if (this.pscale.length < total) this.pscale = new Float64Array(total * 2)
    const disp = this.disp
    const scale = this.pscale
    let prepared = false

    for (let pass = 0; pass < total + 8; pass++) {
      let any = false
      for (let i = 0; i < this.contactCount; i++) {
        const c = this.contactPool[i]
        if (c.bj < 0) continue
        const t = safeFraction(Q, X, c.gp, c.ga, c.gb, c.floor, c.d0)
        if (t >= 1) continue

        if (!prepared) {
          for (let k = 0, n = total * 2; k < n; k++) disp[k] = X[k] - Q[k]
          scale.fill(1, 0, total)
          prepared = true
        }
        any = true
        // Leave headroom below the proven-safe fraction, and stop outright once
        // gentler cuts have had their chance.
        let f = pass >= 3 ? 0 : t * 0.9
        if (f < 1e-3) f = 0
        for (let k = 0; k < 3; k++) {
          const g = k === 0 ? c.gp : k === 1 ? c.ga : c.gb
          const s = (scale[g] *= f)
          X[g * 2] = s === 0 ? Q[g * 2] : Q[g * 2] + disp[g * 2] * s
          X[g * 2 + 1] = s === 0 ? Q[g * 2 + 1] : Q[g * 2 + 1] + disp[g * 2 + 1] * s
          // A driven body has no shape matching to pull it back together, so it
          // is held back as a whole or not at all.
          if (W[g] === 0 && disp[g * 2] * disp[g * 2] + disp[g * 2 + 1] * disp[g * 2 + 1] > 0) {
            const b = this.bodies[k === 0 ? c.bi : c.bj]
            for (let q = b.base, end = b.base + b.n; q < end; q++) {
              if (W[q] !== 0 || scale[q] <= s) continue
              scale[q] = s
              X[q * 2] = s === 0 ? Q[q * 2] : Q[q * 2] + disp[q * 2] * s
              X[q * 2 + 1] = s === 0 ? Q[q * 2 + 1] : Q[q * 2 + 1] + disp[q * 2 + 1] * s
            }
          }
        }
      }
      if (!any) return prepared
    }
    // Unreachable in practice: every pass above stops at least one more particle.
    // Not moving at all is always safe.
    X.set(Q.subarray(0, total * 2))
    return true
  }

  // ------------------------------------------------------------- external edits

  private poly(b: SoftBody, x: Float64Array): Poly {
    return { x: x === b.x ? b.x : x.subarray(b.base * 2, (b.base + b.n) * 2), n: b.n, outline: b.outline }
  }

  private insideBounds(body: SoftBody): boolean {
    const { minX, maxX, minY, maxY } = this.bounds
    for (let i = 0; i < body.n; i++) {
      const px = body.x[i * 2], py = body.x[i * 2 + 1]
      if (!(px >= minX && px <= maxX && py >= minY && py <= maxY)) return false
    }
    return true
  }

  /** Is `body`, as it stands right now, clear of every other body and of itself? */
  private placedCleanly(body: SoftBody): boolean {
    const tol = this.params.minSeparation
    const A = this.poly(body, body.x)
    for (const other of this.bodies) {
      if (other === body) continue
      // Two fixed bodies never collide, so they may touch or overlap freely —
      // that is how level geometry is assembled out of slabs.
      if (body.isStatic && other.isStatic) continue
      if (!body.collidesWith(other)) continue
      if (pairGap(A, this.poly(other, other.x), tol) < tol) return false
    }
    if (this.params.selfCollision && !body.selfTangled && !(selfGap(A) > 0)) return false
    return true
  }

  /**
   * Find a point with free space around it, as close to (cx, cy) as possible,
   * and report how much. Used to give a body that was added on top of another a
   * valid place to start growing from.
   */
  private findFreePoint(
    cx: number, cy: number, placed: SoftBody[], need: number, out: { x: number; y: number },
  ): number {
    const { minX, maxX, minY, maxY } = this.bounds
    const S = this.particles.safe
    const polys = placed.map(b => this.poly(b, S))
    const span = Math.max(maxX - minX, maxY - minY)

    const clearance = (px: number, py: number): number => {
      let best = Math.min(px - minX, maxX - px, py - minY, maxY - py)
      if (best <= 0) return -1
      for (const p of polys) {
        if (pointInPoly(px, py, p)) return -1
        const o = p.outline
        for (let e = 0; e < o.length; e++) {
          const a = o[e] * 2, b = o[(e + 1) % o.length] * 2
          const d = pointSegment(px, py, p.x[a], p.x[a + 1], p.x[b], p.x[b + 1])
          if (d < best) best = d
        }
        if (best < need) return best
      }
      return best
    }

    let px = Math.min(maxX, Math.max(minX, cx))
    let py = Math.min(maxY, Math.max(minY, cy))
    let c = clearance(px, py)
    // A fixed low-discrepancy spiral outward, so placement is repeatable.
    const SAMPLES = 4000
    for (let k = 1; c < need && k <= SAMPLES; k++) {
      const r = span * Math.sqrt(k / SAMPLES)
      const a = k * 2.399963229728653
      const qx = cx + Math.cos(a) * r, qy = cy + Math.sin(a) * r
      if (qx <= minX || qx >= maxX || qy <= minY || qy >= maxY) continue
      const q = clearance(qx, qy)
      if (q > c) { c = q; px = qx; py = qy }
    }
    out.x = px
    out.y = py
    return c
  }

  /**
   * Bring positions that were changed from outside the step back under the
   * invariant.
   *
   * The step only guarantees what it produces itself. A body that was just
   * added, teleported to its rest shape, or had particles written directly has
   * a state nothing has checked. So before stepping, anything that differs from
   * the last checked state is examined:
   *
   *  - If the new state is clear of everything, it is simply accepted.
   *  - Otherwise the change is treated as a MOTION from the last checked state
   *    and put through the same continuous test as a substep, which keeps the
   *    part of it that is safe. A body with no checked state yet starts as a
   *    tiny copy of itself at the nearest free point and is grown: it ends up
   *    squeezed into the room there is, and shape matching does the rest.
   */
  private absorbEdits(): void {
    const X = this.particles.x
    const S = this.particles.safe
    const { minX, maxX, minY, maxY } = this.bounds
    let dirty: SoftBody[] | null = null

    for (const b of this.bodies) {
      let changed = b.fresh
      const base2 = b.base * 2
      if (!changed) {
        for (let k = 0, n = b.n * 2; k < n; k++) {
          if (b.x[k] !== S[base2 + k]) { changed = true; break }
        }
      }
      if (!changed) continue
      let lowX = Infinity, lowY = Infinity, highX = -Infinity, highY = -Infinity
      for (let i = 0; i < b.n; i++) {
        let px = b.x[i * 2], py = b.x[i * 2 + 1]
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          px = b.x[i * 2] = b.fresh ? b.rest[i * 2] : S[base2 + i * 2]
          py = b.x[i * 2 + 1] = b.fresh ? b.rest[i * 2 + 1] : S[base2 + i * 2 + 1]
        }
        if (px < lowX) lowX = px
        if (px > highX) highX = px
        if (py < lowY) lowY = py
        if (py > highY) highY = py
      }
      // A new body hanging over the edge of the world is slid back inside, whole.
      // Clamping its particles one by one would flatten it against the wall.
      if (b.fresh) {
        const dx = highX - lowX > maxX - minX ? (minX + maxX - lowX - highX) / 2
          : lowX < minX ? minX - lowX : highX > maxX ? maxX - highX : 0
        const dy = highY - lowY > maxY - minY ? (minY + maxY - lowY - highY) / 2
          : lowY < minY ? minY - lowY : highY > maxY ? maxY - highY : 0
        if (dx !== 0 || dy !== 0) {
          for (let i = 0; i < b.n; i++) { b.x[i * 2] += dx; b.x[i * 2 + 1] += dy }
        }
      }
      ;(dirty ??= []).push(b)
    }
    if (!dirty) return

    // A rest shape that crosses itself cannot be held apart from itself.
    if (this.params.selfCollision) {
      for (const b of dirty) {
        if (b.fresh && !(selfGap(this.poly(b, b.x)) > 0)) b.selfTangled = true
      }
    }

    let clean = true
    for (const b of dirty) {
      if (!this.insideBounds(b) || !this.placedCleanly(b)) { clean = false; break }
    }

    if (!clean) {
      // Give every unchecked body a valid state to start from.
      const placed = this.bodies.filter(b => !b.fresh)
      const point = { x: 0, y: 0 }
      const tol = this.params.minSeparation
      let dropped: SoftBody[] | null = null
      for (const b of dirty) {
        if (!b.fresh) continue
        let cx = 0, cy = 0
        for (let i = 0; i < b.n; i++) { cx += b.x[i * 2]; cy += b.x[i * 2 + 1] }
        cx /= b.n; cy /= b.n
        let radius = 0
        for (let i = 0; i < b.n; i++) radius = Math.max(radius, Math.hypot(b.x[i * 2] - cx, b.x[i * 2 + 1] - cy))

        const room = this.findFreePoint(cx, cy, placed, tol * 40, point)
        if (!(room > tol * 8)) {
          ;(dropped ??= []).push(b)
          continue
        }
        const s = radius > 0 ? Math.min(0.05, (room * 0.25) / radius) : 0
        for (let i = 0; i < b.n; i++) {
          S[(b.base + i) * 2] = point.x + (b.x[i * 2] - cx) * s
          S[(b.base + i) * 2 + 1] = point.y + (b.x[i * 2 + 1] - cy) * s
        }
        placed.push(b)
      }
      if (dropped) {
        // Nowhere to put them. Removing compacts the pool, so start over.
        for (const b of dropped) this.remove(b)
        this.stats.rejected += dropped.length
        this.rebuildTopology()
        this.absorbEdits()
        return
      }

      const Q = this.particles.prev
      Q.set(S.subarray(0, this.particles.count * 2))
      for (let bi = 0; bi < this.bodies.length; bi++) {
        const b = this.bodies[bi]
        // The walls first: keep only as much of the move as stays inside them.
        let inside = 1
        for (let g = b.base * 2, end = (b.base + b.n) * 2; g < end; g += 2) {
          const x0 = Q[g], y0 = Q[g + 1], x1 = X[g], y1 = X[g + 1]
          if (x1 < minX) inside = Math.min(inside, (x0 - minX) / (x0 - x1))
          else if (x1 > maxX) inside = Math.min(inside, (maxX - x0) / (x1 - x0))
          if (y1 < minY) inside = Math.min(inside, (y0 - minY) / (y0 - y1))
          else if (y1 > maxY) inside = Math.min(inside, (maxY - y0) / (y1 - y0))
        }
        if (inside < 1) {
          inside = Math.max(0, inside)
          for (let g = b.base * 2, end = (b.base + b.n) * 2; g < end; g++) {
            X[g] = inside === 0 ? Q[g] : Q[g] + (X[g] - Q[g]) * inside
          }
        }
        // The move is exactly from the checked state to where it now stands.
        this.bodyR[bi] = 0
      }
      this.contactCount = 0
      this.findContacts(Q, X, tol)
      this.truncateBodies()
    }

    for (const b of dirty) {
      if (b.fresh && !clean) {
        // It may have been left smaller than its rest shape. Start it at the
        // size it actually is, and let it grow from there.
        const ratio = Math.abs(polygonArea(b.x, b.outline)) / b.restArea
        b.growth = Math.min(1, Math.max(0.02, Math.sqrt(ratio)))
      }
      b.fresh = false
      S.set(b.x, b.base * 2)
      b.prev.set(b.x)
    }
  }

  /**
   * Could a body with this shape be added right now without touching anything?
   * `clearance` is the gap to leave; it defaults to twice the contact margin.
   */
  canPlace(shape: Shape, clearance = this.params.contactMargin * 2): boolean {
    const { minX, maxX, minY, maxY } = this.bounds
    const pts = shape.points
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minX || pts[i] > maxX || pts[i + 1] < minY || pts[i + 1] > maxY) return false
    }
    const A: Poly = { x: pts, n: pts.length / 2, outline: shape.outline }
    for (const b of this.bodies) {
      if (pairGap(A, this.poly(b, b.x), clearance) < clearance) return false
    }
    return true
  }

  /**
   * Snap a body back to its rest shape, if there is room for it. A body pressed
   * against its neighbours has nowhere to put its rest shape; it is then left
   * exactly as it was, and shape matching keeps pulling it back as far as the
   * neighbours allow.
   */
  tryResetToRest(body: SoftBody): boolean {
    const x = Float64Array.from(body.x)
    const v = Float64Array.from(body.v)
    body.resetToRest()
    if (this.insideBounds(body) && this.placedCleanly(body)) return true
    body.x.set(x)
    body.prev.set(x)
    body.v.set(v)
    body.updateAABB()
    return false
  }

  /** Keep each body's "do not collide with yourself yet" flag current. */
  private updateSelfTangle(): void {
    const on = this.params.selfCollision
    if (on) {
      for (const b of this.bodies) {
        // Switching self collision on finds bodies that folded while it was off.
        // They are let alone until they have unfolded: holding a crossed outline
        // apart from itself would lock the crossing in.
        if (!this.lastSelfCollision || b.selfTangled) {
          b.selfTangled = !(selfGap(this.poly(b, b.x)) > 0)
        }
      }
    }
    this.lastSelfCollision = on
  }

  // ---------------------------------------------------------------------- solve

  private shapeMatch(projections: number): void {
    const p = this.params
    for (const b of this.bodies) {
      if (b.isStatic) continue
      const beta = b.beta ?? p.beta
      // The α setting means "fraction of the way to the goal per frame". Correct
      // it for the number of projections so changing substeps does not change feel.
      const alpha = Math.min(0.9999, Math.max(0, b.alpha ?? p.alpha))
      const alphaSub = 1 - Math.pow(1 - alpha, 1 / projections)
      b.goal.fill(0)
      b.goalW.fill(0)
      for (const cl of b.clusters) matchCluster(cl, b.x, b.mass, beta, b.goal, b.goalW, b.growth)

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
    if (g.body.pool !== this.particles || g.body.invMass[i] === 0) return
    let dx = 0.6 * (g.x - g.body.x[i * 2])
    let dy = 0.6 * (g.y - g.body.x[i * 2 + 1])
    const d = Math.hypot(dx, dy)
    if (!Number.isFinite(d)) return
    if (d > maxStep) {
      const s = maxStep / d
      dx *= s
      dy *= s
    }
    g.body.x[i * 2] += dx
    g.body.x[i * 2 + 1] += dy
  }

  /** One full frame: `substeps` XPBD substeps, each ending in a checked state. */
  step(dt: number): void {
    const p = this.params
    const substeps = Math.max(1, Math.floor(p.substeps))
    const iterations = Math.max(1, Math.floor(p.iterations))
    const h = dt / substeps

    const projections = substeps * iterations

    const stats = this.stats
    stats.clamped = stats.limited = stats.hard = stats.truncated = stats.rejected = 0

    const prof = this.profile
    let clock = prof ? performance.now() : 0
    type Phase = 'predict' | 'match' | 'constraints' | 'broad' | 'walls' | 'solve' | 'check' | 'velocity'
    /** Charge the time since the last call to `phase`; null restarts the clock without charging anyone. */
    const lap = (phase: Phase | null): void => {
      const now = performance.now()
      if (phase) prof![phase] += now - clock
      clock = now
    }
    if (prof) prof.steps++

    if (this.topologyDirty) this.rebuildTopology()
    this.updateSelfTangle()
    this.absorbEdits()

    for (const b of this.bodies) {
      const dp = (b.pressureTarget ?? p.pressure) - b.pressure
      const maxP = (b.pressureRate ?? World.PRESSURE_RATE) * dt
      b.pressure = Number.isFinite(dp) ? b.pressure + Math.max(-maxP, Math.min(maxP, dp)) : 1
      if (b.growth < 1) b.growth = Math.min(1, b.growth + World.GROWTH_RATE * dt)
    }

    const X = this.particles.x
    const Q = this.particles.prev
    const V = this.particles.v
    const W = this.particles.invMass
    const total = this.particles.count
    if (this.mid.length < total * 2) this.mid = new Float64Array(X.length)

    // The floor must sit strictly inside the margin, or contacts have no room to work.
    const margin = Math.max(1e-6, p.contactMargin)
    if (!(p.minSeparation > 0)) p.minSeparation = margin * 0.1
    if (p.minSeparation > margin * 0.5) p.minSeparation = margin * 0.5

    const maxSpeed = this.cell / h
    const cflStep = this.cell
    const invH = 1 / h

    for (let s = 0; s < substeps; s++) {
      // predict
      const dampFactor = Math.max(0, 1 - p.damping * h)
      for (let bi = 0; bi < this.bodies.length; bi++) {
        const b = this.bodies[bi]
        for (let i = 0; i < b.n; i++) {
          b.prev[i * 2] = b.x[i * 2]
          b.prev[i * 2 + 1] = b.x[i * 2 + 1]
          if (b.invMass[i] === 0) {
            // Pinned: stays put, unless the body is being driven.
            const k = b.pinned[i] ? b.kinematic : null
            const kx = k && Number.isFinite(k.vx) ? k.vx : 0
            const ky = k && Number.isFinite(k.vy) ? k.vy : 0
            b.v[i * 2] = kx
            b.v[i * 2 + 1] = ky
            b.x[i * 2] += kx * h
            b.x[i * 2 + 1] += ky * h
            continue
          }
          let vx = b.v[i * 2] * dampFactor
          let vy = b.v[i * 2 + 1] * dampFactor - p.gravity * b.gravityScale * h
          if (!Number.isFinite(vx) || !Number.isFinite(vy)) vx = vy = 0
          b.v[i * 2] = vx
          b.v[i * 2 + 1] = vy
          b.x[i * 2] += vx * h
          b.x[i * 2 + 1] += vy * h
        }
      }

      if (prof) lap('predict')

      // XPBD multipliers accumulate within a substep and start fresh in the next.
      this.distance.reset()
      this.pulleys.reset()
      this.contactCount = 0

      for (let it = 0; it < iterations; it++) {
        this.shapeMatch(projections)
        if (prof) lap('match')
        // Structural constraints come after shape matching, so a joint is not
        // immediately torn apart by each body pulling toward its own rest pose.
        this.distance.solve(this.particles, h, cflStep * World.CONSTRAINT_BUDGET)
        this.pulleys.solve(this.particles, h, cflStep * World.CONSTRAINT_BUDGET)
        for (const b of this.bodies) {
          if (b.isStatic) continue
          // Structural floor first: an edge that has been pulled to five times its
          // length is not something the area constraint can sensibly reason about.
          if (p.maxStretch > 0) {
            solveStretchLimits(b, p.maxStretch, p.minStretch, cflStep)
          }
          solveArea(b.x, b.invMass, b.outline, b.restArea * b.growth * b.growth, p.areaStiffness, b.pressure)
        }
        this.solveGrab(cflStep * World.GRAB_BUDGET)
        if (prof) lap('constraints')

        if (it === 0) {
          // The first pass has shown where each body actually wants to go this
          // substep. Record it, and fix how far off that path anything may end
          // up: as far again as it has already moved, plus slack for being
          // pushed. Contacts are generated out to that reach and positions are
          // held to it afterwards — the budget is what makes the contact list
          // complete. Sizing it from the real motion, not from velocity alone,
          // keeps it out of the way of joints, the grab and shape matching,
          // which move particles that were standing still.
          const M = this.mid
          const { minX, maxX, minY, maxY } = this.bounds
          for (let bi = 0; bi < this.bodies.length; bi++) {
            const b = this.bodies[bi]
            let far = 0
            for (let g = b.base * 2, end = (b.base + b.n) * 2; g < end; g += 2) {
              let mx = X[g], my = X[g + 1]
              if (!Number.isFinite(mx) || !Number.isFinite(my)) {
                mx = X[g] = Q[g]
                my = X[g + 1] = Q[g + 1]
              }
              // The walls are known in advance: nothing will finish beyond them.
              if (W[g >> 1] !== 0) {
                mx = mx < minX ? minX : mx > maxX ? maxX : mx
                my = my < minY ? minY : my > maxY ? maxY : my
              }
              M[g] = mx
              M[g + 1] = my
              const dx = mx - Q[g], dy = my - Q[g + 1]
              const d2 = dx * dx + dy * dy
              if (d2 > far) far = d2
            }
            far = Math.sqrt(far)
            // A fixed or driven body goes exactly where it was sent: nothing can push it off its path.
            this.bodyR[bi] = b.isStatic ? 0 : World.DISPLACEMENT_GAIN * (far < cflStep ? far : cflStep) + this.bodyEdge[bi] * World.DISPLACEMENT_SLACK
          }
          if (prof) lap('broad')
          this.findContacts(Q, M, margin)
          if (prof) lap(null)
          this.findWallContacts(Q)
          if (prof) lap('walls')
        }
        this.limitDisplacement(false)
        // Contacts last: they must win over shape matching.
        for (let k = 0; k < World.CONTACT_SWEEPS; k++) {
          solveContactPositions(X, W, this.contactPool, this.contactCount, this.scale, (k & 1) === 1, 0, false, k === 0)
        }
        if (prof) lap('solve')
      }
      this.clampToBounds()
      this.limitDisplacement(true)

      // Check the result, and make it safe if it is not. See the class comment.
      const hardFloor = p.minSeparation * 2
      let proven = false
      for (let pass = 0; pass < World.RESOLVE_PASSES; pass++) {
        if (!this.flagUnsafe()) { proven = true; break }
        for (let k = 0; k < World.CONTACT_SWEEPS + 1; k++) {
          solveContactPositions(X, W, this.contactPool, this.contactCount, this.scale, (k & 1) === 1, hardFloor, false, k === 0)
          solveContactPositions(X, W, this.contactPool, this.contactCount, this.scale, false, hardFloor, true)
        }
        this.clampToBounds()
        this.limitDisplacement(false)
      }
      // Already proven safe by the last check: nothing to cut back.
      if (!proven && this.truncate()) stats.truncated++
      if (prof) lap('check')

      for (let g = 0; g < total; g++) {
        if (W[g] === 0) continue
        let vx = (X[g * 2] - Q[g * 2]) * invH
        let vy = (X[g * 2 + 1] - Q[g * 2 + 1]) * invH
        // CFL-style speed limit: nothing may cross more than one cell per substep.
        // Only the velocity is clamped; the position is already a checked state.
        const speed = Math.hypot(vx, vy)
        if (speed > maxSpeed) {
          const k = maxSpeed / speed
          vx *= k
          vy *= k
          stats.clamped++
        }
        V[g * 2] = vx
        V[g * 2 + 1] = vy
      }

      solveContactVelocities(V, W, this.contactPool, this.contactCount, p.restitution, p.friction, h, p.wallFriction ?? p.friction)
      if (prof) lap('velocity')
    }

    // What the step produced is the new checked state.
    this.particles.safe.set(X.subarray(0, total * 2))

    this.activeCount = 0
    for (let i = 0; i < this.contactCount; i++) {
      const c = this.contactPool[i]
      if (c.lambdaN <= 0) continue
      if (this.activeCount === this.active.length) this.active.push(c)
      else this.active[this.activeCount] = c
      this.activeCount++
    }
    for (const b of this.bodies) b.updateAABB()
  }
}
