// A test rig: one airframe with perfect navigation, for lessons that isolate a single layer.
import { createState, step, DT } from '../sim/dynamics.js'
import { KT, iasToTas } from '../sim/aircraft.js'
import { createAutopilot, totalEnergy } from '../control/autopilot.js'

export class Rig {
  constructor({ n = 0, e = 0, h = 1200, psi = 0, ias = 110, power = 0.5, flap = 0, wind = [0, 0, 0] } = {}) {
    const tas = iasToTas(ias * KT, h)
    this.s = createState({ n, e, h, psi, tas, theta: 0.04, power, flap, wind })
    this.env = { wind, ground: () => -1e5 }
    this.ap = createAutopilot(); this.ap.throttle = power; this.ap.iThrottle = 0; this.ap.out.flap = flap
    this.h0 = h; this.vRef = tas; this.theta = 0.04; this.tick = 0; this.log = []
  }
  /** Hold altitude and speed; returns the pitch command. */
  hold(dt, extra = {}) { return (this.theta = totalEnergy(this.ap, this.s, { hRef: this.h0, vRef: this.vRef, ...extra }, dt)) }
  /** Advance with a controller called at 60 Hz. */
  run(seconds, control, record = null, every = 12) {
    const steps = Math.round(seconds / DT)
    for (let i = 0; i < steps; i++) {
      if (this.tick % 2 === 0) control(this.s, this.ap, DT * 2)
      step(this.s, this.ap.out, this.env, DT)
      if (record && this.tick % every === 0) this.log.push(record(this.s, this.ap))
      this.tick++
    }
    return this
  }
}

/** Snapshot of everything the airplane model needs to be drawn later. */
export const frame = (s, t0 = 0) => ({ t: s.t - t0, n: s.n, e: s.e, h: s.h, q: s.q.slice(), psi: s.psi, phi: s.phi, theta: s.theta, da: s.da, de: s.de, dr: s.dr, flap: s.flap, power: s.power, engineOn: true, tas: s.tas, ias: s.ias, gs: s.gs, vu: s.vu, wheelsDown: 0 })

/** Interpolate recorded frames at time t. */
export function at(frames, t) {
  if (t <= frames[0].t) return frames[0]
  const last = frames[frames.length - 1]
  if (t >= last.t) return last
  const dt = (last.t - frames[0].t) / (frames.length - 1), i = Math.min(frames.length - 2, Math.floor((t - frames[0].t) / dt)), a = frames[i], b = frames[i + 1], u = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)))
  const mix = (k) => a[k] + (b[k] - a[k]) * u, dot = a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3], sign = dot < 0 ? -1 : 1
  const q = a.q.map((x, j) => x * (1 - u) + sign * b.q[j] * u), m = Math.hypot(...q)
  return { ...a, t, n: mix('n'), e: mix('e'), h: mix('h'), phi: mix('phi'), theta: mix('theta'), da: mix('da'), de: mix('de'), dr: mix('dr'), psi: b.psi, q: q.map((x) => x / m) }
}
