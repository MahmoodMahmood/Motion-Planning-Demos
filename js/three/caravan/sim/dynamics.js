// Six-degree-of-freedom rigid-body flight model with landing gear.
// World axes: north, east, up (n, e, h). Body axes: x forward, y right, z down.
import { AIRFRAME as A, G, clamp, airDensity, flapLift, flapDrag, flapMoment, tasToIas, wrap2Pi } from './aircraft.js'

export const DT = 1 / 120
export const GEAR_HEIGHT = 1.72 // centre of gravity above the ground when parked

export function createState({ n = 0, e = 0, h = 0, psi = 0, theta = 0, phi = 0, tas = 0, gamma = 0, power = 0, flap = 0, wind = [0, 0] } = {}) {
  const s = {
    t: 0, n, e, h,
    vn: tas * Math.cos(gamma) * Math.cos(psi) + wind[0],
    ve: tas * Math.cos(gamma) * Math.sin(psi) + wind[1],
    vu: tas * Math.sin(gamma),
    q: eulerToQuat(phi, theta, psi),
    p: 0, qr: 0, r: 0,
    power, flap, engineOn: true,
    de: 0, da: 0, dr: 0,
    // Derived values, refreshed every step
    phi, theta, psi, alpha: 0, beta: 0, tas, ias: tasToIas(tas, h), gs: tas, track: psi,
    vdot: 0, nz: 1, force: [0, 0, -9.80665], onGround: false, wheels: [0, 0, 0], agl: 0, stalled: false, prop: 0,
  }
  return s
}

export function eulerToQuat(phi, theta, psi) {
  const cr = Math.cos(phi / 2), sr = Math.sin(phi / 2)
  const cp = Math.cos(theta / 2), sp = Math.sin(theta / 2)
  const cy = Math.cos(psi / 2), sy = Math.sin(psi / 2)
  return [
    cr * cp * cy + sr * sp * sy,
    sr * cp * cy - cr * sp * sy,
    cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy,
  ]
}

/**
 * Advance the airplane by dt.
 * @param s state from createState (mutated)
 * @param u controls: de, da, dr (rad), throttle 0..1, flap (deg), brake 0..1, steer (rad)
 * @param env wind: [north, east, up] m/s, ground: (n, e) => elevation
 */
export function step(s, u, env, dt = DT) {
  // Actuators
  const k = Math.min(1, dt / A.surfaceTau)
  s.de += (clamp(u.de, -A.maxDe, A.maxDe) - s.de) * k
  s.da += (clamp(u.da, -A.maxDa, A.maxDa) - s.da) * k
  s.dr += (clamp(u.dr, -A.maxDr, A.maxDr) - s.dr) * k
  s.power += ((s.engineOn ? clamp(u.throttle, 0, 1) : 0) - s.power) * Math.min(1, dt / A.spoolTau)
  s.flap += clamp(u.flap - s.flap, -A.flapRate * dt, A.flapRate * dt)

  // Body-to-world rotation. Rows: north, east, down.
  const [w, x, y, z] = s.q
  const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z), r02 = 2 * (x * z + w * y)
  const r10 = 2 * (x * y + w * z), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x)
  const r20 = 2 * (x * z - w * y), r21 = 2 * (y * z + w * x), r22 = 1 - 2 * (x * x + y * y)

  // Velocity relative to the air mass, in body axes
  const an = s.vn - env.wind[0], ae = s.ve - env.wind[1], ad = -(s.vu - env.wind[2])
  const ua = r00 * an + r10 * ae + r20 * ad
  const va = r01 * an + r11 * ae + r21 * ad
  const wa = r02 * an + r12 * ae + r22 * ad
  const V = Math.max(0.5, Math.hypot(ua, va, wa))
  const alpha = Math.atan2(wa, Math.max(ua, 0.5))
  const beta = Math.asin(clamp(va / V, -1, 1))
  const qbar = 0.5 * airDensity(s.h) * V * V
  const qS = qbar * A.S
  const Vd = Math.max(V, 18)
  const ph = s.p * A.b / (2 * Vd), qh = s.qr * A.c / (2 * Vd), rh = s.r * A.b / (2 * Vd)

  const ground = env.ground(s.n, s.e)
  const agl = s.h - ground

  // Lift: linear up to the stall, then blended into a flat plate (Beard and McLain)
  const M = 45
  const a0 = A.alphaStall
  const s1 = Math.exp(-M * (alpha - a0 - 0.035)), s2 = Math.exp(M * (alpha + a0 + 0.035))
  const sigma = (1 + s1 + s2) / ((1 + s1) * (1 + s2))
  const linear = A.CL0 + flapLift(s.flap) + A.CLa * alpha
  const plate = 2 * Math.sign(alpha) * Math.sin(alpha) ** 2 * Math.cos(alpha)
  let CL = (1 - sigma) * linear + sigma * plate
  // Ground effect trims induced drag and adds a little lift inside half a span of the runway
  const ge = (16 * Math.max(agl, 1) / A.b) ** 2
  const induced = ge / (1 + ge)
  CL *= 1 + 0.06 * (1 - induced)
  const CD = A.CD0 + flapDrag(s.flap) + A.K * induced * CL * CL + sigma * 1.2 * Math.sin(alpha) ** 2 + 0.25 * beta * beta
  CL += A.CLq * qh + A.CLde * s.de

  const L = qS * CL, D = qS * CD
  const ca = Math.cos(alpha), sa = Math.sin(alpha)
  const T = s.power * A.propPower / Math.sqrt(V * V + A.propV0 * A.propV0)
    // A windmilling propeller drags; crews feather it, so only a little is left.
    - (1 - s.power) * qS * 0.004
  let fx = -D * ca + L * sa + T
  let fy = qS * (A.CYb * beta + A.CYdr * s.dr)
  let fz = -D * sa - L * ca

  const stallRoll = 1 - 0.85 * sigma
  let mx = qS * A.b * (A.Clb * beta + A.Clp * stallRoll * ph + A.Clr * rh + A.Clda * stallRoll * s.da + A.Cldr * s.dr)
  let my = qS * A.c * (A.Cm0 + flapMoment(s.flap) + A.Cma * alpha + A.Cmq * qh + A.Cmde * s.de)
  let mz = qS * A.b * (A.Cnb * beta + A.Cnp * ph + A.Cnr * rh + A.Cnda * s.da + A.Cndr * s.dr)

  // Landing gear: one spring-damper and one tyre per wheel
  let touching = 0
  if (agl < 6) {
    for (let i = 0; i < 3; i++) {
      const g = A.gear[i]
      const rn = r00 * g.x + r01 * g.y + r02 * g.z
      const re = r10 * g.x + r11 * g.y + r12 * g.z
      const rd = r20 * g.x + r21 * g.y + r22 * g.z
      const depth = env.ground(s.n + rn, s.e + re) - (s.h - rd)
      s.wheels[i] = Math.max(0, depth)
      if (depth <= 0) continue
      touching++
      // Wheel velocity = v + omega x r (body), rotated to world
      const wx = s.qr * g.z - s.r * g.y, wy = s.r * g.x - s.p * g.z, wz = s.p * g.y - s.qr * g.x
      const vn = s.vn + r00 * wx + r01 * wy + r02 * wz
      const ve = s.ve + r10 * wx + r11 * wy + r12 * wz
      const vd = -s.vu + r20 * wx + r21 * wy + r22 * wz
      const N = clamp(g.k * depth + g.c * vd, 0, 120000)
      const heading = Math.atan2(r10, r00) + (g.steer ? u.steer || 0 : 0)
      const ch = Math.cos(heading), sh = Math.sin(heading)
      const vLong = vn * ch + ve * sh, vLat = -vn * sh + ve * ch
      const fLong = -N * ((0.025 + 0.38 * (u.brake || 0) * g.brake) * clamp(vLong / 0.4, -1, 1))
      const fLat = -N * 0.65 * clamp(vLat / 0.6, -1, 1)
      const fn = fLong * ch - fLat * sh, fe = fLong * sh + fLat * ch, fd = -N
      const bx = r00 * fn + r10 * fe + r20 * fd
      const by = r01 * fn + r11 * fe + r21 * fd
      const bz = r02 * fn + r12 * fe + r22 * fd
      fx += bx; fy += by; fz += bz
      mx += g.y * bz - g.z * by
      my += g.z * bx - g.x * bz
      mz += g.x * by - g.y * bx
    }
  }

  // Translation
  const accN = (r00 * fx + r01 * fy + r02 * fz) / A.mass
  const accE = (r10 * fx + r11 * fy + r12 * fz) / A.mass
  const accD = (r20 * fx + r21 * fy + r22 * fz) / A.mass + G
  s.vn += accN * dt; s.ve += accE * dt; s.vu -= accD * dt
  s.n += s.vn * dt; s.e += s.ve * dt; s.h += s.vu * dt

  // Rotation
  s.p += dt * (mx + (A.Iyy - A.Izz) * s.qr * s.r) / A.Ixx
  s.qr += dt * (my + (A.Izz - A.Ixx) * s.p * s.r) / A.Iyy
  s.r += dt * (mz + (A.Ixx - A.Iyy) * s.p * s.qr) / A.Izz
  const hp = s.p * dt / 2, hq = s.qr * dt / 2, hr = s.r * dt / 2
  const nw = w - x * hp - y * hq - z * hr
  const nx = x + w * hp + y * hr - z * hq
  const ny = y + w * hq + z * hp - x * hr
  const nz = z + w * hr + x * hq - y * hp
  const m = 1 / Math.hypot(nw, nx, ny, nz)
  s.q[0] = nw * m; s.q[1] = nx * m; s.q[2] = ny * m; s.q[3] = nz * m

  // Derived values used by the controllers and the instruments
  s.phi = Math.atan2(r21, r22)
  s.theta = Math.asin(clamp(-r20, -1, 1))
  s.psi = wrap2Pi(Math.atan2(r10, r00))
  s.alpha = alpha; s.beta = beta
  s.tas = V
  s.ias = tasToIas(V, s.h)
  s.gs = Math.hypot(s.vn, s.ve)
  s.track = s.gs > 1 ? wrap2Pi(Math.atan2(s.ve, s.vn)) : s.psi
  // Rate of change of airspeed along the flight path, filtered like a real air-data computer
  const vd = (accN * an + accE * ae + accD * ad) / V
  s.vdot += (vd - s.vdot) * Math.min(1, dt / 0.5)
  // Specific force: what an accelerometer strapped to the airframe feels
  s.force[0] = fx / A.mass; s.force[1] = fy / A.mass; s.force[2] = fz / A.mass
  s.nz = -fz / (A.mass * G)
  s.onGround = touching > 0
  s.wheelsDown = touching
  s.agl = agl
  s.stalled = sigma > 0.5 && V > 15
  s.prop += (4 + 180 * Math.min(1, 0.25 + s.power)) * dt * (s.engineOn || V > 20 ? 1 : 0)
  s.t += dt
  return s
}
