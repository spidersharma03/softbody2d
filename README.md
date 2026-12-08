# 2D Soft Body Physics Engine

Shape matching (Müller et al. 2005) inside an XPBD substep loop, rendered with
three.js on an orthographic camera in the XY plane. TypeScript, no physics
dependencies.

**Try it:** <https://spidersharma03.github.io/softbody2d/> has the
[sandbox](https://spidersharma03.github.io/softbody2d/sandbox.html) and three
games: [Gloop](https://spidersharma03.github.io/softbody2d/game.html),
[Hazel](https://spidersharma03.github.io/softbody2d/bunny.html) and
[Jellopy](https://spidersharma03.github.io/softbody2d/car.html).

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # headless solver checks (171)
npm run stress   # explosion hunter: sweeps parameters, shapes, drags, piles
npm run torture  # tries to force an overlap or a blow-up; audits every frame
npm run levels   # builds and bot-plays every level of the game
npm run bunny    # builds and bot-plays every region of the second game
npm run car      # builds and bot-drives every stage of the third game
npm run demos    # runs every sandbox demo under the overlap audit
npm run build    # typecheck + production bundle
npm run deploy   # build, then publish dist/ to the gh-pages branch
```

## Gloop — the game

`http://localhost:5173/game.html` is a thirty-level platformer built on the
engine: a small jelly rolling, jumping, squishing and swimming its way home.

**← →** roll · **Space** jump (hold for higher) · **↓** squish small (in water:
dive) · **R** retry · **Esc** levels · **M** sound · **N** music. Each room has
three stars and keeps your best time; dying puts you straight back at the start.
Stars unlock new looks for the jelly.

| Chapter | What it adds |
| --- | --- |
| 1 · The Kitchen | crates, a rope bridge, a see-saw, a wrecking ball, lifts, doors and switches |
| 2 · The Workshop | bounce pads, wind, conveyor belts, a pulley and counterweight, swings on rods / springs / ropes, a cart on a ramp, a balloon raft, driven wheels, glass, a key and lock |
| 3 · The Waterworks | water: floating, diving, a tap that fills a tank, a raft, fire that water puts out, a water wheel that runs a lift, a canal lock, acid with moored pads |

Everything solid is a soft body. Fixed geometry is a body with every particle
pinned (`body.pinAll()`); a moving platform, lift or door is the same body with a
velocity (`body.kinematic`), so contacts see it coming and friction carries
whatever rides on it. The player is an ordinary body: input only ever edits its
particles' *velocities* between steps, so every guarantee below holds for it too.
The same rule covers every machine in the game — motors, belts, wind, bounce
pads and buoyancy all act by editing velocities, never positions.

Joints used by the levels:

- **rod** — a distance constraint (`world.addDistance`)
- **rope** — the same with `DistanceKind.Max`: holds when taut, slack otherwise.
  A rope can be cut (`world.removeDistance`)
- **spring** — a distance constraint with compliance
- **pivot / axle** — one pinned particle; a wheel is a disk pinned at its hub
- **pulley** — `world.addPulley`: one rope over two fixed wheels,
  `|a − p| + |b − q| ≤ L` (`src/core/constraints/PulleySet.ts`)
- **wheel joint** — two rods from a wheel's hub to a deck: a cart

`body.gravityScale` makes a balloon (negative) out of an ordinary body.

### Water

`src/game/Water.ts` is a particle fluid: SPH density and pressure, solved in the
prediction–relaxation form of Clavet, Beaudoin & Poulin (2005), which stays calm
at any time step. It is a separate system from the soft bodies and couples both
ways. A water particle that ends up inside an outline is put back outside it, so
bodies displace water. Bodies get Archimedes' lift from how much of their
outline is under, drag toward the local flow, and the momentum of water that
runs into them — which is what turns the water wheel. The jelly floats at full
size and sinks when squished, because squishing halves its volume and keeps its
weight. Water is not covered by the engine's no-overlap guarantee: it is pushed
out of bodies each step rather than proven never to enter them.

`npm run levels` checks that each level is built without overlaps, that the
overlap audit stays clean while it is played, and that it can actually be
finished — by a scripted bot using the same four inputs a person has.

Code is in `src/game/`: `levels.ts`, `levels2.ts`, `levels3.ts` are the level
data, `Level.ts` the builders and rules, `Player.ts` the controller, `Water.ts`
the fluid, `Draw.ts` the canvas renderer, `Sound.ts` the effects and the music
(a small sequencer; no audio files).

## Hazel — the second game

`http://localhost:5173/bunny.html` is an exploration game on the same engine: a
soft bunny crossing four stretches of country, each several screens wide, with a
burrow at the far end that wants carrots.

**← →** hop along · **Shift** run · **Space** jump (hold for higher) · **↓**
crouch · **R** back to the last signpost · **Esc** map · **M** sound · **N**
music. There is no dying. Carrots open the burrow; three golden carrots are
hidden in each region; a page of field notes fills in as things are tried for the
first time.

| Region | What is in it | The burrow teaches |
| --- | --- | --- |
| 1 · Clover Meadow | apple trees, a see-saw, a pond with lily pads, a springy mushroom, a hay bale to push, a rope bridge, dandelion clocks | **ear glide** — hold jump in the air |
| 2 · Willow River | a river that runs (a spring at one end, a weir at the other), a moored log, a turtle that ferries, a water wheel, a long glide over a marsh | **thump** — press down in the air |
| 3 · Whispering Woods | a wall and a floor of cracked stone, a walk between tree houses, a swing, a frog pond, a ring of mushrooms | **super hop** — crouch, then jump |
| 4 · Windy Hilltop | cliffs that need the super hop, updrafts to glide on, home | — |

### The bunny

Hazel is seven soft bodies — torso, head, two ears, two feet, a tail — and the
springs between them. Each part is held to its neighbour by a *brace*: two of its
particles, each tied by a spring to three particles of the neighbour. Three
anchors, not two, because with two every pose has a mirror image the springs
like just as well, and a foot can flip to above the back.

Nothing is posed by writing positions. An animation is a change in the **rest
lengths** of those springs (`World.setDistanceRest`), and the solver moves the
parts to match, against gravity and the ground:

- **Walking** carries each foot round a loop under the torso. The planted foot
  holds the ground by friction while the torso rides over it; the other lifts and
  swings forward. The gait's phase advances with distance covered, so the planted
  foot does not skate.
- **Running** shortens the time on the ground, brings the two feet nearly into
  step — a bound — and lays the ears back.
- **Turning round** is the head and tail swapping ends: their targets cross over
  the torso.
- **Jumping** tucks the feet on the way up and reaches for the ground on the way
  down. **Crouching** shortens the legs and flattens the ears. **Gliding** holds
  the ears out to the sides.
- The ears are braced loosely, so they trail and flop on their own.

The seven bodies share a collision *group*, so they pass through each other and
can overlap like the parts of a drawing; each still collides with the world.

Three things are helped along, so the controls answer at once. Running speed and
jumps are also applied as the same change of velocity to every particle of every
part, which moves the animal without disturbing its pose. A torque holds the
whole animal square to the ground it stands on, and level in the air. And a
landing's rebound through the leg springs is damped. All three edit velocities
only, between steps.

### The world

The ground is a row of fixed polygons under one height line. A tree is a trunk
rooted in the ground with a canopy linked to it by rods and springs; apples hang
from the canopy on ropes that are cut when it is shaken. A bridge is planks
hinged end to end on short ropes — and each plank is also roped straight to both
ends, because a chain of ropes solved one link at a time stretches like elastic.
The river is the particle water from Gloop, fed by a spring and held to a level
by a weir. Lily pads and the turtle get extra lift and are turned upright, so
they can carry the bunny.

Things the bunny walks in front of — trunks, grass, flowers, reeds, bushes — are
soft bodies on no collision layer. They are still simulated, and the bunny stirs
them by handing them some of its velocity as it passes.

`npm run bunny` checks that every region is built with nothing touching and no
fixed body out of place, that the overlap audit stays clean while it is played,
that a scripted bot with the player's keys can reach the burrow with the carrots
it asks for, and that the two places meant to need an ability cannot be passed by
a hopping bot without it.

Code is in `src/bunny/`: `Bunny.ts` the rig and gait, `Region.ts` the builders
and rules, `regions.ts` the four regions, `Draw.ts` the renderer.

## Jellopy — the third game

`car.html` is a driving game: a soft truck on two soft wheels, a bed full of
melons, twelve roads with three jobs each, and an endless road with a fuel
gauge. `→` gas, `←` brake, `↑` `↓` lean in the air, `Space` hop, `R` retry. On a
phone there are pedals on screen.

- **The truck** is a chassis and two wheels in one collision group. Each hub is
  tied to three points on the chassis by slightly springy links: two would let
  the hub swing through the underside to its mirror image. Driving is a nudge
  to the rim velocities, leaning is a nudge to everything's velocity about the
  centre of mass, and the hop is a kick upward while the tyres over-inflate.
- **The load** is loose soft bodies in the bed. They count while they are
  inside it, seen from the truck. A little of the truck's velocity is fed to
  them each frame, enough to ride out a clean landing and no more.
- **Jobs** are ticked across runs: reach the flag, keep the melons, beat a
  time, collect coins, stay in the air, land flips, knock things over.
- **The open road** is laid ahead of the truck and removed behind it, rougher
  with distance, with fuel cans further and further apart.

`npm run car` builds every stage, drives each to the flag with a bot that has
the same controls a person has, and audits every third frame for overlap.
`SPEED=9` makes the bot drive carefully, which is how to check that a cargo job
can be met. Code is in `src/car/`: `Car.ts`, `Stage.ts`, `stages.ts`, `Draw.ts`.

## Demos

The sandbox (`sandbox.html`) opens on a list of 31 demos, in the spirit of the
Box2D testbed. Each is a small scene that shows one thing the engine does:

| Group | Demos |
| --- | --- |
| Stacking | Pyramid, Towers, Wrecking ball, Dominoes, Concave pile, Overfill |
| Joints | Chains, Rope bridge, Newton's cradle, Pulley, Ragdolls, Net, Catapult, Balloons |
| Motion | Car, Muscles, Platforms, Press, Shaker |
| Materials | Stiffness, Beams, Breathing |
| Collision | Bullets, Galton board, Hourglass, Noodles, Layers, Billiards, Blast |
| Water | Buoyancy, Dam break |

They live in `src/demos/demos.ts` and touch no DOM, so the same scenes run in the
browser and headless. `npm run demos` steps every one for twenty seconds under
the independent overlap audit. A demo uses only what a game may use: it builds
bodies and joints, and between steps it edits velocities, joint rest lengths,
pressure targets and the velocity of fixed bodies.

The stacking demos turn the extra pressure off and hold shear back (pressure 1,
β 0.3). At the sandbox defaults a pile of boxes spreads at the base and falls
over within half a minute; see *Known limits*.

## Controls

**Drag** pulls a particle · **Shift+click** pins/unpins one · **Alt+click** two
particles to join them with a distance constraint · **Space** pauses · **.** steps
one frame · **r** restarts the demo · **[** and **]** step through the demos.
`sandbox.html#12` opens demo 12.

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
`T` is used as fitted. The paper rescales it to unit determinant to keep the rest
area; this engine does not (see Stability, item 2), and leaves area to the area
constraint. Once a fit has lost about half its area the linear share fades out
and the rigid goal takes over, so a crushed body is asked for its shape back.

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

- **Which pairs are looked at** — bodies are swept along x, so only those whose
  motions overlap there are tested against each other; the pairs found are then
  visited in body order, so the result does not depend on where things are.
- **A filter** — `body.layer` is a bit mask and two bodies collide only if their
  layers share a bit; bodies with the same non-zero `body.group` never collide.
  A group is for the parts of one jointed thing, which are held together by
  joints and may overlap; layer 0 is scenery that everything passes through. The
  guarantee is per colliding pair: it says nothing about pairs filtered out.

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
2. **The linear-deformation goal.** Normalising `T` to unit determinant turned the
   goal into a lever. Squeeze a body a little across its thin axis and the
   rescaled goal lengthens the long axis by the aspect ratio times as much, in
   one substep. With the area constraint inflating bodies to `pressure` at the
   same time the two fed each other: a plank lying on the floor shrank to two
   thirds of its length on its own, and threw itself across the room when a ball
   landed on it (the Catapult demo gained 500× its energy). Clamping the
   singular values, the first fix, bounded the damage without removing the
   cause. The goal is now the least-squares fit itself, which is a projection of
   where the particles already are and cannot add energy. One setting is not
   fully covered: with β at 100% **and** area stiffness at exactly 0 a body has
   nothing elastic in it until it is half crushed, and a heavy impact can still
   come back with a few times the energy it went in with before it settles.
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
src/demos/      the sandbox's demo scenes and the host that runs them
src/game/       Gloop: levels, player controller, canvas renderer
src/bunny/      Hazel: the jointed bunny, regions, canvas renderer
src/car/        Jellopy: the truck, stages, canvas renderer
src/test/       headless solver checks
```

## References

- Müller, Heidelberger, Teschner, Gross (2005) — *Meshless Deformations Based on
  Shape Matching*
- Clavet, Beaudoin, Poulin (2005) — *Particle-based Viscoelastic Fluid Simulation*
- Macklin, Müller, Chentanez (2016) — *XPBD: Position-Based Simulation of Compliant
  Constrained Dynamics*
