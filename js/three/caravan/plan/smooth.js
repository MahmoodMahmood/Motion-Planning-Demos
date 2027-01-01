// Turning a jagged search result into something an airplane can fly.
import { wrapPi } from '../sim/aircraft.js'
import { dubins, sampleDubins } from './dubins.js'
import { makePath, sample } from './path.js'

/** String-pulling: jump to the farthest waypoint in line of sight. */
export function shortcut(points, segmentFree) {
  const out = [points[0]]
  let i = 0
  while (i < points.length - 1) {
    let j = points.length - 1
    while (j > i + 1 && !segmentFree(points[i], points[j])) j--
    out.push(points[j]); i = j
  }
  return out
}

/** Fly-by turns: replace each corner with an arc of the given radius (smaller if the legs are short). */
export function filletTurns(points, radius, spacing = 40) {
  if (points.length < 3) return points.map((p) => ({ ...p }))
  const out = [{ ...points[0] }]
  const legs = points.slice(1).map((p, i) => Math.hypot(p.n - points[i].n, p.e - points[i].e))
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1]
    const p1 = Math.atan2(b.e - a.e, b.n - a.n), p2 = Math.atan2(c.e - b.e, c.n - b.n)
    const turn = wrapPi(p2 - p1)
    if (Math.abs(turn) < 0.01) { out.push({ ...b }); continue }
    const room = Math.min(legs[i - 1] * (i === 1 ? 1 : 0.5), legs[i] * (i === points.length - 2 ? 1 : 0.5)) * 0.98
    const lead = Math.min(radius * Math.tan(Math.abs(turn) / 2), room)
    const r = lead / Math.tan(Math.abs(turn) / 2), side = Math.sign(turn)
    const start = { n: b.n - lead * Math.cos(p1), e: b.e - lead * Math.sin(p1) }
    const centre = { n: start.n - side * r * Math.sin(p1), e: start.e + side * r * Math.cos(p1) }
    const k = Math.max(2, Math.ceil(r * Math.abs(turn) / spacing))
    for (let j = 0; j <= k; j++) {
      const psi = p1 + turn * j / k
      out.push({ n: centre.n + side * r * Math.sin(psi), e: centre.e - side * r * Math.cos(psi), radius: r })
    }
  }
  out.push({ ...points[points.length - 1] })
  return out
}

/**
 * Trajectory optimisation in the spirit of CHOMP and elastic bands: every point is pulled towards
 * the midpoint of its neighbours (short, smooth) and pushed out of obstacles, over and over.
 */
export function* elasticBand(points, { free, clearance }, { iterations = 260, spacing = 300, stiffness = 0.42, wanted = 900 } = {}) {
  const dense = makePath(points, spacing), band = []
  for (let i = 0; i < dense.count; i++) band.push({ n: dense.n[i], e: dense.e[i] })
  for (let it = 0; it < iterations; it++) {
    let moved = 0
    for (let i = 1; i < band.length - 1; i++) {
      const p = band[i], a = band[i - 1], b = band[i + 1]
      const a2 = band[Math.max(0, i - 2)], b2 = band[Math.min(band.length - 1, i + 2)]
      // First difference shortens the band, second difference straightens it
      let dn = stiffness * ((a.n + b.n) / 2 - p.n) + 0.12 * (4 * (a.n + b.n) - a2.n - b2.n - 6 * p.n) / 6
      let de = stiffness * ((a.e + b.e) / 2 - p.e) + 0.12 * (4 * (a.e + b.e) - a2.e - b2.e - 6 * p.e) / 6
      const c = clearance(p.n, p.e)
      if (c < wanted) {
        // Move up the clearance gradient, sampled around the point
        let gn = 0, ge = 0
        for (let k = 0; k < 8; k++) {
          const t = k * Math.PI / 4, v = clearance(p.n + 400 * Math.cos(t), p.e + 400 * Math.sin(t))
          gn += v * Math.cos(t); ge += v * Math.sin(t)
        }
        const m = Math.hypot(gn, ge)
        if (m > 1) { const push = 60 * (1 - c / wanted); dn += push * gn / m; de += push * ge / m }
      }
      const q = { n: p.n + dn, e: p.e + de }
      if (free(q.n, q.e) || !free(p.n, p.e)) { band[i] = q; moved += Math.hypot(dn, de) }
    }
    yield { band, iteration: it + 1, moved: moved / band.length }
    if (moved / band.length < 0.35) break
  }
  return band
}

/** Uniform cubic B-spline: turns evenly spaced control points into a curve with continuous curvature. */
export function spline(points, per = 10) {
  const n = points.length, at = (i) => points[Math.max(0, Math.min(n - 1, i))], out = []
  if (n < 3) return points.map((p) => ({ ...p }))
  for (let i = -1; i < n - 1; i++) for (let j = 0; j < per; j++) {
    const u = j / per, w = [(1 - u) ** 3 / 6, (3 * u ** 3 - 6 * u ** 2 + 4) / 6, (-3 * u ** 3 + 3 * u ** 2 + 3 * u + 1) / 6, u ** 3 / 6]
    let north = 0, east = 0
    for (let k = 0; k < 4; k++) { north += w[k] * at(i - 1 + k).n; east += w[k] * at(i - 1 + k).e }
    out.push({ n: north, e: east })
  }
  return [{ n: points[0].n, e: points[0].e }, ...out, { n: points[n - 1].n, e: points[n - 1].e }]
}

/** Shorten a flyable path by replacing stretches of it with single Dubins curves where they fit. */
export function dubinsShortcut(points, radius, valid, { rounds = 90, random = Math.random } = {}) {
  let path = makePath(points, 60)
  for (let k = 0; k < rounds; k++) {
    let a = random() * path.length, b = random() * path.length
    if (a > b) [a, b] = [b, a]
    if (k < 6) { a = path.length * k / 12; b = path.length * (1 - k / 12) }
    if (b - a < radius) continue
    const p = sample(path, a), q = sample(path, b), sol = dubins(p, q, radius)
    if (!sol || sol.length > (b - a) - 5) continue
    const mid = sampleDubins(sol, 60)
    if (!mid.every((m) => valid(m.n, m.e, Infinity, Infinity))) continue // cheap test first
    const joined = []
    for (let i = 0; i < path.count && i * path.ds < a; i++) joined.push({ n: path.n[i], e: path.e[i] })
    joined.push(...mid)
    for (let i = Math.ceil(b / path.ds); i < path.count; i++) if (i * path.ds > b) joined.push({ n: path.n[i], e: path.e[i] })
    // A shorter path leaves less distance to climb in, everywhere downstream. Check all of it again.
    const next = makePath(joined, 60)
    let ok = true
    for (let i = 0; i < next.count && ok; i++) ok = valid(next.n[i], next.e[i], i * next.ds, next.length - i * next.ds)
    if (ok) path = next
  }
  const out = []
  for (let i = 0; i < path.count; i++) out.push({ n: path.n[i], e: path.e[i] })
  return out
}
