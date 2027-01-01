import * as THREE from 'three'
import { Estimator } from '../nav/estimator.js'
import { buildAirplane } from '../view/airplane.js'
import { COMPARE } from './common.js'

const [INERTIAL, GPS, FUSED] = COMPARE

export default {
  id: 'sensors', part: 'Navigation', name: 'Sensors', title: 'Every instrument lies in its own way',
  setup(ctx) {
    const { panel, group, stage } = ctx
    let ins, history = [], chart, read, scale = 2, last = 0, fixes = [], view = null
    panel.text('Gyros and accelerometers are smooth and instant, but their small errors add up without end. GPS never drifts far, but it jitters and arrives five times a second. Neither one can fly the airplane alone.', 'lead')

    const ghost = buildAirplane({ tint: INERTIAL.hex }), tag = stage.label('Inertial only', 'handle'); tag.position.y = 6; ghost.add(tag); group.add(ghost)
    const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.55, 10, 8), new THREE.MeshBasicMaterial({ color: GPS.hex }), 60); dots.frustumCulled = false; group.add(dots)
    const m = new THREE.Matrix4()
    const reset = (f) => { ins = new Estimator(f.s, { aiding: false }); history = []; fixes = []; last = f.s.t; f.insStart = f.s.t }

    view = ctx.flight({
      flight: { sensorScale: scale }, speed: 4, target: false, playing: true,
      prepare: (f) => { f.startAt(9000, 'climb', { ias: 104, power: 0.9 }); f.run(20); reset(f) },
      onReset: reset,
      onStep: (f) => {
        ins.predict(f.imu, 1 / 120)
        const g = f.sensors.gps.fix
        if (g && g !== f.lastFix) { f.lastFix = g; fixes.push(g); if (fixes.length > 60) fixes.shift() }
        if (f.s.t - last >= 0.5) {
          last = f.s.t
          const s = f.s, e = (n, x) => Math.hypot(n - s.n, x - s.e)
          history.push([s.t - f.insStart, e(ins.p[0], ins.p[1]), g ? e(g.n, g.e) : NaN, e(f.nav.n, f.nav.e)])
        }
      },
      onRefresh: () => paint(),
    })

    panel.controls(() => {
      panel.slider({ label: 'Sensor quality: errors multiplied by', min: 0, max: 6, step: 0.5, value: scale, format: (v) => `${v}×`, onInput: (v) => { scale = v; view.flight.sensors.scale = v; view.o.flight.sensorScale = v } })
      panel.buttons([{ label: 'Realign the inertial unit', onClick: () => { reset(view.flight); paint() } }])
      read = panel.readouts([['ins', 'Inertial only is off by'], ['gps', 'Last GPS fix is off by'], ['fused', 'Both combined are off by'], ['time', 'Since alignment']])
    })
    chart = panel.chart({ title: 'Horizontal position error', x: 'seconds since alignment', y: 'm', height: 190, series: [{ name: 'Inertial only', color: INERTIAL.color }, { name: 'GPS fixes', color: GPS.color, width: 1.3 }, { name: 'Combined', color: FUSED.color }] })
    const small = panel.chart({ title: 'The same, up close', x: 'seconds since alignment', y: 'm', height: 150, series: [{ name: 'GPS fixes', color: GPS.color, width: 1.3 }, { name: 'Combined', color: FUSED.color }] })

    function paint() {
      if (!chart || !history.length) return
      const h = history[history.length - 1], show = (v) => `${v < 10 ? v.toFixed(1) : v.toFixed(0)} m`
      read('ins', show(h[1]), h[1] > 50 ? 'bad' : ''); read('gps', show(h[2])); read('fused', show(h[3]), 'good'); read('time', `${h[0].toFixed(0)} s`)
      const step = Math.ceil(history.length / 400), thin = history.filter((_, i) => i % step === 0), end = Math.max(30, h[0])
      chart.set([1, 2, 3].map((k) => thin.map((r) => [r[0], r[k]])), { x: [0, end], y: [0, Math.max(20, ...thin.map((r) => r[1]))] })
      const recent = history.filter((r) => r[0] > h[0] - 90)
      small.set([2, 3].map((k) => recent.map((r) => [r[0], r[k]])), { x: [Math.max(0, h[0] - 90), end], y: [0, Math.max(5, ...recent.map((r) => r[2] || 0))] })
    }
    ctx.every(() => {
      const f = view.flight
      ghost.visible = !f.done
      ghost.pose({ n: ins.p[0], e: ins.p[1], h: -ins.p[2], q: ins.q }, view.scale); ghost.animate({ ...f.s, t: f.s.t }, 0)
      for (let i = 0; i < 60; i++) { const p = fixes[i]; if (p) m.makeScale(view.scale, view.scale, view.scale).setPosition(p.e, p.h, -p.n); else m.makeScale(0, 0, 0); dots.setMatrixAt(i, m) }
      dots.instanceMatrix.needsUpdate = true
    })

    panel.text('In the 3D view, orange dots are raw GPS fixes. The blue airplane is where the inertial unit alone believes it is. Let it run a minute and watch the blue one leave.')
    panel.heading('Why inertial error explodes')
    panel.text('Position comes from integrating acceleration twice. A tiny tilt error makes gravity look like sideways acceleration, and a gyro bias makes that tilt grow. Together the position error grows with the cube of time.')
    panel.formula('δ<var>x</var> ≈ ½ <var>b</var><sub>a</sub> <var>t</var><sup>2</sup> + ⅙ <var>g</var> <var>b</var><sub>g</sub> <var>t</var><sup>3</sup>', '<var>b</var><sub>a</sub> accelerometer bias, <var>b</var><sub>g</sub> gyro bias')
    panel.heading('What each sensor is good for')
    panel.table(['Sensor', 'Rate', 'Trust it for', 'Do not trust it for'])([
      ['Gyros, accelerometers', '120 Hz', 'Fast motion', 'More than a minute alone'],
      ['GPS', '5 Hz', 'Where you are, always', 'Fast motion; jamming, spoofing'],
      ['Barometer', '5 Hz', 'Steady altitude', 'True height: it carries an offset'],
      ['Airspeed', '10 Hz', 'Lift and stall margin', 'Ground speed'],
      ['Magnetic compass', '5 Hz', 'Slow heading reference', 'Fine alignment'],
      ['Radar altimeter', '20 Hz', 'The last 750 m to the ground', 'Anything higher'],
      ['Landing beams (ILS)', '5 Hz', 'The runway, without GPS', 'Outside the beam'],
    ])
    panel.rules([
      '<b>Pair sensors that fail differently.</b> One that drifts slowly plus one that jitters quickly is worth more than two of either.',
      '<b>Model the bias, not only the noise.</b> Noise averages out. Bias does not.',
      '<b>Timestamp at the sensor.</b> At 150 kt the airplane covers 8 m in a tenth of a second of unnoticed delay.',
      '<b>Test with worse sensors than you will buy.</b> This page lets you go to six times worse.',
    ])
    panel.code('A sensor model', `
// GPS: an error that wanders slowly, plus fresh noise on every fix
const a = 1 / rate / driftTau
error += -a * error + Math.sqrt(2 * a) * drift * gaussian()

fix.n = truth.n + error + white * gaussian()

// Gyro: constant bias plus white noise, 120 times a second
gyro.x = truth.p + bias.x + noise * gaussian()`, 'nav/sensors.js')
  },
}
