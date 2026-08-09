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

/**
 * Smooth convex pebble — an egg, slightly squashed and tilted.
 *
 * Convex by construction, not by choosing gentle numbers. The radius follows a
 * limaçon, r(θ) = 1 + taper·cos θ. Feeding that into the polar convexity
 * condition r² + 2r′² − r·r″ ≥ 0 reduces to 1 + 3·taper·cos θ + 2·taper², whose
 * minimum at cos θ = −1 is (1 − taper)(1 − 2·taper) — non-negative exactly while
 * taper ≤ ½. The squash and the rotation applied afterwards are affine maps, and
 * affine maps preserve convexity, so the result stays convex whatever they are.
 *
 * Sampling a convex curve puts the vertices in convex position, so the polygon
 * is convex too. `taper` is clamped, so this cannot produce a dented shape.
 *
 * @param taper 0 is a plain ellipse; 0.5 is the most egg-like shape that is still convex
 * @param squash vertical scale — 1 is round, smaller is flatter
 */
export function pebble(
  cx: number, cy: number, radius: number,
  segments = 24, taper = 0.28, squash = 0.86, rot = 0,
): Shape {
  const t = Math.min(0.5, Math.max(0, taper))
  const cr = Math.cos(rot), sr = Math.sin(rot)

  // Build around the polar origin first: r > 0 everywhere, so the origin is
  // guaranteed to see the whole boundary and the hub fan is always valid.
  const ring: number[] = []
  const local: number[] = []
  let ax = 0, ay = 0
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    const r = radius * (1 + t * Math.cos(a))
    const px = r * Math.cos(a)
    const py = r * Math.sin(a) * squash
    const rx = px * cr - py * sr
    const ry = px * sr + py * cr
    local.push(rx, ry)
    ax += rx
    ay += ry
    ring.push(i + 1)
  }
  ax /= segments
  ay /= segments

  // Shift hub and ring together so the body's centre lands on (cx, cy).
  const points: number[] = [cx - ax, cy - ay]
  for (let i = 0; i < segments; i++) {
    points.push(cx + local[i * 2] - ax, cy + local[i * 2 + 1] - ay)
  }
  return { points, outline: ring, tris: fanFromHub(0, ring) }
}

/**
 * A simple two-legged creature: a rounded body on two stubby legs with feet.
 *
 * Properly concave — the notch between the legs is a reflex region, so this is
 * not star-shaped from any single interior point and the hub fan used by the
 * round shapes would produce triangles outside the body. It goes through ear
 * clipping instead, which handles concave outlines.
 *
 * The outline is traced counter-clockwise: up the right side of the body, over
 * the top, down the left, then down the outer left leg, across the foot, up the
 * inside to the notch, and mirrored back along the right leg.
 */
export function biped(cx: number, cy: number, scale = 1, arcSegments = 18): Shape {
  const S = scale
  const bodyCy = 0.30 * S
  const bw = 0.75 * S, bh = 0.72 * S
  // Stubby, thick legs on purpose. A limb thinner than a few triangles is badly
  // conditioned: ear clipping fills it with slivers, and at low stiffness it folds
  // through itself faster than self collision can catch it.
  const outerX = 0.56 * S
  const innerX = 0.22 * S
  const phi = Math.acos(Math.min(1, outerX / bw))
  const hipY = bodyCy - bh * Math.sin(phi)
  const kneeY = -0.34 * S
  const ankleY = -0.78 * S
  const footY = -0.90 * S
  const notchY = -0.16 * S

  const pts: number[] = []
  const push = (x: number, y: number) => pts.push(cx + x, cy + y)

  // Body: an elliptical arc from the right hip, over the head, to the left hip.
  // Increasing angle keeps the traversal counter-clockwise.
  for (let i = 0; i <= arcSegments; i++) {
    const a = -phi + (i / arcSegments) * (Math.PI + 2 * phi)
    push(bw * Math.cos(a), bodyCy + bh * Math.sin(a))
  }

  // Left leg: down the outside, around the foot, back up the inside.
  push(-outerX, (hipY + ankleY) * 0.5)
  push(-outerX, ankleY)
  push(-0.70 * S, -0.84 * S)
  push(-0.66 * S, footY)
  push(-innerX, footY)
  push(-innerX, (footY + kneeY) * 0.5)
  push(-innerX, kneeY)

  // The notch between the legs — the reflex vertex that makes this concave.
  push(0, notchY)

  // Right leg, mirrored.
  push(innerX, kneeY)
  push(innerX, (footY + kneeY) * 0.5)
  push(innerX, footY)
  push(0.66 * S, footY)
  push(0.70 * S, -0.84 * S)
  push(outerX, ankleY)
  push(outerX, (hipY + ankleY) * 0.5)

  return finishOutlineOnly(pts)
}

/**
 * A bare grid of particles with no surface: no outline, no triangulation.
 *
 * This is the raw material for a truss. Its shape comes entirely from the
 * constraints you attach, which is the point — it is where bending and shear
 * constraints have something to hold that shape matching is not already holding.
 *
 * Particle (col, row) is at index `row * cols + col`.
 */
export function lattice(cx: number, cy: number, cols: number, rows: number, spacing: number): Shape {
  const points: number[] = []
  const w = (cols - 1) * spacing
  const h = (rows - 1) * spacing
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      points.push(cx - w / 2 + c * spacing, cy - h / 2 + r * spacing)
    }
  }
  return { points, outline: [], tris: [] }
}

/**
 * Chain of particles in a line — the raw material for a rope.
 * Held together by distance constraints, and given stiffness by angle
 * constraints between consecutive triples.
 */
export function strand(x0: number, y0: number, x1: number, y1: number, count: number): Shape {
  const points: number[] = []
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : i / (count - 1)
    points.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
  }
  return { points, outline: [], tris: [] }
}

/**
 * Symmetric lobed body — a peanut at two lobes, a clover at three.
 *
 * The counterpart to `pebble`, and concave for a stated reason rather than by
 * eye. The radius is r(θ) = 1 + depth·cos(k·θ); putting that through the polar
 * convexity condition and evaluating at the valley (cos kθ = −1) gives
 * (1 − depth)·(1 − depth·(1 + k²)), so the boundary dents inward exactly when
 *
 *     depth > 1 / (1 + k²)
 *
 * which is 0.2 for two lobes and 0.1 for three. This is the shape to reach for
 * when testing the concave collision path, because you can say how concave it is.
 *
 * r stays positive for depth < 1, so the hub still sees the whole boundary and
 * the fan triangulation remains valid.
 */
export function lobed(
  cx: number, cy: number, radius: number,
  lobes = 2, depth = 0.34, segments = 28, rot = 0,
): Shape {
  const d = Math.min(0.9, Math.max(0, depth))
  const points: number[] = [cx, cy]
  const ring: number[] = []
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    const r = radius * (1 + d * Math.cos(lobes * a))
    points.push(cx + Math.cos(a + rot) * r, cy + Math.sin(a + rot) * r)
    ring.push(i + 1)
  }
  return { points, outline: ring, tris: fanFromHub(0, ring) }
}

/** The depth at which `lobed` stops being convex, for a given lobe count. */
export function lobedConcaveThreshold(lobes: number): number {
  return 1 / (1 + lobes * lobes)
}

/** Lumpy closed blob — a radius modulated by two sine harmonics. Concave on purpose. */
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
