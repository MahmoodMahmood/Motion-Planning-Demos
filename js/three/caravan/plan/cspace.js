// Configuration space: grow every obstacle by the clearance the airplane needs, then plan for a point.
import { WORLD } from '../sim/world.js'
import { clamp } from '../sim/aircraft.js'

export class CSpace {
  constructor(terrain, { lateral = 600, vertical = 300, cell = 200 } = {}) {
    this.terrain = terrain
    this.cell = cell
    this.nx = Math.round((WORLD.e1 - WORLD.e0) / cell) + 1
    this.ny = Math.round((WORLD.n1 - WORLD.n0) / cell) + 1
    this.raw = new Float32Array(this.nx * this.ny)
    this.floor = new Float32Array(this.nx * this.ny)
    this.storms = []
    const k = Math.round(cell / terrain.cell)
    for (let j = 0; j < this.ny; j++) {
      for (let i = 0; i < this.nx; i++) {
        // Highest terrain sample inside the cell, so a peak cannot hide between grid points
        let m = -Infinity
        for (let b = -k; b <= k; b++) for (let a = -k; a <= k; a++) {
          const x = clamp(i * k + a, 0, terrain.nx - 1), y = clamp(j * k + b, 0, terrain.ny - 1)
          m = Math.max(m, terrain.data[y * terrain.nx + x])
        }
        this.raw[j * this.nx + i] = m
      }
    }
    this.inflate(lateral, vertical)
  }

  /** Dilate the terrain sideways by `lateral` and lift it by `vertical`. */
  inflate(lateral, vertical) {
    this.lateral = lateral; this.vertical = vertical
    const r = Math.ceil(lateral / this.cell), disc = []
    for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) {
      if (Math.hypot(a, b) * this.cell <= lateral + 1) disc.push([a, b])
    }
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      let m = -Infinity
      for (const [a, b] of disc) {
        const x = i + a, y = j + b
        if (x < 0 || y < 0 || x >= this.nx || y >= this.ny) continue
        const v = this.raw[y * this.nx + x]
        if (v > m) m = v
      }
      this.floor[j * this.nx + i] = m + vertical
    }
  }

  /** Lowest altitude the airplane's reference point may use here. */
  minAltitude(n, e) {
    const i = clamp(Math.round((e - WORLD.e0) / this.cell), 0, this.nx - 1)
    const j = clamp(Math.round((n - WORLD.n0) / this.cell), 0, this.ny - 1)
    return this.floor[j * this.nx + i]
  }

  /**
   * Same floor, but for a flight that has flown `s` metres since departure with `r` to go. Close to
   * an airport the required clearance grows with distance, as it does in published departure and
   * approach procedures; an airplane that has just taken off cannot be 300 m above anything.
   * `margin` is the clearance at the start: 45 m on a runway, whatever it really is in the air.
   */
  procedureFloor(n, e, s, r, margin = 45) {
    const need = Math.min(this.vertical, margin + 0.036 * s, 60 + 0.04 * r)
    return this.minAltitude(n, e) - this.vertical + need
  }

  /** Clearance an airplane has now, as the starting margin for a replan in the air. */
  marginAt(n, e, h) { return clamp(h - (this.minAltitude(n, e) - this.vertical) - 25, 0, this.vertical) }

  inBounds(n, e, margin = 400) {
    return e > WORLD.e0 + margin && e < WORLD.e1 - margin && n > WORLD.n0 + margin && n < WORLD.n1 - margin
  }

  inStorm(n, e, extra = 0) {
    for (const s of this.storms) if (Math.hypot(n - s.n, e - s.e) < s.radius + this.lateral + extra) return s
    return null
  }

  free(n, e, h) {
    return this.inBounds(n, e) && this.minAltitude(n, e) <= h && !this.inStorm(n, e)
  }

  segmentFree(a, b, h, spacing = this.cell * 0.6) {
    const L = Math.hypot(b.n - a.n, b.e - a.e), k = Math.max(1, Math.ceil(L / spacing))
    for (let i = 0; i <= k; i++) {
      const u = i / k
      if (!this.free(a.n + (b.n - a.n) * u, a.e + (b.e - a.e) * u, h)) return false
    }
    return true
  }

  /** Rough distance (m) to the nearest blocked cell at altitude h, up to `limit`. */
  clearance(n, e, h, limit = 2400) {
    if (!this.free(n, e, h)) return 0
    for (let r = this.cell; r < limit; r += this.cell) {
      const k = Math.max(8, Math.ceil(r / 300))
      for (let i = 0; i < k; i++) {
        const t = i / k * 2 * Math.PI
        if (!this.free(n + r * Math.cos(t), e + r * Math.sin(t), h)) return r
      }
    }
    return limit
  }

  /** Is b reachable from a at a fixed altitude? Flood fill on the grid. */
  connected(a, b, h) {
    const { nx, ny } = this, seen = new Uint8Array(nx * ny)
    const id = (p) => clamp(Math.round((p.n - WORLD.n0) / this.cell), 0, ny - 1) * nx + clamp(Math.round((p.e - WORLD.e0) / this.cell), 0, nx - 1)
    const goal = id(b), stack = [id(a)]
    seen[stack[0]] = 1
    while (stack.length) {
      const k = stack.pop()
      if (k === goal) return true
      const i = k % nx, j = (k - i) / nx
      for (const [x, y] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
        if (x < 0 || y < 0 || x >= nx || y >= ny) continue
        const q = y * nx + x
        if (seen[q]) continue
        seen[q] = 1
        if (q === goal || this.free(WORLD.n0 + y * this.cell, WORLD.e0 + x * this.cell, h)) stack.push(q)
      }
    }
    return false
  }
}
