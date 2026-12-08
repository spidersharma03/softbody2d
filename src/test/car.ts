/**
 * Truck game checks. Run with `npm run car`.
 *
 * Every stage must be built without anything overlapping, keep the engine's
 * promises while it is driven, and be finishable: a bot with the same three
 * controls a person has drives each one to the flag. The endless road is
 * driven for a set time instead.
 */
import { Stage, type StageSpec } from '../car/Stage'
import { ENDLESS, STAGES } from '../car/stages'
import { audit, problems } from './audit'

interface Zone { from: number; to: number; speed?: number; hop?: boolean; lean?: number; gas?: number }
/** where the bot needs to do something other than drive at a steady pace and keep level in the air */
const HINTS: Zone[][] = STAGES.map(() => [])
const hint = (name: string, ...z: Zone[]) => { HINTS[STAGES.findIndex(s => s.name === name)] = z }
const hopAt = (x: number): Zone => ({ from: x - 0.5, to: x + 0.6, hop: true })

hint('Mind the Gap', hopAt(90.4), hopAt(144.4))
hint('Staircase', hopAt(29.6), hopAt(47.6), hopAt(65.6), hopAt(83.6))
hint('The Long Haul', hopAt(173.6))
// one jump with the lean held, to show a flip can be landed; the other two are taken level
hint('Flip Flop', { from: 61.5, to: 69.6, lean: -1 })

const only = process.env.STAGE ? Number(process.env.STAGE) - 1 : -1
const TRACE = Number(process.env.TRACE ?? 0)
/** the pace the bot holds; SPEED=8 drives like someone with a full load */
const CRUISE = Number(process.env.SPEED ?? 11.5)
let failed = 0
if (process.env.GRIP) Stage.BED_GRIP = Number(process.env.GRIP)

function drive(spec: StageSpec, zones: Zone[], seconds: number, label: string): void {
  const st = new Stage(spec)
  st.update({ gas: 0, tilt: 0, hop: false }, 1 / 60)
  const grown = st.world.bodies.filter(b => b.growth < 1).length
  const builtOk = grown === 0 && st.world.stats.rejected === 0
  const c = { x: 0, y: 0 }, v = { x: 0, y: 0 }
  let first = '', ms = 0, frames = 0, cut = 0, peak = 0, stuck = 0
  for (; frames < seconds * 60 && st.state !== 'won' && st.state !== 'failed'; frames++) {
    st.car.centre(c); st.car.velocity(v)
    const z = zones.find(k => c.x >= k.from && c.x <= k.to)
    const a = st.car.angle()
    // keep level with the road ahead while in the air
    const ahead = Math.atan2(st.h(c.x + 5) - st.h(c.x + 1), 4)
    const want = st.onRoad(c.x + 3) ? ahead : 0
    const tilt = st.car.grounded ? 0 : z?.lean ?? (a - want > 0.1 ? 1 : a - want < -0.1 ? -1 : 0)
    const speed = z?.speed ?? CRUISE
    // going nowhere: back up and take a run at it
    if (Math.abs(v.x) < 0.4 && frames > 120) stuck++; else if (stuck < 90) stuck = 0
    let gas = z?.gas ?? (v.x < speed ? 1 : v.x > speed + 2.5 ? -1 : 0)
    if (stuck >= 90) { gas = -1; if (++stuck > 190) stuck = 0 }
    const t0 = performance.now()
    st.update({ gas, tilt, hop: !!z?.hop }, 1 / 60)
    ms += performance.now() - t0
    cut += st.world.stats.truncated
    if (frames % 3 === 0 || !first) {
      const au = audit(st.world)
      if (au.peakSpeed > peak) peak = au.peakSpeed
      const why = problems(au)
      if (why.length && !first) first = `frame ${frames}: ${why.join(', ')}`
    }
    if (TRACE && frames % TRACE === 0) console.log(`    f${frames} x ${c.x.toFixed(1)} y ${(c.y - st.h(c.x)).toFixed(1)} v(${v.x.toFixed(1)},${v.y.toFixed(1)}) a ${a.toFixed(2)} ${st.car.grounded ? 'G' : '-'} gas ${gas} aboard ${st.aboard} ${st.events.map(e => e.kind).join(',')}`)
    st.events.length = 0
  }
  st.car.centre(c)
  const reached = spec.endless ? st.distance > 150 : st.state === 'won'
  const ok = builtOk && !first && reached
  if (!ok) failed++
  const tasks = spec.tasks.map(t => (st.taskDone(t) ? '★' : '·')).join('')
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(18)} ${spec.endless ? `${st.distance.toFixed(0)} m, ${st.state}${st.failReason ? ' (' + st.failReason + ')' : ''}` : st.state === 'won' ? `flag in ${st.time.toFixed(1)}s` : `${st.state} at x ${c.x.toFixed(0)}${st.failReason ? ' (' + st.failReason + ')' : ''}`}  ` +
    `${tasks}  melons ${st.aboard}/${spec.cargo}  coins ${st.coinsTaken}/${st.coinsTotal}  air ${st.longestAir.toFixed(1)}s  flips ${st.flips}  smashed ${st.smashed}/${st.crates.length}  ` +
    `bodies ${st.world.bodies.length}  ${(ms / Math.max(1, frames)).toFixed(2)} ms/frame  peak ${peak.toFixed(0)}  cut ${cut}` +
    (builtOk ? '' : '  NOT BUILT CLEAN') + (first ? `  ${first}` : ''),
  )
}

STAGES.forEach((spec, i) => { if (only < 0 || only === i) drive(spec, HINTS[i], 90, `${i + 1} ${spec.name}`) })
if (only < 0 || only === STAGES.length) drive(ENDLESS, [], 60, 'Open Road')
console.log(failed ? `\n${failed} stage(s) failed` : '\nall stages pass')
process.exit(failed ? 1 : 0)
