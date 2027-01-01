import * as THREE from 'three'
import { AIRPORTS, runwayPoint } from '../sim/world.js'
import { PHASES } from '../mission.js'
import { el } from '../view/ui.js'
import { v3 } from '../view/stage.js'
import { DEG, KT, compass, minus } from './common.js'

// What each phase does, and what has to be true before the next one may begin
const STEPS = [
  ['takeoff', 'Full power. Steer the centreline with the nosewheel.', '72 kt'],
  ['rotate', 'Raise the nose and let the airplane fly off.', 'Airborne, 45 ft up'],
  ['departure', 'Climb straight ahead at 87 kt. Small bank angles only.', '425 ft above the field'],
  ['climb', 'Flaps up in steps. Follow the route at 104 kt.', 'Cruise altitude'],
  ['cruise', 'Hold altitude and 150 kt.', 'Top of descent'],
  ['descent', 'Follow the descent path at 145 kt.', '4.2 km before the glideslope'],
  ['approach', 'Slow to 100 kt. First flaps.', 'Glideslope'],
  ['final', 'Down the 3° slope at 80 kt with full flaps.', 'Stable at 500 ft, then 25 ft above the runway'],
  ['flare', 'Power to idle, ease the nose up, line up with the runway.', 'Wheels on the ground'],
  ['rollout', 'Steer the centreline and brake.', 'Stopped'],
]

export default {
  id: 'runway', part: 'Operations', name: 'Takeoff and landing', title: 'One flight, ten different jobs',
  setup(ctx) {
    const { panel, stage, group } = ctx, state = { start: 'takeoff', wind: 12, from: 100, gates: true }
    let view = null, items = {}, gate, read, verdict, abort, block, seen = null
    panel.text('Every layer behaves differently on the runway, in the climb and in the flare. A state machine holds it together. It knows which phase this is, what the targets are, and what must be true before moving on.', 'lead')
    const truck = new THREE.Group(), body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.4, 6), new THREE.MeshStandardMaterial({ color: 0xe0b13a })), cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.6, 2), new THREE.MeshStandardMaterial({ color: 0x33404f })), tag = stage.label('Vehicle on the runway', 'bad')
    body.position.y = 1.5; cab.position.set(0, 3, -1.6); tag.position.y = 8; truck.add(body, cab, tag); const spot = runwayPoint(AIRPORTS.loon, 420); v3(spot.n, spot.e, spot.h, truck.position); truck.rotation.y = -spot.psi; truck.visible = false; group.add(truck)

    const flightOptions = () => ({ wind: state.wind * KT, from: state.from * DEG, gust: state.wind * 0.06, gates: state.gates })
    const prepare = (f) => {
      if (state.start === 'takeoff') return
      const s = f.plan.marks.fix - 300, bad = state.start === 'unstable'
      // The bad one starts on final: fast, high and off to one side
      f.startAt(bad ? f.plan.marks.fix + 2350 : s, bad ? 'final' : 'approach', bad ? { ias: 118, flap: 10, power: 0.3, right: 150, up: 75 } : { ias: 100, flap: 10, power: 0.35 })
    }
    view = ctx.flight({ flight: flightOptions(), prepare, onReset: () => paint(), onRefresh: () => paint() })
    const again = (play = true) => { truck.visible = false; view.restart(flightOptions()); view.play(play) }
    panel.controls(() => {
      panel.choice({ label: 'Start from', value: state.start, options: [{ value: 'takeoff', label: 'Runway' }, { value: 'approach', label: 'Good approach' }, { value: 'unstable', label: 'Bad approach' }], onChange: (v) => { state.start = v; again(v !== 'takeoff') } })
      const restart = () => { view.restart(flightOptions()); truck.visible = false; if (state.start !== 'takeoff') view.play(true); else view.play(false) }
      let wait; const later = () => { clearTimeout(wait); wait = setTimeout(restart, 250) }; ctx.onClose(() => clearTimeout(wait))
      panel.slider({ label: 'Wind speed', min: 0, max: 30, value: state.wind, format: (v) => `${v} kt`, onInput: (v) => { state.wind = v; paint(); later() } })
      panel.slider({ label: 'Wind from', min: 0, max: 359, value: state.from, format: compass, onInput: (v) => { state.from = v; paint(); later() } })
      panel.toggle({ label: 'Stabilised approach check at 500 ft', value: true, onChange: (v) => { state.gates = v; view.flight.options.gates = v; view.o.flight.gates = v } })
      const b = panel.buttons([
        { label: 'Fail the engine', kind: 'danger', onClick: () => view.flight.failEngine() },
        { label: 'Block the runway', kind: 'danger', onClick: () => { view.flight.runwayBlocked = true; truck.visible = true; paint() } },
      ])
      abort = b[0]; block = b[1]
      read = panel.readouts([['cross', 'Crosswind at Loon Bay'], ['head', 'Headwind at Loon Bay'], ['where', 'Touchdown, past the threshold'], ['side', 'From the centreline'], ['sink', 'Sink rate at touchdown'], ['crab', 'Nose off runway heading']])
      verdict = panel.verdict()
    })
    panel.heading('The state machine')
    const list = el('ol', { class: 'phases' })
    for (const [key] of STEPS) list.append(items[key] = el('li', {}, PHASES[key]))
    list.append(items.abort = el('li', { class: 'branch' }, 'Rejected takeoff'), items.goaround = el('li', { class: 'branch' }, 'Go-around'), items.glide = el('li', { class: 'branch' }, 'Glide'))
    panel.add(list); gate = panel.text('')

    function paint() {
      const f = view?.flight
      if (!f || !verdict || !gate) return
      const p = f.phase, now = STEPS.findIndex(([k]) => k === p), rwy = AIRPORTS.loon.heading, a = state.from * DEG - rwy, w = state.wind, x = w * Math.sin(a), h = w * Math.cos(a)
      if (seen !== p) {
        seen = p
        STEPS.forEach(([k], i) => { items[k].className = i === now ? 'here' : (now > i || (p === 'stopped' && !f.glide)) ? 'past' : '' })
        for (const k of ['abort', 'goaround', 'glide']) items[k].className = `branch${p === k ? ' here' : ''}`
      }
      gate.innerHTML = now >= 0 ? `<b>${PHASES[p]}.</b> ${STEPS[now][1]} Next phase when: ${STEPS[now][2].charAt(0).toLowerCase()}${STEPS[now][2].slice(1)}.`
        : { hold: 'Press <b>Take off</b> to begin.', abort: '<b>Rejected takeoff.</b> Power to idle, full brakes, keep it straight.', goaround: '<b>Go-around.</b> Full power, climb straight ahead, then plan a new approach.', glide: '<b>Glide.</b> No engine. Fly to the best place to land within reach.' }[p] || `<b>${PHASES[p]}.</b>`
      read('cross', `${Math.abs(x).toFixed(0)} kt${Math.abs(x) < 0.5 ? '' : x > 0 ? ', right' : ', left'}`, Math.abs(x) > 20 ? 'bad' : ''); read('head', `${minus(h.toFixed(0)).replace('−0', '0')} kt`, h < -10 ? 'bad' : '')
      const t = f.report.touchdown
      read('where', t ? `${t.along.toFixed(0)} m` : '–', t && (t.along < 0 || t.along > 600) ? 'bad' : ''); read('side', t ? `${Math.abs(t.right).toFixed(1)} m` : '–', t && Math.abs(t.right) > 7 ? 'bad' : ''); read('sink', t ? `${(t.sink * 196.85).toFixed(0)} fpm` : '–', t && t.sink > 2.5 ? 'bad' : ''); read('crab', t ? `${Math.abs(t.crab).toFixed(1)}°` : '–', t && Math.abs(t.crab) > 6 ? 'bad' : '')
      abort.disabled = f.done || p === 'hold' || p === 'rollout' || p === 'abort' || p === 'glide' || p === 'flare'; abort.textContent = p === 'takeoff' ? 'Fail the engine now' : 'Fail the engine'
      block.disabled = f.done || f.runwayBlocked || f.glide || ['hold', 'takeoff', 'rotate', 'flare', 'rollout', 'abort'].includes(p)
      if (f.report.goArounds && !f.runwayBlocked && p === 'goaround') truck.visible = truck.visible && f.phaseTime < 25
      if (p === 'crashed') verdict(f.outcome, 'bad')
      else if (p === 'stopped') verdict(`${f.outcome}.${t && f.report.goArounds ? ` It took ${f.report.goArounds + 1} approaches.` : ''}`, t && !t.onRunway ? 'warn' : 'good')
      else if (p === 'goaround') verdict([...f.events].reverse().find((e) => e.text.startsWith('Go around'))?.text || 'Going around', 'warn')
      else if (Math.abs(x) > 20) verdict('That is a strong crosswind for a Caravan. The software will try, but a dispatcher would pick another runway.', 'warn')
      else if (h < -10) verdict('Landing with this much tailwind uses far more runway. Choosing the other direction would be better.', 'warn')
      else verdict(p === 'hold' ? 'Ready.' : PHASES[p], p === 'hold' ? '' : 'good')
    }
    paint()

    panel.heading('The last ten seconds')
    panel.text('In a crosswind the airplane approaches pointing slightly into the wind, so that its track stays on the centreline. Just before touchdown the rudder swings the nose straight, and a little bank holds it against the drift. Pilots call it the decrab.')
    panel.formula('sink = <var>k</var> · height + <var>c</var>', 'The flare. Commanding a sink rate that shrinks with height gives an exponential curve onto the runway, gentle whatever the approach speed.')
    panel.heading('Why the gate matters')
    panel.text('Try the bad approach with the check on, then off. A bad approach rarely gets better near the ground. A fixed gate turns “I think I can save this” into a rule that was agreed on beforehand.')
    panel.rules([
      '<b>Write the exit condition of every phase.</b> If you cannot say what ends a phase, neither can the software.',
      '<b>Make going around as easy as landing.</b> It is a normal outcome, tested as often as the landing itself.',
      '<b>Leave a phase on evidence, not on time.</b> Speed, height, weight on wheels. Timers only as a last resort.',
      '<b>Need two signs before you act on “landed”.</b> Two wheels down here, not one. One bouncing wheel must not cut the lift.',
    ])
    panel.code('A gate on final', `
case 'final':
  if (runwayBlocked && height < 220) return goAround('Runway not clear')

  if (!gatePassed && height < 500 * FT) {
    const why = unstable()        // speed, centreline, slope, bank
    if (why) return goAround(why)
    gatePassed = true
  }
  if (nav.agl < 7.5) enter('flare')`, 'mission.js')
  },
}
