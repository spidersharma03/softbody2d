/**
 * A uniform grid over a run of boxes, to answer "which of these boxes touch
 * this one" without looking at all of them.
 *
 * It is only a shortcut: `query` applies the very same overlap test a plain
 * loop over the boxes would, and returns the ids in ascending order, so a
 * search that uses it finds exactly what the loop finds, in the same order.
 */
export class BoxGrid {
  /** the search this grid was last built for (kept by the owner) */
  builtFor = -1
  ok = false
  /** ids found by the last `query`, ascending */
  out = new Int32Array(64)

  private boxes: Float64Array = this.out as unknown as Float64Array
  private first = 0
  private ox = 0
  private oy = 0
  private inv = 0
  private nx = 0
  private ny = 0
  private minX = 0
  private minY = 0
  private maxX = 0
  private maxY = 0
  private start = new Int32Array(1)
  private items = new Int32Array(0)
  private stamp = new Int32Array(0)
  private tick = 0

  /** Index boxes `first` to `end` (exclusive) of `boxes`, four numbers each: minX, minY, maxX, maxY. */
  build(boxes: Float64Array, first: number, end: number): boolean {
    this.ok = false
    const count = end - first
    if (count <= 0) return false
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, w = 0, h = 0
    for (let e = first; e < end; e++) {
      const x0 = boxes[e * 4], y0 = boxes[e * 4 + 1], x1 = boxes[e * 4 + 2], y1 = boxes[e * 4 + 3]
      if (x0 < minX) minX = x0
      if (y0 < minY) minY = y0
      if (x1 > maxX) maxX = x1
      if (y1 > maxY) maxY = y1
      w += x1 - x0; h += y1 - y0
    }
    const W = maxX - minX, H = maxY - minY
    if (!(W >= 0 && H >= 0 && W < Infinity && H < Infinity)) return false
    this.boxes = boxes
    this.first = first
    this.minX = minX; this.minY = minY; this.maxX = maxX; this.maxY = maxY
    this.ox = minX; this.oy = minY

    // Cells about the size of a typical box, but never so many that walking the
    // cells costs more than walking the boxes, and never so small that long
    // boxes are filed under a great many of them.
    let cell = Math.max(w / count, h / count, (W + H) * 1e-6, 1e-9)
    let nx = 1, ny = 1, total = 0
    for (let attempt = 0; ; attempt++) {
      nx = Math.floor(W / cell) + 1
      ny = Math.floor(H / cell) + 1
      if (nx * ny > 4 * count + 16) { cell *= 1.5; continue }
      this.inv = 1 / cell
      this.nx = nx; this.ny = ny
      if (this.start.length < nx * ny + 1) this.start = new Int32Array(nx * ny + 1)
      const start = this.start
      start.fill(0, 0, nx * ny + 1)
      total = 0
      for (let e = first; e < end; e++) {
        const cx0 = this.cx(boxes[e * 4]), cx1 = this.cx(boxes[e * 4 + 2])
        const cy0 = this.cy(boxes[e * 4 + 1]), cy1 = this.cy(boxes[e * 4 + 3])
        for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) start[cy * nx + cx + 1]++
        total += (cx1 - cx0 + 1) * (cy1 - cy0 + 1)
      }
      if (total <= 12 * count || attempt >= 6 || nx * ny === 1) break
      cell *= 2
    }

    const start = this.start
    for (let c = 0; c < nx * ny; c++) start[c + 1] += start[c]
    if (this.items.length < total) this.items = new Int32Array(total * 2)
    const items = this.items
    // File each box, moving each cell's start forward as it fills; ascending within a cell.
    for (let e = first; e < end; e++) {
      const cx0 = this.cx(boxes[e * 4]), cx1 = this.cx(boxes[e * 4 + 2])
      const cy0 = this.cy(boxes[e * 4 + 1]), cy1 = this.cy(boxes[e * 4 + 3])
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) items[start[cy * nx + cx]++] = e
    }
    // every start now sits where the next cell's began: shift them back
    for (let c = nx * ny; c > 0; c--) start[c] = start[c - 1]
    start[0] = 0

    if (this.stamp.length < count) this.stamp = new Int32Array(count * 2)
    if (this.out.length < count) this.out = new Int32Array(count * 2)
    this.ok = true
    return true
  }

  // Monotone in x, and anything out of range (or not a number) lands in an end
  // cell: two boxes that share a point always share a cell.
  private cx(x: number): number {
    const v = (x - this.ox) * this.inv
    return v > 0 ? (v < this.nx ? v | 0 : this.nx - 1) : 0
  }

  private cy(y: number): number {
    const v = (y - this.oy) * this.inv
    return v > 0 ? (v < this.ny ? v | 0 : this.ny - 1) : 0
  }

  /** Fill `out` with the ids of the boxes that touch the given one, ascending; returns how many. */
  query(lox: number, loy: number, hix: number, hiy: number): number {
    if (hix < this.minX || lox > this.maxX || hiy < this.minY || loy > this.maxY) return 0
    const boxes = this.boxes, items = this.items, start = this.start, out = this.out, nx = this.nx
    const cx0 = this.cx(lox), cx1 = this.cx(hix), cy0 = this.cy(loy), cy1 = this.cy(hiy)
    let n = 0
    if (cx0 === cx1 && cy0 === cy1) {
      const c = cy0 * nx + cx0
      for (let k = start[c], end = start[c + 1]; k < end; k++) {
        const e = items[k]
        if (hix < boxes[e * 4] || lox > boxes[e * 4 + 2] || hiy < boxes[e * 4 + 1] || loy > boxes[e * 4 + 3]) continue
        out[n++] = e
      }
      return n
    }
    if (++this.tick > 0x3fffffff) { this.stamp.fill(0); this.tick = 1 }
    const tick = this.tick, stamp = this.stamp, first = this.first
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * nx + cx
        for (let k = start[c], end = start[c + 1]; k < end; k++) {
          const e = items[k]
          if (stamp[e - first] === tick) continue
          stamp[e - first] = tick
          if (hix < boxes[e * 4] || lox > boxes[e * 4 + 2] || hiy < boxes[e * 4 + 1] || loy > boxes[e * 4 + 3]) continue
          out[n++] = e
        }
      }
    }
    if (n > 24) out.subarray(0, n).sort()
    else {
      for (let i = 1; i < n; i++) {
        const v = out[i]
        let j = i - 1
        while (j >= 0 && out[j] > v) { out[j + 1] = out[j]; j-- }
        out[j + 1] = v
      }
    }
    return n
  }
}
