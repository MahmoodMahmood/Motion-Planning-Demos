// From geometry to schedule: which altitude and speed belong to each metre of the path.
import { KT, DEG, SPEEDS, clamp, turnRadius, iasToTas } from '../sim/aircraft.js'
import { AIRPORTS, runwayPoint, rng } from '../sim/world.js'
import { makePath, project } from './path.js'
import { hybridAStar, altitudeBudget } from './lattice.js'
import { dubinsShortcut } from './smooth.js'
import { run } from './search.js'

export const GLIDESLOPE = 3 * DEG
export const AIM_POINT = 250 // metres past the threshold
export const FINAL_LENGTH = 5600 // metres from the final approach fix to the threshold

export const DEFAULTS = {
  cruise: 1371.6, // 4,500 ft
  climb: 0.065, // planned climb gradient, below the 8 % the airplane has at climb speed
  descent: 0.07, // 4 degrees
  bank: 25 * DEG, // planning bank limit; the autopilot keeps 5 degrees in reserve
}

/** Turn radius to plan with: fastest leg, plus 10 kt of tailwind, at the planning bank angle. */
export const planningRadius = (cruise, bank = DEFAULTS.bank) => turnRadius(iasToTas(SPEEDS.cruise * KT, cruise) + 5, bank)

/** Straight-in final approach from the fix to the far end of the runway. */
export function finalApproach(airport, length = FINAL_LENGTH) {
  const fix = runwayPoint(airport, -length)
  fix.h = airport.elev + 15 + length * Math.tan(GLIDESLOPE) - (15 - AIM_POINT * Math.tan(GLIDESLOPE))
  return { fix, threshold: runwayPoint(airport, 0), end: runwayPoint(airport, airport.length - 40) }
}

/**
 * Plan a route from a pose to a landing.
 * `margin` is the terrain clearance at the start when planning in the air; leave it out on a runway.
 * Returns { path, marks, expanded } where marks are arc lengths of the phase boundaries.
 */
export function planRoute({ space, from, prefix = [], to = AIRPORTS.loon, options = {}, ignoreClimb = false, margin }) {
  const o = { ...DEFAULTS, ...options }
  const { fix, end } = finalApproach(to)
  const radius = planningRadius(o.cruise, o.bank)
  // Join final 900 m early so the airplane is established before the glideslope begins
  const goal = { ...runwayPoint(to, -FINAL_LENGTH - 900), h: fix.h }
  const query = { space, start: from, goal, radius, cruise: o.cruise, climb: o.climb, descent: o.descent, ignoreClimb, margin }
  const found = run(hybridAStar(query))
  if (!found.path) return { path: null, note: found.note, expanded: found.expanded }
  const valid = (n, e, s, r) => space.inBounds(n, e) && !space.inStorm(n, e)
    && ((margin === undefined && Math.hypot(n - from.n, e - from.e) < 1600) || Math.hypot(n - goal.n, e - goal.e) < 1600
      || space.procedureFloor(n, e, s, r, margin) <= altitudeBudget(ignoreClimb ? { ...query, climb: Infinity } : query, s, r))
  const enroute = dubinsShortcut(found.path, radius, valid, { random: rng(5) })
  const path = makePath([...prefix, ...enroute, fix, end], 25)
  const marks = schedule(path, { from, to, options: o, airborneAt: prefix.length ? null : 0 })
  return { path, marks, radius, expanded: found.expanded, options: o, to, margin }
}

/** Fill in the altitude profile and find the top of climb and top of descent. */
export function schedule(path, { from, to, options, airborneAt = null }) {
  const { fix, threshold } = finalApproach(to)
  const sFrom = airborneAt ?? project(path, from.n, from.e).s
  const sFix = project(path, fix.n, fix.e, path.length - FINAL_LENGTH, 4000, 6000).s
  const sThreshold = project(path, threshold.n, threshold.e, path.length - 1000, 2500, 3000).s
  const sAim = sThreshold + AIM_POINT
  let toc = null, tod = null
  for (let i = 0; i < path.count; i++) {
    const s = i * path.ds
    let h
    // On the runway until about 550 m, then a straight climb to where the route proper begins
    if (s <= sFrom) h = airborneAt === null ? from.h - 90 * clamp((sFrom - s) / (sFrom - 550), 0, 1) : from.h
    else if (s >= sFix) h = Math.max(to.elev, to.elev + (sAim - s) * Math.tan(GLIDESLOPE))
    else {
      const up = from.h + options.climb * (s - sFrom), down = fix.h + options.descent * (sFix - 700 - s)
      h = from.h > options.cruise ? Math.min(Math.max(options.cruise, from.h - options.descent * (s - sFrom)), Math.max(fix.h, down)) : Math.min(options.cruise, up, Math.max(fix.h, down))
      if (toc === null && up >= Math.min(options.cruise, down)) toc = s
      if (tod === null && down <= Math.min(options.cruise, up)) tod = s
    }
    path.h[i] = h
  }
  return { departure: sFrom, topOfClimb: toc ?? sFrom, topOfDescent: tod ?? sFix, fix: sFix, threshold: sThreshold, aim: sAim, end: path.length }
}

/** The complete plan for the training flight: runway to runway. */
export function planFlight(space, options = {}, { from = AIRPORTS.kestrel, to = AIRPORTS.loon, ignoreClimb = false } = {}) {
  const start = runwayPoint(from, 40)
  const out = runwayPoint(from, from.length + 1500)
  out.h = from.elev + 90
  return planRoute({ space, from: out, prefix: [start, runwayPoint(from, from.length)], to, options, ignoreClimb })
}

/**
 * Speed along a path under acceleration limits: a forward pass caps acceleration, a backward pass
 * caps braking. Input is a target speed at each point.
 */
export function speedProfile(target, ds, { accel = 0.6, decel = 0.45, v0 = null } = {}) {
  const v = Float64Array.from(target)
  if (v0 !== null) v[0] = v0
  for (let i = 1; i < v.length; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * accel * ds))
  for (let i = v.length - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * decel * ds))
  return v
}

/** Terrain and clearance floor under a path, for the profile view. */
export function groundUnder(path, terrain, space, marks = { departure: 0, fix: path.length }, margin, samples = 420) {
  const out = []
  for (let k = 0; k < samples; k++) {
    const i = Math.min(path.count - 1, Math.round(k / (samples - 1) * (path.count - 1)))
    out.push({ s: i * path.ds, ground: terrain.height(path.n[i], path.e[i]), floor: space ? space.procedureFloor(path.n[i], path.e[i], Math.max(0, i * path.ds - marks.departure), Math.max(0, marks.fix - 900 - i * path.ds), margin) : null, plan: path.h[i] })
  }
  return out
}

export const requiredBank = (kappa, tas) => Math.atan(clamp(tas * tas * kappa / 9.80665, -20, 20))
