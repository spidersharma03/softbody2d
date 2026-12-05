import { SoftBody } from '../core/SoftBody'
import type { World } from '../core/World'
import type { Shape } from '../geom/shapes'

/** What the player is asking for this frame. */
export interface BunnyInput {
  /** −1, 0 or 1 */
  move: number
  run: boolean
  jump: boolean
  jumpPressed: boolean
  down: boolean
  downPressed: boolean
}

export const NO_INPUT: BunnyInput = { move: 0, run: false, jump: false, jumpPressed: false, down: false, downPressed: false }

export interface Abilities { glide: boolean; thump: boolean; superHop: boolean }

export const BUNNY = {
  walkSpeed: 3.8,
  runSpeed: 7.6,
  crouchSpeed: 2.2,
  groundAccel: 44,
  airAccel: 24,
  jumpSpeed: 12.4,
  superJump: 17,
  jumpCut: 0.55,
  coyote: 0.14,
  buffer: 0.14,
  /** fall speed while gliding on the ears */
  glideFall: 3.0,
  thumpSpeed: 21,
  /** how far below the torso's centre the feet are carried */
  leg: 0.74,
  crouchLeg: 0.46,
}

/** Every body of the bunny carries this group, so its parts never collide with each other. */
export const BUNNY_GROUP = 7

/** An ellipse with a hub: particle 0 is the centre, 1..segments run anticlockwise from angle `rot`. */
export function ellipse(cx: number, cy: number, rx: number, ry: number, segments: number, rot = 0): Shape {
  const points: number[] = [cx, cy]
  const outline: number[] = []
  const c = Math.cos(rot), s = Math.sin(rot)
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2
    const ex = Math.cos(t) * rx, ey = Math.sin(t) * ry
    points.push(cx + ex * c - ey * s, cy + ex * s + ey * c)
    outline.push(i + 1)
  }
  const tris: number[] = []
  for (let i = 0; i < segments; i++) tris.push(0, outline[i], outline[(i + 1) % segments])
  return { points, outline, tris }
}

/**
 * Springs that hold body B in a pose relative to body A: two points of B, each
 * tied to three points of A. That fixes B's position and its angle. Changing
 * the four rest lengths moves B — the springs are its muscles.
 */
interface Brace {
  idx: number[]
  /** the anchor points, in A's rest frame */
  ax: number[]; ay: number[]
  /** the two attachment points, relative to B's own centre */
  bx: number[]; by: number[]
}

const TAU = Math.PI * 2
const frac = (x: number) => x - Math.floor(x)
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
const smooth = (t: number) => t * t * (3 - 2 * t)

/**
 * The bunny: seven soft bodies and the springs between them.
 *
 *   torso          the mass of it; everything else hangs off this
 *   head           braced to the torso, on the side it is facing
 *   two ears       braced to the head, loosely — they trail and flop
 *   two feet       braced to the torso by stiff springs: the legs
 *   tail           braced to the torso, opposite the head
 *
 * Nothing is posed by writing positions. An animation here is a change in the
 * REST LENGTHS of the springs (`setPose`), and the solver moves the bodies to
 * match, against gravity, the ground and whatever is in the way. A walk is the
 * feet being carried round a loop under the torso; the planted foot holds the
 * ground by friction and the torso rides over it. Turning round is the head and
 * tail swapping ends.
 *
 * Two things are helped along, for the sake of controls that answer at once:
 * running speed and jumps are also applied as an equal change of velocity to
 * every particle of every part (which cannot disturb the pose), and a small
 * torque keeps the whole animal upright in the air. Like every controller on
 * this engine it only edits velocities, between steps.
 */
export class Bunny {
  readonly torso: SoftBody
  readonly head: SoftBody
  readonly ears: [SoftBody, SoftBody]
  readonly feet: [SoftBody, SoftBody]
  readonly tail: SoftBody
  readonly bodies: SoftBody[]
  readonly abilities: Abilities = { glide: false, thump: false, superHop: false }

  grounded = false
  afloat = false
  /** 1 facing right, −1 facing left */
  facing = 1
  /** eased `facing`: the head crosses over the torso as this goes through 0 */
  side = 1
  /** gait phase, in cycles */
  phase = 0
  /** 0 walking … 1 running, eased */
  pace = 0
  crouch = 0
  gliding = false
  thumping = false
  /** set for one frame when a thump lands: how hard */
  thumped = 0
  /** how hard it just landed, decaying */
  impact = 0
  /** seconds the down key has been held on the ground — charges the super hop */
  charge = 0
  footDown: [boolean, boolean] = [false, false]
  /** set for one frame when a foot is planted */
  step = false

  private braces: { head: Brace; ears: [Brace, Brace]; feet: [Brace, Brace]; tail: Brace }
  private sinceGround = 1
  private sinceJumpPress = 1
  private rising = false
  private lastVy = 0
  private groundVx = 0
  /** seconds left in which a launch is not to be mistaken for standing on something */
  private launch = 0
  /** angle of the ground underfoot, eased */
  private slope = 0
  private airTime = 0
  private idle = 0
  private lastFoot: [boolean, boolean] = [false, false]
  private index = new Map<number, number>()

  constructor(private world: World, x: number, y: number) {
    const part = (shape: Shape, density: number, alpha: number, beta: number): SoftBody => {
      const b = new SoftBody(shape, { density })
      b.alpha = alpha
      b.beta = beta
      b.group = BUNNY_GROUP
      world.add(b)
      return b
    }
    const L = BUNNY.leg
    // the far ear and far foot go in first so they draw behind
    this.tail = part(ellipse(x - 0.62, y + 0.12, 0.2, 0.2, 8), 0.4, 0.8, 0.3)
    this.ears = [
      part(ellipse(x + 0.4, y + 1.12, 0.12, 0.36, 12), 0.3, 0.75, 0.5),
      part(ellipse(x + 0.52, y + 1.12, 0.12, 0.36, 12), 0.3, 0.75, 0.5),
    ]
    this.feet = [
      part(ellipse(x - 0.3, y - L, 0.28, 0.14, 10), 1.1, 0.9, 0.2),
      part(ellipse(x + 0.3, y - L, 0.28, 0.14, 10), 1.1, 0.9, 0.2),
    ]
    this.torso = part(ellipse(x, y, 0.64, 0.47, 16), 0.6, 0.7, 0.6)
    this.head = part(ellipse(x + 0.5, y + 0.5, 0.38, 0.36, 12), 0.45, 0.8, 0.4)
    this.bodies = [this.tail, this.ears[0], this.feet[0], this.torso, this.head, this.feet[1], this.ears[1]]

    const T = this.torso, H = this.head
    // Three anchors that are not in a line. With only two, every pose has a
    // mirror image across the line through them that the springs like equally
    // well, and a foot can flip to above the back.
    const tri = [9, 1, 5] // the torso's rim at 180°, 0° and 90°
    const crown = [0, 4, 1] // the head's centre, top and side
    this.braces = {
      head: this.brace(H, [0, 4], T, tri, 0.006),
      ears: [
        this.brace(this.ears[0], [10, 4], H, crown, 0.03),
        this.brace(this.ears[1], [10, 4], H, crown, 0.03),
      ],
      feet: [
        this.brace(this.feet[0], [6, 1], T, tri, 0.0025),
        this.brace(this.feet[1], [6, 1], T, tri, 0.0025),
      ],
      tail: this.brace(this.tail, [0, 3], T, tri, 0.03),
    }
    this.pose(0)
  }

  private brace(b: SoftBody, bp: number[], a: SoftBody, ap: number[], compliance: number): Brace {
    const br: Brace = { idx: [], ax: [], ay: [], bx: [], by: [] }
    for (const j of ap) {
      br.ax.push(a.rest[j * 2] - a.rest[0])
      br.ay.push(a.rest[j * 2 + 1] - a.rest[1])
    }
    for (const i of bp) {
      br.bx.push(b.rest[i * 2] - b.rest[0])
      br.by.push(b.rest[i * 2 + 1] - b.rest[1])
    }
    for (const i of bp) for (const j of ap) br.idx.push(this.world.addDistance(b, i, a, j, { compliance }))
    return br
  }

  /** Ask for body B to sit at (x, y), turned by `rot`, in A's frame. */
  private setPose(br: Brace, x: number, y: number, rot: number): void {
    const c = Math.cos(rot), s = Math.sin(rot)
    let k = 0
    for (let i = 0; i < 2; i++) {
      const px = x + br.bx[i] * c - br.by[i] * s, py = y + br.bx[i] * s + br.by[i] * c
      for (let j = 0; j < br.ax.length; j++) {
        this.world.setDistanceRest(br.idx[k++], Math.hypot(px - br.ax[j], py - br.ay[j]))
      }
    }
  }

  centre(out: { x: number; y: number }): void {
    this.torso.centreOfMass(out)
  }

  /** Mass-weighted mean velocity of the whole animal. */
  velocity(out: { x: number; y: number }): void {
    let vx = 0, vy = 0, m = 0
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        vx += b.v[i * 2] * b.mass[i]
        vy += b.v[i * 2 + 1] * b.mass[i]
        m += b.mass[i]
      }
    }
    out.x = vx / m
    out.y = vy / m
  }

  /** The same change of velocity for every particle: moves the animal, not its pose. */
  push(dvx: number, dvy: number): void {
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        b.v[i * 2] += dvx
        b.v[i * 2 + 1] += dvy
      }
    }
  }

  /** Angle of the torso, from how its particles sit relative to their rest places. */
  angle(): number {
    const b = this.torso
    const cx = b.x[0], cy = b.x[1], rx = b.rest[0], ry = b.rest[1]
    let s = 0, c = 0
    for (let i = 1; i < b.n; i++) {
      const ax = b.rest[i * 2] - rx, ay = b.rest[i * 2 + 1] - ry
      const px = b.x[i * 2] - cx, py = b.x[i * 2 + 1] - cy
      s += ax * py - ay * px
      c += ax * px + ay * py
    }
    return Math.atan2(s, c)
  }

  /** Angle of the head, the same way. */
  headAngle(): number {
    const b = this.head
    const cx = b.x[0], cy = b.x[1], rx = b.rest[0], ry = b.rest[1]
    let s = 0, c = 0
    for (let i = 1; i < b.n; i++) {
      const ax = b.rest[i * 2] - rx, ay = b.rest[i * 2 + 1] - ry
      const px = b.x[i * 2] - cx, py = b.x[i * 2 + 1] - cy
      s += ax * py - ay * px
      c += ax * px + ay * py
    }
    return Math.atan2(s, c)
  }

  /** Turn the whole animal about its centre of mass by a change of angular velocity. */
  private twist(dOmega: number): void {
    let cx = 0, cy = 0, m = 0
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) { cx += b.x[i * 2] * b.mass[i]; cy += b.x[i * 2 + 1] * b.mass[i]; m += b.mass[i] }
    }
    cx /= m; cy /= m
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        if (b.invMass[i] === 0) continue
        b.v[i * 2] -= dOmega * (b.x[i * 2 + 1] - cy)
        b.v[i * 2 + 1] += dOmega * (b.x[i * 2] - cx)
      }
    }
  }

  private spin(): number {
    let cx = 0, cy = 0, m = 0, vx = 0, vy = 0
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        const w = b.mass[i]
        cx += b.x[i * 2] * w; cy += b.x[i * 2 + 1] * w
        vx += b.v[i * 2] * w; vy += b.v[i * 2 + 1] * w
        m += w
      }
    }
    cx /= m; cy /= m; vx /= m; vy /= m
    let L = 0, I = 0
    for (const b of this.bodies) {
      for (let i = 0; i < b.n; i++) {
        const rx = b.x[i * 2] - cx, ry = b.x[i * 2 + 1] - cy
        L += b.mass[i] * (rx * (b.v[i * 2 + 1] - vy) - ry * (b.v[i * 2] - vx))
        I += b.mass[i] * (rx * rx + ry * ry)
      }
    }
    return L / I
  }

  /**
   * Is something holding the bunny up, and how fast is that something moving?
   * Read from the contacts of the step just taken.
   */
  senseGround(surface?: Map<number, number>): void {
    const world = this.world
    if (this.index.size !== this.bodies.length || world.bodies[this.index.get(this.torso.id) ?? -1] !== this.torso) {
      this.index.clear()
      for (const b of this.bodies) this.index.set(b.id, world.bodies.indexOf(b))
    }
    const mine = new Set(this.index.values())
    const f0 = this.index.get(this.feet[0].id)!, f1 = this.index.get(this.feet[1].id)!
    const belly = this.index.get(this.torso.id)!
    const V = world.particles.v
    const X = world.particles.x
    const under = this.torso.x[1] - 0.2
    let n = 0, vx = 0, sx = 0, sy = 0
    let d0 = false, d1 = false
    const list = world.contacts
    for (let i = 0; i < world.contactTotal; i++) {
      const c = list[i]
      // Only what is under the feet or the belly is footing. An ear hooked over a
      // ledge is not something to jump from.
      // (the normal is the direction the PARTICLE is pushed)
      // …and the belly only counts on its underside, or hanging by the ribs off
      // a ledge would be a place to jump from too.
      if (c.bi === belly && X[c.gp * 2 + 1] > under) continue
      if (c.bj === belly && c.bi >= 0 && X[c.gp * 2 + 1] > under) continue
      if ((c.bi === f0 || c.bi === f1 || c.bi === belly) && !mine.has(c.bj) && c.ny > 0.45) {
        n++
        sx += c.nx; sy += c.ny
        if (c.bj >= 0) vx += surface?.get(c.bj) ?? (V[c.ga * 2] * (1 - c.t) + V[c.gb * 2] * c.t)
        if (c.bi === f0) d0 = true
        else if (c.bi === f1) d1 = true
      } else if (
        (c.bj === f0 || c.bj === f1 || c.bj === belly) && !mine.has(c.bi) && c.bi >= 0 && c.ny < -0.45 &&
        // A corner of something fixed, pressed into the curve of a foot, is a
        // wall being leaned on. Fixed ground always shows up the other way
        // round as well: the foot's own particles on its top face.
        !world.bodies[c.bi].isStatic
      ) {
        n++
        sx -= c.nx; sy -= c.ny
        vx += surface?.get(c.bi) ?? V[c.gp * 2]
        if (c.bj === f0) d0 = true
        else if (c.bj === f1) d1 = true
      }
    }
    this.step = (d0 && !this.lastFoot[0]) || (d1 && !this.lastFoot[1])
    this.lastFoot[0] = d0; this.lastFoot[1] = d1
    this.footDown[0] = d0; this.footDown[1] = d1
    this.grounded = n > 0
    if (n > 0) {
      const target = clamp(vx / n, -12, 12)
      this.groundVx += (target - this.groundVx) * 0.25
      // which way is up, according to what it is standing on
      this.slope += (clamp(Math.atan2(-sx, sy), -0.6, 0.6) - this.slope) * 0.15
    } else {
      this.slope *= 0.9
      this.groundVx *= 0.9
    }
  }

  /** Something threw the bunny: not a jump, so letting go of jump must not cut it short. */
  launched(): void {
    this.rising = false
    this.sinceGround = 1
    this.launch = 0.25
  }

  /** Set every muscle from the state of the gait. */
  private pose(vxRel: number): void {
    const side = this.side
    const run = this.pace
    const cr = this.crouch
    const air = smooth(clamp(this.airTime / 0.12, 0, 1))
    const br = this.braces
    const v = { x: 0, y: 0 }
    this.velocity(v)

    // ---- legs
    const speed = Math.abs(vxRel)
    const moving = clamp((speed - 0.25) / 1.2, 0, 1) * (1 - air)
    const dir = vxRel >= 0 ? 1 : -1
    const sweep = (0.62 + 0.26 * run) * (1 - 0.35 * cr)
    const duty = 0.62 - 0.2 * run
    const lift = 0.17 + 0.16 * run
    const L = BUNNY.leg + (BUNNY.crouchLeg - BUNNY.leg) * cr
    for (let k = 0; k < 2; k++) {
      // walking, the feet alternate; running, they land almost together — a bound
      const lead = (k === 0) === (dir > 0) ? 0 : 0.5 - 0.3 * run
      const u = frac(this.phase + lead)
      let fx: number, fy: number, tilt = 0
      if (u < duty) {
        const s = u / duty
        fx = dir * sweep * (0.5 - s)
        // push off at the end of the stance — more of it at a run
        fy = -0.1 * run * smooth(clamp((s - 0.45) / 0.55, 0, 1))
      } else {
        const s = (u - duty) / (1 - duty)
        fx = dir * sweep * (smooth(s) - 0.5)
        fy = lift * Math.sin(Math.PI * s)
        tilt = -dir * 0.5 * Math.sin(Math.PI * s) * (0.5 + 0.5 * run)
      }
      const nx = (k === 0 ? -0.3 : 0.3)
      let x = nx + fx * moving
      let y = -L + fy * moving
      let rot = tilt * moving
      // in the air: tucked on the way up, reaching for the ground on the way down
      if (air > 0) {
        const rise = clamp(v.y / 8, -1, 1)
        const ax = nx - side * 0.16 * rise + (k === 0 ? -0.06 : 0.06)
        const ay = -L + 0.22 * Math.max(0, rise) - 0.06 * Math.max(0, -rise)
        const ar = -side * 0.5 * rise
        x += (ax - x) * air; y += (ay - y) * air; rot += (ar - rot) * air
      }
      if (this.thumping) { y = -L - 0.1; x = nx; rot = 0 }
      this.setPose(br.feet[k], x, y, rot)
    }

    // ---- head: forward and up, nodding with the stride, tucked when crouched
    const bob = moving * Math.sin(this.phase * TAU * (1 + run)) * (0.03 + 0.03 * run)
    const hx = side * (0.5 + 0.06 * run - 0.04 * cr)
    const hy = 0.5 - 0.24 * cr - 0.08 * run + bob - 0.25 * this.impact
    const look = clamp(v.y / 30, -0.3, 0.3) * air
    this.setPose(br.head, hx, hy, side * (look - 0.1 * run) * Math.abs(side))

    // ---- ears: up when calm, laid back at speed, flat when crouched, out to the sides to glide
    const back = clamp(0.25 + 0.75 * run * moving + 0.9 * cr + 0.5 * air * clamp(v.y / 10, 0, 1), 0, 1.5)
    for (let k = 0; k < 2; k++) {
      let rot = -side * (0.18 + 0.75 * back) - side * (k === 0 ? 0.16 : -0.1)
      let reach = 0.6
      if (this.gliding) { rot = (k === 0 ? 1 : -1) * 1.35; reach = 0.52 }
      // the ear is built upright; turn it about the crown of the head
      const ox = -side * 0.06 * Math.abs(side) + (k === 0 ? -0.05 : 0.07) * side
      const px = ox - Math.sin(rot) * reach, py = 0.06 + Math.cos(rot) * reach
      this.setPose(br.ears[k], px, py, rot)
    }

    // ---- tail: at the other end, wagging with the stride
    const wag = moving * Math.sin(this.phase * TAU * 2) * 0.05
    this.setPose(br.tail, -side * 0.66, 0.14 + wag - 0.08 * cr, 0)
  }

  /** Apply input. Call once per frame, before the world steps. */
  update(input: BunnyInput, dt: number): void {
    const v = { x: 0, y: 0 }
    this.velocity(v)
    this.thumped = 0

    // landing
    this.launch = Math.max(0, this.launch - dt)
    // (just thrown by a mushroom, the feet are still on it for a frame or two)
    const supported = (this.grounded || this.afloat) && this.launch === 0
    if (this.grounded && this.sinceGround > 0.1 && this.lastVy < -5) {
      this.impact = Math.min(1, -this.lastVy / 18)
      if (this.thumping) this.thumped = Math.min(1, -this.lastVy / BUNNY.thumpSpeed)
    }
    if (supported) { this.thumping = false; this.gliding = false }
    this.impact = Math.max(0, this.impact - dt * 5)
    this.lastVy = v.y

    this.sinceGround = supported ? 0 : this.sinceGround + dt
    this.airTime = this.sinceGround < 0.1 ? 0 : this.airTime + dt
    this.sinceJumpPress = input.jumpPressed ? 0 : this.sinceJumpPress + dt
    if (input.move !== 0) this.facing = input.move
    this.side += clamp(this.facing - this.side, -dt * 9, dt * 9)

    const onGround = this.sinceGround < 0.1 && (this.grounded || !this.afloat)
    const wantCrouch = input.down && onGround && !this.afloat
    this.crouch += ((wantCrouch ? 1 : 0) - this.crouch) * Math.min(1, dt * 12)
    this.charge = wantCrouch ? this.charge + dt : Math.max(0, this.charge - dt * 3)
    const wantRun = input.run && input.move !== 0 && !wantCrouch
    this.pace += ((wantRun ? 1 : 0) - this.pace) * Math.min(1, dt * 5)

    // ---- run: the same push for every part, relative to whatever it stands on
    const top = wantCrouch ? BUNNY.crouchSpeed : BUNNY.walkSpeed + (BUNNY.runSpeed - BUNNY.walkSpeed) * this.pace
    const accel = (onGround ? BUNNY.groundAccel : BUNNY.airAccel) * dt
    const base = onGround ? this.groundVx : 0
    if (input.move !== 0) {
      const want = input.move * (this.afloat && !this.grounded ? Math.min(top, 3.4) : top) + base
      const dv = want - v.x
      // never brake a bunny that is already going faster than it could run
      if (dv * input.move > 0) this.push(clamp(dv, -accel, accel), 0)
      else if (onGround) this.push(clamp(dv, -accel * 0.35, accel * 0.35), 0)
    } else if (onGround) {
      this.push(clamp(base - v.x, -accel * 0.8, accel * 0.8), 0)
    }

    // ---- jump
    if (this.sinceJumpPress < BUNNY.buffer && this.sinceGround < BUNNY.coyote) {
      const big = this.abilities.superHop && this.charge > 0.4
      const up = this.afloat && !this.grounded ? BUNNY.jumpSpeed * 0.8 : big ? BUNNY.superJump : BUNNY.jumpSpeed
      this.push(0, up - Math.min(v.y, up))
      this.sinceJumpPress = 1
      this.sinceGround = 1
      this.airTime = 0.12
      this.rising = !big
      this.grounded = false
      this.charge = 0
      this.jumped = big ? 2 : 1
    } else {
      this.jumped = 0
      if (this.rising) {
        if (v.y <= 0) this.rising = false
        else if (!input.jump) {
          this.push(0, -v.y * (1 - BUNNY.jumpCut))
          this.rising = false
        }
      }
    }

    // The legs are springs, and a spring that has caught a landing throws it
    // back. That rebound is not a jump anyone asked for.
    if (onGround && !this.rising && this.jumped === 0) {
      this.velocity(v)
      if (v.y > 1.4) this.push(0, (1.4 - v.y) * Math.min(1, dt * 30))
    }

    // ---- in the air: glide on the ears, or come down hard
    const airborne = this.sinceGround > 0.12
    if (airborne && this.abilities.thump && input.downPressed && !this.thumping) {
      this.thumping = true
      this.gliding = false
      this.rising = false
      this.velocity(v)
      this.push(-v.x * 0.7, -BUNNY.thumpSpeed - v.y)
    }
    this.gliding = airborne && this.abilities.glide && input.jump && !this.thumping && !this.rising && (v.y < 0 || this.gliding)
    if (this.gliding) {
      this.velocity(v)
      if (v.y < -BUNNY.glideFall) this.push(0, Math.min(-BUNNY.glideFall - v.y, 60 * dt))
    }

    // ---- balance: the legs hold it up on the ground; in the air nothing does
    const th = this.angle()
    const om = this.spin()
    this.velocity(v)
    // On the ground it stands square to whatever is underfoot — a slope, a
    // tilting plank — and in the air it noses up on the way up and down on the
    // way down.
    const lean = airborne ? (this.thumping ? 0 : this.side * clamp(v.y / 40, -0.22, 0.3)) : this.slope * 0.85
    this.twist(clamp((60 * (lean - th) - 11 * om) * dt, -3, 3))

    // ---- gait
    this.velocity(v)
    const vxRel = v.x - base
    const sweep = 0.62 + 0.26 * this.pace
    const duty = 0.62 - 0.2 * this.pace
    if (onGround || this.afloat) {
      const sp = this.afloat && !this.grounded ? Math.max(Math.abs(vxRel), input.move !== 0 ? 2.5 : 0) : Math.abs(vxRel)
      this.phase += (sp * dt) / (sweep / duty)
    }
    if (Math.abs(vxRel) < 0.3 && onGround) {
      // standing still: finish the stride, so both feet end up under the body
      this.idle += dt
    } else this.idle = 0
    this.pose(vxRel)
  }

  /** 1 on the frame of a jump, 2 for a super hop */
  jumped = 0
}
