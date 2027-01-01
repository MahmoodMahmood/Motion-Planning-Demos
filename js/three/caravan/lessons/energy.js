import { stallSpeed, iasToTas } from '../sim/aircraft.js'
import { attitude, totalEnergy, separateLoops } from '../control/autopilot.js'
import { Rig, frame } from './rig.js'
import { COMPARE, DEG, FT, KT, Replay, minus } from './common.js'

const H = 1900
const TASKS = {
  climb: { label: 'Climb 1,000 ft', dh: 1000, v0: 104, v1: 104 }, descend: { label: 'Descend 1,000 ft', dh: -1000, v0: 130, v1: 130 },
  slow: { label: 'Slow to 90 kt', dh: 0, v0: 130, v1: 90 }, fast: { label: 'Speed up to 140 kt', dh: 0, v0: 95, v1: 140 },
}
const ROOM = 1100 // metres of height below the start before the test ends in the ground

export function energyTest(kind, task, { protection = true, offset = 0, seconds = 110 } = {}) {
  const { dh, v0, v1 } = TASKS[task], rig = new Rig({ n: 2500, e: -11500 + offset, h: H, ias: v0 })
  const steer = (s, ap, theta, dt) => attitude(ap, s, { phi: 0, theta }, {}, dt)
  rig.run(8, (s, ap, dt) => steer(s, ap, rig.hold(dt), dt)) // settle in level flight first
  const h0 = rig.s.h, t0 = rig.s.t
  // Hand over without a bump: start the simple loops' integrators at the current trim
  rig.ap.iSpeed = rig.s.power - 0.35; rig.ap.iAlt = rig.s.theta - 0.03
  let vRef = rig.s.tas, over = null, stalled = false
  const goal = (h) => iasToTas(v1 * KT, h)
  for (let left = seconds; left > 0 && !over; left--) {
    rig.run(1, (s, ap, dt) => {
      const g = goal(s.h); vRef += Math.max(-0.6 * dt, Math.min(0.6 * dt, g - vRef)) // the same speed ramp for both
      const o = { hRef: h0 + dh * FT, vRef }
      steer(s, ap, kind === 'total' ? totalEnergy(ap, s, o, dt) : separateLoops(ap, s, { ...o, protection }, dt), dt)
      stalled ||= s.stalled
    }, (s) => ({ ...frame(s, t0), up: (s.h - h0) / FT, kt: s.ias / KT }), 12)
    if (rig.s.h < H - ROOM) over = 'ground'
  }
  const log = rig.log, bad = log.filter((f) => Math.abs(f.up - dh) > 40 || Math.abs(f.kt - v1) > 4)
  return { frames: log, stalled, over, slowest: Math.min(...log.map((f) => f.kt)), settle: over ? null : bad.length ? bad[bad.length - 1].t : 0,
    speedError: Math.max(...log.map((f) => (v0 === v1 ? Math.abs(f.kt - v1) : 0))), heightError: dh ? 0 : Math.max(...log.map((f) => Math.abs(f.up))) }
}

export default {
  id: 'energy', part: 'Control', name: 'Energy control', title: 'Height is speed you saved earlier',
  setup(ctx) {
    const { panel } = ctx, state = { task: 'climb', protection: true }
    let heights, speeds, table, verdict
    panel.text('Pull the nose up and the airplane climbs, and slows down. Add power and it speeds up, or climbs. Pitch and power both change both. A controller that pretends otherwise ends up fighting itself.', 'lead')
    const replay = new Replay(ctx, { camera: { distance: 170, from: 62, pitch: 5 }, speed: 4, centre: true }); replay.steady = 0
    panel.controls(() => {
      panel.choice({ label: 'Task', value: state.task, options: Object.entries(TASKS).map(([value, t]) => ({ value, label: t.label })), onChange: (v) => { state.task = v; fly(true) } })
      panel.toggle({ label: 'Stall protection on the separate loops', value: true, onChange: (v) => { state.protection = v; fly(true) } })
      verdict = panel.verdict()
    })
    const series = [{ name: 'Total energy', color: COMPARE[0].color }, { name: 'Separate loops', color: COMPARE[1].color }]
    speeds = panel.chart({ title: 'Airspeed', x: 'seconds', y: 'kt', height: 170, series })
    heights = panel.chart({ title: 'Height above the start', x: 'seconds', y: 'ft', height: 170, series })
    table = panel.table(['Controller', 'Slowest', 'Settled after'], [1, 2])
    function fly(restart = false) {
      const t = TASKS[state.task], a = energyTest('total', state.task, { offset: -14 }), b = energyTest('separate', state.task, { protection: state.protection, offset: 14 })
      // Draw them side by side at the same distance flown, so that only height differs on screen
      const beside = b.frames.map((f, i) => ({ ...f, n: (a.frames[i] || f).n }))
      replay.set([{ frames: a.frames, color: COMPARE[0].hex, name: 'Total energy' }, { frames: beside, color: COMPARE[1].hex, name: 'Separate loops' }], { restart })
      const vs = stallSpeed(0) / KT, all = [...a.frames, ...b.frames], end = 110, pad = (lo, hi, m) => [Math.min(lo, ...all.map((f) => f[m])), Math.max(hi, ...all.map((f) => f[m]))]
      const [v0, v1] = pad(75, 110, 'kt'), [h0, h1] = pad(-60, 60, 'up')
      speeds.set([a, b].map((r) => r.frames.map((f) => [f.t, f.kt])), { x: [0, end], y: [Math.floor(v0 / 5) * 5 - 5, Math.min(200, v1 + 5)], refs: [{ y: t.v1, label: 'Wanted', color: '#b4236e', below: true }, { y: vs, label: 'Stall', color: '#c4302b', below: true }] })
      heights.set([a, b].map((r) => r.frames.map((f) => [f.t, f.up])), { x: [0, end], y: [h0 - 20, h1 + 20], refs: [{ y: t.dh, label: 'Wanted', color: '#b4236e' }] })
      table([['Total energy', a], ['Separate loops', b]].map(([n, r]) => [n, r.stalled ? 'Stalled' : `${r.slowest.toFixed(0)} kt`, r.over ? 'Hit the ground' : r.settle > end - 2 ? 'Did not settle' : `${r.settle.toFixed(0)} s`]))
      if (b.over || b.stalled) verdict('The height loop kept raising the nose and nobody told it the engine had nothing left. The wing stalled. With protection off, this simple design is one ordinary climb away from an accident.', 'bad')
      else if (state.task === 'climb') verdict(`The separate loops trade ${(t.v0 - b.slowest).toFixed(0)} kt of speed for climb, and only the stall protection stops them there. Total energy control keeps its speed and accepts the climb rate that the engine can pay for.`, 'warn')
      else if (a.settle < b.settle - 3) verdict(`Total energy control settles in ${a.settle.toFixed(0)} s. The separate loops take ${b.settle > end - 2 ? 'longer than this test' : `${b.settle.toFixed(0)} s`}, because each one keeps disturbing the other.`, 'good')
      else if (b.settle < a.settle - 3) verdict(`Here the simple split does as well or better: it settles in ${b.settle.toFixed(0)} s against ${a.settle.toFixed(0)} s. With plenty of power in hand, coupling matters less.`, 'warn')
      else verdict('Both manage this one. The difference shows when power runs out.', 'good')
    }
    fly()
    panel.text('The two airplanes are drawn side by side, so the gap you see between them is height.')

    panel.heading('Add, or trade')
    panel.formula('<var>E</var> = ½<var>mV</var><sup>2</sup> + <var>mgh</var>', 'The engine adds energy. Drag removes it. The elevator only moves it between speed and height.')
    panel.text('So give each control the one thing it can do. <b>Throttle</b> follows the total: too low and too slow means more power. Too low but too fast means leave it alone. <b>Elevator</b> follows the balance: too high and too slow means lower the nose.')
    panel.formula('throttle ← γ<sub>err</sub> + <var>a</var><sub>err</sub>/<var>g</var> &nbsp; &nbsp; elevator ← γ<sub>err</sub> − <var>a</var><sub>err</sub>/<var>g</var>', 'γ is the climb angle and <var>a</var> the acceleration along the path. The sum of the two errors goes to the engine, the difference to the elevator.')
    panel.heading('Protection comes last, and wins')
    panel.text('Whatever the loops above ask for, the last step checks the angle of attack. It never commands the wing within 3° of the stall. It sits below everything else on purpose, so that no planner, pilot or bug can get around it.')
    panel.rules([
      '<b>Speed first when power runs out.</b> A shallower climb is a disappointment. A stall is an accident. Decide the priority on purpose, in code.',
      '<b>Work out what is possible before commanding it.</b> The climb angle here is capped by thrust minus drag, so impossible requests turn into slower ones.',
      '<b>Feed forward what you know.</b> On a 3° glideslope the sink rate is known in advance. Command it, and leave feedback the small remainder.',
      '<b>Test each loop at its limits.</b> Almost any controller works in the middle of the envelope. This one differs from the naive one only when the throttle is at its stop.',
    ])
    panel.code('Total energy control', `
const accel = clamp(k * (vRef - V), -limit, limit) / G
const gammaMax = (thrustMax - drag) / weight - accel   // what is left
const gamma = Math.min(wantedClimb / V, gammaMax)      // speed has priority

const total   = (gamma - nav.gamma) + (accel - nav.vdot / G)
const balance = (gamma - nav.gamma) - (accel - nav.vdot / G)

throttle = (drag / weight + gamma + accel + PI(total)) / thrustMax
pitch    = trim(V) + gamma + PI(balance)
pitch    = Math.min(pitch, nav.gamma + stallAngle - 3 * DEG)`, 'control/autopilot.js')
  },
}
