/**
 * Uniform spatial hash over triangle AABBs.
 *
 * Whole-body SAT is invalid here: a convex rest shape deforms into a concave
 * current shape. The triangles from the fixed rest triangulation are always convex
 * however far the body bends, so the broad phase works on triangles, not bodies.
 */
export class BroadPhase {
  cellSize: number
  private table = new Map<number, number[]>()
  private seen = new Set<number>()
  private oversized: number[] = []

  /**
   * Cells a single item may occupy before it is treated as oversized. A hash grid
   * is sized for the common case; one stretched triangle (a body being torn apart
   * by a bad parameter combination, say) must not be able to insert millions of
   * cells and exhaust memory.
   */
  private static readonly MAX_CELLS_PER_ITEM = 256

  /** flat candidate pairs: [i0, j0, i1, j1, ...] as indices into the triangle list */
  readonly pairs: number[] = []

  constructor(cellSize = 1) {
    this.cellSize = cellSize
  }

  private static key(cx: number, cy: number): number {
    // Cantor-ish mix over a signed range; collisions are harmless (extra candidates).
    return (cx * 73856093) ^ (cy * 19349663)
  }

  /**
   * @param count number of triangles
   * @param aabb flat [minX, minY, maxX, maxY] per triangle
   * @param accept filter for a candidate pair — used to reject same-body neighbours
   *               and bodies whose AABBs do not overlap
   */
  build(count: number, aabb: Float64Array, accept: (i: number, j: number) => boolean): void {
    this.table.clear()
    this.seen.clear()
    this.oversized.length = 0
    this.pairs.length = 0
    const inv = 1 / this.cellSize

    const overlaps = (i: number, j: number): boolean =>
      !(aabb[i * 4] > aabb[j * 4 + 2] || aabb[j * 4] > aabb[i * 4 + 2] ||
        aabb[i * 4 + 1] > aabb[j * 4 + 3] || aabb[j * 4 + 1] > aabb[i * 4 + 3])

    const consider = (j: number, i: number): void => {
      if (!overlaps(i, j)) return
      const pairKey = j * count + i
      if (this.seen.has(pairKey)) return
      this.seen.add(pairKey)
      if (accept(j, i)) this.pairs.push(j, i)
    }

    for (let i = 0; i < count; i++) {
      // A non-finite AABB means the body already diverged; skip rather than hash NaN.
      if (!Number.isFinite(aabb[i * 4]) || !Number.isFinite(aabb[i * 4 + 3])) continue

      const x0 = Math.floor(aabb[i * 4] * inv)
      const y0 = Math.floor(aabb[i * 4 + 1] * inv)
      const x1 = Math.floor(aabb[i * 4 + 2] * inv)
      const y1 = Math.floor(aabb[i * 4 + 3] * inv)

      if ((x1 - x0 + 1) * (y1 - y0 + 1) > BroadPhase.MAX_CELLS_PER_ITEM) {
        // Too big to hash. Pair it against everything by AABB instead — correct,
        // and O(n) only for the rare item that got there.
        for (let j = 0; j < i; j++) consider(j, i)
        this.oversized.push(i)
        continue
      }

      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = BroadPhase.key(cx, cy)
          let bucket = this.table.get(k)
          if (bucket === undefined) {
            bucket = []
            this.table.set(k, bucket)
          }
          for (let b = 0; b < bucket.length; b++) consider(bucket[b], i)
          bucket.push(i)
        }
      }

      // Oversized items are not in any bucket, so pair them explicitly.
      for (let o = 0; o < this.oversized.length; o++) consider(this.oversized[o], i)
    }
  }
}
