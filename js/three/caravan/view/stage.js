// Renderer, camera, light and sky. Scene axes: x east, y up, z south, one unit per metre.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

export const COLORS = {
  paper: 0xe9eef1, ink: 0x1a2940, magenta: 0xb4236e, blue: 0x1f63b5, orange: 0xd9730d, green: 0x0e8a6a,
  red: 0xc4302b, sky: 0x9cc3dd, haze: 0xdce7ec, white: 0xffffff,
}
export const SERIES = ['#b4236e', '#1f63b5', '#d9730d', '#0e8a6a']

/** World (north, east, up) to scene coordinates. */
export const v3 = (n, e, h, out = new THREE.Vector3()) => out.set(e, h, -n)

export class Stage {
  constructor(host) {
    this.host = host
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    host.appendChild(this.renderer.domElement)
    this.renderer.domElement.setAttribute('aria-label', '3D view of the airplane and terrain. Drag to look around, scroll to zoom.')
    this.labels = new CSS2DRenderer()
    this.labels.domElement.className = 'labels'
    host.appendChild(this.labels.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(42, 1, 1, 220000)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.12, zoomSpeed: 0.7, rotateSpeed: 0.55, maxPolarAngle: Math.PI * 0.495, minDistance: 14, maxDistance: 90000 })

    this.scene.add(new THREE.HemisphereLight(0xeef5fb, 0xb3ad97, 1.25))
    const sun = this.sun = new THREE.DirectionalLight(0xfff1dc, 2.0)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 4000 })
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05
    this.sunDirection = new THREE.Vector3(-0.55, 0.72, -0.42).normalize() // from the north-west, as map relief is lit
    this.scene.add(sun, sun.target)
    this.aimSun(new THREE.Vector3(), 100)

    this.scene.fog = new THREE.Fog(COLORS.haze, 1000, 60000)
    this.addSky()

    this.mode = 'map'; this.subject = null; this.flight = null
    this.frames = new Set()
    this.pointer = new THREE.Vector2(); this.raycaster = new THREE.Raycaster()
    new ResizeObserver(() => this.resize()).observe(host)
    this.resize()
    this.last = performance.now()
    this.renderer.setAnimationLoop((t) => this.tick(t))
  }

  addSky() {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x6ea6cb) }, haze: { value: new THREE.Color(COLORS.haze) }, paper: { value: new THREE.Color(COLORS.paper) } },
      vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0); gl_Position.z = 0.0; }', // never clipped by the near plane
      fragmentShader: `varying vec3 d; uniform vec3 top, haze, paper;
        void main(){ float y = normalize(d).y; vec3 c = y > 0. ? mix(haze, top, pow(clamp(y * 1.6, 0., 1.), .62)) : mix(haze, paper, clamp(-y * 6., 0., 1.));
        gl_FragColor = vec4(c, 1.);
        #include <colorspace_fragment>
        }`,
    })
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 24), material)
    this.sky.renderOrder = -10; this.sky.frustumCulled = false
    this.scene.add(this.sky)
    // Soft reflections for the airplane's paint come from the same sky
    const env = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(this.renderer), dome = new THREE.Mesh(
      new THREE.SphereGeometry(10, 32, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'varying vec3 d; void main(){ float y = normalize(d).y; vec3 c = y > 0. ? mix(vec3(.95,.97,1.), vec3(.42,.62,.8), pow(y, .6)) : mix(vec3(.72,.72,.62), vec3(.4,.42,.34), -y); gl_FragColor = vec4(c * .9, 1.); }',
      }))
    env.add(dome)
    this.scene.environment = pmrem.fromScene(env, 0.02).texture
    this.scene.environmentIntensity = 0.45
    dome.geometry.dispose(); dome.material.dispose(); pmrem.dispose()
  }

  /** Keep the shadow frustum on the airplane, long enough to reach the ground beneath it. */
  aimSun(position, agl, size = 1) {
    const reach = 60 * size
    this.sun.position.copy(position).addScaledVector(this.sunDirection, reach)
    this.sun.target.position.copy(position)
    const c = this.sun.shadow.camera, half = 14 * size
    c.left = c.bottom = -half; c.right = c.top = half
    c.far = reach + Math.max(40, agl / this.sunDirection.y + 60 * size)
    c.updateProjectionMatrix()
  }

  resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(w, h); this.labels.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.width = w; this.height = h
  }

  onFrame(fn) { this.frames.add(fn); return () => this.frames.delete(fn) }

  /** Frame a region from above. `from` is a compass bearing (degrees), `pitch` the look-down angle. */
  look(target, distance, from = 180, pitch = 50, instant = false) {
    this.mode = 'map'; this.subject = null
    const a = from * Math.PI / 180, p = pitch * Math.PI / 180
    // A narrow canvas needs more distance to keep the same region in view
    const d = distance * Math.max(1, 1.35 / this.camera.aspect)
    const position = target.clone().add(new THREE.Vector3(Math.sin(a) * Math.cos(p) * d, Math.sin(p) * d, -Math.cos(a) * Math.cos(p) * d))
    this.fly(position, target, instant)
  }

  fly(position, target, instant) {
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.camera.position.copy(position); this.controls.target.copy(target); this.move = null
    } else this.move = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: position.clone(), t1: target.clone(), u: 0 }
  }

  /** Follow a subject: { position: Vector3, heading: rad }. Dragging still orbits around it. */
  follow(subject, { distance = 38, from = 25, pitch = 14 } = {}, instant = false) {
    this.mode = 'follow'; this.subject = subject
    this.previous = { position: subject.position.clone(), heading: subject.heading }
    const h = subject.heading + Math.PI + from * Math.PI / 180, p = pitch * Math.PI / 180
    const at = subject.position, offset = new THREE.Vector3(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)).multiplyScalar(distance)
    this.fly(at.clone().add(offset), at.clone(), instant)
  }

  tick(t) {
    const dt = Math.min(0.1, (t - this.last) / 1000)
    this.last = t
    for (const fn of this.frames) fn(dt)
    if (this.subject) {
      const s = this.subject
      if (this.previous) {
        // Carry the camera along, turning with the airplane so the view stays behind it
        const turn = this.previous.heading - s.heading, d = Math.atan2(Math.sin(turn), Math.cos(turn))
        const shift = (p) => p.sub(this.previous.position).applyAxisAngle(THREE.Object3D.DEFAULT_UP, d).add(s.position)
        if (this.move) { shift(this.move.p1); this.move.t1.copy(s.position) } else { shift(this.camera.position); this.controls.target.copy(s.position) }
      }
      this.previous = { position: s.position.clone(), heading: s.heading }
    }
    if (this.move) {
      const m = this.move
      m.u = Math.min(1, m.u + dt / 1.3)
      const k = m.u < 0.5 ? 4 * m.u ** 3 : 1 - (-2 * m.u + 2) ** 3 / 2
      this.controls.target.lerpVectors(m.t0, m.t1, k)
      this.camera.position.lerpVectors(m.p0, m.p1, k)
      if (m.u >= 1) this.move = null
    }
    this.controls.update()
    this.keepAboveGround()
    const d = this.camera.position.distanceTo(this.controls.target)
    // Air perspective up close, a clean map from far away
    this.scene.fog.near = 2500 + d * 2.2; this.scene.fog.far = 42000 + d * 6
    this.camera.near = Math.max(0.8, Math.min(60, d * 0.02)); this.camera.updateProjectionMatrix()
    this.renderer.render(this.scene, this.camera)
    this.labels.render(this.scene, this.camera)
  }

  keepAboveGround() {
    if (!this.terrain) return
    const p = this.camera.position, g = this.terrain.height(-p.z, p.x) + 2.5
    if (p.y < g) p.y = g
  }

  /** Where a pointer event meets the ground: {n, e, h} or null. */
  pick(event, mesh) {
    const r = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set((event.clientX - r.left) / r.width * 2 - 1, -(event.clientY - r.top) / r.height * 2 + 1)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    if (mesh) return this.raycaster.intersectObject(mesh, true)[0] || null
    // March the ray over the height field; much cheaper than testing 300,000 triangles
    const { origin: o, direction: d } = this.raycaster.ray
    let last = 0
    for (let s = 0; s < 140000; s += Math.max(20, s * 0.004)) {
      const x = o.x + d.x * s, y = o.y + d.y * s, z = o.z + d.z * s
      if (y < this.terrain.height(-z, x)) {
        let a = last, b = s
        for (let i = 0; i < 12; i++) { const m = (a + b) / 2; if (o.y + d.y * m < this.terrain.height(-(o.z + d.z * m), o.x + d.x * m)) b = m; else a = m }
        return { n: -(o.z + d.z * b), e: o.x + d.x * b, h: o.y + d.y * b }
      }
      last = s
    }
    return null
  }

  label(text, className = '') {
    const el = document.createElement('div')
    el.className = `tag ${className}`; el.textContent = text
    const o = new CSS2DObject(el)
    o.setText = (t) => { if (el.textContent !== t) el.textContent = t }
    return o
  }
}

/** Remove an object and free its GPU memory. */
export function dispose(object) {
  object.traverse((o) => {
    if (o.isCSS2DObject) o.element.remove()
    if (!o.userData.sharedGeometry) o.geometry?.dispose()
    if (!o.userData.sharedMaterial) for (const m of [].concat(o.material || [])) { m.map?.dispose?.(); m.dispose() }
  })
  object.removeFromParent()
}
