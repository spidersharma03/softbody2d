# 2D Soft Body Physics Engine

Shape matching (Müller et al. 2005) inside an XPBD substep loop, rendered with
three.js on an orthographic camera in the XY plane. TypeScript, no physics
dependencies.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # headless solver checks (171)
npm run stress   # explosion hunter: sweeps parameters, shapes, drags, piles
npm run torture  # tries to force an overlap or a blow-up; audits every frame
npm run levels   # builds and bot-plays every level of the game
npm run build    # typecheck + production bundle
```

## Gloop — the game

`http://localhost:5173/game.html` is a ten-level platformer built on the engine:
a small green jelly rolling, jumping and squishing its way home.

**← →** roll · **Space** jump (hold for higher) · **↓** squish small · **R** retry
· **Esc** levels · **M** mute. Each room has three stars and keeps your best time;
dying puts you straight back at the start.

Everything solid is a soft body. Fixed geometry is a body with every particle
pinned (`body.pinAll()`); a moving platform, lift or door is the same body with a
velocity (`body.kinematic`), so contacts see it coming and friction carries
whatever rides on it. The levels use distance joints for a rope bridge, a `Max`
joint as a wrecking ball's rope, a single pinned particle as a pivot, and
per-body `alpha`/`beta` so a wobbly character can stand on a firm crate. The
player is an ordinary body: input only ever edits its particles' *velocities*
between steps, so every guarantee below holds for it too.

`npm run levels` checks that each level is built without overlaps, that the
overlap audit stays clean while it is played, and that it can actually be
finished — by a scripted bot using the same four inputs a person has.

Code is in `src/game/` (`levels.ts` is the level data, `Level.ts` the builders
and rules, `Player.ts` the controller, `Draw.ts` the canvas renderer).

## Controls

**Drag** pulls a particle · **Shift+click** pins/unpins one · **Alt+click** two
particles to join them with a distance constraint · **Space** pauses · **.** steps
one frame · **r** resets. The *Chain* and *Bridge* buttons build jointed scenes.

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

**Nothing overlaps, ever.** That is an invariant of the step, not something the
solver approaches: every substep starts from a state in which no outline crosses
another, and is not allowed to end in anything else.

A convex rest shape deforms into a concave current shape, so whole-polygon SAT is
invalid. Collision therefore never looks at shapes. In 2D every collision between
two outlines starts with a particle of one touching an edge of the other — two
edges cannot begin to cross without an endpoint passing through first — so the
only primitive is **point vs segment**, and it does not care whether the outline
is convex.

- **Contacts are speculative.** Each substep, every particle/edge pair that could
  come within reach gets a contact that keeps the pair `contactMargin` apart
  (0.025, about a pixel). Approaches are stopped before they become overlaps;
  nothing is ever pushed out of anything.
- **The result is checked.** For every such pair a conservative continuous test
  (`safeFraction`, conservative advancement with a directional bound) examines the
  whole straight-line motion of the substep and either proves the gap stays above
  `minSeparation` (0.0025) or reports how much of the motion is safe.
- **A failing pair is fixed, or cut back.** It first gets hard half-plane
  constraints and the contacts are re-solved. Whatever still fails has the motion
  of its three particles cut back to the proven-safe fraction, and the list is
  re-tested until a full pass is clean. Cuts only shorten motion and a particle
  that has not moved cannot fail, so this always terminates in a safe state. An
  unconverged solver costs a little momentum instead of an overlap.
- **Self collision** is the same test against a body's own outline, so an outline
  cannot pass through itself or turn inside out.
- **Changes from outside the step** — a body added, teleported to its rest shape,
  or written to directly — are checked before stepping. A clear state is accepted;
  otherwise the change is replayed as a motion through the same test. A body added
  where there is no room starts small at the nearest free point and grows.
  `world.canPlace(shape)` and `world.tryResetToRest(body)` are the polite versions.
- **Resolution** — mass-weighted projection along the contact normal, solved last
  so contacts win over shape matching, then restitution and Coulomb friction
  impulses at the velocity level.

The fill is drawn from the current outline, re-triangulated every frame, so what
is on screen is exactly the outline the guarantee covers.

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

`DistanceSet` is the first type: equality (a rigid link, or a pin at rest 0) plus
max and min inequality kinds for rope limits and spacers. Constraints may span
two bodies, which is what makes joints work. Bend, shear, and stretch constraints
slot in as new typed sets — see `src/core/constraints/Constraint.ts` for the
recipe and the `Σ ∇ᵢC = 0` invariant that catches sign errors.

Particles live in one contiguous `ParticlePool`; each body holds subarray views
with local indexing, so body-local code is unchanged while a constraint is just a
pair of flat integers.

### Loop

```
per frame:   check anything changed from outside the step
per substep: predict
             → k×(shape match, distance constraints, area, grab, contacts)
             → continuous check → fix or cut back
             → v = Δx/h → restitution + friction
```

## Stability

**Nothing blows up.** Velocity is `Δx/h`, so an explosion is always a particle
that moved too far in one substep, and that is bounded by construction: every
particle has a displacement budget (no further off the path its body took in the
first solver pass than as far again as it has already moved, plus slack), there
is a speed limit of one cell per substep, and any non-finite value is replaced
with the position the particle started the substep at. The budget is also what
makes the contact list complete — "every pair that could come close" is only well
defined when motion is bounded.

`npm run torture` tries to break both promises. It fires bodies at each other at
the speed limit, thrashes a grabbed particle around a full box, drives a pinned
body through a pile by writing its particles directly, adds bodies on top of one
another, teleports pressed bodies to their rest shape, toggles self collision
while a strip folds, and walks every UI slider across its whole range mid-run. An
audit that shares no state with the step re-derives overlap from particle
positions after every frame: 42 scenarios, 40 020 frames, zero overlaps, and the
smallest gap seen anywhere is exactly `minSeparation`.

`npm run stress` sweeps the parameter grid, every shape solo and in pairs, violent
mouse drags, cluster settings and crowded piles (143 scenarios, all clean,
including outline self-intersection, which the previous contact system could not
prevent on very soft bodies).

Sources of explosion that were found and fixed, each with a regression test:

1. **Mass spread.** Area-weighted mass gives sliver triangles almost no mass — the
   biped reached 270:1 inside one body. Since every correction is weighted by
   inverse mass, the area constraint moved the featherweights two orders of
   magnitude further than their neighbours and dragged a leg through the body,
   with no collision involved. Mass is now clamped to a bounded spread and
   rescaled, so total mass is unchanged.
2. **The linear-deformation goal.** Normalising `T` to unit determinant does *not*
   bound it: the singular values become √k and 1/√k for condition number k, so a
   body crushed to 1% of its height produced a goal stretching 10x. The goal
   transform's singular values are now clamped via a closed-form 2×2 SVD.
3. **The mouse grab teleported.** An unbounded position jump becomes Δx/h of
   velocity. Now capped to a fraction of the CFL step.
4. **No structural constraint independent of α.** Shape matching is the only
   thing holding a mesh together, and its strength *is* α. Inequality limits on
   edge length (`maxStretch`/`minStretch`), inactive in normal use, make shredding
   impossible.
5. **Pushing out of an overlap made energy.** The previous contact solver let
   bodies overlap and pushed them apart, and every push became speed: a settling
   stack tripled its energy with restitution and friction both zero. Overlaps no
   longer happen, and the velocity pass takes back the separation speed that the
   contact margin's own push accounts for. Stack energy is now flat (1.00×).
6. **Pressure applied in one frame.** A body is created at rest area. Asked to be
   8% larger at once it gets there in a substep or two, and with a high β the
   extra pressure also *reshapes* it (a 2.2 × 1.2 box settles nearer 2.0 × 1.65).
   A single box threw itself off the floor; the top of a four-stack was launched
   from y = 4.3 to y = 7. Each body's pressure now follows the setting at a
   limited rate (`PRESSURE_RATE`).
7. **A body added on top of another.** There is no valid place for it, and pushing
   the two apart afterwards is a launch (220 units/s measured). It now starts
   small at the nearest free point and grows (`GROWTH_RATE`); peak speed 16.
8. **A fallback that froze whole bodies.** Cutting back the motion of entire
   bodies was safe and felt terrible — one foot corner jammed against a wall froze
   its body for as long as the mouse pressed. Cutting back only the particles of
   the failing pair is equally safe; cut-backs under a violent drag fell ~80×.

## Known limits

These are properties of the method, not open bugs. The test suite pins them down
rather than hiding them.

- **Jamming.** Non-penetration is absolute, so a configuration with no legal way
  forward simply stops: drag a body hard into a corner that is already full and
  the particles being crushed are held until the pressure comes off. Nothing
  overlaps or explodes, but a jammed body is being prevented from doing something
  impossible rather than simulated accurately. `world.stats.truncated` counts the
  substeps where this happened; it is zero in a calm scene and 1–2% of substeps
  in a pile being thrashed by the mouse.
- **A visible gap.** Bodies rest `contactMargin` apart rather than touching. The
  margin is the room contacts need to act in before anything meets.
- **Large mass ratios.** A heavy body resting on a very soft one leaves a visible
  residual after one solver pass. This is the standard PBD weakness; it degrades
  into squashiness, never into overlap.
- **The clamps are the only non-conserving steps.** Every position solve — shape
  matching, area, distance constraints, contacts — conserves the centre of mass
  exactly. The speed limit, the displacement budget and the cut-back do not, by
  design. `world.stats.clamped`, `.limited` and `.truncated` report when they
  engage; all three stay at zero in ordinary scenes, and the tests assert that.
- **Soft stacks wobble apart.** With stiff settings (α ≈ 0.85, β ≈ 0.25) a stack
  of four boxes stands indefinitely. At β near 1 a box barely holds its
  proportions and the upper boxes slide off within seconds. Everything comes to
  rest and no energy is made.
- **Cost.** Contact work grows with how many surfaces are near each other: about
  0.2 ms per frame for the default scene, 1.3 ms for a resting pile of 18, 3.5 ms
  for 45 bodies, more while a pile is being dragged violently.

## Layout

```
src/core/       SoftBody, World (the XPBD loop), ShapeMatcher, AreaConstraint,
                ParticlePool, constraints/ (framework + DistanceSet)
src/collision/  Proximity (point/segment, continuous test), ContactSolver, Validate
src/geom/       triangulation, shape builders
src/render/     three.js renderer, debug overlays
src/ui/         control panel
src/game/       Gloop: levels, player controller, canvas renderer
src/test/       headless solver checks
```

## References

- Müller, Heidelberger, Teschner, Gross (2005) — *Meshless Deformations Based on
  Shape Matching*
- Macklin, Müller, Chentanez (2016) — *XPBD: Position-Based Simulation of Compliant
  Constrained Dynamics*
