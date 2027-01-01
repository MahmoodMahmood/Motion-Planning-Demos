// A path is a dense, arc-length-parameterised polyline: position, heading and curvature by distance.
import { wrapPi, clamp } from '../sim/aircraft.js'

/** Build a path from points {n, e, h?}. Heading and curvature are measured from the geometry. */
export function makePath(points, spacing = 25) {
  const src = points.filter((p, i) => i === 0 || Math.hypot(p.n - points[i - 1].n, p.e - points[i - 1].e) > 1e-3)
  const cum = [0]
  for (let i = 1; i < src.length; i++) cum.push(cum[i - 1] + Math.hypot(src[i].n - src[i - 1].n, src[i].e - src[i - 1].e))
  const length = cum[cum.length - 1]
  const count = Math.max(2, Math.ceil(length / spacing) + 1)
  const ds = length / (count - 1)
  const path = {
    count, ds, length,
    n: new Float64Array(count), e: new Float64Array(count), h: new Float64Array(count),
    psi: new Float64Array(count), kappa: new Float64Array(count),
  }
  let j = 0
  for (let i = 0; i < count; i++) {
    const s = Math.min(length, i * ds)
    while (j < cum.length - 2 && cum[j + 1] < s) j++
    const u = clamp((s - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]), 0, 1), a = src[j], b = src[j + 1]
    path.n[i] = a.n + (b.n - a.n) * u
    path.e[i] = a.e + (b.e - a.e) * u
    path.h[i] = (a.h ?? 0) + ((b.h ?? 0) - (a.h ?? 0)) * u
  }
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1), b = Math.min(count - 1, i + 1)
    path.psi[i] = Math.atan2(path.e[b] - path.e[a], path.n[b] - path.n[a])
  }
  const reach = Math.max(1, Math.round(75 / ds))
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - reach), b = Math.min(count - 1, i + reach)
    path.kappa[i] = b > a ? wrapPi(path.psi[b] - path.psi[a]) / ((b - a) * ds) : 0
  }
  return path
}

/** Interpolated sample at arc length s. Beyond the ends the path continues straight. */
export function sample(path, s) {
  const c = clamp(s, 0, path.length), x = c / path.ds, i = Math.min(path.count - 2, Math.floor(x)), u = x - i
  const mix = (a) => a[i] + (a[i + 1] - a[i]) * u
  const psi = path.psi[i] + wrapPi(path.psi[i + 1] - path.psi[i]) * u
  const over = s - c
  return {
    s, n: mix(path.n) + over * Math.cos(psi), e: mix(path.e) + over * Math.sin(psi), h: mix(path.h),
    psi, kappa: over ? 0 : mix(path.kappa),
    slope: (path.h[i + 1] - path.h[i]) / path.ds,
  }
}

/**
 * Closest point on the path. Searches a window around `hint` so that a path which crosses itself
 * cannot make the airplane jump to a later leg.
 */
export function project(path, n, e, hint = null, back = 300, ahead = 1200) {
  const i0 = hint === null ? 0 : clamp(Math.floor((hint - back) / path.ds), 0, path.count - 2)
  const i1 = hint === null ? path.count - 2 : clamp(Math.ceil((hint + ahead) / path.ds), 0, path.count - 2)
  let best = Infinity, bs = 0
  for (let i = i0; i <= i1; i++) {
    const dn = path.n[i + 1] - path.n[i], de = path.e[i + 1] - path.e[i]
    const L2 = dn * dn + de * de
    let u = ((n - path.n[i]) * dn + (e - path.e[i]) * de) / L2
    // Let the last segment run on so that s keeps increasing past the end
    u = i === path.count - 2 ? Math.max(0, u) : clamp(u, 0, 1)
    const d = (n - path.n[i] - u * dn) ** 2 + (e - path.e[i] - u * de) ** 2
    if (d < best) { best = d; bs = (i + u) * path.ds }
  }
  const p = sample(path, bs)
  // Signed cross-track error: positive when right of the path
  p.xte = -(n - p.n) * Math.sin(p.psi) + (e - p.e) * Math.cos(p.psi)
  return p
}

export const pathLength = (pts) => {
  let L = 0
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].n - pts[i - 1].n, pts[i].e - pts[i - 1].e)
  return L
}

/** Total heading change along a polyline, in radians. */
export const totalTurn = (pts) => {
  let sum = 0
  for (let i = 2; i < pts.length; i++) {
    const a = Math.atan2(pts[i - 1].e - pts[i - 2].e, pts[i - 1].n - pts[i - 2].n)
    const b = Math.atan2(pts[i].e - pts[i - 1].e, pts[i].n - pts[i - 1].n)
    sum += Math.abs(wrapPi(b - a))
  }
  return sum
}
