// The practice area: a 48 x 32 km relief map with two airports, a ridge and two ways past it.
import { DEG, lerp, clamp } from './aircraft.js'

export const WORLD = { e0: -24000, e1: 24000, n0: -16000, n1: 16000 }

export const AIRPORTS = {
  kestrel: { id: 'kestrel', name: 'Kestrel Field', e: -17500, n: -3000, elev: 180, heading: 78 * DEG, length: 1300, width: 28, surface: 'paved' },
  loon: { id: 'loon', name: 'Loon Bay', e: 16200, n: 4600, elev: 330, heading: 155 * DEG, length: 1200, width: 28, surface: 'paved' },
  alder: { id: 'alder', name: 'Alder Strip', e: 1900, n: -9800, elev: 300, heading: 95 * DEG, length: 1000, width: 24, surface: 'gravel' },
}

/** A point `along` metres down the runway from the landing threshold and `right` metres off it. */
export function runwayPoint(ap, along, right = 0, reverse = false) {
  const psi = ap.heading + (reverse ? Math.PI : 0)
  const x = along - ap.length / 2
  return {
    n: ap.n + x * Math.cos(psi) - right * Math.sin(psi),
    e: ap.e + x * Math.sin(psi) + right * Math.cos(psi),
    h: ap.elev, psi,
  }
}

export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export function gaussian(random) {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
}

const hash = (x, y) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const smooth = (t) => t * t * t * (t * (t * 6 - 15) + 10)
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), u = smooth(x - xi), v = smooth(y - yi)
  return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), u), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v) * 2 - 1
}
function fbm(x, y, octaves) {
  let a = 0.5, s = 0
  for (let i = 0; i < octaves; i++) { s += a * noise(x, y); x = x * 2.03 + 17.1; y = y * 2.03 - 9.7; a *= 0.5 }
  return s
}
function ridged(x, y, octaves) {
  let a = 0.5, s = 0
  for (let i = 0; i < octaves; i++) { s += a * (1 - Math.abs(noise(x, y)) * 2); x = x * 2.1 + 5.3; y = y * 2.1 + 11.9; a *= 0.5 }
  return s
}

const LAKE = { e: 20600, n: 6200, re: 2500, rn: 4600, level: 316 }
export const NORTH_PASS = { n: 6600, e: 2700 }

function elevation(e, n) {
  const valley = lerp(170, 325, smoothstep(-17000, 15000, e))
  // The ridge runs north to south; the pass and the southern gap are notches in its crest line.
  const spine = 1900 + 1500 * Math.sin(n / 5200) + 500 * fbm(n / 2500, 3.3, 2)
  const width = 3900 + 500 * noise(n / 4200, 8.8)
  const across = (e - spine) / width
  const crest = 2150 + 330 * ridged(e / 3400, n / 3400, 4)
    - 1660 * Math.exp(-(((n - NORTH_PASS.n) / 2500) ** 4))
    - 1960 * Math.exp(-(((n + 9900) / 2500) ** 2))
  const ridge = Math.max(0, crest - valley) * Math.exp(-across * across * 1.5) * (1 + 0.16 * fbm(e / 1300, n / 1300, 4))
  // Foothills and the ranges that frame the map
  const frame = smoothstep(11500, 16000, n) * 1050 + smoothstep(-13200, -16000, n) * 900
  const hills = (130 + 260 * Math.exp(-across * across * 0.35)) * (0.55 + fbm(e / 3100, n / 3100, 5))
  return valley + ridge + hills * 0.9 + frame * (0.75 + 0.7 * ridged(e / 2900, n / 2900, 4))
}

function shaped(e, n) {
  let h = elevation(e, n)
  // Grade each airfield flat, with clear ground under its approaches
  for (const ap of Object.values(AIRPORTS)) {
    const dn = n - ap.n, de = e - ap.e
    const along = dn * Math.cos(ap.heading) + de * Math.sin(ap.heading)
    const right = -dn * Math.sin(ap.heading) + de * Math.cos(ap.heading)
    const dx = Math.max(0, Math.abs(along) - ap.length / 2 - 260), dy = Math.max(0, Math.abs(right) - 260)
    const corridor = 1 - smoothstep(0, 5200, dx) * 0.9
    const side = 1 - smoothstep(0, 1500 + 0.12 * dx, dy)
    const flat = 1 - smoothstep(0, 900, Math.hypot(dx, dy))
    const capped = Math.min(h, ap.elev + dx * 0.018 + dy * 0.05 + 6 * noise(e / 700, n / 700) * (1 - flat))
    h = lerp(h, capped, side * corridor)
    h = lerp(h, ap.elev, flat)
  }
  const lake = Math.hypot((e - LAKE.e) / LAKE.re, (n - LAKE.n) / LAKE.rn) + 0.16 * fbm(e / 1500, n / 1500, 3)
  if (lake < 1.35) h = lerp(Math.min(h, LAKE.level - 12), h, smoothstep(0.92, 1.35, lake))
  return h
}

export class Terrain {
  constructor(cell = 100) {
    this.cell = cell
    this.nx = Math.round((WORLD.e1 - WORLD.e0) / cell) + 1
    this.ny = Math.round((WORLD.n1 - WORLD.n0) / cell) + 1
    this.data = new Float32Array(this.nx * this.ny)
    for (let j = 0; j < this.ny; j++) {
      for (let i = 0; i < this.nx; i++) this.data[j * this.nx + i] = shaped(WORLD.e0 + i * cell, WORLD.n0 + j * cell)
    }
    this.lakeLevel = LAKE.level
  }

  /** Elevation at a point, matching the drawn surface. */
  height(n, e) {
    const x = clamp((e - WORLD.e0) / this.cell, 0, this.nx - 1.001), y = clamp((n - WORLD.n0) / this.cell, 0, this.ny - 1.001)
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, k = j * this.nx + i, d = this.data
    const h = (d[k] * (1 - u) + d[k + 1] * u) * (1 - v) + (d[k + this.nx] * (1 - u) + d[k + this.nx + 1] * u) * v
    return Math.max(h, this.isLake(n, e) ? this.lakeLevel : -1e9)
  }

  isLake(n, e) {
    return Math.hypot((e - LAKE.e) / LAKE.re, (n - LAKE.n) / LAKE.rn) < 1.3
  }
}

/** Steady wind with a surface layer, plus optional first-order (Dryden-style) turbulence. */
export class Wind {
  constructor({ from = 0, speed = 0, gust = 0, seed = 7 } = {}) {
    this.set(from, speed, gust)
    this.random = rng(seed)
    this.g = [0, 0, 0]
    this.out = [0, 0, 0]
  }

  /** `from` is the direction the wind blows from (rad), speed and gust in m/s. */
  set(from, speed, gust = this.gust) {
    this.from = from; this.speed = speed; this.gust = gust
    this.north = -speed * Math.cos(from); this.east = -speed * Math.sin(from)
  }

  update(agl, tas, dt) {
    const layer = 0.72 + 0.28 * clamp(agl / 200, 0, 1)
    if (this.gust > 0) {
      const length = clamp(agl, 40, 300) * 1.2
      const a = Math.min(1, dt * Math.max(tas, 20) / length), b = Math.sqrt(2 * a)
      for (let i = 0; i < 3; i++) this.g[i] += -a * this.g[i] + b * this.gust * (i === 2 ? 0.5 : 0.8) * gaussian(this.random)
    } else this.g[0] = this.g[1] = this.g[2] = 0
    const fade = clamp(agl / 15, 0.25, 1)
    this.out[0] = this.north * layer + this.g[0] * fade
    this.out[1] = this.east * layer + this.g[1] * fade
    this.out[2] = this.g[2] * clamp(agl / 40, 0, 1)
    return this.out
  }
}
