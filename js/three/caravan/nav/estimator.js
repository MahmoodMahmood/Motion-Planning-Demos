// Inertial navigation corrected by a Kalman filter (an error-state EKF).
//
// Predict, 120 times a second: integrate gyros and accelerometers into attitude, velocity, position.
// Correct, whenever a sensor reports: compare prediction with measurement, and move the estimate
// towards the measurement by an amount set by how uncertain each one is.
//
// Error state, 17 entries:
//   0-2 position (north, east, down)   3-5 velocity   6-8 attitude   9-11 gyro bias
//   12-14 accelerometer bias           15-16 wind (north, east)
import { G, DEG, clamp, wrapPi, wrap2Pi, tasToIas } from '../sim/aircraft.js'
import { eulerToQuat } from '../sim/dynamics.js'

const N = 17
const PREDICT_EVERY = 6 // covariance runs at 20 Hz; the mean runs at the full IMU rate

export class Estimator {
  constructor(s, { wind = [0, 0], gate = 5, aiding = true } = {}) {
    this.gate = gate // innovations beyond this many standard deviations are rejected
    this.aiding = aiding // false: pure inertial dead reckoning
    this.p = [s.n, s.e, -s.h]
    this.v = [s.vn, s.ve, -s.vu]
    this.q = eulerToQuat(s.phi, s.theta, s.psi)
    this.bg = [0, 0, 0]; this.ba = [0, 0, 0]
    this.w = [wind[0], wind[1]]
    this.P = new Float64Array(N * N)
    const sigma = [2, 2, 3, 0.3, 0.3, 0.3, 0.5 * DEG, 0.5 * DEG, 1.5 * DEG, 0.015 * DEG, 0.015 * DEG, 0.015 * DEG, 0.025, 0.025, 0.025, 4, 4]
    sigma.forEach((x, i) => { this.P[i * N + i] = x * x })
    this.H = new Float64Array(N); this.PH = new Float64Array(N); this.dx = new Float64Array(N); this.A = new Float64Array(9 * N)
    this.tick = 0; this.accSum = [0, 0, 0]
    this.innovation = { gps: 0, baro: 0, air: 0, compass: 0 } // normalised, latest
    this.rejected = 0; this.sinceGps = 0
    this.rates = [0, 0, 0]; this.vdot = 0; this.out = {}
    this.radar = null; this.gpsFault = false; this.gpsAccepted = true; this.onBeam = 0
  }

  rotation() {
    const [w, x, y, z] = this.q
    return [
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ]
  }

  predict(imu, dt) {
    const { gyro, accel } = imu
    const p = gyro[0] - this.bg[0], q = gyro[1] - this.bg[1], r = gyro[2] - this.bg[2]
    this.rates[0] = p; this.rates[1] = q; this.rates[2] = r
    const fx = accel[0] - this.ba[0], fy = accel[1] - this.ba[1], fz = accel[2] - this.ba[2]
    const R = this.rotation()
    const fn = R[0] * fx + R[1] * fy + R[2] * fz, fe = R[3] * fx + R[4] * fy + R[5] * fz, fd = R[6] * fx + R[7] * fy + R[8] * fz
    this.v[0] += fn * dt; this.v[1] += fe * dt; this.v[2] += (fd + G) * dt
    for (let i = 0; i < 3; i++) this.p[i] += this.v[i] * dt
    const [w, x, y, z] = this.q, a = p * dt / 2, b = q * dt / 2, c = r * dt / 2
    const nw = w - x * a - y * b - z * c, nx = x + w * a + y * c - z * b, ny = y + w * b + z * a - x * c, nz = z + w * c + x * b - y * a
    const m = 1 / Math.hypot(nw, nx, ny, nz)
    this.q[0] = nw * m; this.q[1] = nx * m; this.q[2] = ny * m; this.q[3] = nz * m
    // Airspeed rate, for energy control
    const an = this.v[0] - this.w[0], ae = this.v[1] - this.w[1], V = Math.max(1, Math.hypot(an, ae, this.v[2]))
    this.vdot += ((fn * an + fe * ae + (fd + G) * this.v[2]) / V - this.vdot) * Math.min(1, dt / 0.5)
    this.accSum[0] += fn; this.accSum[1] += fe; this.accSum[2] += fd
    this.sinceGps += dt; this.onBeam = Math.max(0, this.onBeam - dt)
    if (++this.tick % PREDICT_EVERY === 0) {
      this.covariance(R, this.accSum[0] / PREDICT_EVERY, this.accSum[1] / PREDICT_EVERY, this.accSum[2] / PREDICT_EVERY, dt * PREDICT_EVERY)
      this.accSum[0] = this.accSum[1] = this.accSum[2] = 0
    }
  }

  // P <- F P F' + Q with F = I + J dt. J is sparse, so only its nonzero entries are multiplied.
  covariance(R, fn, fe, fd, dt) {
    const { P, A } = this
    for (let j = 0; j < N; j++) {
      const c = (i) => P[i * N + j]
      A[j] = c(3); A[N + j] = c(4); A[2 * N + j] = c(5)
      // velocity error rate = -[f x] attitude error - R accelerometer bias error
      A[3 * N + j] = fd * c(7) - fe * c(8) - R[0] * c(12) - R[1] * c(13) - R[2] * c(14)
      A[4 * N + j] = -fd * c(6) + fn * c(8) - R[3] * c(12) - R[4] * c(13) - R[5] * c(14)
      A[5 * N + j] = fe * c(6) - fn * c(7) - R[6] * c(12) - R[7] * c(13) - R[8] * c(14)
      // attitude error rate = -R gyro bias error
      A[6 * N + j] = -R[0] * c(9) - R[1] * c(10) - R[2] * c(11)
      A[7 * N + j] = -R[3] * c(9) - R[4] * c(10) - R[5] * c(11)
      A[8 * N + j] = -R[6] * c(9) - R[7] * c(10) - R[8] * c(11)
    }
    // Second-order term J P J'
    const row = (i, k) => A[i * N + k]
    const AJt = (i, j) => {
      switch (j) {
        case 0: return row(i, 3); case 1: return row(i, 4); case 2: return row(i, 5)
        case 3: return fd * row(i, 7) - fe * row(i, 8) - R[0] * row(i, 12) - R[1] * row(i, 13) - R[2] * row(i, 14)
        case 4: return -fd * row(i, 6) + fn * row(i, 8) - R[3] * row(i, 12) - R[4] * row(i, 13) - R[5] * row(i, 14)
        case 5: return fe * row(i, 6) - fn * row(i, 7) - R[6] * row(i, 12) - R[7] * row(i, 13) - R[8] * row(i, 14)
        case 6: return -R[0] * row(i, 9) - R[1] * row(i, 10) - R[2] * row(i, 11)
        case 7: return -R[3] * row(i, 9) - R[4] * row(i, 10) - R[5] * row(i, 11)
        default: return -R[6] * row(i, 9) - R[7] * row(i, 10) - R[8] * row(i, 11)
      }
    }
    const second = []
    for (let i = 0; i < 9; i++) for (let j = 0; j <= i; j++) second.push(i, j, AJt(i, j) * dt * dt)
    for (let i = 0; i < 9; i++) for (let j = 0; j < N; j++) {
      P[i * N + j] += A[i * N + j] * dt
      P[j * N + i] += A[i * N + j] * dt
    }
    for (let k = 0; k < second.length; k += 3) {
      const i = second[k], j = second[k + 1]
      P[i * N + j] += second[k + 2]
      if (i !== j) P[j * N + i] += second[k + 2]
    }
    const add = (i, q) => { P[i * N + i] += q * dt }
    for (let i = 3; i < 6; i++) add(i, 0.0025)
    for (let i = 6; i < 9; i++) add(i, (0.05 * DEG) ** 2)
    for (let i = 9; i < 12; i++) add(i, 1e-12)
    for (let i = 12; i < 15; i++) add(i, 1e-8)
    for (let i = 15; i < 17; i++) add(i, 0.02)
  }

  /** One scalar measurement: residual = measured - predicted, H = its sensitivity to each error. */
  correct(residual, variance, name, gated = true) {
    const { P, H, PH, dx } = this
    let S = variance
    for (let i = 0; i < N; i++) {
      let sum = 0
      for (let j = 0; j < N; j++) if (H[j] !== 0) sum += P[i * N + j] * H[j]
      PH[i] = sum
    }
    for (let j = 0; j < N; j++) S += H[j] * PH[j]
    const nu = residual / Math.sqrt(S)
    if (name) this.innovation[name] = Math.max(Math.abs(nu), this.innovation[name] * 0.6)
    if (gated && this.gate && Math.abs(nu) > this.gate) { this.rejected++; H.fill(0); return false }
    for (let i = 0; i < N; i++) dx[i] = PH[i] * residual / S
    for (let i = 0; i < N; i++) for (let j = 0; j <= i; j++) {
      P[i * N + j] -= PH[i] * PH[j] / S
      P[j * N + i] = P[i * N + j]
    }
    H.fill(0)
    // Fold the error estimate back into the navigation solution
    for (let i = 0; i < 3; i++) { this.p[i] += dx[i]; this.v[i] += dx[3 + i]; this.bg[i] += dx[9 + i]; this.ba[i] += dx[12 + i] }
    this.w[0] += dx[15]; this.w[1] += dx[16]
    const a = dx[6] / 2, b = dx[7] / 2, c = dx[8] / 2, [w, x, y, z] = this.q
    const nw = w - a * x - b * y - c * z, nx = x + a * w + b * z - c * y, ny = y + b * w + c * x - a * z, nz = z + c * w + a * y - b * x
    const m = 1 / Math.hypot(nw, nx, ny, nz)
    this.q[0] = nw * m; this.q[1] = nx * m; this.q[2] = ny * m; this.q[3] = nz * m
    return true
  }

  update(z) {
    if (z.radar !== undefined) this.radar = z.radar
    if (!this.aiding) return
    const { H, p, v } = this
    if (z.gps) {
      // Check the whole fix before using any of it: a jump shows up in position first
      const f = z.gps, dn = f.n - p[0], de = f.e - p[1], miss = Math.hypot(dn, de)
      const S = (this.P[0] + this.P[N + 1]) / 2 + 9, worst = miss / Math.sqrt(S)
      this.innovation.gps = Math.max(worst, this.innovation.gps * 0.6)
      // Latch a fault. Otherwise our own growing uncertainty would let the bad signal back in later.
      if (this.gate && worst > this.gate) this.gpsFault = true
      else if (this.gpsFault && miss < 45) this.gpsFault = false
      this.gpsAccepted = !this.gpsFault
      if (this.gpsAccepted) {
        H[0] = 1; this.correct(dn, 9)
        H[1] = 1; this.correct(de, 9)
        H[2] = 1; this.correct(-f.h - p[2], 25)
        H[3] = 1; this.correct(f.vn - v[0], 0.04)
        H[4] = 1; this.correct(f.ve - v[1], 0.04)
        H[5] = 1; this.correct(-f.vu - v[2], 0.09)
        this.sinceGps = 0
      } else this.rejected++
    }
    if (z.ils) {
      const r = z.ils, c = Math.cos(r.psi), q = Math.sin(r.psi), dn = p[0] - r.n, de = p[1] - r.e
      const sigma = 1 + r.along * 0.0009
      H[0] = -q; H[1] = c
      if (this.correct(r.right - (-dn * q + de * c), sigma * sigma)) this.onBeam = 2
      H[2] = -1; this.correct(r.up - (-p[2] - r.h), sigma * sigma)
      H[0] = -c; H[1] = -q; this.correct(r.dme - -(dn * c + de * q), 400)
    }
    if (z.baro !== undefined) { H[2] = 1; this.correct(-z.baro - p[2], 25, 'baro') }
    if (z.compass !== undefined) {
      const e = this.euler(), t = Math.tan(e.theta)
      H[6] = t * Math.cos(e.psi); H[7] = t * Math.sin(e.psi); H[8] = 1
      this.correct(wrapPi(z.compass - e.psi), (3 * DEG) ** 2, 'compass')
    }
    if (z.air !== undefined && z.air > 22) {
      const an = v[0] - this.w[0], ae = v[1] - this.w[1], ad = v[2], V = Math.max(5, Math.hypot(an, ae, ad))
      H[3] = an / V; H[4] = ae / V; H[5] = ad / V; H[15] = -an / V; H[16] = -ae / V
      this.correct(z.air - V, 1, 'air')
      // In coordinated flight the air comes from straight ahead. That makes the wind observable.
      const R = this.rotation(), bn = v[0] - this.w[0], be = v[1] - this.w[1], bd = v[2]
      const side = R[1] * bn + R[4] * be + R[7] * bd
      H[3] = R[1]; H[4] = R[4]; H[5] = R[7]; H[15] = -R[1]; H[16] = -R[4]
      H[6] = R[4] * bd - R[7] * be; H[7] = R[7] * bn - R[1] * bd; H[8] = R[1] * be - R[4] * bn
      this.correct(-side, 4)
    }
  }

  euler() {
    const R = this.rotation()
    return { phi: Math.atan2(R[7], R[8]), theta: Math.asin(clamp(-R[6], -1, 1)), psi: wrap2Pi(Math.atan2(R[3], R[0])) }
  }

  /** One-sigma horizontal error ellipse: semi-axes in metres and the bearing of the long one. */
  ellipse() {
    const a = this.P[0], b = this.P[1], c = this.P[N + 1]
    const m = (a + c) / 2, d = Math.sqrt(((a - c) / 2) ** 2 + b * b)
    return { major: Math.sqrt(Math.max(0, m + d)), minor: Math.sqrt(Math.max(0, m - d)), bearing: 0.5 * Math.atan2(2 * b, a - c) }
  }

  /** The estimate in the same shape as the true state, so controllers cannot tell the difference. */
  solution(truth) {
    const { p, v, w, out } = this, e = this.euler(), R = this.rotation()
    const an = v[0] - w[0], ae = v[1] - w[1], ad = v[2]
    const ua = R[0] * an + R[3] * ae + R[6] * ad, va = R[1] * an + R[4] * ae + R[7] * ad, wa = R[2] * an + R[5] * ae + R[8] * ad
    out.t = truth.t
    out.n = p[0]; out.e = p[1]; out.h = -p[2]
    out.vn = v[0]; out.ve = v[1]; out.vu = -v[2]
    out.phi = e.phi; out.theta = e.theta; out.psi = e.psi
    out.p = this.rates[0]; out.qr = this.rates[1]; out.r = this.rates[2]
    out.tas = Math.max(1, Math.hypot(an, ae, ad)); out.ias = tasToIas(out.tas, out.h)
    out.alpha = Math.atan2(wa, Math.max(ua, 0.5)); out.beta = clamp(va / out.tas, -1, 1)
    out.gs = Math.hypot(v[0], v[1]); out.track = out.gs > 1 ? wrap2Pi(Math.atan2(v[1], v[0])) : e.psi
    out.vdot = this.vdot
    // Directly sensed: weight-on-wheels switch, flap and engine positions, radar altimeter
    out.onGround = truth.onGround; out.wheelsDown = truth.wheelsDown
    out.flap = truth.flap; out.power = truth.power; out.engineOn = truth.engineOn; out.nz = truth.nz
    out.agl = this.radar ?? 1000
    return out
  }
}
