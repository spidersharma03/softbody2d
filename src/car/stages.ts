/**
 * The stages. Each is a road (stretches of x, height points; a break between
 * stretches is a hole), what stands on it, and three jobs.
 *
 * What the truck can do, measured: about 13 units a second flat out; a hop
 * lifts it about 1.4; a level hole wider than 3 needs a hop or a kicker; a
 * slope steeper than about 0.6 needs a run-up. `npm run car` drives every
 * stage with a bot and checks that the flag can be reached.
 */
import type { Stage, StageSpec } from './Stage'

/** a stretch of small bumps from x0 to x1 around height h */
function washboard(x0: number, x1: number, h: number, step: number, amp: number): number[] {
  const pts: number[] = []
  let up = true
  for (let x = x0 + step; x < x1 - 1e-6; x += step) { pts.push(x, h + (up ? amp : 0)); up = !up }
  return pts
}

export const STAGES: StageSpec[] = [
  {
    name: 'First Gear', blurb: 'A gentle run to learn the pedals.', cargo: 3, sky: 0,
    tasks: [{ kind: 'finish' }, { kind: 'cargo', keep: 3 }, { kind: 'coins', n: 14 }],
    build(s: Stage) {
      s.run(-12, 8, 22, 8, 42, 10.5, 60, 8.5, 80, 11.5, 100, 9, 122, 10.5, 140, 8, 172, 8)
      s.coinRow(16, 24, 4)
      s.coinRow(48, 58, 4)
      s.coinRow(84, 96, 5)
      s.coinRow(126, 136, 4)
    },
  },
  {
    name: 'Washboard', blurb: 'Fast is bumpy. Bumpy is expensive.', cargo: 4, sky: 0,
    tasks: [{ kind: 'finish' }, { kind: 'cargo', keep: 3 }, { kind: 'time', under: 24 }],
    build(s) {
      s.run(-12, 8, 24, 8, ...washboard(24, 66, 8, 4.2, 0.75), 66, 8, 84, 12, 96, 12, ...washboard(96, 142, 12, 3.6, 0.8), 142, 12, 160, 8.5, 176, 8.5, 205, 8.5)
      s.coinRow(28, 62, 9, 1.9)
      s.coinRow(100, 138, 9, 1.9)
    },
  },
  {
    name: 'Mind the Gap', blurb: 'Space makes the tyres puff. Puffed tyres hop.', cargo: 3, sky: 1,
    tasks: [{ kind: 'finish' }, { kind: 'coins', n: 12 }, { kind: 'cargo', keep: 2 }],
    build(s) {
      s.run(-12, 9, 30, 9, 44, 9)
      s.run(47, 9, 70, 9, 82, 11, 92, 11)
      s.run(97.5, 10, 120, 10, 134, 12.5, 146, 12.5)
      s.run(151, 10.5, 176, 10.5, 196, 8, 226, 8)
      s.coinArc(42.5, 48.5, 3, 0.9)
      s.coinArc(90, 99.5, 4, 1.6)
      s.coinArc(144, 153, 5, 1.8)
      s.coinRow(180, 194, 4)
    },
  },
  {
    name: 'Crate Day', blurb: 'Somebody left their boxes in the road.', cargo: 2, sky: 1,
    tasks: [{ kind: 'finish' }, { kind: 'smash', n: 30 }, { kind: 'time', under: 28 }],
    build(s) {
      s.run(-12, 8, 30, 8, 52, 10, 70, 10, 92, 7.5, 126, 7.5, 150, 11, 170, 11, 190, 8, 222, 8)
      s.stack(30, 2, 3)
      s.stack(62, 3, 3)
      s.barrels(100, 5)
      s.stack(118, 2, 4)
      s.stack(162, 3, 2)
      s.barrels(194, 4)
      s.coinRow(36, 48, 4)
      s.coinRow(132, 146, 4)
    },
  },
  {
    name: 'Old Bridge', blurb: 'It has held since last Tuesday.', cargo: 5, sky: 2,
    tasks: [{ kind: 'finish' }, { kind: 'cargo', keep: 4 }, { kind: 'coins', n: 14 }],
    build(s) {
      s.run(-12, 10, 26, 10, 40, 12, 52, 12)
      s.run(66, 12, 84, 12, 100, 9.5, 112, 9.5)
      s.run(122, 9.5, 123.5, 9.5)
      s.run(133.5, 9.5, 150, 9.5, 168, 12, 200, 12)
      s.bridge(52, 66, 5)
      s.bridge(112, 122, 4)
      s.bridge(123.5, 133.5, 4)
      s.coinRow(54, 64, 5, 1.4)
      s.coinRow(114, 132, 6, 1.3)
      s.coinRow(154, 166, 5)
    },
  },
  {
    name: 'Air Mail', blurb: 'Deliveries by the scenic route.', cargo: 2, sky: 2,
    tasks: [{ kind: 'finish' }, { kind: 'air', seconds: 1.4 }, { kind: 'coins', n: 12 }],
    build(s) {
      s.run(-12, 18, 52, 18)
      s.run(60, 14, 80, 12.5, 100, 14, 118, 14)
      s.run(127, 10.5, 148, 9, 166, 10.5, 184, 10.5)
      s.run(194, 6.5, 250, 6.5)
      s.ramp(46.5, 5, 1.2)
      s.ramp(112.5, 5, 1.4)
      s.ramp(178.5, 5, 1.5)
      s.coinArc(52, 62, 5, 2.2)
      s.coinArc(118, 130, 5, 2.4)
      s.coinArc(184, 198, 6, 2.6)
    },
  },
  {
    name: 'Flip Flop', blurb: 'Hold a lean in the air. Let go before the ground.', cargo: 1, sky: 1,
    tasks: [{ kind: 'finish' }, { kind: 'flips', n: 1 }, { kind: 'flips', n: 3 }],
    build(s) {
      s.run(-12, 24, 62, 24)
      s.run(67, 12, 100, 12, 126, 22, 150, 22)
      s.run(155, 10, 204, 10)
      s.run(209, 4, 262, 4)
      s.ramp(55, 6.5, 2.6)
      s.ramp(143, 6.5, 2.6)
      s.ramp(197, 6.5, 2.6)
      s.coinArc(62, 76, 5, 3)
      s.coinArc(150, 166, 5, 3.2)
      s.coinArc(204, 220, 5, 3)
    },
  },
  {
    name: 'Seesaw Sally', blurb: 'Planks tip. Boulders roll. Melons bruise.', cargo: 4, sky: 0,
    tasks: [{ kind: 'finish' }, { kind: 'cargo', keep: 3 }, { kind: 'coins', n: 12 }],
    build(s) {
      s.run(-12, 9, 60, 9, 78, 12, 130, 12, 150, 9, 210, 9)
      s.seesaw(34, 9)
      s.boulder(56, 0.85)
      s.seesaw(100, 10)
      s.boulder(122, 0.8)
      s.seesaw(176, 9)
      s.coinRow(30, 38, 4, 2.6)
      s.coinRow(96, 104, 4, 2.7)
      s.coinRow(172, 180, 4, 2.6)
      s.coinRow(138, 148, 3)
    },
  },
  {
    name: 'Staircase', blurb: 'Up is a matter of timing.', cargo: 3, sky: 3,
    tasks: [{ kind: 'finish' }, { kind: 'time', under: 30 }, { kind: 'cargo', keep: 2 }],
    build(s) {
      s.run(-12, 7, 32, 7)
      s.run(32, 7.9, 50, 7.9)
      s.run(50, 8.8, 68, 8.8)
      s.run(68, 9.8, 86, 9.8)
      s.run(86, 10.8, 104, 10.8, 124, 14, 136, 14)
      s.run(136, 13, 150, 13)
      s.run(150, 12, 164, 12)
      s.run(164, 11, 180, 11, 196, 8, 226, 8)
      s.coinRow(36, 46, 3, 2.2)
      s.coinRow(54, 64, 3, 2.2)
      s.coinRow(72, 82, 3, 2.2)
      s.coinRow(90, 100, 3, 2.2)
    },
  },
  {
    name: 'Rollercoaster', blurb: 'What goes up carries its speed down.', cargo: 3, sky: 2,
    tasks: [{ kind: 'finish' }, { kind: 'air', seconds: 1.0 }, { kind: 'coins', n: 22 }],
    build(s) {
      s.run(-12, 18, 24, 18, 46, 9, 66, 16, 84, 8, 108, 18, 130, 8, 150, 13.5, 166, 8, 186, 12, 204, 8, 240, 8)
      s.coinRow(28, 44, 5)
      s.coinArc(64, 72, 4, 1.6)
      s.coinRow(88, 104, 5)
      s.coinArc(106, 116, 4, 2)
      s.coinRow(134, 146, 4)
      s.coinArc(184, 192, 4, 1.4)
    },
  },
  {
    name: 'Demolition', blurb: 'Bring a clipboard. Tick everything.', cargo: 0, sky: 3,
    tasks: [{ kind: 'finish' }, { kind: 'smash', n: 30 }, { kind: 'flips', n: 1 }],
    build(s) {
      s.run(-12, 12, 26, 12, 44, 9, 96, 9, 112, 13, 124, 13)
      s.run(132, 8, 240, 8)
      s.stack(30, 2, 2)
      s.barrels(50, 6)
      s.stack(66, 3, 4)
      s.stack(84, 2, 3)
      s.ramp(117, 6.5, 2.4)
      s.stack(150, 4, 3)
      s.barrels(166, 6)
      s.stack(186, 3, 4)
      s.boulder(200, 0.9)
      s.stack(212, 2, 3)
    },
  },
  {
    name: 'The Long Haul', blurb: 'Everything, in order, with a full load.', cargo: 5, sky: 3,
    tasks: [{ kind: 'finish' }, { kind: 'cargo', keep: 3 }, { kind: 'time', under: 48 }],
    build(s) {
      s.run(-12, 10, 24, 10, ...washboard(24, 52, 10, 4, 0.7), 52, 10, 70, 13, 82, 13)
      s.run(94, 13, 112, 13, 130, 9.5, 148, 9.5)
      s.run(151.5, 9.5, 176, 9.5)
      s.run(176, 10.4, 196, 10.4, 214, 14, 224, 14)
      s.run(232, 10, 262, 10, 280, 13, 300, 8, 336, 8)
      s.bridge(82, 94, 5)
      s.stack(140, 2, 3)
      s.ramp(218, 5, 1.2)
      s.seesaw(250, 9)
      s.barrels(306, 4)
      s.coinRow(28, 48, 6, 1.9)
      s.coinRow(84, 92, 4, 1.4)
      s.coinArc(224, 234, 5, 2)
      s.coinRow(284, 298, 5)
    },
  },
]

export const ENDLESS: StageSpec = {
  name: 'Open Road', blurb: 'No flag. Fuel runs down; cans fill it up; the road gets worse.', cargo: 0, sky: 2, endless: true,
  tasks: [{ kind: 'distance', metres: 300 }, { kind: 'distance', metres: 700 }, { kind: 'distance', metres: 1200 }],
  build() { /* the road is laid as the truck goes */ },
}
