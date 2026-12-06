import type { SoftBody } from '../core/SoftBody'
import { BUNNY, type Bunny } from './Bunny'
import { VIEW_W, type Region, type Skin } from './Region'

const INK = '#4a3a3c'
const TAU = Math.PI * 2

interface Mood {
  sky: [string, string, string]
  sun: string; sunGlow: string; sunX: number; sunY: number
  far: string; mid: string; near: string
  earth: string; earthDeep: string; grass: string; grassDark: string
  cloud: string; water: [number, number, number]; foam: [number, number, number]
  shade: number
}

/** One sky per region: morning, noon, dusk, golden hour. */
const MOODS: Mood[] = [
  {
    sky: ['#8fd3f4', '#cdeefd', '#fff1d6'], sun: '#fff6c9', sunGlow: 'rgba(255,240,180,', sunX: 0.78, sunY: 0.22,
    far: '#bfe3d0', mid: '#9fd6a8', near: '#86c98c', earth: '#b98a5e', earthDeep: '#8f6645', grass: '#7ed05f', grassDark: '#58ab48',
    cloud: 'rgba(255,255,255,0.9)', water: [84, 176, 236], foam: [224, 246, 255], shade: 1,
  },
  {
    sky: ['#5fb6ee', '#a8dcf7', '#e6f7ff'], sun: '#ffffff', sunGlow: 'rgba(255,255,255,', sunX: 0.3, sunY: 0.14,
    far: '#a9d8e6', mid: '#8ccbb0', near: '#72bd8a', earth: '#a98862', earthDeep: '#7d6248', grass: '#74c96a', grassDark: '#4f9f57',
    cloud: 'rgba(255,255,255,0.95)', water: [64, 160, 226], foam: [214, 242, 255], shade: 1,
  },
  {
    sky: ['#3b3a78', '#8a5a9a', '#f4a57a'], sun: '#ffd9a0', sunGlow: 'rgba(255,190,130,', sunX: 0.2, sunY: 0.5,
    far: '#6a5a8e', mid: '#4f5a80', near: '#3f5a6a', earth: '#7a6258', earthDeep: '#54423f', grass: '#5aa86a', grassDark: '#3d7d55',
    cloud: 'rgba(255,200,190,0.5)', water: [70, 120, 190], foam: [200, 220, 255], shade: 0.86,
  },
  {
    sky: ['#f7a35c', '#ffd08a', '#fff0c4'], sun: '#fff4d0', sunGlow: 'rgba(255,220,150,', sunX: 0.7, sunY: 0.4,
    far: '#f0c89a', mid: '#d9c07a', near: '#b9c26a', earth: '#b88a58', earthDeep: '#8a6340', grass: '#a8cf5a', grassDark: '#7fa648',
    cloud: 'rgba(255,245,225,0.85)', water: [90, 170, 220], foam: [230, 245, 255], shade: 0.96,
  },
]

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16)
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(f > 1 ? v + (255 - v) * (f - 1) : v * f)))
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`
}

interface Bit {
  x: number; y: number; vx: number; vy: number
  life: number; max: number; size: number; color: string; gravity: number
  kind: 'dot' | 'leaf' | 'seed' | 'ring'
  spin: number
}
interface Label { x: number; y: number; text: string; size: number; box: boolean }

/**
 * Draws a region. Every solid thing is drawn straight from its particles, as a
 * smooth closed curve through its outline, so what is on screen is the physics
 * and not a picture of it. The bunny is its seven bodies, outlined as one
 * silhouette and filled, with a face put on the head.
 */
export class Draw {
  private ctx: CanvasRenderingContext2D
  private scale = 40
  private vh = 13.5
  private camX = 12
  private camY = 6
  private camSet = false
  private bits: Bit[] = []
  private labels: Label[] = []
  private shake = 0
  private clock = 0
  private blink = 0
  private nextBlink = 2
  private joy = 0
  private waterCanvas: HTMLCanvasElement | null = null
  private waterCtx: CanvasRenderingContext2D | null = null
  private dropSprite: HTMLCanvasElement | null = null

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
  }

  /** the most device pixels drawn per CSS pixel; lowered when frames come out slow */
  maxDpr = 2

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr)
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    this.canvas.width = Math.max(2, Math.round(w * dpr))
    this.canvas.height = Math.max(2, Math.round(h * dpr))
    this.scale = this.canvas.width / VIEW_W
    this.vh = this.canvas.height / this.scale
  }

  /** Where a point of the world is on the page, in CSS pixels. */
  project(x: number, y: number): { x: number; y: number } {
    const k = this.canvas.clientWidth / this.canvas.width
    return { x: (this.canvas.width / 2 + (x - this.camX) * this.scale) * k, y: (this.canvas.height / 2 - (y - this.camY) * this.scale) * k }
  }

  /** Jump the camera to the bunny, instead of gliding there. */
  snap(): void { this.camSet = false }

  // ------------------------------------------------------------------- effects

  burst(x: number, y: number, count: number, colors: string[], speed: number, gravity = 14, size = 0.11, kind: Bit['kind'] = 'dot'): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU
      const s = speed * (0.35 + Math.random() * 0.65)
      const life = 0.45 + Math.random() * 0.55
      this.bits.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s + speed * 0.35,
        life, max: life, size: size * (0.6 + Math.random() * 0.8),
        color: colors[i % colors.length], gravity, kind, spin: Math.random() * 6,
      })
    }
  }

  cheer(): void { this.joy = 1 }

  // ------------------------------------------------------------------- helpers

  private path(b: SoftBody): void {
    const ctx = this.ctx
    const o = b.outline, m = o.length, x = b.x
    let px = x[o[m - 1] * 2], py = x[o[m - 1] * 2 + 1]
    let qx = x[o[0] * 2], qy = x[o[0] * 2 + 1]
    ctx.beginPath()
    ctx.moveTo((px + qx) / 2, (py + qy) / 2)
    for (let i = 0; i < m; i++) {
      px = qx; py = qy
      const n = o[(i + 1) % m]
      qx = x[n * 2]; qy = x[n * 2 + 1]
      ctx.quadraticCurveTo(px, py, (px + qx) / 2, (py + qy) / 2)
    }
    ctx.closePath()
  }

  private poly(b: SoftBody): void {
    const ctx = this.ctx
    const o = b.outline
    ctx.beginPath()
    ctx.moveTo(b.x[o[0] * 2], b.x[o[0] * 2 + 1])
    for (let i = 1; i < o.length; i++) ctx.lineTo(b.x[o[i] * 2], b.x[o[i] * 2 + 1])
    ctx.closePath()
  }

  private centroid(b: SoftBody, out: { x: number; y: number }): void {
    let x = 0, y = 0
    for (const i of b.outline) { x += b.x[i * 2]; y += b.x[i * 2 + 1] }
    out.x = x / b.outline.length; out.y = y / b.outline.length
  }

  /** The centre line of a stalk built as a 1-wide box: base first. */
  private spine(b: SoftBody): number[] {
    const seg = (b.n - 2) / 2
    const pts: number[] = []
    for (let j = 0; j <= seg; j++) {
      const r = 1 + j, l = j === 0 ? 0 : seg + 2 + (seg - j)
      pts.push((b.x[r * 2] + b.x[l * 2]) / 2, (b.x[r * 2 + 1] + b.x[l * 2 + 1]) / 2)
    }
    return pts
  }

  private curve(pts: number[]): void {
    const ctx = this.ctx
    ctx.beginPath()
    ctx.moveTo(pts[0], pts[1])
    for (let i = 2; i < pts.length - 2; i += 2) {
      ctx.quadraticCurveTo(pts[i], pts[i + 1], (pts[i] + pts[i + 2]) / 2, (pts[i + 1] + pts[i + 3]) / 2)
    }
    ctx.lineTo(pts[pts.length - 2], pts[pts.length - 1])
  }

  private dot(x: number, y: number, r: number): void {
    this.ctx.beginPath()
    this.ctx.arc(x, y, r, 0, TAU)
    this.ctx.fill()
  }

  private carrotIcon(x: number, y: number, s: number, kind: 'carrot' | 'gold' | 'berry'): void {
    const ctx = this.ctx
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(s, s)
    if (kind === 'berry') {
      ctx.fillStyle = '#c0407a'
      this.dot(-0.12, 0, 0.14); this.dot(0.12, 0, 0.14); this.dot(0, 0.16, 0.14)
      ctx.fillStyle = 'rgba(255,255,255,0.6)'
      this.dot(-0.15, 0.05, 0.04); this.dot(0.09, 0.05, 0.04)
      ctx.restore()
      return
    }
    if (kind === 'gold') {
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.9)
      g.addColorStop(0, 'rgba(255,230,120,0.75)')
      g.addColorStop(1, 'rgba(255,230,120,0)')
      ctx.fillStyle = g
      this.dot(0, 0, 0.9)
    }
    ctx.rotate(-0.35)
    ctx.strokeStyle = kind === 'gold' ? '#9fd86a' : '#5fae4a'
    ctx.lineWidth = 0.09
    ctx.lineCap = 'round'
    for (const a of [-0.5, 0, 0.5]) {
      ctx.beginPath(); ctx.moveTo(0, 0.18); ctx.lineTo(Math.sin(a) * 0.3, 0.2 + Math.cos(a) * 0.3); ctx.stroke()
    }
    ctx.fillStyle = kind === 'gold' ? '#ffcf3a' : '#ff8a3c'
    ctx.beginPath()
    ctx.moveTo(-0.19, 0.14)
    ctx.quadraticCurveTo(0, 0.34, 0.19, 0.14)
    ctx.quadraticCurveTo(0.12, -0.2, 0, -0.46)
    ctx.quadraticCurveTo(-0.12, -0.2, -0.19, 0.14)
    ctx.fill()
    ctx.strokeStyle = kind === 'gold' ? '#e0a020' : '#e06a20'
    ctx.lineWidth = 0.035
    for (const yy of [0.05, -0.1, -0.24]) { ctx.beginPath(); ctx.moveTo(-0.1, yy); ctx.lineTo(0.0, yy - 0.03); ctx.stroke() }
    ctx.restore()
  }

  // ---------------------------------------------------------------- background

  private backdrop(r: Region, m: Mood): void {
    const ctx = this.ctx
    const W = this.canvas.width, H = this.canvas.height
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const g = ctx.createLinearGradient(0, 0, 0, H)
    g.addColorStop(0, m.sky[0]); g.addColorStop(0.55, m.sky[1]); g.addColorStop(1, m.sky[2])
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)
    // the higher the camera, the lower the land sits in the frame
    const lift = (this.camY - this.vh / 2) * this.scale
    // sun
    const sx = W * m.sunX, sy = H * m.sunY + lift * 0.04
    const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, H * 0.45)
    halo.addColorStop(0, m.sunGlow + '0.55)'); halo.addColorStop(1, m.sunGlow + '0)')
    ctx.fillStyle = halo
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = m.sun
    ctx.beginPath(); ctx.arc(sx, sy, H * 0.055, 0, TAU); ctx.fill()
    // clouds
    ctx.fillStyle = m.cloud
    for (let i = 0; i < 7; i++) {
      const span = W * 1.6
      const cx = ((i * 0.37 * span + this.clock * (6 + i * 2) - this.camX * this.scale * 0.08) % span + span) % span - W * 0.3
      const cy = H * (0.1 + ((i * 0.618) % 1) * 0.3) + lift * 0.06
      const s = H * (0.035 + (i % 3) * 0.012)
      for (const [dx, dy, k] of [[0, 0, 1], [1.2, 0.15, 0.8], [-1.1, 0.2, 0.7], [0.5, -0.5, 0.75]]) {
        ctx.beginPath(); ctx.ellipse(cx + dx * s, cy + dy * s, s * 1.3 * k, s * 0.8 * k, 0, 0, TAU); ctx.fill()
      }
    }
    // three ranges of hills, each sliding past at its own speed
    const hills = (par: number, base: number, amp: number, color: string, f: number, seed: number, trees: boolean) => {
      const y0 = H * base + lift * par * 0.5
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(0, H)
      const hy = (wx: number) => y0 - H * amp * (Math.sin(wx * f + seed) * 0.6 + Math.sin(wx * f * 2.3 + seed * 2) * 0.25 + Math.sin(wx * f * 0.4 + seed * 3) * 0.5)
      for (let px = 0; px <= W + 8; px += 8) ctx.lineTo(px, hy(px / this.scale + this.camX * par))
      ctx.lineTo(W, H)
      ctx.fill()
      if (!trees) return
      const step = 2.6
      const first = Math.floor((this.camX * par) / step) * step
      for (let wx = first - step; wx < first + VIEW_W + step * 2; wx += step) {
        const k = Math.abs(Math.sin(wx * 12.9898 + seed) * 43758.5453) % 1
        if (k < 0.45) continue
        const px = (wx + k - this.camX * par) * this.scale
        const py = hy(wx + k) + 2
        const s = this.scale * (0.5 + k * 0.7)
        ctx.beginPath()
        if (r.spec.mood === 2) { ctx.moveTo(px - s * 0.5, py); ctx.lineTo(px, py - s * 2.6); ctx.lineTo(px + s * 0.5, py) }
        else ctx.ellipse(px, py - s * 0.9, s * 0.7, s, 0, 0, TAU)
        ctx.fill()
      }
    }
    hills(0.12, 0.6, 0.08, m.far, 0.11, 1.3, false)
    hills(0.28, 0.7, 0.06, m.mid, 0.17, 4.1, true)
    hills(0.5, 0.82, 0.05, m.near, 0.23, 7.7, true)
  }

  private terrain(r: Region, m: Mood): void {
    const ctx = this.ctx
    const p = r.profile
    const x0 = this.camX - VIEW_W / 2 - 1, x1 = this.camX + VIEW_W / 2 + 1
    const bottom = this.camY - this.vh / 2 - 1
    ctx.beginPath()
    ctx.moveTo(p[0], Math.min(0, bottom))
    for (let i = 0; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1])
    ctx.lineTo(p[p.length - 2], Math.min(0, bottom))
    ctx.closePath()
    const g = ctx.createLinearGradient(0, this.camY + this.vh / 2, 0, this.camY - this.vh / 2)
    g.addColorStop(0, m.earth); g.addColorStop(1, m.earthDeep)
    ctx.fillStyle = g
    ctx.fill()
    // pebbles in the soil
    ctx.fillStyle = 'rgba(0,0,0,0.08)'
    for (let x = Math.floor(x0 / 1.7) * 1.7; x < x1; x += 1.7) {
      const k = Math.abs(Math.sin(x * 78.233) * 43758.5453) % 1
      const y = r.h(x) - 0.6 - k * 2.2
      if (y > 0.2) { ctx.beginPath(); ctx.ellipse(x + k, y, 0.16 + k * 0.14, 0.1 + k * 0.06, 0, 0, TAU); ctx.fill() }
    }
    // turf along the top; bare earth down the cliffs
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    for (const [width, color, dy] of [[0.5, m.grassDark, -0.12], [0.3, m.grass, 0.02]] as const) {
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.beginPath()
      let pen = false
      for (let i = 0; i + 3 < p.length; i += 2) {
        const flat = p[i + 2] - p[i] > 1e-6 && Math.abs(p[i + 3] - p[i + 1]) / (p[i + 2] - p[i]) < 1.6
        if (!flat || p[i + 2] < x0 || p[i] > x1) { pen = false; continue }
        if (!pen) ctx.moveTo(p[i], p[i + 1] + dy)
        ctx.lineTo(p[i + 2], p[i + 3] + dy)
        pen = true
      }
      ctx.stroke()
    }
  }

  // -------------------------------------------------------------------- things

  private thing(b: SoftBody, skin: Skin, r: Region): void {
    const ctx = this.ctx
    const c = { x: 0, y: 0 }
    switch (skin.kind) {
      case 'ledge': case 'cracked': {
        const w = b.maxX - b.minX, h = b.maxY - b.minY
        ctx.fillStyle = skin.kind === 'cracked' ? '#b7a590' : '#8d7f72'
        ctx.beginPath(); ctx.roundRect(b.minX, b.minY, w, h, 0.14); ctx.fill()
        ctx.fillStyle = 'rgba(255,255,255,0.14)'
        ctx.beginPath(); ctx.roundRect(b.minX + 0.08, b.maxY - 0.2, w - 0.16, 0.12, 0.06); ctx.fill()
        if (skin.kind === 'cracked') {
          ctx.strokeStyle = 'rgba(70,50,40,0.6)'
          ctx.lineWidth = 0.05
          const n = Math.max(2, Math.round(Math.max(w, h) / 1.3))
          for (let k = 0; k < n; k++) {
            const t = (k + 0.5) / n
            const px = w > h ? b.minX + w * t : b.minX + w * 0.5, py = w > h ? b.minY + h * 0.5 : b.minY + h * t
            ctx.beginPath()
            ctx.moveTo(px - 0.3, py + 0.18); ctx.lineTo(px - 0.05, py - 0.02); ctx.lineTo(px + 0.12, py + 0.1); ctx.lineTo(px + 0.32, py - 0.16)
            ctx.stroke()
          }
        } else {
          // moss on top
          ctx.fillStyle = '#6fb85e'
          ctx.beginPath(); ctx.roundRect(b.minX - 0.05, b.maxY - 0.1, w + 0.1, 0.2, 0.1); ctx.fill()
        }
        break
      }
      case 'rock': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = 'rgba(60,50,50,0.35)'; ctx.lineWidth = 0.06; ctx.stroke()
        this.centroid(b, c)
        ctx.fillStyle = 'rgba(255,255,255,0.2)'
        ctx.beginPath(); ctx.ellipse(c.x - 0.12, c.y + 0.14, 0.22, 0.1, -0.4, 0, TAU); ctx.fill()
        break
      }
      case 'log': case 'plank': {
        this.poly(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.lineJoin = 'round'
        ctx.strokeStyle = shade(skin.color, 0.7); ctx.lineWidth = skin.kind === 'log' ? 0.1 : 0.05; ctx.stroke()
        if (skin.kind === 'log') {
          // growth rings on the cut ends
          const o = b.outline, n = o.length
          const seg = (n - 2) / 2
          for (const [i, j] of [[0, n - 1], [seg, seg + 1]]) {
            const ex = (b.x[o[i] * 2] + b.x[o[j] * 2]) / 2, ey = (b.x[o[i] * 2 + 1] + b.x[o[j] * 2 + 1]) / 2
            ctx.fillStyle = '#e6c9a0'; this.dot(ex, ey, 0.22)
            ctx.strokeStyle = '#b98a5e'; ctx.lineWidth = 0.035
            ctx.beginPath(); ctx.arc(ex, ey, 0.12, 0, TAU); ctx.stroke()
          }
        }
        break
      }
      case 'hay': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = '#c9a53c'; ctx.lineWidth = 0.07; ctx.stroke()
        // the twine: across the bale wherever it is squashed to
        const o = b.outline
        ctx.strokeStyle = '#b5832f'; ctx.lineWidth = 0.06
        for (const t of [1, 2]) {
          ctx.beginPath()
          ctx.moveTo(b.x[o[t] * 2], b.x[o[t] * 2 + 1])
          ctx.lineTo(b.x[o[9 - t] * 2], b.x[o[9 - t] * 2 + 1])
          ctx.stroke()
        }
        break
      }
      case 'pumpkin': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = '#c96a24'; ctx.lineWidth = 0.06; ctx.stroke()
        const hx = b.x[0], hy = b.x[1]
        const top = b.outline[Math.floor(b.outline.length / 4)], bot = b.outline[Math.floor((b.outline.length * 3) / 4)]
        ctx.lineWidth = 0.045
        for (const k of [-0.5, 0, 0.5]) {
          ctx.beginPath()
          ctx.moveTo(b.x[top * 2], b.x[top * 2 + 1])
          ctx.quadraticCurveTo(hx + k * 1.2 * (b.maxX - b.minX) * 0.5, hy, b.x[bot * 2], b.x[bot * 2 + 1])
          ctx.stroke()
        }
        ctx.strokeStyle = '#5f8a3a'; ctx.lineWidth = 0.12; ctx.lineCap = 'round'
        const ux = b.x[top * 2] - hx, uy = b.x[top * 2 + 1] - hy, ul = Math.hypot(ux, uy) || 1
        ctx.beginPath(); ctx.moveTo(b.x[top * 2], b.x[top * 2 + 1]); ctx.lineTo(b.x[top * 2] + (ux / ul) * 0.2, b.x[top * 2 + 1] + (uy / ul) * 0.2); ctx.stroke()
        break
      }
      case 'trunk': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = shade(skin.color, 0.75); ctx.lineWidth = 0.06; ctx.stroke()
        break
      }
      case 'canopy': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = shade(skin.color, 0.72); ctx.lineWidth = 0.09; ctx.stroke()
        this.centroid(b, c)
        const o = b.outline
        ctx.fillStyle = shade(skin.color, 1.22)
        for (let k = 0; k < o.length; k += 4) {
          const px = c.x + (b.x[o[k] * 2] - c.x) * 0.55, py = c.y + (b.x[o[k] * 2 + 1] - c.y) * 0.55 + 0.15
          this.dot(px, py, 0.34)
        }
        ctx.fillStyle = shade(skin.color, 0.84)
        for (let k = 2; k < o.length; k += 5) {
          const px = c.x + (b.x[o[k] * 2] - c.x) * 0.5, py = c.y + (b.x[o[k] * 2 + 1] - c.y) * 0.5 - 0.2
          this.dot(px, py, 0.2)
        }
        break
      }
      case 'apple': {
        this.centroid(b, c)
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.fillStyle = 'rgba(255,255,255,0.45)'; this.dot(c.x - 0.08, c.y + 0.08, 0.06)
        ctx.fillStyle = '#5fae4a'
        ctx.beginPath(); ctx.ellipse(c.x + 0.1, c.y + 0.26, 0.11, 0.05, 0.6, 0, TAU); ctx.fill()
        break
      }
      case 'cap': {
        const cap = r.caps.find(q => q.body === b)!
        ctx.fillStyle = '#f6ead6'
        const squash = 1 - cap.kick * 0.25
        ctx.beginPath(); ctx.roundRect(cap.x - cap.r * 0.3, cap.y - 0.46, cap.r * 0.6, 0.6 * squash, 0.12); ctx.fill()
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = shade(skin.color, 0.7); ctx.lineWidth = 0.07; ctx.stroke()
        ctx.fillStyle = 'rgba(255,255,255,0.9)'
        const bx = b.x[2 * 2], by = b.x[2 * 2 + 1]
        for (const [k, t, s] of [[6, 0.6, 0.13], [9, 0.62, 0.17], [11, 0.6, 0.11], [7, 0.3, 0.08]] as const) {
          this.dot(bx + (b.x[k * 2] - bx) * t, by + (b.x[k * 2 + 1] - by) * t, s)
        }
        break
      }
      case 'puff': {
        this.centroid(b, c)
        ctx.strokeStyle = 'rgba(255,255,255,0.95)'
        ctx.lineWidth = 0.035
        ctx.lineCap = 'round'
        for (let k = 0; k < 14; k++) {
          const a = (k / 14) * TAU + skin.seed * 6
          ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(c.x + Math.cos(a) * 0.4, c.y + Math.sin(a) * 0.4); ctx.stroke()
          ctx.fillStyle = '#ffffff'; this.dot(c.x + Math.cos(a) * 0.4, c.y + Math.sin(a) * 0.4, 0.05)
        }
        ctx.fillStyle = 'rgba(255,255,255,0.5)'; this.dot(c.x, c.y, 0.3)
        break
      }
      case 'pad': {
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = '#3f8f52'; ctx.lineWidth = 0.06; ctx.stroke()
        // a flower on the first of them
        if (skin.seed > 0.5) {
          const tx = b.x[4 * 2], ty = b.x[4 * 2 + 1]
          ctx.fillStyle = '#ffd6e6'
          for (let k = 0; k < 5; k++) this.dot(tx + Math.cos(k * 1.257) * 0.13, ty + 0.12 + Math.sin(k * 1.257) * 0.09, 0.1)
          ctx.fillStyle = '#ffd34f'; this.dot(tx, ty + 0.12, 0.07)
        }
        break
      }
      case 'frog': case 'kit': {
        this.critter(b, skin, r)
        break
      }
      case 'turtle': {
        const cr = r.critters.find(q => q.body === b)!
        const dir = cr.dir
        const fx = b.x[(dir > 0 ? 1 : 8) * 2], fy = b.x[(dir > 0 ? 1 : 8) * 2 + 1]
        ctx.fillStyle = '#8fcf8a'
        ctx.beginPath(); ctx.ellipse(fx + dir * 0.22, fy + 0.08, 0.3, 0.22, 0, 0, TAU); ctx.fill()
        ctx.fillStyle = INK; this.dot(fx + dir * 0.34, fy + 0.14, 0.045)
        const pad = Math.sin(this.clock * 4) * 0.2
        ctx.fillStyle = '#8fcf8a'
        for (const k of [4, 12]) {
          ctx.beginPath(); ctx.ellipse(b.x[k * 2], b.x[k * 2 + 1] - 0.1, 0.3, 0.12, (k === 4 ? 1 : -1) * (0.5 + pad), 0, TAU); ctx.fill()
        }
        this.path(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = '#3f7a50'; ctx.lineWidth = 0.08; ctx.stroke()
        ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 0.05
        for (const k of [3, 5, 7]) {
          ctx.beginPath(); ctx.moveTo(b.x[0], b.x[1]); ctx.lineTo(b.x[0] + (b.x[k * 2] - b.x[0]) * 0.8, b.x[1] + (b.x[k * 2 + 1] - b.x[1]) * 0.8); ctx.stroke()
        }
        break
      }
      case 'wheel': {
        this.poly(b)
        ctx.fillStyle = skin.color; ctx.fill()
        ctx.strokeStyle = '#7a5230'; ctx.lineWidth = 0.08; ctx.lineJoin = 'round'; ctx.stroke()
        ctx.fillStyle = '#5f4028'; this.dot(b.x[0], b.x[1], 0.22)
        break
      }
      case 'peg': {
        ctx.fillStyle = skin.color
        this.dot((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, 0.12)
        break
      }
    }
  }

  private critter(b: SoftBody, skin: Skin, r: Region): void {
    const ctx = this.ctx
    const cr = r.critters.find(q => q.body === b)
    const dir = cr?.dir ?? 1
    const top = b.x[3 * 2 + 1] > b.x[8 * 2 + 1] ? 3 : 8
    const tx = b.x[top * 2], ty = b.x[top * 2 + 1]
    const cx = b.x[0], cy = b.x[1]
    const ux = tx - cx, uy = ty - cy, ul = Math.hypot(ux, uy) || 1
    const nx = ux / ul, ny = uy / ul
    if (skin.kind === 'kit') {
      // two small ears
      ctx.strokeStyle = INK; ctx.lineCap = 'round'
      for (const s of [-1, 1]) {
        const bx = tx - dir * 0.1 + s * 0.09, by = ty - 0.05
        ctx.lineWidth = 0.2; ctx.strokeStyle = INK
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + nx * 0.3 - dir * 0.08, by + ny * 0.34); ctx.stroke()
        ctx.lineWidth = 0.13; ctx.strokeStyle = skin.color
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + nx * 0.3 - dir * 0.08, by + ny * 0.34); ctx.stroke()
      }
    }
    this.path(b)
    ctx.fillStyle = skin.color; ctx.fill()
    ctx.strokeStyle = skin.kind === 'frog' ? '#3f8a34' : INK
    ctx.lineWidth = 0.06; ctx.stroke()
    if (skin.kind === 'frog') {
      for (const s of [-1, 1]) {
        const ex = tx + s * 0.16, ey = ty + 0.02
        ctx.fillStyle = skin.color; this.dot(ex, ey, 0.12)
        ctx.fillStyle = '#fff'; this.dot(ex, ey + 0.01, 0.085)
        ctx.fillStyle = INK; this.dot(ex + dir * 0.02, ey + 0.01, 0.045)
      }
      ctx.strokeStyle = '#2f6a2a'; ctx.lineWidth = 0.035
      ctx.beginPath(); ctx.arc(cx, cy + 0.05, 0.16, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke()
    } else {
      ctx.fillStyle = INK
      this.dot(cx + dir * 0.14, cy + 0.07, 0.045)
      ctx.fillStyle = '#ff9fb5'; this.dot(cx + dir * 0.31, cy, 0.035)
      ctx.fillStyle = '#fff'; this.dot(cx - dir * 0.33, cy - 0.02, 0.1)
    }
  }

  private plant(b: SoftBody, skin: Skin, berries: number): void {
    const ctx = this.ctx
    ctx.lineCap = 'round'
    if (skin.kind === 'bush') {
      this.path(b)
      ctx.globalAlpha = 0.93
      ctx.fillStyle = skin.color; ctx.fill()
      ctx.globalAlpha = 1
      ctx.strokeStyle = shade(skin.color, 0.72); ctx.lineWidth = 0.08; ctx.stroke()
      const c = { x: 0, y: 0 }
      this.centroid(b, c)
      const o = b.outline
      ctx.fillStyle = shade(skin.color, 1.2)
      for (let k = 1; k < o.length; k += 3) this.dot(c.x + (b.x[o[k] * 2] - c.x) * 0.5, c.y + (b.x[o[k] * 2 + 1] - c.y) * 0.5, 0.2)
      if (berries > 0) {
        ctx.fillStyle = '#c0407a'
        for (let k = 0; k < o.length; k += 2) this.dot(c.x + (b.x[o[k] * 2] - c.x) * 0.72, c.y + (b.x[o[k] * 2 + 1] - c.y) * 0.72, 0.085)
      }
      return
    }
    const s = this.spine(b)
    const n = s.length
    const tx = s[n - 2], ty = s[n - 1]
    if (skin.kind === 'grass') {
      ctx.strokeStyle = skin.seed > 0.5 ? skin.color : shade(skin.color, 0.85)
      ctx.lineWidth = 0.09
      const lean = tx - s[0]
      for (const k of [-1, 0, 1]) {
        ctx.beginPath()
        ctx.moveTo(s[0] + k * 0.07, s[1])
        ctx.quadraticCurveTo(s[2] + k * 0.12, s[3], tx + k * (0.2 + skin.seed * 0.1) + lean * 0.3, ty - Math.abs(k) * 0.12)
        ctx.stroke()
      }
      return
    }
    ctx.strokeStyle = skin.kind === 'frond' ? '#6fae55' : skin.kind === 'reed' ? '#5f9e4a' : '#6fb85a'
    ctx.lineWidth = skin.kind === 'reed' ? 0.09 : 0.07
    this.curve(s)
    ctx.stroke()
    if (skin.kind === 'flower') {
      // a leaf on the stem
      ctx.fillStyle = '#6fb85a'
      ctx.beginPath(); ctx.ellipse(s[2] + 0.12, s[3], 0.16, 0.06, 0.5, 0, TAU); ctx.fill()
      ctx.fillStyle = skin.color
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * TAU + skin.seed
        this.dot(tx + Math.cos(a) * 0.15, ty + 0.05 + Math.sin(a) * 0.15, 0.115)
      }
      ctx.fillStyle = skin.color === '#ffd34f' ? '#e88a2a' : '#ffd34f'
      this.dot(tx, ty + 0.05, 0.09)
    } else if (skin.kind === 'reed') {
      ctx.strokeStyle = '#7a5236'
      ctx.lineWidth = 0.2
      ctx.beginPath(); ctx.moveTo(s[n - 4] + (tx - s[n - 4]) * 0.3, s[n - 3] + (ty - s[n - 3]) * 0.3); ctx.lineTo(tx, ty); ctx.stroke()
      // a blade beside it
      ctx.strokeStyle = '#6fae55'; ctx.lineWidth = 0.08
      ctx.beginPath(); ctx.moveTo(s[0] + 0.08, s[1]); ctx.quadraticCurveTo(s[2] + 0.3, s[3], s[4] + 0.5 + (tx - s[0]) * 0.5, s[5] - 0.1); ctx.stroke()
    } else if (skin.kind === 'frond') {
      ctx.fillStyle = skin.color
      for (let i = 2; i < n; i += 2) {
        const dx = s[i] - s[i - 2], dy = s[i + 1] - s[i - 1]
        const a = Math.atan2(dy, dx)
        for (const t of [0.35, 0.8]) {
          const px = s[i - 2] + dx * t, py = s[i - 1] + dy * t
          for (const side of [-1, 1]) {
            ctx.beginPath(); ctx.ellipse(px + Math.cos(a + side * 1.1) * 0.13, py + Math.sin(a + side * 1.1) * 0.13, 0.15, 0.055, a + side * 0.7, 0, TAU); ctx.fill()
          }
        }
      }
    }
  }

  // --------------------------------------------------------------------- bunny

  private bunny(bn: Bunny, dt: number): void {
    const ctx = this.ctx
    const side = bn.side >= 0 ? 1 : -1
    const fur = '#fffaf1', furFar = '#ece2d6'
    const order: [SoftBody, string][] = [
      [bn.tail, '#ffffff'], [bn.ears[0], furFar], [bn.feet[0], furFar],
      [bn.torso, fur], [bn.head, fur], [bn.feet[1], fur], [bn.ears[1], fur],
    ]
    // one outline round the lot: every part stroked first, then every part filled
    ctx.lineJoin = 'round'
    ctx.strokeStyle = INK
    ctx.lineWidth = 0.13
    for (const [b] of order) { this.path(b); ctx.stroke() }
    for (const [b, color] of order) {
      this.path(b)
      ctx.fillStyle = color
      ctx.fill()
      if (b === bn.ears[0]) {
        // the far ear shows again over the head a moment later; give it its lining now
        this.earLining(b)
      }
    }
    // belly
    const T = bn.torso
    const cx = T.x[0], cy = T.x[1]
    const th = bn.angle()
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(th)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.beginPath(); ctx.ellipse(side * 0.08, -0.14, 0.4, 0.22, 0, 0, TAU); ctx.fill()
    // haunch: the curve of the back leg
    ctx.strokeStyle = 'rgba(74,58,60,0.28)'
    ctx.lineWidth = 0.05
    ctx.beginPath(); ctx.arc(-side * 0.22, -0.08, 0.3, side > 0 ? 0.3 : Math.PI - 1.9, side > 0 ? 1.9 : Math.PI - 0.3); ctx.stroke()
    ctx.restore()
    this.earLining(bn.ears[1])
    // toes
    ctx.strokeStyle = 'rgba(74,58,60,0.4)'
    ctx.lineWidth = 0.035
    for (const f of bn.feet) {
      const fx = f.x[0], fy = f.x[1]
      const tx = f.x[(side > 0 ? 1 : 6) * 2], ty = f.x[(side > 0 ? 1 : 6) * 2 + 1]
      for (const t of [0.55, 0.78]) {
        const px = fx + (tx - fx) * t, py = fy + (ty - fy) * t
        ctx.beginPath(); ctx.moveTo(px, py + 0.09); ctx.lineTo(px + side * 0.03, py - 0.02); ctx.stroke()
      }
    }

    // ---- face
    const H = bn.head
    const hx = H.x[0], hy = H.x[1]
    const ha = bn.headAngle()
    const v = { x: 0, y: 0 }
    bn.velocity(v)
    this.blink -= dt
    if (this.blink < -0.12) { this.blink = this.nextBlink; this.nextBlink = 1.5 + Math.random() * 3 }
    this.joy = Math.max(0, this.joy - dt * 1.4)
    ctx.save()
    ctx.translate(hx, hy)
    ctx.rotate(ha)
    ctx.scale(side, 1)
    // cheek
    ctx.fillStyle = 'rgba(255,150,170,0.5)'
    ctx.beginPath(); ctx.ellipse(0.1, -0.12, 0.1, 0.07, 0, 0, TAU); ctx.fill()
    // eye
    const happy = this.joy > 0.3 || bn.gliding
    const wide = v.y < -9 || bn.thumping
    ctx.fillStyle = INK
    ctx.strokeStyle = INK
    ctx.lineWidth = 0.05
    ctx.lineCap = 'round'
    if (happy) {
      ctx.beginPath(); ctx.arc(0.13, 0.04, 0.07, 0.15, Math.PI - 0.15); ctx.stroke()
    } else if (this.blink < 0) {
      ctx.beginPath(); ctx.moveTo(0.07, 0.07); ctx.lineTo(0.19, 0.07); ctx.stroke()
    } else {
      const er = wide ? 0.085 : 0.068
      ctx.beginPath(); ctx.ellipse(0.13, 0.07, er, er * 1.15, 0, 0, TAU); ctx.fill()
      ctx.fillStyle = '#fff'
      this.dot(0.15, 0.1, 0.026)
    }
    // nose and mouth
    ctx.fillStyle = '#ff8fa8'
    ctx.beginPath(); ctx.ellipse(0.345, -0.02, 0.045, 0.035, 0, 0, TAU); ctx.fill()
    ctx.strokeStyle = 'rgba(74,58,60,0.7)'
    ctx.lineWidth = 0.028
    ctx.beginPath(); ctx.moveTo(0.33, -0.05); ctx.quadraticCurveTo(0.3, -0.12, 0.24, -0.1); ctx.stroke()
    // whiskers
    ctx.strokeStyle = 'rgba(74,58,60,0.35)'
    ctx.lineWidth = 0.02
    const tw = Math.sin(this.clock * 9) * 0.02
    for (const dy of [-0.02, -0.08]) {
      ctx.beginPath(); ctx.moveTo(0.3, dy - 0.02); ctx.lineTo(0.52, dy + tw + (dy + 0.05) * 1.5); ctx.stroke()
    }
    ctx.restore()

    // a charged hop shows
    if (bn.abilities.superHop && bn.charge > 0.15) {
      const k = Math.min(1, bn.charge / 0.4)
      ctx.strokeStyle = `rgba(255,220,90,${0.3 + 0.5 * k})`
      ctx.lineWidth = 0.06
      ctx.beginPath(); ctx.ellipse(cx, cy - BUNNY.crouchLeg - 0.1, 0.5 + 0.5 * k, 0.12 + 0.08 * k, 0, 0, TAU); ctx.stroke()
    }
  }

  private earLining(ear: SoftBody): void {
    const ctx = this.ctx
    const bx = ear.x[10 * 2], by = ear.x[10 * 2 + 1], tx = ear.x[4 * 2], ty = ear.x[4 * 2 + 1]
    ctx.strokeStyle = '#ffb3c4'
    ctx.lineWidth = 0.1
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(bx + (tx - bx) * 0.3, by + (ty - by) * 0.3)
    ctx.quadraticCurveTo(ear.x[0], ear.x[1], bx + (tx - bx) * 0.86, by + (ty - by) * 0.86)
    ctx.stroke()
  }

  // --------------------------------------------------------------------- water

  private drawWater(r: Region, m: Mood): void {
    const w = r.water
    if (!w || w.n === 0) return
    const K = 22
    const cw = Math.ceil(VIEW_W * K), ch = Math.ceil(this.vh * K)
    if (!this.waterCanvas || this.waterCanvas.width !== cw || this.waterCanvas.height !== ch) {
      this.waterCanvas = document.createElement('canvas')
      this.waterCanvas.width = cw
      this.waterCanvas.height = ch
      this.waterCtx = this.waterCanvas.getContext('2d', { willReadFrequently: true })
    }
    if (!this.dropSprite) {
      // one soft blob, stamped once per particle
      const R = Math.round(0.42 * K)
      this.dropSprite = document.createElement('canvas')
      this.dropSprite.width = this.dropSprite.height = R * 2
      const sc = this.dropSprite.getContext('2d')!
      const g = sc.createRadialGradient(R, R, 0, R, R, R)
      g.addColorStop(0, 'rgba(0,0,0,0.75)')
      g.addColorStop(0.5, 'rgba(0,0,0,0.3)')
      g.addColorStop(1, 'rgba(0,0,0,0)')
      sc.fillStyle = g
      sc.fillRect(0, 0, R * 2, R * 2)
    }
    const wc = this.waterCtx!, cv = this.waterCanvas, sp = this.dropSprite
    const R = sp.width / 2
    const left = this.camX - VIEW_W / 2, top = this.camY + this.vh / 2
    wc.clearRect(0, 0, cw, ch)
    let any = false
    for (let i = 0; i < w.n; i++) {
      const px = (w.x[i] - left) * K, py = (top - w.y[i]) * K
      if (px < -R || px > cw + R || py < -R || py > ch + R) continue
      wc.drawImage(sp, px - R, py - R)
      any = true
    }
    if (!any) return
    // Where enough blobs overlap there is water; the rim of that is the surface.
    const img = wc.getImageData(0, 0, cw, ch)
    const d = img.data
    const [cr, cg, cb] = m.water
    const [fr, fg, fb] = m.foam
    for (let k = 0; k < d.length; k += 4) {
      const a = d[k + 3]
      if (a < 84) { d[k + 3] = 0; continue }
      if (a < 122) {
        d[k] = fr; d[k + 1] = fg; d[k + 2] = fb
        d[k + 3] = a < 100 ? (a - 84) * 14 : 225
      } else { d[k] = cr; d[k + 1] = cg; d[k + 2] = cb; d[k + 3] = 150 }
    }
    wc.putImageData(img, 0, 0)
    const ctx = this.ctx
    ctx.save()
    ctx.scale(1, -1)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(cv, left, -top, VIEW_W, ch / K)
    ctx.restore()
  }

  // -------------------------------------------------------------------- render

  render(r: Region, dt: number): void {
    const ctx = this.ctx
    const m = MOODS[r.spec.mood] ?? MOODS[0]
    this.clock += dt
    this.labels.length = 0
    const bn = r.bunny
    const c = { x: 0, y: 0 }
    bn.centre(c)

    // camera: a little ahead of the bunny, never past the ends of the world
    const W = r.spec.width, Hh = r.spec.height
    const tx = Math.max(VIEW_W / 2, Math.min(W - VIEW_W / 2, c.x + bn.side * 2.4))
    const ty = this.vh >= Hh ? Hh / 2 : Math.max(this.vh / 2, Math.min(Hh - this.vh / 2, c.y + 1.8))
    if (!this.camSet) { this.camX = tx; this.camY = ty; this.camSet = true }
    this.camX += (tx - this.camX) * Math.min(1, dt * 3.2)
    this.camY += (ty - this.camY) * Math.min(1, dt * 3.5)

    this.backdrop(r, m)

    this.shake = Math.max(0, this.shake - dt * 3)
    const sh = this.shake * this.shake * 0.25
    const ox = this.canvas.width / 2 - (this.camX + (Math.random() - 0.5) * sh) * this.scale
    const oy = this.canvas.height / 2 + (this.camY + (Math.random() - 0.5) * sh) * this.scale
    ctx.setTransform(this.scale, 0, 0, -this.scale, ox, oy)
    const x0 = this.camX - VIEW_W / 2 - 3, x1 = this.camX + VIEW_W / 2 + 3
    const seen = (b: SoftBody) => b.maxX > x0 && b.minX < x1

    // wind, as streaks
    for (const f of r.winds) {
      if (f.x1 < x0 || f.x0 > x1) continue
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'
      ctx.lineWidth = 0.05
      ctx.lineCap = 'round'
      const hgt = f.y1 - f.y0
      for (let k = 0; k < 22; k++) {
        const px = f.x0 + ((k * 0.618) % 1) * (f.x1 - f.x0)
        const t = (this.clock * (0.25 + (k % 5) * 0.05) + k * 0.37) % 1
        const py = f.y0 + t * hgt
        ctx.globalAlpha = Math.sin(t * Math.PI)
        ctx.beginPath(); ctx.moveTo(px, py); ctx.quadraticCurveTo(px + Math.sin(t * 9 + k) * 0.3, py + 0.5, px, py + 1 + (k % 3) * 0.4); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }

    // the burrow goes behind everything
    const ex = r.exit
    if (ex.x > x0 && ex.x < x1) {
      ctx.fillStyle = m.earthDeep
      ctx.beginPath(); ctx.ellipse(ex.x, ex.y, 1.7, 1.5, 0, 0, Math.PI); ctx.fill()
      ctx.fillStyle = m.grassDark
      ctx.beginPath(); ctx.ellipse(ex.x, ex.y + 1.38, 1.1, 0.2, 0, 0, TAU); ctx.fill()
      ctx.fillStyle = ex.open ? '#3a2418' : '#2a1c16'
      ctx.beginPath(); ctx.ellipse(ex.x, ex.y, 0.85, 1.05, 0, 0, Math.PI); ctx.fill()
      if (ex.open) {
        const g = ctx.createRadialGradient(ex.x, ex.y + 0.3, 0, ex.x, ex.y + 0.3, 1.1)
        g.addColorStop(0, `rgba(255,214,120,${0.75 + 0.2 * Math.sin(this.clock * 3)})`)
        g.addColorStop(1, 'rgba(255,214,120,0)')
        ctx.fillStyle = g
        ctx.beginPath(); ctx.ellipse(ex.x, ex.y, 0.85, 1.05, 0, 0, Math.PI); ctx.fill()
      }
      // the sign beside it says what it wants
      ctx.strokeStyle = '#8a6248'; ctx.lineWidth = 0.14; ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(ex.x - 2, ex.y); ctx.lineTo(ex.x - 2, ex.y + 1.5); ctx.stroke()
      ctx.fillStyle = '#e9cfa4'
      ctx.beginPath(); ctx.roundRect(ex.x - 2.75, ex.y + 1.05, 1.5, 0.8, 0.1); ctx.fill()
      this.carrotIcon(ex.x - 2.45, ex.y + 1.47, 0.55, 'carrot')
      this.labels.push({ x: ex.x - 1.82, y: ex.y + 1.45, text: `${Math.min(r.carrots, r.spec.need)}/${r.spec.need}`, size: 0.34, box: false })
    }

    // signposts
    for (const s of r.signs) {
      if (s.x < x0 || s.x > x1) continue
      ctx.strokeStyle = '#8a6248'; ctx.lineWidth = 0.14; ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x, s.y + 1.25); ctx.stroke()
      ctx.fillStyle = s.reached ? '#f3dcae' : '#d9bf94'
      ctx.beginPath(); ctx.roundRect(s.x - 0.5, s.y + 0.85, 1, 0.55, 0.08); ctx.fill()
      ctx.strokeStyle = '#8a6248'; ctx.lineWidth = 0.04
      for (const dy of [1.02, 1.14, 1.26]) { ctx.beginPath(); ctx.moveTo(s.x - 0.32, s.y + dy); ctx.lineTo(s.x + 0.32, s.y + dy); ctx.stroke() }
      if (Math.abs(c.x - s.x) < 3.2 && Math.abs(c.y - s.y) < 4) this.labels.push({ x: s.x, y: s.y + 2.5, text: s.text, size: 0.36, box: true })
    }

    // trunks, behind the ground they are rooted in
    for (const t of r.trees) if (seen(t.trunk)) this.thing(t.trunk, r.skins.get(t.trunk)!, r)
    for (const s of r.seesaws) {
      ctx.fillStyle = '#8d7f72'
      ctx.beginPath(); ctx.moveTo(s.x - 0.5, s.y - 0.62); ctx.lineTo(s.x, s.y); ctx.lineTo(s.x + 0.5, s.y - 0.62); ctx.closePath(); ctx.fill()
    }

    this.terrain(r, m)

    // ropes
    ctx.lineCap = 'round'
    for (const j of r.ropes) {
      if (!j.alive) continue
      const ka = r.skins.get(j.a)?.kind, kb = r.skins.get(j.b)?.kind
      if (ka === 'canopy' && kb === 'trunk') continue
      if (ka === 'puff') continue
      const ax = j.a.x[j.ia * 2], ay = j.a.x[j.ia * 2 + 1], bx = j.b.x[j.ib * 2], by = j.b.x[j.ib * 2 + 1]
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1) continue
      ctx.strokeStyle = ka === 'apple' ? '#6a4a34' : kb === 'peg' && (ka === 'pad' || ka === 'log') ? 'rgba(90,120,90,0.5)' : '#b89a6a'
      ctx.lineWidth = ka === 'apple' ? 0.045 : 0.07
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke()
    }

    // everything solid
    const front: SoftBody[] = []
    for (const b of r.world.bodies) {
      if (!seen(b)) continue
      const skin = r.skins.get(b)
      if (!skin) continue
      const k = skin.kind
      if (k === 'trunk') continue
      if (k === 'grass' || k === 'flower' || k === 'reed' || k === 'frond' || k === 'bush' || k === 'stem') { front.push(b); continue }
      this.thing(b, skin, r)
    }

    // things to collect
    for (const p of r.pickups) {
      if (p.got || p.x < x0 || p.x > x1) continue
      const age = this.clock * 2.4 + p.x
      let y = p.y + Math.sin(age) * 0.09
      let s = p.kind === 'gold' ? 1.25 + Math.sin(this.clock * 4) * 0.06 : 1
      if (p.hidden) { const t = Math.min(1, (r.time - p.born) / 0.3); y = p.y - (1 - t) * 1; s *= t }
      this.carrotIcon(p.x, y, s, p.kind)
    }

    this.bunny(bn, dt)

    // what grows in front
    const plantOf = new Map(r.plants.map(p => [p.body, p]))
    for (const b of front) this.plant(b, r.skins.get(b)!, plantOf.get(b)?.berries ?? 0)

    this.drawWater(r, m)

    // effects from the world
    for (const s of r.sparks) {
      if (s.kind === 'leaf') this.burst(s.x, s.y, 6, ['#7cc95a', '#a6dd6a', '#5aa868'], 2.4, 5, 0.13, 'leaf')
      else if (s.kind === 'smash') { this.burst(s.x, s.y, 22, ['#b7a590', '#8d7f72', '#d9cdb8'], 6, 20, 0.16); this.shake = Math.max(this.shake, 0.8) }
      else if (s.kind === 'splash') this.burst(s.x, s.y, 16, ['#8fd0ff', '#d6f2ff', '#fff'], 5, 16, 0.09)
      else if (s.kind === 'dust') { for (const d of [-1, 1]) this.bits.push({ x: s.x + d * 0.2, y: s.y, vx: d * 2.2, vy: 0.8, life: 0.35, max: 0.35, size: 0.13, color: '#e6d8bf', gravity: 2, kind: 'dot', spin: 0 }) }
      else if (s.kind === 'pop') this.burst(s.x, s.y, 10, ['#e84a4a', '#ffd34f', '#fff'], 3.5, 10, 0.1)
      else if (s.kind === 'carrot') { this.burst(s.x, s.y, 7, ['#ff8a3c', '#ffd34f', '#fff'], 3, 9, 0.08); this.joy = Math.max(this.joy, 0.5) }
      else if (s.kind === 'gold') { this.burst(s.x, s.y, 26, ['#ffcf3a', '#fff3b0', '#fff'], 6, 9, 0.1); this.joy = 1 }
      else if (s.kind === 'seed') this.burst(s.x, s.y, 14, ['#ffffff', '#fffbe0'], 1.6, -1.2, 0.07, 'seed')
      else if (s.kind === 'thump') {
        this.shake = Math.max(this.shake, 1)
        this.bits.push({ x: s.x, y: s.y, vx: 0, vy: 0, life: 0.45, max: 0.45, size: 0.4, color: '#ffffff', gravity: 0, kind: 'ring', spin: 0 })
        this.burst(s.x, s.y, 14, ['#e6d8bf', '#cdbb9a'], 5, 12, 0.14)
      }
    }
    r.sparks.length = 0

    // fireflies in the dusk
    if (r.spec.mood === 2) {
      for (let k = 0; k < 26; k++) {
        const fx = Math.floor(this.camX / 24) * 24 + ((k * 7.31) % 48) - 12 + Math.sin(this.clock * 0.5 + k) * 1.2
        const fy = 4 + ((k * 3.17) % 9) + Math.sin(this.clock * 0.7 + k * 2) * 0.7
        const a = 0.35 + 0.65 * Math.max(0, Math.sin(this.clock * 1.7 + k * 1.9))
        const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, 0.35)
        g.addColorStop(0, `rgba(255,240,150,${a})`); g.addColorStop(1, 'rgba(255,240,150,0)')
        ctx.fillStyle = g
        this.dot(fx, fy, 0.35)
      }
    }

    // particles
    for (let i = this.bits.length - 1; i >= 0; i--) {
      const b = this.bits[i]
      b.life -= dt
      if (b.life <= 0) { this.bits.splice(i, 1); continue }
      b.vy -= b.gravity * dt
      if (b.kind === 'leaf' || b.kind === 'seed') { b.vx += Math.sin(this.clock * 5 + b.spin) * 3 * dt; b.vx *= 0.98; b.vy = Math.max(b.vy, b.kind === 'leaf' ? -1.6 : -9) }
      b.x += b.vx * dt
      b.y += b.vy * dt
      const t = b.life / b.max
      ctx.globalAlpha = Math.min(1, t * 2)
      if (b.kind === 'ring') {
        ctx.strokeStyle = b.color
        ctx.lineWidth = 0.12 * t
        ctx.beginPath(); ctx.ellipse(b.x, b.y, b.size + (1 - t) * 3.4, (b.size + (1 - t) * 3.4) * 0.28, 0, 0, TAU); ctx.stroke()
      } else if (b.kind === 'leaf') {
        ctx.fillStyle = b.color
        ctx.beginPath(); ctx.ellipse(b.x, b.y, b.size, b.size * 0.45, b.spin + this.clock * 4, 0, TAU); ctx.fill()
      } else {
        ctx.fillStyle = b.color
        this.dot(b.x, b.y, b.size * (0.5 + 0.5 * t))
      }
    }
    ctx.globalAlpha = 1

    // words, in screen space
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of this.labels) {
      const px = ox + l.x * this.scale, py = oy - l.y * this.scale
      const size = Math.max(11, l.size * this.scale)
      ctx.font = `700 ${size}px "Nunito", ui-rounded, system-ui, sans-serif`
      if (l.box) {
        const tw = ctx.measureText(l.text).width + size * 1.4
        const left = Math.max(8, Math.min(this.canvas.width - tw - 8, px - tw / 2))
        ctx.fillStyle = 'rgba(255,250,238,0.94)'
        ctx.beginPath(); ctx.roundRect(left, py - size * 0.95, tw, size * 1.9, size * 0.6); ctx.fill()
        ctx.fillStyle = '#5a4636'
        ctx.fillText(l.text, left + tw / 2, py + size * 0.05)
      } else {
        ctx.fillStyle = '#5a4636'
        ctx.fillText(l.text, px, py)
      }
    }
  }
}
