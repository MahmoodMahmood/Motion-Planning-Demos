// Cessna 208B Grand Caravan: the numbers every layer of the flight software shares.
//
// Published figures used to calibrate the model: wing 25.96 m2 / 15.87 m span, 8,750 lb max
// takeoff weight, 675 shp PT6A-114A, 61 kt landing-configuration stall, 975 fpm sea-level climb,
// 1,365 ft takeoff ground roll, 184 kt cruise at 10,000 ft, 175 KCAS VMO. The stability
// derivatives are textbook-style estimates for this class of airplane, not Cessna data.

export const G = 9.80665
export const DEG = Math.PI / 180
export const KT = 0.514444
export const FT = 0.3048
export const FPM = FT / 60
export const RHO0 = 1.225

export const AIRFRAME = {
  mass: 3969, // kg (8,750 lb)
  S: 25.96, // wing area, m2
  b: 15.87, // span, m
  c: 1.69, // mean chord, m
  Ixx: 15600, Iyy: 23000, Izz: 31000, // kg m2, from radius-of-gyration estimates

  // Lift and drag
  CL0: 0.35, CLa: 5.2, CLq: 7.0, CLde: 0.42,
  alphaStall: 13.0 * DEG,
  CD0: 0.035, K: 0.041,
  // Pitch
  Cm0: 0.05, Cma: -1.1, Cmq: -18, Cmde: -1.4,
  // Side force, roll, yaw. Positive aileron rolls right, positive rudder yaws right.
  CYb: -0.55, CYdr: -0.17,
  Clb: -0.085, Clp: -0.5, Clr: 0.13, Clda: 0.16, Cldr: -0.01,
  Cnb: 0.075, Cnp: -0.03, Cnr: -0.12, Cnda: -0.012, Cndr: 0.07,

  // Engine: 675 shp through a constant-speed propeller. Thrust = eta * P / sqrt(V^2 + v0^2).
  propPower: 503400 * 0.83,
  propV0: 42,
  spoolTau: 1.4,

  maxDe: 22 * DEG, maxDa: 20 * DEG, maxDr: 22 * DEG,
  surfaceTau: 0.07, flapRate: 3.0, // deg/s

  // Tricycle gear, metres from the centre of gravity (forward, right, down)
  gear: [
    { x: 3.05, y: 0, z: 1.85, k: 62000, c: 9000, steer: true, brake: 0 },
    { x: -0.5, y: -1.78, z: 1.85, k: 150000, c: 17000, steer: false, brake: 1 },
    { x: -0.5, y: 1.78, z: 1.85, k: 150000, c: 17000, steer: false, brake: 1 },
  ],
}

// Operating speeds in knots indicated, at maximum weight.
export const SPEEDS = {
  rotate: 72,
  initialClimb: 87,
  climb: 104,
  cruise: 150,
  descent: 145,
  approach: 100,
  final: 80,
  glide: 95,
  vmo: 175,
  vfe: { 10: 175, 20: 150, 30: 125 },
}

const FLAPS = [0, 10, 20, 30]
const FLAP_CL = [0, 0.34, 0.66, 0.95]
const FLAP_CD = [0, 0.010, 0.030, 0.068]
const FLAP_CM = [0, 0.010, 0.016, 0.020]

function table(xs, ys, x) {
  if (x <= xs[0]) return ys[0]
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1])
  }
  return ys[ys.length - 1]
}
export const flapLift = (deg) => table(FLAPS, FLAP_CL, deg)
export const flapDrag = (deg) => table(FLAPS, FLAP_CD, deg)
export const flapMoment = (deg) => table(FLAPS, FLAP_CM, deg)

export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x)
export const lerp = (a, b, t) => a + (b - a) * t
export const wrapPi = (a) => {
  a = (a + Math.PI) % (2 * Math.PI)
  return a < 0 ? a + Math.PI : a - Math.PI
}
export const wrap2Pi = (a) => {
  a %= 2 * Math.PI
  return a < 0 ? a + 2 * Math.PI : a
}

/** ISA air density, valid in the troposphere. */
export const airDensity = (h) => RHO0 * Math.pow(1 - 2.25577e-5 * clamp(h, -500, 10000), 4.2559)
export const iasToTas = (ias, h) => ias * Math.sqrt(RHO0 / airDensity(h))
export const tasToIas = (tas, h) => tas * Math.sqrt(airDensity(h) / RHO0)

/** Indicated stall speed (m/s) for a flap setting and load factor. */
export function stallSpeed(flap = 0, loadFactor = 1, mass = AIRFRAME.mass) {
  const clMax = AIRFRAME.CL0 + AIRFRAME.CLa * AIRFRAME.alphaStall + flapLift(flap)
  return Math.sqrt(2 * mass * G * loadFactor / (RHO0 * AIRFRAME.S * clMax))
}

export const loadFactor = (bank) => 1 / Math.cos(bank)
/** Level, coordinated, no-wind turn radius (m). */
export const turnRadius = (tas, bank) => tas * tas / (G * Math.tan(bank))
export const bankForRadius = (tas, radius) => Math.atan(tas * tas / (G * radius))

export function maxThrust(tas) {
  const A = AIRFRAME
  return A.propPower / Math.sqrt(tas * tas + A.propV0 * A.propV0)
}

/** Drag (N) in steady flight at a load factor. */
export function steadyDrag(tas, h, flap = 0, n = 1) {
  const A = AIRFRAME
  const q = 0.5 * airDensity(h) * tas * tas
  const cl = n * A.mass * G / (q * A.S)
  return q * A.S * (A.CD0 + flapDrag(flap) + A.K * cl * cl)
}

/** Best sustained climb gradient (rise over distance flown through the air). */
export function climbGradient(tas, h, flap = 0, throttle = 1, n = 1) {
  return (throttle * maxThrust(tas) - steadyDrag(tas, h, flap, n)) / (AIRFRAME.mass * G)
}

/** Angle of attack that carries n times the weight. */
export function trimAlpha(tas, h, flap = 0, n = 1) {
  const A = AIRFRAME
  const q = 0.5 * airDensity(h) * Math.max(tas, 20) ** 2
  return clamp((n * A.mass * G / (q * A.S) - A.CL0 - flapLift(flap)) / A.CLa, -0.12, A.alphaStall)
}
