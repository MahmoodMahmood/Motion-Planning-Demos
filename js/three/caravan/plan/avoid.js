// Local avoidance with motion primitives: roll out every manoeuvre the airplane could start now,
// score each one against the intruder, the terrain and the route, and fly the best.
import { G, DEG, clamp, climbGradient, loadFactor } from '../sim/aircraft.js'
import { project } from './path.js'

export const PROTECTED = { lateral: 900, vertical: 150 } // metres around the airplane
const BANKS = [-30, -20, -10, 0, 10, 20, 30].map((d) => d * DEG)
const CLIMBS = [-4, 0, 3.5] // m/s, before the engine has its say

/** Separation in protected-zone units: below 1 means the zones overlap. */
export const separation = (dn, de, dh) => Math.hypot(Math.hypot(dn, de) / PROTECTED.lateral, dh / PROTECTED.vertical)

export function closestApproach(nav, intruder, horizon = 60) {
  const dn = intruder.n - nav.n, de = intruder.e - nav.e, dh = intruder.h - nav.h
  const vn = intruder.vn - nav.vn, ve = intruder.ve - nav.ve, vh = intruder.vu - nav.vu
  let best = Infinity, at = 0
  for (let t = 0; t <= horizon; t += 1) {
    const d = separation(dn + vn * t, de + ve * t, dh + vh * t)
    if (d < best) { best = d; at = t }
  }
  return { distance: best, time: at }
}

export function rollouts(nav, intruder, { path, s, space, wind = [0, 0], horizon = 36, dt = 1.5 }) {
  const options = []
  for (const bank of BANKS) for (const climb of CLIMBS) {
    // A primitive is only useful if the airplane can really fly it: cap the climb at the power to spare
    const rate = Math.min(climb, Math.max(0, 0.9 * nav.tas * climbGradient(nav.tas, nav.h, nav.flap, 1, loadFactor(bank))))
    if (climb > 0 && rate < 0.8) continue
    let { n, e, h, psi } = nav, phi = nav.phi, vu = nav.vu, worst = Infinity, blocked = false, tight = 0
    const pts = [{ n, e, h }]
    for (let t = dt; t <= horizon; t += dt) {
      phi += clamp(bank - phi, -10 * DEG * dt, 10 * DEG * dt)
      vu += clamp(rate - vu, -1.2 * dt, 1.2 * dt)
      psi += G * Math.tan(phi) / nav.tas * dt
      n += (nav.tas * Math.cos(psi) + wind[0]) * dt; e += (nav.tas * Math.sin(psi) + wind[1]) * dt; h += vu * dt
      pts.push({ n, e, h })
      worst = Math.min(worst, separation(intruder.n + intruder.vn * t - n, intruder.e + intruder.ve * t - e, intruder.h + intruder.vu * t - h))
      // Terrain or weather soon rules a manoeuvre out; later in the rollout it only counts against it
      if (h < space.terrain.height(n, e) + 150 || space.inStorm(n, e, -space.lateral * 0.7)) { if (t < 27) blocked = true; else tight = 14 }
    }
    const back = path ? project(path, n, e, s, 500, 4500) : null
    const off = back ? Math.abs(back.xte) + 900 * (1 - Math.cos(psi - back.psi)) : 0 // offset, and turning away from the route
    const conflict = worst < 1.25 ? 40 * (1.25 - worst) + 12 : 0
    const cost = conflict + (blocked ? 1000 : 0) + tight + off / 700 + Math.abs(bank) * 1.6 + Math.abs(climb) * 0.22
    options.push({ bank, climb, pts, worst, blocked, cost, conflict: worst < 1 })
  }
  return options.sort((a, b) => a.cost - b.cost)
}
