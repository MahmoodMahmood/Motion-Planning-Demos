// Dubins paths: the shortest route between two headings for something that cannot turn tighter
// than a given radius. Every solution is one of six words built from left, right and straight.
import { wrap2Pi } from '../sim/aircraft.js'

export const WORDS = ['LSL', 'RSR', 'LSR', 'RSL', 'RLR', 'LRL']

/** All feasible Dubins words between poses {n, e, psi}, shortest first. */
export function dubinsAll(a, b, radius) {
  const dn = b.n - a.n, de = b.e - a.e
  const d = Math.hypot(dn, de) / radius
  const th = Math.atan2(de, dn)
  const al = wrap2Pi(a.psi - th), be = wrap2Pi(b.psi - th)
  const sa = Math.sin(al), sb = Math.sin(be), ca = Math.cos(al), cb = Math.cos(be), cab = Math.cos(al - be)
  const out = []
  // Compass headings grow clockwise, so a right turn here is the "left" of the textbook formulas.
  const add = (word, t, p, q) => {
    if (![t, p, q].every(Number.isFinite)) return
    t = wrap2Pi(t); q = wrap2Pi(q)
    if (2 * Math.PI - t < 1e-9) t = 0
    if (2 * Math.PI - q < 1e-9) q = 0
    out.push({ word, t, p, q, radius, start: a, length: (t + p + q) * radius })
  }
  let p2 = 2 + d * d - 2 * cab + 2 * d * (sa - sb)
  if (p2 >= 0) { const m = Math.atan2(cb - ca, d + sa - sb); add('RSR', -al + m, Math.sqrt(p2), be - m) }
  p2 = 2 + d * d - 2 * cab + 2 * d * (sb - sa)
  if (p2 >= 0) { const m = Math.atan2(ca - cb, d - sa + sb); add('LSL', al - m, Math.sqrt(p2), -be + m) }
  p2 = -2 + d * d + 2 * cab + 2 * d * (sa + sb)
  if (p2 >= 0) { const p = Math.sqrt(p2), m = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p); add('RSL', -al + m, p, -be + m) }
  p2 = -2 + d * d + 2 * cab - 2 * d * (sa + sb)
  if (p2 >= 0) { const p = Math.sqrt(p2), m = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p); add('LSR', al - m, p, be - m) }
  let c = (6 - d * d + 2 * cab + 2 * d * (sa - sb)) / 8
  if (Math.abs(c) <= 1) { const p = wrap2Pi(2 * Math.PI - Math.acos(c)), t = wrap2Pi(al - Math.atan2(ca - cb, d - sa + sb) + p / 2); add('LRL', t, p, al - be - t + p) }
  c = (6 - d * d + 2 * cab + 2 * d * (sb - sa)) / 8
  if (Math.abs(c) <= 1) { const p = wrap2Pi(2 * Math.PI - Math.acos(c)), t = wrap2Pi(-al + Math.atan2(-ca + cb, d + sa - sb) + p / 2); add('RLR', t, p, be - al - t + p) }
  return out.sort((x, y) => x.length - y.length)
}

export const dubins = (a, b, radius) => dubinsAll(a, b, radius)[0]

const advance = (pose, letter, u, r) => {
  // u is normalised arc length: radians on a turn, radii on a straight
  if (letter === 'S') return { n: pose.n + u * r * Math.cos(pose.psi), e: pose.e + u * r * Math.sin(pose.psi), psi: pose.psi }
  const k = letter === 'R' ? 1 : -1, psi = pose.psi + k * u
  return {
    n: pose.n + k * r * (Math.sin(psi) - Math.sin(pose.psi)),
    e: pose.e - k * r * (Math.cos(psi) - Math.cos(pose.psi)),
    psi,
  }
}

/** Sample a Dubins solution into points {n, e, psi, kappa}. */
export function sampleDubins(sol, spacing = 40) {
  const pts = [], step = spacing / sol.radius
  let pose = { n: sol.start.n, e: sol.start.e, psi: sol.start.psi }
  const legs = [[sol.word[0], sol.t], [sol.word[1], sol.p], [sol.word[2], sol.q]]
  for (const [letter, len] of legs) {
    const kappa = letter === 'S' ? 0 : (letter === 'R' ? 1 : -1) / sol.radius
    for (let u = 0; u < len; u += step) pts.push({ ...advance(pose, letter, u, sol.radius), kappa })
    pose = advance(pose, letter, len, sol.radius)
  }
  pts.push({ ...pose, kappa: 0 })
  return pts
}
