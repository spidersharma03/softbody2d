import type { SoftBody } from '../core/SoftBody'
import { WORLD_H, WORLD_W, type Level, type Skin } from './Level'

interface Bit { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string; gravity: number }

const INK = '#2b1d1f'
const com = { x: 0, y: 0 }
const vel = { x: 0, y: 0 }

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

  private face(lv: Level): void {
    const ctx = this.ctx
    const p = lv.player
    p.centre(com)
    p.velocity(vel)
    const b = p.body
    const size = Math.min(b.maxX - b.minX, (b.maxY - b.minY) * 1.25) / 1.3
    const lookX = Math.max(-1, Math.min(1, vel.x / 5 + p.facing * 0.25))
    const lookY = Math.max(-1, Math.min(1, vel.y / 8))
    const squint = Math.max(p.squish * 0.75, p.impact * 0.6)
    const open = Math.max(0.08, (1 - squint) * (this.blink > 0 ? 0.08 : 1))
    const r = 0.17 * size
    const ex = com.x + lookX * 0.1 * size
    const ey = com.y + 0.1 * size + lookY * 0.05
    this.eye(ex - 0.2 * size, ey, r, lookX, lookY, open)
    this.eye(ex + 0.2 * size, ey, r, lookX, lookY, open)

    // mouth: a smile on the ground, an "o" in the air, a grimace when squished
    ctx.strokeStyle = INK
    ctx.lineWidth = 0.045
    ctx.lineCap = 'round'
    ctx.beginPath()
    const my = ey - 0.27 * size
    if (lv.dead) {
      ctx.moveTo(ex - 0.12 * size, my - 0.03); ctx.lineTo(ex + 0.12 * size, my + 0.03)
    } else if (p.squish > 0.5) {
      ctx.moveTo(ex - 0.1 * size, my); ctx.lineTo(ex + 0.1 * size, my)
    } else if (!p.grounded && Math.abs(vel.y) > 2) {
      ctx.ellipse(ex, my, 0.06 * size, 0.08 * size, 0, 0, Math.PI * 2)
    } else {
      ctx.arc(ex, my + 0.07 * size, 0.13 * size, Math.PI * 1.15, Math.PI * 1.85)
    }
    ctx.stroke()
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

  render(lv: Level, dt: number): void {
    const ctx = this.ctx
    const W = this.canvas.width, H = this.canvas.height
    this.clock += dt
    this.nextBlink -= dt
    this.blink -= dt
    if (this.nextBlink <= 0) { this.blink = 0.11; this.nextBlink = 1.6 + Math.random() * 3.2 }

    // backdrop, in pixels
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#f6ead2'
    ctx.fillRect(0, 0, W, H)

    this.shake = Math.max(0, this.shake - dt * 2.2)
    const sx = (Math.random() - 0.5) * this.shake * 0.5 * this.scale
    const sy = (Math.random() - 0.5) * this.shake * 0.5 * this.scale
    ctx.setTransform(this.scale, 0, 0, -this.scale, this.ox + sx, this.oy + sy)

    // the room: a slightly lighter panel with a polka-dot wallpaper
    ctx.fillStyle = '#fbf3e0'
    ctx.fillRect(0, 0, WORLD_W, WORLD_H)
    ctx.fillStyle = 'rgba(214,180,120,0.2)'
    for (let gy = 0; gy < 12; gy++) {
      for (let gx = 0; gx < 21; gx++) {
        ctx.beginPath()
        ctx.arc(0.6 + gx * 1.2 + (gy % 2) * 0.6, 0.7 + gy * 1.15, 0.07, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    // the counter it all stands on
    ctx.fillStyle = '#3a2a2a'
    ctx.fillRect(-2, -3, WORLD_W + 4, 3)
    ctx.fillStyle = '#e9b872'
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

    // buttons
    for (const b of lv.buttons) {
      const r = b.rect
      const top = r.y0 + 0.3 - b.press * 0.2
      ctx.fillStyle = '#e5484d'
      this.roundRect(r.x0 + 0.12, r.y0, r.x1 - r.x0 - 0.24, top - r.y0, 0.1)
      ctx.fill()
      ctx.fillStyle = '#3a2a2a'
      ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, 0.1)
    }

    // fixed and moving geometry
    for (const s of lv.slabs) {
      const b = s.body
      const x0 = b.minX, y0 = b.minY, w = b.maxX - b.minX, h = b.maxY - b.minY
      if (s.kind === 'wall') {
        ctx.fillStyle = '#3a2a2a'
        this.roundRect(x0, y0, w, h, 0.14); ctx.fill()
        ctx.fillStyle = '#e9b872'
        this.roundRect(x0, y0 + h - 0.16, w, 0.16, 0.08); ctx.fill()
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
        const span = w + h
        for (let d = -h; d < span; d += 0.45) {
          ctx.moveTo(x0 + d, y0); ctx.lineTo(x0 + d + h, y0 + h)
        }
        ctx.globalAlpha = 0.5
        ctx.stroke()
        ctx.restore()
      }
    }

    // ropes and links
    const P = lv.world.particles.x
    ctx.strokeStyle = '#7a5230'
    ctx.lineWidth = 0.07
    ctx.lineCap = 'round'
    ctx.beginPath()
    lv.world.distance.forEachLive((ia, ib) => {
      ctx.moveTo(P[ia * 2], P[ia * 2 + 1])
      ctx.lineTo(P[ib * 2], P[ib * 2 + 1])
    })
    ctx.stroke()

    // bodies
    for (const [body, skin] of lv.skins) {
      if (skin.kind === 'player' && lv.dead) continue
      this.jelly(body, skin)
      if (skin.kind === 'baby') this.sleepyFace(body)
      // a nail through anything that is pivoted
      if (!body.isStatic && body.pinnedCount > 0) {
        for (let i = 0; i < body.n; i++) {
          if (!body.pinned[i]) continue
          ctx.fillStyle = '#fbf3e0'
          ctx.beginPath(); ctx.arc(body.x[i * 2], body.x[i * 2 + 1] + 0.18, 0.13, 0, Math.PI * 2); ctx.fill()
          ctx.lineWidth = 0.05; ctx.strokeStyle = INK; ctx.stroke()
        }
      }
    }
    if (!lv.dead) this.face(lv)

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
