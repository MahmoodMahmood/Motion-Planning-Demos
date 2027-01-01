// The control layer: attitude loops that move the surfaces, and energy control that sets pitch
// and power together. It only ever sees the navigation solution, never the true state.
import { AIRFRAME as A, G, DEG, RHO0, clamp, maxThrust, steadyDrag, trimAlpha, stallSpeed, airDensity, wrapPi } from '../sim/aircraft.js'

export const GAINS = {
  bank: 1.4, // 1/s, bank error to roll rate
  rollRate: 0.55, rollIntegral: 0.5,
  pitch: 1.5, // 1/s, pitch error to pitch rate
  pitchRate: 1.1, pitchIntegral: 1.6,
  yawRate: 0.9, slip: 0.9,
  climb: 0.14, // 1/s, altitude error to climb rate
  speed: 0.16, // 1/s, speed error to acceleration
  energy: 0.10, balance: 0.16,
}

export const LIMITS = {
  bank: 30 * DEG, rollRate: 14 * DEG, pitchRate: 7 * DEG, pitchUp: 14 * DEG, pitchDown: -12 * DEG,
}

export const createAutopilot = () => ({
  iRoll: 0, iPitch: 0, iThrottle: 0, iTheta: 0, iAlt: 0, iSpeed: 0,
  phiCmd: 0, thetaCmd: 0, throttle: 0, pCmd: 0, qCmd: 0,
  gammaCmd: 0, gammaMax: 0, gammaMin: 0, protection: null,
  out: { de: 0, da: 0, dr: 0, throttle: 0, flap: 0, brake: 0, steer: 0 },
})

/** Surfaces bite harder at speed. Scaling by dynamic pressure keeps the loops equally firm. */
export const qScale = (nav, scheduled = true) => {
  if (!scheduled) return 1
  const q = 0.5 * airDensity(nav.h) * nav.tas * nav.tas
  return clamp(0.5 * RHO0 * 60 * 60 / Math.max(q, 1), 0.3, 3)
}

/**
 * Attitude loops. Bank and pitch errors become rate commands, and rate errors move the surfaces.
 * options: gains, scheduled, damping (rate feedback on/off), align (runway heading for the decrab)
 */
export function attitude(ap, nav, cmd, { gains = GAINS, scheduled = true, damping = true, align = null } = {}, dt) {
  const k = qScale(nav, scheduled), u = ap.out
  // Roll
  ap.phiCmd = cmd.phi
  ap.pCmd = clamp(gains.bank * (cmd.phi - nav.phi), -LIMITS.rollRate, LIMITS.rollRate)
  const pErr = damping ? ap.pCmd - nav.p : ap.pCmd
  const da = k * (gains.rollRate * pErr + ap.iRoll)
  // Anti-windup: stop integrating while the surface is at its stop, or while on the ground
  if (Math.abs(da) < A.maxDa && !nav.onGround) ap.iRoll = clamp(ap.iRoll + gains.rollIntegral * pErr * dt, -0.2, 0.2)
  u.da = clamp(da, -A.maxDa, A.maxDa)

  // Pitch, with the extra pitch rate a banked turn needs
  ap.thetaCmd = cmd.theta
  const turn = G * Math.tan(clamp(nav.phi, -1, 1)) / Math.max(nav.tas, 25)
  ap.qCmd = clamp(gains.pitch * (cmd.theta - nav.theta), -LIMITS.pitchRate, LIMITS.pitchRate)
    + (nav.onGround ? 0 : turn * Math.sin(nav.phi))
  const qErr = damping ? ap.qCmd - nav.qr : ap.qCmd
  // Elevator down is positive here, so nose-up needs a negative deflection
  const de = -k * (gains.pitchRate * qErr + ap.iPitch)
  if (Math.abs(de) < A.maxDe) ap.iPitch = clamp(ap.iPitch + gains.pitchIntegral * qErr * dt, -0.35, 0.35)
  u.de = clamp(de, -A.maxDe, A.maxDe)

  // Yaw: coordinate the turn, or point the nose down the runway just before touchdown
  let dr
  if (align !== null) dr = k * (1.5 * wrapPi(align - nav.psi) * 1.6 - gains.yawRate * nav.r)
  else dr = k * (gains.yawRate * (turn * Math.cos(nav.phi) - nav.r) + gains.slip * nav.beta)
  u.dr = clamp(dr, -A.maxDr, A.maxDr)
  return u
}

/**
 * Total energy control. Throttle adds or removes energy; pitch trades it between height and speed.
 * hRef (m), climbFF (m/s, slope of the planned path), vRef (m/s true airspeed)
 */
export function totalEnergy(ap, nav, { hRef, climbFF = 0, vRef, flap = nav.flap, minThrottle = 0.02, gains = GAINS }, dt) {
  const V = Math.max(nav.tas, 25), W = A.mass * G, n = 1 / Math.max(0.5, Math.cos(nav.phi))
  const D = steadyDrag(V, nav.h, flap, n) / W, Tmax = nav.engineOn ? maxThrust(V) / W : 0

  let accel = clamp(gains.speed * (vRef - V), -1.1, 1.1) / G
  // Speeding up may use 60 % of the spare power, so the airplane accelerates without sinking.
  // Only a real speed deficit, or a dead engine, is allowed to trade height for speed.
  if (nav.engineOn && V > vRef * 0.93) accel = Math.min(accel, Math.max(0, 0.6 * (Tmax - D)))
  // Speed gets its share of the available energy first. What is left bounds the climb angle, so a
  // demand the engine cannot meet turns into a shallower climb instead of a stall.
  ap.gammaMax = Math.max(-0.2, Tmax - D - accel)
  ap.gammaMin = Math.min(0.1, minThrottle * Tmax - D - accel)
  const wanted = (gains.climb * (hRef - nav.h) + climbFF) / V
  const gammaCmd = clamp(clamp(wanted, -0.13, 0.16), ap.gammaMin, ap.gammaMax)
  ap.gammaCmd = gammaCmd
  ap.saturated = wanted > ap.gammaMax ? 'power' : wanted < ap.gammaMin ? 'idle' : null

  const gamma = nav.vu / V, dv = nav.vdot / G
  const total = (gammaCmd - gamma) + (accel - dv) // energy rate error
  const balance = (gammaCmd - gamma) - (accel - dv) // height versus speed error

  const thrust = D + gammaCmd + accel // thrust-to-weight the manoeuvre needs
  const raw = Tmax > 0 ? (thrust + ap.iThrottle + 0.5 * total) / Tmax : 0
  if ((raw < 1 || total < 0) && (raw > minThrottle || total > 0)) ap.iThrottle = clamp(ap.iThrottle + gains.energy * total * dt, -0.15, 0.15)
  ap.throttle = nav.engineOn ? clamp(raw, minThrottle, 1) : 0

  ap.iTheta = clamp(ap.iTheta + gains.balance * balance * dt, -0.12, 0.12)
  let theta = trimAlpha(V, nav.h, flap, n) + gammaCmd + ap.iTheta + 0.35 * balance
  theta = protect(ap, nav, theta, flap)
  ap.out.throttle = ap.throttle
  return clamp(theta, LIMITS.pitchDown, LIMITS.pitchUp)
}

/** The naive split: throttle holds speed, elevator holds altitude, and neither knows the other. */
export function separateLoops(ap, nav, { hRef, climbFF = 0, vRef, minThrottle = 0.02, protection = true, flap = nav.flap }, dt) {
  const ev = vRef - nav.tas, eh = hRef - nav.h
  const raw = 0.35 + 0.06 * ev + ap.iSpeed
  if (raw > minThrottle && raw < 1) ap.iSpeed = clamp(ap.iSpeed + 0.006 * ev * dt, -0.5, 0.6)
  ap.throttle = ap.out.throttle = nav.engineOn ? clamp(raw, minThrottle, 1) : 0
  const climb = clamp(0.14 * eh + climbFF, -6, 9)
  const err = climb - nav.vu
  ap.iAlt = clamp(ap.iAlt + 0.004 * err * dt, -0.1, 0.3)
  let theta = 0.03 + 0.022 * err + ap.iAlt
  ap.gammaCmd = climb / Math.max(nav.tas, 25)
  ap.saturated = raw >= 1 ? 'power' : raw <= minThrottle ? 'idle' : null
  if (protection) theta = protect(ap, nav, theta, flap)
  return clamp(theta, LIMITS.pitchDown, protection ? LIMITS.pitchUp : 22 * DEG)
}

/** Envelope protection: never command an angle of attack within 3 degrees of the stall. */
export function protect(ap, nav, theta, flap = nav.flap) {
  const gamma = Math.atan2(nav.vu, Math.max(nav.gs, 20))
  const ceiling = gamma + A.alphaStall - 3 * DEG
  ap.protection = null
  if (theta > ceiling && nav.tas > 25) { ap.protection = 'angle of attack'; return ceiling }
  return theta
}

/** Bank angle that still leaves a 25 % margin over the stall in a level turn. */
export function bankLimit(nav, limit = LIMITS.bank, margin = 1.25) {
  const vs = stallSpeed(nav.flap)
  const n = Math.max(1, (nav.ias / (margin * vs)) ** 2)
  return Math.min(limit, Math.max(8 * DEG, Math.acos(clamp(1 / n, 0, 1))))
}

/** Continuous-time LQR gain for x' = Ax + Bu with a single input, by integrating the Riccati equation. */
export function lqr(Am, Bm, Q, r) {
  const n = Am.length
  let P = Q.map((row) => row.slice())
  const dt = 0.002
  for (let k = 0; k < 30000; k++) {
    const PB = P.map((row) => row.reduce((s, x, j) => s + x * Bm[j], 0))
    let change = 0
    const next = P.map((row) => row.slice())
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      let d = Q[i][j] - PB[i] * PB[j] / r
      for (let m = 0; m < n; m++) d += Am[m][i] * P[m][j] + P[i][m] * Am[m][j]
      next[i][j] += d * dt; change = Math.max(change, Math.abs(d))
    }
    P = next
    if (change < 1e-6) break
  }
  return Bm.map((_, j) => Bm.reduce((s, b, i) => s + b * P[i][j], 0) / r)
}

/** Roll-axis model at a flight condition: bank' = p, p' = -Lp p + La aileron. */
export function rollModel(tas, h) {
  const qS = 0.5 * airDensity(h) * tas * tas * A.S * A.b
  return { damping: -qS * A.Clp * A.b / (2 * tas) / A.Ixx, power: qS * A.Clda / A.Ixx }
}
