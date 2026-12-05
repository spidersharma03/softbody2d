import type { LevelSpec } from './Level'

/**
 * Chapter two: the workshop. Machines — things that bounce, blow, carry, lift,
 * roll, swing, turn and break.
 */
export const WORKSHOP: LevelSpec[] = [
  {
    name: 'Boing',
    hint: 'Red pads go boing. Steer in the air.',
    start: [2, 0.8],
    goal: { x: 20.5, y: 9.7, r: 1.1 },
    build(b) {
      b.bouncer(5.5, 7.5, 0)
      b.wall(9, 0, 15.5, 4.6)
      b.bouncer(12.6, 14.6, 4.6)
      b.wall(17, 0, 24, 8.6)
      b.star(6.5, 5.6)
      b.star(13.6, 10.2)
      b.star(18.2, 10.4)
    },
  },
  {
    name: 'Updraft',
    hint: 'Ride the wind. Hold ↓ to drop out of it.',
    start: [2, 0.8],
    goal: { x: 21.5, y: 4.1, r: 1.1 },
    build(b) {
      b.wall(8, 0, 10, 7)
      b.fan(4.4, 0, 7.6, 11.5, 0, 42)
      b.spikes(12.4, 18.5)
      b.fan(11.6, 0, 18.5, 6.5, 0, 56)
      b.wall(18.5, 0, 24, 3)
      b.star(6, 6)
      b.star(9, 9.4)
      b.star(15.2, 5.2)
    },
  },
  {
    name: 'Assembly Line',
    hint: 'Belts carry you. Not always the way you want.',
    start: [1.5, 2.8],
    goal: { x: 22.6, y: 4.0, r: 1.0 },
    build(b) {
      b.wall(0, 0, 3, 2)
      b.conveyor(3, 0, 9, 2, 4)
      b.spikes(9, 11.5)
      b.conveyor(11.5, 0, 21, 2, -4.5)
      b.wall(21, 0, 24, 2.9)
      b.crate(15, 2.75, 1.4, 1.4)
      b.star(6, 4.4)
      b.star(10.25, 5)
      b.star(18, 4.6)
    },
  },
  {
    name: 'Counterweight',
    hint: 'What goes down brings something else up',
    start: [1.6, 0.8],
    goal: { x: 20, y: 7.5, r: 1.1 },
    build(b) {
      const [deck, ring] = b.basket(6, 0.24, 3)
      b.ball(6.9, 1.0, 0.5, 0.6)
      b.button(8.1, 9.3, 0, 'drop', true)
      b.wall(9.6, 0, 12.2, 1.4)
      b.wall(12.2, 0, 24, 6.4)
      b.mover(9.6, 8, 11.6, 8.4, 2.6, 0, 5, { switchId: 'drop', door: true })
      const weight = b.heavy(10.6, 9.29, 0.85, 2.7)
      b.pulley(ring, 6, 3.1, weight, 10.6, 10.2, 6, 12.7, 10.6, 12.7)
      void deck
      b.star(6, 5)
      b.star(9.8, 9.6)
      b.star(16, 8.4)
    },
  },
  {
    name: 'Swing Shift',
    hint: 'Rods, springs and ropes. None of them hold still.',
    start: [2, 3.8],
    goal: { x: 21.6, y: 4.1, r: 1.1 },
    build(b) {
      b.wall(0, 0, 5, 3)
      b.wall(19, 0, 24, 3)
      b.spikes(5, 19)
      const s1 = b.plank(7.3, 2.8, 2.8, 0.4, 1.5)
      b.hang(s1, 6.0, 3.0, 6.0, 9)
      b.hang(s1, 8.6, 3.0, 8.6, 9)
      const s2 = b.plank(12, 2.8, 2.8, 0.4, 1.5)
      b.hang(s2, 10.7, 3.0, 10.7, 8, 'spring', 0.006)
      b.hang(s2, 13.3, 3.0, 13.3, 8, 'spring', 0.006)
      const s3 = b.plank(16.7, 2.8, 2.8, 0.4, 1.5)
      b.hang(s3, 15.4, 3.0, 15.4, 9, 'rope')
      b.hang(s3, 18.0, 3.0, 18.0, 9, 'rope')
      b.star(7.3, 5.2)
      b.star(12, 5.6)
      b.star(16.7, 5.2)
    },
  },
  {
    name: 'Runaway Cart',
    hint: 'Jump aboard with a run-up — and hold on',
    start: [0.8, 4.2],
    goal: { x: 22.7, y: 3.5, r: 1.0 },
    build(b) {
      b.wall(0, 0, 5, 3.4)
      b.ramp(5, 0, 13, 0, 13, 0.6, 5, 3.4)
      b.wall(13, 0, 21.4, 0.6)
      b.spikes(13.4, 21.4, 0.6)
      b.wall(21.4, 0, 24, 2.4)
      b.cart(3.4, 4.54, 3)
      b.star(9, 4.4)
      b.star(15.5, 3.6)
      b.star(19, 3.6)
    },
  },
  {
    name: 'Balloon Day',
    hint: 'All aboard. Mind the lever.',
    start: [1.6, 0.8],
    goal: { x: 20, y: 7.3, r: 1.1 },
    build(b) {
      // a deck slung under a ring, and the balloons tied to the ring: it hangs level
      const [raft, ring] = b.basket(8, 0.24, 4, 0.5)
      const colors = ['#ff6b8b', '#6bb8ff', '#ffd166']
      ;[6.3, 8, 9.7].forEach((x, i) => {
        const bl = b.balloon(x, i === 1 ? 5.6 : 4.6, 0.8, 2.08, colors[i])
        b.rope(bl, x, i === 1 ? 4.8 : 3.8, ring, 8, 2.84)
      })
      // held down by two short tethers, until someone aboard pulls the lever;
      // then it is on two long ones, which stop it at the top
      for (const s of [-1, 1]) {
        const peg = b.peg(8 + s * 2.6, 0.2)
        b.rope(peg, 8 + s * 2.6, 0.2, raft, 8 + s * 2, 0.04, undefined, 'cast-off')
        b.rope(peg, 8 + s * 2.6, 0.2, raft, 8 + s * 2, 0.04, 6.9)
      }
      b.buttonOn(raft, 1.2, 'cast-off')
      b.wall(13, 0, 24, 6.2)
      b.star(3.5, 2.6)
      b.star(11.6, 4.6)
      b.star(16, 8.6)
    },
  },
  {
    name: 'Gear Box',
    hint: 'The wheels turn whether you are ready or not',
    start: [1.6, 0.8],
    goal: { x: 21.2, y: 6.7, r: 1.1 },
    build(b) {
      b.wall(3, 0, 5.6, 1.6)
      b.spikes(5.6, 15.2)
      b.wheel(8.0, 2.3, 2.0, -1.5)
      b.wheel(12.7, 3.6, 2.0, -1.5)
      b.wall(15.2, 0, 24, 5.6)
      b.paddle(18.2, 9.2, 1.7, 4, 1.2)
      b.star(8, 5.6)
      b.star(12.7, 7)
      b.star(18.2, 6.6)
    },
  },
  {
    name: 'Smash and Grab',
    hint: 'Glass does not like wrecking balls. Locks like keys.',
    start: [1.6, 0.8],
    goal: { x: 22.9, y: 1.0, r: 0.95 },
    build(b) {
      const top = b.peg(9, 12.9)
      const hold = b.peg(1.0, 10.6)
      const ball = b.heavy(2.6, 8.6, 0.85, 4)
      b.rope(top, 9, 12.74, ball, 2.6, 9.45, 9.2)
      b.rope(hold, 1.0, 10.44, ball, 2.0, 9.2, undefined, 'cut')
      b.button(4.8, 6.2, 0, 'cut', true)
      b.glass(13, 0, 13.5, 6.5)
      b.wall(13, 6.5, 13.5, 13.5)
      b.key(15.6, 0.55)
      b.lock(19.4, 0, 20.9, 1.6, 'vault')
      b.wall(21, 4.4, 21.5, 13.5)
      b.mover(21, 0, 21.5, 4.3, 0, 4.4, 3, { switchId: 'vault', door: true })
      b.star(9, 4.6)
      b.star(15, 3.2)
      b.star(18.4, 3.2)
    },
  },
  {
    name: 'The Big Machine',
    hint: 'Belt, boing, box, breeze',
    start: [1.4, 0.8],
    goal: { x: 22.1, y: 10.1, r: 1.0 },
    build(b) {
      b.conveyor(3, 0, 8, 1, 3)
      b.bouncer(8.5, 10.5, 0, 16)
      b.wall(11.4, 4.4, 16, 5)
      b.crate(12.6, 5.75, 1.4, 1.4)
      b.button(14.5, 15.8, 5, 'fan')
      b.wall(15.8, 5, 16, 5.5)
      b.fan(16.4, 0, 19.6, 12.5, 0, 40, 'fan')
      b.spikes(16.4, 19.6)
      b.wall(20, 0, 24, 9)
      b.star(9.5, 6.4)
      b.star(13.7, 8.4)
      b.star(18, 11.2)
    },
  },
]
