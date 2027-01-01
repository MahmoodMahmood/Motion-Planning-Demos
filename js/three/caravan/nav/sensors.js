// What the airplane can actually measure. Every instrument is wrong in its own way.
import { DEG, wrapPi } from '../sim/aircraft.js'
import { rng, gaussian } from '../sim/world.js'

export const SENSOR_SPEC = {
  imu: { rate: 120, gyroNoise: 0.02 * DEG, gyroBias: 0.012 * DEG, accelNoise: 0.02, accelBias: 0.02 },
  gps: { rate: 5, drift: 1.4, driftTau: 60, white: 0.7, vertical: 1.7, velocity: 0.08 },
  baro: { rate: 5, noise: 0.6, bias: 2.0 },
  air: { rate: 10, noise: 0.45 },
  compass: { rate: 5, noise: 1.2 * DEG, bias: 0.4 * DEG },
  radar: { rate: 20, noise: 0.12, ceiling: 760 },
  // Instrument landing system: beams from the runway itself, sharper the closer you get
  ils: { rate: 5, noise: 0.03 * DEG, range: 16000, width: 9 * DEG, slope: 3 * DEG },
}

export class Sensors {
  constructor({ seed = 21, scale = 1 } = {}) {
    this.random = rng(seed)
    this.scale = scale // multiplies every error, so a lesson can make the instruments worse
    this.gps = { mode: 'ok', fix: null, error: [0, 0, 0], jump: [0, 0] }
    const g = () => gaussian(this.random)
    const spec = SENSOR_SPEC
    this.bias = {
      gyro: [g(), g(), g()].map((x) => x * spec.imu.gyroBias),
      accel: [g(), g(), g()].map((x) => x * spec.imu.accelBias),
      baro: (this.random() < 0.5 ? -1 : 1) * spec.baro.bias,
      compass: g() * spec.compass.bias,
    }
    this.clock = 0
    this.next = { gps: 0, baro: 0, air: 0, compass: 0, radar: 0, ils: 0 }
    this.ils = null // { n, e, h, psi } of the aim point of the tuned runway
    this.radarAlt = null
  }

  /** IMU sample: body rates (rad/s) and specific force (m/s2). */
  imu(s) {
    const k = this.scale, { gyroNoise, accelNoise } = SENSOR_SPEC.imu, g = () => gaussian(this.random), b = this.bias
    return {
      gyro: [s.p + k * (b.gyro[0] + gyroNoise * g()), s.qr + k * (b.gyro[1] + gyroNoise * g()), s.r + k * (b.gyro[2] + gyroNoise * g())],
      accel: [s.force[0] + k * (b.accel[0] + accelNoise * g()), s.force[1] + k * (b.accel[1] + accelNoise * g()), s.force[2] + k * (b.accel[2] + accelNoise * g())],
    }
  }

  /** Slower instruments. Returns only the ones that produced a new reading this step. */
  sample(s, dt) {
    this.clock += dt
    const out = {}, k = this.scale, g = () => gaussian(this.random), t = this.clock, sp = SENSOR_SPEC
    const due = (name) => { if (t < this.next[name]) return false; this.next[name] = t + 1 / sp[name].rate - dt / 2; return true }
    if (due('gps')) {
      const a = 1 / sp.gps.rate / sp.gps.driftTau, e = this.gps.error
      for (let i = 0; i < 3; i++) e[i] += -a * e[i] + Math.sqrt(2 * a) * sp.gps.drift * (i === 2 ? sp.gps.vertical : 1) * g()
      if (this.gps.mode !== 'lost') {
        const w = sp.gps.white
        out.gps = this.gps.fix = {
          n: s.n + k * (e[0] + w * g()) + this.gps.jump[0], e: s.e + k * (e[1] + w * g()) + this.gps.jump[1], h: s.h + k * (e[2] + w * sp.gps.vertical * g()),
          vn: s.vn + k * sp.gps.velocity * g(), ve: s.ve + k * sp.gps.velocity * g(), vu: s.vu + k * sp.gps.velocity * 1.5 * g(),
        }
      }
    }
    if (due('baro')) out.baro = s.h + k * (this.bias.baro + sp.baro.noise * g())
    if (due('air')) out.air = Math.max(0, s.tas + k * sp.air.noise * g())
    if (due('compass')) out.compass = s.psi + k * (this.bias.compass + sp.compass.noise * g())
    if (this.ils && due('ils')) {
      const r = this.ils, dn = s.n - r.n, de = s.e - r.e
      const along = -(dn * Math.cos(r.psi) + de * Math.sin(r.psi)), right = -dn * Math.sin(r.psi) + de * Math.cos(r.psi)
      if (along > 250 && along < sp.ils.range && Math.abs(Math.atan2(right, along)) < sp.ils.width && Math.abs(wrapPi(s.psi - r.psi)) < 1.2) {
        const sigma = k * sp.ils.noise
        out.ils = { along, psi: r.psi, n: r.n, e: r.e, h: r.h, right: right + along * sigma * g(), up: s.h - r.h + along * sigma * g(), dme: along + k * 12 * g() }
      }
    }
    if (due('radar')) out.radar = this.radarAlt = s.agl < sp.radar.ceiling ? s.agl + k * sp.radar.noise * g() : null
    return out
  }
}
