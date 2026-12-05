/**
 * Contacts and their resolution.
 *
 * A contact pairs one particle with one boundary edge (or a wall). It says "keep
 * this particle at least `margin` away from that edge". Contacts are speculative:
 * one is created for every pair that could come within reach during the substep,
 * and it simply does nothing while the pair stays apart. That is what lets the
 * solver stop an approach BEFORE it becomes an overlap, instead of detecting an
 * overlap afterwards and pushing out of it.
 *
 * Position level: mass-weighted projection, solved last in each iteration so
 * contacts win over shape matching.
 *
 * Velocity level: restitution and Coulomb friction, applied once positions are
 * final and velocities have been derived from them.
 */

export interface Contact {
  /** body index and local index of the particle */
  bi: number
  pi: number
  /** body index of the edge; −1 for a static wall */
  bj: number
  /** local indices of the edge's endpoints in body `bj` */
  ea: number
  eb: number
  /** flat pool indices of the particle and the edge's endpoints */
  gp: number
  ga: number
  gb: number
  /** where along the edge the contact acts: anchor = a·(1 − t) + b·t */
  t: number
  /** point on the wall plane — walls only */
  ax: number
  ay: number
  /** unit normal the particle is pushed along, as of the last projection */
  nx: number
  ny: number
  /** normal at the start of the substep, a state known to be free of overlap */
  n0x: number
  n0y: number
  /** distance at the start of the substep */
  d0: number
  /** the distance the continuous test must preserve */
  floor: number
  /**
   * Which side of the edge the particle belongs on (sign of e × (p − a)), taken
   * from the start of the substep when the particle was squarely over the edge.
   * 0 when it was beyond an endpoint and the side is not yet meaningful.
   */
  side: number
  /** separation to maintain */
  margin: number
  /**
   * Set when the continuous test found this pair on course to cross. The contact
   * then switches from "keep your distance, measured however the geometry now
   * looks" to two fixed half-plane constraints along `n0` — the exact condition
   * under which the continuous test passes.
   */
  hard: boolean
  /** normal-relative velocity before the solve — drives restitution */
  preVn: number
  /** accumulated positional correction along the normal — the friction budget */
  lambdaN: number
  /**
   * Close enough to matter this substep. Most contacts are generated for pairs
   * that never get near each other; after one full sweep has measured them all,
   * the later sweeps visit only the ones that came within reach of acting.
   */
  near: boolean
}

export function makeContact(): Contact {
  return {
    bi: 0, pi: 0, bj: -1, ea: 0, eb: 0, gp: 0, ga: 0, gb: 0,
    t: 0, ax: 0, ay: 0, nx: 0, ny: 0, n0x: 0, n0y: 0,
    d0: 0, floor: 0, side: 0, margin: 0, hard: false, preVn: 0, lambdaN: 0, near: true,
  }
}

/** Push a particle and one edge endpoint apart along a fixed normal until (p − g)·n ≥ target. */
function halfPlane(
  x: Float64Array, w: Float64Array, c: Contact, g: number, target: number,
): void {
  const p2 = c.gp * 2, g2 = g * 2
  const sep = (x[p2] - x[g2]) * c.n0x + (x[p2 + 1] - x[g2 + 1]) * c.n0y - target
  if (sep >= 0) return
  const wp = w[c.gp], wg = w[g]
  const sum = wp + wg
  if (sum <= 0) return
  const lambda = -sep / sum
  x[p2] += c.n0x * lambda * wp
  x[p2 + 1] += c.n0y * lambda * wp
  x[g2] -= c.n0x * lambda * wg
  x[g2 + 1] -= c.n0y * lambda * wg
  c.lambdaN += -sep
}

/**
 * One Gauss-Seidel sweep over every contact.
 *
 * @param x flat positions of every particle in the world
 * @param w flat inverse masses
 * @param maxCorrection furthest a single projection may separate a pair
 * @param reverse sweep back to front — alternating direction removes the bias a
 *   fixed order gives to whichever contact is solved last
 * @param hardFloor smallest separation a hard contact restores. A pair that has
 *   been squeezed down to the floor has no room left to pass the continuous
 *   test, so a hard contact opens it back up to this instead of merely holding it.
 * @param hardOnly solve only the hard contacts and the walls. Run after a full
 *   sweep, this gives them the last word: a hard contact has no slack, while the
 *   ordinary contact it competes with is only defending its margin.
 * @param mark this sweep visits every contact and records which are `near`;
 *   sweeps without it skip the rest. Skipping is a shortcut for the solver only
 *   — the continuous test that follows still checks every pair.
 */
export function solveContactPositions(
  x: Float64Array, w: Float64Array,
  contacts: Contact[], count: number,
  maxCorrection: number, reverse: boolean,
  hardFloor = 0, hardOnly = false, mark = false,
): void {
  for (let k = 0; k < count; k++) {
    const c = contacts[reverse ? count - 1 - k : k]
    if (hardOnly) { if (!c.hard && c.bj >= 0) continue }
    else if (!mark && !c.near) continue
    const p2 = c.gp * 2
    const wp = w[c.gp]

    // A wall is an exact plane: resolve it completely.
    if (c.bj < 0) {
      if (wp === 0) continue
      const sep = (x[p2] - c.ax) * c.nx + (x[p2 + 1] - c.ay) * c.ny
      if (mark) c.near = sep < maxCorrection
      if (sep >= 0) continue
      x[p2] -= sep * c.nx
      x[p2 + 1] -= sep * c.ny
      c.lambdaN += -sep
      continue
    }

    if (c.hard) {
      let target = c.d0 > hardFloor ? c.d0 : hardFloor
      if (target > c.margin) target = c.margin
      halfPlane(x, w, c, c.ga, target)
      halfPlane(x, w, c, c.gb, target)
      c.nx = c.n0x
      c.ny = c.n0y
      continue
    }

    const a2 = c.ga * 2, b2 = c.gb * 2
    const px = x[p2], py = x[p2 + 1]
    const ax = x[a2], ay = x[a2 + 1]
    const ex = x[b2] - ax, ey = x[b2 + 1] - ay
    const rx = px - ax, ry = py - ay
    const l2 = ex * ex + ey * ey
    let t = l2 > 1e-300 ? (rx * ex + ry * ey) / l2 : 0
    let dist: number
    let nx: number, ny: number

    if (t > 0 && t < 1) {
      // Squarely over the edge: signed distance to its line. The sign is what
      // makes this robust — a particle that an earlier constraint shoved across
      // the edge within this iteration is pulled back to the side it came from,
      // not pushed further through.
      const len = Math.sqrt(l2)
      const cross = ex * ry - ey * rx
      const s = c.side !== 0 ? c.side : cross >= 0 ? 1 : -1
      dist = (s * cross) / len
      nx = (-s * ey) / len
      ny = (s * ex) / len
    } else {
      // Beyond an endpoint: plain distance to that endpoint.
      t = t <= 0 ? 0 : 1
      const qx = px - (ax + ex * t), qy = py - (ay + ey * t)
      dist = Math.hypot(qx, qy)
      if (dist > 1e-12) { nx = qx / dist; ny = qy / dist }
      else { nx = c.n0x; ny = c.n0y }
    }

    let viol = c.margin - dist
    // Within a margin of acting: worth revisiting in the later sweeps.
    if (mark) c.near = viol > -c.margin
    if (viol <= 0) continue
    if (viol > maxCorrection) viol = maxCorrection

    const u = 1 - t
    const wa = w[c.ga], wb = w[c.gb]
    const sum = wp + u * u * wa + t * t * wb
    if (sum <= 0) continue
    const lambda = viol / sum

    x[p2] += nx * lambda * wp
    x[p2 + 1] += ny * lambda * wp
    x[a2] -= nx * lambda * u * wa
    x[a2 + 1] -= ny * lambda * u * wa
    x[b2] -= nx * lambda * t * wb
    x[b2 + 1] -= ny * lambda * t * wb

    c.lambdaN += viol
    c.nx = nx
    c.ny = ny
    c.t = t
  }
}

const rel = { x: 0, y: 0 }

/** Relative velocity of the contact pair: particle minus the anchor point on the edge. */
function relativeVelocity(v: Float64Array, c: Contact): void {
  rel.x = v[c.gp * 2]
  rel.y = v[c.gp * 2 + 1]
  if (c.bj < 0) return
  const u = 1 - c.t
  rel.x -= v[c.ga * 2] * u + v[c.gb * 2] * c.t
  rel.y -= v[c.ga * 2 + 1] * u + v[c.gb * 2 + 1] * c.t
}

/** Change the relative velocity along (dx, dy) by `delta`, split by inverse mass. */
function applyImpulse(
  v: Float64Array, w: Float64Array, c: Contact, dx: number, dy: number, delta: number,
): void {
  const wp = w[c.gp]
  const u = 1 - c.t
  const wa = c.bj < 0 ? 0 : w[c.ga]
  const wb = c.bj < 0 ? 0 : w[c.gb]
  const sum = wp + u * u * wa + c.t * c.t * wb
  if (sum <= 1e-12) return
  const j = delta / sum

  v[c.gp * 2] += dx * j * wp
  v[c.gp * 2 + 1] += dy * j * wp
  if (c.bj < 0) return
  v[c.ga * 2] -= dx * j * u * wa
  v[c.ga * 2 + 1] -= dy * j * u * wa
  v[c.gb * 2] -= dx * j * c.t * wb
  v[c.gb * 2 + 1] -= dy * j * c.t * wb
}

export function solveContactVelocities(
  v: Float64Array, w: Float64Array,
  contacts: Contact[], count: number,
  restitution: number, friction: number, h: number,
  /** friction for contacts on steep surfaces (normal closer to horizontal than vertical) */
  wallFriction = friction,
): void {
  const bounceThreshold = 2 * 9.81 * h
  for (let i = 0; i < count; i++) {
    const c = contacts[i]
    // Only contacts that actually pushed take part.
    if (c.lambdaN <= 0) continue

    relativeVelocity(v, c)
    const vn = rel.x * c.nx + rel.y * c.ny

    // Restitution: aim for the reflected approach speed recorded before the solve.
    // Skip it for slow contacts, otherwise resting bodies jitter forever.
    let target = 0
    if (restitution > 0 && -c.preVn > bounceThreshold) target = -restitution * c.preVn

    if (vn < target) {
      applyImpulse(v, w, c, c.nx, c.ny, target - vn)
    } else if (vn > target) {
      // Velocity is derived as Δx/h, so the distance this contact pushed the pair
      // apart shows up as separation speed that was never in the system. Take
      // back exactly that much and no more: a pair pulled apart by something
      // else keeps the speed it earned.
      const pushed = c.lambdaN / h
      const excess = vn - target
      applyImpulse(v, w, c, c.nx, c.ny, -(excess < pushed ? excess : pushed))
    }

    const mu = c.ny > -0.5 && c.ny < 0.5 ? wallFriction : friction
    if (mu <= 0) continue

    // Coulomb friction. The positional correction along the normal stands in for
    // the normal impulse; lambdaN/h converts it to a velocity budget.
    relativeVelocity(v, c)
    let tx = -c.ny, ty = c.nx
    let vt = rel.x * tx + rel.y * ty
    if (vt < 0) { tx = -tx; ty = -ty; vt = -vt }
    if (vt < 1e-9) continue

    const budget = (mu * c.lambdaN) / h
    applyImpulse(v, w, c, tx, ty, -(vt < budget ? vt : budget))
  }
}
