// Page shell: builds the shared world once, then swaps chapters in and out of it.
import * as THREE from 'three'
import { Terrain } from './sim/world.js'
import { CSpace } from './plan/cspace.js'
import { planFlight } from './plan/trajectory.js'
import { Stage, dispose, v3 } from './view/stage.js'
import { buildTerrain, buildAirports, buildTrees } from './view/landscape.js'
import { FlightView } from './view/flightview.js'
import { Profile } from './view/charts.js'
import { Panel, el } from './view/ui.js'
import { CHAPTERS } from './lessons/index.js'

const $ = (id) => document.getElementById(id)
const CLEARANCE = { lateral: 600, vertical: 300 }

async function main() {
  // Let the loading message paint before the terrain takes the main thread
  await new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); setTimeout(r, 250) })
  await Promise.race([document.fonts?.load('700 40px "B612"'), new Promise((r) => setTimeout(r, 1500))])
  const terrain = new Terrain(), space = new CSpace(terrain, CLEARANCE)
  const stage = new Stage($('stage'))
  stage.terrain = terrain
  const land = buildTerrain(terrain, space), airports = buildAirports(stage), trees = buildTrees(terrain)
  stage.scene.add(land, airports, trees)
  stage.look(v3(0, 0, 400), 52000, 180, 54, true)

  const panel = new Panel($('chapter')), profile = new Profile($('profile'))
  let base = null, hintTimer = 0, current = null, number = -1
  const hint = (text, tone = '', seconds = 0) => {
    const h = $('hint'); h.textContent = text; h.className = `hint ${tone}`; h.hidden = !text; hintTimer = seconds || Infinity
  }

  function open(i, push = true) {
    current?.close()
    number = i
    const chapter = CHAPTERS[i], group = new THREE.Group(), cleanup = [], frames = []
    stage.scene.add(group)
    space.storms = []
    if (space.lateral !== CLEARANCE.lateral || space.vertical !== CLEARANCE.vertical) { space.inflate(CLEARANCE.lateral, CLEARANCE.vertical); land.updateFloor() }
    land.slice(null)
    panel.clear(); profile.clear()
    $('instruments').hidden = $('transport').hidden = true; $('instruments').replaceChildren(); $('transport').replaceChildren()
    hint('')
    panel.add(el('div', { class: 'part' }, chapter.part)); panel.add(el('h2', {}, chapter.title))
    const ctx = {
      stage, terrain, space, land, airports, trees, panel, profile, group, hint,
      instruments: $('instruments'), transport: $('transport'),
      basePlan: () => (base ??= planFlight(space)),
      flight: (options) => { const v = new FlightView(ctx, options); frames.push((dt) => v.update(dt)); cleanup.push(() => v.dispose()); ctx.active = v; return v },
      every: (fn) => frames.push(fn), onClose: (fn) => cleanup.push(fn),
      active: null,
    }
    const off = stage.onFrame((dt) => { for (const fn of frames) fn(dt); hintTimer -= dt; if (hintTimer < 0) hint('') })
    current = { ctx, close() { off(); cleanup.reverse().forEach((fn) => fn()); dispose(group) } }
    chapter.setup(ctx)

    document.title = `${chapter.name} – Caravan GNC`
    if (push) history.pushState(null, '', `#${chapter.id}`)
    $('previous').disabled = i === 0
    const next = CHAPTERS[i + 1]
    $('next').textContent = next ? `Next: ${next.name}` : 'Back to the first chapter'
    menu(false); progress()
  }

  const parts = [...new Set(CHAPTERS.map((c) => c.part))]
  function progress() {
    $('progress').replaceChildren(...parts.map((part) => {
      const mine = CHAPTERS.map((c, i) => [c, i]).filter(([c]) => c.part === part)
      return el('span', { style: `--n:${mine.length}`, title: part }, mine.map(([, i]) => el('i', { class: i < number ? 'past' : i === number ? 'here' : '' })))
    }))
    $('contents').replaceChildren(...parts.flatMap((part) => [el('h2', {}, part), el('ol', {}, CHAPTERS.map((c, i) => [c, i]).filter(([c]) => c.part === part)
      .map(([c, i]) => el('li', {}, el('button', { type: 'button', 'aria-current': i === number ? 'page' : null, onclick: () => go(i) }, el('span', {}, i + 1), c.name))))]))
  }
  function menu(show) { $('contents').hidden = !show; $('contents-button').setAttribute('aria-expanded', show); $('contents-button').textContent = show ? 'Close' : 'Chapters' }
  function go(i) { open((i + CHAPTERS.length) % CHAPTERS.length); $('chapter').focus({ preventScroll: true }) }

  $('contents-button').addEventListener('click', () => menu($('contents').hidden))
  $('previous').addEventListener('click', () => go(number - 1))
  $('next').addEventListener('click', () => go(number + 1))
  const fromHash = () => Math.max(0, CHAPTERS.findIndex((c) => c.id === location.hash.slice(1)))
  addEventListener('popstate', () => open(fromHash(), false))
  addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return
    if (ev.key === 'Escape' && !$('contents').hidden) { menu(false); $('contents-button').focus(); return }
    if (ev.target.closest('input, button, select, summary, a, pre')) return
    if (ev.key === ' ' && current.ctx.active) { ev.preventDefault(); current.ctx.active.play() }
  })
  open(fromHash(), false)
  $('loading').remove()
  // Handy in the browser console, and used by the smoke test
  window.caravan = { stage, terrain, space, open, get ctx() { return current.ctx }, chapters: CHAPTERS }
}

main().catch((error) => {
  console.error(error)
  const box = $('loading') || document.body.appendChild(el('div', { class: 'loading' }))
  box.textContent = /WebGL/i.test(error.message) ? 'This page needs WebGL. Turn on hardware acceleration in your browser settings, then reload.' : `The page could not start: ${error.message}`
})
