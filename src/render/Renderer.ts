import * as THREE from 'three'
import type { SoftBody } from '../core/SoftBody'
import type { Bounds, World } from '../core/World'

/**
 * three.js view of the world: orthographic camera looking down −Z, everything in
 * the z = 0 plane. Each body owns a filled mesh over its fixed triangulation plus
 * a line loop for the silhouette; only the position attribute changes per frame.
 */

interface BodyView {
  body: SoftBody
  mesh: THREE.Mesh
  outline: THREE.LineLoop
  positions: Float32Array
  outlinePositions: Float32Array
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
    const ang = this.world.angle
    const pul = this.world.pulley
    let need = 0
    d.forEachLive(() => { need += 2 })
    // an angle constraint is drawn as its two arms, a pulley as its two ropes
    ang.forEachLive(() => { need += 4 })
    pul.forEachLive(() => { need += 4 })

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
    ang.forEachLive((ia, ib, ic) => {
      attr.setXYZ(v++, px[ia * 2], px[ia * 2 + 1], 0)
      attr.setXYZ(v++, px[ib * 2], px[ib * 2 + 1], 0)
      attr.setXYZ(v++, px[ib * 2], px[ib * 2 + 1], 0)
      attr.setXYZ(v++, px[ic * 2], px[ic * 2 + 1], 0)
    })
    pul.forEachLive((ia, ip, ib, iq) => {
      attr.setXYZ(v++, px[ia * 2], px[ia * 2 + 1], 0)
      attr.setXYZ(v++, px[ip * 2], px[ip * 2 + 1], 0)
      attr.setXYZ(v++, px[ib * 2], px[ib * 2 + 1], 0)
      attr.setXYZ(v++, px[iq * 2], px[iq * 2 + 1], 0)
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
    // A lattice has no triangulation and no outline. Its constraint lines already
    // carry the shape, so only the nodes are added here.
    if (body.isLattice) {
      const positions = new Float32Array(body.n * 3)
      const geom = new THREE.BufferGeometry()
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const nodes = new THREE.Points(geom, new THREE.PointsMaterial({
        color: new THREE.Color(body.color), size: 6, sizeAttenuation: false,
      }))
      nodes.position.z = 0.02
      this.root.add(nodes)
      return {
        body, mesh: nodes as unknown as THREE.Mesh,
        outline: nodes as unknown as THREE.LineLoop,
        positions, outlinePositions: positions,
      }
    }

    const positions = new Float32Array(body.n * 3)
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(body.tris), 1))

    const colour = new THREE.Color(body.color)
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshBasicMaterial({
        color: colour.clone().multiplyScalar(0.55),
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
    return { body, mesh, outline, positions, outlinePositions }
  }

  /** Add/remove views so they match the world's body list. */
  sync(): void {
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
      if (view.outline !== (view.mesh as unknown as THREE.LineLoop)) {
        view.outline.geometry.dispose()
        ;(view.outline.material as THREE.Material).dispose()
      }
      this.views.delete(id)
    }
    this.updateWalls(this.world.bounds)
  }

  /** Push current particle positions into the GPU buffers. */
  update(): void {
    for (const view of this.views.values()) {
      const { body, positions, outlinePositions } = view
      for (let i = 0; i < body.n; i++) {
        positions[i * 3] = body.x[i * 2]
        positions[i * 3 + 1] = body.x[i * 2 + 1]
      }
      if (body.isLattice) {
        view.mesh.geometry.getAttribute('position').needsUpdate = true
        continue
      }
      for (let i = 0; i < body.outline.length; i++) {
        const p = body.outline[i]
        outlinePositions[i * 3] = body.x[p * 2]
        outlinePositions[i * 3 + 1] = body.x[p * 2 + 1]
      }
      view.mesh.geometry.getAttribute('position').needsUpdate = true
      view.outline.geometry.getAttribute('position').needsUpdate = true
    }
    this.updateLinks()
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false)
    const b = this.world.bounds
    const worldW = b.maxX - b.minX + this.padding * 2
    const worldH = b.maxY - b.minY + this.padding * 2
    const cx = (b.minX + b.maxX) / 2
    const cy = (b.minY + b.maxY) / 2

    // Fit the bounds inside the viewport without distorting the aspect ratio.
    const viewAspect = width / height
    let halfW = worldW / 2
    let halfH = worldH / 2
    if (viewAspect > worldW / worldH) halfW = halfH * viewAspect
    else halfH = halfW / viewAspect

    this.camera.left = cx - halfW
    this.camera.right = cx + halfW
    this.camera.top = cy + halfH
    this.camera.bottom = cy - halfH
    this.camera.updateProjectionMatrix()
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
