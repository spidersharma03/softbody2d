;(globalThis as any).__STRESS_MAIN = false
import { SoftBody } from '../core/SoftBody'
import { World } from '../core/World'
import { biped, blob, box, disk, lobed, regular } from '../geom/shapes'
import { polygonArea } from '../core/AreaConstraint'
import { selfIntersects } from './stress'

function scene(w: World) {
  const makers = [
    (x: number, y: number) => disk(x, y, 1.1, 20),
    (x: number, y: number) => box(x, y, 2.0, 1.4, 5, 4),
    (x: number, y: number) => regular(x, y, 1.1, 6),
    (x: number, y: number) => lobed(x, y, 1.1, 2, 0.34, 26),
    (x: number, y: number) => blob(x, y, 1.1, 24, 0.24),
    (x: number, y: number) => biped(x, y, 1.2),
  ]
  const out: SoftBody[] = []
  for (let i = 0; i < 19; i++) {
    out.push(w.add(new SoftBody(makers[i % makers.length](-7 + (i % 6) * 2.6, 2 + Math.floor(i / 6) * 3.0))))
  }
  return out
}

/** how far the worst triangulation edge is from its rest length */
function edgeStretch(b: SoftBody) {
  let worst = 1, worstShrink = 1
  for (let t = 0; t < b.tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const i = b.tris[t + e], j = b.tris[t + ((e + 1) % 3)]
      const r = Math.hypot(b.rest[i*2]-b.rest[j*2], b.rest[i*2+1]-b.rest[j*2+1])
      if (r < 1e-9) continue
      const c = Math.hypot(b.x[i*2]-b.x[j*2], b.x[i*2+1]-b.x[j*2+1])
      worst = Math.max(worst, c / r)
      worstShrink = Math.min(worstShrink, c / r)
    }
  }
  return { worst, worstShrink }
}

for (const alpha of [0.85, 0.3, 0.05]) {
  for (const iterations of [1, 4]) {
    const w = new World()
    w.params.alpha = alpha
    w.params.iterations = iterations
    const bodies = scene(w)
    let clamped = 0, peak = 0
    const t0 = performance.now()
    for (let s = 0; s < 900; s++) {
      w.step(1/60); clamped += w.stats.clamped
      for (const b of bodies) for (let i = 0; i < b.n; i++) peak = Math.max(peak, Math.hypot(b.v[i*2], b.v[i*2+1]))
    }
    const ms = (performance.now()-t0)/900
    let xsect = 0, worstStretch = 1, worstArea = 1
    for (const b of bodies) {
      if (selfIntersects(b.x, b.outline)) xsect++
      const es = edgeStretch(b)
      worstStretch = Math.max(worstStretch, es.worst)
      worstArea = Math.min(worstArea, Math.abs(polygonArea(b.x, b.outline)) / b.restArea)
    }
    console.log(`a=${String(alpha).padEnd(5)} iters=${iterations}  xsect ${String(xsect).padStart(2)}/19  worstEdgeStretch ${worstStretch.toFixed(2).padStart(6)}x  minArea ${worstArea.toFixed(2)}  peakV ${peak.toFixed(0).padStart(4)}  clamp ${String(clamped).padStart(5)}  ${ms.toFixed(1)}ms`)
  }
}
