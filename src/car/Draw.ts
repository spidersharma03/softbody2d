/**
 * Canvas renderer for the truck game: a flat, poster-coloured desert at four
 * times of day. Everything is drawn from the bodies' own outlines, so what is
 * on screen is exactly what the physics has.
 */
import type { SoftBody } from '../core/SoftBody'
import { TUNING } from './Car'
import type { Skin, Stage } from './Stage'

interface Theme {
  sky: string[]
  sun: string
  sunY: number
  far: string
  near: string
  earth: [string, string]
  crust: string
  line: string
  stars: boolean
}

const THEMES: Theme[] = [
  { sky: ['#6fc3ea', '#bfe6f2', '#ffe9c7'], sun: '#fff6cf', sunY: 0.3, far: '#f0c4a4', near: '#e2a07c', earth: ['#c8743f', '#7d3f28'], crust: '#8fce5f', line: '#2c2230', stars: false },
  { sky: ['#19a7ce', '#7fd6e0', '#e6f7df'], sun: '#ffffff', sunY: 0.16, far: '#f2b77c', near: '#dc8a4d', earth: ['#c06236', '#6e2f20'], crust: '#f4cf5d', line: '#2c2230', stars: false },
  { sky: ['#2b2a6f', '#c9486f', '#ffb072'], sun: '#ffd98a', sunY: 0.56, far: '#b24a70', near: '#7c2f5e', earth: ['#63284f', '#2c1233'], crust: '#ff9d68', line: '#1d1226', stars: false },
  { sky: ['#090b26', '#1b1f55', '#3b3f8a'], sun: '#f4f1d8', sunY: 0.2, far: '#262c66', near: '#191d48', earth: ['#20245a', '#0c0e26'], crust: '#8493ff', line: '#05061a', stars: true },
]

interface Puff { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string }
interface Pop { x: number; y: number; text: string; life: number; color: string }

function noise(i: number): number {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}
/** a skyline of flat-topped hills, as a height 0…1 at world position x */
function mesa(x: number, seed: number): number {
  const cell = Math.floor(x), t = x - cell
  const a = noise(cell + seed * 97), b = noise(cell + 1 + seed * 97)
  const k = t * t * (3 - 2 * t)
  const v = a + (b - a) * k
  // squash toward steps, so the tops are flat
  return Math.min(1, Math.max(0, (v - 0.25) * 2.2)) * 0.75 + 0.25 * v
}

/** One step of a critically damped spring from `cur` toward `target`; `time` is roughly how long it takes to arrive. */
function damp(cur: number, target: number, vel: { v: number }, time: number, dt: number): number {
  if (dt <= 0) return cur
  const w = 2 / time, x = w * dt
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const d = cur - target
  const t = (vel.v + w * d) * dt
  vel.v = (vel.v - w * t) * e
  return target + (d + t) * e
}

export class Draw {
  readonly ctx: CanvasRenderingContext2D
  maxDpr = 2
  private w = 0
  private h = 0
  private dpr = 1
  private camX = 0
  private camY = 8
  private zoom = 1
  private scale = 30
  /** a short, wide screen: a phone held sideways. Closer in, and the truck sits higher, clear of the thumbs. */
  compact = false
  private lead = 4
  private readonly spring = { x: { v: 0 }, y: { v: 0 }, zoom: { v: 0 }, lead: { v: 0 } }
  private puffs: Puff[] = []
  private pops: Pop[] = []
  private t = 0
  private shake = 0
  private c = { x: 0, y: 0 }
  private v = { x: 0, y: 0 }
  private p = { x: 0, y: 0 }

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
  }

  resize(): void {
    this.dpr = Math.min(this.maxDpr, window.devicePixelRatio || 1)
    this.w = this.canvas.clientWidth
    this.h = this.canvas.clientHeight
    this.canvas.width = Math.round(this.w * this.dpr)
    this.canvas.height = Math.round(this.h * this.dpr)
    this.compact = this.h < 500 && this.w > this.h
  }

  /** Jump the camera to the truck, at the start of a run. */
  snap(stage: Stage): void {
    this.puffs.length = 0
    this.pops.length = 0
    this.camera(stage, 0, false, true)
  }

  /**
   * Where the camera wants to be, and one step toward it.
   *
   * Three things are framed, not one: the truck, the road it is about to reach,
   * and (when it is in the air) the ground it will come down on. The view pulls
   * back for speed, for height, and whenever the road ahead climbs or drops by
   * more than fits. Every axis moves on a critically damped spring, so nothing
   * overshoots and the truck's own wobble does not reach the picture.
   */
  private camera(stage: Stage, dt: number, title: boolean, snap = false): void {
    const W = this.w, H = this.h, c = this.c, v = this.v
    stage.car.centre(c)
    stage.car.velocity(v)
    const tall = this.compact ? 11.5 : 15.5
    const base = W < H ? W / 21 : Math.min(W / (tall * 1.9), H / tall)
    const speed = Math.hypot(v.x, v.y)
    // over a hole there is no ground to hold on to: follow the truck down
    const ground = stage.onRoad(c.x) ? stage.h(c.x) : c.y - 3
    const height = Math.max(0, c.y - ground - 1.2)

    // the road over the next stretch
    const reach = (W / base) * 0.6
    let gmin = ground, gmax = ground
    for (let i = 1; i <= 7; i++) {
      const x = c.x + (reach * i) / 7
      if (!stage.onRoad(x)) continue
      const g = stage.h(x)
      if (g < gmin) gmin = g
      if (g > gmax) gmax = g
    }
    const lo = Math.min(c.y - 1.4, gmin - 0.6), hi = Math.max(c.y + 1.8, gmax + 2.4)
    const room = (H / base) * (this.compact ? 0.6 : 0.68)
    const wantZoom = title ? 1 : 1 / (1 + Math.min(0.62, speed * 0.012 + height * 0.03 + Math.max(0, (hi - lo) / room - 1)))
    const rise = this.compact ? 0.35 : 1.2
    const wantY = Math.max(c.y, ground + 1.5) * 0.55 + ((lo + hi) / 2) * 0.45 + rise
    // the truck sits left of centre, further left the faster it goes, and drifts back when it reverses
    const share = title ? 0.1 : (this.compact ? 0.11 : 0.15) + Math.max(-8, Math.min(16, v.x)) * 0.0065
    const wantLead = (W / (base * wantZoom)) * share

    if (snap) {
      this.zoom = wantZoom; this.lead = wantLead; this.camX = c.x + wantLead; this.camY = wantY
      for (const s of Object.values(this.spring)) s.v = 0
    } else {
      this.zoom = damp(this.zoom, wantZoom, this.spring.zoom, wantZoom < this.zoom ? 0.4 : 1.1, dt)
      this.lead = damp(this.lead, wantLead, this.spring.lead, 0.7, dt)
      this.camX = damp(this.camX, c.x + this.lead, this.spring.x, 0.1, dt)
      this.camY = damp(this.camY, wantY, this.spring.y, 0.3, dt)
    }
    this.scale = base * this.zoom
  }

  puff(x: number, y: number, n: number, color: string, speed = 2): void {
    for (let i = 0; i < n && this.puffs.length < 160; i++) {
      const a = Math.random() * Math.PI
      const max = 0.35 + Math.random() * 0.4
      this.puffs.push({ x, y, vx: Math.cos(a) * speed * (0.4 + Math.random()), vy: Math.sin(a) * speed * 0.6 + 0.4, life: max, max, size: 0.12 + Math.random() * 0.2, color })
    }
  }

  pop(x: number, y: number, text: string, color = '#fff6d6'): void {
    this.pops.push({ x, y, text, life: 1.3, color })
  }

  bump(amount: number): void { this.shake = Math.min(0.5, Math.max(this.shake, amount)) }

  private sx(x: number): number { return (x - this.camX) * this.scale + this.w * 0.5 }
  private sy(y: number): number { return this.h * 0.56 - (y - this.camY) * this.scale }

  private outline(b: SoftBody, smooth: boolean): void {
    const ctx = this.ctx, o = b.outline, n = o.length
    ctx.beginPath()
    if (!smooth) {
      for (let k = 0; k < n; k++) {
        const x = this.sx(b.x[o[k] * 2]), y = this.sy(b.x[o[k] * 2 + 1])
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
      }
    } else {
      // a closed curve through the midpoints, with the particles as control points
      const px = (k: number) => this.sx(b.x[o[(k + n) % n] * 2]), py = (k: number) => this.sy(b.x[o[(k + n) % n] * 2 + 1])
      ctx.moveTo((px(-1) + px(0)) / 2, (py(-1) + py(0)) / 2)
      for (let k = 0; k < n; k++) ctx.quadraticCurveTo(px(k), py(k), (px(k) + px(k + 1)) / 2, (py(k) + py(k + 1)) / 2)
    }
    ctx.closePath()
  }

  render(stage: Stage, dt: number, title = false): void {
    const ctx = this.ctx, W = this.w, H = this.h
    const th = THEMES[stage.spec.sky % THEMES.length]
    this.t += dt
    this.camera(stage, Math.min(dt, 0.05), title)
    this.shake = Math.max(0, this.shake - dt * 1.8)
    const shakeX = (Math.random() - 0.5) * this.shake * 14, shakeY = (Math.random() - 0.5) * this.shake * 14

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)

    // --- sky
    const sky = ctx.createLinearGradient(0, 0, 0, H)
    th.sky.forEach((c, i) => sky.addColorStop(i / (th.sky.length - 1), c))
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, W, H)
    if (th.stars) {
      ctx.fillStyle = '#ffffff'
      for (let i = 0; i < 70; i++) {
        const x = (noise(i * 3.1) * W * 1.3 - this.camX * 2) % W, y = noise(i * 7.7) * H * 0.6
        ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(this.t * (0.6 + noise(i)) + i))
        ctx.fillRect((x + W) % W, y, 1.6, 1.6)
      }
      ctx.globalAlpha = 1
    }
    const sunX = W * 0.74 - (this.camX * 1.2) % 40, sunY = H * th.sunY, sunR = Math.min(W, H) * (stage.spec.sky === 2 ? 0.16 : 0.085)
    ctx.fillStyle = th.sun
    ctx.globalAlpha = 0.18
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR * 1.6, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = 1
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.fill()

    // --- two skylines, sliding at a fraction of the camera's speed
    for (const [par, color, baseY, amp, seed, cellW] of [[0.12, th.far, 0.62, 0.3, 1, 260], [0.3, th.near, 0.74, 0.26, 2, 190]] as const) {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(0, H)
      const off = this.camX * this.scale * par
      for (let x = 0; x <= W + 12; x += 12) ctx.lineTo(x, H * baseY - mesa((x + off) / cellW, seed) * H * amp + (this.camY - 10) * par * 6)
      ctx.lineTo(W, H)
      ctx.fill()
    }

    ctx.save()
    ctx.translate(shakeX, shakeY)
    const s = this.scale
    const x0 = this.camX - W / 2 / s - 2, x1 = this.camX + W / 2 / s + 2

    // --- the road
    const earth = ctx.createLinearGradient(0, this.sy(this.camY + 2), 0, H)
    earth.addColorStop(0, th.earth[0]); earth.addColorStop(1, th.earth[1])
    for (const line of stage.runs) {
      const n = line.length / 2
      if (n < 2 || line[0] > x1 || line[line.length - 2] < x0) continue
      let a = 0, b = n - 1
      while (a + 1 < n && line[(a + 1) * 2] < x0) a++
      while (b - 1 > a && line[(b - 1) * 2] > x1) b--
      ctx.beginPath()
      ctx.moveTo(this.sx(line[a * 2]), H + 40)
      for (let i = a; i <= b; i++) ctx.lineTo(this.sx(line[i * 2]), this.sy(line[i * 2 + 1]))
      ctx.lineTo(this.sx(line[b * 2]), H + 40)
      ctx.closePath()
      ctx.fillStyle = earth
      ctx.fill()
      // strata: darker bands that follow the surface
      ctx.strokeStyle = 'rgba(0,0,0,0.13)'
      ctx.lineWidth = s * 0.5
      for (const depth of [1.6, 3.4]) {
        ctx.beginPath()
        for (let i = a; i <= b; i++) { const X = this.sx(line[i * 2]), Y = this.sy(line[i * 2 + 1] - depth); if (i === a) ctx.moveTo(X, Y); else ctx.lineTo(X, Y) }
        ctx.stroke()
      }
      // the crust: a band just under the surface, so wheels sit on its top edge
      ctx.beginPath()
      for (let i = a; i <= b; i++) { const X = this.sx(line[i * 2]), Y = this.sy(line[i * 2 + 1]); if (i === a) ctx.moveTo(X, Y); else ctx.lineTo(X, Y) }
      for (let i = b; i >= a; i--) ctx.lineTo(this.sx(line[i * 2]), this.sy(line[i * 2 + 1] - 0.42))
      ctx.closePath()
      ctx.fillStyle = th.crust
      ctx.fill()
      ctx.beginPath()
      for (let i = a; i <= b; i++) { const X = this.sx(line[i * 2]), Y = this.sy(line[i * 2 + 1]); if (i === a) ctx.moveTo(X, Y); else ctx.lineTo(X, Y) }
      ctx.strokeStyle = th.line
      ctx.lineWidth = 2.5
      ctx.lineJoin = 'round'
      ctx.stroke()
    }

    // --- the flag
    if (Number.isFinite(stage.finishX) && stage.finishX > x0 && stage.finishX < x1) this.flag(stage.finishX, stage.h(stage.finishX), th)

    // --- coins and cans
    for (const coin of stage.coins) {
      if (coin.taken || coin.x < x0 || coin.x > x1) continue
      const X = this.sx(coin.x), Y = this.sy(coin.y + Math.sin(this.t * 3 + coin.x) * 0.08)
      if (coin.fuel) {
        const u = s * 0.5
        ctx.fillStyle = '#e63946'; ctx.strokeStyle = th.line; ctx.lineWidth = 2.5
        ctx.beginPath(); ctx.roundRect(X - u * 0.8, Y - u, u * 1.6, u * 2, u * 0.25); ctx.fill(); ctx.stroke()
        ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.roundRect(X - u * 0.5, Y - u * 1.3, u * 0.6, u * 0.4, 2); ctx.fill(); ctx.stroke()
        ctx.fillStyle = '#fff1d6'; ctx.font = `${u * 1.1}px Bungee, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        ctx.fillText('F', X, Y + u * 0.1)
      } else {
        const squeeze = Math.abs(Math.cos(this.t * 2.6 + coin.x * 0.7)) * 0.75 + 0.25
        const r = s * 0.33
        ctx.fillStyle = '#ffc93c'; ctx.strokeStyle = '#8a5a00'; ctx.lineWidth = 2
        ctx.beginPath(); ctx.ellipse(X, Y, r * squeeze, r, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        ctx.fillStyle = '#fff3b0'
        ctx.beginPath(); ctx.ellipse(X - r * 0.2 * squeeze, Y - r * 0.2, r * 0.28 * squeeze, r * 0.42, 0, 0, Math.PI * 2); ctx.fill()
      }
    }

    // --- everything that is a body, back to front
    const order: Record<string, number> = { post: 0, ramp: 1, plank: 2, seesaw: 2, crate: 3, barrel: 3, boulder: 3, chassis: 4, melon: 5, wheel: 7 }
    const list: [SoftBody, Skin][] = []
    for (const [b, skin] of stage.skins) {
      if (skin.kind === 'ground' || b.maxX < x0 || b.minX > x1) continue
      list.push([b, skin])
    }
    list.sort((p, q) => (order[p[1].kind] ?? 3) - (order[q[1].kind] ?? 3))
    let bedDrawn = false
    for (const [b, skin] of list) {
      if (skin.kind === 'wheel' && !bedDrawn) { this.bedSide(stage, th); bedDrawn = true }
      this.body(stage, b, skin, th)
    }
    if (!bedDrawn) this.bedSide(stage, th)

    // --- dust
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i]
      p.life -= dt
      if (p.life <= 0) { this.puffs.splice(i, 1); continue }
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 1.5 * dt; p.vx *= 0.96
      const f = p.life / p.max
      ctx.globalAlpha = f * 0.75
      ctx.fillStyle = p.color
      ctx.beginPath(); ctx.arc(this.sx(p.x), this.sy(p.y), p.size * s * (1.6 - f), 0, Math.PI * 2); ctx.fill()
    }
    ctx.globalAlpha = 1

    // --- words that float up
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i]
      p.life -= dt
      if (p.life <= 0) { this.pops.splice(i, 1); continue }
      p.y += dt * 1.6
      const f = Math.min(1, p.life / 0.4), grow = Math.min(1, (1.3 - p.life) / 0.12)
      ctx.globalAlpha = f
      ctx.font = `${Math.round(Math.max(15, s * 0.62) * (0.6 + 0.4 * grow))}px Bungee, sans-serif`
      ctx.lineWidth = 5; ctx.strokeStyle = th.line; ctx.lineJoin = 'round'
      ctx.strokeText(p.text, this.sx(p.x), this.sy(p.y))
      ctx.fillStyle = p.color
      ctx.fillText(p.text, this.sx(p.x), this.sy(p.y))
    }
    ctx.globalAlpha = 1
    ctx.restore()
  }

  private flag(x: number, y: number, th: Theme): void {
    const ctx = this.ctx, s = this.scale
    const X = this.sx(x), Y = this.sy(y)
    ctx.strokeStyle = th.line; ctx.lineWidth = 5; ctx.lineCap = 'round'
    ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X, Y - s * 4.2); ctx.stroke()
    ctx.strokeStyle = '#fff1d6'; ctx.lineWidth = 2
    ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X, Y - s * 4.2); ctx.stroke()
    const cw = s * 0.42, top = Y - s * 4.2
    for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) {
      const wave = Math.sin(this.t * 5 + i * 0.9) * s * 0.07 * i
      ctx.fillStyle = (i + j) % 2 ? '#1d1226' : '#fff6e6'
      ctx.fillRect(X + i * cw, top + j * cw + wave, cw + 0.6, cw + 0.6)
    }
    ctx.lineCap = 'butt'
  }

  /** The near wall of the bed, over the cargo, so melons ride in the truck and not on it. */
  private bedSide(stage: Stage, th: Theme): void {
    const ctx = this.ctx, car = stage.car, p = this.p
    const quad = (pts: number[], fill: string, stroke = true) => {
      ctx.beginPath()
      for (let i = 0; i < pts.length; i += 2) { car.toWorld(pts[i], pts[i + 1], p); if (i === 0) ctx.moveTo(this.sx(p.x), this.sy(p.y)); else ctx.lineTo(this.sx(p.x), this.sy(p.y)) }
      ctx.closePath()
      ctx.fillStyle = fill; ctx.fill()
      if (stroke) { ctx.strokeStyle = th.line; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.stroke() }
    }
    quad([-2.5, 0.02, 0.3, 0.02, 0.3, 0.92, -2.5, 0.92], '#ef5b4a')
    quad([-2.5, 0.5, 0.3, 0.5, 0.3, 0.68, -2.5, 0.68], '#fff1d6', false)
    // window and headlight on the cab
    quad([0.62, 0.98, 1.36, 0.98, 1.14, 1.56, 0.62, 1.56], stage.spec.sky === 3 ? '#ffe9a8' : '#bfeaf5')
    car.toWorld(2.18, 0.5, p)
    ctx.fillStyle = '#ffe9a8'; ctx.strokeStyle = th.line; ctx.lineWidth = 2
    ctx.beginPath(); ctx.arc(this.sx(p.x), this.sy(p.y), this.scale * 0.13, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    if (stage.spec.sky === 3) {
      // headlight beam
      const a = car.angle(), q = { x: 0, y: 0 }
      car.toWorld(2.3, 0.5, q)
      const X = this.sx(q.x), Y = this.sy(q.y), L = this.scale * 9
      const g = ctx.createLinearGradient(X, Y, X + Math.cos(a) * L, Y - Math.sin(a) * L)
      g.addColorStop(0, 'rgba(255,233,168,0.42)'); g.addColorStop(1, 'rgba(255,233,168,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.moveTo(X, Y)
      ctx.lineTo(X + Math.cos(a + 0.2) * L, Y - Math.sin(a + 0.2) * L)
      ctx.lineTo(X + Math.cos(a - 0.2) * L, Y - Math.sin(a - 0.2) * L)
      ctx.closePath(); ctx.fill()
    }
  }

  private body(stage: Stage, b: SoftBody, skin: Skin, th: Theme): void {
    const ctx = this.ctx, s = this.scale
    ctx.lineJoin = 'round'
    ctx.strokeStyle = th.line
    ctx.lineWidth = 2.5
    switch (skin.kind) {
      case 'chassis': {
        this.outline(b, false)
        ctx.fillStyle = '#ef5b4a'
        ctx.fill(); ctx.stroke()
        break
      }
      case 'wheel': {
        this.outline(b, true)
        ctx.fillStyle = '#2a2633'
        ctx.fill(); ctx.stroke()
        const hx = this.sx(b.x[0]), hy = this.sy(b.x[1])
        const a = Math.atan2(b.x[3] - b.x[1], b.x[2] - b.x[0])
        const r = s * TUNING.wheelRadius
        ctx.fillStyle = '#fff1d6'
        ctx.beginPath(); ctx.arc(hx, hy, r * 0.52, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        ctx.lineWidth = 3
        ctx.beginPath()
        for (let k = 0; k < 3; k++) {
          const t = a + (k * Math.PI * 2) / 3
          ctx.moveTo(hx, hy); ctx.lineTo(hx + Math.cos(t) * r * 0.5, hy - Math.sin(t) * r * 0.5)
        }
        ctx.stroke()
        ctx.fillStyle = '#ef5b4a'
        ctx.beginPath(); ctx.arc(hx, hy, r * 0.16, 0, Math.PI * 2); ctx.fill()
        break
      }
      case 'melon': {
        this.outline(b, true)
        ctx.fillStyle = '#58b368'
        ctx.fill()
        // stripes, clipped to the fruit and turning with it
        ctx.save()
        ctx.clip()
        const cx = this.sx(b.x[0]), cy = this.sy(b.x[1])
        const a = Math.atan2(b.x[3] - b.x[1], b.x[2] - b.x[0])
        ctx.translate(cx, cy); ctx.rotate(-a)
        ctx.strokeStyle = '#2f7d4f'; ctx.lineWidth = s * 0.07
        for (const k of [-0.55, -0.2, 0.15, 0.5]) { ctx.beginPath(); ctx.ellipse(k * s * 0.5, 0, s * 0.1, s * 0.4, 0, 0, Math.PI * 2); ctx.stroke() }
        ctx.restore()
        this.outline(b, true)
        ctx.strokeStyle = th.line; ctx.lineWidth = 2.5
        ctx.stroke()
        // a face that knows what is coming
        const scared = !stage.car.grounded || stage.car.airTime > 0.05
        ctx.fillStyle = '#17131c'
        const e = s * 0.045
        ctx.beginPath(); ctx.arc(cx - s * 0.09, cy - s * 0.02, scared ? e * 1.3 : e, 0, Math.PI * 2); ctx.arc(cx + s * 0.09, cy - s * 0.02, scared ? e * 1.3 : e, 0, Math.PI * 2); ctx.fill()
        ctx.strokeStyle = '#17131c'; ctx.lineWidth = 1.6
        ctx.beginPath()
        if (scared) ctx.ellipse(cx, cy + s * 0.11, e * 0.9, e * 1.2, 0, 0, Math.PI * 2)
        else ctx.arc(cx, cy + s * 0.05, s * 0.07, 0.15 * Math.PI, 0.85 * Math.PI)
        ctx.stroke()
        break
      }
      case 'crate': {
        this.outline(b, false)
        ctx.fillStyle = '#e0a458'
        ctx.fill(); ctx.stroke()
        // two braces, corner to corner: the body is a 2×2 box, so the corners are known
        const o = b.outline, n = o.length, q = n / 4
        ctx.lineWidth = 2; ctx.strokeStyle = '#8a5a2b'
        ctx.beginPath()
        for (const [i, j] of [[0, 2 * q], [q, 3 * q]]) {
          ctx.moveTo(this.sx(b.x[o[i] * 2]), this.sy(b.x[o[i] * 2 + 1])); ctx.lineTo(this.sx(b.x[o[j] * 2]), this.sy(b.x[o[j] * 2 + 1]))
        }
        ctx.stroke()
        break
      }
      case 'barrel': {
        this.outline(b, true)
        ctx.fillStyle = '#4ea8de'
        ctx.fill(); ctx.stroke()
        const cx = this.sx(b.x[0]), cy = this.sy(b.x[1])
        ctx.lineWidth = 2; ctx.strokeStyle = '#1b4965'
        ctx.beginPath(); ctx.arc(cx, cy, s * 0.24, 0, Math.PI * 2); ctx.stroke()
        break
      }
      case 'boulder': {
        this.outline(b, false)
        ctx.fillStyle = '#9a8c98'
        ctx.fill(); ctx.stroke()
        const cx = this.sx(b.x[0]), cy = this.sy(b.x[1])
        const a = Math.atan2(b.x[3] - b.x[1], b.x[2] - b.x[0])
        ctx.fillStyle = 'rgba(0,0,0,0.16)'
        for (const [r, t] of [[0.45, 0.6], [0.5, 2.9], [0.3, 4.4]]) { ctx.beginPath(); ctx.arc(cx + Math.cos(a + t) * s * r, cy - Math.sin(a + t) * s * r, s * 0.13, 0, Math.PI * 2); ctx.fill() }
        break
      }
      case 'plank': case 'seesaw': {
        this.outline(b, false)
        ctx.fillStyle = skin.kind === 'plank' ? '#c98b4f' : '#f4cf5d'
        ctx.fill(); ctx.stroke()
        break
      }
      case 'ramp': {
        this.outline(b, false)
        ctx.fillStyle = '#ffd166'
        ctx.fill()
        ctx.save(); ctx.clip()
        ctx.strokeStyle = '#2a2633'; ctx.lineWidth = s * 0.28
        const X = this.sx(b.minX), Y = this.sy(b.minY)
        ctx.beginPath()
        for (let k = -6; k < 14; k++) { ctx.moveTo(X + k * s * 0.8, Y); ctx.lineTo(X + k * s * 0.8 + s * 3, Y - s * 3) }
        ctx.stroke()
        ctx.restore()
        this.outline(b, false)
        ctx.strokeStyle = th.line; ctx.lineWidth = 2.5; ctx.stroke()
        break
      }
      case 'post': {
        this.outline(b, false)
        ctx.fillStyle = '#6b4f3a'
        ctx.fill(); ctx.stroke()
        break
      }
    }
  }
}
