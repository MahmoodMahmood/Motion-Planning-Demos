import { iasToTas, turnRadius } from '../sim/aircraft.js'
import { makePath } from '../plan/path.js'
import { filletTurns } from '../plan/smooth.js'
import { createGuidance, guide } from '../control/guidance.js'
import { attitude } from '../control/autopilot.js'
import { Line } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { Rig, frame, at } from './rig.js'
import { COMPARE, DEG, KT, Replay, compass } from './common.js'

const H = 1250, IAS = 120, N0 = 1500, E0 = -17800
const NAMES = { l1: 'L1', vectorField: 'Vector field', stanley: 'Stanley', pid: 'PID' }
const corners = [[0, -3500], [0, 0], [3200, 1200], [3200, 4200], [-200, 6200], [-200, 8200]].map(([n, e]) => ({ n: n + N0, e: e + E0, h: H }))
const path = makePath(filletTurns(corners, turnRadius(iasToTas(IAS * KT, H) + 6, 25 * DEG) * 1.02, 30).map((p) => ({ ...p, h: H })), 20)

/** Fly one law along the course; the airframe and inner loops are identical for all of them. */
export function follow(law, { T = 6, wind = 0, from = 0, useHeading = false, seconds = 215 } = {}) {
  const w = [-wind * KT * Math.cos(from * DEG), -wind * KT * Math.sin(from * DEG), 0], g = createGuidance()
  const rig = new Rig({ n: N0 + 260, e: E0 - 3400, h: H, psi: 90 * DEG, ias: IAS, wind: w })
  let phi = 0, k = 0
  rig.run(seconds, (s, ap, dt) => {
    if (k++ % 3 === 0) phi = guide(s, path, g, { law, T, useHeading }, dt * 3) // guidance at 20 Hz
    attitude(ap, s, { phi, theta: rig.hold(dt) }, {}, dt) // attitude at 60 Hz
  }, (s) => ({ ...frame(s), s: g.s, xte: g.xte, bank: s.phi, target: g.target && { n: g.target.n, e: g.target.e } }), 24)
  // Score it after the join, and before the end of the course
  const scored = rig.log.filter((f) => f.t > 40 && f.s < path.length - 200), n = scored.length || 1
  const max = Math.max(0, ...scored.map((f) => Math.abs(f.xte)))
  return { frames: rig.log, max, rms: Math.sqrt(scored.reduce((a, f) => a + f.xte ** 2, 0) / n), lost: max > 600 }
}

export default {
  id: 'following', part: 'Guidance', name: 'Path following', title: 'Four ways to stay on a line',
  setup(ctx) {
    const { panel, stage, group } = ctx, state = { T: 6, wind: 20, from: 0, useHeading: false }
    const line = new Line(COLORS.magenta, 4), aim = new Line(COLORS.blue, 2, { dashed: true }); group.add(line.object, aim.object)
    line.set(Array.from({ length: path.count }, (_, i) => ({ n: path.n[i], e: path.e[i], h: H - 1.5 })))
    let chart, table, verdict, results = {}, wait = null
    panel.text('The route is planned. Now, twenty times a second, turn “where am I compared to the line?” into “how far should I bank?”. Four airplanes fly the same course, each with a different answer.', 'lead')
    const replay = new Replay(ctx, { camera: { distance: 210, from: 28, pitch: 24 }, map: { target: v3(N0 + 1400, E0 + 3000, H), distance: 16500, from: 180, pitch: 66 }, speed: 4, onTime: (t) => {
      const f = results.l1 && at(results.l1.frames, t); aim.set(f?.target ? [{ n: f.n, e: f.e, h: f.h }, { ...f.target, h: H }] : [])
    } })
    panel.controls(() => {
      const s = (label, key, min, max, step, format) => panel.slider({ label, min, max, step, value: state[key], format, onInput: (v) => { state[key] = v; later() } })
      s('Response time', 'T', 2, 14, 0.5, (v) => `${v} s`); s('Wind speed', 'wind', 0, 40, 1, (v) => `${v} kt`); s('Wind from', 'from', 0, 359, 1, compass)
      panel.toggle({ label: 'Mistake: steer by heading, not track', value: false, onChange: (v) => { state.useHeading = v; later() } })
      verdict = panel.verdict()
    })
    chart = panel.chart({ title: 'Distance from the line', x: 'seconds', y: 'm, right is positive', height: 210, series: Object.keys(NAMES).map((k, i) => ({ name: NAMES[k], color: COMPARE[i].color, dashed: COMPARE[i].dashed })) })
    table = panel.table(['Law', 'Worst', 'Typical'], [1, 2])
    const later = () => { clearTimeout(wait); wait = setTimeout(fly, 90) }
    ctx.onClose(() => clearTimeout(wait))
    function fly() {
      results = Object.fromEntries(Object.keys(NAMES).map((k) => [k, follow(k, state)]))
      replay.set(Object.keys(NAMES).map((k, i) => ({ frames: results[k].frames, color: COMPARE[i].hex, name: NAMES[k] })))
      const worst = Math.max(...Object.values(results).map((r) => r.max)), span = Math.min(900, Math.max(100, worst * 1.1))
      chart.set(Object.values(results).map((r) => r.frames.map((f) => [f.t, Math.max(-span, Math.min(span, f.xte))])), { x: [0, 215], y: [-span, span], refs: [{ y: 0 }] })
      const m = (v) => (v > 600 ? 'Lost it' : `${v.toFixed(0)} m`)
      table(Object.keys(NAMES).map((k) => [NAMES[k], m(results[k].max), results[k].lost ? '–' : `${results[k].rms.toFixed(0)} m`]))
      const lost = Object.values(results).filter((r) => r.lost).length, best = Object.keys(NAMES).reduce((a, b) => (results[a].rms < results[b].rms ? a : b))
      if (lost) verdict(`${lost === 4 ? 'All four' : lost} lost the line. Guidance is asking for corrections faster than the airplane can roll, so each one arrives late and makes the next error bigger.`, 'bad')
      else if (state.useHeading && state.wind > 5) verdict('The nose points along the line while the wind pushes the airplane off it. Compare the errors with the switch off.', 'bad')
      else if (state.T > 10) verdict('Smooth and slow. Every law now cuts or overshoots the corners.', 'warn')
      else verdict(`All four hold the line. ${NAMES[best]} is closest, typically within ${Math.max(1, Math.round(results[best].rms))} m.`, 'good')
    }
    fly()

    panel.text('The dashed blue line is the point L1 is steering for. Switch to the map to see the whole course.')
    panel.heading('What each one knows')
    panel.table(['Law', 'Idea', 'Weak spot'])([
      ['L1', 'Fly the arc that meets the line a fixed time ahead', 'Cuts corners when it looks too far ahead'],
      ['Vector field', 'Every point in space has a best course to fly', 'Needs the curvature of the path'],
      ['Stanley', 'Aim along the path, plus a correction for offset', 'Built for cars; lags in steady turns'],
      ['PID', 'Push back in proportion to the offset', 'Cannot see a turn coming'],
    ])
    panel.formula('<var>a</var> = 2 <var>V</var><sup>2</sup> / <var>L</var><sub>1</sub> · sin η &nbsp; &nbsp; φ = atan(<var>a</var> / <var>g</var>)', 'L1 guidance. η is the angle between the track and the target point. Bank turns that sideways acceleration into a turn.')
    panel.text('L1 and the vector field do best because they use the shape of the path ahead. The other two wait for an error and then react to it. L1 is the one flying the full mission in this course.')
    panel.rules([
      '<b>Steer the track, not the heading.</b> The path is drawn on the ground, so close the loop on motion over the ground. The wind then takes care of itself.',
      '<b>Keep loops apart.</b> Guidance should be several times slower than the bank loop beneath it. Below about 4 seconds here, it is not.',
      '<b>Scale the look-ahead with ground speed.</b> A fixed distance that is calm at 80 kt is nervous at 150.',
      '<b>Search for the nearest point locally.</b> If the path crosses itself, a global search can jump to the wrong leg.',
    ])
    panel.code('L1 guidance', `
const L1 = groundSpeed * T                   // look ahead T seconds
const target = firstPointBeyond(path, position, L1)

const bearing = Math.atan2(target.e - nav.e, target.n - nav.n)
const eta = clamp(wrapPi(bearing - nav.track), -PI / 2, PI / 2)

const accel = 2 * groundSpeed ** 2 / L1 * Math.sin(eta)
return clamp(Math.atan(accel / G), -limit, limit)   // bank command`, 'control/guidance.js')
  },
}
