/**
 * Runs every sandbox demo for twenty seconds under the independent audit.
 * A demo fails if anything overlaps, leaves the world or stops being a number.
 */
import { DEMOS, Sandbox } from '../demos/demos'
import { audit, problems } from './audit'

const only = process.argv[2]
const FRAMES = Number(process.argv[3] ?? 1200)
const box = new Sandbox()
let failed = 0

DEMOS.forEach((demo, i) => {
  if (only && only !== 'all' && !demo.name.toLowerCase().includes(only.toLowerCase())) return
  box.load(i)
  const bad = new Map<string, number>()
  let peak = 0, first = -1, truncated = 0, rejected = 0, moved = 0
  const t0 = performance.now()
  let spent = 0
  for (let f = 0; f < FRAMES; f++) {
    const s0 = performance.now()
    box.step(1 / 60)
    spent += performance.now() - s0
    truncated += box.world.stats.truncated
    rejected += box.world.stats.rejected
    if (f % 4 === 0 || f === FRAMES - 1) {
      const a = audit(box.world)
      if (a.peakSpeed > peak) peak = a.peakSpeed
      if (a.peakSpeed > 0.5) moved++
      for (const why of problems(a)) {
        const key = why.replace(/^\d+ /, '').replace(/gap .*/, 'gap')
        bad.set(key, (bad.get(key) ?? 0) + 1)
        if (first < 0) first = f
      }
    }
  }
  void t0
  const ok = bad.size === 0
  if (!ok) failed++
  const n = box.world.bodies.length
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${String(i + 1).padStart(2)} ${demo.name.padEnd(16)} bodies ${String(n).padStart(3)}  ` +
    `${(spent / FRAMES).toFixed(2).padStart(5)} ms/frame  peak ${peak.toFixed(0).padStart(3)}  cut ${truncated}` +
    (rejected ? `  rejected ${rejected}` : '') + (moved === 0 ? '  (nothing moved)' : '') +
    (ok ? '' : `  ${[...bad].map(([k, v]) => `${k}×${v}`).join(', ')} first at frame ${first}`),
  )
})
console.log(failed ? `\n${failed} demo(s) failed` : `\nall ${DEMOS.length} demos clean`)
process.exit(failed ? 1 : 0)
