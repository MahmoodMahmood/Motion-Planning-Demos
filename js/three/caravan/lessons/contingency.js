import { landingOptions } from '../plan/glide.js'
import { sample } from '../plan/path.js'
import { el } from '../view/ui.js'
import { DEG, FT, ft } from './common.js'

export default {
  id: 'contingency', part: 'Operations', name: 'When things go wrong', title: 'The plan is only good until it isn’t',
  setup(ctx) {
    const { panel, space, terrain } = ctx, state = { start: 'climb' }
    let view = null, log, table, verdict, read, buttons, shown = ''
    panel.text('The airplane is climbing towards the mountains, and everything is fine. Break something. The software has three answers on three time scales: plan a new route, dodge now, or pick somewhere to land.', 'lead')
    const prepare = (f) => {
      const m = f.plan.marks
      if (state.start === 'climb') f.startAt(Math.max(m.departure + 4000, m.topOfClimb - 7000), 'climb', { ias: 104, power: 0.85 })
      else if (state.start === 'pass') f.startAt(m.topOfClimb + 500, 'cruise', { ias: 138, power: 0.8 })
      else f.startAt(m.topOfDescent + 3000, 'descent', { ias: 145, power: 0.3 })
      f.run(14)
    }
    view = ctx.flight({ prepare, playing: true, onReset: () => { shown = ''; paint() }, onRefresh: () => paint() })
    const live = () => !view.flight.done && !['flare', 'rollout'].includes(view.flight.phase)
    panel.controls(() => {
      panel.choice({ label: 'Start', value: state.start, options: [{ value: 'climb', label: 'In the climb' }, { value: 'pass', label: 'At the pass' }, { value: 'descent', label: 'On the way down' }], onChange: (v) => { state.start = v; space.storms = []; view.restart(); view.play(true) } })
      buttons = panel.buttons([
        { label: 'Storm ahead', kind: 'primary', onClick: () => {
          const f = view.flight, s = f.guidance.s ?? 0, m = f.plan.marks, p = sample(f.plan.path, Math.min(s + 8500, m.fix - 7000))
          if (space.storms.length >= 3 || s > m.fix - 12000) { ctx.hint('Too close to the runway for another storm', 'warn', 4); return }
          space.storms.push({ n: p.n, e: p.e, radius: 1500 }); view.play(true); view.view('map')
        } },
        { label: 'Traffic', kind: 'primary', onClick: () => { const f = view.flight; f.trafficPassed = f.wasAvoiding = false; f.addTraffic(45, (Math.random() < 0.5 ? 1 : -1) * (60 + Math.random() * 110) * Math.PI / 180); view.play(true); view.view('chase') } },
        { label: 'Engine failure', kind: 'danger', onClick: () => { view.flight.failEngine(); view.play(true); view.view('map') } },
      ])
      panel.toggle({ label: 'Plan around storms', value: true, onChange: (v) => { state.replan = v; view.flight.options.replan = view.o.flight.replan = v } })
      panel.toggle({ label: 'Avoid traffic', value: true, onChange: (v) => { state.avoid = v; view.flight.options.avoid = view.o.flight.avoid = v; if (!v) view.flight.avoidance = null } })
      read = panel.readouts([['sep', 'Closest traffic so far'], ['clear', 'Lowest terrain clearance']])
      verdict = panel.verdict()
    })
    panel.heading('What the software decided')
    log = el('ol', { class: 'events' }); panel.add(log)
    panel.heading('Where could it glide to right now?')
    table = panel.table(['Runway', 'Height to spare'], [1])
    panel.text('The software keeps this list up to date all the time, engine or no engine. When the engine stops, the decision is already made. At this height the answer is nearly always a field. Even on final the runway is out of reach, because a 3° approach is flatter than the airplane can glide. Only more height buys more choices.')

    let tick = 0
    function paint() {
      const f = view?.flight
      if (!f || !verdict || !log) return
      const events = f.events.filter((e) => e.tone).slice(-7), key = events.map((e) => e.t + e.text).join()
      if (key !== shown || !log.childElementCount) { shown = key; log.replaceChildren(...(events.length ? events.map((e) => el('li', { class: e.tone }, el('time', {}, `${Math.floor(e.t / 60)}:${String(Math.floor(e.t % 60)).padStart(2, '0')}`), e.text)) : [el('li', {}, 'Nothing yet. All is well.')])) }
      if (tick++ % 6 === 0) {
        const airborne = !f.s.onGround && !f.done, list = airborne ? (f.glide ? f.glide.options : landingOptions(f.nav, terrain, f.estimator.w)) : []
        const runways = list.filter((o) => o.airport.surface !== 'field').sort((a, b) => b.reachable - a.reachable || b.margin - a.margin), field = (f.glide?.airport.surface === 'field' && f.glide) || list.find((o) => o.airport.surface === 'field')
        const end = (o) => String(Math.round((o.airport.heading / DEG + (o.reverse ? 180 : 0)) / 10) % 36 || 36).padStart(2, '0')
        const row = (name, o) => ({ on: !!f.glide && o.airport === f.glide.airport && o.reverse === f.glide.reverse, cells: [name, o.reachable ? ft(o.margin) : 'Out of reach'] })
        table([...runways.slice(0, 5).map((o) => row(`${o.airport.name}, runway ${end(o)}`, o)), ...(field ? [row('Flattest open field', field)] : [])])
        buttons.forEach((b) => { b.disabled = !live() || !!f.glide })
      }
      const x = f.traffic, r = f.report
      const d = x && Number.isFinite(x.closest) ? Math.hypot(x.n - f.s.n, x.e - f.s.e) : null
      f.nearest = d === null ? f.nearest : Math.min(f.nearest ?? Infinity, x.closest)
      read('sep', f.nearest ? `${f.nearest.toFixed(1)} × limit` : 'None', f.nearest < 1 ? 'bad' : ''); read('clear', Number.isFinite(r.minClearance) ? ft(r.minClearance) : '–', r.minClearance < 150 ? 'bad' : '')
      const inStorm = space.inStorm(f.s.n, f.s.e, -space.lateral)
      if (f.phase === 'crashed') verdict(f.outcome, 'bad')
      else if (f.done) verdict(`${f.outcome}.`, 'good')
      else if (inStorm) { f.wet = true; verdict('Inside the storm. Nobody told the route about it.', 'bad') } else if (f.nearest < 1) verdict('Too close. The other airplane came inside the protected zone.', 'bad')
      else if (f.glide) verdict(f.glide.reachable ? `Gliding to ${f.glide.airport.name} with ${ft(f.glide.margin)} to spare.` : 'No runway is in reach. Making for the flattest ground there is.', f.glide.reachable ? 'good' : 'bad')
      else if (f.avoidance) verdict('Dodging. The software flew every option forward in its head and picked the cheapest one with no conflict.', 'warn')
      else if (r.replans) verdict('Flying the new route.', 'good')
      else verdict('Normal flight. Pick a problem above.', 'good')
    }
    paint()

    panel.heading('Three reactions, three time scales')
    panel.table(['Problem', 'Answer', 'Time to decide'])([
      ['Storm on the route', 'Plan again from a point 5 s ahead. No way through? Try higher, then another airport', 'Tens of seconds'],
      ['Traffic', 'Simulate 21 simple manoeuvres, keep the best', 'One second'],
      ['Engine failure', 'Take the best runway in glide range', 'At once'],
    ])
    panel.heading('Motion primitives')
    panel.text('With an airplane closing at 270 kt there is no time for a search. Instead, take a handful of simple commands, such as “bank left 25° and climb”. Fly each one forward in simulation for half a minute, and score it for conflict, terrain and distance from the route. The fan in the 3D view shows them: red ones end badly.')
    panel.heading('Glide range')
    panel.text('Without power this airplane glides about 12 metres for every metre of height, less in a headwind and less again in turns. The planner only counts on 10, so that it can fly a little worse than planned and still arrive. The green ring marks how far that reaches over the real terrain.')
    panel.rules([
      '<b>Just after take-off, land ahead.</b> Turning back to the runway takes far more height than there is. Below about 550 ft the software only looks for fields straight ahead.',
      '<b>Plan from where you will be.</b> The airplane covers 400 m while the planner thinks. Start the new route a few seconds ahead.',
      '<b>Keep flying the last good plan</b> until the new one is ready and checked.',
      '<b>Do not dither.</b> Stay with the chosen manoeuvre unless another is clearly better. Changing sides every second is worse than either side.',
      '<b>Carry the escape with you.</b> Know the answer to “what if the engine stops now?” before it stops.',
      '<b>Fall back in steps.</b> New route, then avoidance, then envelope protection. Each layer catches what the one above it missed.',
    ])
    panel.code('Avoidance by simulation', `
for (const bank of [-30, -20, -10, 0, 10, 20, 30])
  for (const climb of [-4, 0, 3.5]) {            // m/s, if the engine can
    const track = flyForward(nav, bank, climb, 36)     // seconds
    if (hits(track, terrain)) continue
    const gap = closest(track, intruder)
    options.push({ bank, climb,
      cost: penalty(gap) + detour(track, route) + effort(bank, climb) })
  }
return cheapest(options)`, 'plan/avoid.js')
  },
}
