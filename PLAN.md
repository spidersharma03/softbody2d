# 2D Soft Body Physics Engine — Plan (handoff)

Planned 2026-08-06 in an ijewel-mono session. Build HERE (pixotronics/claude/softbody2d),
NOT in ijewel-mono. Rendering: **three.js** (orthographic camera, 2D in the XY plane).
Language: TypeScript, Vite dev server, canvas demo with stiffness sliders.

## Core idea

- Body = N point masses (polygon vertices) + stored rest shape `q_i = x0_i − c0`.
- Restoring behavior = **shape matching** (Müller et al. 2005, "Meshless Deformations
  Based on Shape Matching"): per step, find the best-fit rigid transform of the rest
  shape onto the current particles, then pull each particle toward its goal position.
  No springs, never inverts, unconditionally stable.

### Shape matching, 2D specialization

1. Current center of mass `c`; relative positions `p_i = x_i − c`.
2. Covariance `A = Σ m_i · p_i · q_iᵀ` (2×2).
3. Best-fit rotation, no polar decomposition needed in 2D:
   `R = normalize([A00 + A11, A10 − A01])  // (cosθ, sinθ)`
4. Goals: `g_i = R · q_i + c`.
5. Position-based pull: `x_i += α · (g_i − x_i)`, α ∈ (0,1] = stiffness knob.
   (α small → jelly, α = 1 → near rigid.)

Extensions (later): linear-deformation goal (blend A with R) for squishier settling;
overlapping **cluster** shape matching for global bending; single **area-preservation
constraint** (PBD) to stop volume loss.

## Integration

- XPBD-style loop (Macklin et al. 2016), fixed timestep, 4–8 substeps:
  predict → solve constraints k iterations (shape match, area, contacts) → v = Δx/dt.
- Semi-implicit Euler prediction.

## Collision — the concavity problem

A convex rest shape deforms into a concave current shape, so whole-polygon SAT/GJK is
invalid. Strategy (decided):

- **A (main): triangulate the rest polygon once** (fan — rest shape is convex).
  Topology never changes; triangles are ALWAYS convex regardless of deformation.
  - Broad phase: per-body AABB, then spatial hash over triangle AABBs.
  - Narrow phase: 2D triangle-vs-triangle SAT (≤6 axes).
  - Contacts map back to particles via barycentric weights.
  - Also handles self-collision (exclude neighboring triangles).
- **B (cheap pre-filter / fallback): particle-vs-edge** with winding-number inside test
  (correct for concave polygons); push out to closest edge, mass-weighted, BOTH
  directions (A verts vs B and B verts vs A).
- Rejected: per-frame convex decomposition (expensive, contact popping).

## Contact resolution

- Position level: mass-weighted projection along contact normal, solved LAST in the
  XPBD iteration so contacts win over shape matching.
- Velocity level: restitution + Coulomb friction impulses after the position solve.

## Main loop (per substep)

```
predict:   v += g·dt;  x* = x + v·dt
contacts:  broad → narrow → contact list
solve ×k:  shape-match projection; area constraint; contact projections
finalize:  v = (x* − x)/dt;  x = x*;  friction/restitution impulses
```

## Modules

World / SoftBody / ShapeMatcher (pure fns) / BroadPhase / NarrowPhase /
ContactSolver / DebugDraw (three.js: goal-shape overlay, contact points, triangles).

## three.js rendering notes

- OrthographicCamera, z = 0 plane.
- Each body: THREE.Mesh with a BufferGeometry over the triangulation; update the
  position attribute each frame (`needsUpdate = true`), plus a LineLoop outline.
- DebugDraw as separate toggleable objects (goal shape ghost, contact markers).

## Build order

1. Particles + integrator + ground plane collision.
2. Shape matching (rigid goal) — verifies "returns to original shape".
3. Area constraint + stiffness sliders in the demo UI.
4. Triangulation + spatial hash + tri-tri SAT.
5. Contact projection + friction.
6. Clusters / linear deformation if single match feels stiff.

## References

- Müller et al. 2005 — Meshless Deformations Based on Shape Matching.
- Macklin et al. 2016 — XPBD: Position-Based Simulation of Compliant Constrained Dynamics.
