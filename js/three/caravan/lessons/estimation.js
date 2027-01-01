import { DEG, KT } from '../sim/aircraft.js'
import { Line } from '../view/overlays.js'
import { COLORS } from '../view/stage.js'
import { buildAirplane } from '../view/airplane.js'
import { COMPARE, compass } from './common.js'
import { wrap2Pi } from '../sim/aircraft.js'

const bell = (mean, sigma) => { const p = []; for (let i = 0; i <= 120; i++) { const x = -20 + i / 3; p.push([x, Math.exp(-0.5 * ((x - mean) / sigma) ** 2) / (sigma * 2.507)]) } return p }

export default {
  id: 'estimation', part: 'Navigation', name: 'State estimation', title: 'Knowing how much you do not know',
  setup(ctx) {
    const { panel, group, stage } = ctx
    let history = [], last = 0, read, chart, verdict, lose, view = null, gate = true, spoofed = false, seen = 0
    panel.text('A Kalman filter keeps two things: a best guess, and an honest estimate of how wrong it could be. That second number decides how much to believe each new measurement.', 'lead')
    const ring = new Line(COLORS.blue, 3), ghost = buildAirplane({ tint: COLORS.blue }), tag = stage.label('Estimate', 'handle'); tag.position.y = 6; ghost.add(tag); group.add(ring.object, ghost)

    const clear = (f) => { history = []; last = f.s.t; spoofed = false; f.t0 = f.s.t; f.estimator.gate = gate ? 5 : null; if (lose) lose.textContent = 'Lose GPS' }
    view = ctx.flight({
      flight: { sensorScale: 1 }, speed: 4, target: false, playing: true,
      prepare: (f) => { f.startAt(9000, 'climb', { ias: 104, power: 0.9 }); f.run(30); clear(f) }, onReset: clear,
      onStep: (f) => {
        if (f.s.t - last < 0.5) return
        last = f.s.t
        const s = f.s, el = f.estimator.ellipse()
        history.push([s.t - f.t0, Math.hypot(f.nav.n - s.n, f.nav.e - s.e), 2 * el.major])
      },
      onRefresh: () => paint(),
    })
    panel.controls(() => {
      const b = panel.buttons([
        { label: 'Lose GPS', onClick: () => { const g = view.flight.sensors.gps; g.mode = g.mode === 'lost' ? 'ok' : 'lost'; lose.textContent = g.mode === 'lost' ? 'Restore GPS' : 'Lose GPS'; view.play(true) } },
        { label: 'Spoof GPS by 400 m', kind: 'danger', onClick: () => { const g = view.flight.sensors.gps; spoofed = !spoofed; g.jump = spoofed ? [280, -285] : [0, 0]; b[1].textContent = spoofed ? 'Stop spoofing' : 'Spoof GPS by 400 m'; view.play(true) } },
      ])
      lose = b[0]
      panel.toggle({ label: 'Reject measurements that make no sense', value: true, onChange: (v) => { gate = v; view.flight.estimator.gate = v ? 5 : null; if (!v) view.flight.estimator.gpsFault = false } })
      read = panel.readouts([['error', 'Actual error'], ['sigma', 'The filter’s 95% bound'], ['nu', 'GPS surprise'], ['wind', 'Wind it worked out'], ['truth', 'True wind']])
      verdict = panel.verdict()
    })
    chart = panel.chart({ title: 'Is the filter honest?', x: 'seconds', y: 'm', height: 180, series: [{ name: 'Actual error', color: '#1a2940' }, { name: '95% bound', color: COMPARE[0].color, dashed: true }] })

    function paint() {
      if (!chart || !history.length) return
      const f = view.flight, e = f.estimator, h = history[history.length - 1], show = (v) => `${v < 10 ? v.toFixed(1) : v.toFixed(0)} m`, w = e.w
      const speed = (a, b) => `${(Math.hypot(a, b) / KT).toFixed(0)} kt from ${compass(wrap2Pi(Math.atan2(-b, -a)) / DEG)}`
      read('error', show(h[1]), h[1] > h[2] * 1.4 ? 'bad' : ''); read('sigma', show(h[2])); read('nu', `${e.innovation.gps.toFixed(1)} σ`, e.innovation.gps > 5 ? 'bad' : '')
      read('wind', speed(w[0], w[1])); read('truth', speed(f.wind.north, f.wind.east))
      const step = Math.ceil(history.length / 400), thin = history.filter((_, i) => i % step === 0)
      chart.set([1, 2].map((k) => thin.map((r) => [r[0], r[k]])), { x: [0, Math.max(30, h[0])], y: [0, Math.max(10, ...thin.map((r) => Math.max(r[1], Math.min(r[2], 900))))] })
      if (spoofed && gate && e.gpsFault) verdict('The fix jumped far outside the bound, so the filter rejected it and is flying on inertial, air data and compass.', 'good')
      else if (spoofed && !gate) verdict('The filter believed the false signal. Its bound is still small, which is the dangerous part: it is wrong and certain.', 'bad')
      else if (f.sensors.gps.mode === 'lost') verdict('No GPS. The estimate drifts and the bound grows with it. A filter that knows it is getting worse can still be used safely.', 'warn')
      else verdict('GPS is correcting the inertial solution five times a second.', 'good')
    }
    ctx.every(() => {
      const f = view.flight, { nav, estimator: e } = f, el = e.ellipse(), pts = [], k = 2 // two sigma
      const shown = Math.hypot(nav.n - f.s.n, nav.e - f.s.e) > 12
      ghost.visible = shown && !f.done; if (shown) { ghost.pose({ n: nav.n, e: nav.e, h: nav.h, q: e.q }, view.scale); ghost.animate(f.s, 0) }
      for (let i = 0; i <= 72; i++) { const a = i / 72 * 2 * Math.PI, x = k * el.major * Math.cos(a), y = k * el.minor * Math.sin(a), c = Math.cos(el.bearing), s = Math.sin(el.bearing); pts.push({ n: nav.n + x * c - y * s, e: nav.e + x * s + y * c, h: nav.h - 1.2 * view.scale }) }
      ring.set(pts); ring.object.visible = !f.done
    })

    panel.text('The blue ring in the 3D view is the 95% bound, drawn to scale around the estimate. Lose GPS and it spreads out from the wings to the size of a village.')
    panel.heading('One measurement, step by step')
    let sp = 6, sm = 3, one, gain
    panel.controls(() => {
      panel.slider({ label: 'Uncertainty of the prediction', min: 1, max: 10, step: 0.5, value: sp, format: (v) => `±${v} m`, onInput: (v) => { sp = v; blend() } })
      panel.slider({ label: 'Uncertainty of the measurement', min: 1, max: 10, step: 0.5, value: sm, format: (v) => `±${v} m`, onInput: (v) => { sm = v; blend() } })
      one = panel.chart({ title: 'Prediction and measurement, combined', x: 'position, m', height: 150, format: () => '', noHover: true, series: [{ name: 'Prediction', color: COMPARE[0].color }, { name: 'Measurement', color: COMPARE[1].color }, { name: 'New estimate', color: COMPARE[2].color, width: 3 }] })
      gain = panel.readouts([['k', 'Kalman gain'], ['out', 'New uncertainty']])
    })
    function blend() {
      const K = sp * sp / (sp * sp + sm * sm), mean = -5 + K * 11, s = Math.sqrt((1 - K) * sp * sp)
      one.set([bell(-5, sp), bell(6, sm), bell(mean, s)], { x: [-20, 20] }); gain('k', K.toFixed(2)); gain('out', `±${s.toFixed(1)} m`)
    }
    blend()
    panel.formula('<var>K</var> = <var>P</var> / (<var>P</var> + <var>R</var>) &nbsp; &nbsp; <var>x</var> ← <var>x</var> + <var>K</var>(<var>z</var> − <var>x</var>)', '<var>P</var> is the variance of the prediction, <var>R</var> of the measurement. The result is always more certain than either input.')
    panel.text('The filter in this airplane does that with 17 numbers at once: position, velocity, attitude, gyro bias, accelerometer bias and wind. No sensor on board measures wind. The filter infers it from the gap between airspeed and ground speed.')
    panel.rules([
      '<b>Gate on surprise.</b> Compare each measurement with what the filter expected, in units of its own uncertainty. Reject anything past about 5σ, and make the fault stick until the signal agrees again.',
      '<b>Check that the filter is honest.</b> In simulation, the true error should stay inside the 95% bound about 95% of the time. If not, fix the noise model before you touch the controller.',
      '<b>Estimate the error, not the state.</b> An error-state filter keeps attitude as a quaternion and corrects it with small angles, which avoids gimbal lock.',
      '<b>Give the rest of the software the uncertainty too.</b> A planner can add clearance when the position is poor.',
    ])
    panel.code('Correcting with one measurement', `
// H says how each state error would show up in this sensor
S = H * P * H' + R          // expected spread of the surprise
surprise = residual / sqrt(S)
if (abs(surprise) > gate) return reject()

K = P * H' / S
error = K * residual        // 17 small corrections at once
P = P - K * H * P

position += error.position  // fold back into the solution
quaternion *= smallRotation(error.attitude)`, 'nav/estimator.js')
  },
}
