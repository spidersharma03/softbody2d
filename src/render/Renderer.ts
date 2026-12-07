import * as THREE from 'three'
import type { SoftBody } from '../core/SoftBody'
import type { Bounds, World } from '../core/World'
import { earClip } from '../geom/triangulate'

/**
 * three.js view of the world: orthographic camera looking down −Z, everything in
 * the z = 0 plane. Each body owns a filled mesh plus a line loop for the
 * silhouette.
 *
 * The fill is re-triangulated from the CURRENT outline every frame rather than
 * drawn over the fixed rest triangulation. The rest triangulation is only a
 * valid cover of the rest shape: once a body dents, one of its diagonals can
 * lie outside the outline, and a fill drawn over it would spill past the
 * silhouette — showing an overlap between two bodies whose outlines are in fact
 * apart. What is drawn is exactly the outline the collision system guarantees.
 */

interface BodyView {
  body: SoftBody
  mesh: THREE.Mesh
  outline: THREE.LineLoop
  positions: Float32Array
  outlinePositions: Float32Array
  indices: Uint32Array
  ring: number[]
}

export class Renderer {
  readonly scene = new THREE.Scene()
  readonly camera: THREE.OrthographicCamera
  readonly renderer: THREE.WebGLRenderer
  readonly views = new Map<number, BodyView>()

  private root = new THREE.Group()
  private walls: THREE.LineSegments
  private links: THREE.LineSegments
  private linkCap = 0
  private pending: THREE.Points
  private padding = 0.4
  private drops: THREE.Points
  private dropCap = 0
  private pxPerUnit = 40
  private revision = -1

  constructor(canvas: HTMLCanvasElement, private world: World) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.scene.background = new THREE.Color(0x0d1017)

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100)
    this.camera.position.set(0, 0, 10)
    this.scene.add(this.root)

    const wallGeom = new THREE.BufferGeometry()
    wallGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3))
    this.walls = new THREE.LineSegments(
      wallGeom,
      new THREE.LineBasicMaterial({ color: 0x2a3446 }),
    )
    this.scene.add(this.walls)
    this.updateWalls(world.bounds)

    // Joints are always drawn: a constraint you cannot see is impossible to reason
    // about when a scene misbehaves.
    this.links = new THREE.LineSegments(
      Renderer.lineGeom(0),
      new THREE.LineBasicMaterial({ color: 0xffcc55 }),
    )
    this.links.position.z = 0.03
    this.scene.add(this.links)

    this.pending = new THREE.Points(
      Renderer.lineGeom(1),
      new THREE.PointsMaterial({ color: 0xffcc55, size: 11, sizeAttenuation: false }),
    )
    this.pending.position.z = 0.04
    this.pending.visible = false
    this.scene.add(this.pending)

    // liquid: one round sprite per particle, drawn behind the bodies
    const dot = document.createElement('canvas')
    dot.width = dot.height = 32
    const g = dot.getContext('2d')!
    const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16)
    grad.addColorStop(0, 'rgba(255,255,255,1)')
    grad.addColorStop(0.55, 'rgba(255,255,255,0.75)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.fillRect(0, 0, 32, 32)
    this.drops = new THREE.Points(
      Renderer.lineGeom(1),
      new THREE.PointsMaterial({ color: 0x3f9bff, size: 12, sizeAttenuation: false, map: new THREE.CanvasTexture(dot), transparent: true, opacity: 0.6, depthTest: false }),
    )
    this.drops.position.z = -0.05
    this.drops.frustumCulled = false
    this.drops.visible = false
    this.scene.add(this.drops)
  }

  /** Show a liquid's particles this frame, or none. */
  setWater(w: { n: number; x: Float32Array; y: Float32Array } | null): void {
    if (!w || w.n === 0) { this.drops.visible = false; return }
    if (w.n > this.dropCap) {
      this.dropCap = Math.max(w.n, this.dropCap * 2, 256)
      this.drops.geometry.dispose()
      this.drops.geometry = Renderer.lineGeom(this.dropCap)
    }
    const attr = this.drops.geometry.getAttribute('position') as THREE.BufferAttribute
    for (let i = 0; i < w.n; i++) attr.setXYZ(i, w.x[i], w.y[i], 0)
    attr.needsUpdate = true
    this.drops.geometry.setDrawRange(0, w.n)
    ;(this.drops.material as THREE.PointsMaterial).size = 0.5 * this.pxPerUnit
    this.drops.visible = true
  }

  private static lineGeom(vertexCount: number): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, vertexCount) * 3), 3))
    return g
  }

  /** Highlight the particle waiting to be linked, or hide the marker. */
  setPendingLink(x: number, y: number): void
  setPendingLink(x: null): void
  setPendingLink(x: number | null, y = 0): void {
    if (x === null) {
      this.pending.visible = false
      return
    }
    const attr = this.pending.geometry.getAttribute('position') as THREE.BufferAttribute
    attr.setXYZ(0, x, y, 0)
    attr.needsUpdate = true
    this.pending.visible = true
  }

  private updateLinks(): void {
    const d = this.world.distance
    let need = 0
    d.forEachLive(() => { need += 2 })
    this.world.pulleys.forEachLive(() => { need += 6 })

    if (need > this.linkCap) {
      this.linkCap = Math.max(need, this.linkCap * 2, 32)
      this.links.geometry.dispose()
      this.links.geometry = Renderer.lineGeom(this.linkCap)
    }
    if (need === 0) {
      this.links.geometry.setDrawRange(0, 0)
      return
    }

    const attr = this.links.geometry.getAttribute('position') as THREE.BufferAttribute
    const px = this.world.particles.x
    let v = 0
    d.forEachLive((ia, ib) => {
      attr.setXYZ(v++, px[ia * 2], px[ia * 2 + 1], 0)
      attr.setXYZ(v++, px[ib * 2], px[ib * 2 + 1], 0)
    })
    // a pulley is three straight runs: up to one wheel, across, down from the other
    this.world.pulleys.forEachLive((ia, ib, ax, ay, bx, by) => {
      attr.setXYZ(v++, px[ia * 2], px[ia * 2 + 1], 0)
      attr.setXYZ(v++, ax, ay, 0)
      attr.setXYZ(v++, ax, ay, 0)
      attr.setXYZ(v++, bx, by, 0)
      attr.setXYZ(v++, bx, by, 0)
      attr.setXYZ(v++, px[ib * 2], px[ib * 2 + 1], 0)
    })
    attr.needsUpdate = true
    this.links.geometry.setDrawRange(0, v)
  }

  private updateWalls(b: Bounds): void {
    const p = this.walls.geometry.getAttribute('position') as THREE.BufferAttribute
    const corners = [
      [b.minX, b.minY], [b.maxX, b.minY],
      [b.maxX, b.minY], [b.maxX, b.maxY],
      [b.maxX, b.maxY], [b.minX, b.maxY],
      [b.minX, b.maxY], [b.minX, b.minY],
    ]
    for (let i = 0; i < corners.length; i++) {
      p.setXYZ(i, corners[i][0], corners[i][1], -0.1)
    }
    p.needsUpdate = true
  }

  private makeView(body: SoftBody): BodyView {
    const positions = new Float32Array(body.n * 3)
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const indices = new Uint32Array(Math.max(3, (body.outline.length - 2) * 3))
    geom.setIndex(new THREE.BufferAttribute(indices, 1))

    const colour = new THREE.Color(body.color)
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshBasicMaterial({
        color: colour.clone().multiplyScalar(body.isStatic ? 0.8 : 0.55),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      }),
    )

    const outlinePositions = new Float32Array(body.outline.length * 3)
    const outlineGeom = new THREE.BufferGeometry()
    outlineGeom.setAttribute('position', new THREE.BufferAttribute(outlinePositions, 3))
    const outline = new THREE.LineLoop(outlineGeom, new THREE.LineBasicMaterial({ color: colour }))
    outline.position.z = 0.01

    this.root.add(mesh)
    this.root.add(outline)
    mesh.frustumCulled = false
    outline.frustumCulled = false
    return { body, mesh, outline, positions, outlinePositions, indices, ring: Array.from(body.outline) }
  }

  /** Add/remove views so they match the world's body list. */
  sync(): void {
    this.revision = this.world.revision
    const alive = new Set<number>()
    for (const body of this.world.bodies) {
      alive.add(body.id)
      if (!this.views.has(body.id)) this.views.set(body.id, this.makeView(body))
    }
    for (const [id, view] of this.views) {
      if (alive.has(id)) continue
      this.root.remove(view.mesh, view.outline)
      view.mesh.geometry.dispose()
      ;(view.mesh.material as THREE.Material).dispose()
      view.outline.geometry.dispose()
      ;(view.outline.material as THREE.Material).dispose()
      this.views.delete(id)
    }
    this.updateWalls(this.world.bounds)
  }

  /** Push current particle positions into the GPU buffers. */
  update(): void {
    // The world can drop a body on its own (one that was added with nowhere to go).
    if (this.revision !== this.world.revision) this.sync()
    for (const view of this.views.values()) {
      const { body, positions, outlinePositions } = view
      for (let i = 0; i < body.n; i++) {
        positions[i * 3] = body.x[i * 2]
        positions[i * 3 + 1] = body.x[i * 2 + 1]
      }
      for (let i = 0; i < body.outline.length; i++) {
        const p = body.outline[i]
        outlinePositions[i * 3] = body.x[p * 2]
        outlinePositions[i * 3 + 1] = body.x[p * 2 + 1]
      }
      const tris = earClip(body.x, view.ring)
      const count = Math.min(tris.length, view.indices.length)
      for (let i = 0; i < count; i++) view.indices[i] = tris[i]
      view.mesh.geometry.index!.needsUpdate = true
      view.mesh.geometry.setDrawRange(0, count)
      view.mesh.geometry.getAttribute('position').needsUpdate = true
      view.outline.geometry.getAttribute('position').needsUpdate = true
    }
    this.updateLinks()
  }

  /**
   * Fit the world's bounds in the viewport without distorting them, leaving
   * `top` and `bottom` pixels clear for whatever is drawn over the canvas.
   */
  resize(width: number, height: number, top = 0, bottom = 0): void {
    this.renderer.setSize(width, height, false)
    const b = this.world.bounds
    const worldW = b.maxX - b.minX + this.padding * 2
    const worldH = b.maxY - b.minY + this.padding * 2
    const free = Math.max(50, height - top - bottom)
    const unit = Math.max(worldW / width, worldH / free)
    const cx = (b.minX + b.maxX) / 2
    // the world sits on the bottom margin; anything spare is above it
    const low = b.minY - this.padding - bottom * unit

    this.camera.left = cx - (width * unit) / 2
    this.camera.right = cx + (width * unit) / 2
    this.camera.bottom = low
    this.camera.top = low + height * unit
    this.camera.updateProjectionMatrix()
    this.pxPerUnit = this.renderer.getPixelRatio() / unit
  }

  /** Screen pixel → world coordinates in the z = 0 plane. */
  screenToWorld(clientX: number, clientY: number, rect: DOMRect, out: { x: number; y: number }): void {
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1)
    out.x = this.camera.left + ((nx + 1) / 2) * (this.camera.right - this.camera.left)
    out.y = this.camera.bottom + ((ny + 1) / 2) * (this.camera.top - this.camera.bottom)
  }

  render(): void {
    this.renderer.render(this.scene, this.camera)
  }
}
