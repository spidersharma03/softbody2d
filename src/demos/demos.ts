/**
 * The sandbox's demo set: small scenes that each show one thing the engine does.
 *
 * Nothing here touches the DOM, so the same scenes run in the browser and in the
 * headless check (`npm run demos`), which steps every one of them under the
 * overlap audit. A demo only uses what a game may use: it builds bodies and
 * joints, and between steps it edits velocities, rest lengths, pressure targets
 * and the velocity of fixed bodies.
 */
import { DistanceKind } from '../core/constraints/DistanceSet'
import { SoftBody } from '../core/SoftBody'
import { World, type Bounds, type WorldParams } from '../core/World'
import { Water } from '../game/Water'
import { biped, blob, box, disk, lobed, polygon, regular, rotated, type Shape } from '../geom/shapes'

export const C = {
  blue: 0x6ea8ff, orange: 0xffb454, green: 0x74d99f, pink: 0xff7a9c, violet: 0xb490ff, cyan: 0x5fd8e0,
  red: 0xff6b5e, yellow: 0xffd95a, white: 0xe8eef8, steel: 0x66728a,
}
const PAL = [C.blue, C.orange, C.green, C.pink, C.violet, C.cyan]
const pal = (i: number) => PAL[((i % PAL.length) + PAL.length) % PAL.length]

interface Make {
  color?: number
  density?: number
  alpha?: number
  beta?: number
  /** cluster side as a fraction of the body; 0 is one global cluster */
  cluster?: number
  fixed?: boolean
  layer?: number
  group?: number
  gravity?: number
  pressure?: number
  vx?: number
  vy?: number
}

export interface DemoCtx {
  world: World
  /** keys held down, lower case (`arrowleft`, `e`, …) */
  keys: Set<string>
  /** seconds since the demo was loaded */
  time: number
  /** set by a demo that has liquid in it */
  water: Water | null
  rnd(): number
  add(shape: Shape, o?: Make): SoftBody
}

export interface Demo {
  name: string
  group: string
  blurb: string
  hint?: string
  bounds?: Bounds
  params?: Partial<WorldParams>
  /** Build the scene. May return a function that runs before every step. */
  build(c: DemoCtx): void | ((dt: number) => void)
}

/**
 * For things that are meant to stand. At the sandbox defaults a body is inflated
 * to 108% of its area and free to shear, which is right for jelly and wrong for
 * a brick: a pile of them spreads at the base and buckles within half a minute.
 */
const FIRM: Partial<WorldParams> = { pressure: 1, beta: 0.3 }

const ROOM: Bounds = { minX: -14, maxX: 14, minY: 0, maxY: 16 }

// ------------------------------------------------------------------- helpers

/** Local index of the particle of `b` nearest a point. */
function near(b: SoftBody, x: number, y: number): number {
  let best = 0, bd = Infinity
  for (let i = 0; i < b.n; i++) {
    const d = (b.x[i * 2] - x) ** 2 + (b.x[i * 2 + 1] - y) ** 2
    if (d < bd) { bd = d; best = i }
  }
  return best
}

function centre(b: SoftBody): { x: number; y: number } {
  let x = 0, y = 0
  for (let i = 0; i < b.n; i++) { x += b.x[i * 2]; y += b.x[i * 2 + 1] }
  return { x: x / b.n, y: y / b.n }
}

/** A point to hang things from: fixed, and on no collision layer. */
const peg = (c: DemoCtx, x: number, y: number) => c.add(regular(x, y, 0.14, 6), { fixed: true, layer: 0, color: C.steel })

const wall = (c: DemoCtx, shape: Shape, o: Make = {}) => c.add(shape, { fixed: true, color: C.steel, ...o })

/** Turn a wheel: nudge its rim toward spinning at `omega` about its hub (particle 0). */
function spin(wheel: SoftBody, omega: number, gain: number): void {
  const hx = wheel.x[0], hy = wheel.x[1], hvx = wheel.v[0], hvy = wheel.v[1]
  for (let i = 1; i < wheel.n; i++) {
    const rx = wheel.x[i * 2] - hx, ry = wheel.x[i * 2 + 1] - hy
    wheel.v[i * 2] += (hvx - omega * ry - wheel.v[i * 2]) * gain
    wheel.v[i * 2 + 1] += (hvy + omega * rx - wheel.v[i * 2 + 1]) * gain
  }
}

/** Push every free particle within `radius` of a point away from it. */
function blast(world: World, x: number, y: number, radius: number, speed: number): void {
  for (const b of world.bodies) {
    for (let i = 0; i < b.n; i++) {
      if (b.invMass[i] === 0) continue
      const dx = b.x[i * 2] - x, dy = b.x[i * 2 + 1] - y
      const d = Math.hypot(dx, dy)
      if (d >= radius || d < 1e-6) continue
      const k = (1 - d / radius) * speed / d
      b.v[i * 2] += dx * k
      b.v[i * 2 + 1] += dy * k
    }
  }
}

/** Do something every `period` seconds. */
function every(period: number, fn: () => void): (dt: number) => void {
  let acc = 0
  return dt => { acc += dt; while (acc >= period) { acc -= period; fn() } }
}

// --------------------------------------------------------------------- demos

export const DEMOS: Demo[] = [
  // ------------------------------------------------------------- stacking
  {
    name: 'Pyramid', group: 'Stacking',
    params: FIRM,
    blurb: 'Forty-five boxes at rest. Every one is a deformable body, with the extra pressure off and shear held back so the pile stands.',
    hint: 'Drag a box out of the bottom row.',
    build(c) {
      for (let r = 0; r < 9; r++) {
        for (let i = 0; i < 9 - r; i++) {
          c.add(box((i - (8 - r) / 2) * 1.36, 0.7 + r * 1.28, 1.2, 1.2, 3, 3), { color: pal(r), alpha: 0.8 })
        }
      }
    },
  },
  {
    name: 'Towers', group: 'Stacking',
    params: FIRM,
    blurb: 'Two columns of firm boxes. A column of soft bodies is a soft column: turn the pressure or β slider up and watch it buckle.',
    hint: 'Throw the ball at one.',
    build(c) {
      for (let i = 0; i < 5; i++) c.add(box(-4, 0.77 + i * 1.46, 2.6, 1.4, 4, 3), { color: pal(i), alpha: 1 })
      for (let i = 0; i < 5; i++) c.add(box(4, 1.07 + i * 2.06, 2, 2, 4, 4), { color: pal(i + 2), alpha: 1 })
      c.add(disk(-11, 1, 0.9, 18), { color: C.white, density: 3, alpha: 0.9 })
    },
  },
  {
    name: 'Wrecking ball', group: 'Stacking',
    params: FIRM,
    blurb: 'A heavy ball on a rigid link swings into a brick wall.',
    hint: 'Catch the ball and swing it again.',
    build(c) {
      for (let r = 0; r < 9; r++) {
        for (let k = 0; k < 5; k++) {
          c.add(box(4.2 + k * 1.58 + (r % 2 ? 0.79 : 0), 0.42 + r * 0.81, 1.5, 0.75, 3, 2), { color: pal(r + k), alpha: 0.85 })
        }
      }
      const anchor = peg(c, -1, 15)
      const ball = c.add(disk(-9.5, 9, 1.4, 18), { color: C.white, density: 5, alpha: 0.95 })
      c.world.addDistance(anchor, 0, ball, 0)
    },
  },
  {
    name: 'Dominoes', group: 'Stacking',
    params: FIRM,
    blurb: 'A thrown ball starts a row of thin, tall bodies falling into each other.',
    build(c) {
      for (let i = 0; i < 13; i++) c.add(box(-8.5 + i * 1.55, 1.26, 0.5, 2.4, 2, 6), { color: pal(i), alpha: 0.92 })
      c.add(disk(-12.6, 2.7, 0.8, 16), { color: C.white, density: 3, alpha: 0.9, vx: 8 })
    },
  },
  {
    name: 'Concave pile', group: 'Stacking',
    blurb: 'Peanuts, clovers and two-legged shapes. Contacts are particle against outline edge, so dents and notches interlock.',
    build(c) {
      let k = 0
      for (let r = 0; r < 4; r++) {
        for (let i = 0; i < 5; i++, k++) {
          const x = -9 + i * 4.5 + (r % 2) * 0.8, y = 2 + r * 3.3
          const shape = k % 3 === 0 ? lobed(x, y, 1.05, 2 + (k % 2), 0.36, 28, k) : k % 3 === 1 ? biped(x, y, 1.25) : blob(x, y, 1.05, 24, 0.26, k)
          c.add(shape, { color: pal(k) })
        }
      }
    },
  },
  {
    name: 'Overfill', group: 'Stacking',
    blurb: 'Bodies keep arriving in a bin with no room left. A new body that does not fit starts small and grows into whatever space there is.',
    bounds: { minX: -6, maxX: 6, minY: 0, maxY: 10 },
    build(c) {
      let made = 0
      return every(0.18, () => {
        if (made >= 70) return
        c.add(disk(-4.6 + c.rnd() * 9.2, 1.4 + c.rnd() * 7.2, 0.5 + c.rnd() * 0.35, 14), { color: pal(made++), alpha: 0.35 })
      })
    },
  },

  // --------------------------------------------------------------- joints
  {
    name: 'Chains', group: 'Joints',
    blurb: 'Rigid links, hub to hub. Each chain carries a different load from a fixed top link.',
    build(c) {
      const loads = [(x: number, y: number) => box(x, y, 1.8, 1.4, 4, 3), (x: number, y: number) => disk(x, y, 1.1, 18), (x: number, y: number) => biped(x, y, 1.3)]
      ;[-8, 0, 8].forEach((x0, k) => {
        const n = 4 + k * 2, ang = 0.9, dx = Math.sin(ang) * 1.25, dy = -Math.cos(ang) * 1.25
        let prev = c.add(disk(x0, 15, 0.42, 12), { fixed: true, color: C.steel })
        for (let i = 1; i <= n; i++) {
          const link = c.add(disk(x0 + dx * i, 15 + dy * i, 0.42, 12), { color: pal(k), alpha: 0.9 })
          c.world.addDistance(prev, 0, link, 0)
          prev = link
        }
        const load = c.add(loads[k](x0 + dx * (n + 1.9), 15 + dy * (n + 1.9)), { color: pal(k + 3), density: 2 })
        c.world.addDistance(prev, 0, load, near(load, x0 + dx * n, 15 + dy * n))
      })
    },
  },
  {
    name: 'Rope bridge', group: 'Joints',
    blurb: 'Planks joined end to end between two fixed posts, sagging under what lands on them.',
    build(c) {
      const planks: SoftBody[] = []
      for (let i = 0; i < 12; i++) planks.push(c.add(box(-9.9 + i * 1.8, 8, 1.5, 0.5, 3, 2), { color: C.orange, alpha: 0.9 }))
      const first = planks[0], last = planks[11]
      for (let i = 0; i < first.n; i++) if (first.x[i * 2] < -10.6) first.setPinned(i, true)
      for (let i = 0; i < last.n; i++) if (last.x[i * 2] > 10.6) last.setPinned(i, true)
      for (let i = 1; i < 12; i++) {
        const a = planks[i - 1], b = planks[i]
        c.world.addDistance(a, near(a, a.maxX + 9, 8), b, near(b, -99, 8))
      }
      c.add(disk(-4, 11, 1, 18), { color: C.blue, density: 2 })
      c.add(box(2, 11, 1.8, 1.4, 4, 3), { color: C.green, density: 2 })
      c.add(biped(6, 12.5, 1.2), { color: C.pink })
    },
  },
  {
    name: "Newton's cradle", group: 'Joints',
    blurb: 'Five stiff balls on rigid strings, with restitution turned up. Soft bodies lose a little on every click.',
    params: { restitution: 0.95, damping: 0, friction: 0.05 },
    build(c) {
      for (let i = 0; i < 5; i++) {
        const px = (i - 2) * 1.86, L = 7
        const a = i === 0 ? 1.0 : 0
        const anchor = peg(c, px, 13.5)
        const ball = c.add(disk(px - Math.sin(a) * L, 13.5 - Math.cos(a) * L, 0.9, 18), { color: pal(i), density: 2, alpha: 0.97 })
        c.world.addDistance(anchor, 0, ball, 0)
      }
    },
  },
  {
    name: 'Pulley', group: 'Joints',
    blurb: 'A rope over two fixed wheels. What one side gives up the other takes: the heavy crate goes down and lifts the light one.',
    hint: 'Pull the light crate down.',
    build(c) {
      const heavy = c.add(box(-4, 9, 2.2, 2.2, 4, 4), { color: C.orange, density: 2 })
      const light = c.add(box(4, 1.2, 2.2, 2.2, 4, 4), { color: C.blue })
      c.world.addPulley(heavy, near(heavy, -4, 99), light, near(light, 4, 99), -4, 14.5, 4, 14.5)
      const a = c.add(box(-10.5, 1.0, 1.8, 1.8, 3, 3), { color: C.green })
      const b = c.add(box(10.5, 1.0, 1.8, 1.8, 3, 3), { color: C.green })
      c.world.addPulley(a, near(a, -10.5, 99), b, near(b, 10.5, 99), -10.5, 12, 10.5, 12)
      c.add(disk(-10.5, 6, 0.8, 16), { color: C.pink, density: 2 })
    },
  },
  {
    name: 'Ragdolls', group: 'Joints',
    blurb: 'Six bodies each, jointed at the neck, shoulders and hips, with one-way spacers that keep a limb from folding into the torso. The parts of one doll share a collision group, so they overlap at the joints and still collide with everything else.',
    build(c) {
      for (let k = 0; k < 4; k++) wall(c, box(-12 + k * 4, (4 - k) * 0.65, 4, (4 - k) * 1.3, 4, 2))
      const doll = (x: number, y: number, group: number, color: number) => {
        const o = { group, color, alpha: 0.9 }
        const k = 1.5
        const torso = c.add(box(x, y, 0.9 * k, 1.5 * k, 3, 4), o)
        const head = c.add(disk(x, y + 1.25 * k, 0.42 * k, 10), { ...o, color: C.white })
        c.world.addDistance(head, 0, torso, near(torso, x - 0.45 * k, y + 0.75 * k))
        c.world.addDistance(head, 0, torso, near(torso, x + 0.45 * k, y + 0.75 * k))
        const spacer = (a: SoftBody, ia: number, b: SoftBody, ib: number, keep: number) => {
          const d = Math.hypot(a.x[ia * 2] - b.x[ib * 2], a.x[ia * 2 + 1] - b.x[ib * 2 + 1])
          c.world.addDistance(a, ia, b, ib, { kind: DistanceKind.Min, rest: d * keep })
        }
        const feet: [SoftBody, number][] = []
        for (const s of [-1, 1]) {
          const arm = c.add(box(x + s * 0.95 * k, y + 0.5 * k, 0.9 * k, 0.3 * k, 3, 1), o)
          c.world.addDistance(arm, near(arm, x + s * 0.5 * k, y + 0.5 * k), torso, near(torso, x + s * 0.45 * k, y + 0.5 * k))
          // a limb may swing, but its far end stays out of the torso
          spacer(arm, near(arm, x + s * 1.4 * k, y + 0.5 * k), torso, near(torso, x - s * 0.45 * k, y), 0.75)
          const leg = c.add(box(x + s * 0.25 * k, y - 1.45 * k, 0.34 * k, 1.2 * k, 1, 4), o)
          c.world.addDistance(leg, near(leg, x + s * 0.25 * k, y - 0.85 * k), torso, near(torso, x + s * 0.25 * k, y - 0.75 * k))
          const foot = near(leg, x + s * 0.25 * k, y - 2.05 * k)
          spacer(leg, foot, torso, near(torso, x, y + 0.75 * k), 0.75)
          feet.push([leg, foot])
        }
        spacer(feet[0][0], feet[0][1], feet[1][0], feet[1][1], 0.9)
      }
      doll(-11.5, 9.5, 11, C.blue)
      doll(-7, 10, 12, C.orange)
      doll(-2.5, 8, 13, C.green)
      doll(2, 6.5, 14, C.pink)
    },
  },
  {
    name: 'Net', group: 'Joints',
    blurb: 'Sixty-five small bodies tied by ropes, which only act when taut. Hung from its top corners, the net catches what falls in.',
    build(c) {
      const cols = 13, rows = 5, node: SoftBody[][] = []
      for (let r = 0; r < rows; r++) {
        node.push([])
        for (let k = 0; k < cols; k++) {
          const b = c.add(disk((k - 6) * 1.0, 11 - r, 0.26, 8), { color: C.cyan, alpha: 0.9, fixed: r === 0 && k % 12 === 0 })
          node[r].push(b)
          if (k > 0) c.world.addDistance(node[r][k - 1], 0, b, 0, { kind: DistanceKind.Max, rest: 1.14 })
          if (r > 0) c.world.addDistance(node[r - 1][k], 0, b, 0, { kind: DistanceKind.Max, rest: 1.14 })
        }
      }
      for (let i = 0; i < 5; i++) c.add(disk(-4 + i * 2, 13.6, 0.8, 16), { color: pal(i), density: 2 })
    },
  },
  {
    name: 'Catapult', group: 'Joints',
    blurb: 'A plank hinged on a fixed wedge. A heavy ball lands on one end and the crate leaves from the other.',
    build(c) {
      const wedge = wall(c, polygon([-0.9, 0, 0.9, 0, 0, 1.6]))
      const plank = c.add(box(0, 1.95, 11, 0.45, 12, 2), { color: C.orange, alpha: 0.95 })
      c.world.addDistance(plank, near(plank, 0, 1.7), wedge, near(wedge, 0, 1.6))
      c.add(box(-4.7, 2.8, 1, 1, 3, 3), { color: C.blue, density: 0.6 })
      c.add(disk(4.5, 9, 1.3, 18), { color: C.white, density: 3, alpha: 0.9 })
    },
  },
  {
    name: 'Balloons', group: 'Joints',
    blurb: 'Bodies with negative gravity, over-inflated and tied to a crate with ropes. Enough of them carry it off.',
    hint: 'Drag a balloon away, or pull the crate back down.',
    build(c) {
      const crate = c.add(box(0, 1.1, 2, 2, 4, 4), { color: C.orange })
      for (let i = 0; i < 6; i++) {
        const x = (i - 2.5) * 2.1, y = 6 + (i % 2) * 1.9
        const b = c.add(disk(x, y, 0.95, 18), { color: pal(i), gravity: -0.55, alpha: 0.25, pressure: 1.25 })
        c.world.addDistance(b, near(b, x, y - 9), crate, near(crate, x * 0.4, 9), { kind: DistanceKind.Max })
      }
      for (let i = 0; i < 3; i++) c.add(disk(-11 + i * 11, 2, 0.8, 16), { color: pal(i + 3), gravity: -0.3, alpha: 0.25, pressure: 1.25 })
    },
  },

  // --------------------------------------------------------------- motors
  {
    name: 'Car', group: 'Motion',
    blurb: 'A chassis on two soft wheels, each held by two sprung links to its hub. The motor is nothing but a nudge to the rim velocities between steps.',
    hint: '← → to drive. Left alone, it drives itself.',
    bounds: { minX: -18, maxX: 18, minY: 0, maxY: 13 },
    build(c) {
      wall(c, polygon([-9, 0, -6, 1.1, -3, 0]))
      wall(c, polygon([0, 0, 4.5, 1.5, 6.5, 1.5, 11, 0]))
      wall(c, polygon([12, 0, 13.2, 0.55, 14.4, 0]))
      for (let i = 0; i < 3; i++) c.add(box(15.5 + i * 0.8, 0.45, 0.7, 0.7, 2, 2), { color: pal(i), density: 0.4 })
      const o = { group: 5, alpha: 0.9 }
      const chassis = c.add(box(-14, 1.8, 3.4, 0.8, 6, 2), { ...o, color: C.red, density: 2 })
      const wheels = [-15.2, -12.8].map(x => {
        const w = c.add(disk(x, 0.82, 0.75, 16), { ...o, color: C.white, alpha: 0.8 })
        for (const s of [-0.57, 0.57]) c.world.addDistance(w, 0, chassis, near(chassis, x + s, 1.4), { compliance: 0.0004 })
        return w
      })
      let dir = 1
      return () => {
        const x = centre(chassis).x
        if (x > 13) dir = -1
        if (x < -15) dir = 1
        const drive = c.keys.has('arrowright') ? 1 : c.keys.has('arrowleft') ? -1 : dir
        for (const w of wheels) spin(w, -drive * 6, 0.3)
      }
    },
  },
  {
    name: 'Muscles', group: 'Motion',
    blurb: 'Each table stands on four links whose rest lengths are wound short, slowly, and then let go at once. A link with a changing rest length is a muscle.',
    build(c) {
      const tables = [-8, 0, 8].map((x, k) => {
        const o = { group: 20 + k }
        const base = c.add(box(x, 0.31, 3.2, 0.5, 6, 1), { ...o, fixed: true, color: C.steel })
        const top = c.add(box(x, 2.4, 3.6, 0.5, 6, 2), { ...o, color: C.violet, alpha: 0.95 })
        // a truss: two uprights and two diagonals, all of them muscles
        const links = [[-1.6, -1.8], [1.6, 1.8], [-1.6, 1.8], [1.6, -1.8]].map(([fx, bx]) => {
          const fi = near(base, x + fx, 0.56), bi = near(top, x + bx, 2.15)
          const rest = Math.hypot(base.x[fi * 2] - top.x[bi * 2], base.x[fi * 2 + 1] - top.x[bi * 2 + 1])
          return { id: c.world.addDistance(base, fi, top, bi, { compliance: 0.0001 }), rest }
        })
        c.add(k === 1 ? box(x, 3.3, 1.2, 1.2, 3, 3) : disk(x, 3.4, 0.7, 16), { color: pal(k) })
        return { links, phase: k * 0.7, period: 2.4 + k * 0.3 }
      })
      return () => {
        for (const h of tables) {
          const t = (c.time + h.phase) % h.period
          const wound = h.period - 0.5
          const k = t < wound ? 1 - 0.28 * Math.min(1, t / (wound - 0.4)) : 1.1
          for (const l of h.links) c.world.setDistanceRest(l.id, l.rest * k)
        }
      }
    },
  },
  {
    name: 'Platforms', group: 'Motion',
    blurb: 'Fixed bodies given a velocity. They move inside the step, so contacts see them coming and friction carries the load.',
    build(c) {
      const lift = wall(c, box(-8, 1, 4.5, 0.5, 5, 1), { color: C.violet })
      const shuttle = wall(c, box(2, 7, 4.5, 0.5, 5, 1), { color: C.violet })
      lift.kinematic = { vx: 0, vy: 2 }
      shuttle.kinematic = { vx: 2.5, vy: 0 }
      c.add(box(-8.8, 2, 1.3, 1.3, 3, 3), { color: C.orange })
      c.add(disk(-7.3, 2.1, 0.7, 16), { color: C.blue })
      c.add(box(1.4, 8, 1.3, 1.3, 3, 3), { color: C.green })
      c.add(biped(3, 8.4, 1.1), { color: C.pink })
      return () => {
        const ly = centre(lift).y, sx = centre(shuttle).x
        if (ly > 10.5) lift.kinematic!.vy = -2
        if (ly < 1) lift.kinematic!.vy = 2
        if (sx > 10) shuttle.kinematic!.vx = -2.5
        if (sx < -1) shuttle.kinematic!.vx = 2.5
      }
    },
  },
  {
    name: 'Press', group: 'Motion',
    blurb: 'A piston comes down on six bodies and squeezes them to two thirds of their height. They flatten into each other and nothing overlaps.',
    bounds: { minX: -6, maxX: 6, minY: 0, maxY: 12 },
    build(c) {
      for (let i = 0; i < 6; i++) {
        const x = -3.9 + (i % 3) * 3.9, y = 1.2 + Math.floor(i / 3) * 2.3
        c.add(i % 2 ? box(x, y, 2, 2, 5, 5) : disk(x, y, 1.05, 22), { color: pal(i), alpha: 0.3 })
      }
      const piston = wall(c, box(0, 10.4, 11.5, 1.2, 12, 2), { color: C.violet })
      piston.kinematic = { vx: 0, vy: -1 }
      let hold = 0
      return dt => {
        const bottom = centre(piston).y - 0.6
        const k = piston.kinematic!
        if (k.vy < 0 && bottom < 2.7) { k.vy = 0; hold = 1.2 }
        else if (k.vy > 0 && bottom > 9.6) { k.vy = 0; hold = 1 }
        else if (k.vy === 0 && (hold -= dt) <= 0) k.vy = bottom < 6 ? 1.4 : -1
      }
    },
  },
  {
    name: 'Shaker', group: 'Motion',
    blurb: 'A tray driven from side to side with a dozen balls in it.',
    build(c) {
      const parts = [box(0, 2, 12, 0.5, 12, 1), box(-5.75, 4.05, 0.5, 3.6, 1, 6), box(5.75, 4.05, 0.5, 3.6, 1, 6)].map(s => wall(c, s, { color: C.violet }))
      for (const p of parts) p.kinematic = { vx: 0, vy: 0 }
      for (let i = 0; i < 14; i++) c.add(disk(-4.4 + (i % 7) * 1.45, 3 + Math.floor(i / 7) * 1.4, 0.6, 14), { color: pal(i) })
      return () => { for (const p of parts) p.kinematic!.vx = 5 * Math.cos(c.time * 3.2) }
    },
  },

  // ------------------------------------------------------------ materials
  {
    name: 'Stiffness', group: 'Materials',
    blurb: 'The same box six times, each with the same heavy weight dropped on it. Shape-matching stiffness α runs from 4% on the left to 100% on the right.',
    build(c) {
      ;[0.04, 0.1, 0.2, 0.4, 0.7, 1].forEach((alpha, i) => {
        const x = -11.25 + i * 4.5
        c.add(box(x, 1.4, 2.7, 2.7, 6, 6), { color: pal(i), alpha })
        c.add(box(x, 5.6, 2.3, 1.1, 4, 2), { color: C.white, density: 7, alpha: 1 })
      })
    },
  },
  {
    name: 'Beams', group: 'Materials',
    blurb: 'Four beams clamped at one end. One global cluster stays straight; smaller overlapping clusters let the beam bend, more the smaller they are.',
    build(c) {
      ;[0, 0.3, 0.18, 0.1].forEach((cluster, i) => {
        const beam = c.add(box(-3, 14.5 - i * 3.4, 16, 0.8, 24, 2), { color: pal(i), alpha: 0.9, cluster })
        for (let k = 0; k < beam.n; k++) if (beam.x[k * 2] < -10.2) beam.setPinned(k, true)
      })
    },
  },
  {
    name: 'Breathing', group: 'Materials',
    blurb: 'Each body has its own pressure target, driven up and down. Pressure is an area constraint, so a crowd of them shoves for room.',
    bounds: { minX: -7, maxX: 7, minY: 0, maxY: 10 },
    build(c) {
      const cells = [] as SoftBody[]
      for (let i = 0; i < 12; i++) {
        const b = c.add(disk(-4.6 + (i % 4) * 3.05, 1.3 + Math.floor(i / 4) * 2.6, 1.1, 20), { color: pal(i), alpha: 0.5, beta: 0.2 })
        b.pressureRate = 1.5
        cells.push(b)
      }
      return () => cells.forEach((b, i) => { b.pressureTarget = 1.0 + 0.3 * Math.sin(c.time * 1.8 + i * 1.3) })
    },
  },

  // ------------------------------------------------------------ collision
  {
    name: 'Bullets', group: 'Collision',
    blurb: 'Small bodies fired at 70 units a second at standing planks and a hanging sheet. The continuous test covers the whole motion of each substep, so nothing tunnels.',
    build(c) {
      for (let i = 0; i < 3; i++) c.add(box(-3 + i * 1.6, 1.56, 0.45, 3, 2, 8), { color: pal(i), alpha: 0.9 })
      const sheet = c.add(box(6, 6.4, 0.55, 9, 2, 16), { color: C.cyan, alpha: 0.8, cluster: 0.2 })
      for (let i = 0; i < sheet.n; i++) if (sheet.x[i * 2 + 1] > 10.8) sheet.setPinned(i, true)
      const shots: SoftBody[] = []
      return every(0.9, () => {
        const s = disk(-13, 1.2 + c.rnd() * 8, 0.3, 8)
        if (!c.world.canPlace(s)) return
        shots.push(c.add(s, { color: C.yellow, density: 4, alpha: 0.95, vx: 70 }))
        if (shots.length > 10) c.world.remove(shots.shift()!)
      })
    },
  },
  {
    name: 'Galton board', group: 'Collision',
    blurb: 'Ninety balls through eighty fixed pegs into bins. Each bounce is a coin toss, and the bins fill as a bell curve.',
    bounds: { minX: -9, maxX: 9, minY: 0, maxY: 19 },
    build(c) {
      for (let r = 0; r < 8; r++) {
        for (let k = 0; k < 11; k++) {
          const x = -8 + k * 1.6 + (r % 2) * 0.8
          if (x > -8.6 && x < 8.6) wall(c, regular(x, 14.4 - r * 1.2, 0.22, 8))
        }
      }
      for (let k = 0; k <= 10; k++) wall(c, box(-8 + k * 1.6, 2.05, 0.2, 4.1, 1, 6))
      let made = 0
      return every(0.16, () => {
        if (made >= 90) return
        const s = disk((c.rnd() - 0.5) * 0.7, 18.2, 0.33, 10)
        if (c.world.canPlace(s)) { c.add(s, { color: pal(made), alpha: 0.9 }); made++ }
      })
    },
  },
  {
    name: 'Hourglass', group: 'Collision',
    blurb: 'Seventy-five balls through a gap two balls wide. They jam, arch, and let go.',
    hint: 'Poke the arch when it jams.',
    build(c) {
      wall(c, polygon([-14, 9.2, -0.95, 5, -0.95, 4.4, -14, 8.6]))
      wall(c, polygon([14, 9.2, 0.95, 5, 0.95, 4.4, 14, 8.6]))
      for (let r = 0; r < 5; r++) for (let k = 0; k < 15; k++) c.add(disk(-7.7 + k * 1.1 + (r % 2) * 0.3, 10.6 + r * 1.0, 0.44, 12), { color: pal(k + r) })
    },
  },
  {
    name: 'Noodles', group: 'Collision',
    blurb: 'Two long thin bodies stood on end among pegs. They drape and fold over themselves and each other, and self collision keeps every coil apart.',
    build(c) {
      wall(c, disk(-2.6, 5, 0.6, 12))
      wall(c, disk(2.2, 7.5, 0.6, 12))
      wall(c, disk(7, 3.5, 0.6, 12))
      c.add(rotated(box(-4, 8, 0.7, 15, 2, 30), 0.04, -4, 0.5), { color: C.orange, alpha: 0.5, cluster: 0.1 })
      c.add(rotated(box(4, 8, 0.7, 15, 2, 30), -0.05, 4, 0.5), { color: C.cyan, alpha: 0.5, cluster: 0.1 })
    },
  },
  {
    name: 'Layers', group: 'Collision',
    blurb: 'Collision filtering. Blue things only meet blue things and orange only orange; white meets both. Each shelf catches its own colour.',
    build(c) {
      wall(c, box(-5.5, 6, 9, 0.4, 9, 1), { color: C.blue, layer: 1 })
      wall(c, box(5.5, 6, 9, 0.4, 9, 1), { color: C.orange, layer: 2 })
      let made = 0
      return every(0.28, () => {
        if (made >= 48) return
        const kind = made % 3
        const s = disk(-9.5 + c.rnd() * 19, 14.8, 0.55, 14)
        // only bodies it can collide with can be in its way
        c.add(s, { color: kind === 0 ? C.blue : kind === 1 ? C.orange : C.white, layer: kind === 0 ? 1 : kind === 1 ? 2 : 3 })
        made++
      })
    },
  },
  {
    name: 'Billiards', group: 'Collision',
    blurb: 'No gravity. A cue ball breaks a rack of fifteen.',
    bounds: { minX: -12, maxX: 12, minY: 0, maxY: 12 },
    params: { gravity: 0, damping: 0.25, restitution: 0.9, friction: 0.05 },
    build(c) {
      let k = 0
      for (let r = 0; r < 5; r++) for (let i = 0; i <= r; i++) c.add(disk(4 + r * 0.93, 6 + (i - r / 2) * 1.07, 0.5, 14), { color: pal(k++), alpha: 0.95 })
      c.add(disk(-8, 6.03, 0.5, 14), { color: C.white, alpha: 0.95, vx: 30 })
    },
  },
  {
    name: 'Blast', group: 'Collision',
    blurb: 'A radial push on every particle within reach, every few seconds. Velocity is bounded by construction, so a blast scatters a pile without blowing anything up.',
    hint: 'E for a blast right now.',
    build(c) {
      for (let r = 0; r < 6; r++) for (let k = 0; k < 7; k++) c.add(box((k - 3) * 1.02, 0.5 + r * 0.98, 0.9, 0.9, 2, 2), { color: pal(r + k), alpha: 0.8 })
      let wait = 1.5, held = false
      return dt => {
        const key = c.keys.has('e')
        if ((wait -= dt) <= 0 || (key && !held)) {
          wait = 5
          let x = 0, y = 0
          for (const b of c.world.bodies) { const p = centre(b); x += p.x; y += p.y }
          blast(c.world, x / c.world.bodies.length, Math.max(0.3, y / c.world.bodies.length - 1), 7, 26)
        }
        held = key
      }
    },
  },

  // ---------------------------------------------------------------- water
  {
    name: 'Buoyancy', group: 'Water',
    blurb: 'A tank of particle water. Bodies lighter than the water float, heavier ones sink, and each is pushed by the flow around it.',
    bounds: { minX: 0, maxX: 20, minY: 0, maxY: 13 },
    build(c) {
      const w = c.water = new Water(20, 13, 2000)
      w.fill(0.1, 0.1, 19.9, 3.6)
      ;[0.3, 0.6, 0.9, 1.6, 3].forEach((density, i) => {
        const x = 2.4 + i * 3.8
        c.add(i % 2 ? disk(x, 7 + i, 0.95, 18) : box(x, 7 + i, 1.9, 1.5, 4, 3), { color: pal(i), density })
      })
      c.add(biped(17.6, 11, 1.2), { color: C.pink, density: 0.5 })
    },
  },
  {
    name: 'Dam break', group: 'Water',
    blurb: 'A column of water is let go. It runs over a ramp and carries the crates with it.',
    bounds: { minX: 0, maxX: 24, minY: 0, maxY: 13 },
    build(c) {
      const w = c.water = new Water(24, 13, 1800)
      w.fill(0.1, 0.1, 5.9, 9)
      const dam = wall(c, box(6.3, 5, 0.4, 10, 1, 10), { color: C.violet })
      wall(c, polygon([11, 0, 13.5, 1.3, 14.5, 1.3, 14.5, 0]))
      for (let i = 0; i < 4; i++) c.add(box(16.5 + i * 1.7, 0.75, 1.3, 1.3, 3, 3), { color: pal(i), density: 0.45 })
      c.add(disk(9, 0.85, 0.8, 16), { color: C.white, density: 0.5 })
      let gone = false
      return () => { if (!gone && c.time > 1.2) { gone = true; c.world.remove(dam) } }
    },
  },
]

// ---------------------------------------------------------------------- host

const NO_RECTS = new Set<SoftBody>()

/** Owns the world and runs one demo at a time. */
export class Sandbox implements DemoCtx {
  readonly world = new World()
  readonly keys = new Set<string>()
  readonly defaults: WorldParams
  water: Water | null = null
  time = 0
  index = 0
  private tick: ((dt: number) => void) | null = null
  private seed = 1

  constructor() {
    this.defaults = { ...this.world.params }
  }

  get demo(): Demo { return DEMOS[this.index] }

  rnd(): number {
    let t = (this.seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  add(shape: Shape, o: Make = {}): SoftBody {
    const b = new SoftBody(shape, { color: o.color ?? C.blue, density: o.density ?? 1, clusterFraction: o.cluster ?? 0, clusterOverlap: 0.5 })
    if (o.alpha !== undefined) b.alpha = o.alpha
    if (o.beta !== undefined) b.beta = o.beta
    if (o.layer !== undefined) b.layer = o.layer
    if (o.group !== undefined) b.group = o.group
    if (o.gravity !== undefined) b.gravityScale = o.gravity
    if (o.pressure !== undefined) b.pressureTarget = o.pressure
    this.world.add(b)
    if (o.fixed) b.pinAll()
    if (o.vx || o.vy) for (let i = 0; i < b.n; i++) { b.v[i * 2] = o.vx ?? 0; b.v[i * 2 + 1] = o.vy ?? 0 }
    b.updateAABB()
    return b
  }

  load(index: number): void {
    this.index = ((index % DEMOS.length) + DEMOS.length) % DEMOS.length
    const demo = this.demo
    this.world.clear()
    Object.assign(this.world.params, this.defaults, demo.params ?? {})
    this.world.bounds = { ...(demo.bounds ?? ROOM) }
    this.water = null
    this.time = 0
    this.seed = 1 + this.index * 7919
    this.tick = demo.build(this) ?? null
  }

  step(dt: number): void {
    this.tick?.(dt)
    this.world.step(dt)
    this.water?.step(dt, this.world.params.gravity, this.world, NO_RECTS)
    this.time += dt
  }
}
