/**
 * Checks for the bunny game. Run with `npm run bunny`.
 *
 * Every region must (1) be built without anything overlapping, (2) keep the
 * engine's promises while it is played, and (3) be finishable with the carrots
 * its burrow asks for — proved by a scripted bot using only the player's keys.
 */
import { Region } from '../bunny/Region'
import { REGIONS } from '../bunny/regions'
import { NO_INPUT, type Abilities, type BunnyInput } from '../bunny/Bunny'
import { audit, problems } from './audit'
import { pairGap } from '../collision/Validate'

interface S { r: Region; x: number; y: number; vx: number; vy: number; grounded: boolean; afloat: boolean; t: number }
type Act = Partial<BunnyInput>
type Phase = (s: S) => Act | 'next'

const R: Act = { move: 1 }
const RUN: Act = { move: 1, run: true }
const to = (x: number, act: Act = R): Phase => s => ((act.move ?? 1) > 0 ? s.x >= x : s.x <= x) ? 'next' : act
const leap = (act: Act = R, min = 10): Phase => s => (s.t > min && (s.grounded || s.afloat)) ? 'next' : { ...act, jump: true }
/** a jump, held into a glide, until landing */
const glide = (act: Act = RUN, min = 10): Phase => s => (s.t > min && (s.grounded || s.afloat)) ? 'next' : { ...act, jump: s.t < 1 || s.vy < 6 }
const wait = (frames: number, act: Act = {}): Phase => s => s.t >= frames ? 'next' : act
const until = (cond: (s: S) => boolean, act: Act | ((s: S) => Act) = {}): Phase => s => cond(s) ? 'next' : typeof act === 'function' ? act(s) : act
/** Keep going, hopping whenever something is in the way. */
const bumble = (x: number, dir = 1, run = false): Phase => s =>
  (dir > 0 ? s.x >= x : s.x <= x) ? 'next' : { move: dir, run, jump: (s.grounded || s.afloat) ? Math.abs(s.vx) < 2.2 && s.t % 14 > 2 : s.vy > 0 }
const park = (x: number, frames: number): Phase => s => s.t >= frames ? 'next' : { move: Math.abs(x - s.x) < 0.3 ? 0 : Math.sign(x - s.x) }
/** stand still at x until properly at rest there */
const settle = (x: number): Phase => s => (s.t > 20 && s.grounded && Math.abs(x - s.x) < 0.35 && Math.abs(s.vx) < 0.5) ? 'next' : { move: Math.abs(x - s.x) < 0.25 ? 0 : Math.sign(x - s.x) }
/** jump, then thump */
const thump = (act: Act = {}): Phase => s => (s.t > 12 && s.grounded) ? 'next' : { ...act, jump: s.t < 8, down: s.t >= 14 && s.t < 18 }
const superHop = (act: Act = R): Phase => s => (s.t > 45 && s.grounded) ? 'next' : s.t < 32 ? { down: true } : { ...act, down: s.t < 36, jump: true }

const BOTS: Phase[][] = [
  // 1 Clover Meadow — walking and hopping, and one jump that has to be made: the gap before the bridge
  [
    bumble(66), settle(69.2),
    // down into the gully on purpose, along it for what is there, and back out by the mushroom:
    // the way out has to work, because a missed jump puts every player down here
    until(s => s.grounded && s.y < 5.6 && s.x > 72.5, R), to(78.4),
    to(72.9, { move: -1 }), until(s => s.y > 8.6, s => ({ move: s.x > 71.1 ? -1 : s.x < 70.7 ? 1 : 0 })),
    until(s => s.grounded && s.y > 7.9 && s.x < 69.9, s => ({ move: s.x > 69 ? -1 : 0 })),
    // …and this time over the gap
    settle(69.2), leap(R), bumble(94.5),
  ],
  // 2 Willow River — across the water, up the terraces, and one long glide
  [bumble(82.6), to(83.6, RUN), glide(RUN), bumble(105.5)],
  // 3 Whispering Woods — thump the wall down, then on through
  // (the way through yields only about as many carrots as the burrow asks for, and which
  // ones a hop happens to reach is a matter of luck, so the bot doubles back for a second pass)
  [to(16.8), settle(17.4), thump(), wait(20), bumble(108.2), bumble(84, -1), bumble(108.2)],
  // 4 Windy Hilltop — a super hop up the first cliff, the updraft over the chasm, another hop to the top
  [to(12), settle(12.7), superHop(), bumble(38.6), to(39.6, RUN), glide(R), bumble(62), settle(64.8), superHop(), bumble(102)],
]

/** Places that must NOT be passable without what the burrow before teaches: region, x, what is withheld. */
const GATES: [number, number, keyof Abilities][] = [
  [2, 20.5, 'thump'],
  [3, 15, 'superHop'],
]

const ALL: Abilities = { glide: false, thump: false, superHop: false }
const stride = Number(process.env.AUDIT ?? 3)
void [to, leap, glide, wait, until, park, thump, superHop]
const only = process.env.REGION ? Number(process.env.REGION) - 1 : -1
let failed = 0
const order: (keyof Abilities)[] = ['glide', 'thump', 'superHop']
REGIONS.forEach((spec, k) => {
  const abilities = { ...ALL }
  for (let i = 0; i < k; i++) abilities[order[i]] = true
  if (only >= 0 && only !== k) return
  const t0 = performance.now()
  const r = new Region(spec, abilities)
  const dt = 1 / 60
  const c = { x: 0, y: 0 }, v = { x: 0, y: 0 }
  const issues: string[] = []
  // Check the build before anything moves: every pair that collides must start
  // apart. If one does not, the engine shrinks whatever is new and grows it back
  // into the room there is, and a piece of ground can come out the wrong size.
  const name = (b: typeof r.world.bodies[0]) => r.skins.get(b)?.kind ?? (r.bunny.bodies.includes(b) ? 'bunny' : 'ground')
  {
    const bs = r.world.bodies
    const P = (b: typeof bs[0]) => ({ x: b.x, n: b.n, outline: b.outline })
    for (const b of bs) b.updateAABB()
    const tol = r.world.params.minSeparation
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      if ((bs[i].isStatic && bs[j].isStatic) || !bs[i].collidesWith(bs[j])) continue
      if (bs[i].maxX < bs[j].minX - 0.1 || bs[j].maxX < bs[i].minX - 0.1 || bs[i].maxY < bs[j].minY - 0.1 || bs[j].maxY < bs[i].minY - 0.1) continue
      if (pairGap(P(bs[i]), P(bs[j]), tol) < tol) issues.push(`built touching: ${name(bs[i])} × ${name(bs[j])} near x ${((Math.max(bs[i].minX, bs[j].minX) + Math.min(bs[i].maxX, bs[j].maxX)) / 2).toFixed(1)}, y ${Math.max(bs[i].minY, bs[j].minY).toFixed(1)}`)
    }
  }
  const before = r.world.bodies.length
  r.update(NO_INPUT, dt)
  // …and nothing fixed may have moved or changed size
  for (const b of r.world.bodies) {
    if (!b.isStatic) continue
    let off = 0
    for (let i = 0; i < b.n * 2; i++) off = Math.max(off, Math.abs(b.x[i] - b.rest[i]))
    if (off > 1e-6) issues.push(`fixed ${name(b)} at x ${b.rest[0].toFixed(1)} is ${off.toFixed(3)} from where it was built`)
  }
  if (r.world.stats.rejected || r.world.bodies.length !== before) issues.push('build rejected a body')
  const a0 = audit(r.world)
  if (problems(a0).length) issues.push('build: ' + problems(a0).join(', '))
  const bot = BOTS[k]
  let phase = 0, t = 0, frames = 0, bad = 0, peak = 0
  const found = new Set<string>()
  const limit = process.env.BUILD ? 0 : 60 * Number(process.env.SECONDS ?? 150)
  let prevJump = false, prevDown = false
  while (!r.done && frames < limit) {
    r.bunny.centre(c); r.bunny.velocity(v)
    const s: S = { r, x: c.x, y: c.y, vx: v.x, vy: v.y, grounded: r.bunny.grounded, afloat: r.bunny.afloat, t }
    let act: Act = {}
    while (phase < bot.length) {
      const out = bot[phase](s)
      if (out === 'next') { phase++; t = 0; s.t = 0; if (process.env.TRACE) console.log(`   phase ${phase} at f${frames} x${c.x.toFixed(1)} y${c.y.toFixed(1)} carrots ${r.carrots}`); continue }
      act = out
      break
    }
    if (phase >= bot.length) act = { move: Math.abs(r.exit.x - c.x) < 0.4 ? 0 : Math.sign(r.exit.x - c.x) }
    const input: BunnyInput = { ...NO_INPUT, ...act, jumpPressed: !!act.jump && !prevJump, downPressed: !!act.down && !prevDown }
    prevJump = !!act.jump; prevDown = !!act.down
    r.update(input, dt)
    for (const f of r.found) found.add(f)
    r.sparks.length = 0
    frames++; t++
    if (frames % stride === 0) {
      const a = audit(r.world)
      peak = Math.max(peak, a.peakSpeed)
      if (problems(a).length) {
        bad++
        if (bad < 4) {
          let who = ''
          const bs = r.world.bodies
          for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
            if ((bs[i].isStatic && bs[j].isStatic) || !bs[i].collidesWith(bs[j])) continue
            if (bs[i].maxX < bs[j].minX || bs[j].maxX < bs[i].minX) continue
            const P = (b: typeof bs[0]) => ({ x: b.x, n: b.n, outline: b.outline })
            if (pairGap(P(bs[i]), P(bs[j]), 0, 0.25) < 0) who += ` [${r.skins.get(bs[i])?.kind ?? (r.bunny.bodies.includes(bs[i]) ? 'bunny' + r.bunny.bodies.indexOf(bs[i]) : 'ground')} × ${r.skins.get(bs[j])?.kind ?? (r.bunny.bodies.includes(bs[j]) ? 'bunny' + r.bunny.bodies.indexOf(bs[j]) : 'ground')} at ${bs[i].minX.toFixed(1)},${bs[i].minY.toFixed(1)}]`
          }
          issues.push(`f${frames}: ${problems(a).join(', ')}${who}`)
        }
      }
    }
    if (process.env.TRACE && frames % Number(process.env.EVERY ?? 60) === 0) console.log(`   f${frames} x${c.x.toFixed(1)} y${c.y.toFixed(1)} v(${v.x.toFixed(1)},${v.y.toFixed(1)}) g${+r.bunny.grounded} w${+r.bunny.afloat} carrots ${r.carrots} water ${r.water?.n ?? 0}`)
  }
  const ms = (performance.now() - t0) / frames
  const ok = (r.done || !!process.env.BUILD) && issues.length === 0
  if (!ok) failed++
  r.bunny.centre(c)
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${String(k + 1)} ${spec.name.padEnd(18)} ${r.done ? 'home' : `stuck at x ${c.x.toFixed(1)} y ${c.y.toFixed(1)} (phase ${phase})`}  ` +
    `${(frames / 60).toFixed(0)}s  carrots ${r.carrots}/${r.total} (needs ${spec.need})  gold ${r.gold}/${r.totalGold}  ` +
    `bodies ${r.world.bodies.length}  ${ms.toFixed(2)} ms/frame  peak ${peak.toFixed(0)}  found ${found.size}`,
  )
  for (const i of issues) console.log('     ' + i)
})
for (const [k, x, without] of GATES) {
  if ((only >= 0 && only !== k) || process.env.BUILD) continue
  const abilities = { ...ALL }
  for (let i = 0; i < k; i++) abilities[order[i]] = true
  abilities[without] = false
  const r = new Region(REGIONS[k], abilities)
  const c = { x: 0, y: 0 }, v = { x: 0, y: 0 }
  let far = 0, prevJump = false
  const bot = bumble(x + 3)
  for (let f = 0; f < 60 * 45; f++) {
    r.bunny.centre(c); r.bunny.velocity(v)
    const act = bot({ r, x: c.x, y: c.y, vx: v.x, vy: v.y, grounded: r.bunny.grounded, afloat: r.bunny.afloat, t: f })
    const a: Act = act === 'next' ? {} : act
    r.update({ ...NO_INPUT, ...a, jumpPressed: !!a.jump && !prevJump }, 1 / 60)
    prevJump = !!a.jump
    r.sparks.length = 0
    far = Math.max(far, c.x)
  }
  const held = far < x
  if (!held) failed++
  console.log(`${held ? 'ok  ' : 'FAIL'} gate in ${REGIONS[k].name} at x ${x}: without ${without} a hopping bot got to x ${far.toFixed(1)}`)
}
if (failed) { console.log(`${failed} region(s) failed`); process.exit(1) }
