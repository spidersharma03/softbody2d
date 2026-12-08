/**
 * Level checks. Run with `npm run levels`.
 *
 * Every level must (1) be built without anything overlapping, (2) keep the
 * engine's promises while it is played, and (3) actually be winnable — which is
 * proved by a scripted bot that plays it through with the same inputs a person
 * has. A level the bot cannot finish is a level nobody should be shipped.
 */
import type { SoftBody } from '../core/SoftBody'
import { Level } from '../game/Level'
import { LEVELS } from '../game/levels'
import type { Input } from '../game/Player'
import { audit, problems } from './audit'

interface S {
  lv: Level
  x: number; y: number; vx: number; vy: number
  grounded: boolean
  /** frames spent in the current phase */
  t: number
  cx(b: SoftBody): number
  cy(b: SoftBody): number
  dyn(kind: string, n?: number): SoftBody
  slab(kind: string, n?: number): SoftBody
}
type Act = { move?: number; jump?: boolean; squish?: boolean }
/** A phase returns what to press, or 'next' when it is finished. */
type Phase = (s: S) => Act | 'next'

const R: Act = { move: 1 }
const idle: Act = {}
const runTo = (x: number, act: Act = R): Phase => s => (act.move! > 0 ? s.x >= x : s.x <= x) ? 'next' : act
/** Jump from here, holding, until back on the ground. */
const leap = (move: number, minFrames = 8): Phase => s => (s.t > minFrames && s.grounded) ? 'next' : { move, jump: true }
/** A short hop: jump tapped, not held. */
const hopOver = (move: number, hold = 6): Phase => s => (s.t > hold + 2 && s.grounded) ? 'next' : { move, jump: s.t < hold }
const wait = (frames: number, act: Act | ((s: S) => Act) = idle): Phase => s => s.t >= frames ? 'next' : typeof act === 'function' ? act(s) : act
const until = (cond: (s: S) => boolean, act: Act | ((s: S) => Act) = idle): Phase => s => cond(s) ? 'next' : typeof act === 'function' ? act(s) : act
/** Come to rest at x — and stay there, which is what finishes a level. */
const park = (x: number): Phase => s => ({ move: Math.abs(x - s.x) < 0.35 ? 0 : (x - s.x > 0 ? (s.vx > 3 ? 0 : 1) : (s.vx < -3 ? 0 : -1)) })
/** Stand at x for a while. */
const hold = (x: number, frames: number): Phase => s => s.t >= frames ? 'next' : (park(x)(s) as Act)
/** Keep going right, hopping whenever something is in the way. */
const bumble = (x: number): Phase => s => s.x >= x ? 'next' : { move: 1, jump: s.grounded ? s.vx < 2.5 && s.t % 12 > 1 : s.vy > 0 }

const BOTS: Phase[][] = [
  // 1 First Wobble
  [bumble(19.4), park(20.5)],
  // 2 Mind the Gap
  [runTo(4.2), leap(1), runTo(11.2), leap(1), runTo(17.8), leap(1), park(22.8)],
  // 3 Tight Squeeze
  [runTo(7.6), until(s => s.x > 16, { move: 1, squish: true }), leap(1), park(21)],
  // 4 Crate Expectations
  [
    until(s => s.cx(s.dyn('crate')) > 11.95, R), runTo(8.6, { move: -1 }), runTo(9.7), leap(1),
    until(s => s.y > 2.2 && s.grounded, R), leap(1), park(20),
  ],
  // 5 Wobbly Bridge
  [bumble(20.4), park(21.5)],
  // 6 Tipping Point
  [wait(120), runTo(14.2), leap(1), park(21)],
  // 7 Wrecking Ball
  [hold(8.2, 400), bumble(20.6), park(21.5)],
  // 8 Going Up
  [
    until(s => s.cx(s.dyn('crate')) > 8.75, R), runTo(6.4, { move: -1 }), runTo(7.0), leap(1),
    until(s => s.cy(s.slab('mover')) < 0.25 && s.t > 30, s => park(11.2)(s) as Act), runTo(13.6), until(s => s.y > 6.6), park(21.5),
  ],
  // 9 Special Delivery — a policy rather than a script, set below
  [],
  // 10 The Grand Wobble
  [
    until(s => s.cx(s.dyn('crate')) > 4.7, R), runTo(2.4, { move: -1 }), runTo(2.9), leap(1),
    until(s => s.x > 10.2, { move: 1, squish: true }), wait(25), runTo(11.3), leap(1), runTo(20.4),
    until(s => s.cy(s.slab('mover', 0)) < 0.25, s => park(20.6)(s) as Act), runTo(22.7), until(s => s.y > 4.3),
    runTo(18.3, { move: -1 }), leap(-1), hold(15.6, 40),
    until(s => s.cx(s.slab('mover', 1)) > 11.7, s => park(15.6)(s) as Act), hopOver(-1, 9),
    until(s => s.cx(s.slab('mover', 1)) < 9.35, s => ({ move: s.cx(s.slab('mover', 1)) - s.x > 0.3 ? 1 : s.cx(s.slab('mover', 1)) - s.x < -0.3 ? -1 : 0 })), leap(-1), park(4),
  ],
]

// Level 9 needs decisions, not a script: write it as one policy.
let lastBx = 0
BOTS[8] = [s => {
  const bx = s.cx(s.dyn('baby')), mx = s.cx(s.slab('mover'))
  const bv = (bx - lastBx) * 60                 // how fast the little one is sliding
  lastBx = bx
  const behind = bx - s.x                       // how far ahead of the jelly it is
  /** Nudge it along at walking pace: push only while it is slow, back off when crowding it. */
  const nudge = (limit: number): Act => ({ move: bv < limit && s.vx < limit + 1 ? 1 : behind < 1.0 ? -1 : 0 })
  if (bx > 16.4) return bx < 20.9 ? nudge(4) : idle                       // home stretch
  if (bx > 8.5) {
    if (mx > 13.9) return nudge(3)                                         // far side is here: shove off
    // aboard: bring the jelly on behind it, then sit still and ride
    if (bx < mx + 0.2 && mx < 10.3) return nudge(2)
    if (s.x < mx - 1.2 && mx < 10.3) return { move: s.vx < 2 ? 1 : 0 }
    return idle
  }
  // on the ledge: walk it to the edge, then wait for the platform to come alongside
  if (bx < 6.9) return nudge(2.5)
  return mx < 10.05 ? nudge(3.5) : { move: behind < 1.2 ? -1 : 0 }
}]

/** Head for x, in the air or on the ground. */
const steer = (x: number): ((s: S) => Act) => s => ({ move: Math.abs(x - s.x) < 0.3 ? 0 : x > s.x ? (s.vx > 4 ? 0 : 1) : (s.vx < -4 ? 0 : -1) })
const glassLeft = (s: S) => s.lv.slabs.filter(k => k.kind === 'glass').length
const L = { move: -1 } as Act

// ---- chapter two: the workshop
BOTS.push(
  // 11 Boing
  [runTo(6.2), until(s => s.grounded && s.y > 5 && s.t > 20, steer(10.6)), runTo(13.2), until(s => s.grounded && s.y > 9 && s.t > 20, steer(18.6)), park(20.5)],
  // 12 Updraft
  [runTo(5.4), until(s => s.y > 9.4, steer(6)), until(s => s.grounded && s.x > 10, R), runTo(10.9), leap(1), park(21.5)],
  // 13 Assembly Line
  [runTo(8.2), leap(1), bumble(21.9), park(22.6)],
  // 14 Counterweight
  [until(s => s.cx(s.dyn('ball')) > 7.6, R), until(s => s.y > 6.6 && s.t > 60, steer(6)), wait(50, steer(6)), runTo(7.0), leap(1), park(20)],
  // 15 Swing Shift
  [runTo(4.6), hopOver(1, 2), runTo(8.0), leap(1), runTo(12.7), leap(1), runTo(17.4), leap(1), park(21.6)],
  // 16 Runaway Cart
  [runTo(1.3), until(s => s.grounded && s.t > 10 && s.y > 4.9, s => ({ move: 1, jump: s.t < 14 })), until(s => s.cx(s.dyn('plank')) > 18.4, s => ({ move: s.cx(s.dyn('plank')) + 0.2 - s.x > 0.25 ? 1 : s.cx(s.dyn('plank')) + 0.2 - s.x < -0.25 ? -1 : 0 })), bumble(22.2), park(22.7)],
  // 17 Balloon Day
  [
    bumble(8.9), until(s => s.y > 7.5 && s.t > 60, s => steer(s.cx(s.dyn('plank')))(s)), wait(60, s => steer(s.cx(s.dyn('plank')))(s)),
    until(s => s.x > s.cx(s.dyn('plank')) + 1.3, R), leap(1), park(20),
  ],
  // 18 Gear Box
  [bumble(4.9), leap(1), bumble(16.4), park(21.2)],
  // 19 Smash and Grab
  [runTo(5.5), until(s => glassLeft(s) === 0, steer(5.5)), until(s => s.lv.locks[0].open, R), wait(70), park(22.9)],
  // 20 The Big Machine
  [
    runTo(2.0), hopOver(1, 10), until(s => s.x > 9.0, s => ({ move: s.vx > 4 ? 0 : 1 })), until(s => s.grounded && s.y > 5.4 && s.t > 20, steer(11.9)),
    until(s => s.cx(s.dyn('crate')) > 15.0, R), leap(1, 4), until(s => s.y > 10.3, steer(18)), park(22.1),
  ],
)

// ---- chapter three: the waterworks
BOTS.push(
  // 21 Bath Time
  [bumble(19.6), park(21)],
  // 22 Sink or Swim
  [runTo(8.4), until(s => s.x > 13.6, { move: 1, squish: true }), bumble(19.4), park(21)],
  // 23 Fill 'er Up
  [runTo(7.9, L), until(s => s.y > 4.3, steer(8.9)), bumble(12.6), park(19.5)],
  // 24 Ferry
  [runTo(4.8), until(s => s.x > 6.8, s => ({ move: s.vx < 2 ? 1 : 0 })), until(() => false, s => ({ move: s.cx(s.dyn('plank')) - s.x > 2.7 ? 1 : s.vx < 1.3 ? 1 : 0 }))],
  // 25 Fire Drill
  [runTo(4.1), until(s => s.lv.fires[0].heat <= 0, steer(4.1)), bumble(19.6), park(21)],
  // 26 Water Wheel
  [runTo(3.9), bumble(12.6), until(s => s.cy(s.slab('mover')) < 0.25 && s.t > 30, steer(13.0)), runTo(15.2), until(s => s.y > 7.0, steer(15.2)), park(21)],
  // 27 Canal Lock
  [runTo(3.9), wait(20), runTo(6.7), until(s => s.cy(s.slab('door')) > 6.9, steer(6.7)), wait(240, steer(9.8)), bumble(13.4), park(18)],
  // 28 Lily Pads
  [runTo(4.4), hopOver(1), runTo(7.9), hopOver(1), runTo(11.3), hopOver(1), runTo(14.7), hopOver(1), runTo(18.1), leap(1), park(21.5)],
  // 29 Sunken Treasure
  [runTo(4.6), until(s => s.x > 6.6, s => ({ move: s.vx < 2 ? 1 : 0 })), wait(50, { squish: true }), until(s => s.lv.locks[0].open, { move: 1, squish: true }), bumble(18.4), wait(60), park(22.2)],
  // 30 The Deep End
  [
    runTo(3.0), until(s => s.lv.fires[0].heat <= 0, steer(3.0)), bumble(13.2),
    until(s => s.x > 17.4, { move: 1, squish: true }), bumble(20.9), until(s => s.grounded && s.y > 7 && s.t > 20, steer(23)), park(23),
  ],
)

let failures = 0
const report = (ok: boolean, text: string) => { if (!ok) failures++; console.log(`  ${ok ? '✓' : '✗'} ${text}`) }

const ONLY = Number(process.env.LEVEL ?? 0)
const TRACE = Number(process.env.TRACE ?? 0)
LEVELS.forEach((spec, index) => {
  if (ONLY && ONLY !== index + 1) return
  console.log(`\n${index + 1}. ${spec.name}`)
  const lv = new Level(spec)
  const c = { x: 0, y: 0 }, v = { x: 0, y: 0 }
  const s: S = {
    lv, x: 0, y: 0, vx: 0, vy: 0, grounded: false, t: 0,
    cx: b => { b.centreOfMass(c); return c.x },
    cy: b => { b.centreOfMass(c); return c.y },
    dyn: (kind, n = 0) => [...lv.skins].filter(([, k]) => k.kind === kind)[n][0],
    slab: (kind, n = 0) => lv.slabs.filter(k => k.kind === kind)[n].body,
  }

  // 1. nothing overlapped as built: a body that had to be grown into place was placed badly
  lv.update({ move: 0, jump: false, jumpPressed: false, squish: false }, 1 / 60)
  const grown = lv.world.bodies.filter(b => b.growth < 1).length
  report(grown === 0 && lv.world.stats.rejected === 0, `built clean (${lv.world.bodies.length} bodies)`)

  // 2 + 3. play it
  const phases = BOTS[index]
  let phase = 0, prevJump = false, firstProblem = '', ms = 0, cut = 0
  const LIMIT = 60 * 75
  let frame = 0
  for (; frame < LIMIT && !lv.won && !lv.dead; frame++) {
    lv.player.centre(c); lv.player.velocity(v)
    s.x = c.x; s.y = c.y; s.vx = v.x; s.vy = v.y; s.grounded = lv.player.grounded
    let act: Act | 'next' = idle
    while (phase < phases.length) {
      act = phases[phase](s)
      if (act !== 'next') break
      phase++; s.t = 0
    }
    if (act === 'next') act = idle
    s.t++
    if (process.env.WN && frame % 60 === 0) console.log('   water', lv.water?.n)
    if (TRACE && frame % TRACE === 0) {
      const others = [...lv.skins].filter(([, k]) => k.kind !== 'player').map(([b, k]) => `${k.kind}(${s.cx(b).toFixed(1)},${s.cy(b).toFixed(1)})`).join(' ')
      const mv = lv.slabs.filter(k => k.kind !== 'wall').map(k => `${k.kind}(${s.cx(k.body).toFixed(1)},${s.cy(k.body).toFixed(1)})`).join(' ')
      console.log(`    f${frame} ph${phase + 1} (${s.x.toFixed(2)},${s.y.toFixed(2)}) v(${s.vx.toFixed(1)},${s.vy.toFixed(1)}) ${s.grounded ? 'G' : '-'} ${JSON.stringify(act)} ${others} ${mv}`)
    }
    const input: Input = { move: act.move ?? 0, jump: !!act.jump, jumpPressed: !!act.jump && !prevJump, squish: !!act.squish }
    prevJump = !!act.jump
    const t0 = performance.now()
    lv.update(input, 1 / 60)
    ms += performance.now() - t0
    cut += lv.world.stats.truncated
    if (!firstProblem) {
      const why = problems(audit(lv.world))
      if (why.length) firstProblem = `frame ${frame}: ${why.join(', ')}`
    }
  }
  report(firstProblem === '', `nothing overlapped or blew up${firstProblem ? ' — ' + firstProblem : ''}`)
  lv.player.centre(c)
  report(lv.won, lv.won
    ? `bot finished in ${(lv.time).toFixed(1)} s  (${(ms / frame).toFixed(2)} ms/frame, ${cut} cut-backs)`
    : `bot ${lv.dead ? 'DIED (' + lv.deathCause + ')' : 'got stuck'} in phase ${phase + 1}/${phases.length} at (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) after ${(frame / 60).toFixed(1)} s`)
})

console.log(failures === 0 ? '\nall levels pass' : `\n${failures} check(s) failed`)
if (failures > 0) process.exit(1)
