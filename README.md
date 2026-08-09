# 2D Soft Body Physics Engine

Shape matching (Müller et al. 2005) inside an XPBD substep loop, rendered with
three.js on an orthographic camera in the XY plane. TypeScript, no physics
dependencies.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # headless solver checks (132)
npm run stress   # explosion hunter: sweeps parameters, shapes, drags, piles
npm run build    # typecheck + production bundle
```

## Controls

**Drag** pulls a particle · **Shift+click** pins/unpins one · **Alt+click** two
particles to join them with a distance constraint · **Space** pauses · **.** steps
one frame · **r** resets. The *Chain* and *Bridge* buttons build jointed scenes.

The panel exposes the stiffness knobs (α, β, cluster size), the area constraint,
contact parameters, the solver's substep/iteration counts, and debug overlays for
the triangulation, particles, goal shape and contact points.

**Constraint scenes**, each built so one option visibly makes or breaks it:

- **Tower · shear** — braced beside unbraced, same off-centre load. The braced one
  keeps its full height (6.30); the unbraced one folds flat (1.05), every cell
  shearing into a parallelogram at no cost.
- **Rope · bend** — four horizontal cantilevers of rising bend stiffness; tip
  droop goes 4.62 → 0.25. Held out sideways on purpose: a rope hung vertically is
  pulled straight by gravity whatever its stiffness, so it shows nothing.
- **Pulley** — a 1× effort lifts a 2.5× load at 3:1 advantage, the load rising a
  third as far as the effort descends.
- **Arm · limit** — an elbow with a Min angle limit that folds one way only.
- **Bridge**, **Wrecking ball** — trusses, jointed decks, and a Max-distance rope
  that pulls when taut and goes slack otherwise.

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

### Constraints

Shape matching holds a body to its own remembered shape and has nothing to say
about two bodies that should stay attached, so there is a separate constraint
system alongside it. A constraint supplies a scalar `C(x)` that should be zero
and its gradient per particle; the solver shares one XPBD projection:

```
α̃  = compliance / h²
Δλ = (−C − α̃·λ) / (Σ wᵢ|∇ᵢC|² + α̃)
Δxᵢ = wᵢ · ∇ᵢC · Δλ
```

Compliance is inverse stiffness in m/N, so a material behaves the same at any
substep or iteration count — with raw PBD stiffness, moving the substeps slider
silently changes the material. Compliance 0 reduces exactly to PBD, and for a
distance constraint the whole thing collapses to the classic Verlet formula.

Three constraint types, each a typed batch of flat arrays solved in one tight
loop. All support Min/Max inequality kinds as well as equality, so a limit is one
early exit rather than a separate type.

| Type | Particles | Serves |
|---|---|---|
| `DistanceSet` | 2 | links, pins (rest 0), **springs** (compliance + damping), rope limits (Max), spacers (Min), **shear** braces on a lattice diagonal |
| `AngleSet` | 3 | **bending** along a chain, angular joints, joint limits |
| `PulleySet` | 4 | a rope of fixed length over two pulleys, with mechanical advantage |

A **spring is a compliant distance link**, not a separate type — compliance sets
how far it gives, damping how fast it stops ringing. **Shear** bracing is a
distance constraint on a cell diagonal. Saying so keeps one code path instead of
three near-identical ones.

`AngleSet` measures the **turn** angle (0 when straight), not the included angle
(π when straight). That matters: π is the branch cut of the wrap, so with the
included angle a straight chain sits on the discontinuity and a limit meant to
stop hyperextension lands on the wrong side and drives the joint the wrong way.

New types slot in the same way — see `src/core/constraints/Constraint.ts` for the
recipe and the `Σ ∇ᵢC = 0` invariant that catches sign errors.

### Lattices

A `lattice` or `strand` shape has particles but no triangulation and no outline,
and its form comes entirely from constraints — that is where bending and shear
have something to hold that shape matching is not already holding. Such a body
turns shape matching off by default (the two mechanisms fight) and uses uniform
particle mass, since area means nothing without triangles. It also takes part in
no body-body collision, so loads must be **bolted on with a constraint, not
rested on top**.

Particles live in one contiguous `ParticlePool`; each body holds subarray views
with local indexing, so body-local code is unchanged while a constraint is just a
pair of flat integers.

### Loop

```
per frame:   broad phase
per substep: predict → narrow phase
             → k×(shape match, distance constraints, area, grab, contacts)
             → v = Δx/h → restitution + friction
```

## Stability

`npm run stress` sweeps the parameter grid, every shape solo and in pairs, violent
mouse drags, cluster settings and crowded piles, and reports anything that loses
control. It distinguishes an **explosion** (non-finite state, a body launched or
escaping, inverted, collapsed, or the CFL clamp firing repeatedly) from a **fold**
(a soft body's outline crossing itself), because they have different causes.

Five explosion sources were found and fixed; each has a regression test under
"stability guards":

1. **Mass spread.** Area-weighted mass gives sliver triangles almost no mass — the
   biped reached 270:1 inside one body. Since every correction is weighted by
   inverse mass, the area constraint moved the featherweights two orders of
   magnitude further than their neighbours and dragged a leg through the body,
   with no collision involved. Mass is now clamped to a bounded spread and
   rescaled, so total mass is unchanged.
2. **The linear-deformation goal.** Normalising `T` to unit determinant does *not*
   bound it: the singular values become √k and 1/√k for condition number k, so a
   body crushed to 1% of its height produced a goal stretching 10x, and 0.05%
   produced 45x. Shape matching became a launcher at high β. The goal transform's
   singular values are now clamped via a closed-form 2×2 SVD.
3. **The mouse grab teleported.** An unbounded position jump becomes Δx/h of
   velocity. Now capped to a fraction of the CFL step.
4. **Contact stacking.** The solve is Gauss-Seidel, so each contact applies its
   full correction in turn; a particle caught between sixteen overlapping
   triangles was corrected sixteen times and launched. Corrections are now divided
   by the busiest particle in the contact, with both sides scaled by the same
   factor so momentum is still conserved.
5. **Self-collision on adjacent material.** Two triangles near each other in space
   are not necessarily a fold. Self collision now requires separation measured in
   triangle *hops along the mesh*. The hop graph must be built on shared **edges**:
   ear clipping leaves one vertex shared by many triangles, so a vertex graph has
   huge degree and two hops swallowed the whole mesh, silently disabling self
   collision entirely.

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
- **The speed clamp is the only non-conserving step.** Every position solve —
  shape matching, area, distance constraints, contacts — conserves the centre of
  mass exactly. The CFL clamp does not, by design. `world.stats.clamped` reports
  when it engages; it stays at zero in ordinary scenes, and the tests assert that.
- **Very soft bodies fold.** Below roughly α = 0.1, or with small clusters, or at
  low `pressure` on a shape with thin features, a body can fold far enough that its
  outline crosses itself. Self collision resolves triangle overlap but cannot
  always prevent a thin limb passing through in a single step. This is the one
  failure mode `npm run stress` still reports; it is not explosive, and bodies
  recover when the load is removed.
- **Contact corrections are capped** at roughly two triangle widths per projection,
  and particle speed is capped at one broad-phase cell per substep. Wall contacts are
  deliberately exempt from the correction cap — a plane normal is never ambiguous, so
  they always resolve fully.

## Layout

```
src/core/       SoftBody, World (the XPBD loop), ShapeMatcher, AreaConstraint,
                ParticlePool, constraints/ (framework + DistanceSet)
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
