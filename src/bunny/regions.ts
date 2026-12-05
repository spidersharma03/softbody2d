import type { Region, RegionSpec } from './Region'

/** Scatter grass and flowers along the flat stretches of the ground line. */
function meadow(r: Region, x0: number, x1: number, flowers: string[] = ['#ff8fb3', '#ffd34f', '#b79cff', '#ffffff']): void {
  r.grass(x0, x1, 1.1)
  let k = 0
  for (let x = x0 + 1.3; x < x1 - 0.5; x += 3.7 + (k % 3) * 0.9) {
    r.flower(x, 0.8 + (k % 3) * 0.2, flowers[k % flowers.length])
    k++
  }
}

// ---------------------------------------------------------------- 1 · meadow

const MEADOW: RegionSpec = {
  name: 'Clover Meadow',
  blurb: 'A soft morning. Somewhere past the hill there is a burrow.',
  width: 104, height: 18, need: 30, reward: 'glide', mood: 0,
  build(r) {
    r.ground(
      0, 3, 14, 3, 19, 4.4, 24, 3, 31, 3,
      31, 4.6, 40, 4.6, 41, 2.2, 49, 2.2, 50, 4, 62, 4,
      62, 7.4, 70, 7.4, 70, 4.2, 81, 4.2,
      81, 7.4, 86, 7.4, 92, 5, 104, 5,
    )
    r.start = [3, 3]
    r.signpost(4.5, '← → to hop along · hold Shift to run')
    r.trail(6, 13, 5)
    meadow(r, 1, 13.5)
    r.tree(10, 3.6, 1.8, 3)
    r.signpost(12.6, 'Bump a tree and see what falls out')
    r.row(15, 5.2, 23, 5.2, 5, 0.35)
    r.bush(16.4)
    r.grass(14.5, 23.5, 1.3)
    r.tree(26.5, 3.8, 1.9, 3, '#7cc95a')
    meadow(r, 24.5, 30.5)
    r.signpost(29, 'Space to jump · hold it to go higher')
    r.trail(32, 34, 2)

    // a seesaw, weighed down at the near end
    r.seesaw(36, 5)
    r.pumpkin(34.1, 6.2, 0.5)
    r.row(35, 7.4, 37, 7.4, 3)
    r.signpost(39.2, 'Bunnies float. Lily pads are drier.')

    // the pond
    r.pond(41.2, 2.25, 48.8, 3.8, 4)
    r.lilypad(43.4, 3.8, 2.2, 2.2)
    r.lilypad(46.6, 3.8, 2.2, 2.2)
    r.row(43.4, 5.2, 46.6, 5.2, 2)
    r.carrot(45, 2.9)
    r.reed(41.6, 2.4, 2.2)
    r.reed(48.5, 2.3, 2.4)
    r.frog(51, 4.4, 50.5, 53)

    // up: a springy mushroom, or a bale of hay to stand on
    r.signpost(52, 'Mushrooms are springy')
    r.mushroom(54.2, 0.9, 17)
    r.ledge(56.4, 8.6, 60.6, 9.1)
    r.row(57.2, 10.1, 59.8, 10.1, 3)
    r.golden(58.5, 11.3)
    r.hay(58, 4.75)
    r.signpost(56.2, 'Too high? Push the hay to the cliff')
    meadow(r, 50.5, 53)
    r.bush(60.6, 0.8, 3)

    // the top, and the gully under the bridge
    r.trail(63.5, 68, 4)
    r.grass(62.5, 69.5, 1.2)
    r.signpost(68.4, 'Mind the gap')
    r.bridge(72, 81, 7.4, 0.45)
    r.row(73.5, 8.5, 79.5, 8.5, 4)
    r.mushroom(71, 0.8, 17)
    r.golden(76.5, 5.3)
    r.row(73.5, 5.2, 79.5, 5.2, 3)
    r.grass(72.5, 80.5, 1.2)
    r.rock(79.6, 4.85, 0.55)
    r.signpost(75, 'The mushroom is the way back up')

    // down the far side to the burrow
    r.tree(84, 3.4, 1.7, 2)
    r.signpost(87.5, 'Make a wish')
    r.trail(87, 91.5, 4)
    for (const x of [93.2, 94.6, 96.1, 97.4]) r.dandelion(x)
    r.mushroom(99.2, 0.85, 19)
    r.tree(102, 4.2, 1.8, 2, '#7cc95a')
    r.ledge(100.6, 12.4, 103.4, 12.8)
    r.golden(102, 13.9)
    r.row(100.9, 13.8, 103.1, 13.8, 2)
    meadow(r, 92.5, 98)
    r.bush(90.4, 0.9, 3)
    r.burrow(95.5)
  },
}

// ----------------------------------------------------------------- 2 · river

const RIVER: RegionSpec = {
  name: 'Willow River',
  blurb: 'The river is wide, and your ears have learned a trick.',
  width: 112, height: 18, need: 30, reward: 'thump', mood: 1,
  build(r) {
    r.ground(
      0, 8, 12, 8, 12, 3.9, 30, 3.9,
      30, 2, 62, 2, 62, 3.9, 70, 3.9,
      70, 6, 78, 6, 78, 8.4, 84, 8.4,
      84, 2.6, 100, 2.6, 100, 5, 112, 5,
    )
    r.start = [3, 8]
    r.signpost(5, 'In the air, hold Space to glide on your ears')
    meadow(r, 1, 11)
    r.tree(8, 3.4, 1.7, 2)
    r.row(13.5, 10.4, 25, 5.4, 7, 0.4)
    r.trail(16, 24, 4)
    meadow(r, 13, 27)
    r.bush(20, 1, 3)
    r.tree(24.5, 3.8, 1.9, 3, '#8fcf6a')
    for (const dx of [-1.5, -0.8, 0.9, 1.6]) r.frond(24.5 + dx, 7.3, 2.3 - Math.abs(dx) * 0.3)

    // the river: a spring at one end, a weir at the other, so it runs
    r.ledge(28.4, 3.9, 30, 5.6)
    r.spout(30.25, 5.1, 2.4, 0, 18)
    r.pool(30.2, 2.05, 61.8, 3.5)
    r.drain(57.6, 3.42, 62, 7)
    r.signpost(27, 'Stones, logs, lily pads — or just swim')
    // (the stone and the island stand clear of the bed: anything rooted in it would dam the river)
    r.ledge(33.4, 2.9, 34.8, 3.9)
    r.carrot(34.1, 5)
    const log = r.log(38.6, 3.55, 3.2)
    r.moor(log, 38.6, 2.1, 0.5)
    r.row(37.6, 5.1, 39.6, 5.1, 2)
    r.lilypad(42.6, 3.5, 2.3, 2)
    r.lilypad(46, 3.5, 2.3, 2)
    r.row(42.6, 5, 46, 5, 2)
    r.reed(31.2, 2.1, 2.3)
    r.reed(32.1, 2.1, 2)
    // the island and its willow
    r.ledge(49, 2.85, 53.4, 4.2)
    r.mushroom(50.2, 0.8, 19, 4.2)
    r.ledge(43.2, 9.4, 46.2, 9.8)
    r.golden(44.7, 10.9)
    r.row(47, 11.5, 49.4, 10.2, 2)
    r.carrot(52.4, 5.3)
    r.frog(52.6, 4.6, 51.6, 53)
    // a ferry for the last stretch
    r.turtle(56.5, 3.4, 55.2, 59.6)
    r.row(55.5, 5.2, 59.5, 5.2, 3)
    r.waterwheel(60.2, 3.9, 1.5, 6)
    r.reed(60.9, 2.1, 2.4)

    // terraces
    meadow(r, 62.5, 69.5)
    r.trail(64, 68, 3)
    r.bush(64.2, 0.9, 3)
    r.tree(67.4, 3.6, 1.8, 3)
    r.trail(72, 76.5, 3)
    r.grass(70.5, 77.5, 1.2)
    r.ledge(72.4, 11.2, 75, 11.6)
    r.golden(73.7, 12.7)
    r.trail(79.5, 82.5, 3)
    r.signpost(80, 'A running jump, then spread your ears')
    r.grass(78.5, 83.5, 1.2)

    // the long glide over the marsh
    r.row(86, 11.2, 98.5, 6.6, 7, 0.3)
    r.ledge(90.6, 7.6, 92.8, 8)
    r.golden(91.7, 9.1)
    r.pool(84.3, 2.65, 99.7, 3.3)
    for (const x of [85.5, 87.2, 89.4, 93.1, 95.6]) r.reed(x, 2.7, 1.6 + (x % 1))
    r.lilypad(88.2, 3.3, 2.2, 2.6)
    r.frog(88.2, 3.9, 86, 96)
    r.row(88.2, 4.6, 94, 4.6, 3)
    r.mushroom(97.8, 0.9, 17)
    r.ledge(98.8, 2.6, 100, 3.9)

    meadow(r, 100.5, 111)
    r.trail(101.5, 105, 3)
    r.tree(109, 3.8, 1.8, 2)
    for (const x of [103.2, 104.4]) r.dandelion(x)
    r.burrow(106.5)
  },
}

// ----------------------------------------------------------------- 3 · woods

const WOODS: RegionSpec = {
  name: 'Whispering Woods',
  blurb: 'Dusk under tall trees. A good hard thump shakes things loose.',
  width: 112, height: 18, need: 32, reward: 'superHop', mood: 2,
  build(r) {
    r.ground(
      0, 3, 20, 3, 20, 4.5, 36, 4.5,
      36, 2.2, 44, 2.2, 44, 4.5, 60, 4.5,
      60, 6.5, 74, 6.5, 74, 3, 90, 3,
      90, 5, 112, 5,
    )
    r.start = [3, 3]
    r.signpost(4.5, 'In the air, press ↓ to THUMP')
    r.tree(6, 4.6, 2, 4, '#4f9a5a')
    r.tree(11, 4.4, 1.9, 4, '#5aa868')
    r.trail(5, 15, 4)
    r.grass(1, 17.5, 1.3)
    r.bush(14.6, 0.9, 3, '#3f8a56')
    // a wall only a thump will shift
    r.crackedBlock(18.6, 3, 20, 14.6)
    r.signpost(16.8, 'Cracked stone breaks if you thump beside it')

    // the walk through the treetops
    r.trail(21.5, 23.5, 2)
    r.mushroom(24, 0.9, 19)
    r.ledge(25.6, 9.6, 28.2, 10)
    r.bridge(28.2, 32, 10, 0.4)
    r.ledge(32, 9.6, 34.6, 10)
    r.row(26.2, 11, 34, 11, 6)
    r.ledge(38.6, 9, 41, 9.4)
    r.golden(39.8, 10.5)
    r.grass(21, 35.5, 1.4)

    // hollow ground
    r.signpost(34.8, 'The ground sounds hollow here…')
    r.crackedBlock(36, 4, 44, 4.5)
    r.row(37.5, 3.2, 42.5, 3.2, 4)
    r.golden(40, 3.3)
    r.row(37.5, 5.6, 42.5, 5.6, 3)

    // a seesaw and something to fling
    r.seesaw(50, 5.4)
    r.pumpkin(52.2, 6.1, 0.55)
    r.row(51.6, 8, 52.8, 10.4, 3)
    r.frog(47, 4.9, 45.5, 48)
    r.tree(56.5, 4.4, 2, 4, '#4f9a5a')
    for (const dx of [-1.6, -0.7, 0.8, 1.5]) r.frond(56.5 + dx, 8.5, 2.4 - Math.abs(dx) * 0.3)
    r.grass(44.5, 59.5, 1.4)
    r.trail(45, 48, 3)

    // the high wood
    r.trail(61.5, 65, 3)
    r.swing(67, 12.6, 3.6, 2.6)
    r.row(66, 10.6, 68, 10.6, 2)
    r.carrot(67, 12.6)
    r.tree(71, 4, 1.9, 4, '#5aa868')
    r.bush(63, 0.9, 3, '#3f8a56')
    r.grass(60.5, 73.5, 1.4)

    // the frog pond
    r.pool(74.2, 3.05, 89.8, 3.95)
    r.lilypad(77.5, 4, 2.3, 3)
    r.lilypad(81, 4, 2.3, 3)
    r.lilypad(84.5, 4, 2.3, 3)
    r.row(77.5, 5.5, 84.5, 5.5, 3)
    r.row(79.2, 7, 82.8, 7, 2, 0.3)
    r.frog(81, 4.5, 77, 85)
    const log = r.log(87.3, 4, 2.6)
    r.moor(log, 87.3, 3.1, 0.5)
    for (const x of [75, 76.1, 86, 89]) r.reed(x, 3.1, 2 + (x % 1) * 0.5)
    r.ledge(88.7, 3, 90, 4.2)

    // the fairy ring
    r.signpost(92, 'A ring of mushrooms. Up you go.')
    r.mushroom(95, 0.85, 17)
    r.mushroom(98.2, 0.85, 19)
    r.ledge(99.6, 10.4, 102, 10.8)
    r.row(94.4, 9, 97, 11, 3)
    r.row(100, 11.8, 101.6, 11.8, 2)
    r.ledge(94.2, 12.6, 96.4, 13)
    r.golden(95.3, 14.1)
    r.tree(105.8, 4.4, 2, 3, '#4f9a5a')
    r.grass(90.5, 111, 1.3)
    r.trail(103.5, 106, 3)
    r.burrow(109.2)
  },
}

// ------------------------------------------------------------------ 4 · hill

const HILL: RegionSpec = {
  name: 'Windy Hilltop',
  blurb: 'Up where the wind lives. Home is just over the top.',
  width: 112, height: 26, need: 34, mood: 3,
  build(r) {
    r.ground(
      0, 3, 14, 3, 14, 7.5, 26, 7.5, 34, 9.6, 40, 9.6,
      40, 3, 52, 3, 52, 11.2, 66, 11.2,
      66, 15.7, 80, 15.7, 92, 12, 112, 12,
    )
    r.start = [3, 3]
    r.signpost(4.5, 'Hold ↓ to crouch, then jump: a SUPER hop')
    r.trail(6, 12, 4)
    meadow(r, 1, 13.5, ['#ffd34f', '#ff9f6b', '#ffffff'])
    r.row(13, 5, 14.6, 9.2, 3)
    r.tree(19, 3.8, 1.8, 3, '#9bcf5a')
    r.trail(16, 25, 5)
    r.grass(14.5, 25.5, 1.2)
    r.row(27, 8.6, 33, 10.6, 4)
    r.bush(36.4, 0.9, 3)
    r.signpost(37.6, 'Spread your ears in the updraft')

    // the chasm, and the wind that comes up it
    r.wind(40.2, 3, 51.8, 24, 0, 46)
    r.row(42, 12, 50, 13.6, 5, 0.6)
    r.row(46, 15.5, 46, 19.5, 3)
    r.golden(46, 21.6)
    r.trail(42, 50, 4)
    for (const x of [43, 45.2, 47.5, 49.4]) r.dandelion(x)

    // the shoulder of the hill
    r.trail(53.5, 58, 4)
    meadow(r, 52.5, 65.5, ['#ffd34f', '#ff9f6b', '#ffffff'])
    r.tree(60, 3.6, 1.8, 3, '#9bcf5a')
    r.hay(56.5, 11.95)
    r.mushroom(63.6, 0.9, 17)
    r.row(64.5, 14, 66.8, 17.9, 3)
    r.ledge(60, 18.4, 62.6, 18.8)
    r.golden(61.3, 19.9)
    r.signpost(58, 'One big hop from the top')

    // the top
    r.trail(67.5, 78, 6)
    r.grass(66.5, 79.5, 1.2)
    for (const x of [70, 71.6, 73.4, 75.1]) r.dandelion(x)
    r.seesaw(76.5, 5)
    r.pumpkin(74.6, 17.3, 0.5)
    r.wind(81, 12, 87, 25, 0, 42)
    r.row(84, 17.5, 84, 21.5, 3)
    r.golden(84, 23.4)
    r.row(81, 16.6, 91, 13.4, 5, 0.25)

    // home
    r.signpost(93.5, 'Home.')
    meadow(r, 92.5, 111, ['#ff8fb3', '#ffd34f', '#b79cff', '#ffffff'])
    r.tree(98, 4.2, 2, 3, '#9bcf5a')
    r.trail(94.5, 100, 4)
    r.kit(104.5, 12.6, 102.5, 109)
    r.kit(106.2, 12.6, 102.5, 109)
    r.kit(108, 12.6, 102.5, 109)
    r.bush(110, 1, 3)
    r.burrow(103)
  },
}

export const REGIONS: RegionSpec[] = [MEADOW, RIVER, WOODS, HILL]

/** What there is to discover, anywhere. */
export const DISCOVERIES: Record<string, string> = {
  tree: 'Shook an apple loose',
  bush: 'Found the berries',
  flower: 'Stopped to smell a flower',
  wish: 'Made a wish',
  mushroom: 'Bounced on a mushroom',
  frog: 'Played leapfrog',
  swim: 'Went for a swim',
  pad: 'Stood on a lily pad',
  log: 'Rode a log',
  turtle: 'Took the turtle ferry',
  plank: 'Crossed a wobbly plank',
  hay: 'Climbed a hay bale',
  canopy: 'Walked on a treetop',
  glide: 'Glided on your ears',
  smash: 'Broke cracked stone',
  home: 'Came home',
}
