import { SoftBody } from '../core/SoftBody'
import { polygonArea } from '../core/AreaConstraint'
import { World } from '../core/World'
import { DistanceKind } from '../core/constraints/DistanceSet'
import { blob, box, disk, lobed, regular, type Shape } from '../geom/shapes'
import { Player, type Input } from './Player'

export const WORLD_W = 24
export const WORLD_H = 13.5

export interface Rect { x0: number; y0: number; x1: number; y1: number }

export type SkinKind = 'player' | 'crate' | 'ball' | 'heavy' | 'plank' | 'blob' | 'baby'
export interface Skin { kind: SkinKind; color: string }

export interface Slab { body: SoftBody; w: number; h: number; kind: 'wall' | 'mover' | 'door' }

interface Mover {
  body: SoftBody
  /** where the body's centre is at each end of its travel */
  ax: number; ay: number; bx: number; by: number
  speed: number
  /** undefined = shuttles back and forth on its own; otherwise it obeys this switch */
  switchId: string | undefined
  /** with a switch: shuttle while it is held, instead of going to B and staying */
  shuttle: boolean
  /** 1 = heading for B, −1 = heading for A */
  dir: number
  wait: number
  /** seconds it rests at each end */
  rest: number
}

export interface Button { rect: Rect; id: string; down: boolean; press: number }
export interface Star { x: number; y: number; got: boolean }
export type GameEvent = 'jump' | 'land' | 'star' | 'button' | 'die' | 'win'

export interface LevelSpec {
  name: string
  hint: string
  start: [number, number]
  goal: { x: number; y: number; r: number }
  /** the goal wants the cargo body, not the player */
  deliver?: boolean
  build(b: Level): void
}

const com = { x: 0, y: 0 }

/**
 * One level, running: the world, the player, and the things in it that are not
 * physics — the goal, the stars, the hazards, the switches.
 *
 * Everything solid is a soft body in the world. Fixed geometry is a body with
 * every particle pinned; a moving platform is the same thing with a velocity.
 * The level never writes a position: it sets velocities and lets the world step.
 */
export class Level {
  readonly world = new World()
  readonly player: Player
  readonly skins = new Map<SoftBody, Skin>()
  readonly slabs: Slab[] = []
  readonly hazards: Rect[] = []
  readonly buttons: Button[] = []
  readonly stars: Star[] = []
  cargo: SoftBody | null = null
  private movers: Mover[] = []

  time = 0
  /** 0..1 — how long the goal has been held */
  goalHold = 0
  won = false
  dead = false
  deathCause = ''
  starsGot = 0

  constructor(readonly spec: LevelSpec) {
    const w = this.world
    w.bounds = { minX: 0, maxX: WORLD_W, minY: 0, maxY: WORLD_H }
    const p = w.params
    p.gravity = 24
    p.friction = 0.6
    p.wallFriction = 0.04
    p.restitution = 0.05
    p.damping = 0.12
    p.alpha = 0.85
    p.beta = 0.3
    p.pressure = 1
    spec.build(this)
    // the player goes in last so it draws on top
    this.player = new Player(w, spec.start[0], spec.start[1])
    this.skins.set(this.player.body, { kind: 'player', color: '#8fdc4a' })
  }

  // ------------------------------------------------------------------ building

  private slab(x0: number, y0: number, x1: number, y1: number, kind: Slab['kind']): SoftBody {
    const w = x1 - x0, h = y1 - y0
    const shape = box((x0 + x1) / 2, (y0 + y1) / 2, w, h, Math.max(1, Math.ceil(w / 1.5)), Math.max(1, Math.ceil(h / 1.5)))
    const body = this.world.add(new SoftBody(shape).pinAll())
    this.slabs.push({ body, w, h, kind })
    return body
  }

  /** Fixed geometry. */
  wall(x0: number, y0: number, x1: number, y1: number): SoftBody {
    return this.slab(x0, y0, x1, y1, 'wall')
  }

  /**
   * A platform that travels by (dx, dy) and back.
   * With `switchId` it instead moves only while that switch is held: to the far
   * end and stays (a door), or back and forth (`shuttle`, a lift).
   */
  mover(
    x0: number, y0: number, x1: number, y1: number, dx: number, dy: number, speed: number,
    opts: { switchId?: string; shuttle?: boolean; door?: boolean; rest?: number } = {},
  ): SoftBody {
    const body = this.slab(x0, y0, x1, y1, opts.door ? 'door' : 'mover')
    body.kinematic = { vx: 0, vy: 0 }
    const ax = (x0 + x1) / 2, ay = (y0 + y1) / 2
    this.movers.push({
      body, ax, ay, bx: ax + dx, by: ay + dy, speed,
      switchId: opts.switchId, shuttle: !!opts.shuttle, dir: 1, wait: 0, rest: opts.rest ?? 0.6,
    })
    return body
  }

  private dynamic(shape: Shape, skin: Skin, density: number, alpha: number, beta: number): SoftBody {
    const body = new SoftBody(shape, { density })
    body.alpha = alpha
    body.beta = beta
    this.world.add(body)
    this.skins.set(body, skin)
    return body
  }

  /** A firm jelly cube: light enough to push, solid enough to stand on. */
  crate(x: number, y: number, w = 1.8, h = 1.8, density = 0.35): SoftBody {
    return this.dynamic(box(x, y, w, h, 3, 3), { kind: 'crate', color: '#f2a03d' }, density, 0.92, 0.15)
  }

  ball(x: number, y: number, r: number, density = 0.6): SoftBody {
    return this.dynamic(disk(x, y, r, 14), { kind: 'ball', color: '#4fb6e8' }, density, 0.8, 0.3)
  }

  /** A dense, hard ball — the wrecking kind. */
  heavy(x: number, y: number, r: number, density = 5): SoftBody {
    return this.dynamic(disk(x, y, r, 16), { kind: 'heavy', color: '#5b4a6e' }, density, 0.97, 0.05)
  }

  plank(x: number, y: number, w: number, h = 0.4, density = 0.8): SoftBody {
    return this.dynamic(box(x, y, w, h, Math.max(2, Math.round(w)), 1), { kind: 'plank', color: '#c98a4b' }, density, 0.97, 0.05)
  }

  /** A bystander jelly: soft, wobbly, in the way. */
  bystander(x: number, y: number, r: number, kind: 0 | 1 | 2 = 0): SoftBody {
    const shape = kind === 0 ? blob(x, y, r, 18, 0.18) : kind === 1 ? lobed(x, y, r, 3, 0.22, 18) : regular(x, y, r, 6, 0.3)
    const color = ['#f27a9b', '#b48cf2', '#5fd0c0'][kind]
    return this.dynamic(shape, { kind: 'blob', color }, 0.5, 0.4, 0.9)
  }

  /** The little one that has to be brought home. */
  baby(x: number, y: number): SoftBody {
    // a cube, not a ball: it slides where it is pushed instead of rolling away
    const body = this.dynamic(box(x, y, 0.9, 0.9, 2, 2), { kind: 'baby', color: '#ff8fb3' }, 0.6, 0.75, 0.5)
    this.cargo = body
    return body
  }

  /** Index of the particle of `body` nearest to a point. */
  nearest(body: SoftBody, x: number, y: number): number {
    let best = 0, bestD = Infinity
    for (let i = 0; i < body.n; i++) {
      const d = (body.x[i * 2] - x) ** 2 + (body.x[i * 2 + 1] - y) ** 2
      if (d < bestD) { bestD = d; best = i }
    }
    return best
  }

  /** Nail one particle of a body in place: the body can still turn about it. */
  pivot(body: SoftBody, x: number, y: number): void {
    body.setPinned(this.nearest(body, x, y), true)
  }

  /** A rigid link between the particles of two bodies nearest to the given points. */
  link(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, rest?: number): void {
    this.world.addDistance(a, this.nearest(a, ax, ay), b, this.nearest(b, bx, by), { rest })
  }

  /** A rope: holds when taut, does nothing when slack. */
  rope(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, length?: number): void {
    this.world.addDistance(a, this.nearest(a, ax, ay), b, this.nearest(b, bx, by), { rest: length, kind: DistanceKind.Max })
  }

  spikes(x0: number, x1: number, y = 0, h = 0.4): void {
    this.hazards.push({ x0, y0: y, x1, y1: y + h })
  }

  button(x0: number, x1: number, y: number, id: string): void {
    this.buttons.push({ rect: { x0, y0: y, x1, y1: y + 0.45 }, id, down: false, press: 0 })
  }

  star(x: number, y: number): void {
    this.stars.push({ x, y, got: false })
  }

  // ------------------------------------------------------------------- running

  private held(id: string): boolean {
    for (const b of this.buttons) if (b.id === id && b.down) return true
    return false
  }

  private updateButtons(events: GameEvent[]): void {
    for (const btn of this.buttons) {
      let down = false
      const r = btn.rect
      for (const body of this.world.bodies) {
        if (body.isStatic) continue
        if (body.maxX < r.x0 || body.minX > r.x1 || body.minY > r.y1 || body.maxY < r.y0) continue
        for (let i = 0; i < body.n && !down; i++) {
          const px = body.x[i * 2], py = body.x[i * 2 + 1]
          if (px > r.x0 && px < r.x1 && py < r.y1 && py >= r.y0 - 0.05) down = true
        }
        if (down) break
      }
      if (down && !btn.down) events.push('button')
      btn.down = down
      btn.press += ((down ? 1 : 0) - btn.press) * 0.3
    }
  }

  private updateMovers(dt: number): void {
    for (const m of this.movers) {
      const b = m.body
      // where it actually is — it may have been held up by something in the way
      b.centreOfMass(com)
      let goB: boolean
      if (m.switchId === undefined || (m.shuttle && this.held(m.switchId))) {
        // shuttling: turn round at each end, after a short rest
        const tx = m.dir > 0 ? m.bx : m.ax, ty = m.dir > 0 ? m.by : m.ay
        if (Math.hypot(tx - com.x, ty - com.y) < 0.02) {
          m.wait += dt
          if (m.wait > m.rest) { m.dir = -m.dir; m.wait = 0 }
        }
        goB = m.dir > 0
      } else if (m.shuttle) {
        goB = false // a lift with nobody on the switch returns to the bottom
        m.dir = 1
        m.wait = 0
      } else {
        goB = this.held(m.switchId)
      }
      const tx = goB ? m.bx : m.ax, ty = goB ? m.by : m.ay
      const dx = tx - com.x, dy = ty - com.y
      const d = Math.hypot(dx, dy)
      const k = b.kinematic!
      if (d < 1e-4) { k.vx = 0; k.vy = 0; continue }
      // never overshoot the end of the track
      const v = Math.min(m.speed, d / dt)
      k.vx = (dx / d) * v
      k.vy = (dy / d) * v
    }
  }

  /**
   * The little one is sleepy: left alone it stops sliding and tumbling almost at
   * once, so it goes where it is pushed and no further. Only its drift relative
   * to whatever it sits on would matter, but a simple drag is enough at the
   * speeds platforms move.
   */
  private settleCargo(dt: number): void {
    const b = this.cargo
    if (!b) return
    let vx = 0, vy = 0, m = 0
    for (let i = 0; i < b.n; i++) { vx += b.v[i * 2] * b.mass[i]; vy += b.v[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    vx /= m; vy /= m
    const drift = Math.max(0, 1 - dt * 2.5), spin = Math.max(0, 1 - dt * 10)
    for (let i = 0; i < b.n; i++) {
      b.v[i * 2] = vx * drift + (b.v[i * 2] - vx) * spin
      b.v[i * 2 + 1] = vy + (b.v[i * 2 + 1] - vy) * spin
    }
  }

  private inHazard(body: SoftBody): boolean {
    for (const h of this.hazards) {
      if (body.maxX < h.x0 || body.minX > h.x1 || body.minY > h.y1 || body.maxY < h.y0) continue
      for (let i = 0; i < body.n; i++) {
        const px = body.x[i * 2], py = body.x[i * 2 + 1]
        if (px > h.x0 && px < h.x1 && py > h.y0 - 0.05 && py < h.y1) return true
      }
    }
    return false
  }

  /** Advance one fixed frame. Returns what happened, for sound and effects. */
  update(input: Input, dt: number): GameEvent[] {
    const events: GameEvent[] = []
    if (this.won || this.dead) {
      // let the world keep wobbling behind the banner
      this.updateMovers(dt)
      this.world.step(dt)
      return events
    }
    this.time += dt

    const wasGrounded = this.player.grounded
    const v = { x: 0, y: 0 }
    this.player.velocity(v)
    const vyBefore = v.y

    this.updateButtons(events)
    this.updateMovers(dt)
    this.settleCargo(dt)
    this.player.update(input, dt)
    this.player.velocity(v)
    if (v.y - vyBefore > 5) events.push('jump')

    this.world.step(dt)
    this.player.senseGround(this.world)
    if (this.player.grounded && !wasGrounded && vyBefore < -5) events.push('land')

    // stars
    this.player.centre(com)
    for (const s of this.stars) {
      if (s.got) continue
      if (Math.hypot(s.x - com.x, s.y - com.y) < 0.95) {
        s.got = true
        this.starsGot++
        events.push('star')
      }
    }

    // hazards — spikes, or being pressed flat under something that does not give
    const pb = this.player.body
    const flat = Math.abs(polygonArea(pb.x, pb.outline)) / pb.restArea < 0.22
    if (flat || this.inHazard(pb) || (this.cargo && this.inHazard(this.cargo))) {
      this.deathCause = flat ? 'squashed' : this.inHazard(pb) ? 'spiked' : 'lost the little one'
      this.dead = true
      events.push('die')
      return events
    }

    // goal: whoever it is for has to sit in it for a moment, not just fly through
    const who = this.spec.deliver && this.cargo ? this.cargo : this.player.body
    who.centreOfMass(com)
    const g = this.spec.goal
    const inside = Math.hypot(com.x - g.x, com.y - g.y) < g.r
    this.goalHold = Math.max(0, Math.min(1, this.goalHold + (inside ? dt / 0.45 : -dt / 0.25)))
    if (this.goalHold >= 1) {
      this.won = true
      events.push('win')
    }
    return events
  }
}
