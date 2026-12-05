import type { LevelSpec } from './Level'

/**
 * Chapter three: the waterworks. The jelly floats at full size and sinks when
 * it squishes small, because squishing gives up volume and keeps the weight.
 */
export const WATERWORKS: LevelSpec[] = [
  {
    name: 'Bath Time',
    hint: 'Jellies float. SPACE to hop out of the water.',
    start: [2, 3.4],
    goal: { x: 21, y: 3.7, r: 1.1 },
    build(b) {
      b.wall(0, 0, 8, 2.6)
      b.wall(16, 0, 24, 2.6)
      b.pool(8, 0, 16, 2.2)
      b.star(12, 4.6)
      b.star(12, 0.6)
      b.star(18.4, 5)
    },
  },
  {
    name: 'Sink or Swim',
    hint: 'Hold ↓ to squish — and sink',
    start: [2, 3.2],
    goal: { x: 21, y: 3.5, r: 1.1 },
    build(b) {
      b.wall(0, 0, 7, 2.4)
      b.wall(17, 0, 24, 2.4)
      b.wall(11.5, 1.05, 12.5, 13.5)
      b.pool(7, 0, 17, 2.0)
      b.star(9.4, 4.4)
      b.star(12, 0.5)
      b.star(15, 4.2)
    },
  },
  {
    name: "Fill 'er Up",
    hint: 'Somebody left a lever in the bath',
    start: [9.6, 0.8],
    goal: { x: 19.5, y: 6.5, r: 1.1 },
    build(b) {
      b.wall(0, 0, 7, 10.5)
      b.wall(10.6, 0, 24, 5.4)
      b.button(7.2, 8.4, 0, 'tap', true)
      b.spout(8.8, 12.4, 0, -3, 70, 600, 'tap')
      b.star(8.8, 2.6)
      b.star(8.8, 4.6)
      b.star(14, 7.6)
    },
  },
  {
    name: 'Ferry',
    hint: 'The little one cannot swim. Push the raft.',
    start: [2, 3.2],
    goal: { x: 16.2, y: 2.9, r: 1.4 },
    deliver: true,
    build(b) {
      b.wall(0, 0, 6, 2.4)
      b.wall(18, 0, 24, 2.4)
      b.pool(6, 0, 18, 1.8)
      b.plank(9.6, 2.1, 3.4, 0.55, 0.3)
      b.baby(9.6, 2.9)
      b.star(7, 4)
      b.star(12.5, 3.8)
      b.star(16.5, 4.6)
    },
  },
  {
    name: 'Fire Drill',
    hint: 'Too hot to cross. There is a lot of water up there…',
    start: [1.6, 0.8],
    goal: { x: 21, y: 3.1, r: 1.1 },
    build(b) {
      b.button(3.4, 4.8, 0, 'sluice', true)
      b.fire(8, 15)
      b.wall(7.6, 6, 8, 9)
      b.wall(15, 6, 15.4, 9)
      b.mover(8, 6, 15, 6.4, 7.4, 0, 5, { switchId: 'sluice', door: true })
      b.pool(8.1, 6.45, 14.9, 7.8)
      b.wall(17.5, 0, 24, 2)
      b.star(4.1, 3)
      b.star(11.5, 3.4)
      b.star(19, 4.2)
    },
  },
  {
    name: 'Water Wheel',
    hint: 'Water turns the wheel. The wheel runs the lift.',
    start: [1.6, 0.8],
    goal: { x: 21, y: 7.7, r: 1.1 },
    build(b) {
      b.button(3.2, 4.6, 0, 'tap', true)
      b.wall(6, 0, 6.4, 1.2)
      b.wall(11.8, 0, 12.2, 1.2)
      const wheel = b.paddle(9, 4.3, 1.9, 6)
      b.spinSwitch(wheel, 'mill', 1.0)
      b.spout(10.25, 9.5, 0, -6, 60, Infinity, 'tap')
      b.drain(0, 0, 17, 0.3)
      b.mover(13.8, 0, 16.6, 0.4, 0, 6.2, 2.4, { switchId: 'mill', shuttle: true })
      b.wall(17, 0, 24, 6.6)
      b.star(9, 7.6)
      b.star(14.8, 4)
      b.star(18.6, 8.6)
    },
  },
  {
    name: 'Canal Lock',
    hint: 'Pull the lever first. Then jump in.',
    start: [1.6, 5.2],
    goal: { x: 18, y: 6.1, r: 1.1 },
    build(b) {
      b.wall(0, 0, 5.4, 4.4)
      b.button(3.2, 4.5, 4.4, 'gate', true)
      b.mover(8, 0, 8.4, 7.4, 0, 3.4, 1.2, { switchId: 'gate', door: true })
      b.wall(11.6, 0, 24, 5)
      b.pool(5.4, 0, 8, 1.2)
      b.pool(8.4, 0, 11.6, 4.9)
      b.star(6.7, 2.4)
      b.star(10, 1)
      b.star(14.5, 7)
    },
  },
  {
    name: 'Lily Pads',
    hint: 'That is not water. Do not touch it.',
    start: [2, 2.8],
    goal: { x: 21.5, y: 3.1, r: 1.1 },
    build(b) {
      b.wall(0, 0, 5, 2)
      b.wall(19, 0, 24, 2)
      b.pool(5, 0, 19, 1.0)
      b.acid()
      for (const x of [6.9, 10.3, 13.7, 17.1]) {
        // moored by both ends, so it stays put and stays level
        const pad = b.plank(x, 1.02, 2.8, 0.9, 0.25)
        for (const e of [-1, 1]) {
          const peg = b.peg(x + e * 1.2, 0.16)
          b.rope(peg, x + e * 1.2, 0.32, pad, x + e * 1.2, 0.57, 0.75)
        }
      }
      b.star(8.6, 4.2)
      b.star(12, 4.4)
      b.star(15.4, 4.2)
    },
  },
  {
    name: 'Sunken Treasure',
    hint: 'The key is at the bottom. So is the lock.',
    start: [2, 3.2],
    goal: { x: 22.2, y: 3.5, r: 1.0 },
    build(b) {
      b.wall(0, 0, 6, 2.4)
      b.wall(16, 0, 24, 2.4)
      b.pool(6, 0, 16, 2.0)
      b.key(10.8, 0.5, 2.4)
      b.lock(14, 0, 15.9, 1.4, 'vault')
      b.wall(19, 7, 19.5, 13.5)
      b.mover(19, 2.4, 19.5, 6.9, 0, 4.4, 3, { switchId: 'vault', door: true })
      b.star(8, 4.2)
      b.star(12.5, 0.6)
      b.star(17.5, 4.6)
    },
  },
  {
    name: 'The Deep End',
    hint: 'Flood it, cross it, dive under it, bounce out of it',
    start: [1.2, 0.8],
    goal: { x: 23, y: 7.7, r: 0.95 },
    build(b) {
      b.button(2.4, 3.6, 0, 'sluice', true)
      b.fire(5, 10)
      b.wall(4.6, 4.4, 5, 7)
      b.wall(10, 4, 10.4, 7)
      b.mover(5, 4, 10, 4.4, -5, 0, 5, { switchId: 'sluice', door: true })
      b.pool(5.1, 4.45, 9.9, 6.3)
      b.wall(11.2, 0, 12, 1.6)
      b.pool(12, 0, 20, 1.9)
      b.wall(15.6, 1.05, 16.4, 13.5)
      b.wall(20, 0, 24, 2.4)
      b.bouncer(20.3, 21.7, 2.4, 15)
      b.wall(22.1, 2.4, 24, 6.6)
      b.star(7.5, 2.6)
      b.star(16, 0.5)
      b.star(21, 8.6)
    },
  },
]
