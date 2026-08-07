# 2D Soft Body Physics Engine

Shape matching (Müller et al. 2005) inside an XPBD substep loop, rendered with
three.js on an orthographic camera in the XY plane. TypeScript, no physics
dependencies.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # headless solver checks
npm run build    # typecheck + production bundle
```

## Controls

**Drag** pulls a particle · **Shift+click** pins/unpins one · **Space** pauses ·
**.** steps one frame · **r** resets.

The panel exposes the stiffness knobs (α, β, cluster size), the area constraint,
contact parameters, the solver's substep/iteration counts, and debug overlays for
the triangulation, particles, goal shape and contact points.

## How it works

A body is N point masses plus a stored rest shape. There are no springs. Every
substep the solver finds the best-fit transform of the rest shape onto the current
particles and pulls each particle toward its goal:

1. current centre of mass `c`, relative positions `p_i = x_i − c`
2. covariance `A = Σ mᵢ · pᵢ · qᵢᵀ` (2×2)
3. best-fit rotation — in 2D this is closed-form, `R = normalize(A₀₀+A₁₁, A₁₀−A₀₁)`,
   so no iterative polar decomposition is needed
4. goals `gᵢ = R·qᵢ + c`
5. `xᵢ += α · (gᵢ − xᵢ)`

Because the goal always derives from the rigid rest shape, a body cannot invert and
the scheme is unconditionally stable — stiffness is decoupled from the timestep.

**α** is expressed per *frame* and internally corrected for the substep and
iteration counts, so changing the substep count changes accuracy, not feel.

**β** blends in the linear-deformation goal `T = A·Aqq⁻¹` for squishier settling.
`T` is normalised to unit determinant, so it stretches without inflating.

**Clusters.** One global cluster makes a body resist bending almost completely.
Setting a cluster size tiles the rest shape with overlapping square regions that
each match their own rest patch; bending emerges because neighbouring regions
rotate relative to one another. The regions are compact 2D patches, not runs of
consecutive outline vertices — a window of boundary vertices along a beam's face is
a collinear strip that never sees the opposite face and constrains nothing.

**Area.** One scalar PBD constraint over the outline (`C = A − A₀·pressure`) stops
the slow area loss that shape matching alone permits under sustained load. Its
gradients are evaluated against a single configuration and applied together, so no
vertex is favoured by solve order.

### Collision

A convex rest shape deforms into a concave current shape, so whole-polygon SAT is
invalid. Instead the rest polygon is triangulated once (ear clipping; a hub fan for
disks and blobs). Topology never changes, so the triangles stay a valid cover of the
body however far it bends, and each one is always convex.

- **Broad phase** — per-body AABB, then a uniform spatial hash over triangle AABBs,
  run once per frame on inflated boxes so the candidate set survives every substep.
- **Narrow phase** — triangle-vs-triangle SAT (≤6 axes), then particle-vs-triangle
  contacts mapped back to particles by barycentric weights. Where two triangles
  cross without either containing a vertex of the other, the SAT minimum translation
  vector is used instead.
- **Self collision** falls out of the same path; triangles sharing a vertex are
  excluded.
- **Resolution** — mass-weighted projection along the contact normal, solved last so
  contacts win over shape matching, then restitution and Coulomb friction impulses
  at the velocity level.

### Loop

```
per frame:   broad phase
per substep: predict → narrow phase → k×(shape match, area, grab, contacts)
             → v = Δx/h → restitution + friction
```

## Known limits

These are properties of the method, not open bugs. The test suite pins them down
rather than hiding them.

- **Large mass ratios.** A heavy body resting on a very soft one (density ratio ≳6:1
  with a low α) leaves a visible residual after one solver pass and produces large
  transient velocities. More iterations barely help; this is the standard PBD
  weakness. Containment is enforced as a hard invariant so it degrades into
  squashiness rather than an explosion.
- **Self collision under extreme crushing.** Particle-vs-triangle resolution pushes
  out through the *nearest* edge, which for a deeply penetrating particle can be the
  wrong way out. A thin strip crushed to a fraction of its length stays finite and
  contained but reaches high transient speeds. Ordinary folding is fine.
- **Contact corrections are capped** at roughly two triangle widths per projection,
  and particle speed is capped at one broad-phase cell per substep. Wall contacts are
  deliberately exempt from the correction cap — a plane normal is never ambiguous, so
  they always resolve fully.

## Layout

```
src/core/       SoftBody, World (the XPBD loop), ShapeMatcher, AreaConstraint
src/collision/  BroadPhase, NarrowPhase, ContactSolver
src/geom/       triangulation, shape builders
src/render/     three.js renderer, debug overlays
src/ui/         control panel
src/test/       headless solver checks
```

## References

- Müller, Heidelberger, Teschner, Gross (2005) — *Meshless Deformations Based on
  Shape Matching*
- Macklin, Müller, Chentanez (2016) — *XPBD: Position-Based Simulation of Compliant
  Constrained Dynamics*
