// Engine failure planning. A single-engine airplane without power is a glider with one landing in
// it, so the question becomes reachability: which runways can this much height still buy?
import { KT, DEG, SPEEDS, iasToTas, turnRadius, wrapPi } from '../sim/aircraft.js'
import { AIRPORTS, runwayPoint } from '../sim/world.js'
import { dubins, sampleDubins } from './dubins.js'
import { makePath } from './path.js'

export const GLIDE = {
  best: 12.0, // clean, feathered, at best-glide speed
  plan: 10.2, // what the planner assumes, so that it can miss a little and still arrive
  final: 9.0, // final approach slope; flown with flaps as the only way to come down faster
}
const AIM = 330 // metres past the threshold; a glide aims long because short is unrecoverable

export const glideRadius = (h) => turnRadius(iasToTas(SPEEDS.glide * KT, h) + 4, 27 * DEG)

/** Ground distance per metre of height towards a bearing, allowing for the wind. */
export function groundGlide(bearing, wind, h, ratio = GLIDE.plan) {
  const v = iasToTas(SPEEDS.glide * KT, h)
  const along = wind[0] * Math.cos(bearing) + wind[1] * Math.sin(bearing)
  const across = -wind[0] * Math.sin(bearing) + wind[1] * Math.cos(bearing)
  return ratio * Math.max(0.3, (Math.sqrt(Math.max(0, v * v - across * across)) + along) / v)
}

/** Boundary of the area the airplane can glide to, stopping where terrain gets in the way. */
export function footprint(nav, terrain, wind, rays = 72) {
  const ring = []
  for (let k = 0; k < rays; k++) {
    const b = k / rays * 2 * Math.PI, ratio = groundGlide(b, wind, nav.h)
    // Turning towards that bearing costs height before the glide begins
    let turn = Math.abs(((b - nav.track + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
    const h0 = nav.h - turn * glideRadius(nav.h) / GLIDE.plan
    let d = 0
    for (; d < 40000; d += 150) {
      const n = nav.n + d * Math.cos(b), e = nav.e + d * Math.sin(b)
      if (h0 - d / ratio < terrain.height(n, e) + 10) break
    }
    ring.push({ n: nav.n + d * Math.cos(b), e: nav.e + d * Math.sin(b), h: Math.max(0, h0 - d / ratio) })
  }
  return ring
}

/** Every runway end, with the height it needs and the height that would be left over. */
export function landingOptions(nav, terrain, wind) {
  const out = []
  for (const ap of Object.values(AIRPORTS)) for (const reverse of [false, true]) {
    const o = plan(nav, ap, reverse, terrain, wind)
    if (o) out.push(o)
  }
  if (!out.some((o) => o.reachable)) out.push(...openFields(nav, terrain, wind))
  if (!out.some((o) => o.reachable) && nav.h - terrain.height(nav.n, nav.e) < 120) out.push(straightAhead(nav, terrain, wind))
  // Prefer any reachable paved runway into wind; otherwise whichever leaves the most height
  const score = (o) => (o.reachable ? 1000 : 0) + Math.min(o.margin, 400) + (o.airport.surface === 'paved' ? 120 : 0) - (o.airport.rough || 0) * 30 - o.tailwind * 25
  return out.sort((a, b) => score(b) - score(a))
}

/**
 * No runway in reach: look for the flattest ground instead. Candidates are strips inside the glide
 * range, lined up into wind or straight ahead, scored by how far the surface departs from level.
 */
export function openFields(nav, terrain, wind) {
  const found = [], ground = terrain.height(nav.n, nav.e), agl = nav.h - ground
  const upwind = Math.hypot(wind[0], wind[1]) > 1 ? Math.atan2(-wind[1], -wind[0]) : nav.track
  const low = agl < 170 // no height to turn with: land ahead
  for (let k = -9; k <= 9; k++) for (const part of [0.35, 0.55, 0.75, 0.9]) {
    if (low && Math.abs(k) > 1) continue
    const b = nav.track + k / 9 * Math.PI, d = Math.max(200, agl * GLIDE.plan * part)
    const n = nav.n + d * Math.cos(b), e = nav.e + d * Math.sin(b)
    if (terrain.isLake(n, e)) continue
    for (const psi of low ? [b] : Math.abs(k) < 3 ? [upwind, b] : [upwind]) {
      const hs = []
      for (let x = -400; x <= 500; x += 100) hs.push(terrain.height(n + x * Math.cos(psi), e + x * Math.sin(psi)))
      const tilt = (hs[9] - hs[0]) / 900
      let rough = 0
      hs.forEach((h, i) => { rough = Math.max(rough, Math.abs(h - hs[0] - tilt * i * 100)) })
      if (Math.abs(tilt) > 0.05 || rough > 16) continue
      // The candidate point is where the wheels should touch, so centre the strip beyond it
      const c = 450 - AIM
      const field = { id: 'field', name: 'an open field', n: n + c * Math.cos(psi), e: e + c * Math.sin(psi), elev: terrain.height(n, e), heading: psi, length: 900, width: 160, surface: 'field', rough: rough + Math.abs(tilt) * 200 }
      found.push([field.rough + (Math.abs(wrapPi(psi - nav.track)) * 2), field])
    }
  }
  return found.sort((a, b) => a[0] - b[0]).slice(0, 14).map(([, f]) => plan(nav, f, false, terrain, wind, low ? 60 : 350)).filter((o) => o.reachable)
}

/**
 * Engine failure just after lift-off. Turning back needs far more height than there is, so land on
 * whatever lies ahead: the rest of the runway if the airplane can stop on it, else the ground beyond.
 */
export function straightAhead(nav, terrain, wind) {
  const agl = nav.h - terrain.height(nav.n, nav.e), roll = 380
  const reach = 90 + agl * groundGlide(nav.track, wind, nav.h, GLIDE.final) * 0.85
  const direct = (airport, reverse, psi, along) => {
    // Threshold-based positions: `along` is where the airplane is now
    const on = (d) => runwayPointAt(airport, d, reverse), end = airport.length - 30
    const path = makePath([on(along), on(along + reach), on(end)], 25)
    for (let i = 0; i < path.count; i++) path.h[i] = airport.elev + (nav.h - airport.elev) * Math.max(0, 1 - i * path.ds / reach)
    return {
      airport, reverse, psi, path, loops: 0, shortFinal: 0, margin: 0, tailwind: 0, clear: true, reachable: true, ahead: true,
      marks: { gate: 0, aim: reach, threshold: -along, end: path.length, fix: 0, departure: 0, topOfClimb: 0, topOfDescent: 0 },
    }
  }
  for (const ap of Object.values(AIRPORTS)) for (const reverse of [false, true]) {
    const p = runwayPointAt(ap, 0, reverse), dn = nav.n - p.n, de = nav.e - p.e
    const along = dn * Math.cos(p.psi) + de * Math.sin(p.psi), right = de * Math.cos(p.psi) - dn * Math.sin(p.psi)
    if (Math.abs(wrapPi(nav.track - p.psi)) < 0.2 && Math.abs(right) < ap.width && along > 0 && along + reach + roll < ap.length) return direct(ap, reverse, p.psi, along)
  }
  const psi = nav.track, d = reach - AIM + 450 // from the airplane to the middle of the strip
  const field = { id: 'field', name: 'an open field', n: nav.n + d * Math.cos(psi), e: nav.e + d * Math.sin(psi), heading: psi, length: 900, width: 160, surface: 'field', rough: 0 }
  field.elev = terrain.height(nav.n + reach * Math.cos(psi), nav.e + reach * Math.sin(psi))
  return direct(field, false, psi, AIM - reach)
}

export function plan(nav, airport, reverse, terrain, wind, shortFinal = 1300) {
  const R = glideRadius(nav.h), psi = airport.heading + (reverse ? Math.PI : 0)
  const aim = runwayPointAt(airport, AIM, reverse), start = { n: nav.n, e: nav.e, psi: nav.track }
  const height = nav.h - airport.elev
  const build = (df, loops) => {
    const gate = { n: aim.n - df * Math.cos(psi), e: aim.e - df * Math.sin(psi), psi }
    const sol = dubins(start, gate, R)
    return { gate, sol, air: airDistance(sol, wind, nav.h) + loops * 2 * Math.PI * R + df * GLIDE.plan / groundGlide(psi, wind, nav.h, GLIDE.final) }
  }
  const budget = height * GLIDE.plan
  const shortest = build(shortFinal, 0)
  const margin = height - shortest.air / GLIDE.plan
  // Spend spare height with full circles over the final approach point, then trim with its position
  let loops = 0
  while (budget - build(shortFinal, loops + 1).air > 0 && loops < 12) loops++
  let lo = shortFinal, hi = 6500
  for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (build(m, loops).air > budget) hi = m; else lo = m }
  const best = build(lo, loops), pts = sampleDubins(best.sol, 40)
  for (let k = 0; k < loops; k++) {
    // Circle on the side that already matches the last turn
    const side = best.sol.word[2] === 'L' ? -1 : 1
    for (let a = 0.05; a <= 2 * Math.PI; a += 0.05) {
      const p = psi + side * a
      pts.push({ n: best.gate.n + side * R * (Math.sin(p) - Math.sin(psi)), e: best.gate.e - side * R * (Math.cos(p) - Math.cos(psi)) })
    }
  }
  const end = runwayPointAt(airport, airport.length - 30, reverse)
  const path = makePath([...pts, { n: aim.n, e: aim.e }, end], 25)
  const sAim = path.length - Math.hypot(end.n - aim.n, end.e - aim.e), sGate = sAim - lo
  // Height profile: planned glide to the gate, then the steeper final slope
  const slope = 1 / groundGlide(psi, wind, nav.h, GLIDE.final), hGate = airport.elev + lo * slope
  let clear = true
  for (let i = 0; i < path.count; i++) {
    const s = i * path.ds
    path.h[i] = s < sGate ? hGate + (nav.h - hGate) * (1 - s / Math.max(1, sGate)) : Math.max(airport.elev, airport.elev + (sAim - s) * slope)
    if (s < sGate - 200 && s > 100 && path.h[i] < terrain.height(path.n[i], path.e[i]) + (airport.surface === 'field' ? 12 : 45)) clear = false
  }
  const tailwind = Math.max(0, wind[0] * Math.cos(psi) + wind[1] * Math.sin(psi))
  return {
    airport, reverse, psi, path, loops, shortFinal, margin, tailwind, clear, reachable: margin > (airport.surface === 'field' ? 5 : 25) && clear,
    marks: { gate: sGate, aim: sAim, threshold: sAim - AIM, end: path.length, fix: sGate, departure: 0, topOfClimb: 0, topOfDescent: 0 },
  }
}

const runwayPointAt = (ap, along, reverse) => runwayPoint(ap, along, 0, reverse)

/** Length through the air of a Dubins path flown in wind (longer into it, shorter with it). */
function airDistance(sol, wind, h) {
  const pts = sampleDubins(sol, 250)
  let sum = 0
  for (let i = 1; i < pts.length; i++) {
    const dn = pts[i].n - pts[i - 1].n, de = pts[i].e - pts[i - 1].e
    sum += Math.hypot(dn, de) * GLIDE.plan / groundGlide(Math.atan2(de, dn), wind, h)
  }
  return sum
}
