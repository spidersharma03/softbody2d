import { SoftBody } from '../core/SoftBody'
import type { World } from '../core/World'
import { disk } from '../geom/shapes'

/** What the player is asking for this frame. */
export interface Input {
  /** −1, 0 or 1 */
  move: number
  /** jump is held down */
  jump: boolean
  /** jump went down this frame */
  jumpPressed: boolean
  /** shrink to squeeze through gaps */
  squish: boolean
}

export const TUNING = {
  radius: 0.62,
  maxSpeed: 6.6,
  groundAccel: 46,
  airAccel: 30,
  jumpSpeed: 11.6,
  /** fraction of upward speed kept when jump is released early */
  jumpCut: 0.55,
  /** seconds after leaving the ground in which a jump still counts */
  coyote: 0.11,
  /** seconds a jump press is remembered before landing */
  buffer: 0.13,
  restPressure: 1.05,
  squishPressure: 0.5,
  pressureRate: 2.2,
}

/**
 * The jelly the player drives.
 *
 * It is an ordinary soft body. Nothing about it is special-cased in the engine:
 * input only ever edits its particles' VELOCITIES, between steps, which the
 * solver treats like any other momentum. Positions are never written, so every
 * guarantee the engine makes about overlap holds for the player too.
 */
export class Player {
  readonly body: SoftBody
  grounded = false
  /** floating in water: it can push off the water like ground */
  afloat = false
  /** 1 while squished small, 0 at full size — eased, for drawing */
  squish = 0
  facing = 1
  /** how hard it just landed, decaying — for the squash of the face */
  impact = 0
  private sinceGround = 1
  private sinceJumpPress = 1
  private rising = false
  private lastVy = 0
  private groundVx = 0

  constructor(world: World, x: number, y: number) {
    this.body = new SoftBody(disk(x, y, TUNING.radius, 16), { color: 0x9be564 })
    this.body.alpha = 0.5
    this.body.beta = 0.88
    this.body.pressureTarget = TUNING.restPressure
    this.body.pressureRate = TUNING.pressureRate
    world.add(this.body)
  }

  centre(out: { x: number; y: number }): void {
    this.body.centreOfMass(out)
  }

  /** Mass-weighted mean velocity. */
  velocity(out: { x: number; y: number }): void {
    const b = this.body
    let vx = 0, vy = 0, m = 0
    for (let i = 0; i < b.n; i++) {
      vx += b.v[i * 2] * b.mass[i]
      vy += b.v[i * 2 + 1] * b.mass[i]
      m += b.mass[i]
    }
    out.x = vx / m
    out.y = vy / m
  }

  private push(dvx: number, dvy: number): void {
    const b = this.body
    for (let i = 0; i < b.n; i++) {
      if (b.invMass[i] === 0) continue
      b.v[i * 2] += dvx
      b.v[i * 2 + 1] += dvy
    }
  }

  /**
   * Is something holding the jelly up, and how fast is that something moving?
   * Read from the contacts of the step just taken.
   */
  senseGround(world: World, surface?: Map<number, number>): void {
    const me = world.bodies.indexOf(this.body)
    const V = world.particles.v
    let n = 0, vx = 0
    const list = world.contacts
    for (let i = 0; i < world.contactTotal; i++) {
      const c = list[i]
      // the normal is the direction the PARTICLE is pushed
      if (c.bi === me && c.bj !== me && c.ny > 0.45) {
        n++
        if (c.bj >= 0) vx += surface?.get(c.bj) ?? (V[c.ga * 2] * (1 - c.t) + V[c.gb * 2] * c.t)
      } else if (c.bj === me && c.bi !== me && c.ny < -0.45) {
        n++
        vx += surface?.get(c.bi) ?? V[c.gp * 2]
      }
    }
    this.grounded = n > 0
    // Standing on a moving platform, "standing still" means moving with it.
    // Smoothed and capped: a plank that is tipping or wobbling has fast-moving
    // particles, and chasing those would fling the jelly along it.
    if (n > 0) {
      const target = Math.max(-12, Math.min(12, vx / n))
      this.groundVx += (target - this.groundVx) * 0.25
    } else {
      this.groundVx *= 0.9
    }
  }

  /** Something threw the jelly: it is not a jump, so letting go of jump must not cut it short. */
  launched(): void {
    this.rising = false
    this.sinceGround = 1
  }

  /** Apply input. Call once per frame, before the world steps. */
  update(input: Input, dt: number): void {
    const v = { x: 0, y: 0 }
    this.velocity(v)

    // landing thump
    if (this.grounded && this.sinceGround > 0.08 && this.lastVy < -4) {
      this.impact = Math.min(1, -this.lastVy / 16)
    }
    this.impact = Math.max(0, this.impact - dt * 4)
    this.lastVy = v.y

    this.sinceGround = this.grounded || this.afloat ? 0 : this.sinceGround + dt
    this.sinceJumpPress = input.jumpPressed ? 0 : this.sinceJumpPress + dt
    if (input.move !== 0) this.facing = input.move

    // run
    // swimming is air control, not running
    const onGround = this.sinceGround < 0.08 && (this.grounded || !this.afloat)
    const accel = (onGround ? TUNING.groundAccel : TUNING.airAccel) * dt
    // everything below is relative to whatever the jelly is standing on
    const base = onGround ? this.groundVx : 0
    if (input.move !== 0) {
      const want = input.move * TUNING.maxSpeed + base
      const dv = want - v.x
      // never brake a jelly that is already faster than it could run (a launch, a slope)
      if (dv * input.move > 0) this.push(Math.max(-accel, Math.min(accel, dv)), 0)
    } else {
      if (onGround) {
        // Stop. A round jelly rolls, and rolling does not stop on its own, so
        // the spin is bled off along with the drift.
        this.push(Math.max(-accel * 0.7, Math.min(accel * 0.7, base - v.x)), 0)
        const b = this.body
        const keep = Math.max(0, 1 - dt * 14)
        for (let i = 0; i < b.n; i++) {
          if (b.invMass[i] === 0) continue
          b.v[i * 2] = v.x + (b.v[i * 2] - v.x) * keep
          b.v[i * 2 + 1] = v.y + (b.v[i * 2 + 1] - v.y) * keep
        }
      }
    }

    // jump: remembered briefly on both sides, so a press just before landing or
    // just after stepping off a ledge still works
    if (this.sinceJumpPress < TUNING.buffer && this.sinceGround < TUNING.coyote) {
      this.push(0, TUNING.jumpSpeed - Math.min(v.y, TUNING.jumpSpeed))
      this.sinceJumpPress = 1
      this.sinceGround = 1
      this.rising = true
      this.grounded = false
    } else if (this.rising) {
      if (v.y <= 0) this.rising = false
      else if (!input.jump) {
        // let go early: a short hop
        this.push(0, -v.y * (1 - TUNING.jumpCut))
        this.rising = false
      }
    }

    // Growing back to full size shoves against the floor, and on its own that
    // shove is a launch of anything from a hop to several body heights. It is
    // not a jump the player asked for, so it is not allowed to become one.
    const regrowing = !input.squish && this.body.pressure < TUNING.restPressure - 0.03
    if (regrowing && !this.rising) {
      this.velocity(v)
      if (v.y > 0.8) this.push(0, 0.8 - v.y)
    }

    // In water, squishing small is how the jelly dives: it gives up volume, so it
    // sinks — and it paddles down as well, so the dive is brisk, not a slow settle.
    if (input.squish && this.afloat) {
      this.velocity(v)
      if (v.y > -5) this.push(0, -26 * dt)
    }

    // squish
    this.body.pressureTarget = input.squish ? TUNING.squishPressure : TUNING.restPressure
    const target = input.squish ? 1 : 0
    this.squish += (target - this.squish) * Math.min(1, dt * 12)
  }
}
