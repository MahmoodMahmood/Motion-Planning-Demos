import { el } from '../view/ui.js'
import { ft, side, minus, DEG, KT, FPM } from './common.js'

const LAYERS = [
  ['navigation', 'Navigation', 'Where am I?'],
  ['guidance', 'Guidance', 'Where should I be going?'],
  ['control', 'Control', 'How do I move the airplane to get there?'],
]
const FROZEN = {
  navigation: 'Navigation is frozen. Everything below it is steering an airplane that no longer exists, using a position and attitude from the moment you cut it.',
  guidance: 'Guidance is frozen. Control keeps the airplane perfectly stable, on yesterday’s orders: it will hold this bank and altitude past every turn and through the ridge if need be.',
  control: 'Control is frozen. The software knows where it is and what it wants, but the surfaces and throttle are stuck where they were.',
}

export default {
  id: 'loop', part: 'Overview', name: 'The GNC loop', title: 'Three questions, asked all the way to the ground',
  setup(ctx) {
    const { panel } = ctx, says = {}, boxes = {}
    panel.text('Flight software keeps answering three questions. Where am I? Where should I be going? How do I move the airplane to get there? <b>Navigation</b>, <b>guidance</b> and <b>control</b> each own one of them.', 'lead')
    const view = ctx.flight({ onReset: () => paint(), onRefresh: () => paint() })
    panel.text('Press <b>Take off</b> under the 3D view. The Caravan will fly itself from Kestrel Field, through the pass, to a landing at Loon Bay. Then cut a layer and see what the other two do without it.')
    let verdict
    panel.controls(() => {
      const list = el('div', { class: 'loop' })
      for (const [key, name, asks] of LAYERS) {
        says[key] = el('div', { class: 'says' })
        const button = el('button', { type: 'button', class: 'button', onclick: () => { view.flight.cut[key] = !view.flight.cut[key]; paint() } }, 'Cut')
        boxes[key] = { button, box: el('section', {}, el('h3', {}, name), button, el('div', { class: 'asks' }, asks), says[key]) }
        list.append(boxes[key].box)
      }
      panel.add(list)
      verdict = panel.verdict()
    })
    function paint() {
      const f = view?.flight
      if (!f || !verdict) return
      const { nav, ap, cut } = f, u = ap.out
      says.navigation.textContent = `${ft(nav.h)}, ${(nav.ias / KT).toFixed(0)} kt, wind ${Math.round(Math.hypot(...f.estimator.w) / KT)} kt, sure to ±${(2 * f.estimator.ellipse().major).toFixed(1)} m`
      says.guidance.textContent = f.phase === 'hold' ? 'Hold on the runway' : ['takeoff', 'rotate', 'rollout', 'abort'].includes(f.phase) ? 'Stay on the centreline' : f.done ? 'Finished' : `Bank ${side(f.phiCmd ?? 0)}, climb ${minus(Math.round(ap.gammaCmd * nav.tas / FPM / 10) * 10)} fpm, ${f.targetKt ?? 0} kt`
      says.control.textContent = `Aileron ${minus((u.da / DEG).toFixed(1))}°, elevator ${minus((u.de / DEG).toFixed(1))}°, power ${(u.throttle * 100).toFixed(0)}%`
      for (const [key] of LAYERS) { boxes[key].box.className = cut[key] ? 'cut' : ''; boxes[key].button.textContent = cut[key] ? 'Restore' : 'Cut'; boxes[key].button.disabled = f.done || f.phase === 'hold' }
      const gone = LAYERS.find(([k]) => cut[k])
      if (f.phase === 'crashed') verdict(`${f.outcome}. Press Fly again to restart with all three layers working.`, 'bad')
      else if (f.done) verdict(`${f.outcome}, ${Math.floor(f.s.t / 60)} minutes after takeoff.`, 'good')
      else if (gone) verdict(FROZEN[gone[0]], 'bad')
      else verdict(f.phase === 'hold' ? 'Ready for takeoff.' : 'All three layers are running.', f.phase === 'hold' ? '' : 'good')
    }
    paint()

    panel.heading('Each layer has its own clock')
    panel.table(['Layer', 'Hands to the next layer', 'Runs at'], [2])([
      ['Navigation', 'Position, velocity, attitude, wind', '120 Hz'],
      ['Guidance', 'Bank, altitude and speed to fly', '20 Hz'],
      ['Control', 'Surface and throttle positions', '60 Hz'],
    ])
    panel.text('Route planning sits above all of this and runs only when something changes: before takeoff, and again when a storm, an engine failure or a go-around makes the old plan wrong.')
    panel.text('Colours mean the same thing in every chapter. <b style="color:#b4236e">Magenta</b> is the plan and what the software commands. <b>Dark ink</b> is what the airplane does. <b style="color:#1f63b5">Blue</b> is something you can move. <b style="color:#c4302b">Red</b> is a limit or an obstacle.')
    panel.rules([
      '<b>Separate layers by speed.</b> An inner loop should settle several times faster than the loop that commands it. Otherwise they chase each other.',
      '<b>Share one state estimate.</b> If two modules hold two opinions about altitude, they will fight over it.',
      '<b>Decide what a silent layer means.</b> Every consumer needs a rule for stale input: how long to coast, and what to fall back to.',
      '<b>Keep planning out of the fast loop.</b> A search that takes 200 ms is fine as long as the airplane is still flying the last good plan.',
    ])
    panel.code('The top-level loop', `
step(dt) {
  // 120 Hz: sensors in, one state estimate out
  this.navigate(dt)

  // 20 Hz: which phase of flight, which targets?
  if (tick % 6 === 0) this.manage(dt * 6)

  // 60 Hz: targets in, surface positions out
  if (tick % 2 === 0) this.control(dt * 2)

  // The airframe answers with physics
  step(truth, autopilot.out, environment, dt)
}`, 'mission.js')
    panel.text('The airplane is a six-degree-of-freedom model of a Cessna 208B Grand Caravan. Its stall speed, climb, takeoff roll and cruise match published figures to within about 10%. Its stability derivatives are estimates. Use it to learn, not to fly.')
  },
}
