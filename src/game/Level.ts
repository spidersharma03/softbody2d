import { SoftBody } from '../core/SoftBody'
import { polygonArea } from '../core/AreaConstraint'
import { World } from '../core/World'
import { DistanceKind } from '../core/constraints/DistanceSet'
import { blob, box, disk, lobed, regular, type Shape } from '../geom/shapes'
import { earClip } from '../geom/triangulate'
import { Player, type Input } from './Player'
import { Water } from './Water'

export const WORLD_W = 24
export const WORLD_H = 13.5

export interface Rect { x0: number; y0: number; x1: number; y1: number }

export type SkinKind =
  | 'player' | 'crate' | 'ball' | 'heavy' | 'plank' | 'blob' | 'baby'
  | 'balloon' | 'wheel' | 'key' | 'ring' | 'beam' | 'ramp'
export interface Skin { kind: SkinKind; color: string }

export interface Slab {
  body: SoftBody; w: number; h: number
  kind: 'wall' | 'mover' | 'door' | 'bouncer' | 'conveyor' | 'peg' | 'glass'
  /** belt speed for a conveyor, launch speed for a bouncer */
  power: number
  /** eased 0..1 kick, for drawing a bouncer that has just fired */
  kick: number
}

export interface Joint {
  type: 'link' | 'rope' | 'spring' | 'pulley'
  a: SoftBody; ia: number
  b: SoftBody; ib: number
  /** index in the world's constraint set */
  index: number
  alive: boolean
  /** for a pulley: the two wheels */
  wheels?: [number, number, number, number]
  /** a switch that cuts it */
  cutBy?: string
}
export interface Fan { rect: Rect; ax: number; ay: number; switchId?: string; on: boolean }
export interface Fire { rect: Rect; heat: number }
export interface Lock { rect: Rect; id: string; open: boolean }
export interface Spout { x: number; y: number; vx: number; vy: number; rate: number; switchId?: string; on: boolean; acc: number; left: number }
interface Motor { body: SoftBody; hub: number; omega: number; switchId?: string }
interface Spinner { body: SoftBody; hub: number; id: string; min: number; on: number }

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

export interface Button {
  rect: Rect; id: string; down: boolean; press: number; latch: boolean
  /** a button bolted to a moving body rides on top of it, `offset` from its centre */
  host?: SoftBody; offset?: number
}
export interface Star { x: number; y: number; got: boolean }
export type GameEvent =
  | 'jump' | 'land' | 'star' | 'button' | 'die' | 'win'
  | 'bounce' | 'pop' | 'smash' | 'snip' | 'splash' | 'unlock' | 'sizzle'

export interface LevelSpec {
  name: string
  hint: string
  start: [number, number]
  goal: { x: number; y: number; r: number }
  /** the goal wants the cargo body, not the player */
  deliver?: boolean
  /** which chapter it belongs to (0-based) — picks the look of the room */
  chapter?: number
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
  readonly joints: Joint[] = []
  readonly fans: Fan[] = []
  readonly fires: Fire[] = []
  readonly locks: Lock[] = []
  readonly spouts: Spout[] = []
  readonly drains: Rect[] = []
  /** fixed geometry that is not a box: ramps */
  readonly ramps: SoftBody[] = []
  /** where something just popped or shattered: x, y, kind — drained by the renderer */
  readonly puffs: { x: number; y: number; kind: 'pop' | 'smash' | 'sizzle' | 'splash' }[] = []
  water: Water | null = null
  cargo: SoftBody | null = null
  private movers: Mover[] = []
  private motors: Motor[] = []
  private spinners: Spinner[] = []
  private balloons: SoftBody[] = []
  private keys: SoftBody[] = []
  private latched = new Set<string>()
  private rects = new Set<SoftBody>()
  private surface = new Map<number, number>()
  private wet = 0
  private cargoWet = 0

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
    this.slabs.push({ body, w, h, kind, power: 0, kick: 0 })
    this.rects.add(body)
    return body
  }

  /** Fixed geometry of any convex-ish outline, given as x, y pairs — a ramp. */
  ramp(...pts: number[]): SoftBody {
    // subdivide long edges so nothing can straddle one unnoticed
    const points: number[] = []
    const n = pts.length / 2
    for (let i = 0; i < n; i++) {
      const ax = pts[i * 2], ay = pts[i * 2 + 1], bx = pts[((i + 1) % n) * 2], by = pts[((i + 1) % n) * 2 + 1]
      const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 1.5))
      for (let k = 0; k < parts; k++) points.push(ax + ((bx - ax) * k) / parts, ay + ((by - ay) * k) / parts)
    }
    const outline = Array.from({ length: points.length / 2 }, (_, i) => i)
    const body = this.world.add(new SoftBody({ points, outline, tris: earClip(points, outline) }).pinAll())
    this.ramps.push(body)
    return body
  }

  /** A pad that throws whatever lands on it back up. */
  bouncer(x0: number, x1: number, y: number, power = 17): SoftBody {
    const body = this.slab(x0, y, x1, y + 0.45, 'bouncer')
    this.slabs[this.slabs.length - 1].power = power
    return body
  }

  /** A belt: fixed, but its surface carries things along at `speed`. */
  conveyor(x0: number, y0: number, x1: number, y1: number, speed: number): SoftBody {
    const body = this.slab(x0, y0, x1, y1, 'conveyor')
    this.slabs[this.slabs.length - 1].power = speed
    return body
  }

  /** A pane that a heavy enough blow shatters. */
  glass(x0: number, y0: number, x1: number, y1: number): SoftBody {
    return this.slab(x0, y0, x1, y1, 'glass')
  }

  /** A small fixed hook to hang things from. */
  peg(x: number, y: number): SoftBody {
    return this.slab(x - 0.16, y - 0.16, x + 0.16, y + 0.16, 'peg')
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

  /** A big wobbly jelly: a soft bridge when pinned at both ends, a trampoline of sorts. */
  beam(x0: number, x1: number, y: number, h = 0.55): SoftBody {
    const w = x1 - x0
    const body = new SoftBody(box((x0 + x1) / 2, y, w, h, Math.max(4, Math.round(w / 0.7)), 1), { density: 0.9, clusterFraction: 0.3 })
    body.alpha = 0.55
    body.beta = 0.6
    this.world.add(body)
    this.skins.set(body, { kind: 'beam', color: '#ff9f6b' })
    for (let i = 0; i < body.n; i++) {
      const px = body.x[i * 2]
      if (px < x0 + 0.01 || px > x1 - 0.01) body.setPinned(i, true)
    }
    return body
  }

  /** Lighter than air. Tie it to something with `rope`. Spikes pop it. */
  balloon(x: number, y: number, r = 0.9, lift = 3, color = '#ff6b8b'): SoftBody {
    const body = this.dynamic(disk(x, y, r, 14), { kind: 'balloon', color }, 0.2, 0.5, 0.7)
    body.gravityScale = -lift
    this.balloons.push(body)
    return body
  }

  /** A wheel on a fixed axle. With `omega` it is driven (radians per second, + is anticlockwise). */
  wheel(x: number, y: number, r: number, omega = 0, switchId?: string): SoftBody {
    const body = this.dynamic(disk(x, y, r, Math.max(12, Math.round(r * 9))), { kind: 'wheel', color: '#8d99ae' }, 1.2, 0.97, 0.05)
    body.setPinned(0, true)
    if (omega !== 0) this.motors.push({ body, hub: 0, omega, switchId })
    return body
  }

  /** A paddle wheel: a hub with flat blades, free on its axle unless driven. */
  paddle(x: number, y: number, r: number, blades = 4, omega = 0, switchId?: string): SoftBody {
    // a star outline: wide blade tips, a narrow waist between them
    const points: number[] = [x, y]
    const outline: number[] = []
    const half = Math.PI / blades
    for (let k = 0; k < blades; k++) {
      const a = (k / blades) * Math.PI * 2
      for (const [da, rr] of [[-0.16, r], [0.16, r], [half, r * 0.3]] as const) {
        points.push(x + Math.cos(a + da) * rr, y + Math.sin(a + da) * rr)
        outline.push(points.length / 2 - 1)
      }
    }
    const tris: number[] = []
    for (let k = 0; k < outline.length; k++) tris.push(0, outline[k], outline[(k + 1) % outline.length])
    const body = this.dynamic({ points, outline, tris }, { kind: 'wheel', color: '#c98a4b' }, 0.8, 0.97, 0.05)
    body.setPinned(0, true)
    if (omega !== 0) this.motors.push({ body, hub: 0, omega, switchId })
    return body
  }

  /** A switch that is "held" for as long as a wheel is turning fast enough. */
  spinSwitch(body: SoftBody, id: string, min = 1.2): void {
    this.spinners.push({ body, hub: 0, id, min, on: 0 })
  }

  /** A plank on two wheels. Returns the deck. */
  cart(x: number, y: number, w = 3): SoftBody {
    const deck = this.dynamic(box(x, y, w, 0.4, Math.max(4, Math.ceil(w / 0.6)), 1), { kind: 'plank', color: '#c98a4b' }, 0.9, 0.97, 0.05)
    const r = 0.42
    for (const s of [-1, 1]) {
      const wx = x + s * (w / 2 - 0.55), wy = y - 0.2 - r - 0.07
      const wh = this.dynamic(disk(wx, wy, r, 12), { kind: 'wheel', color: '#5b4a6e' }, 1, 0.97, 0.05)
      // two rods from the axle to the deck make a rigid triangle; the wheel turns freely on its hub
      const la = this.nearest(deck, wx - 0.45, y - 0.2), lb = this.nearest(deck, wx + 0.45, y - 0.2)
      this.join('link', wh, 0, deck, la)
      this.join('link', wh, 0, deck, lb)
    }
    return deck
  }

  /** A platform hung from a ring, to go on the end of a pulley rope. Returns [deck, ring]. */
  basket(x: number, y: number, w = 3, density = 2): [SoftBody, SoftBody] {
    const deck = this.dynamic(box(x, y, w, 0.4, Math.max(3, Math.round(w)), 1), { kind: 'plank', color: '#c98a4b' }, density, 0.97, 0.05)
    const ring = this.dynamic(disk(x, y + 2.6, 0.2, 6), { kind: 'ring', color: '#8d99ae' }, 1.5, 0.97, 0.05)
    this.join('link', ring, 0, deck, this.nearest(deck, x - w / 2, y + 0.2))
    this.join('link', ring, 0, deck, this.nearest(deck, x + w / 2, y + 0.2))
    return [deck, ring]
  }

  /** A physical key. Push it into a lock to latch that lock's switch for good. */
  key(x: number, y: number, density = 0.5): SoftBody {
    const body = this.dynamic(regular(x, y, 0.5, 6, 0.3), { kind: 'key', color: '#ffc93c' }, density, 0.9, 0.2)
    this.keys.push(body)
    return body
  }

  lock(x0: number, y0: number, x1: number, y1: number, id: string): void {
    this.locks.push({ rect: { x0, y0, x1, y1 }, id, open: false })
  }

  /** A column (or sheet) of moving air. (ax, ay) is the acceleration it gives. */
  fan(x0: number, y0: number, x1: number, y1: number, ax: number, ay: number, switchId?: string): void {
    this.fans.push({ rect: { x0, y0, x1, y1 }, ax, ay, switchId, on: switchId === undefined })
  }

  /** Burns the jelly. Water puts it out. */
  fire(x0: number, x1: number, y = 0, h = 1.1): void {
    this.fires.push({ rect: { x0, y0: y, x1, y1: y + h }, heat: 1 })
  }

  private liquid(): Water {
    this.water ??= new Water(WORLD_W, WORLD_H)
    return this.water
  }

  /** A pool of water filling a rectangle. */
  pool(x0: number, y0: number, x1: number, y1: number): void {
    this.liquid().fill(x0, y0, x1, y1)
  }

  /** The pools in this level are something nasty. */
  acid(): void {
    this.liquid().acid = true
  }

  /** A tap. Pours `amount` particles in total, while its switch is held (or always). */
  spout(x: number, y: number, vx: number, vy: number, rate: number, amount: number, switchId?: string): void {
    this.liquid()
    this.spouts.push({ x, y, vx, vy, rate, switchId, on: false, acc: 0, left: amount })
  }

  /** Water that reaches this rectangle is gone. */
  drain(x0: number, y0: number, x1: number, y1: number): void {
    this.liquid()
    this.drains.push({ x0, y0, x1, y1 })
  }

  private join(type: Joint['type'], a: SoftBody, ia: number, b: SoftBody, ib: number, opts: { rest?: number; compliance?: number } = {}): Joint {
    const kind = type === 'rope' ? DistanceKind.Max : DistanceKind.Equality
    const index = this.world.addDistance(a, ia, b, ib, { rest: opts.rest, compliance: opts.compliance, kind })
    const j: Joint = { type, a, ia, b, ib, index, alive: true }
    this.joints.push(j)
    return j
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
  link(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, rest?: number): Joint {
    return this.join('link', a, this.nearest(a, ax, ay), b, this.nearest(b, bx, by), { rest })
  }

  /** A rope: holds when taut, does nothing when slack. `cutBy` names a switch that snips it. */
  rope(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, length?: number, cutBy?: string): Joint {
    const j = this.join('rope', a, this.nearest(a, ax, ay), b, this.nearest(b, bx, by), { rest: length })
    j.cutBy = cutBy
    return j
  }

  /** A spring: a link that gives. Larger compliance is softer. */
  spring(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, compliance = 0.004, rest?: number): Joint {
    return this.join('spring', a, this.nearest(a, ax, ay), b, this.nearest(b, bx, by), { rest, compliance })
  }

  /** Hang a body from a new peg: by a rod, a rope or a spring. */
  hang(body: SoftBody, bx: number, by: number, px: number, py: number, how: 'link' | 'rope' | 'spring' = 'link', compliance = 0.004): SoftBody {
    const peg = this.peg(px, py)
    const ia = this.nearest(body, bx, by), ib = this.nearest(peg, px, py - 0.16)
    this.join(how, body, ia, peg, ib, how === 'spring' ? { compliance } : {})
    return peg
  }

  /** One rope over two fixed wheels, joining a particle of `a` to a particle of `b`. */
  pulley(a: SoftBody, ax: number, ay: number, b: SoftBody, bx: number, by: number, px: number, py: number, qx: number, qy: number): Joint {
    const ia = this.nearest(a, ax, ay), ib = this.nearest(b, bx, by)
    const index = this.world.addPulley(a, ia, b, ib, px, py, qx, qy)
    const j: Joint = { type: 'pulley', a, ia, b, ib, index, alive: true, wheels: [px, py, qx, qy] }
    this.joints.push(j)
    return j
  }

  /** A lever bolted to the top of a body, `offset` along from its centre. Pressed once, it stays on. */
  buttonOn(host: SoftBody, offset: number, id: string, width = 1): void {
    this.buttons.push({ rect: { x0: 0, y0: 0, x1: width, y1: 0.45 }, id, down: false, press: 0, latch: true, host, offset })
  }

  spikes(x0: number, x1: number, y = 0, h = 0.4): void {
    this.hazards.push({ x0, y0: y, x1, y1: y + h })
  }

  /** A pressure switch. With `latch` it is a lever: pressed once, it stays on. */
  button(x0: number, x1: number, y: number, id: string, latch = false): void {
    this.buttons.push({ rect: { x0, y0: y, x1, y1: y + 0.45 }, id, down: false, press: 0, latch })
  }

  star(x: number, y: number): void {
    this.stars.push({ x, y, got: false })
  }

  // ------------------------------------------------------------------- running

  held(id: string): boolean {
    if (this.latched.has(id)) return true
    for (const b of this.buttons) if (b.id === id && b.down) return true
    for (const s of this.spinners) if (s.id === id && s.on > 0) return true
    return false
  }

  /** Take a body out of the world, and everything that referred to it. */
  private removeBody(body: SoftBody): void {
    this.world.remove(body)
    this.skins.delete(body)
    this.rects.delete(body)
    const k = this.slabs.findIndex(s => s.body === body)
    if (k >= 0) this.slabs.splice(k, 1)
    for (const j of this.joints) if (j.a === body || j.b === body) j.alive = false
  }

  private meanVelocity(b: SoftBody, out: { x: number; y: number }): void {
    let vx = 0, vy = 0, m = 0
    for (let i = 0; i < b.n; i++) { vx += b.v[i * 2] * b.mass[i]; vy += b.v[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    out.x = vx / m; out.y = vy / m
  }

  /** Everything that runs on a switch or a motor, before the world steps. */
  private updateMachines(dt: number, events: GameEvent[]): void {
    // keys in locks
    for (const l of this.locks) {
      if (l.open) continue
      for (const k of this.keys) {
        k.centreOfMass(com)
        if (com.x > l.rect.x0 && com.x < l.rect.x1 && com.y > l.rect.y0 && com.y < l.rect.y1) {
          l.open = true
          this.latched.add(l.id)
          events.push('unlock')
        }
      }
    }
    // ropes that a switch cuts
    for (const j of this.joints) {
      if (j.alive && j.cutBy && this.held(j.cutBy)) {
        if (j.type === 'pulley') this.world.pulleys.remove(j.index)
        else this.world.removeDistance(j.index)
        j.alive = false
        events.push('snip')
      }
    }
    // driven wheels: steer every particle toward the velocity of a rigid spin
    for (const m of this.motors) {
      if (m.switchId !== undefined && !this.held(m.switchId)) continue
      const b = m.body
      const hx = b.x[m.hub * 2], hy = b.x[m.hub * 2 + 1]
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        const rx = b.x[i * 2] - hx, ry = b.x[i * 2 + 1] - hy
        b.v[i * 2] += (-m.omega * ry - b.v[i * 2]) * 0.25
        b.v[i * 2 + 1] += (m.omega * rx - b.v[i * 2 + 1]) * 0.25
      }
    }
    // wheels that act as switches while they spin
    for (const s of this.spinners) {
      const b = s.body
      const hx = b.x[s.hub * 2], hy = b.x[s.hub * 2 + 1]
      let L = 0, I = 0
      for (let i = 0; i < b.n; i++) {
        const rx = b.x[i * 2] - hx, ry = b.x[i * 2 + 1] - hy
        L += b.mass[i] * (rx * b.v[i * 2 + 1] - ry * b.v[i * 2])
        I += b.mass[i] * (rx * rx + ry * ry)
      }
      s.on = Math.abs(L / I) > s.min ? 0.6 : Math.max(0, s.on - dt)
    }
    // wind
    const v = { x: 0, y: 0 }
    for (const f of this.fans) {
      f.on = f.switchId === undefined || this.held(f.switchId)
      if (!f.on) continue
      const r = f.rect
      for (const b of this.world.bodies) {
        if (b.isStatic || b.maxX < r.x0 || b.minX > r.x1 || b.maxY < r.y0 || b.minY > r.y1) continue
        // a puffed-up jelly is a sail; squished small, the wind barely finds it
        const catchIt = b === this.player?.body ? Math.max(0.2, Math.min(1, (b.pressure - 0.5) / 0.5)) : 1
        // air drag: the push fades as the body gets up to the speed of the wind
        this.meanVelocity(b, v)
        const along = (v.x * f.ax + v.y * f.ay) / Math.hypot(f.ax, f.ay)
        const fade = Math.max(0, 1 - Math.max(0, along) / 12)
        for (let i = 0; i < b.n; i++) {
          if (b.invMass[i] === 0) continue
          const px = b.x[i * 2], py = b.x[i * 2 + 1]
          if (px < r.x0 || px > r.x1 || py < r.y0 || py > r.y1) continue
          b.v[i * 2] += f.ax * dt * catchIt * fade
          b.v[i * 2 + 1] += f.ay * dt * catchIt * fade
        }
      }
    }
    // taps
    const w = this.water
    if (w) {
      for (const d of this.drains) w.drain(d.x0, d.y0, d.x1, d.y1)
      for (const s of this.spouts) {
        s.on = s.left > 0 && (s.switchId === undefined || this.held(s.switchId))
        if (!s.on) continue
        s.acc += s.rate * dt
        while (s.acc >= 1 && s.left > 0) {
          s.acc -= 1
          const side = ((w.n % 3) - 1) * 0.16
          if (!w.emit(s.x + (s.vy !== 0 ? side : 0), s.y + (s.vy === 0 ? side : 0), s.vx, s.vy)) { s.left = 0; break }
          s.left--
        }
      }
    }
  }

  /** Bouncers and belts: read from the contacts of the step just taken. */
  private updateSurfaces(events: GameEvent[]): void {
    const world = this.world
    const V = world.particles.v
    const bodies = world.bodies
    let special = false
    this.surface.clear()
    for (const s of this.slabs) {
      s.kick = Math.max(0, s.kick - 0.08)
      if (s.kind === 'conveyor') { this.surface.set(bodies.indexOf(s.body), s.power); special = true }
      else if (s.kind === 'bouncer') special = true
    }
    if (!special) return
    const slabOf = new Map<number, Slab>()
    for (const s of this.slabs) if (s.kind === 'conveyor' || s.kind === 'bouncer') slabOf.set(bodies.indexOf(s.body), s)
    const thrown = new Map<SoftBody, Slab>()
    const list = world.contacts
    for (let k = 0; k < world.contactTotal; k++) {
      const c = list[k]
      if (c.bj < 0) continue
      const sj = slabOf.get(c.bj), si = slabOf.get(c.bi)
      const slab = sj ?? si
      if (!slab || (sj && si)) continue
      const other = bodies[sj ? c.bi : c.bj]
      if (other.isStatic) continue
      // only the top face does anything
      if (Math.abs(c.ny) < 0.6 || other.maxY < slab.body.maxY) continue
      if (slab.kind === 'bouncer') { thrown.set(other, slab); continue }
      if (sj) {
        V[c.gp * 2] += (slab.power - V[c.gp * 2]) * 0.3
      } else {
        V[c.ga * 2] += (slab.power - V[c.ga * 2]) * 0.3
        V[c.gb * 2] += (slab.power - V[c.gb * 2]) * 0.3
      }
    }
    const v = { x: 0, y: 0 }
    for (const [body, slab] of thrown) {
      this.meanVelocity(body, v)
      if (v.y > slab.power * 0.5) continue
      for (let i = 0; i < body.n; i++) if (body.invMass[i] !== 0) body.v[i * 2 + 1] += slab.power - v.y
      slab.kick = 1
      if (body === this.player.body) this.player.launched()
      events.push('bounce')
    }
  }

  /** Things that break, pop, burn out or dissolve. */
  private updateFragile(dt: number, events: GameEvent[]): void {
    const v = { x: 0, y: 0 }
    // glass, against anything heavy and moving
    for (let k = this.slabs.length - 1; k >= 0; k--) {
      const s = this.slabs[k]
      if (s.kind !== 'glass') continue
      const g = s.body
      for (const [body, skin] of this.skins) {
        if (skin.kind !== 'heavy') continue
        if (body.maxX < g.minX - 0.12 || body.minX > g.maxX + 0.12 || body.maxY < g.minY - 0.12 || body.minY > g.maxY + 0.12) continue
        this.meanVelocity(body, v)
        if (Math.hypot(v.x, v.y) < 2.2) continue
        this.puffs.push({ x: (g.minX + g.maxX) / 2, y: (g.minY + g.maxY) / 2, kind: 'smash' })
        this.removeBody(g)
        events.push('smash')
        break
      }
    }
    // balloons, against spikes
    for (let k = this.balloons.length - 1; k >= 0; k--) {
      const b = this.balloons[k]
      if (!this.inHazard(b)) continue
      b.centreOfMass(com)
      this.puffs.push({ x: com.x, y: com.y, kind: 'pop' })
      this.balloons.splice(k, 1)
      this.removeBody(b)
      events.push('pop')
    }
    // fire, against water
    const w = this.water
    for (const f of this.fires) {
      if (f.heat <= 0 || !w || w.acid) continue
      const n = w.countIn(f.rect.x0, f.rect.y0, f.rect.x1, f.rect.y1 + 0.4)
      if (n === 0) continue
      f.heat -= n * dt * 0.012
      if (f.heat <= 0) {
        f.heat = 0
        this.puffs.push({ x: (f.rect.x0 + f.rect.x1) / 2, y: f.rect.y1, kind: 'sizzle' })
        events.push('sizzle')
      }
    }
  }

  private inFire(body: SoftBody): boolean {
    for (const f of this.fires) {
      if (f.heat < 0.15) continue
      const h = f.rect
      if (body.maxX < h.x0 || body.minX > h.x1 || body.minY > h.y1 || body.maxY < h.y0) continue
      for (let i = 0; i < body.n; i++) {
        const px = body.x[i * 2], py = body.x[i * 2 + 1]
        if (px > h.x0 && px < h.x1 && py > h.y0 - 0.05 && py < h.y1) return true
      }
    }
    return false
  }

  private updateButtons(events: GameEvent[]): void {
    for (const btn of this.buttons) {
      let down = false
      const r = btn.rect
      if (btn.host) {
        const w = r.x1 - r.x0
        btn.host.centreOfMass(com)
        r.x0 = com.x + btn.offset! - w / 2
        r.x1 = r.x0 + w
        r.y0 = com.y + 0.2
        r.y1 = r.y0 + 0.45
      }
      for (const body of this.world.bodies) {
        if (body.isStatic || body === btn.host) continue
        if (body.maxX < r.x0 || body.minX > r.x1 || body.minY > r.y1 || body.maxY < r.y0) continue
        for (let i = 0; i < body.n && !down; i++) {
          const px = body.x[i * 2], py = body.x[i * 2 + 1]
          if (px > r.x0 && px < r.x1 && py < r.y1 && py >= r.y0 - 0.05) down = true
        }
        if (down) break
      }
      if (btn.latch && btn.down) down = true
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
      this.updateMachines(dt, events)
      this.world.step(dt)
      this.water?.step(dt, this.world.params.gravity, this.world, this.rects)
      this.updateSurfaces(events)
      events.length = 0
      return events
    }
    this.time += dt

    const wasGrounded = this.player.grounded
    const v = { x: 0, y: 0 }
    this.player.velocity(v)
    const vyBefore = v.y

    this.updateButtons(events)
    this.updateMovers(dt)
    this.updateMachines(dt, events)
    this.settleCargo(dt)
    this.player.update(input, dt)
    this.player.velocity(v)
    if (v.y - vyBefore > 5) events.push('jump')

    this.world.step(dt)
    const water = this.water
    if (water) {
      water.step(dt, this.world.params.gravity, this.world, this.rects)
      const wet = water.immersion.get(this.player.body) ?? 0
      if (wet > 0.25 && this.wet <= 0.25 && vyBefore < -3) {
        this.player.centre(com)
        this.puffs.push({ x: com.x, y: com.y, kind: 'splash' })
        events.push('splash')
      }
      this.wet = wet
      this.player.afloat = wet > 0.3
    }
    this.updateSurfaces(events)
    this.player.senseGround(this.world, this.surface)
    if (this.player.grounded && !wasGrounded && vyBefore < -5) events.push('land')
    this.updateFragile(dt, events)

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
    const burnt = this.inFire(pb)
    const dissolved = !!water && water.acid && this.wet > 0.12
    // the little one cannot swim: a splash is fine, a dunking is not
    if (this.cargo && water) this.cargoWet = (water.immersion.get(this.cargo) ?? 0) > 0.45 ? this.cargoWet + dt : 0
    const cargoLost = !!this.cargo && (this.inHazard(this.cargo) || this.cargoWet > 0.5)
    if (flat || burnt || dissolved || this.inHazard(pb) || cargoLost) {
      this.deathCause = flat ? 'squashed' : burnt ? 'toasted' : dissolved ? 'dissolved' : this.inHazard(pb) ? 'spiked' : 'lost the little one'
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
