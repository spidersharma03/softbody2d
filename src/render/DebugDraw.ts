import * as THREE from 'three'
import type { World } from '../core/World'

export interface DebugFlags {
  triangles: boolean
  particles: boolean
  goal: boolean
  contacts: boolean
}

/**
 * Toggleable overlays: the triangulation, the particles, the shape-matching goal
 * shape, and the contact points with their normals. All of them share pre-allocated
 * buffers and use setDrawRange, so nothing is reallocated per frame.
 */
export class DebugDraw {
  flags: DebugFlags = { triangles: false, particles: false, goal: false, contacts: false }

  private group = new THREE.Group()
  private triLines: THREE.LineSegments
  private points: THREE.Points
  private goalLines: THREE.LineSegments
  private contactPoints: THREE.Points
  private contactNormals: THREE.LineSegments

  private capTri = 0
  private capParticles = 0
  private capGoal = 0
  private capContacts = 0
  private capNormals = 0

  constructor(scene: THREE.Scene, private world: World) {
    scene.add(this.group)
    this.group.position.z = 0.02

    this.triLines = new THREE.LineSegments(
      DebugDraw.geom(0),
      new THREE.LineBasicMaterial({ color: 0x44506b, transparent: true, opacity: 0.65 }),
    )
    this.points = new THREE.Points(
      DebugDraw.geom(0),
      new THREE.PointsMaterial({ color: 0xffffff, size: 4, sizeAttenuation: false }),
    )
    this.goalLines = new THREE.LineSegments(
      DebugDraw.geom(0),
      new THREE.LineBasicMaterial({ color: 0xffcc55, transparent: true, opacity: 0.75 }),
    )
    this.contactPoints = new THREE.Points(
      DebugDraw.geom(0),
      new THREE.PointsMaterial({ color: 0xff4d6d, size: 6, sizeAttenuation: false }),
    )
    this.contactNormals = new THREE.LineSegments(
      DebugDraw.geom(0),
      new THREE.LineBasicMaterial({ color: 0xff4d6d }),
    )
    this.group.add(this.triLines, this.points, this.goalLines, this.contactPoints, this.contactNormals)
  }

  private static geom(vertexCount: number): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3))
    return g
  }

  private static ensure(obj: THREE.Object3D & { geometry: THREE.BufferGeometry }, need: number, cap: number): number {
    if (need <= cap) return cap
    const next = Math.max(need, cap * 2, 64)
    obj.geometry.dispose()
    obj.geometry = DebugDraw.geom(next)
    return next
  }

  update(): void {
    const { triangles, particles, goal, contacts } = this.flags
    this.triLines.visible = triangles
    this.points.visible = particles
    this.goalLines.visible = goal
    this.contactPoints.visible = contacts
    this.contactNormals.visible = contacts

    if (triangles) this.updateTriangles()
    if (particles) this.updateParticles()
    if (goal) this.updateGoal()
    if (contacts) this.updateContacts()
  }

  private updateTriangles(): void {
    let need = 0
    for (const b of this.world.bodies) need += b.tris.length * 2
    this.capTri = DebugDraw.ensure(this.triLines, need, this.capTri)
    const attr = this.triLines.geometry.getAttribute('position') as THREE.BufferAttribute

    let v = 0
    for (const b of this.world.bodies) {
      for (let t = 0; t < b.tris.length; t += 3) {
        for (let e = 0; e < 3; e++) {
          const i0 = b.tris[t + e]
          const i1 = b.tris[t + ((e + 1) % 3)]
          attr.setXYZ(v++, b.x[i0 * 2], b.x[i0 * 2 + 1], 0)
          attr.setXYZ(v++, b.x[i1 * 2], b.x[i1 * 2 + 1], 0)
        }
      }
    }
    attr.needsUpdate = true
    this.triLines.geometry.setDrawRange(0, v)
  }

  private updateParticles(): void {
    let need = 0
    for (const b of this.world.bodies) need += b.n
    this.capParticles = DebugDraw.ensure(this.points, need, this.capParticles)
    const attr = this.points.geometry.getAttribute('position') as THREE.BufferAttribute

    let v = 0
    for (const b of this.world.bodies) {
      for (let i = 0; i < b.n; i++) attr.setXYZ(v++, b.x[i * 2], b.x[i * 2 + 1], 0)
    }
    attr.needsUpdate = true
    this.points.geometry.setDrawRange(0, v)
  }

  /**
   * The goal shape from the last solve — the best-fit rest shape the body is being
   * pulled toward. When α is low you can see the body lagging behind this ghost.
   */
  private updateGoal(): void {
    let need = 0
    for (const b of this.world.bodies) need += b.outline.length * 2
    this.capGoal = DebugDraw.ensure(this.goalLines, need, this.capGoal)
    const attr = this.goalLines.geometry.getAttribute('position') as THREE.BufferAttribute

    let v = 0
    for (const b of this.world.bodies) {
      const m = b.outline.length
      for (let i = 0; i < m; i++) {
        const p0 = b.outline[i]
        const p1 = b.outline[(i + 1) % m]
        const w0 = b.goalW[p0] || 1
        const w1 = b.goalW[p1] || 1
        attr.setXYZ(v++, b.goal[p0 * 2] / w0, b.goal[p0 * 2 + 1] / w0, 0)
        attr.setXYZ(v++, b.goal[p1 * 2] / w1, b.goal[p1 * 2 + 1] / w1, 0)
      }
    }
    attr.needsUpdate = true
    this.goalLines.geometry.setDrawRange(0, v)
  }

  private updateContacts(): void {
    const count = this.world.contactTotal
    const list = this.world.contacts
    this.capContacts = DebugDraw.ensure(this.contactPoints, count, this.capContacts)
    this.capNormals = DebugDraw.ensure(this.contactNormals, count * 2, this.capNormals)

    const pts = this.contactPoints.geometry.getAttribute('position') as THREE.BufferAttribute
    const nrm = this.contactNormals.geometry.getAttribute('position') as THREE.BufferAttribute

    let v = 0
    for (let i = 0; i < count; i++) {
      const c = list[i]
      const body = this.world.bodies[c.bi]
      if (!body) continue
      const px = body.x[c.pi * 2]
      const py = body.x[c.pi * 2 + 1]
      pts.setXYZ(v, px, py, 0)
      nrm.setXYZ(v * 2, px, py, 0)
      nrm.setXYZ(v * 2 + 1, px + c.nx * 0.25, py + c.ny * 0.25, 0)
      v++
    }
    pts.needsUpdate = true
    nrm.needsUpdate = true
    this.contactPoints.geometry.setDrawRange(0, v)
    this.contactNormals.geometry.setDrawRange(0, v * 2)
  }
}
