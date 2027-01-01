import * as THREE from 'three'
import { eulerToQuat } from '../sim/dynamics.js'
import { buildAirplane } from '../view/airplane.js'
import { Arrow } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { wrapPi, wrap2Pi } from '../sim/aircraft.js'
import { DEG, KT, compass, minus } from './common.js'

export default {
  id: 'frames', part: 'The airplane', name: 'Frames of reference', title: 'Frames: pointing is not going',
  setup(ctx) {
    const { panel, stage, group } = ctx, home = { n: 2500, e: -10500, h: 1500 }
    const state = { psi: 40, theta: 5, phi: 20, wind: 25, from: 300 }
    const plane = buildAirplane(); group.add(plane)
    const make = (color, text, cls) => { const a = new Arrow(color, 0.09), tag = stage.label(text, `axis ${cls || ''}`); group.add(a.object, tag); return { a, tag } }
    const body = [make(COLORS.blue, 'x nose', 'handle'), make(COLORS.blue, 'y right wing', 'handle'), make(COLORS.blue, 'z down', 'handle')]
    const world = [make(COLORS.ink, 'North'), make(COLORS.ink, 'East'), make(COLORS.ink, 'Down')]
    const tri = [make(COLORS.blue, 'Through the air', 'handle'), make(COLORS.orange, 'Wind'), make(COLORS.ink, 'Over the ground')]
    const put = (x, from, vec, on, where = 1) => { x.a.object.visible = x.tag.visible = on; if (!on) return; x.a.set(from, vec); x.tag.position.copy(from).addScaledVector(vec, where).add(vec.clone().normalize().multiplyScalar(where === 1 ? 1.1 : 0)) }
    let mode = 'axes', read, verdict

    panel.text('A gyro reports rotation about the airplane’s own axes. A map is drawn in north and east. The wind moves the air itself. Most guidance bugs come from mixing these up.', 'lead')
    panel.controls(() => {
      panel.choice({ label: 'Show', value: mode, options: [{ value: 'axes', label: 'Body and world axes' }, { value: 'wind', label: 'Wind triangle' }], onChange: (v) => { mode = v; look(); draw() } })
      const s = (key, label, min, max, format) => panel.slider({ label, min, max, value: state[key], format, onInput: (v) => { state[key] = v; draw() } })
      s('psi', 'Heading', 0, 359, compass); s('theta', 'Pitch', -30, 89, (v) => `${minus(v)}°`); s('phi', 'Bank', -60, 60, (v) => (v ? `${Math.abs(v)}° ${v > 0 ? 'right' : 'left'}` : '0°'))
      s('wind', 'Wind speed', 0, 50, (v) => `${v} kt`); s('from', 'Wind from', 0, 359, compass)
      read = panel.readouts([['heading', 'Heading'], ['track', 'Track over ground'], ['drift', 'Drift'], ['gs', 'Ground speed'], ['rate', 'Heading rate per 1°/s of yaw']])
      verdict = panel.verdict()
    })

    function look() { const t = v3(home.n, home.e, home.h); if (mode === 'axes') stage.look(t, 30, 215, 16); else stage.look(t, 46, 200, 62) }
    function draw() {
      const psi = state.psi * DEG, theta = state.theta * DEG, phi = state.phi * DEG, s = { ...home, q: eulerToQuat(phi, theta, psi) }
      plane.pose(s); plane.animate({ da: 0, de: 0, dr: 0, flap: 0, engineOn: true, power: 0.6, gs: 0, tas: 60, t: 0.5, wheelsDown: 0 }, 0)
      const at = v3(home.n, home.e, home.h), axis = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(plane.quaternion), wind = mode === 'wind'
      put(body[0], at, axis(0, 0, -11), !wind); put(body[1], at, axis(11, 0, 0), !wind); put(body[2], at, axis(0, -8, 0), !wind)
      const L = 9
      put(world[0], at, new THREE.Vector3(0, 0, -L), !wind); put(world[1], at, new THREE.Vector3(L, 0, 0), !wind); put(world[2], at, new THREE.Vector3(0, -L * 0.7, 0), !wind)
      // Speeds on a common scale: 10 kt is 1.6 m
      const V = 110 * Math.cos(theta), k = 0.16, vn = V * Math.cos(psi), ve = V * Math.sin(psi), wn = -state.wind * Math.cos(state.from * DEG), we = -state.wind * Math.sin(state.from * DEG)
      const gn = vn + wn, ge = ve + we, gs = Math.hypot(gn, ge), track = Math.atan2(ge, gn), low = at.clone().add(new THREE.Vector3(0, -3.2, 0))
      const a = new THREE.Vector3(ve * k, 0, -vn * k), w = new THREE.Vector3(we * k, 0, -wn * k), g = new THREE.Vector3(ge * k, 0, -gn * k)
      put(tri[0], low, a, wind, 0.62); put(tri[1], low.clone().add(a), w, wind && state.wind > 1, 0.5); put(tri[2], low, g, wind)
      const drift = wrapPi(track - psi) / DEG
      read('heading', compass(state.psi)); read('track', compass(wrap2Pi(track) / DEG)); read('drift', Math.abs(drift) < 0.5 ? 'None' : `${Math.abs(drift).toFixed(0)}° ${drift > 0 ? 'right' : 'left'}`); read('gs', `${gs.toFixed(0)} kt`)
      const rate = 1 / Math.cos(theta); read('rate', `${rate.toFixed(rate > 10 ? 0 : 2)}°/s`, rate > 4 ? 'bad' : '')
      if (state.theta > 75) verdict('Close to vertical, heading and bank turn into the same rotation and heading rates blow up. This is gimbal lock. Store attitude as a quaternion and it never happens.', 'bad')
      else if (Math.abs(drift) > 3) verdict(`Steer the nose at a waypoint and you will miss it: the airplane is really moving ${Math.abs(drift).toFixed(0)}° to the ${drift > 0 ? 'right' : 'left'} of where it points.`, 'warn')
      else verdict('Little drift here. Turn up the wind, or turn across it, and watch heading and track separate.')
    }
    look(); draw()

    panel.heading('Four frames, four jobs')
    panel.table(['Frame', 'What belongs in it'])([
      ['Body: nose, right wing, down', 'Gyros, accelerometers, control surfaces'],
      ['World: north, east, down', 'Position, ground velocity, wind, terrain'],
      ['Air: along the airflow', 'Lift, drag, angle of attack, airspeed'],
      ['Path: along track, cross track', 'Guidance errors, runway alignment'],
    ])
    panel.text('Three rotations connect body to world, in this order: heading, then pitch, then bank. Swap the order and you get a different attitude.')
    panel.formula('<var>v</var><sub>world</sub> = R(ψ) R(θ) R(φ) <var>v</var><sub>body</sub>', 'ψ heading, θ pitch, φ bank')
    panel.formula('<var>v</var><sub>ground</sub> = <var>v</var><sub>air</sub> + <var>w</var>', 'The wind triangle. Lift depends on the first term on the right; arriving depends on the left.')
    panel.rules([
      '<b>Put the frame in the variable name.</b> <code>vel_ned</code> and <code>vel_body</code> cannot be confused in review. <code>vel</code> can.',
      '<b>Integrate attitude as a quaternion.</b> Convert to heading, pitch and bank only for people and for logs.',
      '<b>Guide on track, not heading.</b> Chapter 11 lets you try the mistake.',
      '<b>Wrap every angle difference to ±180°.</b> A turn from 350° to 010° is 20°, not 340°.',
      '<b>Keep one unit system inside.</b> This software uses SI throughout and converts to feet and knots at the display.',
    ])
    panel.code('Body axes to world axes', `
// Quaternion to rotation matrix, first column:
// where the nose points, in north-east-down
north = 1 - 2 * (y * y + z * z)
east  = 2 * (x * y + w * z)
down  = 2 * (x * z - w * y)

// Shortest way round the compass
const wrapPi = (a) => {
  a = (a + Math.PI) % (2 * Math.PI)
  return a < 0 ? a + Math.PI : a - Math.PI
}`, 'sim/dynamics.js')
  },
}
