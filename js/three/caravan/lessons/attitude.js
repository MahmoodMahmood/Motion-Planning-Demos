import { AIRFRAME, clamp, iasToTas } from '../sim/aircraft.js'
import { attitude, lqr, qScale, rollModel, LIMITS } from '../control/autopilot.js'
import { Rig, frame } from './rig.js'
import { COMPARE, DEG, KT, Replay } from './common.js'

const H = 1300, DESIGN = 90, NAMES = { p: 'P', pid: 'PID', cascade: 'Cascade', lqr: 'LQR' }
const command = (t) => (t < 1 ? 0 : t < 9 ? 25 * DEG : t < 17 ? -25 * DEG : 0)

/** One airplane rolling left and right under one roll controller, with an optional loop delay. */
export function rollTest(kind, { ias = 110, gain = 1, delay = 0, scheduled = true, offset = 0 } = {}) {
  const rig = new Rig({ n: 3000, e: -11500 + offset, h: H, ias }), design = iasToTas(DESIGN * KT, H)
  const model = rollModel(scheduled ? rig.vRef : design, H)
  const K = lqr([[0, 1], [0, -model.damping]], [0, model.power], [[6 * gain * gain, 0], [0, 0.4]], 1)
  const lag = Math.round(delay * 60), queue = []
  let I = 0
  rig.run(24, (s, ap, dt) => {
    const phi = command(s.t), e = phi - s.phi, k = scheduled ? qScale(s) : qScale({ h: H, tas: design })
    attitude(ap, s, { phi, theta: rig.hold(dt) }, {}, dt) // pitch and yaw stay on the normal autopilot
    let da
    if (kind === 'p') da = k * 0.9 * gain * e
    else if (kind === 'pid') { da = k * (1.1 * gain * e + I - 0.35 * gain * s.p); if (Math.abs(da) < AIRFRAME.maxDa) I += 0.25 * gain * e * dt } else if (kind === 'cascade') {
      const rate = clamp(1.4 * gain * e, -LIMITS.rollRate, LIMITS.rollRate), miss = rate - s.p
      da = k * (0.55 * gain * miss + I); if (Math.abs(da) < AIRFRAME.maxDa) I += 0.5 * gain * miss * dt
    } else da = K[0] * e - K[1] * s.p
    queue.push(clamp(da, -AIRFRAME.maxDa, AIRFRAME.maxDa))
    ap.out.da = queue.length > lag ? queue[queue.length - 1 - lag] : 0
  }, (s) => frame(s), 6)
  const seg = rig.log.filter((f) => f.t >= 1 && f.t < 9), tail = seg.filter((f) => f.t > 5.5).map((f) => f.phi / DEG)
  const rise = seg.find((f) => f.phi > 22.5 * DEG)
  return {
    frames: rig.log, gains: K, rise: rise ? rise.t - 1 : null,
    overshoot: Math.max(0, Math.max(...seg.map((f) => f.phi / DEG)) - 25), ripple: Math.max(...tail) - Math.min(...tail),
    peak: Math.max(...seg.map((f) => Math.abs(f.p ?? 0))),
  }
}

export default {
  id: 'attitude', part: 'Control', name: 'Attitude loops', title: 'Bank 25 degrees, and stop there',
  setup(ctx) {
    const { panel } = ctx, state = { gain: 1, delay: 0, ias: 110, scheduled: true }
    let results = {}, chart, table, verdict, wait = null
    panel.text('Guidance asks for a bank angle. The aileron does not set bank. It sets how fast the airplane rolls. Getting from one to the other quickly, without rocking, is the job of the inner loop.', 'lead')
    const replay = new Replay(ctx, { camera: { distance: 125, from: 0, pitch: 14 }, trails: false, centre: true, speed: 1 }); replay.steady = 0
    panel.controls(() => {
      const s = (label, key, min, max, step, format) => panel.slider({ label, min, max, step, value: state[key], format, onInput: (v) => { state[key] = v; clearTimeout(wait); wait = setTimeout(fly, 80) } })
      s('Gain, compared to the tuned value', 'gain', 0.3, 4, 0.1, (v) => `${v.toFixed(1)}×`)
      s('Delay between sensing and moving', 'delay', 0, 0.5, 0.05, (v) => `${(v * 1000).toFixed(0)} ms`)
      s('Airspeed', 'ias', 70, 165, 5, (v) => `${v} kt`)
      panel.toggle({ label: 'Adjust gains for airspeed', value: true, onChange: (v) => { state.scheduled = v; fly() } })
      verdict = panel.verdict()
    })
    ctx.onClose(() => clearTimeout(wait))
    chart = panel.chart({ title: 'Bank angle', x: 'seconds', y: 'degrees, right is positive', height: 220, series: [...Object.keys(NAMES).map((k, i) => ({ name: NAMES[k], color: COMPARE[i].color, dashed: COMPARE[i].dashed })), { name: 'Commanded', color: '#b4236e', width: 1.5 }] })
    table = panel.table(['Controller', 'Rise time', 'Overshoot', 'Still rocking'], [1, 2, 3])
    const steps = [[0, 0], [1, 0], [1, 25], [9, 25], [9, -25], [17, -25], [17, 0], [24, 0]]
    function fly() {
      const keys = Object.keys(NAMES)
      results = Object.fromEntries(keys.map((k, i) => [k, rollTest(k, { ...state, offset: (i - 1.5) * 26 })]))
      replay.set(keys.map((k, i) => ({ frames: results[k].frames, color: COMPARE[i].hex, name: NAMES[k] })))
      chart.set([...keys.map((k) => results[k].frames.map((f) => [f.t, clamp(f.phi / DEG, -60, 60)])), steps], { x: [0, 24], y: [-45, 45], refs: [{ y: 0 }] })
      table(keys.map((k) => { const r = results[k]; return [NAMES[k], r.rise ? `${r.rise.toFixed(1)} s` : 'Never', `${r.overshoot.toFixed(0)}°`, r.ripple < 1.5 ? 'No' : `±${(r.ripple / 2).toFixed(0)}°`] }))
      const rocking = keys.filter((k) => results[k].ripple > 6), list = (a) => (a.length === 4 ? 'All four' : a.map((k) => NAMES[k]).join(a.length > 2 ? ', ' : ' and '))
      if (rocking.length && state.delay >= 0.15) verdict(`${list(rocking)} keep${rocking.length === 1 ? 's' : ''} rocking. Each correction arrives late, when the airplane has already moved on.`, 'bad')
      else if (rocking.length) verdict(`${list(rocking)} cannot settle.`, 'bad')
      else if (!state.scheduled && Math.abs(state.ias - DESIGN) > 30) verdict(`These gains were chosen for ${DESIGN} kt. At ${state.ias} kt the ailerons are ${((state.ias / DESIGN) ** 2).toFixed(1)} times as strong. It still flies, but the safety margin has changed. Add some delay to see how much.`, 'warn')
      else if (state.gain < 0.6) verdict('Too gentle. The airplane gets there, eventually.', 'warn')
      else verdict('All four settle. Now add delay, the thing every real system has and most simulations forget.', 'good')
    }
    fly()

    panel.heading('Four controllers')
    panel.formula('δ = <var>K</var><sub>p</sub> (φ<sub>cmd</sub> − φ)', '<b>P</b> pushes in proportion to the error. The Caravan’s wing resists rolling by itself, which is the only reason this works at all.')
    panel.formula('δ = <var>K</var><sub>p</sub> <var>e</var> + <var>K</var><sub>i</sub> ∫<var>e</var> − <var>K</var><sub>d</sub> <var>p</var>', '<b>PID</b> adds memory, which removes steady errors, and damping from the measured roll rate.')
    panel.formula('<var>p</var><sub>cmd</sub> = <var>K</var><sub>φ</sub> (φ<sub>cmd</sub> − φ), &nbsp; δ = PI(<var>p</var><sub>cmd</sub> − <var>p</var>)', '<b>Cascade</b> splits the job: an outer loop asks for a roll rate, an inner loop delivers it. You can limit the rate for comfort, which is why it looks slower here. This is what most autopilots do, and what flies this airplane.')
    panel.formula('minimise ∫ (<var>x</var>ᵀ<var>Q</var><var>x</var> + <var>r</var> δ<sup>2</sup>) d<var>t</var>', '<b>LQR</b> starts from a model of the airplane and a statement of what matters, and computes the gains. Unbeatable when the model is right. The model here does not include the delay, so it is the first to suffer from it.')
    panel.rules([
      '<b>Close the rate loop first.</b> Tune the innermost loop alone, then add the next one around it.',
      '<b>Schedule gains with dynamic pressure.</b> Control power grows with the square of speed. Divide by it and one tuning works from approach to cruise.',
      '<b>Stop integrating when the surface hits its stop.</b> Otherwise the integrator winds up and the airplane overshoots long after the error is gone.',
      '<b>Budget for delay.</b> Sensor filters, buses, computation and actuators all add up. Measure the total, put it in the simulation, then choose gains.',
      '<b>Take damping from the gyro.</b> Differentiating the bank angle amplifies noise. The gyro measures the rate directly.',
    ])
    panel.code('The cascaded loop', `
const k = referencePressure / dynamicPressure     // gain schedule

const rate = clamp(gains.bank * (cmd.phi - nav.phi), -limit, limit)
const miss = rate - nav.p                         // gyro

const aileron = k * (gains.rollRate * miss + integral)
if (Math.abs(aileron) < maxAileron)               // anti-windup
  integral += gains.rollIntegral * miss * dt`, 'control/autopilot.js')
  },
}
