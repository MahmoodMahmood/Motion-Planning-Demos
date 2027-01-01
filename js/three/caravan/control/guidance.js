// Lateral guidance: from "where is the path?" to "how far should the airplane bank?"
// Every law returns a bank command. Setting the same response time T gives all of them the same
// linear behaviour near the path, so differences on screen come from the idea, not the tuning.
import { G, clamp, wrapPi } from '../sim/aircraft.js'
import { project, sample } from '../plan/path.js'

export const createGuidance = () => ({ s: null, integral: 0, target: null, xte: 0, courseError: 0, law: 'l1' })

export const LAWS = {
  /** L1 (Park, Deyst and How): fly the circular arc that meets the path a fixed distance ahead. */
  l1(nav, path, st, T) {
    const L1 = Math.max(60, nav.gs * T)
    let s = st.p.s
    // Walk forward until the path leaves the circle of radius L1 around the airplane
    for (let i = 0; i < 400; i++) {
      const q = sample(path, s)
      if (Math.hypot(q.n - nav.n, q.e - nav.e) >= L1 && s > st.p.s) break
      s += 15
    }
    const q = sample(path, s), bearing = Math.atan2(q.e - nav.e, q.n - nav.n)
    st.target = q
    const eta = clamp(wrapPi(bearing - st.course), -Math.PI / 2, Math.PI / 2)
    return 2 * nav.gs * nav.gs / L1 * Math.sin(eta)
  },

  /** Vector field: every point in space has a desired course that funnels onto the path. */
  vectorField(nav, path, st, T) {
    const k = 1 / (nav.gs * T * 0.5), p = st.p, entry = 70 * Math.PI / 180
    const wanted = p.psi - entry * (2 / Math.PI) * Math.atan(k * p.xte * Math.PI / 2 / entry)
    st.target = null
    // Feed the path's own curvature forward, then close the loop on course error
    return nav.gs * (nav.gs * p.kappa + (2 / T) * wrapPi(wanted - st.course))
  },

  /** Stanley, the DARPA Grand Challenge car's law: path heading plus arctangent of the offset. */
  stanley(nav, path, st, T) {
    const p = st.p
    st.target = null
    const wanted = p.psi - Math.atan2(p.xte * 1.0, nav.gs * T * 0.5)
    return nav.gs * (2 / T) * wrapPi(wanted - st.course)
  },

  /** PID on cross-track error. Knows how far off it is, but not that a turn is coming. */
  pid(nav, path, st, T, dt) {
    const p = st.p, w = Math.SQRT2 / T
    const rate = nav.gs * Math.sin(wrapPi(st.course - p.psi))
    st.integral = clamp(st.integral + p.xte * dt, -900, 900)
    st.target = null
    return -(w * w * p.xte + 1.414 * w * rate + 0.06 * w * w * w * st.integral)
  },
}

/**
 * One guidance update.
 * options: law, T (response time, s), limit (bank limit, rad), useHeading (ignore wind drift)
 */
export function guide(nav, path, st, { law = 'l1', T = 6, limit = 0.52, useHeading = false } = {}, dt = 0.05) {
  st.p = project(path, nav.n, nav.e, st.s)
  st.s = st.p.s
  st.xte = st.p.xte
  // Where the airplane is going (track) is not where it points (heading) when the wind blows
  st.course = useHeading ? nav.psi : nav.track
  st.courseError = wrapPi(st.course - st.p.psi)
  const accel = LAWS[law](nav, path, st, T, dt)
  st.accel = accel
  st.bank = clamp(Math.atan(accel / G), -limit, limit)
  return st.bank
}
