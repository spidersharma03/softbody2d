import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { DistanceKind } from '../core/constraints/DistanceSet'
import { blob, box, disk, pebble, type Shape } from '../geom/shapes'
import { earClip } from '../geom/triangulate'
import { Water } from '../game/Water'
import { Bunny, BUNNY, ellipse, type Abilities, type BunnyInput } from './Bunny'

export const VIEW_W = 21.6
export const VIEW_H = 13.5
/** A body on no layer collides with nothing: scenery you walk in front of. */
export const GHOST = 0

export type Kind =
  | 'ledge' | 'cracked' | 'rock' | 'log' | 'plank' | 'hay' | 'pumpkin'
  | 'trunk' | 'canopy' | 'apple' | 'bush' | 'grass' | 'flower' | 'reed' | 'frond'
  | 'cap' | 'stem' | 'puff' | 'pad' | 'frog' | 'turtle' | 'kit' | 'peg' | 'wheel'
export interface Skin { kind: Kind; color: string; seed: number }

export interface Pickup { x: number; y: number; got: boolean; kind: 'carrot' | 'gold' | 'berry'; born: number; hidden: boolean }
export interface Rope { a: SoftBody; ia: number; b: SoftBody; ib: number; index: number; alive: boolean; kind: 'rope' | 'link' | 'spring' }
export interface Fruit { body: SoftBody; rope: Rope; loose: number }
export interface Tree { trunk: SoftBody; canopy: SoftBody; fruits: Fruit[]; shake: number; x: number }
export interface Plant { body: SoftBody; kind: Kind; cool: number; berries: number; x: number; y: number }
export interface Cap { body: SoftBody; power: number; kick: number; x: number; y: number; r: number }
export interface Puff { body: SoftBody; rope: Rope; free: boolean; x: number; y: number }
export interface Sign { x: number; y: number; text: string; reached: boolean }
export interface Wind { x0: number; y0: number; x1: number; y1: number; ax: number; ay: number }
export interface Spout { x: number; y: number; vx: number; vy: number; rate: number; acc: number; keep?: Rect; count: number; low?: boolean }
export interface Rect { x0: number; y0: number; x1: number; y1: number }
interface Critter { body: SoftBody; kind: 'frog' | 'turtle' | 'kit'; x0: number; x1: number; dir: number; timer: number }

export type RegionEvent =
  | 'jump' | 'superjump' | 'land' | 'step' | 'carrot' | 'gold' | 'fruit' | 'berry' | 'splash' | 'boing'
  | 'rustle' | 'shake' | 'wish' | 'thump' | 'smash' | 'sign' | 'home' | 'glide' | 'locked'

export interface RegionSpec {
  name: string
  blurb: string
  width: number
  height: number
  /** carrots the burrow at the far end asks for */
  need: number
  /** what going through that burrow teaches */
  reward?: keyof Abilities
  /** which sky to paint */
  mood: number
  build(r: Region): void
}

/** Everything a region remembers when it is rebuilt at a signpost. */
export interface Progress { got: Set<number>; fruit: number; sign: number }

const com = { x: 0, y: 0 }
const vel = { x: 0, y: 0 }
const napAt = { x: 0, y: 0 }

/**
 * One stretch of the world, running.
 *
 * Everything in it is a soft body in one `World`: the ground is a row of fixed
 * polygons, a tree is a pinned trunk with a canopy linked to it, a bridge is
 * planks on short ropes, the river is the particle water from the first game.
 * Things the bunny walks in FRONT of — trunks, grass, reeds — are on no
 * collision layer; they are still simulated, and the bunny stirs them by
 * handing them some of its velocity as it passes.
 *
 * The region never writes a position. It edits velocities and joint lengths
 * between steps and lets the world do the rest.
 */
export class Region {
  readonly world = new World()
  readonly bunny: Bunny
  readonly skins = new Map<SoftBody, Skin>()
  /** the ground line, as x, height pairs */
  readonly profile: number[] = []
  readonly ledges: SoftBody[] = []
  readonly pickups: Pickup[] = []
  readonly ropes: Rope[] = []
  readonly trees: Tree[] = []
  readonly plants: Plant[] = []
  readonly caps: Cap[] = []
  readonly puffs: Puff[] = []
  readonly signs: Sign[] = []
  readonly winds: Wind[] = []
  readonly spouts: Spout[] = []
  readonly drains: Rect[] = []
  readonly critters: Critter[] = []
  readonly seesaws: { x: number; y: number }[] = []
  /** things that just happened somewhere, for the renderer: x, y, kind */
  readonly sparks: { x: number; y: number; kind: 'leaf' | 'smash' | 'splash' | 'dust' | 'pop' | 'seed' | 'thump' | 'carrot' | 'gold' }[] = []
  /** discoveries made this frame */
  readonly found: string[] = []
  water: Water | null = null
  exit = { x: 0, y: 0, open: false }
  start: [number, number] = [3, 5]

  private rects = new Set<SoftBody>()
  private buoys = new Map<SoftBody, number>()
  private cracked: SoftBody[] = []
  private loose: SoftBody[] = []
  private seed = 1
  private nextGroup = 100
  private wet = 0
  private exitHold = 0
  private lockedCool = 0
  private glideTime = 0
  /** bodies put to sleep for being far from Hazel, with the pins they had before */
  private asleep = new Map<SoftBody, Uint8Array>()
  private napTick = 0

  time = 0
  /** carrots' worth collected here, ever */
  carrots = 0
  gold = 0
  /** everything there is to find */
  total = 0
  totalGold = 0
  fruitGot = 0
  done = false
  /** index of the last signpost reached */
  sign = -1

  constructor(readonly spec: RegionSpec, abilities: Abilities, progress?: Progress) {
    const w = this.world
    w.bounds = { minX: 0, maxX: spec.width, minY: 0, maxY: spec.height }
    const p = w.params
    p.gravity = 24
    p.friction = 0.7
    p.wallFriction = 0.04
    p.restitution = 0.05
    p.damping = 0.12
    p.alpha = 0.85
    p.beta = 0.3
    p.pressure = 1
    spec.build(this)
    for (const c of this.pickups) if (!c.hidden) { if (c.kind === 'gold') this.totalGold++; else this.total++ }
    for (const t of this.trees) this.total += t.fruits.length * 2
    for (const pl of this.plants) this.total += pl.berries
    this.total += this.puffs.length

    if (this.water) {
      for (const b of w.bodies) if (b.layer === GHOST && this.skins.get(b)?.kind !== 'wheel') this.water.ignore.add(b)
    }
    let at = this.start
    if (progress) {
      for (const i of progress.got) {
        const c = this.pickups[i]
        if (!c) continue
        c.got = true
        if (c.kind === 'gold') this.gold++; else this.carrots++
      }
      this.carrots += progress.fruit
      this.fruitGot = progress.fruit
      this.sign = progress.sign
      const s = this.signs[progress.sign]
      if (s) { at = [s.x, s.y]; for (let i = 0; i <= progress.sign; i++) this.signs[i].reached = true }
    }
    this.bunny = new Bunny(w, at[0], at[1] + BUNNY.leg + 0.2)
    Object.assign(this.bunny.abilities, abilities)
  }

  progress(): Progress {
    const got = new Set<number>()
    this.pickups.forEach((c, i) => { if (c.got && !c.hidden) got.add(i) })
    let extra = this.carrots
    for (const i of got) if (this.pickups[i].kind !== 'gold') extra--
    return { got, fruit: extra, sign: this.sign }
  }

  // ------------------------------------------------------------------ building

  private rnd(): number {
    // small deterministic generator: the same region is the same every time
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0
    return this.seed / 4294967296
  }

  private add(shape: Shape, kind: Kind, color: string, density: number, alpha: number, beta: number, layer = 1, cluster = 0): SoftBody {
    const body = new SoftBody(shape, { density, clusterFraction: cluster })
    body.alpha = alpha
    body.beta = beta
    body.layer = layer
    this.world.add(body)
    this.skins.set(body, { kind, color, seed: this.rnd() })
    return body
  }

  private polygon(pts: number[]): Shape {
    // subdivide long edges so nothing can straddle one unnoticed
    const points: number[] = []
    const n = pts.length / 2
    for (let i = 0; i < n; i++) {
      const ax = pts[i * 2], ay = pts[i * 2 + 1], bx = pts[((i + 1) % n) * 2], by = pts[((i + 1) % n) * 2 + 1]
      const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 1.4))
      for (let k = 0; k < parts; k++) points.push(ax + ((bx - ax) * k) / parts, ay + ((by - ay) * k) / parts)
    }
    const outline = Array.from({ length: points.length / 2 }, (_, i) => i)
    return { points, outline, tris: earClip(points, outline) }
  }

  /** The ground line: x, height pairs, left to right. A repeated x is a cliff. */
  ground(...pts: number[]): void {
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const x0 = pts[i], h0 = pts[i + 1], x1 = pts[i + 2], h1 = pts[i + 3]
      if (x1 - x0 < 1e-6) continue
      const parts = Math.ceil((x1 - x0) / 5)
      for (let k = 0; k < parts; k++) {
        const a = x0 + ((x1 - x0) * k) / parts, b = x0 + ((x1 - x0) * (k + 1)) / parts
        const ha = h0 + ((h1 - h0) * k) / parts, hb = h0 + ((h1 - h0) * (k + 1)) / parts
        const body = new SoftBody(this.polygon([a, 0, b, 0, b, hb, a, ha])).pinAll()
        this.world.add(body)
        if (Math.abs(ha - hb) < 1e-9) this.rects.add(body)
      }
    }
    this.profile.push(...pts)
  }

  /** Height of the ground line at x. */
  h(x: number): number {
    const p = this.profile
    for (let i = 0; i + 3 < p.length; i += 2) {
      if (x >= p[i] && x <= p[i + 2] && p[i + 2] > p[i]) {
        return p[i + 1] + ((p[i + 3] - p[i + 1]) * (x - p[i])) / (p[i + 2] - p[i])
      }
    }
    return p.length ? p[p.length - 1] : 0
  }

  /** A fixed block: a ledge, a stepping stone. */
  ledge(x0: number, y0: number, x1: number, y1: number, kind: 'ledge' | 'cracked' = 'ledge'): SoftBody {
    const w = x1 - x0, hh = y1 - y0
    const body = new SoftBody(box((x0 + x1) / 2, (y0 + y1) / 2, w, hh, Math.max(1, Math.ceil(w / 1.4)), Math.max(1, Math.ceil(hh / 1.4)))).pinAll()
    this.world.add(body)
    this.skins.set(body, { kind, color: kind === 'cracked' ? '#b9a48a' : '#8a7a6a', seed: this.rnd() })
    this.ledges.push(body)
    this.rects.add(body)
    if (kind === 'cracked') this.cracked.push(body)
    return body
  }

  /** A block that a thump breaks. */
  crackedBlock(x0: number, y0: number, x1: number, y1: number): SoftBody {
    return this.ledge(x0, y0, x1, y1, 'cracked')
  }

  /** A boulder. Small ones can be shoved about. */
  rock(x: number, y: number, r: number, fixed = false): SoftBody {
    const body = this.add(pebble(x, y, r, 12, 0.2, 0.84, this.rnd() * 6), 'rock', '#9a938c', 1.6, 0.97, 0.05)
    if (fixed) body.pinAll()
    return body
  }

  log(x: number, y: number, w: number, hh = 0.62): SoftBody {
    return this.add(box(x, y, w, hh, Math.max(3, Math.round(w / 0.7)), 1), 'log', '#a9744a', 0.3, 0.95, 0.1)
  }

  /** A bale of hay: light, squashy, tall enough to stand on. */
  hay(x: number, y: number, w = 1.6, hh = 1.4): SoftBody {
    return this.add(box(x, y, w, hh, 3, 3), 'hay', '#e8c860', 0.22, 0.75, 0.4)
  }

  pumpkin(x: number, y: number, r = 0.6): SoftBody {
    return this.add(disk(x, y, r, 14), 'pumpkin', '#f08a3c', 0.3, 0.55, 0.8)
  }

  private join(kind: Rope['kind'], a: SoftBody, ia: number, b: SoftBody, ib: number, rest?: number, compliance = 0): Rope {
    const index = this.world.addDistance(a, ia, b, ib, { rest, compliance, kind: kind === 'rope' ? DistanceKind.Max : DistanceKind.Equality })
    const r: Rope = { a, ia, b, ib, index, alive: true, kind }
    this.ropes.push(r)
    return r
  }

  nearest(body: SoftBody, x: number, y: number): number {
    let best = 0, bestD = Infinity
    for (let i = 0; i < body.n; i++) {
      const d = (body.x[i * 2] - x) ** 2 + (body.x[i * 2 + 1] - y) ** 2
      if (d < bestD) { bestD = d; best = i }
    }
    return best
  }

  private peg(x: number, y: number): SoftBody {
    const body = new SoftBody(box(x, y, 0.2, 0.2, 1, 1)).pinAll()
    body.layer = GHOST
    this.world.add(body)
    this.skins.set(body, { kind: 'peg', color: '#6b5a4a', seed: 0 })
    return body
  }

  /** A rope bridge from (x0, y) to (x1, y): planks hinged end to end, with a little slack. */
  bridge(x0: number, x1: number, y: number, sag = 0.5): void {
    // stand clear of the banks at each end: built touching them, the planks would not be a clean start
    x0 += 0.06
    x1 -= 0.06
    const span = x1 - x0
    const n = Math.max(3, Math.round(span / 0.95))
    const gap = 0.07
    const w = (span - gap * (n - 1)) / n
    const g = this.nextGroup++
    const slack = (8 * sag * sag) / (3 * span) / (n - 1)
    const planks: SoftBody[] = []
    for (let i = 0; i < n; i++) {
      const cx = x0 + w / 2 + i * (w + gap)
      // box(…, 2, 1): 0 LB, 1 MB, 2 RB, 3 RT, 4 MT, 5 LT
      const pl = this.add(box(cx, y - 0.12, w, 0.24, 2, 1), 'plank', '#c98a4b', 0.7, 0.97, 0.05)
      pl.group = g
      if (i === 0) pl.setPinned(5, true)
      if (i === n - 1) pl.setPinned(3, true)
      if (i > 0) this.join('rope', planks[i - 1], 3, pl, 5, gap + slack)
      planks.push(pl)
    }
    // A chain of short ropes solved one link at a time stretches like elastic
    // under a load. So every plank is also roped straight to both ends, at the
    // length of chain between them: the bridge can sag, but not grow.
    const first = planks[0], last = planks[n - 1]
    for (let i = 1; i < n - 1; i++) {
      const pl = planks[i]
      const lx = x0 + i * (w + gap), rx = lx + w
      const a = this.world.addDistance(pl, 5, first, 5, { rest: (lx - x0) + slack * i, kind: DistanceKind.Max })
      const b = this.world.addDistance(pl, 3, last, 3, { rest: (x1 - rx) + slack * (n - 1 - i), kind: DistanceKind.Max })
      void a; void b
    }
  }

  /** A plank balanced on a stone. */
  seesaw(x: number, w = 5): SoftBody {
    const y = this.h(x) + 0.75
    const pl = this.add(box(x, y, w, 0.3, 6, 1), 'plank', '#c98a4b', 0.6, 0.97, 0.05)
    pl.setPinned(3, true) // the middle of the underside
    this.seesaws.push({ x, y: y - 0.15 })
    return pl
  }

  /** A seat on two ropes. */
  swing(x: number, top: number, len: number, w = 2.4): SoftBody {
    const pl = this.add(box(x, top - len, w, 0.26, 2, 1), 'plank', '#c98a4b', 0.6, 0.97, 0.05)
    for (const s of [-1, 1]) {
      const peg = this.peg(x + s * w * 0.5, top)
      this.join('link', pl, s < 0 ? 5 : 3, peg, 0)
    }
    return pl
  }

  /** A tree: a trunk rooted in the ground and a canopy on top, with fruit to shake down. */
  tree(x: number, hgt = 3.6, r = 1.8, fruits = 3, color = '#6fbf5a'): Tree {
    const y0 = this.h(x)
    const g = this.nextGroup++
    const trunk = this.add(box(x, y0 + hgt / 2 - 0.1, 0.5, hgt + 0.2, 1, 4), 'trunk', '#8a6248', 1, 0.92, 0.35, GHOST)
    // rooted most of the way up: only the top of it sways, or the canopy would pull the whole tree over
    for (let i = 0; i < trunk.n; i++) if (trunk.x[i * 2 + 1] < y0 + hgt * 0.6) trunk.setPinned(i, true)
    const cy = y0 + hgt + r * 0.5
    const canopy = this.add(blob(x, cy, r, 20, 0.13, this.rnd() * 6), 'canopy', color, 0.16, 0.5, 0.75)
    canopy.group = g
    const top = y0 + hgt + 0.1
    for (const s of [-1, 1]) {
      this.join('link', canopy, this.nearest(canopy, x + s * 0.3, top), trunk, this.nearest(trunk, x + s * 0.25, top))
      // a branch out to each side, springy: this is what lets it sway and come back
      this.join('spring', canopy, this.nearest(canopy, x + s * r, cy), trunk, this.nearest(trunk, x + s * 0.25, y0 + hgt * 0.75), undefined, 0.0015)
    }
    const tree: Tree = { trunk, canopy, fruits: [], shake: 0, x }
    for (let k = 0; k < fruits; k++) {
      const fx = x + (fruits === 1 ? 0 : -r * 0.6 + (k / (fruits - 1)) * r * 1.2)
      const ia = this.nearest(canopy, fx, cy - r)
      const ay = canopy.x[ia * 2 + 1]
      const apple = this.add(disk(canopy.x[ia * 2], ay - 0.5, 0.24, 8), 'apple', '#e84a4a', 0.5, 0.9, 0.2)
      apple.group = g
      tree.fruits.push({ body: apple, rope: this.join('rope', apple, this.nearest(apple, fx, ay), canopy, ia), loose: -1 })
    }
    this.trees.push(tree)
    return tree
  }

  private plant(shape: Shape, kind: Kind, color: string, x: number, y: number, pinAbove = false, berries = 0, root = 0.02): Plant {
    const body = this.add(shape, kind, color, 0.4, 0.5, 0.9, GHOST)
    // a stalk holds itself up; only what hangs feels its weight
    if (!pinAbove) body.gravityScale = 0
    for (let i = 0; i < body.n; i++) {
      const py = body.x[i * 2 + 1]
      if (pinAbove ? py > y - 0.02 : py < y + root) body.setPinned(i, true)
    }
    const pl: Plant = { body, kind, cool: 0, berries, x, y }
    this.plants.push(pl)
    return pl
  }

  /** Blades of grass from x0 to x1. */
  grass(x0: number, x1: number, every = 0.9): void {
    for (let x = x0; x <= x1; x += every * (0.7 + this.rnd() * 0.6)) {
      const hh = 0.45 + this.rnd() * 0.35
      const y = this.h(x)
      this.plant(box(x, y + hh / 2, 0.16, hh, 1, 2), 'grass', '#7ccf5f', x, y)
    }
  }

  flower(x: number, hh = 1, color = '#ff8fb3'): void {
    const y = this.h(x)
    this.plant(box(x, y + hh / 2, 0.12, hh, 1, 3), 'flower', color, x, y, false, 0, hh * 0.4)
  }

  reed(x: number, y: number, hh = 1.8): void {
    this.plant(box(x, y + hh / 2, 0.12, hh, 1, 4), 'reed', '#5f9e4a', x, y, false, 0, hh * 0.3)
  }

  /** A trailing frond, hung from (x, y) — a willow's, or a vine. */
  frond(x: number, y: number, len = 2): void {
    this.plant(box(x, y - len / 2, 0.14, len, 1, 4), 'frond', '#8fcf6a', x, y, true)
  }

  /** A bush. Run through it and the berries come out. */
  bush(x: number, r = 0.95, berries = 3, color = '#4fa35a'): void {
    const y = this.h(x)
    this.plant(blob(x, y + r * 0.72, r, 14, 0.12, this.rnd() * 6), 'bush', color, x, y - r * 0.05 + 0.25, false, berries)
  }

  /** A mushroom with a springy cap. */
  mushroom(x: number, r = 0.85, power = 17, yBase?: number): Cap {
    const y0 = (yBase ?? this.h(x)) + 0.42
    const pts: number[] = []
    for (let i = 0; i <= 4; i++) pts.push(x - r + (2 * r * i) / 4, y0)
    for (let k = 1; k <= 8; k++) {
      const a = (Math.PI * k) / 9
      pts.push(x + Math.cos(a) * r, y0 + Math.sin(a) * r * 0.72)
    }
    const outline = Array.from({ length: pts.length / 2 }, (_, i) => i)
    const body = this.add({ points: pts, outline, tris: earClip(pts, outline) }, 'cap', power > 18 ? '#8a6ad8' : '#e8584a', 0.6, 0.55, 0.7)
    for (const i of [1, 2, 3]) body.setPinned(i, true)
    const cap: Cap = { body, power, kick: 0, x, y: y0, r }
    this.caps.push(cap)
    return cap
  }

  /** A dandelion clock. Brush it and the seed head sails off. */
  dandelion(x: number): void {
    const y = this.h(x)
    const hh = 1.25
    const stem = this.plant(box(x, y + hh / 2, 0.1, hh, 1, 3), 'stem', '#7ab85a', x, y, false, 0, hh * 0.4)
    const puff = this.add(disk(x, y + hh + 0.34, 0.32, 8), 'puff', '#fffdf2', 0.1, 0.6, 0.6, GHOST)
    puff.gravityScale = 0.15
    const rope = this.join('link', puff, this.nearest(puff, x, y + hh), stem.body, this.nearest(stem.body, x, y + hh))
    this.puffs.push({ body: puff, rope, free: false, x, y: y + hh + 0.34 })
  }

  private liquid(): Water {
    this.water ??= new Water(this.spec.width, this.spec.height, 1500)
    return this.water
  }

  pool(x0: number, y0: number, x1: number, y1: number): void {
    this.liquid().fill(x0, y0, x1, y1)
  }

  /** A spring that never runs dry. */
  spout(x: number, y: number, vx: number, vy: number, rate: number): void {
    this.liquid()
    this.spouts.push({ x, y, vx, vy, rate, acc: 0, count: 0 })
  }

  /**
   * A pond that looks after itself: whatever splashes out onto the banks soaks
   * away, and a spring in the bed makes up the loss.
   */
  pond(x0: number, y0: number, x1: number, y1: number, bank: number): void {
    const w = this.liquid()
    const before = w.n
    w.fill(x0, y0, x1, y1)
    this.spouts.push({ x: (x0 + x1) / 2, y: y0 + 0.3, vx: 0, vy: 0.5, rate: 12, acc: 0, keep: { x0: x0 - 1, y0: y0 - 1, x1: x1 + 1, y1: bank + 0.2 }, count: w.n - before })
    this.drains.push({ x0: x0 - 14, y0: bank + 0.02, x1: x0 - 1.3, y1: bank + 1.4 }, { x0: x1 + 1.3, y0: bank + 0.02, x1: x1 + 14, y1: bank + 1.4 })
  }

  /** Water that reaches this rectangle is gone: a weir, when put at the height a pond should stay. */
  drain(x0: number, y0: number, x1: number, y1: number): void {
    this.liquid()
    this.drains.push({ x0, y0, x1, y1 })
  }

  /** A lily pad, moored to the bed below it. Rides higher than its size would let it. */
  lilypad(x: number, y: number, w = 2.2, bed?: number): SoftBody {
    const pad = this.add(ellipse(x, y, w / 2, 0.16, 12), 'pad', '#58b368', 0.3, 0.9, 0.2)
    this.buoys.set(pad, 34)
    if (bed !== undefined) {
      const peg = this.peg(x, bed + 0.1)
      this.join('rope', pad, 0, peg, 0, y - bed + 0.25)
    }
    return pad
  }

  /** Moor a floating thing to a point on the bed. */
  moor(body: SoftBody, x: number, y: number, slack = 0.4): void {
    const peg = this.peg(x, y)
    body.centreOfMass(com)
    const i = this.nearest(body, com.x, com.y - 1)
    this.join('rope', body, i, peg, 0, Math.hypot(body.x[i * 2] - x, body.x[i * 2 + 1] - y) + slack)
  }

  /** A wheel in the stream. Only the water turns it. */
  waterwheel(x: number, y: number, r = 1.5, blades = 6): SoftBody {
    const points: number[] = [x, y]
    const outline: number[] = []
    const half = Math.PI / blades
    for (let k = 0; k < blades; k++) {
      const a = (k / blades) * Math.PI * 2
      for (const [da, rr] of [[-0.13, r], [0.13, r], [half, r * 0.32]] as const) {
        points.push(x + Math.cos(a + da) * rr, y + Math.sin(a + da) * rr)
        outline.push(points.length / 2 - 1)
      }
    }
    const tris: number[] = []
    for (let k = 0; k < outline.length; k++) tris.push(0, outline[k], outline[(k + 1) % outline.length])
    const body = this.add({ points, outline, tris }, 'wheel', '#b07a4a', 0.5, 0.97, 0.05, GHOST)
    body.setPinned(0, true)
    return body
  }

  frog(x: number, y: number, x0: number, x1: number): SoftBody {
    const body = this.add(ellipse(x, y, 0.36, 0.27, 10), 'frog', '#6cc24a', 0.5, 0.6, 0.7)
    this.critters.push({ body, kind: 'frog', x0, x1, dir: 1, timer: 1 + this.rnd() * 2 })
    return body
  }

  /** A turtle that paddles back and forth and does not mind passengers. */
  turtle(x: number, y: number, x0: number, x1: number): SoftBody {
    const body = this.add(ellipse(x, y, 1.35, 0.42, 14), 'turtle', '#5a9a6a', 0.35, 0.9, 0.15)
    this.buoys.set(body, 30)
    this.critters.push({ body, kind: 'turtle', x0, x1, dir: 1, timer: 0 })
    return body
  }

  /** One of the little ones at home. */
  kit(x: number, y: number, x0: number, x1: number): SoftBody {
    const body = this.add(ellipse(x, y, 0.34, 0.3, 10), 'kit', '#fff6ea', 0.5, 0.6, 0.7)
    this.critters.push({ body, kind: 'kit', x0, x1, dir: 1, timer: this.rnd() * 2 })
    return body
  }

  wind(x0: number, y0: number, x1: number, y1: number, ax: number, ay: number): void {
    this.winds.push({ x0, y0, x1, y1, ax, ay })
  }

  carrot(x: number, y: number): void {
    this.pickups.push({ x, y, got: false, kind: 'carrot', born: 0, hidden: false })
  }

  /** A row of carrots from (x0, y0) to (x1, y1); `arc` lifts the middle. */
  row(x0: number, y0: number, x1: number, y1: number, n: number, arc = 0): void {
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1)
      this.carrot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + arc * 4 * t * (1 - t))
    }
  }

  /** Carrots along the ground line. */
  trail(x0: number, x1: number, n: number, up = 1.1): void {
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1)
      this.carrot(x, this.h(x) + up)
    }
  }

  golden(x: number, y: number): void {
    this.pickups.push({ x, y, got: false, kind: 'gold', born: 0, hidden: false })
  }

  /** A signpost: something to read, and where the bunny comes back to. */
  signpost(x: number, text: string): void {
    this.signs.push({ x, y: this.h(x), text, reached: false })
  }

  burrow(x: number): void {
    this.exit.x = x
    this.exit.y = this.h(x)
  }

  // ------------------------------------------------------------------- running

  private meanVelocity(b: SoftBody, out: { x: number; y: number }): void {
    let vx = 0, vy = 0, m = 0
    for (let i = 0; i < b.n; i++) { vx += b.v[i * 2] * b.mass[i]; vy += b.v[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    out.x = vx / m; out.y = vy / m
  }

  private shove(b: SoftBody, dvx: number, dvy: number): void {
    for (let i = 0; i < b.n; i++) {
      if (b.invMass[i] === 0) continue
      b.v[i * 2] += dvx
      b.v[i * 2 + 1] += dvy
    }
  }

  private removeBody(body: SoftBody): void {
    this.world.remove(body)
    this.skins.delete(body)
    this.rects.delete(body)
    const k = this.ledges.indexOf(body)
    if (k >= 0) this.ledges.splice(k, 1)
    for (const r of this.ropes) if (r.a === body || r.b === body) r.alive = false
  }

  private cut(r: Rope): void {
    if (!r.alive) return
    this.world.removeDistance(r.index)
    r.alive = false
  }

  private discover(id: string): void {
    this.found.push(id)
  }

  /** Grass, reeds, bushes: swayed by the air and stirred by the bunny going through. */
  private updatePlants(dt: number, events: RegionEvent[]): void {
    const bn = this.bunny
    bn.centre(com)
    const bx = com.x, by = com.y
    bn.velocity(vel)
    const bvx = vel.x, bvy = vel.y
    const sp = Math.hypot(bvx, bvy)
    const hx = bn.head.x[0], hy = bn.head.x[1]
    for (const pl of this.plants) {
      const b = pl.body
      pl.cool = Math.max(0, pl.cool - dt)
      if (Math.abs(pl.x - bx) > VIEW_W) continue
      const sway = Math.sin(this.time * 1.6 + pl.x * 0.7) + 0.5 * Math.sin(this.time * 2.9 + pl.x * 1.3)
      const near = b.maxX > bx - 1 && b.minX < bx + 1 && b.maxY > by - 1.1 && b.minY < by + 1.4
      let touched = false
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        const px = b.x[i * 2], py = b.x[i * 2 + 1]
        b.v[i * 2] += sway * 0.9 * dt * Math.min(1.5, Math.abs(py - pl.y))
        if (!near) continue
        const d = Math.min(Math.hypot(px - bx, (py - by) * 0.8), Math.hypot(px - hx, py - hy) + 0.25)
        if (d > 0.85) continue
        const k = 0.3 * (1 - d / 0.85)
        b.v[i * 2] += (bvx * 1.2 - b.v[i * 2]) * k
        b.v[i * 2 + 1] += (bvy * 0.6 - b.v[i * 2 + 1]) * k
        touched = true
      }
      if (touched && sp > 1.5 && pl.cool === 0) {
        pl.cool = 0.7
        events.push('rustle')
        if (pl.kind === 'bush' || pl.kind === 'frond') this.sparks.push({ x: pl.x, y: (b.minY + b.maxY) / 2, kind: 'leaf' })
        if (pl.kind === 'bush') {
          this.discover('bush')
          for (let k = 0; k < pl.berries; k++) {
            const t = pl.berries === 1 ? 0 : k / (pl.berries - 1) - 0.5
            this.pickups.push({ x: pl.x + t * 1.6, y: pl.y + 1.7 + (1 - Math.abs(t) * 2) * 0.5, got: false, kind: 'berry', born: this.time, hidden: true })
          }
          pl.berries = 0
        } else if (pl.kind === 'flower') this.discover('flower')
      }
    }
  }

  private updateTrees(dt: number, events: RegionEvent[]): void {
    const bn = this.bunny
    bn.centre(com)
    const bx = com.x, by = com.y
    for (const t of this.trees) {
      if (Math.abs(t.x - bx) > VIEW_W) continue
      this.meanVelocity(t.canopy, vel)
      const sp = Math.hypot(vel.x, vel.y)
      t.shake = Math.max(0, t.shake - dt)
      const hanging = t.fruits.filter(f => f.loose < 0)
      if (sp > 2 && t.shake === 0 && this.time > 1.5) {
        t.shake = 0.22
        this.sparks.push({ x: t.x, y: t.canopy.minY + 0.5, kind: 'leaf' })
        if (hanging.length) {
          const f = hanging[0]
          this.cut(f.rope)
          f.loose = this.time
          events.push('shake')
          this.discover('tree')
        }
      }
      for (let k = t.fruits.length - 1; k >= 0; k--) {
        const f = t.fruits[k]
        f.body.centreOfMass(com)
        const d = Math.min(Math.hypot(com.x - bx, com.y - by), Math.hypot(com.x - bn.head.x[0], com.y - bn.head.x[1]))
        if (f.loose < 0) {
          // knocked straight off the branch
          if (d < 0.75) { this.cut(f.rope); f.loose = this.time - 0.12; this.discover('tree') }
          continue
        }
        if (d < 1 && this.time - f.loose > 0.25) {
          this.sparks.push({ x: com.x, y: com.y, kind: 'pop' })
          this.removeBody(f.body)
          t.fruits.splice(k, 1)
          this.carrots += 2
          this.fruitGot += 2
          events.push('fruit')
        }
      }
    }
  }

  private updateCritters(dt: number): void {
    const w = this.water
    for (const c of this.critters) {
      const b = c.body
      b.centreOfMass(com)
      this.meanVelocity(b, vel)
      if (c.kind === 'turtle') {
        if (com.x > c.x1) c.dir = -1
        else if (com.x < c.x0) c.dir = 1
        if ((w?.immersion.get(b) ?? 0) > 0.15) this.shove(b, (c.dir * 1.3 - vel.x) * Math.min(1, dt * 2.5), 0)
        continue
      }
      c.timer -= dt
      if (c.timer > 0 || Math.hypot(vel.x, vel.y) > 1) continue
      if (com.x > c.x1) c.dir = -1
      else if (com.x < c.x0) c.dir = 1
      else if (this.rnd() < 0.3) c.dir = -c.dir
      const big = c.kind === 'frog'
      this.shove(b, c.dir * (big ? 2.6 : 1.8) - vel.x, (big ? 7.5 : 5.5) - vel.y)
      c.timer = (big ? 1.6 : 0.9) + this.rnd() * 2
    }
  }

  private updateAir(dt: number): void {
    const bn = this.bunny
    for (const f of this.winds) {
      const gust = 0.75 + 0.25 * Math.sin(this.time * 1.3 + f.x0)
      bn.centre(com)
      if (com.x > f.x0 && com.x < f.x1 && com.y > f.y0 && com.y < f.y1) {
        // ears out, it is a kite; otherwise the wind only leans on it
        const k = bn.gliding ? 1 : bn.grounded ? 0.05 : 0.3
        bn.velocity(vel)
        const fade = Math.max(0, 1 - Math.max(0, (vel.x * f.ax + vel.y * f.ay) / Math.hypot(f.ax, f.ay)) / 11)
        bn.push(f.ax * dt * k * gust * fade, f.ay * dt * k * gust * fade)
      }
      for (const p of this.puffs) {
        if (!p.free) continue
        p.body.centreOfMass(com)
        if (com.x > f.x0 && com.x < f.x1 && com.y > f.y0 && com.y < f.y1) this.shove(p.body, f.ax * dt * 0.2, f.ay * dt * 0.2)
      }
    }
    // dandelion clocks
    bn.centre(com)
    const bx = com.x, by = com.y
    for (let k = this.puffs.length - 1; k >= 0; k--) {
      const p = this.puffs[k]
      p.body.centreOfMass(com)
      if (!p.free) {
        if (Math.hypot(com.x - bx, com.y - by) < 1 || Math.hypot(com.x - bn.head.x[0], com.y - bn.head.x[1]) < 0.75) {
          p.free = true
          this.cut(p.rope)
          p.body.gravityScale = -0.12
          bn.velocity(vel)
          this.shove(p.body, vel.x * 0.5 + 0.6, 1.5)
          this.carrots++
          this.fruitGot++
          this.sparks.push({ x: com.x, y: com.y, kind: 'seed' })
          this.loose.push(p.body)
          this.discover('wish')
        }
        continue
      }
      this.shove(p.body, (0.8 + Math.sin(this.time + p.x) - 0) * dt, 0)
      if (com.y > this.spec.height - 1.2 || com.x > this.spec.width - 1 || com.x < 1) {
        this.removeBody(p.body)
        this.puffs.splice(k, 1)
      }
    }
  }

  /** Mushrooms and frogs: read from the contacts of the step just taken. */
  private updateBounces(events: RegionEvent[]): void {
    const world = this.world
    const bn = this.bunny
    const bodies = world.bodies
    for (const c of this.caps) c.kick = Math.max(0, c.kick - 0.07)
    if (this.caps.length === 0 && this.critters.length === 0) return
    const mine = new Set<SoftBody>(bn.bodies)
    let cap: Cap | null = null
    let frog = false
    const list = world.contacts
    for (let k = 0; k < world.contactTotal; k++) {
      const c = list[k]
      if (c.bj < 0) continue
      const A = bodies[c.bi], B = bodies[c.bj]
      const aMine = mine.has(A), bMine = mine.has(B)
      if (aMine === bMine) continue
      // the normal pushes the particle (A); the bunny has to be the one on top
      if (aMine ? c.ny < 0.6 : c.ny > -0.6) continue
      const other = aMine ? B : A
      const skin = this.skins.get(other)
      if (!skin) continue
      if (skin.kind === 'cap') cap = this.caps.find(q => q.body === other) ?? cap
      else if (skin.kind === 'frog') frog = true
    }
    if (!cap && !frog) return
    bn.velocity(vel)
    const power = cap ? cap.power : 12
    if (vel.y > power * 0.5) return
    bn.push(0, power - vel.y)
    bn.launched()
    if (cap) { cap.kick = 1; this.discover('mushroom') } else this.discover('frog')
    events.push('boing')
  }

  private thump(strength: number, events: RegionEvent[]): void {
    const bn = this.bunny
    bn.centre(com)
    const bx = com.x, by = com.y - BUNNY.leg
    events.push('thump')
    this.sparks.push({ x: bx, y: by, kind: 'thump' })
    const mine = new Set<SoftBody>(bn.bodies)
    for (const b of this.world.bodies) {
      if (b.isStatic || mine.has(b) || b.layer === GHOST) continue
      const dx = (b.minX + b.maxX) / 2 - bx
      if (Math.abs(dx) > 4.5 || b.minY > by + 1.2 || b.maxY < by - 1.5) continue
      const k = strength * (1 - Math.abs(dx) / 4.5)
      this.shove(b, Math.sign(dx) * 1.5 * k, 7.5 * k)
    }
    for (const t of this.trees) {
      if (Math.abs(t.x - bx) > 5) continue
      for (const f of t.fruits) if (f.loose < 0) { this.cut(f.rope); f.loose = this.time }
      this.shove(t.canopy, 2, 0)
      this.sparks.push({ x: t.x, y: t.canopy.minY + 0.5, kind: 'leaf' })
    }
    for (let k = this.cracked.length - 1; k >= 0; k--) {
      const s = this.cracked[k]
      const dx = Math.max(s.minX - bx, 0, bx - s.maxX), dy = Math.max(s.minY - by, 0, by - s.maxY)
      if (Math.hypot(dx, dy) > 1.7) continue
      this.sparks.push({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2, kind: 'smash' })
      this.removeBody(s)
      this.cracked.splice(k, 1)
      events.push('smash')
      this.discover('smash')
    }
  }

  /**
   * Only the country around Hazel is simulated. Anything further off than a screen and a bit is
   * pinned where it stands, which makes it fixed geometry to the engine: no shape matching, no
   * contacts between two such bodies. It gets its own pins back when she comes near again.
   */
  private nap(): void {
    if (this.napTick++ % 6 !== 0) return
    this.bunny.centre(napAt)
    // water gets a wider berth: a river has to stay live from spring to weir or it backs up
    if (this.water) { this.water.liveFrom = napAt.x - Region.WET; this.water.liveTo = napAt.x + Region.WET }
    const mine = new Set(this.bunny.bodies)
    for (const b of this.world.bodies) {
      if (mine.has(b)) continue
      const gap = b.minX > napAt.x ? b.minX - napAt.x : b.maxX < napAt.x ? napAt.x - b.maxX : 0
      const pins = this.asleep.get(b)
      if (pins) {
        if (gap > Region.WAKE) continue
        for (let i = 0; i < b.n; i++) if (!pins[i]) b.setPinned(i, false)
        this.asleep.delete(b)
      } else if (gap > Region.SLEEP && !b.isStatic) {
        this.asleep.set(b, b.pinned.slice())
        b.pinAll()
      }
    }
  }
  static WAKE = 19
  static SLEEP = 23
  static WET = 36

  /** Advance one fixed frame. Returns what happened, for sound and effects. */
  update(input: BunnyInput, dt: number): RegionEvent[] {
    const events: RegionEvent[] = []
    this.found.length = 0
    this.time += dt
    const bn = this.bunny
    const world = this.world
    const w = this.water

    const wasGrounded = bn.grounded
    bn.velocity(vel)
    const vyBefore = vel.y

    this.updateCritters(dt)
    this.updatePlants(dt, events)
    this.updateAir(dt)
    if (w) {
      for (const d of this.drains) w.drain(d.x0, d.y0, d.x1, d.y1)
      for (const s of this.spouts) {
        if (s.x < w.liveFrom || s.x > w.liveTo) continue
        if (s.keep) {
          // a spring only runs while its pond is short of water; looked at a few times a second
          if (Math.floor(this.time * 4) !== Math.floor((this.time - dt) * 4)) s.low = w.countIn(s.keep.x0, s.keep.y0, s.keep.x1, s.keep.y1) < s.count
          if (!s.low) continue
        }
        s.acc += s.rate * dt
        while (s.acc >= 1) {
          s.acc -= 1
          const side = ((w.n % 3) - 1) * 0.16
          if (!w.emit(s.x + (s.vy !== 0 ? side : 0), s.y + (s.vy === 0 ? side : 0), s.vx, s.vy)) break
        }
      }
    }
    bn.update(this.done ? { ...input, move: 0, jumpPressed: false, downPressed: false, down: false, jump: false } : input, dt)
    if (bn.jumped) events.push(bn.jumped === 2 ? 'superjump' : 'jump')
    if (bn.thumped > 0) this.thump(bn.thumped, events)

    this.nap()
    world.step(dt)
    if (w) {
      w.step(dt, world.params.gravity, world, this.rects)
      for (const [b, lift] of this.buoys) {
        const s = w.immersion.get(b) ?? 0
        if (s <= 0) continue
        this.shove(b, 0, lift * s * dt)
        // …and a pad or a shell floats the right way up: turn it back, gently
        const cx = b.x[0], cy = b.x[1]
        let sn = 0, cs = 0, L = 0, I = 0
        for (let i = 1; i < b.n; i++) {
          const ax = b.rest[i * 2] - b.rest[0], ay = b.rest[i * 2 + 1] - b.rest[1]
          const px = b.x[i * 2] - cx, py = b.x[i * 2 + 1] - cy
          sn += ax * py - ay * px; cs += ax * px + ay * py
          L += px * (b.v[i * 2 + 1] - b.v[1]) - py * (b.v[i * 2] - b.v[0]); I += px * px + py * py
        }
        const dw = Math.max(-2, Math.min(2, (-26 * Math.atan2(sn, cs) - 6 * (L / I)) * dt))
        for (let i = 1; i < b.n; i++) {
          b.v[i * 2] -= dw * (b.x[i * 2 + 1] - cy)
          b.v[i * 2 + 1] += dw * (b.x[i * 2] - cx)
        }
      }
      let wet = 0
      for (const b of bn.bodies) wet = Math.max(wet, b === bn.torso ? w.immersion.get(b) ?? 0 : 0)
      if (wet > 0.25 && this.wet <= 0.25) {
        bn.centre(com)
        if (vyBefore < -3) { this.sparks.push({ x: com.x, y: com.y, kind: 'splash' }); events.push('splash') }
        this.discover('swim')
      }
      this.wet = wet
      bn.afloat = wet > 0.3
    }
    this.updateBounces(events)
    bn.senseGround()
    if (bn.grounded && !wasGrounded && vyBefore < -6) {
      events.push('land')
      bn.centre(com)
      this.sparks.push({ x: com.x, y: com.y - BUNNY.leg - 0.1, kind: 'dust' })
    } else if (bn.step && bn.grounded) events.push('step')
    this.updateTrees(dt, events)

    if (bn.gliding) {
      this.glideTime += dt
      if (this.glideTime > 0.5) { this.discover('glide'); if (this.glideTime - dt <= 0.5) events.push('glide') }
    } else this.glideTime = 0

    // pickups
    bn.centre(com)
    const bx = com.x, by = com.y
    const hx = bn.head.x[0], hy = bn.head.x[1]
    for (const c of this.pickups) {
      if (c.got || (c.hidden && this.time - c.born < 0.3)) continue
      if (Math.hypot(c.x - bx, c.y - by) < 1 || Math.hypot(c.x - hx, c.y - hy) < 0.8) {
        c.got = true
        this.sparks.push({ x: c.x, y: c.y, kind: c.kind === 'gold' ? 'gold' : 'carrot' })
        if (c.kind === 'gold') { this.gold++; events.push('gold') }
        else { this.carrots++; if (c.hidden) this.fruitGot++; events.push(c.kind === 'berry' ? 'berry' : 'carrot') }
      }
    }
    // signposts
    this.signs.forEach((s, i) => {
      if (!s.reached && Math.abs(s.x - bx) < 1.2 && Math.abs(s.y + 1 - by) < 2.5) {
        s.reached = true
        if (i > this.sign) this.sign = i
        events.push('sign')
      }
    })
    // things worth writing home about
    if (bn.grounded) {
      const mine = new Set<SoftBody>(bn.bodies)
      const list = world.contacts
      for (let k = 0; k < world.contactTotal; k++) {
        const c = list[k]
        if (c.bj < 0) continue
        const A = world.bodies[c.bi], B = world.bodies[c.bj]
        if (mine.has(A) === mine.has(B)) continue
        const kind = this.skins.get(mine.has(A) ? B : A)?.kind
        if (kind === 'plank') this.discover('plank')
        else if (kind === 'log') this.discover('log')
        else if (kind === 'pad') this.discover('pad')
        else if (kind === 'turtle') this.discover('turtle')
        else if (kind === 'canopy') this.discover('canopy')
        else if (kind === 'hay') this.discover('hay')
      }
    }

    // the burrow at the far end
    const ex = this.exit
    ex.open = this.carrots >= this.spec.need
    const at = Math.abs(bx - ex.x) < 1.1 && Math.abs(by - (ex.y + 1)) < 1.6
    this.lockedCool = Math.max(0, this.lockedCool - dt)
    if (at && !ex.open && this.lockedCool === 0) { events.push('locked'); this.lockedCool = 3 }
    this.exitHold = at && ex.open ? this.exitHold + dt : 0
    if (this.exitHold > 0.5 && !this.done) {
      this.done = true
      events.push('home')
    }
    return events
  }
}
