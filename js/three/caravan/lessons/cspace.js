import { AIRPORTS, runwayPoint } from '../sim/world.js'
import { gridSearch, sliceProblem, run } from '../plan/search.js'
import { shortcut } from '../plan/smooth.js'
import { pathLength } from '../plan/path.js'
import { Line, Curtain } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { FT, km, ft } from './common.js'

export default {
  id: 'cspace', part: 'Guidance', name: 'Configuration space', title: 'Grow the mountains, shrink the airplane',
  setup(ctx) {
    const { panel, stage, group, space, land, terrain } = ctx
    const start = runwayPoint(AIRPORTS.kestrel, 2800), goal = runwayPoint(AIRPORTS.loon, -6500)
    const state = { alt: 4500, lateral: 600, vertical: 1000 }
    const line = new Line(COLORS.magenta, 4), wall = new Curtain(COLORS.magenta, 0.14); group.add(line.object, wall.object)
    let read, verdict, timer = 0
    panel.text('Planning for a moving shape among obstacles is hard. So change the question: enlarge every obstacle by the clearance you need, then plan for a single point.', 'lead')
    panel.controls(() => {
      panel.slider({ label: 'Altitude to fly at', min: 2000, max: 9000, step: 100, value: state.alt, format: (v) => `${v.toLocaleString('en-US')} ft`, onInput: (v) => { state.alt = v; later() } })
      panel.slider({ label: 'Clearance to each side', min: 0, max: 2400, step: 200, value: state.lateral, format: (v) => `${v.toLocaleString('en-US')} m`, onInput: (v) => { state.lateral = v; later() } })
      panel.slider({ label: 'Clearance above terrain', min: 0, max: 2500, step: 100, value: state.vertical, format: (v) => `${v.toLocaleString('en-US')} ft`, onInput: (v) => { state.vertical = v; later() } })
      read = panel.readouts([['blocked', 'Map blocked'], ['route', 'Shortest route'], ['open', 'Lowest altitude with a route']])
      verdict = panel.verdict()
    })
    const later = () => { cancelAnimationFrame(timer); timer = requestAnimationFrame(draw) }
    ctx.onClose(() => cancelAnimationFrame(timer))

    function draw() {
      const h = state.alt * FT, v = state.vertical * FT
      if (space.lateral !== state.lateral || Math.abs(space.vertical - v) > 0.1) { space.inflate(state.lateral, v); land.updateFloor() }
      land.slice(h)
      let blocked = 0; for (const f of space.floor) if (f > h) blocked++
      read('blocked', `${(blocked / space.floor.length * 100).toFixed(0)}%`)
      const p = sliceProblem(space, start, goal, h), found = run(gridSearch(p))
      if (found.path) {
        const s = shortcut(found.path, p.segmentFree), pts = s.flatMap((a, i) => { const b = s[i + 1]; if (!b) return [{ ...a, h }]; return Array.from({ length: 24 }, (_, k) => ({ n: a.n + (b.n - a.n) * k / 24, e: a.e + (b.e - a.e) * k / 24, h })) })
        line.set(pts); wall.set(pts, terrain); wall.object.visible = true
        const north = s.some((q) => q.n > 3500 && Math.abs(q.e - 2700) < 3500)
        read('route', km(pathLength(s)), 'plan')
        verdict(north ? 'There is a way through the northern pass.' : 'The northern pass is shut at this altitude, but the southern gap is still open. The route goes the long way round.', north ? 'good' : 'warn')
      } else { line.set([]); wall.object.visible = false; read('route', 'None', 'bad'); verdict('No route at this altitude. Because the search covered every free cell, that is a proof and not a failure to find one.', 'bad') }
      let lo = 300, hi = 3200
      if (!space.connected(start, goal, hi)) read('open', 'None')
      else { for (let i = 0; i < 9; i++) { const m = (lo + hi) / 2; if (space.connected(start, goal, m)) hi = m; else lo = m } read('open', ft(Math.ceil(hi / FT / 50) * 50 * FT)) }
    }
    for (const [p, t] of [[start, 'Departure'], [goal, 'Approach']]) { const tag = stage.label(t, 'plan'); v3(p.n, p.e, 1500, tag.position); group.add(tag) }
    draw(); stage.look(v3(0, -600, 600), 50000, 180, 62)

    panel.text('Red hatching marks every place the airplane’s reference point may not go. Lower the altitude and the pass closes. Widen the side clearance and it closes sooner.')
    panel.heading('What goes into the clearance')
    panel.text('The margin is not the wingspan. It is everything that can put the airplane somewhere other than on the line:')
    panel.formula('clearance = tracking error + navigation error + map error + wingspan / 2 + reserve', 'Tracking error in this software peaks near 10 m. The reserve is much larger, because downdraughts and engine failures are not in the first three terms.')
    panel.text('Clearance has to shrink near an airport, or no airplane could ever take off or land. The planner here requires 45 m at first and lets the requirement grow with distance flown, as published departure procedures do.')
    panel.rules([
      '<b>Take the highest point in each cell,</b> not the middle one. A peak must never hide between grid points.',
      '<b>Inflate once, query often.</b> Growing the terrain takes 3 ms here. After that every collision check is a single array lookup.',
      '<b>Sample segments finer than a cell.</b> A long step can jump over a thin ridge.',
      '<b>Fold storms and airspace into the same test.</b> The planner should not care what an obstacle is made of.',
    ])
    panel.code('Growing obstacles', `
// Highest terrain within the side clearance, plus the vertical one
for (const cell of grid) {
  let highest = -Infinity
  for (const [dx, dy] of disc(lateral))
    highest = Math.max(highest, peak(cell.x + dx, cell.y + dy))
  floor[cell] = highest + vertical
}

free = (n, e, h) => inBounds(n, e) && floorAt(n, e) <= h && !inStorm(n, e)`, 'plan/cspace.js')
  },
}
