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
      view.outline.geometry.dispose()
      ;(view.outline.material as THREE.Material).dispose()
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
      for (let i = 0; i < body.outline.length; i++) {
        const p = body.outline[i]
        outlinePositions[i * 3] = body.x[p * 2]
        outlinePositions[i * 3 + 1] = body.x[p * 2 + 1]
      }
      view.mesh.geometry.getAttribute('position').needsUpdate = true
      view.outline.geometry.getAttribute('position').needsUpdate = true
    }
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
