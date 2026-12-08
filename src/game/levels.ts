import type { Level, LevelSpec } from './Level'
import { WORKSHOP } from './levels2'
import { WATERWORKS } from './levels3'

/**
 * The ten levels. The world is 24 wide and 13.5 tall, origin bottom-left.
 *
 * What the jelly can do, measured (see src/test/levels.ts):
 *   full jump  2.6 up, 6 across      tap jump  1.3 up
 *   climbs a step of 2               clears a gap of 5
 *   fits a gap of 1.3 as it is, and 0.8 squished
 * Levels keep a margin inside those numbers.
 */
const KITCHEN: LevelSpec[] = [
  {
    name: 'First Wobble',
    hint: '← → to roll · SPACE to jump',
    start: [2.5, 0.8],
    goal: { x: 20.5, y: 4.9, r: 1.1 },
    build(b: Level) {
      b.wall(7, 0, 11, 1.3)
      b.wall(11, 0, 15, 2.6)
      b.wall(15, 0, 24, 3.9)
      b.star(4.8, 2.6)
      b.star(9, 3.7)
      b.star(13, 5.1)
    },
  },
  {
    name: 'Mind the Gap',
    hint: 'Hold SPACE longer to jump further',
    start: [2, 2.8],
    goal: { x: 22.8, y: 5.4, r: 1.0 },
    build(b) {
      b.wall(0, 0, 5, 2)
      b.wall(8.5, 0, 12, 2)
      b.wall(15.5, 0, 18.5, 3.2)
      b.wall(21.5, 0, 24, 4.4)
      b.spikes(5, 8.5)
      b.spikes(12, 15.5)
      b.spikes(18.5, 21.5)
      b.star(6.75, 4.4)
      b.star(13.75, 4.8)
      b.star(20, 6.4)
    },
  },
  {
    name: 'Tight Squeeze',
    hint: 'Hold ↓ to squish small',
    start: [2.5, 0.8],
    goal: { x: 21, y: 3.1, r: 1.1 },
    build(b) {
      b.wall(9, 1.0, 15, 9)
      b.wall(17.5, 0, 24, 2)
      b.star(5, 3)
      b.star(12, 0.5)
      b.star(16.4, 3.4)
    },
  },
  {
    name: 'Crate Expectations',
    hint: 'Crates can be pushed. Crates can be climbed.',
    start: [2.5, 0.8],
    goal: { x: 20, y: 4.7, r: 1.1 },
    build(b) {
      b.wall(13, 0, 24, 3.6)
      b.crate(7, 0.95)
      b.star(7, 4.4)
      b.star(11.4, 5.3)
      b.star(16.5, 6.0)
    },
  },
  {
    name: 'Wobbly Bridge',
    hint: 'Somebody is in the way',
    start: [2, 5.8],
    goal: { x: 21.5, y: 6.0, r: 1.1 },
    build(b) {
      const left = b.wall(0, 0, 6, 5)
      const right = b.wall(18, 0, 24, 5)
      b.spikes(6, 18)
      const planks = [7, 9, 11, 13, 15, 17].map(x => b.plank(x, 4.78, 1.8))
      b.link(left, 6, 5, planks[0], 6.1, 4.98)
      for (let i = 1; i < planks.length; i++) {
        const x = 6 + i * 2
        b.link(planks[i - 1], x - 0.1, 4.98, planks[i], x + 0.1, 4.98)
      }
      b.link(planks[5], 17.9, 4.98, right, 18, 5)
      b.bystander(12, 5.75, 0.7, 0)
      b.star(8, 6.6)
      b.star(12, 7.6)
      b.star(16, 6.6)
    },
  },
  {
    name: 'Tipping Point',
    hint: 'Run up before it tips!',
    start: [2.5, 0.8],
    goal: { x: 21, y: 5.7, r: 1.1 },
    build(b) {
      // A beam on an off-centre pivot. Its long side is heavier, so it rests as
      // a ramp — until the jelly gets far enough past the pivot to outweigh it.
      b.wall(11.85, 0, 12.15, 1.2)
      b.wall(16.4, 0, 24, 4.6)
      const beam = b.plank(11, 1.76, 8, 0.4, 0.5)
      b.pivot(beam, 12, 1.56)
      b.star(10, 3.6)
      b.star(14.9, 5.9)
      b.star(19.5, 7.4)
    },
  },
  {
    name: 'Wrecking Ball',
    hint: 'That button looks important',
    start: [2, 0.8],
    // a wide goal: the top crate can come to rest right on it, and standing on that crate counts
    goal: { x: 21.5, y: 1.0, r: 1.8 },
    build(b) {
      const anchor = b.wall(11.5, 12.9, 12.5, 13.5)
      const ball = b.heavy(4.0, 7.9, 1.0)
      b.rope(anchor, 12, 12.9, ball, 4.85, 8.43)
      b.mover(5.1, 6.2, 5.6, 9.2, 0, 3.3, 5, { switchId: 'gate', door: true })
      b.button(7.4, 9, 0, 'gate')
      b.crate(14.5, 0.9, 1.8, 1.8, 1)
      b.crate(14.5, 2.75, 1.8, 1.8, 1)
      b.crate(14.5, 4.6, 1.8, 1.8, 1)
      b.star(8.2, 2.7)
      b.star(17.4, 3.2)
      b.star(20.5, 3.0)
    },
  },
  {
    name: 'Going Up',
    hint: 'Something has to hold that button down…',
    start: [1.6, 0.8],
    goal: { x: 21.5, y: 7.3, r: 1.1 },
    build(b) {
      b.wall(15.6, 0, 24, 6.2)
      b.crate(4.2, 0.95)
      b.button(8, 9.6, 0, 'lift')
      b.mover(12.3, 0, 15.2, 0.4, 0, 5.8, 2.6, { switchId: 'lift', shuttle: true })
      b.star(8.8, 3.0)
      b.star(13.75, 8.8)
      b.star(19, 8.4)
    },
  },
  {
    name: 'Special Delivery',
    hint: 'Bring the little one home',
    start: [1.8, 3.3],
    goal: { x: 21, y: 3.3, r: 1.3 },
    deliver: true,
    build(b) {
      b.wall(0, 0, 8, 2.5)
      b.wall(16, 0, 24, 2.5)
      b.spikes(8, 16)
      // nearly flush with both ledges: the little one is soft enough to sag into a wider gap and jam
      b.mover(8.06, 2.1, 11.94, 2.5, 4.0, 0, 1.4, { rest: 1.6 })
      b.baby(4.6, 3.0)
      b.star(6, 5.2)
      b.star(12, 5.4)
      b.star(18, 5.4)
    },
  },
  {
    name: 'The Grand Wobble',
    hint: 'Everything you know',
    start: [1.2, 0.8],
    goal: { x: 4, y: 8.8, r: 1.1 },
    build(b) {
      // left room: a crate, a switch, and a crack to squeeze through
      b.crate(2.8, 0.95)
      b.button(4.4, 6.0, 0, 'door')
      b.wall(9, 1.0, 10, 5.5)
      // middle room: spikes, then a door
      b.spikes(12.3, 13.7)
      b.mover(15, 0, 15.6, 3.2, 0, 2.2, 3, { switchId: 'door', door: true })
      // upper floor, with a lift shaft at the far end
      b.wall(13, 3.2, 21.3, 3.8)
      b.mover(21.6, 0, 23.9, 0.4, 0, 3.4, 2.2)
      b.wall(15, 3.8, 17.5, 5.6)
      // the way back across, and home
      b.mover(10.5, 6.0, 13, 6.4, -2.6, 0, 1.5)
      b.wall(2, 7.2, 7, 7.7)
      b.star(18.6, 1.1)
      b.star(16.2, 7.7)
      b.star(7.6, 8.4)
    },
  },
]

export interface Chapter { name: string; blurb: string; levels: LevelSpec[] }

export const CHAPTERS: Chapter[] = [
  { name: 'The Kitchen', blurb: 'Learn to wobble', levels: KITCHEN },
  { name: 'The Workshop', blurb: 'Pulleys, belts, balloons and things that go boing', levels: WORKSHOP },
  { name: 'The Waterworks', blurb: 'Float, dive, flood and fizz', levels: WATERWORKS },
]
CHAPTERS.forEach((c, i) => c.levels.forEach(l => { l.chapter = i }))

/** Every level, in order. */
export const LEVELS: LevelSpec[] = CHAPTERS.flatMap(c => c.levels)
