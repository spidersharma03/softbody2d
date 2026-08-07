import { earClip, fanFromHub } from './triangulate'

/**
 * A shape is the raw geometric input to a SoftBody: every particle position, the
 * ordered outline (a subset of the particles, used for the area constraint and the
 * rendered silhouette), and a fixed triangulation.
 */
export interface Shape {
  /** flat xy positions of all particles */
  points: number[]
  /** ordered indices into `points`, counter-clockwise */
  outline: number[]
  /** flat index triples */
  tris: number[]
}

function finishOutlineOnly(points: number[]): Shape {
  const outline = Array.from({ length: points.length / 2 }, (_, i) => i)
  return { points, outline, tris: earClip(points, outline) }
}

/**
 * Disk with a hub particle at the centre. The hub gives a clean fan triangulation
 * (no slivers) and stops the interior from collapsing under contact.
 */
export function disk(cx: number, cy: number, radius: number, segments = 20): Shape {
  const points: number[] = [cx, cy]
  const ring: number[] = []
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2
    points.push(cx + Math.cos(t) * radius, cy + Math.sin(t) * radius)
    ring.push(i + 1)
  }
  return { points, outline: ring, tris: fanFromHub(0, ring) }
}

/** Axis-aligned box, subdivided along both axes so it can actually bend. */
export function box(cx: number, cy: number, w: number, h: number, segX = 4, segY = 4): Shape {
  const points: number[] = []
  const outline: number[] = []
  const push = (x: number, y: number) => {
    points.push(x, y)
    outline.push(points.length / 2 - 1)
  }
  const x0 = cx - w / 2, y0 = cy - h / 2
  for (let i = 0; i < segX; i++) push(x0 + (w * i) / segX, y0)
  for (let i = 0; i < segY; i++) push(x0 + w, y0 + (h * i) / segY)
  for (let i = 0; i < segX; i++) push(x0 + w - (w * i) / segX, y0 + h)
  for (let i = 0; i < segY; i++) push(x0, y0 + h - (h * i) / segY)
  return finishOutlineOnly(points)
}

/** Regular n-gon. */
export function regular(cx: number, cy: number, radius: number, sides: number, rot = 0): Shape {
  const points: number[] = []
  for (let i = 0; i < sides; i++) {
    const t = rot + (i / sides) * Math.PI * 2
    points.push(cx + Math.cos(t) * radius, cy + Math.sin(t) * radius)
  }
  return finishOutlineOnly(points)
}

/** Lumpy closed blob — a radius modulated by two sine harmonics. */
export function blob(cx: number, cy: number, radius: number, segments = 24, wobble = 0.28, phase = 0): Shape {
  const points: number[] = [cx, cy]
  const ring: number[] = []
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2
    const r = radius * (1 + wobble * Math.sin(3 * t + phase) + wobble * 0.5 * Math.sin(5 * t - phase))
    points.push(cx + Math.cos(t) * r, cy + Math.sin(t) * r)
    ring.push(i + 1)
  }
  return { points, outline: ring, tris: fanFromHub(0, ring) }
}
