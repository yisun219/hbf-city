import * as THREE from 'three'
import './styles/app.css'

import { createBus } from './core/bus'
import { HBF } from './core/hbf-spec'
import { lang, onLang, setLang, t } from './core/i18n'
import { Registry } from './core/registry'
import { P, onThemeMode, setThemeMode, themeMode, themed, toggleThemeMode } from './core/theme'
import type { ComponentDef, FocusSpec, SceneState, WorldContext, WorldModule } from './core/types'
import { clamp, damp } from './core/util'
import { createCameraRig } from './engine/camera'
import { createLabels } from './engine/labels'
import { createPicker } from './engine/picker'
import { createBlockScope } from './ui/block-scope'
import type { BlockScope } from './ui/block-scope'
import { createBlockTip } from './ui/block-tip'
import { createRenderer } from './engine/renderer'
import { MODELS } from './sim/models'
import type { ModelId } from './sim/models'
import { SERIES, SERIES_UNITS } from './sim/history'
import { DEFAULT_SIM, EVICT_POLICIES, HBM_ROLES, createSim, suggestedLoad } from './sim/sim'
import type { EvictPolicy, FollowInfo, HbmRole, Sim } from './sim/sim'
import { BLOCKS, POLICIES, SbState, WIDTHS, domainDies } from './sim/store'
import type { InterleaveWidth, PolicyId } from './sim/store'
import { TRACES } from './sim/workload'
import type { WorkloadId } from './sim/workload'
import { el } from './ui/dom'
import { createHud } from './ui/hud'
import type { Hud } from './ui/hud'
import { createInspector } from './ui/panel'
import type { Inspector } from './ui/panel'
import { SPEEDS, createSimPanel } from './ui/sim-panel'
import type { Scenario, SimPanel } from './ui/sim-panel'
import { createSearch } from './ui/search'
import type { Search } from './ui/search'
import { shareUrl, writeScenario } from './ui/share'
import { createTrail } from './ui/trail'
import type { Crumb, Trail } from './ui/trail'
import { createTour } from './ui/tour'
import type { Tour } from './ui/tour'
import { createActivity } from './world/activity'
import { createGpu } from './world/gpu'
import { createStacks } from './world/hbf-stack'
import { DEFAULT_VERTICAL_SCALE, FEATURED_STACK, LIFT_BASE, STACK, STACK_SITES, VIEW } from './world/layout'
import { createOccupancyAtlas } from './world/occupancy'
import { createPackage } from './world/package'
import { HBM_SITE, createHbmStack } from './world/hbm-stack'
import { createSimView } from './world/sim-view'
import type { BlockView } from './world/sim-view'
import { createSky } from './world/sky'

/* ============================================================================
 * HBFCity — boot.
 *
 * Order: renderer -> camera -> world -> simulator -> labels and picking ->
 * UI -> loop. The world reads SceneState and the simulator; the UI edits
 * SceneState and the scenario and talks over the bus. The UI is rebuilt from
 * that state whenever the language changes.
 *
 * URL parameters (for review and screenshots):
 *   lang=en|zh   theme=day|night   view=home|overview|stack   stack=0..5
 *   open=0..1    die=0..15   scale=1..12   labels=0|1   select=<id>  focus=<id>
 *   block=0..511 pins that block of the selected die (with die= or select=)
 *   model=deepseek-v3|qwen3-235b|hunyuan3|kimi-k2|llama3-405b|llama4-maverick
 *   workload=toC|toB|coding|thinking
 *   policy=arrival|hbflex-pack|hbflex|greedy|flashaccel|tamer-pack|tamer-wear|tamer
 *   width=1|4|16   evict=lru|fifo|reuse
 *   compare=<a second policy, run on the same requests>
 *   load=<x suggested>   speed=<sim s per s>
 *   play=0|1   skip=<hours simulated before the first frame>   blocks=state|wear
 *   tour=<stop 1..8>   settle=1 jumps animations to their targets
 * ==========================================================================*/

/**
 * A named view, pulled back on narrow or portrait screens so the package still
 * fits: the views are framed for a 16:10 window, and a narrower window sees
 * less horizontally at the same distance.
 */
function fitted(view: { target: readonly number[]; pos: readonly number[] }): { target: [number, number, number]; pos: [number, number, number] } {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight)
  const k = Math.min(2.3, Math.max(1, Math.sqrt(1.6 / aspect)))
  const [tx, ty, tz] = view.target
  const [px, py, pz] = view.pos
  return { target: [tx, ty, tz], pos: [tx + (px - tx) * k, ty + (py - ty) * k, tz + (pz - tz) * k] }
}
const goHome = (rig: { setView(t: readonly number[], p: readonly number[]): void }) => {
  const v = fitted(VIEW.home)
  rig.setView(v.target, v.pos)
}
const goOverview = (rig: { setView(t: readonly number[], p: readonly number[]): void }) => {
  const v = fitted(VIEW.overview)
  rig.setView(v.target, v.pos)
}

const params = new URLSearchParams(location.search)
/** Screenshot mode: animations jump to their targets. */
const settleMode = params.get('settle') === '1'
const bootFill = document.getElementById('boot-fill')
const bootStatus = document.getElementById('boot-status')
document.documentElement.lang = lang() === 'zh' ? 'zh-CN' : 'en'
document.title = t('doc.title')

function progress(pct: number, label: string): Promise<void> {
  if (bootFill) bootFill.style.width = `${pct}%`
  if (bootStatus) bootStatus.textContent = label
  // Yield so the bar paints; a background tab never fires rAF, so race a timer.
  return new Promise((r) => {
    let done = false
    const go = () => {
      if (!done) {
        done = true
        r()
      }
    }
    requestAnimationFrame(go)
    setTimeout(go, 30)
  })
}

function pick<T extends string | number>(name: string, allowed: readonly T[], fallback: T): T {
  const v = params.get(name)
  if (v === null) return fallback
  const hit = allowed.find((a) => String(a) === v)
  return hit ?? fallback
}

const BASE_PARTS = new Set(['base', 'phy', 'ctrl', 'sram', 'landing', 'debug'])

async function boot(): Promise<void> {
  const canvasRoot = document.getElementById('canvas-root')!
  const labelsRoot = document.getElementById('labels-root')!
  const hudRoot = document.getElementById('hud')!

  const probe = document.createElement('canvas').getContext('webgl2')
  if (!probe) {
    if (bootStatus) bootStatus.textContent = t('boot.noWebgl')
    return
  }
  probe.getExtension('WEBGL_lose_context')?.loseContext()

  const themeParam = params.get('theme')
  // a link's mode applies to this visit only; it does not overwrite the visitor's choice
  if (themeParam === 'day' || themeParam === 'light') setThemeMode('day', false)
  else if (themeParam === 'night' || themeParam === 'dark') setThemeMode('night', false)
  document.documentElement.dataset.theme = themeMode()

  const N = HBF.stacksPerGpu
  const state: SceneState = {
    explodeTarget: new Array(N).fill(0),
    explode: new Array(N).fill(0),
    liftedDieTarget: new Array(N).fill(-1),
    liftedDie: new Array(N).fill(-1),
    lift: new Array(N).fill(0),
    verticalScaleTarget: DEFAULT_VERTICAL_SCALE,
    verticalScale: DEFAULT_VERTICAL_SCALE,
    showBulkSilicon: true,
    labels: params.get('labels') !== '0',
    focusStack: FEATURED_STACK,
    memory: params.get('memory') === 'hbm1' ? 'hbm1' : 'hbf',
  }
  const pStack = params.has('stack') ? Number(params.get('stack')) : NaN
  if (Number.isInteger(pStack) && pStack >= 0 && pStack < N) state.focusStack = pStack
  const openParam = Number(params.get('open'))
  const pOpen = params.has('open') && Number.isFinite(openParam) ? clamp(openParam, 0, 1) : 0.62
  state.explodeTarget[state.focusStack] = pOpen
  const pScale = params.has('scale') ? Number(params.get('scale')) : NaN
  if (pScale >= 1 && pScale <= 24) {
    state.verticalScale = pScale
    state.verticalScaleTarget = pScale
  }

  const bus = createBus()
  const registry = new Registry()

  await progress(10, t('boot.renderer'))
  const gfx = createRenderer(canvasRoot)
  const { scene, camera } = gfx

  await progress(20, t('boot.camera'))
  const rig = createCameraRig(camera, gfx.dom)
  camera.position.set(...fitted(VIEW.home).pos)
  rig.controls.target.set(...VIEW.home.target)
  rig.controls.update()

  const ctx: WorldContext = {
    scene,
    bus,
    state,
    quality: gfx.quality,
    register: (def: ComponentDef) => registry.register(def),
  }

  await progress(30, t('boot.sky'))
  scene.add(createSky())

  const modules: WorldModule[] = []
  const add = <T extends WorldModule>(m: T): T => {
    modules.push(m)
    scene.add(m.group)
    return m
  }

  await progress(42, t('boot.package'))
  const pkg = add(createPackage(ctx))

  await progress(55, t('boot.gpu'))
  const gpu = add(createGpu(ctx))

  await progress(66, t('boot.atlas'))
  const occupancy = createOccupancyAtlas()
  const activity = createActivity()
  const simView = createSimView(occupancy)

  await progress(76, t('boot.stacks'))
  const stacks = add(createStacks(ctx, occupancy, activity))
  const hbmStack = add(createHbmStack(ctx))

  /* ---- simulator ------------------------------------------------------------- */
  await progress(84, t('boot.sim'))
  const modelIds = Object.keys(MODELS) as ModelId[]
  const workloadIds = Object.keys(TRACES) as WorkloadId[]
  const policyIds = Object.keys(POLICIES) as PolicyId[]
  let scenario: Scenario = {
    model: pick('model', modelIds, 'deepseek-v3'),
    workload: pick('workload', workloadIds, 'toC'),
    policy: pick('policy', policyIds, 'hbflex'),
    width: pick<InterleaveWidth>('width', WIDTHS, 1),
    loadScale: params.has('load') ? clamp(Number(params.get('load')) || 1, 0.25, 1.5) : 1,
    memory: state.memory,
    hbmRole: pick<HbmRole>('hbm', HBM_ROLES, 'decode'),
    evict: pick<EvictPolicy>('evict', EVICT_POLICIES, 'lru'),
  }
  let speed = params.has('speed') ? Number(params.get('speed')) || 600 : 600
  if (!(SPEEDS as readonly number[]).includes(speed)) speed = 600
  let playing = params.get('play') !== '0'
  let load = 0
  let sim: Sim = makeSim(scenario)
  let compare: PolicyId | null = pick<PolicyId | ''>('compare', policyIds, '') || null
  if (compare === scenario.policy) compare = null
  /** the compared run: the same requests (same seed and load) under another policy; drawn only as numbers */
  let simB: Sim | null = compare ? makeSim(scenario, compare) : null

  /**
   * The shown run records every page's owner for the page-by-page block view
   * (tens of megabytes); a compared run and phones go without.
   */
  function makeSim(s: Scenario, policy: PolicyId = s.policy, shown = policy === s.policy): Sim {
    load = Math.min(1.5, suggestedLoad(s.model, s.workload, s.width, DEFAULT_SIM.maxBatch, s.memory) * s.loadScale)
    return createSim({
      model: s.model,
      workload: s.workload,
      policy,
      width: s.width,
      load,
      seed: 7,
      memory: s.memory,
      hbmRole: s.hbmRole,
      evict: s.evict,
      trackPages: shown && window.innerWidth > 900,
    })
  }

  themed((mode, palette) => {
    simView.setPalette(mode, palette)
    simView.repaintAll(sim.store)
  })

  const skipHours = params.has('skip') ? clamp(Number(params.get('skip')) || 0, 0, 72) : 0
  // A link's simulated time is replayed after the page is up, in slices, so
  // the page never freezes; screenshot mode replays it before the first frame.
  if (skipHours > 0 && settleMode) {
    await progress(88, t('boot.skip', { h: skipHours }))
    sim.run(skipHours * 3600)
    simB?.run(skipHours * 3600)
    simView.repaintAll(sim.store)
  }

  await progress(92, t('boot.labels'))
  const labels = createLabels(labelsRoot, registry, bus)
  // the NAND block under the cursor, once the camera is close enough for blocks to matter
  const blockTip = createBlockTip(document.body)
  const picker = createPicker({
    dom: gfx.dom,
    camera,
    registry,
    bus,
    onHoverHit: (hit, x, y) => {
      const b = hit && hit.distance < 600 ? stacks.blockAt(hit) : null
      if (!b) {
        hoverSb = -1
        return blockTip.hide()
      }
      hoverPoint.copy(hit!.point)
      const store = sim.store
      const w = store.width
      const perStack = HBF.diesPerStack / w
      // the die's interleave domain, as in domainDies(): dies k, k + 16/w, ...
      const sb = (b.stack * perStack + (b.die % perStack)) * BLOCKS + b.block
      hoverSb = sb
      const st = store.state[sb]
      blockTip.show(x, y, {
        ...b,
        state: st === SbState.Weights ? 'weights' : st === SbState.Free ? 'free' : st === SbState.Open ? 'open' : 'closed',
        written: store.written[sb],
        valid: store.valid[sb],
        erases: store.erase[sb],
        width: w,
        mine: followMine.get(sb),
      })
    },
  })
  scene.add(picker.group)
  gfx.refreshEnvironment()

  /* ---- camera framing ------------------------------------------------------- */
  let selected: string | null = null
  const box = new THREE.Box3()
  const center = new THREE.Vector3()
  const size = new THREE.Vector3()

  function focusFor(def: ComponentDef): FocusSpec {
    def.bounds(box)
    box.getCenter(center)
    box.getSize(size)
    const r = Math.max(size.x, size.z, size.y * 0.6)
    const site = def.stack !== undefined ? STACK_SITES[def.stack] : null
    let dir: [number, number, number] = [0.42, 0.78, 0.62]
    let distance = clamp(r * 2.1 + 40, 50, 2400)
    if (site && def.die !== undefined) {
      center.y = box.max.y
      // from above and beyond the drawer, so the stack stays at the edge of frame
      dir = [-site.inward * 0.55, 1.1, 0.62]
      distance = clamp(r * 1.15 + 20, 60, 600)
    } else if (site && def.district === 'package') {
      // a stack's UCIe link: side-on from outside the package, so the GPU's
      // PHY edge sits on one side of the lanes and the opened stack, with its
      // TSVs, on the other; the generic stack direction would put the camera
      // inside the opened stack
      const out = site.z === 0 ? 1 : Math.sign(site.z)
      // centre a little inside the stack: the GPU is wider than a stack and would fill the frame
      center.x = site.phyEdgeX - site.inward * STACK.length * 0.35
      center.y = 50
      dir = [0, 0.5, out]
      distance = clamp(r * 4 + 140, 300, 700)
    } else if (site && (def.doc === 'tsv' || def.doc === 'tsvPower')) {
      // TSVs run between the dies: from beside the opened stack, level with its middle
      dir = [-site.inward * 0.6, 0.35, 0.75]
      distance = clamp(r * 1.5 + 60, 160, 700)
    } else if (site && def.district === 'stack' && def.id !== `stack.${def.stack}`) {
      // base-die parts: look down into the opened gap from outside the stack
      center.y = box.max.y
      dir = [-site.inward * 0.7, 1.2, 0.6]
      distance = clamp(Math.max(size.x, size.z) * 2.1 + 60, 80, 620)
    } else if (site && def.district === 'gpu') {
      // a GPU part facing a stack: from above the GPU, so no stack stands in between
      dir = [site.inward * 0.35, 1, 0.45]
      distance = clamp(r * 2.4 + 80, 160, 600)
    } else if (site) {
      dir = [-site.inward * 0.7, 0.62, 0.62]
    } else if (def.district === 'gpu') {
      // close and steep: a click on the GPU should fill the view with its floor plan
      dir = [0.12, 1, 0.42]
      distance = clamp(r * 1.3 + 25, 60, 900)
    } else if (def.district === 'package') {
      dir = [0.5, 0.9, 0.7]
      distance = clamp(r * 1.4 + 60, 60, 2400)
    }
    return { target: [center.x, center.y, center.z], distance, dir }
  }

  /** frames drawn so far */
  let frameNo = 0
  /** A delayed flight still waiting to start; any newer camera move cancels it. */
  let flyTimer = 0
  function cancelFlight(): void {
    if (flyTimer) window.clearTimeout(flyTimer)
    flyTimer = 0
  }
  /** The stack around `def` has finished opening, sliding out a die or lifting its cores, so its bounds are final. */
  function staged(def: ComponentDef): boolean {
    if (Math.abs(state.verticalScale - state.verticalScaleTarget) > 0.02) return false
    if (def.stack === undefined) return true
    const s = def.stack
    const goal = state.liftedDieTarget[s] !== -1 ? 1 : 0
    return (
      Math.abs(state.explode[s] - state.explodeTarget[s]) < 0.01 &&
      state.liftedDie[s] === state.liftedDieTarget[s] &&
      Math.abs(state.lift[s] - goal) < 0.01
    )
  }
  function flyToId(id: string): void {
    const def = registry.get(id)
    if (!def) return
    cancelFlight()
    // A die slides out, the base is uncovered or a stack opens first: frame the
    // part where it ends up, once it has stopped moving. The limit counts frames,
    // not seconds: a deep link asks before the first frame, and those are slow.
    const moves = def.die !== undefined || BASE_PARTS.has(def.doc) || def.doc === 'tsv' || def.doc === 'tsvPower' || def.doc === 'stack'
    if (settleMode) rig.flyTo(focusFor(def), 0.001)
    else if (!moves) rig.flyTo(focusFor(def))
    else {
      const until = frameNo + 240
      const poll = () => {
        flyTimer = 0
        if (!staged(def) && frameNo < until) {
          flyTimer = window.setTimeout(poll, 60)
          return
        }
        rig.flyTo(focusFor(def))
      }
      flyTimer = window.setTimeout(poll, 60)
    }
  }
  const home = () => {
    cancelFlight()
    goHome(rig)
  }
  const overview = () => {
    cancelFlight()
    goOverview(rig)
  }
  // a drag or zoom by the reader wins over a flight that has not started yet
  rig.controls.addEventListener('start', cancelFlight)

  /* ---- selection --------------------------------------------------------------- */
  /** Open the stack and slide out the die, or lift the cores off a base part, as selecting `def` does. */
  function stage(def: ComponentDef | undefined): void {
    if (def?.stack !== undefined) state.focusStack = def.stack
    if (def?.die !== undefined && def.stack !== undefined) {
      const s = def.stack
      if (state.explodeTarget[s] < 0.3) state.explodeTarget[s] = 0.45
      for (let k = 0; k < N; k++) if (k !== s) state.liftedDieTarget[k] = -1
      state.liftedDieTarget[s] = def.die
    } else if (def?.stack !== undefined && BASE_PARTS.has(def.doc)) {
      // uncover the base die: lift the whole core-die stack off it
      const s = def.stack
      for (let k = 0; k < N; k++) state.liftedDieTarget[k] = k === s ? LIFT_BASE : -1
    } else if (def?.stack !== undefined && (def.doc === 'tsv' || def.doc === 'tsvPower')) {
      // TSVs only show between the dies of an opened stack
      const s = def.stack
      state.explodeTarget[s] = Math.max(state.explodeTarget[s], 0.7)
      for (let k = 0; k < N; k++) state.liftedDieTarget[k] = -1
    } else {
      for (let k = 0; k < N; k++) state.liftedDieTarget[k] = -1
    }
    if (settleMode) {
      for (let k = 0; k < N; k++) {
        state.explode[k] = state.explodeTarget[k]
        state.liftedDie[k] = state.liftedDieTarget[k]
        state.lift[k] = state.liftedDie[k] !== -1 ? 1 : 0
      }
      stacks.update(0, state)
    }
  }

  /** The interleave domain of a core die, in the shown simulation. */
  function domainOfDie(stack: number, die: number): number {
    const perStack = HBF.diesPerStack / sim.store.width
    return stack * perStack + (die % perStack)
  }

  function select(id: string | null): void {
    // clicking a block on a core die pins it for the page-by-page view; the
    // pin stays while dies of its domain are selected
    const picked = id ? registry.get(id) : undefined
    const dom = picked?.doc === 'coreDie' && picked.stack !== undefined && picked.die !== undefined ? domainOfDie(picked.stack, picked.die) : -1
    if (dom >= 0 && hoverSb >= 0 && Math.floor(hoverSb / BLOCKS) === dom) pinnedSb = hoverSb
    else if (dom < 0 || Math.floor(pinnedSb / BLOCKS) !== dom) pinnedSb = -1
    applyHighlight()
    selected = id
    picker.setSelected(id)
    labels.setHighlight(id)
    inspector.show(id)
    hud.setRightVisible(!id)
    peeking = false
    // keep the subject clear of the inspector on wide screens
    rig.setRightInset(rightInset(), settleMode)
    const def = id ? registry.get(id) : undefined
    stacks.setSelectedDie(def?.stack ?? -1, def?.die ?? -1)
    stage(def)
    hud.sync()
  }

  /** Space the scene leaves on the right for the inspector or, while peeking, the Live panel. */
  let peeking = false
  function rightInset(): number {
    if (window.innerWidth <= 900) return 0
    return selected ? Math.min(400, window.innerWidth * 0.3) : peeking ? 330 : 0
  }

  /** Frame a part as a selection would, but keep its notes closed so the Live panel stays in view. */
  function peek(id: string): void {
    select(null)
    const def = registry.get(id)
    if (!def) return
    stage(def)
    peeking = true
    rig.setRightInset(rightInset(), settleMode)
    hud.sync()
    flyToId(id)
  }

  /**
   * A click selects and zooms: the camera flies to whatever was clicked, so
   * one click on the GPU or on a stack brings its details into view. Clicking
   * a block on the die already selected pins it and moves in on that spot.
   */
  bus.on('select', ({ id: hit }) => {
    // A die of a closed stack stands for its stack: the first click opens the
    // stack and frames all sixteen layers; a die is picked from the open stack.
    let id = hit
    const hitDef = hit ? registry.get(hit) : undefined
    if (hitDef?.doc === 'coreDie' && hitDef.stack !== undefined && state.explodeTarget[hitDef.stack] < 0.3) {
      state.explodeTarget[hitDef.stack] = 0.65
      id = `stack.${hitDef.stack}`
    }
    const same = id === selected
    const pinBefore = pinnedSb
    const at = hoverSb >= 0 ? hoverPoint.clone() : null
    select(id)
    if (!id) return
    if (!same) flyToId(id)
    else if (at && pinnedSb >= 0 && pinnedSb !== pinBefore) {
      cancelFlight()
      const def = registry.get(id)
      const site = def?.stack !== undefined ? STACK_SITES[def.stack] : null
      rig.flyTo({ target: [at.x, at.y, at.z], distance: 62, dir: [site ? -site.inward * 0.35 : 0.3, 1, 0.5] })
    }
  })
  bus.on('hover', ({ id }) => picker.setHovered(id))
  bus.on('focus', ({ id }) => {
    if (!id || !registry.get(id)) return
    if (selected !== id) select(id)
    flyToId(id)
  })
  bus.on('scene:changed', () => hud.sync())

  /** Live block statistics of one die (its interleave domain) or a whole stack. */
  function blockStats(def: ComponentDef): HTMLElement | null {
    if (def.stack === undefined || (def.doc !== 'coreDie' && def.doc !== 'stack')) return null
    if (def.stack >= sim.store.domains / (HBF.diesPerStack / sim.store.width)) return null
    const store = sim.store
    const w = store.width
    const perStack = HBF.diesPerStack / w
    const doms =
      def.die !== undefined
        ? [def.stack * perStack + (def.die % perStack)]
        : Array.from({ length: perStack }, (_, k) => def.stack! * perStack + k)
    let weights = 0
    let open = 0
    let validPages = 0
    let invalidPages = 0
    let eraseSum = 0
    let eraseMax = 0
    let kvBlocks = 0
    for (const d of doms) {
      for (let b = 0; b < BLOCKS; b++) {
        const sb = d * BLOCKS + b
        const st = store.state[sb]
        if (st === SbState.Weights) {
          weights++
          continue
        }
        kvBlocks++
        eraseSum += store.erase[sb]
        eraseMax = Math.max(eraseMax, store.erase[sb])
        if (st === SbState.Open) open++
        validPages += store.valid[sb]
        invalidPages += store.written[sb] - store.valid[sb]
        // a closed block's unwritten tail cannot be used until the block is erased
        if (st === SbState.Closed) invalidPages += 512 - store.written[sb]
      }
    }
    const total = (weights + kvBlocks) * 512
    const freePages = total - weights * 512 - validPages - invalidPages
    const rows: [string, number, keyof typeof P][] = [
      [t('occ.weights'), weights * 512, 'weights'],
      [t('occ.valid'), validPages, 'kv'],
      [t('occ.invalid'), invalidPages, 'invalid'],
      [t('occ.free'), freePages, 'free'],
    ]
    const bar = el('div', { class: 'occ__bar' })
    const list = el('div', { class: 'occ__list' })
    for (const [label, count, key] of rows) {
      const seg = el('i', {})
      seg.style.flexGrow = String(count)
      seg.style.background = `#${P[key].toString(16).padStart(6, '0')}`
      bar.append(seg)
      list.append(el('span', {}, `${label} ${((100 * count) / total).toFixed(1)}%`))
    }
    const heading =
      def.die !== undefined ? (w > 1 ? t('occ.pages.dieN', { n: w - 1 }) : t('occ.pages.die')) : t('occ.pages.stack')
    const sec = el('section', { class: 'occ' },
      el('h3', {}, heading),
      bar,
      list,
      // an open superblock is one open block row on each die of its domain
      el('p', { class: 'occ__sub' }, t('occ.sub', { open: open * w, mean: (eraseSum / Math.max(1, kvBlocks)).toFixed(1), max: eraseMax })),
      el('p', { class: 'occ__note' }, t('occ.note', {
        model: MODELS[scenario.model].name,
        workload: t(`wl.${scenario.workload}.name`),
        policy: t(`pol.${scenario.policy}.short`),
      })),
    )
    if (def.die !== undefined) {
      // the pinned block of this die's domain, page by page; or how to pin one
      if (pinnedSb >= 0 && doms.includes(Math.floor(pinnedSb / BLOCKS))) {
        scope.update(sim, pinnedSb, follow?.id ?? -1)
        sec.append(scope.root)
      } else sec.append(el('p', { class: 'occ__note occ__hint' }, t('scope.pinHint')))
    }
    return sec
  }

  /* ---- actions shared by the UI and the tour -------------------------------------- */
  function focusStack(s: number): void {
    if (s === HBM_SITE && state.memory === 'hbm1') {
      bus.emit('focus', { id: `hbm.${HBM_SITE}` })
      return
    }
    state.focusStack = s
    bus.emit('focus', { id: `stack.${s}` })
    hud.sync()
  }

  function setView(v: BlockView): void {
    simView.mode = v
    panel.setView(v)
    simView.repaintAll(sim.store)
  }

  /** keep the scenario in the address bar, so a reload keeps it */
  function syncUrl(): void {
    const u = new URL(location.href)
    writeScenario(u.searchParams, scenario, compare)
    window.history.replaceState(null, '', u)
  }

  function setScenario(s: Scenario): void {
    scenario = s
    if (state.memory !== s.memory) {
      state.memory = s.memory
      // the last site changes hands: close it and leave anything selected there
      state.explodeTarget[HBM_SITE] = 0
      state.liftedDieTarget[HBM_SITE] = -1
      if (selected && (selected.startsWith(`stack.${HBM_SITE}`) || selected.startsWith('hbm.'))) select(null)
      if (state.focusStack === HBM_SITE) state.focusStack = FEATURED_STACK
    }
    sim = makeSim(s)
    if (compare === s.policy) compare = null
    simB = compare ? makeSim(s, compare) : null
    pinnedSb = -1
    wearSel = null
    clearFollow()
    activity.reset()
    simView.repaintAll(sim.store)
    panel.sync(compare)
    inspector.show(selected)
    syncUrl()
  }

  function setCompare(p: PolicyId | null): void {
    compare = p === scenario.policy ? null : p
    // the new run starts from t = 0 and catches up with the shown one
    simB = compare ? makeSim(scenario, compare) : null
    panel.sync(compare)
    syncUrl()
  }

  /** Lag the compared run may have before the shown one waits for it. */
  const cmpTolerance = () => Math.max(5, speed * 0.5)

  function swapCompare(): void {
    if (!simB || !compare) return
    if (simB.now < sim.now - cmpTolerance()) {
      bus.emit('toast', { text: t('toast.cmpBehind'), kind: 'warn' })
      return
    }
    const shown = sim
    sim = simB
    simB = shown
    const p = scenario.policy
    scenario = { ...scenario, policy: compare }
    compare = p
    pinnedSb = -1
    wearSel = null
    clearFollow()
    activity.reset()
    activity.resync(sim)
    simView.repaintAll(sim.store)
    panel.sync(compare)
    inspector.show(selected)
    syncUrl()
  }

  /* ---- a followed session ------------------------------------------------------- */
  let follow: FollowInfo | null = null
  /** the followed session's pages per superblock, for the block tip */
  const followMine = new Map<number, number>()
  /** block under the cursor, block pinned for the page view, and erase-count range picked in the histogram */
  const hoverPoint = new THREE.Vector3()
  let hoverSb = -1
  let pinnedSb = -1
  let wearSel: { lo: number; hi: number } | null = null
  const wearList: number[] = []
  /**
   * What the 3D view highlights: a followed session's blocks, else the blocks
   * in the picked erase-count range (both dim the rest), else the pinned block
   * alone, without dimming.
   */
  function applyHighlight(): void {
    const st = sim.store
    if (follow && follow.blocks.length) simView.setHighlight(st, follow.blocks.map((b) => b.sb), true)
    else if (wearSel) {
      wearList.length = 0
      for (let sb = 0; sb < st.superblocks; sb++) {
        const e = st.erase[sb]
        if (e < wearSel.lo || e > wearSel.hi) continue
        // as in the histogram: weight blocks count once rotation involves them
        if (st.state[sb] === SbState.Weights && !st.spec.rotate && e === 0) continue
        wearList.push(sb)
      }
      simView.setHighlight(st, wearList, true)
    } else if (pinnedSb >= 0) simView.setHighlight(st, [pinnedSb], false)
    else simView.setHighlight(st, null)
  }
  function refreshFollow(): void {
    follow = sim.followInfo()
    followMine.clear()
    if (follow) for (const b of follow.blocks) followMine.set(b.sb, b.mine)
    applyHighlight()
  }
  function clearFollow(): void {
    sim.unfollow()
    simB?.unfollow()
    follow = null
    followMine.clear()
    applyHighlight()
  }
  /* ---- the trail: where the reader is, and the way back out ------------------------ */
  /** The component one level out from `def`: its stack, or the GPU die; null at the top. */
  function parentOf(def: ComponentDef): string | null {
    if (def.district === 'gpu') return def.id === 'gpu' ? null : 'gpu'
    if (def.district === 'stack' && def.stack !== undefined && def.id !== `stack.${def.stack}`) return `stack.${def.stack}`
    return null
  }
  /** Esc, and the trail's steps: one level back out, ending at the starting view. */
  function stepBack(): void {
    const def = selected ? registry.get(selected) : undefined
    if (!def) return
    if (pinnedSb >= 0) {
      pinnedSb = -1
      applyHighlight()
      inspector.refreshExtra()
      flyToId(def.id)
      return
    }
    const up = parentOf(def)
    if (up && registry.get(up)) bus.emit('focus', { id: up })
    else {
      select(null)
      home()
    }
  }
  let trailKey = ''
  function syncTrail(): void {
    const key = `${selected}|${pinnedSb}|${tour.active}|${state.memory}`
    if (key === trailKey) return
    trailKey = key
    trail.setVisible(!tour.active)
    const def = selected ? registry.get(selected) : undefined
    if (!def) {
      trail.set([], t('trail.hint.top'))
      return
    }
    const crumbs: Crumb[] = [
      {
        label: t('trail.package'),
        go: () => {
          select(null)
          home()
        },
      },
    ]
    const up = parentOf(def)
    const upDef = up ? registry.get(up) : undefined
    if (upDef) crumbs.push({ label: upDef.name(), go: () => bus.emit('focus', { id: upDef.id }) })
    crumbs.push({
      label: def.name(),
      go: () => {
        pinnedSb = -1
        applyHighlight()
        inspector.refreshExtra()
        flyToId(def.id)
      },
    })
    if (pinnedSb >= 0) crumbs.push({ label: t('trail.block', { b: pinnedSb % BLOCKS }) })
    const hint =
      pinnedSb >= 0
        ? t('trail.hint.block')
        : def.doc === 'coreDie'
          ? t('trail.hint.die')
          : def.doc === 'stack'
            ? t('trail.hint.stack')
            : def.district === 'gpu'
              ? t('trail.hint.gpu')
              : t('trail.hint.other')
    trail.set(crumbs, hint)
  }

  /** Pin a block of a core die, as clicking it does. */
  function pinBlock(stack: number, die: number, block: number): void {
    hoverSb = domainOfDie(stack, die) * BLOCKS + block
    select(`stack.${stack}.die.${die}`)
    hoverSb = -1
  }
  function followSession(id: number): void {
    if (sim.follow(id) === null) {
      bus.emit('toast', { text: t('toast.sessionGone'), kind: 'warn' })
      return
    }
    wearSel = null
    refreshFollow()
  }
  function selectWear(range: { lo: number; hi: number } | null): void {
    wearSel = range
    if (range) {
      // one highlight at a time
      sim.unfollow()
      follow = null
      followMine.clear()
      if (simView.mode !== 'wear') setView('wear')
    }
    applyHighlight()
  }
  function locateFollow(): void {
    if (!follow) return
    const g = domainDies(sim.store.width, follow.domain)[0]
    peek(`stack.${Math.floor(g / HBF.diesPerStack)}.die.${g % HBF.diesPerStack}`)
  }
  function startFollow(): void {
    if (sim.follow() === null) {
      bus.emit('toast', { text: t('toast.noSession'), kind: 'warn' })
      return
    }
    wearSel = null
    refreshFollow()
    if (simView.mode !== 'state') setView('state')
    locateFollow()
  }

  /* ---- share link and CSV --------------------------------------------------------- */
  async function share(): Promise<void> {
    const url = shareUrl(location.href, {
      lang: lang(),
      theme: themeMode(),
      scenario,
      compare,
      blocks: simView.mode,
      speed,
      now: sim.now,
      selected,
      block: pinnedSb >= 0 ? pinnedSb % BLOCKS : null,
    })
    try {
      await navigator.clipboard.writeText(url)
      bus.emit('toast', { text: t('toast.shared', { t: sim.now >= 60 ? t('toast.sharedAt', { h: (Math.min(72 * 3600, sim.now) / 3600).toFixed(1) }) : '' }), kind: 'good', ms: 2600 })
    } catch {
      // no clipboard (an insecure origin or a denied permission): show the link to copy by hand
      window.prompt(t('share.prompt'), url)
    }
  }

  function exportCsv(): void {
    const head = ['model', 'workload', 'policy', 'interleave_dies', 'load_req_per_s', 'time_s', ...SERIES.map((k) => `${k} (${SERIES_UNITS[k]})`)]
    const lines = [head.join(',')]
    for (const x of simB ? [sim, simB] : [sim]) {
      const h = x.history
      const fixed = [x.options.model, x.options.workload, x.store.policy, x.store.width, (x.trace.reqPerSec * x.options.load).toFixed(4)]
      for (let i = 0; i < h.n; i++) {
        lines.push([...fixed, h.time(i), ...SERIES.map((k) => +h.value(k, i).toPrecision(6))].join(','))
      }
    }
    const name = `hbf-city_${scenario.model}_${scenario.workload}_w${scenario.width}_${scenario.policy}${compare ? `_vs_${compare}` : ''}.csv`
    const a = el('a', { href: URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/csv' })), download: name })
    document.body.append(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  /**
   * Simulate ahead in slices of about 30 ms, so the page stays responsive and
   * the blocks visibly fill while it runs. A new scenario cancels it.
   */
  let skipping: Sim | null = null
  let skipTarget = 0
  let skipFrom = 0
  let skipToast = false
  /** Run the simulator up to `target` seconds; a request during a run extends it. */
  function skipTo(target: number, toast: boolean): void {
    if (skipping === sim) {
      skipTarget = Math.max(skipTarget, target)
      skipToast ||= toast
      return
    }
    if (target <= sim.now) return
    const s = (skipping = sim)
    simView.flashErases = false
    skipTarget = target
    skipFrom = s.now
    skipToast = toast
    const slice = () => {
      if (s !== sim) {
        // the scenario changed under it; a newer fast-forward keeps its own settings
        if (skipping === s) {
          skipping = null
          simView.flashErases = true
        }
        return
      }
      const t0 = performance.now()
      while (s.now < skipTarget && performance.now() - t0 < 30) {
        s.run(Math.min(600, skipTarget - s.now))
        // the compared run keeps pace, within what is left of the slice
        simB?.catchUp(s.now, Math.max(1, 30 - (performance.now() - t0)))
      }
      simView.update(s.store, performance.now())
      // a skip's traffic is not one frame's traffic: keep it out of the die glow
      activity.resync(s)
      if (s.now < skipTarget) {
        window.setTimeout(slice, 0)
        return
      }
      skipping = null
      simView.flashErases = true
      simView.repaintAll(s.store)
      if (skipToast) bus.emit('toast', { text: t('toast.skipped', { h: Math.round((s.now - skipFrom) / 3600) }), ms: 1800 })
    }
    slice()
  }
  /** "+6 h": six more hours after any run already under way. */
  function skip(seconds: number): void {
    skipTo((skipping === sim ? skipTarget : sim.now) + seconds, true)
  }

  function closeAll(): void {
    for (let s = 0; s < N; s++) state.explodeTarget[s] = 0
    hud.sync()
  }

  /* ---- UI, rebuilt on a language change -------------------------------------------- */
  let hud!: Hud
  let trail!: Trail
  let search!: Search
  let scope!: BlockScope
  let inspector!: Inspector
  let panel!: SimPanel
  let tour!: Tour

  function buildUi(): void {
    hud = createHud(hudRoot, state, bus, {
      home,
      overview,
      toggleTheme: () => {
        toggleThemeMode()
      },
      toggleLabels: () => {
        state.labels = !state.labels
        hud.sync()
      },
      toggleBulk: () => {
        state.showBulkSilicon = !state.showBulkSilicon
        hud.sync()
      },
      toggleScale: () => {
        state.verticalScaleTarget = state.verticalScaleTarget > 1.01 ? 1 : DEFAULT_VERTICAL_SCALE
        hud.sync()
      },
      toggleLang: () => setLang(lang() === 'zh' ? 'en' : 'zh'),
      focusStack,
      tour: () => tour.start(),
      share: () => void share(),
      search: () => search.open(),
    })
    panel = createSimPanel(hud.bottom, hud.leftCol, hud.rightCol, scenario, {
      togglePlay: () => {
        playing = !playing
      },
      setSpeed: (v) => {
        speed = v
        playing = true
      },
      setScenario,
      skip,
      setView,
      setCompare,
      swapCompare,
      exportCsv,
      follow: startFollow,
      unfollow: clearFollow,
      locateFollow,
      selectWear,
    })
    scope = createBlockScope({
      follow: followSession,
      close: () => {
        pinnedSb = -1
        applyHighlight()
        inspector.refreshExtra()
      },
    })
    panel.setView(simView.mode)
    panel.sync(compare)
    inspector = createInspector(hudRoot, registry, bus)
    inspector.setExtra(blockStats)
    inspector.onFocus((id) => flyToId(id))
    trail = createTrail()
    hud.bottom.prepend(trail.root)
    trailKey = ''
    search?.root.remove()
    search = createSearch(registry, (id) => bus.emit('focus', { id }))
    hudRoot.append(search.root)
    tour = createTour(hud.bottom, {
      home,
      overview,
      focus: (id) => {
        // on narrow screens the notes are a bottom sheet that would cover the
        // tour card: frame the part and leave its notes a tap away
        if (window.innerWidth <= 900) peek(id)
        else {
          select(id)
          flyToId(id)
        }
      },
      peek,
      select,
      setExplode: (s, v) => {
        state.explodeTarget[s] = v
        hud.sync()
      },
      closeAll,
      setBlockView: setView,
      setSpeed: (v) => {
        speed = v
      },
      setPlaying: (v) => {
        playing = v
      },
      ensureTime: (seconds) => skipTo(seconds, false),
    })
    inspector.show(selected)
    hud.setRightVisible(!selected)
    hud.sync()
  }
  buildUi()

  onLang(() => {
    document.title = t('doc.title')
    const at = tour.index
    tour.stop()
    inspector.dispose()
    panel.dispose()
    hud.dispose()
    buildUi()
    labels.relabel()
    // an open tour carries on at the same stop, in the new language
    if (at >= 0) tour.show(at)
  })

  onThemeMode(() => {
    gfx.refreshEnvironment()
    document.documentElement.dataset.theme = themeMode()
    hud.sync()
    panel.repaint()
    inspector.show(selected)
  })

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return
    const k = e.key.toLowerCase()
    if (tour.key(k)) {
      e.preventDefault()
      return
    }
    if (k === ' ') {
      e.preventDefault()
      playing = !playing
    } else if (k === 'x') {
      const s = state.focusStack
      state.explodeTarget[s] = state.explodeTarget[s] > 0.05 ? 0 : 0.65
      if (state.explodeTarget[s] === 0) state.liftedDieTarget[s] = -1
      hud.sync()
    } else if (k === 'a') {
      const anyClosed = state.explodeTarget.some((v) => v < 0.3)
      for (let s = 0; s < N; s++) state.explodeTarget[s] = anyClosed ? 0.65 : 0
      hud.sync()
    } else if (k === 'h') home()
    else if (k === 'o') overview()
    else if (k === 'n') toggleThemeMode()
    else if (k === 't') tour.start()
    else if (k === 'w') setView(simView.mode === 'wear' ? 'state' : 'wear')
    else if (k === 'l') {
      state.labels = !state.labels
      hud.sync()
    } else if (k === 'b') {
      state.showBulkSilicon = !state.showBulkSilicon
      hud.sync()
    } else if (k === 'v') {
      state.verticalScaleTarget = state.verticalScaleTarget > 1.01 ? 1 : DEFAULT_VERTICAL_SCALE
      hud.sync()
    } else if (k === 'escape') stepBack()
    else if (k === '/') {
      e.preventDefault()
      search.open()
    } else if (k === 'arrowup' || k === 'arrowdown') {
      // with a core die selected: the die above or below it
      const def = selected ? registry.get(selected) : undefined
      if (def?.doc === 'coreDie' && def.stack !== undefined && def.die !== undefined) {
        const d = def.die + (k === 'arrowup' ? 1 : -1)
        if (d >= 0 && d < HBF.diesPerStack) {
          e.preventDefault()
          bus.emit('focus', { id: `stack.${def.stack}.die.${d}` })
        }
      }
    } else if (k === 'arrowleft' || k === 'arrowright') {
      // with a block pinned: the block before or after it
      const def = selected ? registry.get(selected) : undefined
      if (pinnedSb >= 0 && def?.stack !== undefined && def.die !== undefined) {
        const b = (pinnedSb % BLOCKS) + (k === 'arrowright' ? 1 : -1)
        if (b >= 0 && b < BLOCKS) {
          e.preventDefault()
          pinBlock(def.stack, def.die, b)
        }
      }
    } else if (k >= '1' && k <= '6') focusStack(Number(k) - 1)
  })

  /* ---- start-up view from the URL ---------------------------------------------- */
  const view = params.get('view')
  if (view === 'overview') {
    camera.position.set(...fitted(VIEW.overview).pos)
    rig.controls.target.set(...VIEW.overview.target)
    rig.controls.update()
  }
  if (params.get('blocks') === 'wear') setView('wear')
  const pDie = Number(params.get('die'))
  if (params.has('die') && Number.isInteger(pDie) && pDie >= 0 && pDie < HBF.diesPerStack) {
    select(`stack.${state.focusStack}.die.${pDie}`)
  }
  const pSelect = params.get('select')
  if (pSelect && registry.get(pSelect)) select(pSelect)
  // block=<0..511> pins that block of the selected die for the page-by-page view
  const pBlock = params.has('block') ? Number(params.get('block')) : NaN
  const selDef = selected ? registry.get(selected) : undefined
  if (Number.isInteger(pBlock) && pBlock >= 0 && pBlock < BLOCKS && selDef?.stack !== undefined && selDef.die !== undefined) {
    pinBlock(selDef.stack, selDef.die, pBlock)
  }
  if (settleMode) {
    for (let s = 0; s < N; s++) {
      state.explode[s] = state.explodeTarget[s]
      state.liftedDie[s] = state.liftedDieTarget[s]
      state.lift[s] = state.liftedDie[s] !== -1 ? 1 : 0
    }
    stacks.update(0, state)
  }
  if (view === 'stack') flyToId(`stack.${state.focusStack}`)
  const pFocus = params.get('focus')
  if (pFocus && registry.get(pFocus)) bus.emit('focus', { id: pFocus })
  const pTour = params.has('tour') ? Number(params.get('tour')) : NaN
  if (Number.isInteger(pTour) && pTour >= 1 && pTour <= 8) {
    tour.start()
    for (let i = 1; i < pTour; i++) tour.key('arrowright')
  }

  ;(window as unknown as { HBFCITY: unknown }).HBFCITY = {
    state,
    registry,
    bus,
    rig,
    gfx,
    select,
    get sim() {
      return sim
    },
    get simB() {
      return simB
    },
    pinBlock,
    get pinned() {
      return pinnedSb
    },
  }

  await progress(100, t('boot.ready'))
  if (skipHours > 0 && !settleMode) skipTo(skipHours * 3600, true)
  if (settleMode) document.getElementById('boot')?.remove()
  else {
    document.getElementById('boot')?.classList.add('boot--done')
    window.setTimeout(() => document.getElementById('boot')?.remove(), 900)
  }

  /* ---- loop ------------------------------------------------------------------ */
  let last = performance.now()
  let lastPanel = 0
  let lastLive = 0
  function frame(now: number): void {
    frameNo++
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
    last = now
    if (Math.abs(state.verticalScale - state.verticalScaleTarget) > 1e-3) {
      state.verticalScale = damp(state.verticalScale, state.verticalScaleTarget, 4, dt)
    } else state.verticalScale = state.verticalScaleTarget

    const before = sim.now
    // the compared run stays within a moment of the shown one; the shown one waits while it catches up
    const behind = simB !== null && simB.now < sim.now - cmpTolerance()
    if (behind) simB!.catchUp(sim.now, 14)
    else {
      if (playing) sim.step(dt, speed)
      simB?.catchUp(sim.now, 10)
    }
    const simDt = sim.now - before
    activity.update(sim, simDt, dt)
    simView.update(sim.store, now)
    stacks.setActivity(activity, dt)
    pkg.setActivity(activity, dt)
    gpu.setActivity(activity.compute, activity.readMean)
    if (now - lastPanel > 200) {
      lastPanel = now
      refreshFollow()
      const hb = sim.hbm()
      hbmStack.setFill(hb.used, hb.budget)
      syncTrail()
      if (pinnedSb >= 0) scope.update(sim, pinnedSb, follow?.id ?? -1)
      panel.update(sim, playing, speed, load, simView.wearRange, { cmp: simB, cmpBehind: simB !== null && simB.now < sim.now - cmpTolerance(), follow, wearSel, skipTarget: skipping === sim ? skipTarget : 0 })
      // the selected die's statistics and the block under a resting cursor are live too
      if (now - lastLive > 1000) {
        lastLive = now
        inspector.refreshExtra()
        picker.refresh()
      }
    }

    for (const m of modules) m.update(dt, state)
    rig.update(dt)
    picker.update()
    labels.update(camera, state.labels)
    gfx.render(dt)
    labels.render(scene, camera)
    requestAnimationFrame(frame)
  }
  /** Label ranges stretch with the camera pull-back that narrow screens get (see fitted()). */
  const labelScale = () => Math.min(2.3, Math.max(1, Math.sqrt(1.6 / (window.innerWidth / Math.max(1, window.innerHeight)))))
  labels.resize(window.innerWidth, window.innerHeight)
  labels.setRangeScale(labelScale())
  window.addEventListener('resize', () => {
    labels.resize(window.innerWidth, window.innerHeight)
    labels.setRangeScale(labelScale())
    rig.setRightInset(rightInset(), true)
  })
  requestAnimationFrame(frame)
}

boot().catch((err) => {
  console.error('[HBFCity]', err)
  if (bootStatus) bootStatus.textContent = t('boot.failed', { msg: err instanceof Error ? err.message : String(err) })
})
