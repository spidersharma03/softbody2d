/**
 * One run of the truck game: the ground, what stands on it, the truck, its
 * cargo, and the three jobs the stage sets.
 *
 * Everything that moves is a soft body in one `World`. The stage only does what
 * a game may do to that world: it builds bodies and joints, and between steps it
 * edits velocities and pressure targets (through `Car`) and pins or frees
 * bodies that are far from the truck.
 */
import { DistanceKind } from '../core/constraints/DistanceSet'
import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { box, disk, regular, type Shape } from '../geom/shapes'
import { BED, BED_FLOOR, Car, cut, type CarInput } from './Car'

export type Task =
  | { kind: 'finish' }
  | { kind: 'time'; under: number }
  | { kind: 'cargo'; keep: number }
  | { kind: 'coins'; n: number }
  | { kind: 'air'; seconds: number }
  | { kind: 'flips'; n: number }
  | { kind: 'smash'; n: number }
  | { kind: 'distance'; metres: number }

export interface StageSpec {
  name: string
  blurb: string
  /** how many things ride in the bed */
  cargo: number
  tasks: [Task, Task, Task]
  /** 0 morning, 1 noon, 2 dusk, 3 night */
  sky: number
  endless?: boolean
  build(s: Stage): void
}

export type Kind = 'chassis' | 'wheel' | 'melon' | 'crate' | 'plank' | 'post' | 'boulder' | 'ramp' | 'ground' | 'seesaw' | 'barrel'
export interface Skin { kind: Kind; seed: number; n?: number }
export type StageEvent =
  | { kind: 'coin'; x: number; y: number } | { kind: 'fuel' } | { kind: 'hop' } | { kind: 'land'; hard: number; air: number }
  | { kind: 'flip'; n: number } | { kind: 'lost'; left: number } | { kind: 'smash' } | { kind: 'won' } | { kind: 'failed'; why: string }
  | { kind: 'thud'; hard: number }

export interface Coin { x: number; y: number; taken: boolean; fuel?: boolean }

const WAKE = 34
/** below this the truck has gone down a hole */
const PIT = 1.6

function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class Stage {
  readonly world = new World()
  readonly skins = new Map<SoftBody, Skin>()
  /** the ground line of each stretch of road, as flat x, y samples, for drawing */
  readonly runs: number[][] = []
  readonly coins: Coin[] = []
  readonly cargo: SoftBody[] = []
  readonly crates: { body: SoftBody; x: number; y: number; done: boolean }[] = []
  readonly events: StageEvent[] = []
  car!: Car
  startX = 6
  finishX = 0

  state: 'ready' | 'running' | 'won' | 'failed' = 'ready'
  failReason = ''
  time = 0
  coinsTaken = 0
  coinsTotal = 0
  longestAir = 0
  flips = 0
  smashed = 0
  aboard = 0
  distance = 0
  /** endless only: 0…1 */
  fuel = 1

  static BED_GRIP = 0.1
  /** endless: seconds a full tank lasts */
  static TANK = 26

  rnd: () => number
  private readonly control: number[][] = []
  private readonly asleep = new Map<SoftBody, number>()
  private lost = new Set<SoftBody>()
  private offBed = new Map<SoftBody, number>()
  private tipped = 0
  private stalled = 0
  private lastFlips = 0
  private wasGrounded = true
  private fallSpeed = 0
  private airAtLanding = 0
  private frame = 0
  // endless generation
  private genX = 0
  private genH = 0
  private nextFuel = 0
  private fuelGap = 0
  private chunk = 0

  constructor(readonly spec: StageSpec, seed = 1) {
    this.rnd = mulberry(seed * 7919 + 17)
    const p = this.world.params
    p.gravity = 14
    p.alpha = 0.6
    p.beta = 0.5
    p.pressure = 1
    p.friction = 0.9
    p.restitution = 0.05
    p.damping = 0.08
    this.world.bounds = { minX: -12, maxX: 1e6, minY: 0, maxY: 400 }
    spec.build(this)
    if (spec.endless) this.extend(120)
    const last = this.control[this.control.length - 1]
    if (!spec.endless) {
      const end = last[last.length - 2]
      this.finishX = end - 7
      this.world.bounds.maxX = end + 0.5
    } else this.finishX = Infinity
    this.car = new Car(this.world, this.startX, this.h(this.startX))
    this.skins.set(this.car.chassis, { kind: 'chassis', seed: 0 })
    for (const w of this.car.wheels) this.skins.set(w, { kind: 'wheel', seed: 0 })
    this.load(spec.cargo)
    this.coinsTotal = this.coins.filter(c => !c.fuel).length
    this.aboard = this.cargo.length
    this.nap(true)
  }

  // ------------------------------------------------------------------ ground

  /** Height of the road at x; 0 where there is none. */
  h(x: number): number {
    for (const p of this.control) {
      if (x < p[0] || x > p[p.length - 2]) continue
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (x >= p[i] && x <= p[i + 2]) {
          const w = p[i + 2] - p[i]
          if (w < 1e-9) return p[i + 3]
          const t = (x - p[i]) / w
          // an S-curve between control points: level at both, so hills join smoothly
          const k = t * t * (3 - 2 * t)
          return p[i + 1] + (p[i + 3] - p[i + 1]) * k
        }
      }
    }
    return 0
  }

  /** Height to float things over: the road, or a straight line across a hole. */
  surface(x: number): number {
    if (this.onRoad(x)) return this.h(x)
    let lx = -Infinity, ly = 0, rx = Infinity, ry = 0
    for (const p of this.control) {
      const a = p[0], b = p[p.length - 2]
      if (b < x && b > lx) { lx = b; ly = p[p.length - 1] }
      if (a > x && a < rx) { rx = a; ry = p[1] }
    }
    if (!Number.isFinite(lx)) return ry
    if (!Number.isFinite(rx)) return ly
    return ly + ((ry - ly) * (x - lx)) / (rx - lx)
  }

  /** Is there road under x? */
  onRoad(x: number): boolean {
    return this.control.some(p => x >= p[0] && x <= p[p.length - 2])
  }

  /**
   * A stretch of road through the given x, height points. Stretches that do not
   * touch leave a hole between them.
   */
  run(...pts: number[]): void {
    this.control.push(pts)
    this.slabs(pts[0], pts[pts.length - 2])
  }

  private slabs(x0: number, x1: number): void {
    const line: number[] = this.runs.length && Math.abs(this.runs[this.runs.length - 1].at(-2)! - x0) < 1e-6
      ? this.runs[this.runs.length - 1] : (this.runs.push([]), this.runs[this.runs.length - 1])
    const STEP = 1.0, SLAB = 7
    for (let a = x0; a < x1 - 1e-6; a += SLAB) {
      const b = Math.min(x1, a + SLAB)
      const n = Math.max(1, Math.round((b - a) / STEP))
      const top: number[] = []
      let low = Infinity
      for (let k = 0; k <= n; k++) {
        const x = a + ((b - a) * k) / n, y = this.h(x)
        top.push(x, y)
        if (y < low) low = y
        if (k > 0 || line.length === 0) line.push(x, y)
      }
      const base = Math.max(0, low - 3)
      const pts = [a, base, b, base]
      for (let k = n; k >= 0; k--) pts.push(top[k * 2], top[k * 2 + 1])
      // only the top needs fine edges; it already has them
      const body = new SoftBody(cut(pts, 2.4)).pinAll()
      this.world.add(body)
      this.skins.set(body, { kind: 'ground', seed: 0 })
    }
  }

  // ------------------------------------------------------------------- props

  private add(shape: Shape, kind: Kind, density: number, alpha: number, beta: number, n?: number): SoftBody {
    const body = new SoftBody(shape, { density })
    body.alpha = alpha
    body.beta = beta
    body.pressureTarget = 1
    this.world.add(body)
    this.skins.set(body, { kind, seed: this.rnd(), n })
    return body
  }

  private fixed(shape: Shape, kind: Kind): SoftBody {
    const body = new SoftBody(shape).pinAll()
    this.world.add(body)
    this.skins.set(body, { kind, seed: this.rnd() })
    return body
  }

  /** A row of coins following the road. */
  coinRow(x0: number, x1: number, n: number, lift = 1.5): void {
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? x0 : x0 + ((x1 - x0) * i) / (n - 1)
      this.coins.push({ x, y: this.surface(x) + lift, taken: false })
    }
  }

  /** Coins along the arc of a jump from x0 to x1, `peak` above the higher end. */
  coinArc(x0: number, x1: number, n: number, peak: number): void {
    const y0 = this.surface(x0) + 1.4, y1 = this.surface(x1) + 1.4
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1)
      this.coins.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t + peak * 4 * t * (1 - t), taken: false })
    }
  }

  /** A stack of soft crates standing on the road. Knocking one over counts as a smash. */
  stack(x: number, cols: number, rows: number, size = 0.95): void {
    const gap = 0.08
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = x + (c - (cols - 1) / 2) * (size + gap)
        const cy = this.h(x) + 0.08 + size / 2 + r * (size + gap) + Math.max(0, this.h(cx) - this.h(x))
        const body = this.add(box(cx, cy, size, size, 2, 2), 'crate', 0.35, 0.8, 0.3)
        this.crates.push({ body, x: cx, y: cy, done: false })
      }
    }
  }

  /** A kicker: a fixed wedge on the road, rising to the right. */
  ramp(x: number, length: number, height: number): void {
    const y = this.h(x) - 0.3, y1 = this.h(x + length) - 0.3
    this.fixed(cut([x, y, x + length, y1, x + length, y1 + 0.3 + height, x + length * 0.55, y + 0.3 + height * 0.42], 0.9), 'ramp')
  }

  /** A fixed hump. */
  bump(x: number, width: number, height: number): void {
    const pts: number[] = []
    const y = this.h(x) - 0.25
    pts.push(x - width / 2, y, x + width / 2, y)
    for (let k = 1; k < 8; k++) {
      const t = k / 8
      pts.push(x + width / 2 - width * t, y + 0.25 + Math.sin(Math.PI * t) * height)
    }
    this.fixed(cut(pts, 0.9), 'ramp')
  }

  /**
   * A plank bridge across a hole, slung between the two road ends.
   *
   * It hangs lower under the truck than its ropes alone would allow: a chain of
   * joints solved once a substep gives under a load twenty times its own
   * weight. Heavy, nearly rigid planks and no more than five of them keep the
   * dip to about one truck height on a span of twelve; a longer crossing wants
   * a pier in the middle.
   */
  bridge(x0: number, x1: number, planks: number, sag = 0.18): void {
    const y0 = this.h(x0 - 0.01), y1 = this.h(x1 + 0.01)
    const span = x1 - x0, gap = 0.12
    const w = (span - gap * (planks + 1)) / planks
    const posts = [this.fixed(regular(x0 - 0.1, y0 - 0.2, 0.16, 6), 'post'), this.fixed(regular(x1 + 0.1, y1 - 0.2, 0.16, 6), 'post')]
    for (const p of posts) p.layer = 0
    let prev: SoftBody | null = null
    const near = (b: SoftBody, x: number, y: number) => {
      let best = 0, bd = Infinity
      for (let i = 0; i < b.n; i++) { const d = (b.x[i * 2] - x) ** 2 + (b.x[i * 2 + 1] - y) ** 2; if (d < bd) { bd = d; best = i } }
      return best
    }
    for (let i = 0; i < planks; i++) {
      const cx = x0 + gap + w / 2 + i * (w + gap)
      const t = (i + 0.5) / planks
      const cy = y0 + (y1 - y0) * t - 0.2 - sag * 4 * t * (1 - t)
      const b = this.add(box(cx, cy, w, 0.36, Math.max(2, Math.round(w / 0.5)), 1), 'plank', 3, 0.9995, 0)
      b.group = 4
      const left = prev ?? posts[0]
      const lx = prev ? cx - w / 2 - gap : x0 - 0.1
      for (const dy of [-0.18, 0.18]) {
        this.world.addDistance(b, near(b, cx - w / 2, cy + dy), left, prev ? near(left, lx, cy + dy) : 0, { kind: DistanceKind.Max, compliance: 0.00004 })
      }
      if (i === planks - 1) {
        for (const dy of [-0.18, 0.18]) this.world.addDistance(b, near(b, cx + w / 2, cy + dy), posts[1], 0, { kind: DistanceKind.Max, compliance: 0.00004 })
      }
      prev = b
    }
  }

  /** A plank balanced on a fixed pivot. */
  seesaw(x: number, length: number): void {
    const y = this.h(x)
    const pivot = this.fixed(cut([x - 0.5, y - 0.2, x + 0.5, y - 0.2, x, y + 0.75], 0.6), 'post')
    const plank = this.add(box(x, y + 1.0, length, 0.34, Math.round(length / 0.55), 1), 'seesaw', 0.6, 0.92, 0.15)
    let mid = 0, bd = Infinity
    for (let i = 0; i < plank.n; i++) { const d = (plank.x[i * 2] - x) ** 2 + (plank.x[i * 2 + 1] - (y + 0.83)) ** 2; if (d < bd) { bd = d; mid = i } }
    let top = 0; bd = Infinity
    for (let i = 0; i < pivot.n; i++) { const d = (pivot.x[i * 2] - x) ** 2 + (pivot.x[i * 2 + 1] - (y + 0.75)) ** 2; if (d < bd) { bd = d; top = i } }
    this.world.addDistance(plank, mid, pivot, top)
  }

  /** A heavy ball that has to be shoved along or hopped. */
  boulder(x: number, radius = 0.9): void {
    this.add(disk(x, this.h(x) + radius + 0.08, radius, 16), 'boulder', 1.6, 0.85, 0.3)
  }

  /** Light barrels, lying in a row. */
  barrels(x: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const cx = x + i * 1.05
      const body = this.add(disk(cx, this.h(cx) + 0.5, 0.42, 12), 'barrel', 0.3, 0.7, 0.4)
      this.crates.push({ body, x: cx, y: this.h(cx) + 0.5, done: false })
    }
  }

  fuelCan(x: number): void {
    this.coins.push({ x, y: this.h(x) + 1.5, taken: false, fuel: true })
  }

  private load(n: number): void {
    // melons in the bed: a bottom row of three, then two on top
    const r = 0.3, gap = 0.07
    const c = { x: 0, y: 0 }
    const slots: [number, number][] = []
    const row0 = (BED_FLOOR.x0 + BED_FLOOR.x1) / 2 - (2 * r + gap)
    for (let i = 0; i < 3; i++) slots.push([row0 + i * (2 * r + gap), BED_FLOOR.y + gap + r])
    for (let i = 0; i < 2; i++) slots.push([row0 + r + gap / 2 + i * (2 * r + gap), BED_FLOOR.y + gap + r + 2 * r * 0.88 + gap])
    for (let i = 0; i < Math.min(n, slots.length); i++) {
      this.car.toWorld(slots[i][0], slots[i][1], c)
      const m = this.add(disk(c.x, c.y, r, 12), 'melon', 0.45, 0.55, 0.6, i)
      this.cargo.push(m)
    }
  }

  // ----------------------------------------------------------------- endless

  /** Lay road ahead of the truck, a piece at a time, rougher the further it goes. */
  private extend(ahead: number): void {
    const carX = this.car ? this.carX() : this.startX
    while (this.genX < carX + ahead) {
      const r = this.rnd
      if (this.genX === 0) {
        this.genH = 8
        this.control.push([-12, 8, 16, 8])
        this.slabs(-12, 16)
        this.genX = 16
        this.fuelGap = 100
        this.nextFuel = 150
        continue
      }
      const km = this.genX / 100
      const rough = Math.min(1, 0.25 + km * 0.09)
      const pts = [this.genX, this.genH]
      let x = this.genX
      const end = this.genX + 60
      const features: (() => void)[] = []
      while (x < end) {
        const w = 5 + r() * 9 * (1.2 - rough * 0.5)
        let dh = (r() * 2 - 1) * (1.2 + rough * 4.2)
        if (this.genH + dh < 5) dh = Math.abs(dh)
        if (this.genH + dh > 26) dh = -Math.abs(dh)
        x = Math.min(end, x + w)
        this.genH += dh
        pts.push(x, this.genH)
      }
      const p = this.control[this.control.length - 1]
      p.push(...pts.slice(2))
      this.slabs(this.genX, end)
      // things on this piece
      const pick = r()
      const at = this.genX + 12 + r() * 30
      if (this.chunk > 0) {
        if (pick < 0.3) this.stack(at, 2 + Math.floor(r() * 2), 2 + Math.floor(r() * 2 + rough))
        else if (pick < 0.5) this.ramp(at, 4.5, 1.2 + rough * 1.2)
        else if (pick < 0.65) this.barrels(at, 3 + Math.floor(r() * 3))
        else if (pick < 0.75 && rough > 0.4) this.boulder(at, 0.8)
        else if (pick < 0.85) this.bump(at, 3, 0.5 + rough * 0.5)
      }
      for (const f of features) f()
      const cx = this.genX + 6 + r() * 20
      if (r() < 0.8) this.coinRow(cx, cx + 9, 5, 1.5)
      if (r() < 0.45) { const ax = this.genX + 34 + r() * 14; this.coinArc(ax, ax + 8, 5, 2.5) }
      while (this.nextFuel < end) {
        if (this.nextFuel >= this.genX) this.fuelCan(this.nextFuel)
        this.fuelGap = Math.min(250, this.fuelGap * 1.06)
        this.nextFuel += this.fuelGap
      }
      this.genX = end
      this.chunk++
    }
    // forget what is far behind
    if (this.car) {
      const cut = carX - 90
      for (const b of [...this.world.bodies]) {
        if (b.maxX < cut && !this.car.bodies.includes(b)) {
          this.world.remove(b)
          this.skins.delete(b)
          this.asleep.delete(b)
        }
      }
      for (let i = this.crates.length - 1; i >= 0; i--) if (this.crates[i].x < cut) this.crates.splice(i, 1)
      for (let i = this.coins.length - 1; i >= 0; i--) if (this.coins[i].x < cut) this.coins.splice(i, 1)
      for (let i = this.cargo.length - 1; i >= 0; i--) if (!this.world.bodies.includes(this.cargo[i])) this.cargo.splice(i, 1)
      const line = this.runs[0]
      let drop = 0
      while (drop + 2 < line.length && line[drop + 2] < cut) drop += 2
      if (drop > 400) line.splice(0, drop)
      this.world.bounds.minX = Math.max(this.world.bounds.minX, cut - 20)
    }
  }

  // ------------------------------------------------------------------ running

  private c = { x: 0, y: 0 }
  private v = { x: 0, y: 0 }

  carX(): number { this.car.centre(this.c); return this.c.x }

  /** Things far from the truck stand pinned; they are let go as it comes near. */
  private nap(first: boolean): void {
    const x = first ? this.startX : this.carX()
    if (first) {
      for (const [b, s] of this.skins) {
        if (b.isStatic || s.kind === 'chassis' || s.kind === 'wheel' || s.kind === 'melon') continue
        if (b.minX - x > WAKE) { this.asleep.set(b, 1); b.pinAll() }
      }
      return
    }
    for (const b of this.asleep.keys()) {
      if (b.minX - x < WAKE) {
        for (let i = 0; i < b.n; i++) b.setPinned(i, false)
        this.asleep.delete(b)
      }
    }
  }

  private fail(why: string): void {
    if (this.state !== 'running' && this.state !== 'ready') return
    this.state = 'failed'
    this.failReason = why
    this.events.push({ kind: 'failed', why })
  }

  update(input: CarInput, dt: number): void {
    const car = this.car
    const live = this.state === 'running' || this.state === 'ready'
    if (this.state === 'ready' && (input.gas !== 0 || input.hop || input.tilt !== 0)) this.state = 'running'
    const hasFuel = live && (!this.spec.endless || this.fuel > 0)
    const drive: CarInput = live ? input : { gas: 0, tilt: 0, hop: false }
    if (this.state === 'won') { car.velocity(this.v); drive.gas = this.v.x > 1 ? -1 : 0 }

    car.velocity(this.v)
    const vyBefore = this.v.y
    if (car.update(drive, dt, hasFuel || this.state === 'won')) {
      this.events.push({ kind: 'hop' })
      // the load goes up with the truck, or every hop would leave it behind
      for (const body of this.cargo) {
        if (this.lost.has(body) || this.offBed.has(body)) continue
        for (let i = 0; i < body.n; i++) { body.v[i * 2] += car.kick.x; body.v[i * 2 + 1] += car.kick.y }
      }
    }
    if (this.frame % 6 === 0) {
      if (this.asleep.size) this.nap(false)
      if (this.spec.endless) this.extend(110)
    }
    this.frame++
    this.world.step(dt)

    car.centre(this.c)
    car.velocity(this.v)
    const x = this.c.x, y = this.c.y
    const speed = Math.hypot(this.v.x, this.v.y)

    // landing and air
    if (!car.grounded) { this.fallSpeed = Math.min(this.fallSpeed, vyBefore); this.airAtLanding = car.airTime }
    if (car.grounded && !this.wasGrounded) {
      if (this.airAtLanding > 0.25) this.events.push({ kind: 'land', hard: -this.fallSpeed, air: this.airAtLanding })
      if (live && this.airAtLanding > this.longestAir) this.longestAir = this.airAtLanding
      this.fallSpeed = 0
      this.lastFlips = 0
    }
    this.wasGrounded = car.grounded
    if (!car.grounded && live) {
      const whole = Math.floor(Math.abs(car.spun) + 0.12)
      if (whole > this.lastFlips) {
        this.lastFlips = whole
        this.flips++
        this.events.push({ kind: 'flip', n: whole })
      }
    }
    if (!live) return

    if (this.state === 'running') this.time += dt
    this.distance = Math.max(this.distance, x - this.startX)

    // coins and fuel
    const a = { x: 0, y: 0 }
    car.toWorld(0, 0.8, a)
    for (const coin of this.coins) {
      if (coin.taken || Math.abs(coin.x - x) > 4) continue
      if ((coin.x - a.x) ** 2 + (coin.y - a.y) ** 2 < 2.1 * 2.1 * 0.6 || (coin.x - x) ** 2 + (coin.y - y) ** 2 < 1.7 * 1.7) {
        coin.taken = true
        if (coin.fuel) { this.fuel = 1; this.events.push({ kind: 'fuel' }) }
        else { this.coinsTaken++; this.events.push({ kind: 'coin', x: coin.x, y: coin.y }) }
      }
    }

    // cargo: aboard means inside the bed, seen from the truck
    let aboard = 0
    const l = { x: 0, y: 0 }, m = { x: 0, y: 0 }
    for (const body of this.cargo) {
      if (this.lost.has(body)) continue
      body.centreOfMass(m)
      car.toLocal(m.x, m.y, l)
      const inside = l.x > BED.x0 && l.x < BED.x1 && l.y > BED.y0 && l.y < BED.y1
      if (inside) {
        this.offBed.delete(body)
        aboard++
        // A little grip between the load and the bed: each melon is eased toward
        // the truck's own motion. Enough to ride out a clean landing, far too
        // little to hold anything through a tumble.
        if (l.y < BED.y0 + 1.5) {
          const k = Stage.BED_GRIP
          for (let i = 0; i < body.n; i++) {
            body.v[i * 2] += (this.v.x - body.v[i * 2]) * k
            body.v[i * 2 + 1] += (this.v.y - body.v[i * 2 + 1]) * k
          }
        }
        continue
      }
      const t = (this.offBed.get(body) ?? 0) + dt
      this.offBed.set(body, t)
      if (t > 0.7 || Math.abs(m.x - x) > 6) {
        this.lost.add(body)
        this.events.push({ kind: 'lost', left: this.cargo.length - this.lost.size })
      } else aboard++
    }
    this.aboard = aboard

    // crates knocked about
    for (const k of this.crates) {
      if (k.done || Math.abs(k.x - x) > 14) continue
      k.body.centreOfMass(m)
      if ((m.x - k.x) ** 2 + (m.y - k.y) ** 2 > 0.8 * 0.8) {
        k.done = true
        this.smashed++
        this.events.push({ kind: 'smash' })
      }
    }

    // endings
    if (this.spec.endless && this.state === 'running') {
      this.fuel = Math.max(0, this.fuel - dt / Stage.TANK)
      if (this.fuel === 0 && speed < 0.6) { this.stalled += dt; if (this.stalled > 1.2) this.fail('Out of fuel') } else this.stalled = 0
    }
    if (y < PIT && !this.onRoad(x)) this.fail('Down the hole')
    const over = Math.cos(car.angle()) < -0.2
    if (over && speed < 2.2 && car.airTime < 0.1 || (over && speed < 1.2)) {
      this.tipped += dt
      if (this.tipped > 1.6) this.fail('Wheels up')
    } else this.tipped = 0
    if (x >= this.finishX && this.state === 'running') {
      this.state = 'won'
      this.events.push({ kind: 'won' })
    }
  }

  // ------------------------------------------------------------------- tasks

  taskDone(t: Task): boolean {
    switch (t.kind) {
      case 'finish': return this.state === 'won'
      case 'time': return this.state === 'won' && this.time <= t.under
      case 'cargo': return this.state === 'won' && this.aboard >= t.keep
      case 'coins': return this.coinsTaken >= t.n
      case 'air': return this.longestAir >= t.seconds
      case 'flips': return this.flips >= t.n
      case 'smash': return this.smashed >= t.n
      case 'distance': return this.distance >= t.metres
    }
  }

  /** How far along a task is, for the heads-up display: text like "3/5". */
  taskProgress(t: Task): string {
    switch (t.kind) {
      case 'finish': return ''
      case 'time': return this.state === 'won' ? `${this.time.toFixed(1)}s` : `${Math.max(0, t.under - this.time).toFixed(0)}s left`
      case 'cargo': return `${this.aboard}/${t.keep}`
      case 'coins': return `${Math.min(this.coinsTaken, t.n)}/${t.n}`
      case 'air': return `${this.longestAir.toFixed(1)}s`
      case 'flips': return `${Math.min(this.flips, t.n)}/${t.n}`
      case 'smash': return `${Math.min(this.smashed, t.n)}/${t.n}`
      case 'distance': return this.distance >= t.metres ? '' : `${Math.max(0, Math.ceil(t.metres - this.distance))} to go`
    }
  }

  static taskText(t: Task): string {
    switch (t.kind) {
      case 'finish': return 'Reach the flag'
      case 'time': return `Finish in ${t.under} seconds`
      case 'cargo': return t.keep === 1 ? 'Arrive with a melon' : `Arrive with ${t.keep} melons`
      case 'coins': return `Collect ${t.n} coins`
      case 'air': return `Stay airborne for ${t.seconds} s`
      case 'flips': return t.n === 1 ? 'Land a flip' : `Do ${t.n} flips`
      case 'smash': return `Knock over ${t.n} things`
      case 'distance': return `Drive ${t.metres} m`
    }
  }

  /** The same, short enough for the heads-up display. */
  static taskShort(t: Task): string {
    switch (t.kind) {
      case 'finish': return 'Flag'
      case 'time': return `Under ${t.under} s`
      case 'cargo': return `Keep ${t.keep}`
      case 'coins': return `${t.n} coins`
      case 'air': return `Air ${t.seconds} s`
      case 'flips': return t.n === 1 ? 'Flip' : `${t.n} flips`
      case 'smash': return `Smash ${t.n}`
      case 'distance': return `${t.metres} m`
    }
  }

  stars(): number {
    return this.spec.tasks.filter(t => this.taskDone(t)).length
  }
}
