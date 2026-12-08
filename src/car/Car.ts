/**
 * The truck: a soft chassis with an open bed, on two soft wheels.
 *
 * Nothing here is a special case in the engine. The chassis and the wheels are
 * ordinary soft bodies in one collision group, so they pass through each other;
 * each wheel's hub is tied to two points on the chassis by slightly springy
 * links, which is the whole suspension. Driving is a nudge to the rim
 * velocities between steps, leaning in the air is a nudge to everything's
 * velocity about the centre of mass, and the hop is a kick upward while the
 * tyres are briefly over-inflated.
 */
import { SoftBody } from '../core/SoftBody'
import type { World } from '../core/World'
import { earClip } from '../geom/triangulate'
import { disk, type Shape } from '../geom/shapes'

export interface CarInput {
  /** 1 forward, −1 brake and then reverse */
  gas: number
  /** lean in the air: 1 nose down (clockwise), −1 nose up */
  tilt: number
  hop: boolean
}

export const TUNING = {
  wheelRadius: 0.7,
  wheelBase: 2.9,
  /** rim speed at full throttle, as an angular speed */
  topSpin: 21,
  reverseSpin: 9,
  /** share of the way to the wanted spin closed per frame */
  grip: 0.16,
  brake: 0.35,
  /** how fast the lean builds, and where it tops out (rad/s) */
  leanRate: 14,
  leanMax: 5.2,
  hopSpeed: 6.6,
  hopCooldown: 0.55,
  hopPressure: 1.45,
  suspension: 0.0007,
}

/** A simple polygon with its long edges cut up, so nothing can straddle one. */
export function cut(pts: number[], step: number): Shape {
  const points: number[] = []
  const n = pts.length / 2
  for (let i = 0; i < n; i++) {
    const ax = pts[i * 2], ay = pts[i * 2 + 1], bx = pts[((i + 1) % n) * 2], by = pts[((i + 1) % n) * 2 + 1]
    const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step))
    for (let k = 0; k < parts; k++) points.push(ax + ((bx - ax) * k) / parts, ay + ((by - ay) * k) / parts)
  }
  const outline = Array.from({ length: points.length / 2 }, (_, i) => i)
  return { points, outline, tris: earClip(points, outline) }
}

/** the chassis outline, counter-clockwise, with the origin under its middle at the level of its underside */
const CHASSIS = [
  -2.55, 0, 2.25, 0, 2.35, 0.35, 2.2, 0.8, 1.5, 0.9, 1.22, 1.72, 0.35, 1.72, 0.22, 0.62,
  -2.25, 0.62, -2.25, 1.68, -2.55, 1.68,
]
/** where the axles sit along the chassis */
const AXLE_OFFSET = -0.15
/** the inside of the bed, in the same coordinates: where cargo counts as aboard */
export const BED = { x0: -2.3, x1: 0.3, y0: 0.5, y1: 3.0 }
/** the floor of the bed and its two ends, for placing cargo */
export const BED_FLOOR = { x0: -2.25, x1: 0.22, y: 0.62 }

export class Car {
  readonly chassis: SoftBody
  readonly wheels: SoftBody[] = []
  readonly bodies: SoftBody[]
  grounded = false
  /** seconds since a wheel last touched something */
  airTime = 0
  /** signed turns made in the air since leaving the ground */
  spun = 0
  /** throttle actually applied this frame, for the engine note and the wheels */
  throttle = 0
  hopT = 0
  basePressure = 1.08
  /** the velocity the last hop added, so whatever is riding in the bed can be given the same */
  readonly kick = { x: 0, y: 0 }
  private lastAngle = 0
  private readonly ref: [number, number]
  private readonly restAngle: number
  private readonly originX: number

  constructor(readonly world: World, x: number, groundY: number) {
    const R = TUNING.wheelRadius
    const y0 = groundY + R + 0.42
    this.chassis = new SoftBody(cut(CHASSIS.map((v, i) => (i % 2 ? v + y0 : v + x)), 0.42), { density: 1.5 })
    this.chassis.alpha = 0.9
    this.chassis.beta = 0.25
    this.chassis.pressureTarget = 1
    this.chassis.group = 9
    world.add(this.chassis)
    for (const side of [-1, 1]) {
      const ax = x + AXLE_OFFSET + (side * TUNING.wheelBase) / 2
      const w = new SoftBody(disk(ax, groundY + R + 0.06, R, 16), { density: 1.3 })
      w.alpha = 0.85
      w.beta = 0.15
      w.pressureTarget = 1.08
      w.pressureRate = 6
      w.group = 9
      world.add(w)
      // Two links to the underside would let the hub swing through it to the
      // mirror-image position, with the truck sitting on its belly. A third,
      // to a point overhead, leaves only one place the hub can be.
      for (const [sx, sy] of [[-0.62, 0], [0.62, 0], [0, 1.2]]) {
        world.addDistance(w, 0, this.chassis, this.nearest(ax + sx, y0 + sy), { compliance: TUNING.suspension })
      }
      this.wheels.push(w)
    }
    this.bodies = [this.chassis, ...this.wheels]
    this.ref = [this.nearest(x - 2.55, y0), this.nearest(x + 2.25, y0)]
    this.originX = 0.15 // the frame's origin is the chassis's x = 0, not the midpoint of its underside
    this.restAngle = 0
    this.lastAngle = this.angle()
  }

  private nearest(x: number, y: number): number {
    const b = this.chassis
    let best = 0, bd = Infinity
    for (let i = 0; i < b.n; i++) {
      const d = (b.x[i * 2] - x) ** 2 + (b.x[i * 2 + 1] - y) ** 2
      if (d < bd) { bd = d; best = i }
    }
    return best
  }

  /** Mass-weighted centre of the whole truck. */
  centre(out: { x: number; y: number }): void {
    let x = 0, y = 0, m = 0
    for (const b of this.bodies) for (let i = 0; i < b.n; i++) { x += b.x[i * 2] * b.mass[i]; y += b.x[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    out.x = x / m; out.y = y / m
  }

  velocity(out: { x: number; y: number }): void {
    let x = 0, y = 0, m = 0
    for (const b of this.bodies) for (let i = 0; i < b.n; i++) { x += b.v[i * 2] * b.mass[i]; y += b.v[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    out.x = x / m; out.y = y / m
  }

  /** Which way the underside points: 0 level, positive nose up. */
  angle(): number {
    const b = this.chassis, [r, f] = this.ref
    return Math.atan2(b.x[f * 2 + 1] - b.x[r * 2 + 1], b.x[f * 2] - b.x[r * 2]) - this.restAngle
  }

  /** A point given in the chassis's own frame (see CHASSIS), in the world. */
  toWorld(lx: number, ly: number, out: { x: number; y: number }): void {
    const b = this.chassis, [r, f] = this.ref
    const ox = (b.x[r * 2] + b.x[f * 2]) / 2, oy = (b.x[r * 2 + 1] + b.x[f * 2 + 1]) / 2
    const a = this.angle(), c = Math.cos(a), s = Math.sin(a)
    lx += this.originX
    out.x = ox + lx * c - ly * s
    out.y = oy + lx * s + ly * c
  }

  /** The reverse: a world point in the chassis's frame. */
  toLocal(wx: number, wy: number, out: { x: number; y: number }): void {
    const b = this.chassis, [r, f] = this.ref
    const ox = (b.x[r * 2] + b.x[f * 2]) / 2, oy = (b.x[r * 2 + 1] + b.x[f * 2 + 1]) / 2
    const a = this.angle(), c = Math.cos(a), s = Math.sin(a)
    const dx = wx - ox, dy = wy - oy
    out.x = dx * c + dy * s - this.originX
    out.y = -dx * s + dy * c
  }

  /** How fast a wheel is turning about its hub, clockwise positive (forward). */
  spin(w: SoftBody): number {
    const hx = w.x[0], hy = w.x[1], hvx = w.v[0], hvy = w.v[1]
    let sum = 0
    for (let i = 1; i < w.n; i++) {
      const rx = w.x[i * 2] - hx, ry = w.x[i * 2 + 1] - hy
      const r2 = rx * rx + ry * ry
      if (r2 > 1e-9) sum += ((w.v[i * 2] - hvx) * ry - (w.v[i * 2 + 1] - hvy) * rx) / r2
    }
    return sum / (w.n - 1)
  }

  private drive(w: SoftBody, omega: number, gain: number): void {
    const hx = w.x[0], hy = w.x[1], hvx = w.v[0], hvy = w.v[1]
    for (let i = 1; i < w.n; i++) {
      const rx = w.x[i * 2] - hx, ry = w.x[i * 2 + 1] - hy
      w.v[i * 2] += (hvx + omega * ry - w.v[i * 2]) * gain
      w.v[i * 2 + 1] += (hvy - omega * rx - w.v[i * 2 + 1]) * gain
    }
  }

  /** Is either wheel resting on something? Read from the contacts of the step just taken. */
  private sense(): void {
    const world = this.world
    const ids = this.wheels.map(w => world.bodies.indexOf(w))
    const list = world.contacts
    let n = 0
    for (let i = 0; i < world.contactTotal && n === 0; i++) {
      const c = list[i]
      const iw = ids.includes(c.bi), jw = ids.includes(c.bj)
      if (iw && !jw && c.ny > 0.3) n++
      else if (jw && !iw && c.ny < -0.3) n++
    }
    this.grounded = n > 0
  }

  /** Call once per frame, before the world steps. Returns true on the frame a hop goes off. */
  update(input: CarInput, dt: number, fuel = true): boolean {
    this.sense()
    const a = this.angle()
    let da = a - this.lastAngle
    if (da > Math.PI) da -= Math.PI * 2
    if (da < -Math.PI) da += Math.PI * 2
    this.lastAngle = a
    if (this.grounded) { this.airTime = 0; this.spun = 0 } else { this.airTime += dt; this.spun += da / (Math.PI * 2) }

    // --- wheels
    const T = TUNING
    const gas = fuel ? Math.max(-1, Math.min(1, input.gas)) : 0
    this.throttle = gas
    const v = { x: 0, y: 0 }
    this.velocity(v)
    const forward = v.x * Math.cos(a) + v.y * Math.sin(a)
    for (const w of this.wheels) {
      if (gas > 0) this.drive(w, T.topSpin * gas, T.grip)
      else if (gas < 0) {
        if (forward > 1.5) this.drive(w, 0, T.brake)
        else this.drive(w, T.reverseSpin * gas, T.grip)
      }
    }

    // --- lean, in the air only: turn everything about the centre of mass
    if (!this.grounded && input.tilt !== 0 && fuel) {
      const c = { x: 0, y: 0 }
      this.centre(c)
      // current turning rate, so the lean tops out instead of winding up
      let L = 0, I = 0
      for (const b of this.bodies) for (let i = 0; i < b.n; i++) {
        const rx = b.x[i * 2] - c.x, ry = b.x[i * 2 + 1] - c.y
        L += b.mass[i] * (rx * (b.v[i * 2 + 1] - v.y) - ry * (b.v[i * 2] - v.x))
        I += b.mass[i] * (rx * rx + ry * ry)
      }
      const omega = L / I
      const want = -input.tilt * T.leanMax
      let dw = want - omega
      const cap = T.leanRate * dt
      dw = Math.max(-cap, Math.min(cap, dw))
      for (const b of this.bodies) for (let i = 0; i < b.n; i++) {
        const rx = b.x[i * 2] - c.x, ry = b.x[i * 2 + 1] - c.y
        b.v[i * 2] -= dw * ry
        b.v[i * 2 + 1] += dw * rx
      }
    }

    // --- hop
    let hopped = false
    this.hopT = Math.max(0, this.hopT - dt)
    if (input.hop && this.grounded && this.hopT === 0 && fuel) {
      this.hopT = T.hopCooldown
      hopped = true
      this.kick.x = -Math.sin(a) * T.hopSpeed * 0.35
      this.kick.y = Math.max(0.6, Math.cos(a)) * T.hopSpeed
      for (const b of this.bodies) for (let i = 0; i < b.n; i++) {
        b.v[i * 2] += this.kick.x
        b.v[i * 2 + 1] += this.kick.y
      }
    }
    const puff = this.hopT > T.hopCooldown - 0.16
    for (const w of this.wheels) w.pressureTarget = puff ? T.hopPressure : this.basePressure
    return hopped
  }
}
