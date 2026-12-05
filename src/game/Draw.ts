import type { SoftBody } from '../core/SoftBody'
import { WORLD_H, WORLD_W, type Level, type Skin } from './Level'

interface Bit { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string; gravity: number }

const INK = '#2b1d1f'
const com = { x: 0, y: 0 }
const vel = { x: 0, y: 0 }

/** The look of a chapter's rooms. */
interface Theme { back: string; room: string; mark: string; wall: string; trim: string; pattern: 'dots' | 'grid' | 'tiles' }
const THEMES: Theme[] = [
  { back: '#f6ead2', room: '#fbf3e0', mark: 'rgba(214,180,120,0.2)', wall: '#3a2a2a', trim: '#e9b872', pattern: 'dots' },
  { back: '#dfe6ea', room: '#eef3f5', mark: 'rgba(90,120,150,0.13)', wall: '#33414f', trim: '#f2b24a', pattern: 'grid' },
  { back: '#d3ebe8', room: '#e6f6f3', mark: 'rgba(60,150,150,0.14)', wall: '#27505c', trim: '#7fe0cf', pattern: 'tiles' },
]

export type Hat = 'sprout' | 'bow' | 'cap' | 'tophat' | 'propeller' | 'crown'
/** A look for the jelly. Unlocked by collecting stars. */
export interface Style { name: string; color: string; hat: Hat; stars: number }
export const STYLES: Style[] = [
  { name: 'Gloop', color: '#8fdc4a', hat: 'sprout', stars: 0 },
  { name: 'Berry', color: '#ff7fa8', hat: 'bow', stars: 12 },
  { name: 'Splash', color: '#58c4f0', hat: 'cap', stars: 25 },
  { name: 'Tango', color: '#ffa54a', hat: 'tophat', stars: 40 },
  { name: 'Grape', color: '#b48cf2', hat: 'propeller', stars: 60 },
  { name: 'Royal', color: '#ffd23c', hat: 'crown', stars: 80 },
]

/** Mix a hex colour toward black (f < 0) or white (f > 0). */
function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16)
  const t = f < 0 ? 0 : 255
  const k = Math.abs(f)
  const r = Math.round(((n >> 16) & 255) * (1 - k) + t * k)
  const g = Math.round(((n >> 8) & 255) * (1 - k) + t * k)
  const b = Math.round((n & 255) * (1 - k) + t * k)
  return `rgb(${r},${g},${b})`
}

/**
 * Canvas renderer for the game.
 *
 * Bodies are drawn straight from their outline particles, as a smooth closed
 * curve — the same outline the physics guarantees never crosses another. All
 * the charm (eyes, gloss, dust, confetti) is decoration on top of that outline;
 * none of it feeds back into the simulation.
 */
export class Draw {
  private ctx: CanvasRenderingContext2D
  private scale = 40
  private ox = 0
  private oy = 0
  private bits: Bit[] = []
  private shake = 0
  private clock = 0
  private blink = 0
  private nextBlink = 2
  style: Style = STYLES[0]
  /** the sprout on the jelly's head trails behind it: a point on a spring */
  private tipX = 0
  private tipY = 0
  private tipVx = 0
  private tipVy = 0
  private step = 0
  private glee = 0
  private waterCanvas: HTMLCanvasElement | null = null
  private waterCtx: CanvasRenderingContext2D | null = null
  private dropSprite: HTMLCanvasElement | null = null

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight
    this.canvas.width = Math.round(w * dpr)
    this.canvas.height = Math.round(h * dpr)
    // leave a strip under the world for the counter-top it stands on
    const pad = 0.55
    this.scale = Math.min(this.canvas.width / WORLD_W, this.canvas.height / (WORLD_H + pad))
    this.ox = (this.canvas.width - WORLD_W * this.scale) / 2
    this.oy = (this.canvas.height + (WORLD_H + pad) * this.scale) / 2 - pad * this.scale
  }

  // ------------------------------------------------------------------- effects

  burst(x: number, y: number, count: number, colors: string[], speed: number, gravity = 14, size = 0.11): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2
      const s = speed * (0.35 + Math.random() * 0.65)
      const life = 0.45 + Math.random() * 0.55
      this.bits.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s + speed * 0.35,
        life, max: life, size: size * (0.6 + Math.random() * 0.8),
        color: colors[i % colors.length], gravity,
      })
    }
  }

  dust(x: number, y: number, strength: number): void {
    for (let i = 0; i < 6; i++) {
      const dir = i % 2 ? 1 : -1
      const life = 0.3 + Math.random() * 0.2
      this.bits.push({
        x: x + dir * 0.2, y, vx: dir * (1.5 + Math.random() * 2.5) * strength, vy: 0.6 + Math.random(),
        life, max: life, size: 0.1 + Math.random() * 0.08, color: '#d9c7a6', gravity: 2,
      })
    }
  }

  thump(amount: number): void {
    this.shake = Math.max(this.shake, amount)
  }

  // ------------------------------------------------------------------ drawing

  private bodyPath(b: SoftBody): void {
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

  private jelly(b: SoftBody, skin: Skin): void {
    const ctx = this.ctx
    this.bodyPath(b)
    const g = ctx.createLinearGradient(0, b.maxY, 0, b.minY)
    g.addColorStop(0, shade(skin.color, 0.22))
    g.addColorStop(1, shade(skin.color, -0.12))
    ctx.fillStyle = g
    ctx.fill()
    ctx.lineWidth = 0.075
    ctx.strokeStyle = shade(skin.color, -0.45)
    ctx.stroke()

    // gloss: a soft highlight tucked under the top-left of the outline
    ctx.save()
    ctx.clip()
    const w = b.maxX - b.minX, h = b.maxY - b.minY
    ctx.fillStyle = 'rgba(255,255,255,0.32)'
    ctx.beginPath()
    ctx.ellipse(b.minX + w * 0.32, b.maxY - h * 0.2, w * 0.24, h * 0.1, -0.35, 0, Math.PI * 2)
    ctx.fill()
    if (skin.kind === 'plank') {
      ctx.strokeStyle = 'rgba(60,30,10,0.22)'
      ctx.lineWidth = 0.04
      for (let k = 1; k < 3; k++) {
        ctx.beginPath()
        ctx.moveTo(b.minX, b.minY + (h * k) / 3)
        ctx.lineTo(b.maxX, b.minY + (h * k) / 3)
        ctx.stroke()
      }
    }
    ctx.restore()
  }

  private eye(x: number, y: number, r: number, lookX: number, lookY: number, open: number): void {
    const ctx = this.ctx
    ctx.fillStyle = '#fffdf6'
    ctx.beginPath()
    ctx.ellipse(x, y, r, Math.max(0.012, r * open), 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.lineWidth = 0.035
    ctx.strokeStyle = INK
    ctx.stroke()
    if (open > 0.3) {
      ctx.fillStyle = INK
      ctx.beginPath()
      ctx.arc(x + lookX * r * 0.45, y + lookY * r * 0.4, r * 0.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.arc(x + lookX * r * 0.45 + r * 0.18, y + lookY * r * 0.4 + r * 0.2, r * 0.16, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  private hat(x: number, y: number, size: number, lean: number): void {
    const ctx = this.ctx
    const st = this.style
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(lean)
    ctx.lineWidth = 0.05
    ctx.strokeStyle = INK
    ctx.lineJoin = 'round'
    const u = size
    if (st.hat === 'sprout') {
      // a stalk to a springy tip, and a leaf either side of it
      const tx = (this.tipX - x) * Math.cos(-lean) - (this.tipY - y) * Math.sin(-lean)
      const ty = (this.tipX - x) * Math.sin(-lean) + (this.tipY - y) * Math.cos(-lean)
      ctx.strokeStyle = '#3f7d1c'
      ctx.lineWidth = 0.07
      ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(0, -0.05 * u); ctx.quadraticCurveTo(0, ty * 0.6, tx, ty); ctx.stroke()
      for (const s of [-1, 1]) {
        ctx.save()
        ctx.translate(tx, ty)
        ctx.rotate(s * 0.75 + tx * 0.6)
        ctx.fillStyle = s < 0 ? '#6cc22e' : '#8fdc4a'
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.quadraticCurveTo(s * 0.2 * u, 0.3 * u, s * 0.02 * u, 0.42 * u)
        ctx.quadraticCurveTo(-s * 0.1 * u, 0.2 * u, 0, 0)
        ctx.fill()
        ctx.lineWidth = 0.04
        ctx.strokeStyle = '#3f7d1c'
        ctx.stroke()
        ctx.restore()
      }
    } else if (st.hat === 'bow') {
      ctx.fillStyle = '#e5484d'
      for (const s of [-1, 1]) {
        ctx.beginPath()
        ctx.moveTo(0, 0.08 * u)
        ctx.quadraticCurveTo(s * 0.34 * u, 0.36 * u, s * 0.36 * u, 0.08 * u)
        ctx.quadraticCurveTo(s * 0.34 * u, -0.14 * u, 0, 0.08 * u)
        ctx.fill(); ctx.stroke()
      }
      ctx.beginPath(); ctx.arc(0, 0.08 * u, 0.08 * u, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    } else if (st.hat === 'cap') {
      ctx.fillStyle = '#ff5d5d'
      ctx.beginPath(); ctx.arc(0, -0.02 * u, 0.3 * u, 0, Math.PI); ctx.closePath(); ctx.fill(); ctx.stroke()
      ctx.beginPath(); ctx.ellipse(0.26 * u, 0, 0.24 * u, 0.06 * u, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      ctx.fillStyle = '#fffdf6'
      ctx.beginPath(); ctx.arc(0, 0.28 * u, 0.05 * u, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    } else if (st.hat === 'tophat') {
      ctx.fillStyle = '#2b1d1f'
      this.roundRect(-0.36 * u, -0.04 * u, 0.72 * u, 0.1 * u, 0.04); ctx.fill()
      this.roundRect(-0.23 * u, 0.02 * u, 0.46 * u, 0.5 * u, 0.04); ctx.fill()
      ctx.fillStyle = '#e5484d'
      ctx.fillRect(-0.23 * u, 0.08 * u, 0.46 * u, 0.09 * u)
    } else if (st.hat === 'propeller') {
      ctx.fillStyle = '#ffc93c'
      ctx.beginPath(); ctx.arc(0, -0.04 * u, 0.26 * u, 0, Math.PI); ctx.closePath(); ctx.fill(); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, 0.22 * u); ctx.lineTo(0, 0.38 * u); ctx.stroke()
      const w = Math.cos(this.clock * 18) * 0.34 * u
      ctx.fillStyle = '#e5484d'
      ctx.beginPath(); ctx.ellipse(0, 0.38 * u, Math.abs(w) + 0.03, 0.05 * u, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    } else {
      ctx.fillStyle = '#ffc93c'
      ctx.beginPath()
      ctx.moveTo(-0.3 * u, -0.02 * u)
      ctx.lineTo(-0.34 * u, 0.36 * u); ctx.lineTo(-0.15 * u, 0.16 * u)
      ctx.lineTo(0, 0.42 * u); ctx.lineTo(0.15 * u, 0.16 * u)
      ctx.lineTo(0.34 * u, 0.36 * u); ctx.lineTo(0.3 * u, -0.02 * u)
      ctx.closePath(); ctx.fill(); ctx.stroke()
      ctx.fillStyle = '#e5484d'
      ctx.beginPath(); ctx.arc(0, 0.1 * u, 0.055 * u, 0, Math.PI * 2); ctx.fill()
    }
    ctx.restore()
  }

  /**
   * Gloop. Everything here hangs off the body's outline and its motion: the
   * face stays upright while the body rolls, the feet patter when it runs, the
   * sprout trails on a spring, and the expression follows what is happening.
   */
  private character(lv: Level, dt: number): void {
    const ctx = this.ctx
    const p = lv.player
    p.centre(com)
    p.velocity(vel)
    const b = p.body
    const w = b.maxX - b.minX, h = b.maxY - b.minY
    const size = Math.min(w, h * 1.25) / 1.3
    const speed = Math.abs(vel.x)
    const won = lv.won
    this.glee += ((won || lv.goalHold > 0 ? 1 : 0) - this.glee) * 0.15
    const scared = !p.grounded && !p.afloat && vel.y < -9
    const lookX = Math.max(-1, Math.min(1, vel.x / 5 + p.facing * 0.25))
    const lookY = Math.max(-1, Math.min(1, vel.y / 8))

    // feet: two nubs under the body that take turns when it runs
    if ((p.grounded || speed > 0.5) && !p.afloat) this.step += speed * dt * 2.4
    const footY = b.minY + 0.03
    ctx.fillStyle = shade(this.style.color, -0.38)
    for (const s of [-1, 1]) {
      const phase = this.step + (s > 0 ? Math.PI : 0)
      const lift = p.grounded ? Math.max(0, Math.sin(phase)) * 0.09 * Math.min(1, speed / 3) : 0.04
      const fx = com.x + s * 0.2 * size + Math.cos(phase) * 0.07 * Math.min(1, speed / 3)
      ctx.beginPath()
      ctx.ellipse(fx, footY + lift, 0.13 * size, 0.07 * size, 0, 0, Math.PI * 2)
      ctx.fill()
    }

    // hat: sits on the top of the outline, leaning back from the direction of travel
    const topY = b.maxY - 0.03
    const lean = Math.max(-0.5, Math.min(0.5, -vel.x * 0.045))
    const ax = com.x + lean * -0.1, ay = topY
    // the springy tip, for the sprout
    const restX = ax - Math.sin(lean) * 0.34 * size, restY = ay + Math.cos(lean) * 0.34 * size
    if (Math.hypot(this.tipX - restX, this.tipY - restY) > 2) { this.tipX = restX; this.tipY = restY; this.tipVx = this.tipVy = 0 }
    const k = 190, damp = 9
    const sdt = Math.min(dt, 1 / 30)
    this.tipVx += ((restX - this.tipX) * k - this.tipVx * damp) * sdt
    this.tipVy += ((restY - this.tipY) * k - this.tipVy * damp) * sdt
    this.tipX += this.tipVx * sdt
    this.tipY += this.tipVy * sdt
    this.hat(ax, ay, size, lean)

    // belly: a paler patch, and a couple of bubbles drifting inside the jelly
    ctx.save()
    this.bodyPath(b)
    ctx.clip()
    ctx.fillStyle = 'rgba(255,255,255,0.16)'
    ctx.beginPath(); ctx.ellipse(com.x, com.y - 0.2 * size, 0.42 * size, 0.3 * size, 0, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = 'rgba(255,255,255,0.3)'
    for (let i = 0; i < 3; i++) {
      const t = this.clock * (0.5 + i * 0.17) + i * 2.1
      ctx.beginPath()
      ctx.arc(com.x + Math.sin(t * 1.3) * 0.3 * size, com.y - 0.3 * size + ((t * 0.25) % 0.6) * size, (0.03 + i * 0.012) * size, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()

    // eyes
    const squint = Math.max(p.squish * 0.75, p.impact * 0.6)
    const blinkNow = this.blink > 0 && !scared
    const open = Math.max(0.08, (1 - squint) * (blinkNow ? 0.08 : 1)) * (scared ? 1.15 : 1)
    const r = (scared ? 0.2 : 0.18) * size
    const ex = com.x + lookX * 0.1 * size
    const ey = com.y + 0.12 * size + lookY * 0.05
    if (this.glee > 0.5 && !lv.dead) {
      // happy: eyes shut into arcs
      ctx.strokeStyle = INK
      ctx.lineWidth = 0.055
      ctx.lineCap = 'round'
      for (const s of [-1, 1]) {
        ctx.beginPath()
        ctx.arc(ex + s * 0.21 * size, ey - 0.03 * size, 0.12 * size, Math.PI * 0.15, Math.PI * 0.85)
        ctx.stroke()
      }
    } else {
      this.eye(ex - 0.21 * size, ey, r, lookX, lookY, open)
      this.eye(ex + 0.21 * size, ey, r, lookX, lookY, open)
      // brows say the rest: worried when falling, set when running, strained when squished
      ctx.strokeStyle = INK
      ctx.lineWidth = 0.045
      ctx.lineCap = 'round'
      const tilt = scared ? -0.35 : p.squish > 0.5 ? 0.4 : speed > 4 ? 0.22 : 0
      if (tilt !== 0) {
        for (const s of [-1, 1]) {
          const bx = ex + s * 0.21 * size, by = ey + r * 1.25
          ctx.beginPath()
          ctx.moveTo(bx - s * 0.11 * size, by + s * tilt * 0.1 * size * s - tilt * 0.06 * size)
          ctx.lineTo(bx + s * 0.11 * size, by + tilt * 0.06 * size)
          ctx.stroke()
        }
      }
    }

    // cheeks
    ctx.fillStyle = 'rgba(255,120,140,0.35)'
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.ellipse(ex + s * 0.36 * size, ey - 0.17 * size, 0.09 * size, 0.055 * size, 0, 0, Math.PI * 2)
      ctx.fill()
    }

    // mouth
    ctx.strokeStyle = INK
    ctx.lineWidth = 0.045
    ctx.lineCap = 'round'
    const my = ey - 0.27 * size
    ctx.beginPath()
    if (this.glee > 0.5) {
      // a big open grin, with a tongue
      ctx.fillStyle = '#7a2230'
      ctx.arc(ex, my + 0.05 * size, 0.15 * size, Math.PI, Math.PI * 2)
      ctx.closePath(); ctx.fill(); ctx.stroke()
      ctx.fillStyle = '#ff8fa3'
      ctx.beginPath(); ctx.ellipse(ex, my - 0.06 * size, 0.07 * size, 0.045 * size, 0, 0, Math.PI * 2); ctx.fill()
    } else if (p.squish > 0.5) {
      // puffed: holding its breath
      ctx.moveTo(ex - 0.1 * size, my); ctx.quadraticCurveTo(ex, my + 0.05 * size, ex + 0.1 * size, my)
      ctx.stroke()
    } else if (scared) {
      ctx.fillStyle = '#7a2230'
      ctx.ellipse(ex, my - 0.02 * size, 0.08 * size, 0.11 * size, 0, 0, Math.PI * 2)
      ctx.fill(); ctx.stroke()
    } else if (!p.grounded && !p.afloat && Math.abs(vel.y) > 2) {
      ctx.ellipse(ex, my, 0.06 * size, 0.08 * size, 0, 0, Math.PI * 2)
      ctx.stroke()
    } else {
      ctx.arc(ex, my + 0.07 * size, 0.13 * size, Math.PI * 1.15, Math.PI * 1.85)
      ctx.stroke()
    }
  }

  private sleepyFace(b: SoftBody): void {
    const ctx = this.ctx
    b.centreOfMass(com)
    ctx.strokeStyle = INK
    ctx.lineWidth = 0.04
    ctx.lineCap = 'round'
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.arc(com.x + s * 0.15, com.y + 0.08, 0.07, Math.PI * 1.1, Math.PI * 1.9)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(com.x, com.y - 0.02, 0.05, Math.PI * 1.1, Math.PI * 1.9)
    ctx.stroke()
    // zzz
    const t = (this.clock * 0.6) % 1
    ctx.save()
    ctx.translate(com.x + 0.35 + t * 0.25, com.y + 0.45 + t * 0.5)
    ctx.scale(1, -1)
    ctx.globalAlpha = 1 - t
    ctx.fillStyle = INK
    ctx.font = `700 ${0.26 + t * 0.12}px Gabarito, system-ui, sans-serif`
    ctx.fillText('z', 0, 0)
    ctx.restore()
  }

  private star(x: number, y: number, r: number, spin: number): void {
    const ctx = this.ctx
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const a = spin + (i * Math.PI) / 5 + Math.PI / 2
      const rr = i % 2 ? r * 0.45 : r
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py)
    }
    ctx.closePath()
  }

  // ------------------------------------------------------------------- scene

  private backdrop(theme: Theme): void {
    const ctx = this.ctx
    ctx.fillStyle = theme.room
    ctx.fillRect(0, 0, WORLD_W, WORLD_H)
    ctx.fillStyle = theme.mark
    ctx.strokeStyle = theme.mark
    if (theme.pattern === 'dots') {
      for (let gy = 0; gy < 12; gy++) {
        for (let gx = 0; gx < 21; gx++) {
          ctx.beginPath()
          ctx.arc(0.6 + gx * 1.2 + (gy % 2) * 0.6, 0.7 + gy * 1.15, 0.07, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    } else if (theme.pattern === 'grid') {
      // squared paper, and a few big cogs turning slowly behind everything
      ctx.lineWidth = 0.03
      ctx.beginPath()
      for (let x = 1; x < WORLD_W; x++) { ctx.moveTo(x, 0); ctx.lineTo(x, WORLD_H) }
      for (let y = 1; y < WORLD_H; y++) { ctx.moveTo(0, y); ctx.lineTo(WORLD_W, y) }
      ctx.stroke()
      const cogs: [number, number, number, number][] = [[4, 10, 2.2, 1], [7.55, 7.6, 1.5, -1.47], [19, 4, 2.8, 0.6], [21.5, 10.5, 1.4, -1.2]]
      for (const [cx, cy, r, sp] of cogs) {
        const teeth = Math.round(r * 6)
        ctx.beginPath()
        for (let i = 0; i < teeth * 2; i++) {
          const a = this.clock * 0.25 * sp + (i / (teeth * 2)) * Math.PI * 2
          const rr = i % 2 ? r : r * 0.86
          const a2 = a + (Math.PI / teeth) * 0.55
          ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
          ctx.lineTo(cx + Math.cos(a2) * rr, cy + Math.sin(a2) * rr)
        }
        ctx.closePath()
        ctx.moveTo(cx + r * 0.35, cy)
        ctx.arc(cx, cy, r * 0.35, 0, Math.PI * 2, true)
        ctx.fill('evenodd')
      }
    } else {
      // bathroom tiles, and bubbles on their way up
      ctx.lineWidth = 0.035
      ctx.beginPath()
      for (let y = 0; y < WORLD_H; y += 1.5) {
        ctx.moveTo(0, y); ctx.lineTo(WORLD_W, y)
        const off = (Math.round(y / 1.5) % 2) * 1.5
        for (let x = off; x < WORLD_W; x += 3) { ctx.moveTo(x, y); ctx.lineTo(x, y + 1.5) }
      }
      ctx.stroke()
      for (let i = 0; i < 14; i++) {
        const t = (this.clock * (0.25 + (i % 5) * 0.06) + i * 0.37) % 1
        const x = ((i * 7.31) % WORLD_W) + Math.sin(this.clock * 0.8 + i) * 0.3
        ctx.globalAlpha = 1 - t
        ctx.lineWidth = 0.04
        ctx.beginPath(); ctx.arc(x, t * WORLD_H, 0.12 + (i % 3) * 0.08, 0, Math.PI * 2); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }
  }

  private drawWater(lv: Level): void {
    const w = lv.water
    if (!w || w.n === 0) return
    const K = 26
    if (!this.waterCanvas) {
      this.waterCanvas = document.createElement('canvas')
      this.waterCanvas.width = WORLD_W * K
      this.waterCanvas.height = Math.ceil(WORLD_H * K)
      this.waterCtx = this.waterCanvas.getContext('2d', { willReadFrequently: true })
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
    const wc = this.waterCtx!, cv = this.waterCanvas, sp = this.dropSprite!
    const R = sp.width / 2
    wc.clearRect(0, 0, cv.width, cv.height)
    for (let i = 0; i < w.n; i++) {
      wc.drawImage(sp, w.x[i] * K - R, (WORLD_H - w.y[i]) * K - R)
    }
    // Where enough blobs overlap there is water; the rim of that is the surface.
    const img = wc.getImageData(0, 0, cv.width, cv.height)
    const d = img.data
    const [r, g, b] = w.acid ? [150, 222, 60] : [64, 164, 232]
    const [fr, fg, fb] = w.acid ? [232, 255, 150] : [214, 242, 255]
    for (let k = 0; k < d.length; k += 4) {
      const a = d[k + 3]
      if (a < 84) { d[k + 3] = 0; continue }
      if (a < 122) {
        // the rim: fades in from nothing, so the edge is smooth, not stepped
        d[k] = fr; d[k + 1] = fg; d[k + 2] = fb
        d[k + 3] = a < 100 ? (a - 84) * 14 : 225
      } else { d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 158 }
    }
    wc.putImageData(img, 0, 0)
    const ctx = this.ctx
    ctx.save()
    ctx.scale(1, -1)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(cv, 0, -WORLD_H, WORLD_W, cv.height / K)
    ctx.restore()
    if (w.acid) {
      // it bubbles
      ctx.fillStyle = 'rgba(232,255,150,0.8)'
      for (let i = 0; i < w.n; i += 23) {
        const t = (this.clock * 0.9 + i * 0.13) % 1
        ctx.beginPath(); ctx.arc(w.x[i], w.y[i] + t * 0.5, 0.05 + t * 0.05, 0, Math.PI * 2); ctx.fill()
      }
    }
  }

  private drawJoints(lv: Level): void {
    const ctx = this.ctx
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const j of lv.joints) {
      if (!j.alive) continue
      const ax = j.a.x[j.ia * 2], ay = j.a.x[j.ia * 2 + 1]
      const bx = j.b.x[j.ib * 2], by = j.b.x[j.ib * 2 + 1]
      if (j.type === 'pulley') {
        const [px, py, qx, qy] = j.wheels!
        ctx.strokeStyle = '#a0764a'
        ctx.lineWidth = 0.06
        ctx.beginPath()
        ctx.moveTo(ax, ay); ctx.lineTo(px, py + 0.3); ctx.lineTo(qx, qy + 0.3); ctx.lineTo(bx, by)
        ctx.stroke()
        const turn = Math.hypot(ax - px, ay - py) / 0.32
        for (const [wx, wy] of [[px, py], [qx, qy]]) {
          ctx.fillStyle = '#8d99ae'
          ctx.beginPath(); ctx.arc(wx, wy, 0.34, 0, Math.PI * 2); ctx.fill()
          ctx.lineWidth = 0.06; ctx.strokeStyle = INK; ctx.stroke()
          ctx.lineWidth = 0.045
          ctx.beginPath()
          for (let k = 0; k < 3; k++) {
            const a = turn + (k * Math.PI) / 3
            ctx.moveTo(wx - Math.cos(a) * 0.27, wy - Math.sin(a) * 0.27)
            ctx.lineTo(wx + Math.cos(a) * 0.27, wy + Math.sin(a) * 0.27)
          }
          ctx.stroke()
          ctx.fillStyle = INK
          ctx.beginPath(); ctx.arc(wx, wy, 0.07, 0, Math.PI * 2); ctx.fill()
        }
      } else if (j.type === 'spring') {
        const dx = bx - ax, dy = by - ay
        const len = Math.hypot(dx, dy) || 1
        const nx = -dy / len, ny = dx / len
        ctx.strokeStyle = '#6b7a8c'
        ctx.lineWidth = 0.06
        ctx.beginPath()
        ctx.moveTo(ax, ay)
        const coils = 9
        for (let k = 1; k < coils; k++) {
          const t = k / coils, side = (k % 2 ? 1 : -1) * 0.16
          ctx.lineTo(ax + dx * t + nx * side, ay + dy * t + ny * side)
        }
        ctx.lineTo(bx, by)
        ctx.stroke()
      } else {
        ctx.strokeStyle = j.type === 'rope' ? (j.cutBy ? '#c0563a' : '#a0764a') : '#7a5230'
        ctx.lineWidth = j.type === 'rope' ? 0.055 : 0.08
        if (j.cutBy) ctx.setLineDash([0.16, 0.1])
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke()
        ctx.setLineDash([])
      }
    }
  }

  private drawSlab(s: Level['slabs'][number], theme: Theme): void {
    const ctx = this.ctx
    const b = s.body
    const x0 = b.minX, y0 = b.minY, w = b.maxX - b.minX, h = b.maxY - b.minY
    if (s.kind === 'wall') {
      ctx.fillStyle = theme.wall
      this.roundRect(x0, y0, w, h, 0.14); ctx.fill()
      ctx.fillStyle = theme.trim
      this.roundRect(x0, y0 + h - 0.16, w, 0.16, 0.08); ctx.fill()
    } else if (s.kind === 'bouncer') {
      // a sprung cap on a base; it dips when it has just thrown something
      const dip = s.kick * 0.16
      ctx.fillStyle = '#3a2a2a'
      this.roundRect(x0 + 0.1, y0, w - 0.2, 0.14, 0.05); ctx.fill()
      ctx.strokeStyle = '#6b7a8c'
      ctx.lineWidth = 0.05
      ctx.beginPath()
      for (let x = x0 + 0.3; x < x0 + w - 0.2; x += 0.3) {
        ctx.moveTo(x, y0 + 0.12); ctx.lineTo(x + 0.1, y0 + 0.2 - dip * 0.5); ctx.lineTo(x - 0.05, y0 + 0.28 - dip)
      }
      ctx.stroke()
      ctx.fillStyle = '#e5484d'
      this.roundRect(x0, y0 + h - 0.2 - dip, w, 0.2, 0.1); ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.45)'
      this.roundRect(x0 + 0.15, y0 + h - 0.09 - dip, w - 0.3, 0.05, 0.02); ctx.fill()
    } else if (s.kind === 'conveyor') {
      ctx.fillStyle = '#2f3640'
      this.roundRect(x0, y0, w, h, 0.2); ctx.fill()
      // the belt: chevrons that travel at the belt's speed
      ctx.save()
      this.roundRect(x0, y0 + h - 0.3, w, 0.3, 0.14); ctx.clip()
      ctx.fillStyle = '#f2b24a'
      ctx.fillRect(x0, y0 + h - 0.3, w, 0.3)
      ctx.fillStyle = '#2f3640'
      const dir = Math.sign(s.power) || 1
      const off = ((this.clock * s.power) % 0.6 + 0.6) % 0.6
      for (let x = x0 - 0.6 + off; x < x0 + w + 0.6; x += 0.6) {
        ctx.beginPath()
        ctx.moveTo(x, y0 + h - 0.3); ctx.lineTo(x + 0.15, y0 + h - 0.3)
        ctx.lineTo(x + 0.15 + dir * 0.15, y0 + h - 0.15); ctx.lineTo(x + 0.15, y0 + h)
        ctx.lineTo(x, y0 + h); ctx.lineTo(x + dir * 0.15, y0 + h - 0.15)
        ctx.closePath(); ctx.fill()
      }
      ctx.restore()
      ctx.fillStyle = '#8d99ae'
      for (const cx of [x0 + 0.3, x0 + w - 0.3]) {
        ctx.beginPath(); ctx.arc(cx, y0 + h - 0.55, 0.13, 0, Math.PI * 2); ctx.fill()
      }
    } else if (s.kind === 'peg') {
      ctx.fillStyle = '#8d99ae'
      ctx.beginPath(); ctx.arc(x0 + w / 2, y0 + h / 2, 0.2, 0, Math.PI * 2); ctx.fill()
      ctx.lineWidth = 0.05; ctx.strokeStyle = INK; ctx.stroke()
      ctx.fillStyle = INK
      ctx.beginPath(); ctx.arc(x0 + w / 2, y0 + h / 2, 0.06, 0, Math.PI * 2); ctx.fill()
    } else if (s.kind === 'glass') {
      ctx.fillStyle = 'rgba(150,215,255,0.42)'
      this.roundRect(x0, y0, w, h, 0.06); ctx.fill()
      ctx.strokeStyle = 'rgba(60,130,190,0.8)'
      ctx.lineWidth = 0.05; ctx.stroke()
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'
      ctx.lineWidth = 0.045
      ctx.beginPath()
      for (let y = y0 + 0.5; y < y0 + h - 0.4; y += 1.3) { ctx.moveTo(x0 + w * 0.3, y); ctx.lineTo(x0 + w * 0.7, y + 0.45) }
      ctx.stroke()
    } else {
      const body = s.kind === 'door' ? '#7a3e6b' : '#2f6d73'
      const trim = s.kind === 'door' ? '#f2a3d3' : '#8fe0d4'
      ctx.fillStyle = body
      this.roundRect(x0, y0, w, h, 0.12); ctx.fill()
      ctx.strokeStyle = trim
      ctx.lineWidth = 0.06
      ctx.save()
      this.roundRect(x0, y0, w, h, 0.12); ctx.clip()
      ctx.beginPath()
      for (let d = -h; d < w + h; d += 0.45) { ctx.moveTo(x0 + d, y0); ctx.lineTo(x0 + d + h, y0 + h) }
      ctx.globalAlpha = 0.5
      ctx.stroke()
      ctx.restore()
    }
  }

  private drawFans(lv: Level): void {
    const ctx = this.ctx
    for (let n = 0; n < lv.fans.length; n++) {
      const f = lv.fans[n], r = f.rect
      const up = Math.abs(f.ay) >= Math.abs(f.ax)
      const len = up ? r.y1 - r.y0 : r.x1 - r.x0, span = up ? r.x1 - r.x0 : r.y1 - r.y0
      const sign = Math.sign(up ? f.ay : f.ax)
      if (f.on) {
        ctx.fillStyle = 'rgba(255,255,255,0.22)'
        ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
        ctx.strokeStyle = 'rgba(255,255,255,0.85)'
        ctx.lineWidth = 0.06
        ctx.lineCap = 'round'
        const count = Math.round(span * 3)
        for (let i = 0; i < count; i++) {
          const seed = (i * 0.618 + n * 0.37) % 1
          const t = (seed * 7 + this.clock * (0.5 + seed * 0.5)) % 1
          const along = sign > 0 ? t * len : (1 - t) * len
          const across = ((i + 0.5) / count) * span + Math.sin(this.clock * 3 + i) * 0.06
          ctx.globalAlpha = Math.sin(t * Math.PI) * 0.8
          ctx.beginPath()
          if (up) { ctx.moveTo(r.x0 + across, r.y0 + along); ctx.lineTo(r.x0 + across, r.y0 + along + sign * 0.5) }
          else { ctx.moveTo(r.x0 + along, r.y0 + across); ctx.lineTo(r.x0 + along + sign * 0.5, r.y0 + across) }
          ctx.stroke()
        }
        ctx.globalAlpha = 1
      }
      // the grille it blows out of
      ctx.fillStyle = '#33414f'
      if (up) this.roundRect(r.x0, sign > 0 ? r.y0 - 0.02 : r.y1 - 0.2, r.x1 - r.x0, 0.22, 0.08)
      else this.roundRect(sign > 0 ? r.x0 : r.x1 - 0.22, r.y0, 0.22, r.y1 - r.y0, 0.08)
      ctx.fill()
      ctx.fillStyle = f.on ? '#8fe0d4' : '#6b7a8c'
      const slots = Math.max(2, Math.round(span / 0.5))
      for (let i = 0; i < slots; i++) {
        const c = ((i + 0.5) / slots) * span
        if (up) ctx.fillRect(r.x0 + c - 0.12, (sign > 0 ? r.y0 : r.y1 - 0.2) + 0.07, 0.24, 0.06)
        else ctx.fillRect((sign > 0 ? r.x0 : r.x1 - 0.22) + 0.08, r.y0 + c - 0.12, 0.06, 0.24)
      }
    }
  }

  private drawFires(lv: Level): void {
    const ctx = this.ctx
    for (const f of lv.fires) {
      const r = f.rect, w = r.x1 - r.x0
      ctx.fillStyle = '#2b1d1f'
      this.roundRect(r.x0, r.y0, w, 0.14, 0.05); ctx.fill()
      if (f.heat <= 0) {
        // out: a wisp or two of steam
        ctx.strokeStyle = 'rgba(120,130,140,0.35)'
        ctx.lineWidth = 0.07
        ctx.lineCap = 'round'
        for (let i = 0; i < 3; i++) {
          const x = r.x0 + ((i + 0.5) / 3) * w, t = (this.clock * 0.4 + i * 0.3) % 1
          ctx.globalAlpha = 1 - t
          ctx.beginPath()
          ctx.moveTo(x, r.y0 + 0.2 + t)
          ctx.quadraticCurveTo(x + 0.2, r.y0 + 0.5 + t, x, r.y0 + 0.8 + t)
          ctx.stroke()
        }
        ctx.globalAlpha = 1
        continue
      }
      const n = Math.max(2, Math.round(w / 0.55))
      for (const [color, scale, phase] of [['#e5484d', 1, 0], ['#ff9f1c', 0.72, 1.7], ['#ffe066', 0.42, 3.1]] as const) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(r.x0, r.y0 + 0.1)
        for (let i = 0; i < n; i++) {
          const xa = r.x0 + (i / n) * w, xb = r.x0 + ((i + 1) / n) * w
          const flick = 0.75 + 0.25 * Math.sin(this.clock * (7 + (i % 3) * 2) + i * 1.9 + phase)
          const top = r.y0 + 0.1 + (r.y1 - r.y0 + 0.25) * scale * flick * (0.35 + 0.65 * f.heat)
          const sway = Math.sin(this.clock * 4 + i + phase) * 0.12
          ctx.quadraticCurveTo(xa + (xb - xa) * 0.15, top * 0.6 + r.y0 * 0.4, (xa + xb) / 2 + sway, top)
          ctx.quadraticCurveTo(xb - (xb - xa) * 0.15, top * 0.6 + r.y0 * 0.4, xb, r.y0 + 0.1)
        }
        ctx.closePath()
        ctx.fill()
      }
    }
  }

  private drawFixtures(lv: Level): void {
    const ctx = this.ctx
    // drains: a grate in the floor
    ctx.fillStyle = 'rgba(40,50,60,0.55)'
    for (const d of lv.drains) {
      for (let x = d.x0 + 0.2; x < d.x1 - 0.2; x += 0.34) ctx.fillRect(x, d.y0 - 0.02, 0.2, 0.07)
    }
    // taps
    for (const s of lv.spouts) {
      ctx.fillStyle = '#8d99ae'
      this.roundRect(s.x - 0.32, s.y + 0.1, 0.64, WORLD_H - s.y, 0.1); ctx.fill()
      ctx.fillStyle = '#5b6878'
      this.roundRect(s.x - 0.45, s.y - 0.05, 0.9, 0.3, 0.1); ctx.fill()
      ctx.fillStyle = s.on ? '#59c9a5' : s.left > 0 ? '#e5484d' : '#6b7a8c'
      ctx.beginPath(); ctx.arc(s.x, s.y + 0.6, 0.13, 0, Math.PI * 2); ctx.fill()
    }
    // locks
    for (const l of lv.locks) {
      const r = l.rect, cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2
      ctx.fillStyle = l.open ? 'rgba(89,201,165,0.25)' : 'rgba(255,201,60,0.22)'
      ctx.strokeStyle = l.open ? '#59c9a5' : '#d19a00'
      ctx.lineWidth = 0.07
      ctx.setLineDash([0.22, 0.16])
      this.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 0.2); ctx.fill(); ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = l.open ? '#59c9a5' : '#d19a00'
      ctx.beginPath(); ctx.arc(cx, cy + 0.12, 0.17, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.moveTo(cx - 0.1, cy - 0.3); ctx.lineTo(cx + 0.1, cy - 0.3); ctx.lineTo(cx + 0.05, cy + 0.1); ctx.lineTo(cx - 0.05, cy + 0.1); ctx.fill()
    }
  }

  private wheelSpokes(b: SoftBody): void {
    const ctx = this.ctx
    const hx = b.x[0], hy = b.x[1]
    const o = b.outline
    ctx.strokeStyle = 'rgba(43,29,31,0.55)'
    ctx.lineWidth = 0.06
    ctx.beginPath()
    const stride = Math.max(1, Math.round(o.length / 6))
    for (let k = 0; k < o.length; k += stride) {
      const i = o[k]
      ctx.moveTo(hx, hy)
      ctx.lineTo(hx + (b.x[i * 2] - hx) * 0.82, hy + (b.x[i * 2 + 1] - hy) * 0.82)
    }
    ctx.stroke()
    ctx.fillStyle = '#fbf3e0'
    ctx.beginPath(); ctx.arc(hx, hy, 0.15, 0, Math.PI * 2); ctx.fill()
    ctx.lineWidth = 0.05; ctx.strokeStyle = INK; ctx.stroke()
  }

  private polyPath(b: SoftBody): void {
    const ctx = this.ctx
    const o = b.outline
    ctx.beginPath()
    for (let k = 0; k < o.length; k++) {
      const i = o[k]
      if (k === 0) ctx.moveTo(b.x[i * 2], b.x[i * 2 + 1]); else ctx.lineTo(b.x[i * 2], b.x[i * 2 + 1])
    }
    ctx.closePath()
  }

  render(lv: Level, dt: number): void {
    const ctx = this.ctx
    const W = this.canvas.width, H = this.canvas.height
    const theme = THEMES[lv.spec.chapter ?? 0] ?? THEMES[0]
    this.clock += dt
    this.nextBlink -= dt
    this.blink -= dt
    if (this.nextBlink <= 0) { this.blink = 0.11; this.nextBlink = 1.6 + Math.random() * 3.2 }

    // backdrop, in pixels
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = theme.back
    ctx.fillRect(0, 0, W, H)

    this.shake = Math.max(0, this.shake - dt * 2.2)
    const sx = (Math.random() - 0.5) * this.shake * 0.5 * this.scale
    const sy = (Math.random() - 0.5) * this.shake * 0.5 * this.scale
    ctx.setTransform(this.scale, 0, 0, -this.scale, this.ox + sx, this.oy + sy)

    this.backdrop(theme)
    // the counter it all stands on
    ctx.fillStyle = theme.wall
    ctx.fillRect(-2, -3, WORLD_W + 4, 3)
    ctx.fillStyle = theme.trim
    ctx.fillRect(-2, -0.13, WORLD_W + 4, 0.13)

    // goal, behind everything
    const g = lv.spec.goal
    const deliver = !!lv.spec.deliver
    const tint = deliver ? '#ff8fb3' : '#59c9a5'
    const pulse = 1 + Math.sin(this.clock * 3) * 0.04
    ctx.fillStyle = tint
    ctx.globalAlpha = 0.16 + lv.goalHold * 0.3
    ctx.beginPath(); ctx.arc(g.x, g.y, g.r * pulse, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = 1
    ctx.strokeStyle = tint
    ctx.lineWidth = 0.09
    ctx.setLineDash([0.32, 0.24])
    ctx.lineDashOffset = -this.clock * 0.6
    ctx.beginPath(); ctx.arc(g.x, g.y, g.r * pulse, 0, Math.PI * 2); ctx.stroke()
    ctx.setLineDash([])
    if (lv.goalHold > 0) {
      ctx.lineWidth = 0.16
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(g.x, g.y, g.r * pulse, Math.PI / 2, Math.PI / 2 - lv.goalHold * Math.PI * 2, true)
      ctx.stroke()
    }
    ctx.save()
    ctx.translate(g.x, g.y)
    ctx.scale(1, -1)
    ctx.fillStyle = tint
    ctx.globalAlpha = 0.9
    ctx.font = '400 0.62px "Bagel Fat One", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(deliver ? 'NEST' : 'HOME', 0, 0.04)
    ctx.restore()

    this.drawFans(lv)
    this.drawFixtures(lv)

    // spikes
    for (const h of lv.hazards) {
      const n = Math.max(1, Math.round((h.x1 - h.x0) / 0.42))
      const w = (h.x1 - h.x0) / n
      ctx.fillStyle = '#e5484d'
      ctx.beginPath()
      for (let i = 0; i < n; i++) {
        ctx.moveTo(h.x0 + i * w, h.y0)
        ctx.lineTo(h.x0 + (i + 0.5) * w, h.y1 + 0.12)
        ctx.lineTo(h.x0 + (i + 1) * w, h.y0)
      }
      ctx.fill()
      ctx.fillStyle = '#a62c33'
      ctx.fillRect(h.x0, h.y0, h.x1 - h.x0, 0.09)
    }
    this.drawFires(lv)

    // buttons (red) and levers (blue: pressed once, they stay)
    for (const b of lv.buttons) {
      const r = b.rect
      const top = r.y0 + 0.3 - b.press * 0.2
      ctx.fillStyle = b.latch ? (b.down ? '#59c9a5' : '#4f8fe8') : '#e5484d'
      this.roundRect(r.x0 + 0.12, r.y0, r.x1 - r.x0 - 0.24, top - r.y0, 0.1)
      ctx.fill()
      ctx.fillStyle = '#3a2a2a'
      ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, 0.1)
    }

    this.drawJoints(lv)

    // bodies
    for (const [body, skin] of lv.skins) {
      if (skin.kind === 'player') {
        if (lv.dead) continue
        this.jelly(body, { kind: 'player', color: this.style.color })
        continue
      }
      this.jelly(body, skin)
      if (skin.kind === 'baby') this.sleepyFace(body)
      else if (skin.kind === 'wheel') this.wheelSpokes(body)
      else if (skin.kind === 'key') {
        body.centreOfMass(com)
        ctx.strokeStyle = '#8a5a00'
        ctx.lineWidth = 0.07
        ctx.lineCap = 'round'
        ctx.beginPath(); ctx.arc(com.x - 0.12, com.y, 0.1, 0, Math.PI * 2)
        ctx.moveTo(com.x - 0.02, com.y); ctx.lineTo(com.x + 0.25, com.y)
        ctx.moveTo(com.x + 0.16, com.y); ctx.lineTo(com.x + 0.16, com.y - 0.1)
        ctx.stroke()
      } else if (skin.kind === 'balloon') {
        // the knot, at whichever point of the skin is lowest
        let low = 0
        for (let i = 1; i < body.n; i++) if (body.x[i * 2 + 1] < body.x[low * 2 + 1]) low = i
        ctx.fillStyle = shade(skin.color, -0.3)
        ctx.beginPath()
        ctx.moveTo(body.x[low * 2], body.x[low * 2 + 1] + 0.03)
        ctx.lineTo(body.x[low * 2] - 0.1, body.x[low * 2 + 1] - 0.14)
        ctx.lineTo(body.x[low * 2] + 0.1, body.x[low * 2 + 1] - 0.14)
        ctx.fill()
      }
      // a nail through anything that is pivoted
      if (!body.isStatic && body.pinnedCount > 0 && skin.kind !== 'wheel') {
        for (let i = 0; i < body.n; i++) {
          if (!body.pinned[i]) continue
          ctx.fillStyle = '#fbf3e0'
          ctx.beginPath(); ctx.arc(body.x[i * 2], body.x[i * 2 + 1] + (skin.kind === 'beam' ? 0 : 0.18), 0.13, 0, Math.PI * 2); ctx.fill()
          ctx.lineWidth = 0.05; ctx.strokeStyle = INK; ctx.stroke()
        }
      }
    }
    if (!lv.dead) this.character(lv, dt)

    // water goes over the top of everything in it, and the walls over the water
    this.drawWater(lv)

    // fixed and moving geometry
    for (const b of lv.ramps) {
      this.polyPath(b)
      ctx.fillStyle = theme.wall
      ctx.fill()
      ctx.strokeStyle = theme.trim
      ctx.lineWidth = 0.1
      ctx.lineJoin = 'round'
      ctx.stroke()
    }
    for (const s of lv.slabs) this.drawSlab(s, theme)


    // stars
    for (let i = 0; i < lv.stars.length; i++) {
      const s = lv.stars[i]
      if (s.got) continue
      const bob = Math.sin(this.clock * 2.4 + i * 1.7) * 0.09
      this.star(s.x, s.y + bob, 0.36, Math.sin(this.clock * 1.5 + i) * 0.15)
      ctx.fillStyle = '#ffc93c'
      ctx.fill()
      ctx.lineWidth = 0.06
      ctx.lineJoin = 'round'
      ctx.strokeStyle = '#b27a00'
      ctx.stroke()
    }

    // things that just popped, shattered, went out or splashed
    for (const puff of lv.puffs) {
      if (puff.kind === 'pop') this.burst(puff.x, puff.y, 16, ['#ff6b8b', '#ffd166', '#fff'], 7, 10)
      else if (puff.kind === 'smash') { this.burst(puff.x, puff.y, 40, ['#bfe6ff', '#e8f6ff', '#7fc4f0'], 9, 20, 0.14); this.thump(0.4) }
      else if (puff.kind === 'sizzle') this.burst(puff.x, puff.y, 26, ['#e8eef2', '#cfd8de', '#fff'], 4, -3, 0.2)
      else this.burst(puff.x, puff.y, 18, lv.water?.acid ? ['#c8f070', '#e8ffa0'] : ['#8fd0ff', '#d6f2ff', '#fff'], 6, 16, 0.09)
    }
    lv.puffs.length = 0

    // particles
    for (let i = this.bits.length - 1; i >= 0; i--) {
      const b = this.bits[i]
      b.life -= dt
      if (b.life <= 0) { this.bits.splice(i, 1); continue }
      b.vy -= b.gravity * dt
      b.x += b.vx * dt
      b.y += b.vy * dt
      ctx.globalAlpha = Math.min(1, (b.life / b.max) * 1.6)
      ctx.fillStyle = b.color
      ctx.beginPath()
      ctx.arc(b.x, b.y, b.size, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx
    const k = Math.min(r, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + k, y)
    ctx.lineTo(x + w - k, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + k)
    ctx.lineTo(x + w, y + h - k)
    ctx.quadraticCurveTo(x + w, y + h, x + w - k, y + h)
    ctx.lineTo(x + k, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - k)
    ctx.lineTo(x, y + k)
    ctx.quadraticCurveTo(x, y, x + k, y)
    ctx.closePath()
  }
}
