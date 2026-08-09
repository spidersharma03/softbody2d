import { SoftBody } from './core/SoftBody'
import { AngleKind } from './core/constraints/AngleSet'
import { DistanceKind } from './core/constraints/DistanceSet'
import type { World } from './core/World'
import { box, disk, lattice, strand } from './geom/shapes'

/**
 * Scene builders.
 *
 * These exist to make each constraint type visible on its own. A constraint you
 * cannot see working is a constraint you cannot debug, and several of these
 * scenes are built so that turning one option off visibly breaks them — the
 * truss without its shear diagonals being the clearest.
 */

export interface TrussOptions {
  cols?: number
  rows?: number
  spacing?: number
  /** diagonal braces. Without them a square lattice folds flat — see below. */
  shear?: boolean
  /** angle constraints along each row and column, resisting curvature */
  bend?: boolean
  compliance?: number
  color?: number
  particleMass?: number
}

/**
 * A pin-jointed lattice: the classic demonstration of what shear bracing is for.
 *
 * A grid held only by its edge lengths is a mechanism, not a structure. Every
 * square can shear into a parallelogram at no cost, because all four edges keep
 * their length the whole way, so the tower folds flat under its own weight. One
 * diagonal per square removes that freedom: the diagonal must stretch for the
 * square to lean, and it will not. Nothing else in the model changes.
 */
export function truss(world: World, cx: number, cy: number, opts: TrussOptions = {}) {
  const cols = opts.cols ?? 4
  const rows = opts.rows ?? 7
  const spacing = opts.spacing ?? 0.85
  const shear = opts.shear ?? true
  const compliance = opts.compliance ?? 0

  const body = world.add(new SoftBody(lattice(cx, cy, cols, rows, spacing), {
    color: opts.color ?? 0x74d99f,
    particleMass: opts.particleMass ?? 0.35,
  }))
  const at = (c: number, r: number) => r * cols + c

  // structural: the grid edges
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) world.addDistance(body, at(c, r), body, at(c + 1, r), { compliance })
      if (r + 1 < rows) world.addDistance(body, at(c, r), body, at(c, r + 1), { compliance })
    }
  }
  // shear: one diagonal per cell
  if (shear) {
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c + 1 < cols; c++) {
        world.addDistance(body, at(c, r), body, at(c + 1, r + 1), { compliance })
      }
    }
  }
  // bend: hold each straight run straight
  if (opts.bend) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c + 2 < cols; c++) {
        world.addAngle(body, at(c, r), body, at(c + 1, r), body, at(c + 2, r), { compliance: 1e-4 })
      }
    }
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r + 2 < rows; r++) {
        world.addAngle(body, at(c, r), body, at(c, r + 1), body, at(c, r + 2), { compliance: 1e-4 })
      }
    }
  }

  // pin the base row to the ground
  for (let c = 0; c < cols; c++) body.setPinned(at(c, 0), true)
  return { body, at, cols, rows }
}

export interface RopeOptions {
  count?: number
  /** angle stiffness along the rope: 0 is limp, large is a stiff cable */
  bendCompliance?: number
  linkCompliance?: number
  damping?: number
  color?: number
  particleMass?: number
}

/** A rope: distance links along its length, optional angle links for stiffness. */
export function rope(
  world: World, x0: number, y0: number, x1: number, y1: number, opts: RopeOptions = {},
) {
  const count = opts.count ?? 14
  const body = world.add(new SoftBody(strand(x0, y0, x1, y1, count), {
    color: opts.color ?? 0xb490ff,
    particleMass: opts.particleMass ?? 0.2,
  }))
  for (let i = 0; i + 1 < count; i++) {
    world.addDistance(body, i, body, i + 1, {
      compliance: opts.linkCompliance ?? 0,
      damping: opts.damping ?? 0,
    })
  }
  if (opts.bendCompliance !== undefined) {
    for (let i = 0; i + 2 < count; i++) {
      world.addAngle(body, i, body, i + 1, body, i + 2, { compliance: opts.bendCompliance })
    }
  }
  return body
}

// ---------------------------------------------------------------- full scenes

/**
 * Loads must be BOLTED to a truss, never rested on it. A lattice has no
 * triangulation, so it takes part in no body-body collision — anything laid on
 * top falls straight through. Attaching with a short distance constraint is both
 * the fix and, for a tower, the more informative load anyway.
 */
function boltTo(world: World, t: ReturnType<typeof truss>, load: SoftBody, col: number, row: number): void {
  let nearest = 0
  const nx = t.body.x[t.at(col, row) * 2], ny = t.body.x[t.at(col, row) * 2 + 1]
  for (let i = 0; i < load.n; i++) {
    if (Math.hypot(load.x[i * 2] - nx, load.x[i * 2 + 1] - ny) <
        Math.hypot(load.x[nearest * 2] - nx, load.x[nearest * 2 + 1] - ny)) nearest = i
  }
  world.addDistance(t.body, t.at(col, row), load, nearest, { rest: 0.2 })
}

/** Two braced towers carrying a jointed deck, with a load dropped on it. */
export function bridgeScene(world: World): void {
  const left = truss(world, -7.5, 2.6, { cols: 2, rows: 4, spacing: 0.9, color: 0x74d99f })
  const right = truss(world, 7.5, 2.6, { cols: 2, rows: 4, spacing: 0.9, color: 0x74d99f })

  const planks: SoftBody[] = []
  const count = 9
  for (let i = 0; i < count; i++) {
    planks.push(world.add(new SoftBody(box(-6 + i * 1.5, 4.5, 1.3, 0.4, 3, 2), { color: 0x6ea8ff })))
  }
  const rightmost = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2] > b.x[k * 2]) k = i; return k }
  const leftmost = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2] < b.x[k * 2]) k = i; return k }

  for (let i = 1; i < count; i++) {
    world.addDistance(planks[i - 1], rightmost(planks[i - 1]), planks[i], leftmost(planks[i]), { rest: 0.25 })
  }
  // anchor the deck to the tower tops
  world.addDistance(left.body, left.at(1, left.rows - 1), planks[0], leftmost(planks[0]), { rest: 0.4 })
  world.addDistance(right.body, right.at(0, right.rows - 1), planks[count - 1], rightmost(planks[count - 1]), { rest: 0.4 })

  world.add(new SoftBody(disk(0, 11, 1.1, 18), { color: 0xff7a9c, density: 3 }))
}

/**
 * Braced tower beside an unbraced one, each carrying the same off-centre load.
 *
 * This is the shear demonstration, and both details matter. The load must be
 * OFF-CENTRE: a symmetric load on a symmetric lattice gives it no reason to
 * lean, so the shear mode is never excited and both towers stand. And it must be
 * bolted on, not rested on. With both, the braced tower keeps its full height
 * while the unbraced one folds flat — every square shearing into a parallelogram
 * at no cost, because all four edges keep their length the whole way.
 */
export function towerScene(world: World): void {
  const braced = truss(world, -4.5, 4.2, { cols: 3, rows: 8, spacing: 0.9, shear: true, color: 0x74d99f })
  const bare = truss(world, 4.5, 4.2, { cols: 3, rows: 8, spacing: 0.9, shear: false, color: 0xff7a9c })
  const a = world.add(new SoftBody(box(-2.9, 8.8, 1.8, 1.4, 4, 3), { color: 0x6ea8ff, density: 5 }))
  const b = world.add(new SoftBody(box(6.1, 8.8, 1.8, 1.4, 4, 3), { color: 0x6ea8ff, density: 5 }))
  boltTo(world, braced, a, braced.cols - 1, braced.rows - 1)
  boltTo(world, bare, b, bare.cols - 1, bare.rows - 1)
}

/** A block and tackle: a light load lifted by a heavy one at 3:1 advantage. */
export function pulleyScene(world: World): void {
  const mount = world.add(new SoftBody(box(0, 13.2, 9, 0.5, 6, 2), { color: 0x8f8f86 }))
  for (let i = 0; i < mount.n; i++) mount.setPinned(i, true)

  const leftAnchor = (() => { let k = 0; for (let i = 0; i < mount.n; i++) if (mount.x[i * 2] < mount.x[k * 2]) k = i; return k })()
  const rightAnchor = (() => { let k = 0; for (let i = 0; i < mount.n; i++) if (mount.x[i * 2] > mount.x[k * 2]) k = i; return k })()

  // Mechanical advantage lives on the RATIO side. With ratio r, that side feels r
  // times the tension and moves 1/r as far, so it is where the load goes and the
  // plain side is where the effort goes. Here a 1x effort lifts a 2.5x load,
  // because 2.5 < 3, and the load rises a third as fast as the effort descends.
  const effort = world.add(new SoftBody(box(-4, 9, 1.6, 1.6, 4, 4), { color: 0x5fd8e0, density: 1 }))
  const load = world.add(new SoftBody(box(4, 9, 1.6, 1.6, 4, 4), { color: 0xff7a9c, density: 2.5 }))

  const top = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2 + 1] > b.x[k * 2 + 1]) k = i; return k }
  world.addPulley(effort, top(effort), mount, leftAnchor, load, top(load), mount, rightAnchor, { ratio: 3 })
}

/**
 * Four cantilevers of increasing bend stiffness, clamped at the wall.
 *
 * Horizontal on purpose. A rope hung vertically is pulled straight by gravity
 * whether or not it has any bend stiffness at all, so a vertical test shows
 * nothing — all four hang identically straight. Held out sideways, the
 * difference is the whole picture: the limp one falls to the floor, the stiffest
 * barely droops.
 */
export function ropeScene(world: World): void {
  const wall = world.add(new SoftBody(box(-8.4, 8, 1.2, 9, 2, 6), { color: 0x8f8f86 }))
  for (let i = 0; i < wall.n; i++) wall.setPinned(i, true)

  const stiffness: (number | undefined)[] = [undefined, 1e-2, 1e-4, 1e-6]
  const colours = [0xb490ff, 0x6ea8ff, 0x74d99f, 0xffb454]
  stiffness.forEach((bendCompliance, k) => {
    const y = 11.2 - k * 1.9
    const r = rope(world, -7.6, y, 0.4, y, {
      count: 14, bendCompliance, color: colours[k], damping: 0.1,
    })
    // clamp the first TWO particles: one pin fixes position but leaves the rope
    // free to pivot, which is a hinge, not a clamp.
    r.setPinned(0, true)
    r.setPinned(1, true)
  })
}

/** A stack of soft blocks, plus a swinging wrecking ball on a stiff rope. */
export function stackScene(world: World): void {
  for (let i = 0; i < 6; i++) {
    world.add(new SoftBody(box(3.5, 1.2 + i * 1.35, 2.6 - i * 0.15, 1.2, 4, 3), {
      color: [0x6ea8ff, 0xffb454, 0x74d99f, 0xff7a9c, 0xb490ff, 0x5fd8e0][i],
    }))
  }
  const pivot = world.add(new SoftBody(box(-6, 12.6, 1.2, 0.5, 3, 2), { color: 0x8f8f86 }))
  for (let i = 0; i < pivot.n; i++) pivot.setPinned(i, true)

  const ball = world.add(new SoftBody(disk(-6, 5.5, 1.1, 18), { color: 0xff7a9c, density: 8 }))
  // A max-distance link: the rope pulls when taut and does nothing when slack.
  world.addDistance(pivot, 0, ball, 1, { rest: 7, kind: DistanceKind.Max })
  // give it a sideways shove so it swings into the stack
  for (let i = 0; i < ball.n; i++) ball.x[i * 2] -= 3.2
}

/** A jointed arm whose elbow can only bend one way — the angle-limit demo. */
export function armScene(world: World): void {
  const base = world.add(new SoftBody(box(-6, 8, 1.4, 1.4, 3, 3), { color: 0x8f8f86 }))
  for (let i = 0; i < base.n; i++) base.setPinned(i, true)

  const upper = world.add(new SoftBody(box(-3.6, 8, 3.4, 0.7, 6, 2), { color: 0x6ea8ff }))
  const fore = world.add(new SoftBody(box(0.4, 8, 3.4, 0.7, 6, 2), { color: 0xffb454 }))

  const leftmost = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2] < b.x[k * 2]) k = i; return k }
  const rightmost = (b: SoftBody) => { let k = 0; for (let i = 0; i < b.n; i++) if (b.x[i * 2] > b.x[k * 2]) k = i; return k }

  const shoulder = leftmost(upper)
  const elbowU = rightmost(upper)
  const elbowF = leftmost(fore)

  world.addPin(base, rightmost(base), upper, shoulder)
  world.addPin(upper, elbowU, fore, elbowF)

  // The elbow may fold one way but not hyperextend the other. The angle measured
  // is the TURN from the upper arm onto the forearm, which is 0 when the arm is
  // straight, so the stop sits at 0 and the limit is simply "never turn negative".
  //
  // Limits hold at rest and overshoot transiently under impact, which is normal
  // for a position-based solver. They are also only meaningful within ±π of rest:
  // a joint driven right past π wraps and escapes out the far side.
  world.addAngle(upper, shoulder, fore, elbowF, fore, rightmost(fore), {
    rest: 0, kind: AngleKind.Min,
  })
  world.add(new SoftBody(disk(2.4, 12, 0.9, 16), { color: 0xff7a9c, density: 4 }))
}
