import { polygonArea } from '../core/AreaConstraint'
import type { SoftBody } from '../core/SoftBody'
import type { World } from '../core/World'

/**
 * Water, as particles.
 *
 * This is smoothed-particle hydrodynamics in its prediction–relaxation form
 * (Clavet, Beaudoin & Poulin 2005, "Particle-based viscoelastic fluid
 * simulation"). Each particle measures the density around it with a smoothing
 * kernel of radius h,
 *
 *     ρᵢ     = Σⱼ (1 − rᵢⱼ/h)²        the SPH density estimate
 *     ρᵢnear = Σⱼ (1 − rᵢⱼ/h)³        a sharper one, for close range
 *
 * turns it into a pressure P = k(ρ − ρ₀) plus a near-pressure that keeps
 * particles from clumping, and the pressure moves each pair apart along the
 * line between them. Positions are advanced first and velocities read back from
 * the motion afterwards, which is what makes it unconditionally calm: there is
 * no stiff force to integrate, so no time step at which it explodes.
 *
 * The water is a separate system from the soft bodies and couples to them in
 * both directions:
 *   body → water  a particle that ends up inside an outline is put back outside
 *                 it, so a body displaces water and the level rises around it
 *   water → body  buoyancy (Archimedes, from how deep each body particle sits),
 *                 drag toward the local flow, and the momentum of water that
 *                 runs into it
 * Only body VELOCITIES are touched, between steps — the same rule the player
 * controller follows — so nothing here can break the engine's overlap guarantee.
 */
export class Water {
  static readonly H = 0.42
  static readonly SPACING = 0.21
  static readonly REST = 0.6
  static readonly K = 90
  static readonly K_NEAR = 90
  /** how close a particle may get to a surface */
  static readonly SKIN = 0.07
  static readonly MAX_SPEED = 16
  /** mass of one particle, for the push it gives a body it runs into */
  static readonly PARTICLE_MASS = 0.03

  n = 0
  x: Float32Array
  y: Float32Array
  vx: Float32Array
  vy: Float32Array
  private px: Float32Array
  private py: Float32Array
  /** density of the liquid relative to a body of density 1 */
  density = 1.2
  /** deadly to the touch (drawn differently too) */
  acid = false

  private gw: number
  private gh: number
  private cellStart: Int32Array
  private cellOf: Int32Array
  private order: Int32Array
  private outlineMask = new WeakMap<SoftBody, Uint8Array>()
  /** how far under each body is, 0..1 — refreshed every step */
  readonly immersion = new Map<SoftBody, number>()
  /** bodies the water passes straight through: scenery that is not really in it */
  readonly ignore = new Set<SoftBody>()
  /** scratch: flow velocity at the last sampled point */
  private flowX = 0
  private flowY = 0

  constructor(private width: number, private height: number, private cap = 900) {
    this.x = new Float32Array(cap); this.y = new Float32Array(cap)
    this.vx = new Float32Array(cap); this.vy = new Float32Array(cap)
    this.px = new Float32Array(cap); this.py = new Float32Array(cap)
    this.gw = Math.ceil(width / Water.H) + 1
    this.gh = Math.ceil((height + 4) / Water.H) + 1
    this.cellStart = new Int32Array(this.gw * this.gh + 1)
    this.cellOf = new Int32Array(cap)
    this.order = new Int32Array(cap)
  }

  emit(x: number, y: number, vx = 0, vy = 0): boolean {
    if (this.n >= this.cap) return false
    const i = this.n++
    this.x[i] = x; this.y[i] = y; this.vx[i] = vx; this.vy[i] = vy
    return true
  }

  /** Remove every particle inside a rectangle — a drain. */
  drain(x0: number, y0: number, x1: number, y1: number): void {
    for (let i = this.n - 1; i >= 0; i--) {
      if (this.x[i] > x0 && this.x[i] < x1 && this.y[i] > y0 && this.y[i] < y1) {
        const l = --this.n
        this.x[i] = this.x[l]; this.y[i] = this.y[l]; this.vx[i] = this.vx[l]; this.vy[i] = this.vy[l]
      }
    }
  }

  /** Fill a rectangle with particles at rest spacing. */
  fill(x0: number, y0: number, x1: number, y1: number): void {
    const s = Water.SPACING
    let row = 0
    for (let y = y0 + s * 0.5; y < y1; y += s * 0.87, row++) {
      for (let x = x0 + s * (row % 2 ? 0.75 : 0.25); x < x1 - s * 0.2; x += s) this.emit(x, y)
    }
  }

  private cell(x: number, y: number): number {
    let cx = (x / Water.H) | 0, cy = (y / Water.H) | 0
    if (cx < 0) cx = 0; else if (cx >= this.gw) cx = this.gw - 1
    if (cy < 0) cy = 0; else if (cy >= this.gh) cy = this.gh - 1
    return cy * this.gw + cx
  }

  private cursor = new Int32Array(0)

  /** SPH density at a point, as a fraction of rest density; also samples the flow there. */
  sample(x: number, y: number): number {
    const H = Water.H
    const cx = Math.min(this.gw - 1, Math.max(0, (x / H) | 0))
    const cy = Math.min(this.gh - 1, Math.max(0, (y / H) | 0))
    let rho = 0, fx = 0, fy = 0
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(this.gh - 1, cy + 1); gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(this.gw - 1, cx + 1); gx++) {
        const c = gy * this.gw + gx
        for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
          const j = this.order[k]
          const dx = this.x[j] - x, dy = this.y[j] - y
          const r2 = dx * dx + dy * dy
          if (r2 >= H * H) continue
          const q = 1 - Math.sqrt(r2) / H
          const w = q * q
          rho += w; fx += this.vx[j] * w; fy += this.vy[j] * w
        }
      }
    }
    if (rho > 1e-6) { this.flowX = fx / rho; this.flowY = fy / rho } else { this.flowX = this.flowY = 0 }
    return rho / Water.REST
  }

  /** How many particles are inside a rectangle. */
  countIn(x0: number, y0: number, x1: number, y1: number): number {
    let c = 0
    for (let i = 0; i < this.n; i++) {
      if (this.x[i] > x0 && this.x[i] < x1 && this.y[i] > y0 && this.y[i] < y1) c++
    }
    return c
  }

  /**
   * Advance the water by `dt`, in two half steps.
   * @param rects fixed or moving slabs, treated as their bounding boxes
   */
  /**
   * Only water between these two x values moves. The rest stays where it is and still presses on
   * its neighbours, so the edge of the live stretch does not drain away. Off by default.
   */
  liveFrom = -Infinity
  liveTo = Infinity
  private still = new Uint8Array(0)

  step(dt: number, gravity: number, world: World, rects: Set<SoftBody>): void {
    if (this.n > 0) {
      if (this.still.length < this.n) this.still = new Uint8Array(this.x.length)
      let live = 0
      for (let i = 0; i < this.n; i++) { const st = this.x[i] < this.liveFrom || this.x[i] > this.liveTo; this.still[i] = st ? 1 : 0; if (!st) live++ }
      if (live === 0) { this.buoyancy(dt, gravity, world); return }
      const sub = 2
      for (let s = 0; s < sub; s++) this.substep(dt / sub, gravity, world, rects)
    }
    this.buoyancy(dt, gravity, world)
  }

  private substep(dt: number, gravity: number, world: World, rects: Set<SoftBody>): void {
    const { x, y, vx, vy, px, py, n, still } = this
    const H = Water.H

    // sort into the grid (bucket cursors start at the END of each bucket)
    const cs = this.cellStart
    cs.fill(0)
    for (let i = 0; i < n; i++) { const c = this.cell(x[i], y[i]); this.cellOf[i] = c; cs[c + 1]++ }
    for (let c = 0; c < cs.length - 1; c++) cs[c + 1] += cs[c]
    if (this.cursor.length !== cs.length) this.cursor = new Int32Array(cs.length)
    this.cursor.set(cs)
    for (let i = 0; i < n; i++) this.order[this.cursor[this.cellOf[i]]++] = i

    // gravity, then viscosity between approaching neighbours
    for (let i = 0; i < n; i++) vy[i] -= gravity * dt
    for (let i = 0; i < n; i++) {
      if (still[i]) continue
      const cx = this.cellOf[i] % this.gw, cy = (this.cellOf[i] / this.gw) | 0
      for (let gy = cy; gy <= Math.min(this.gh - 1, cy + 1); gy++) {
        for (let gx = Math.max(0, cx - 1); gx <= Math.min(this.gw - 1, cx + 1); gx++) {
          if (gy === cy && gx < cx) continue
          const c = gy * this.gw + gx
          for (let k = cs[c]; k < cs[c + 1]; k++) {
            const j = this.order[k]
            if (c === this.cellOf[i] && j <= i) continue
            const dx = x[j] - x[i], dy = y[j] - y[i]
            const r2 = dx * dx + dy * dy
            if (r2 >= H * H || r2 < 1e-12) continue
            const r = Math.sqrt(r2)
            const nx = dx / r, ny = dy / r
            const u = (vx[i] - vx[j]) * nx + (vy[i] - vy[j]) * ny
            if (u <= 0) continue
            const imp = Math.min(u * 0.5, dt * (1 - r / H) * (1.2 * u + 0.25 * u * u)) * 0.5
            vx[i] -= imp * nx; vy[i] -= imp * ny
            vx[j] += imp * nx; vy[j] += imp * ny
          }
        }
      }
    }

    // predict
    for (let i = 0; i < n; i++) {
      px[i] = x[i]; py[i] = y[i]
      x[i] += vx[i] * dt; y[i] += vy[i] * dt
    }

    // double-density relaxation: SPH pressure, applied as displacements
    const dt2 = dt * dt
    for (let i = 0; i < n; i++) {
      if (still[i]) continue
      const cx = this.cellOf[i] % this.gw, cy = (this.cellOf[i] / this.gw) | 0
      let rho = 0, near = 0
      const y0 = Math.max(0, cy - 1), y1 = Math.min(this.gh - 1, cy + 1)
      const x0 = Math.max(0, cx - 1), x1 = Math.min(this.gw - 1, cx + 1)
      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const c = gy * this.gw + gx
          for (let k = cs[c]; k < cs[c + 1]; k++) {
            const j = this.order[k]
            if (j === i) continue
            const dx = x[j] - x[i], dy = y[j] - y[i]
            const r2 = dx * dx + dy * dy
            if (r2 >= H * H) continue
            const q = 1 - Math.sqrt(r2) / H
            rho += q * q; near += q * q * q
          }
        }
      }
      const P = Water.K * (rho - Water.REST), Pn = Water.K_NEAR * near
      let sx = 0, sy = 0
      for (let gy = y0; gy <= y1; gy++) {
        for (let gx = x0; gx <= x1; gx++) {
          const c = gy * this.gw + gx
          for (let k = cs[c]; k < cs[c + 1]; k++) {
            const j = this.order[k]
            if (j === i) continue
            const dx = x[j] - x[i], dy = y[j] - y[i]
            const r2 = dx * dx + dy * dy
            if (r2 >= H * H || r2 < 1e-12) continue
            const r = Math.sqrt(r2)
            const q = 1 - r / H
            const d = dt2 * (P * q + Pn * q * q) * 0.5
            const ux = (dx / r) * d, uy = (dy / r) * d
            x[j] += ux; y[j] += uy
            sx -= ux; sy -= uy
          }
        }
      }
      x[i] += sx; y[i] += sy
    }

    // water that is not live goes back where it was before anything else looks at it
    for (let i = 0; i < n; i++) if (still[i]) { x[i] = px[i]; y[i] = py[i] }

    this.collide(dt, world, rects)

    // velocities from the motion
    const inv = 1 / dt, vmax = Water.MAX_SPEED
    for (let i = 0; i < n; i++) {
      let ux = (x[i] - px[i]) * inv, uy = (y[i] - py[i]) * inv
      const sp = Math.hypot(ux, uy)
      if (sp > vmax) { ux *= vmax / sp; uy *= vmax / sp; x[i] = px[i] + ux * dt; y[i] = py[i] + uy * dt }
      if (still[i] || !Number.isFinite(ux) || !Number.isFinite(uy)) { ux = uy = 0; x[i] = px[i]; y[i] = py[i] }
      vx[i] = ux; vy[i] = uy
    }
  }

  private collide(dt: number, world: World, rects: Set<SoftBody>): void {
    const { x, y, px, py, n } = this
    const skin = Water.SKIN
    const inv = 1 / dt

    for (const b of world.bodies) {
      if (this.ignore.has(b)) continue
      b.updateAABB()
      const x0 = b.minX - skin, x1 = b.maxX + skin, y0 = b.minY - skin, y1 = b.maxY + skin
      if (rects.has(b)) {
        for (let i = 0; i < n; i++) {
          const fx = x[i], fy = y[i]
          if (fx <= x0 || fx >= x1 || fy <= y0 || fy >= y1) continue
          // leave by the face it came in through, if it was outside a moment ago
          if (py[i] >= y1) y[i] = y1
          else if (py[i] <= y0) y[i] = y0
          else if (px[i] <= x0) x[i] = x0
          else if (px[i] >= x1) x[i] = x1
          else {
            const dl = fx - x0, dr = x1 - fx, dd = fy - y0, du = y1 - fy
            const m = Math.min(dl, dr, dd, du)
            if (m === du) y[i] = y1; else if (m === dl) x[i] = x0; else if (m === dr) x[i] = x1; else y[i] = y0
          }
        }
        continue
      }
      // anything else: test against the real outline
      const o = b.outline, m = o.length, bx = b.x, bv = b.v
      const dynamic = !b.isStatic
      for (let i = 0; i < n; i++) {
        const fx = x[i], fy = y[i]
        if (fx <= x0 || fx >= x1 || fy <= y0 || fy >= y1) continue
        let inside = false, best = Infinity, qx = 0, qy = 0, ea = 0, eb = 0, et = 0
        let ax = bx[o[m - 1] * 2], ay = bx[o[m - 1] * 2 + 1], ia = o[m - 1]
        for (let k = 0; k < m; k++) {
          const ib = o[k]
          const cx = bx[ib * 2], cy = bx[ib * 2 + 1]
          if ((ay > fy) !== (cy > fy) && fx < ((cx - ax) * (fy - ay)) / (cy - ay) + ax) inside = !inside
          const ex = cx - ax, ey = cy - ay
          const l2 = ex * ex + ey * ey
          let t = l2 > 1e-12 ? ((fx - ax) * ex + (fy - ay) * ey) / l2 : 0
          if (t < 0) t = 0; else if (t > 1) t = 1
          const nx = ax + ex * t, ny = ay + ey * t
          const d2 = (fx - nx) * (fx - nx) + (fy - ny) * (fy - ny)
          if (d2 < best) { best = d2; qx = nx; qy = ny; ea = ia; eb = ib; et = t }
          ax = cx; ay = cy; ia = ib
        }
        const d = Math.sqrt(best)
        if (!inside && d >= skin) continue
        // outward direction at the nearest point of the outline
        let nx: number, ny: number
        if (d > 1e-6) { nx = (fx - qx) / d; ny = (fy - qy) / d; if (inside) { nx = -nx; ny = -ny } }
        else { nx = 0; ny = 1 }
        x[i] = qx + nx * skin
        y[i] = qy + ny * skin
        if (dynamic) {
          // water that ran into the body hands over its momentum
          const ux = (fx - px[i]) * inv, uy = (fy - py[i]) * inv
          const ex = bv[ea * 2] * (1 - et) + bv[eb * 2] * et
          const ey = bv[ea * 2 + 1] * (1 - et) + bv[eb * 2 + 1] * et
          const rel = (ux - ex) * nx + (uy - ey) * ny
          if (rel < 0) {
            const J = -rel * Water.PARTICLE_MASS
            const da = Math.min(1.5, J * (1 - et) * b.invMass[ea]), db = Math.min(1.5, J * et * b.invMass[eb])
            bv[ea * 2] -= nx * da; bv[ea * 2 + 1] -= ny * da
            bv[eb * 2] -= nx * db; bv[eb * 2 + 1] -= ny * db
          }
        }
      }
    }

    const w = this.width - skin
    for (let i = 0; i < n; i++) {
      if (x[i] < skin) x[i] = skin; else if (x[i] > w) x[i] = w
      if (y[i] < skin) y[i] = skin; else if (y[i] > this.height + 3) y[i] = this.height + 3
    }
  }

  /** Archimedes and drag on every body that is in the water. */
  private buoyancy(dt: number, gravity: number, world: World): void {
    this.immersion.clear()
    if (this.n === 0) return
    let top = -Infinity, left = Infinity, right = -Infinity, bottom = Infinity
    for (let i = 0; i < this.n; i++) {
      if (this.y[i] > top) top = this.y[i]
      if (this.y[i] < bottom) bottom = this.y[i]
      if (this.x[i] < left) left = this.x[i]
      if (this.x[i] > right) right = this.x[i]
    }
    const H = Water.H
    for (const b of world.bodies) {
      if (b.isStatic || this.ignore.has(b)) continue
      if (b.minY > top + H || b.maxY < bottom - H || b.minX > right + H || b.maxX < left - H) continue
      let mask = this.outlineMask.get(b)
      if (!mask) {
        mask = new Uint8Array(b.n)
        for (const k of b.outline) mask[k] = 1
        this.outlineMask.set(b, mask)
      }
      let m = 0
      for (let i = 0; i < b.n; i++) m += b.mass[i]
      const area = Math.abs(polygonArea(b.x, b.outline))
      // upward acceleration of a fully submerged body: g · ρwater · volume / mass
      const lift = gravity * this.density * area / m
      let S = 0, fxm = 0, fym = 0
      const o = b.outline
      for (let k = 0; k < o.length; k++) {
        const i = o[k]
        // an outline particle has water on one side only: half the rest density is "under"
        const s = Math.min(1, this.sample(b.x[i * 2], b.x[i * 2 + 1]) / 0.5)
        S += s
        if (s <= 0) continue
        fxm += this.flowX * s; fym += this.flowY * s
        if (b.invMass[i] === 0) continue
        const drag = Math.min(1, 3.6 * s * dt)
        b.v[i * 2] += (this.flowX - b.v[i * 2]) * drag
        b.v[i * 2 + 1] += lift * s * dt + (this.flowY - b.v[i * 2 + 1]) * drag
      }
      const sum = S
      S /= o.length
      if (S <= 0) continue
      this.immersion.set(b, S)
      // interior particles go along with the average
      const ux = fxm / sum, uy = fym / sum
      const drag = Math.min(1, 3.6 * S * dt)
      for (let i = 0; i < b.n; i++) {
        if (mask[i] || b.invMass[i] === 0) continue
        b.v[i * 2] += (ux - b.v[i * 2]) * drag
        b.v[i * 2 + 1] += lift * S * dt + (uy - b.v[i * 2 + 1]) * drag
      }
    }
  }
}
