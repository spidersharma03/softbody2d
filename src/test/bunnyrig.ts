import { World } from '../core/World'
import { SoftBody } from '../core/SoftBody'
import { box } from '../geom/shapes'
import { Bunny, NO_INPUT, type BunnyInput } from '../bunny/Bunny'
import { audit, problems } from './audit'

const w = new World()
w.bounds = { minX: 0, maxX: 80, minY: 0, maxY: 18 }
Object.assign(w.params, { gravity: 24, friction: 0.7, restitution: 0.05, damping: 0.12, alpha: 0.85, beta: 0.3, pressure: 1 })
;(w.params as any).wallFriction = 0.04
for (let x = 0; x < 80; x += 4) w.add(new SoftBody(box(x + 2, 0.5, 4, 1, 3, 1)).pinAll())
// a step and a low bar
w.add(new SoftBody(box(40, 1.6, 3, 1.2, 2, 1)).pinAll())
const b = new Bunny(w, 4, 1 + 0.74 + 0.16)
const dt = 1 / 60
const c = { x: 0, y: 0 }, v = { x: 0, y: 0 }
let bad = 0, frame = 0
function run(frames: number, inp: Partial<BunnyInput>, label: string, every = 20) {
  let minY = 9, maxY = 0, maxA = 0
  const x0 = (b.centre(c), c.x)
  for (let f = 0; f < frames; f++, frame++) {
    const input = { ...NO_INPUT, ...inp, jumpPressed: !!inp.jump && f === 0, downPressed: !!inp.down && f === 0 }
    b.update(input, dt)
    w.step(dt)
    b.senseGround()
    const a = audit(w)
    if (problems(a).length) { bad++; if (bad < 5) console.log('  !!', frame, problems(a).join(', ')) }
    b.centre(c); b.velocity(v)
    minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y); maxA = Math.max(maxA, Math.abs(b.angle()))
    if (process.env.TRACE && f % every === 0) {
      const f0 = b.feet[0], f1 = b.feet[1], h = b.head, e = b.ears[1]
      console.log(`  ${label} f${f} x${c.x.toFixed(2)} y${c.y.toFixed(2)} v(${v.x.toFixed(1)},${v.y.toFixed(1)}) a${b.angle().toFixed(2)} g${+b.grounded} feet(${(f0.x[0]-c.x).toFixed(2)},${(f0.x[1]-c.y).toFixed(2)})(${(f1.x[0]-c.x).toFixed(2)},${(f1.x[1]-c.y).toFixed(2)}) head(${(h.x[0]-c.x).toFixed(2)},${(h.x[1]-c.y).toFixed(2)}) ear(${(e.x[0]-h.x[0]).toFixed(2)},${(e.x[1]-h.x[1]).toFixed(2)})`)
    }
  }
  console.log(`${label.padEnd(12)} dx ${(c.x - x0).toFixed(2).padStart(6)}  speed ${((c.x - x0) / (frames * dt)).toFixed(2).padStart(5)}  y ${minY.toFixed(2)}..${maxY.toFixed(2)}  |angle| ${maxA.toFixed(2)}  v(${v.x.toFixed(1)},${v.y.toFixed(1)}) clamp ${w.stats.truncated}`)
}
run(90, {}, 'stand')
run(180, { move: 1 }, 'walk')
run(60, {}, 'stop')
run(180, { move: 1, run: true }, 'run')
run(60, {}, 'stop')
run(120, { move: -1 }, 'walk left')
run(60, {}, 'stop')
run(70, { jump: true }, 'jump')
run(60, { down: true }, 'crouch')
run(60, { move: 1, down: true }, 'crawl')
run(60, { move: 1, run: true }, 'run')
run(80, { move: 1, run: true, jump: true }, 'run jump')
run(200, { move: 1, run: true }, 'run to step')
run(60, {}, 'stop')
console.log('bad frames', bad)
