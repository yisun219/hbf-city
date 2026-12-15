import { HBF, HBM, MEMORY, stackBytes } from '../core/hbf-spec'
import type { MemoryId } from '../core/hbf-spec'
import { lang, t } from '../core/i18n'
import { cssHex, P } from '../core/theme'
import type { Palette } from '../core/theme'
import { MODELS, activeBytesPerToken } from '../sim/models'
import type { ModelId } from '../sim/models'
import type { History, SeriesKey } from '../sim/history'
import { LABEL_WINDOW, POLICIES, SbState, WIDTHS, blockPlace, domainDies } from '../sim/store'
import type { InterleaveWidth, PolicyId } from '../sim/store'
import { EVICT_POLICIES, HBM_ROLES } from '../sim/sim'
import type { EvictPolicy, FollowInfo, HbmRole, Sim } from '../sim/sim'
import { TRACES } from '../sim/workload'
import type { WorkloadId } from '../sim/workload'
import { wearCss } from '../world/sim-view'
import type { BlockView } from '../world/sim-view'
import { card, el } from './dom'

/* ============================================================================
 * SIMULATION PANELS — playback bar, scenario card, live metrics and legend.
 *
 * Metrics are tiles: one number, its unit and a short caption, so they read
 * at a glance and never wrap mid-value, with a sparkline of the run so far.
 * The legend follows what the blocks show right now: their state, or their
 * wear. Changing the scenario restarts the simulation from an empty KV cache.
 *
 * Two optional cards sit under the scenario: a comparison with a second
 * policy run on the same requests, and a followed session, whose blocks the
 * 3D view highlights.
 * ==========================================================================*/

export interface Scenario {
  model: ModelId
  workload: WorkloadId
  policy: PolicyId
  width: InterleaveWidth
  /** multiplier on the suggested share of the trace */
  loadScale: number
  /** six HBF stacks, or one HBM and five HBF */
  memory: MemoryId
  /** what the HBM holds in a hybrid package */
  hbmRole: HbmRole
  /** which idle session is evicted first */
  evict: EvictPolicy
}

export const SPEEDS = [1, 60, 600, 3600, 21600] as const

export interface SimPanelActions {
  togglePlay(): void
  setSpeed(v: number): void
  setScenario(s: Scenario): void
  skip(seconds: number): void
  setView(v: BlockView): void
  /** run a second policy on the same requests, or stop */
  setCompare(p: PolicyId | null): void
  /** show the compared policy in 3D and compare with the current one */
  swapCompare(): void
  exportCsv(): void
  /** follow another session (the first, or the next) */
  follow(): void
  unfollow(): void
  /** highlight the blocks whose erase count lies in [lo, hi], or stop */
  selectWear(range: { lo: number; hi: number } | null): void
  /** fly to the followed session's die */
  locateFollow(): void
}

/** What the comparison and the followed session look like this frame. */
export interface PanelExtra {
  cmp: Sim | null
  /** the compared run is behind the shown one, catching up */
  cmpBehind: boolean
  follow: FollowInfo | null
  /** erase-count range highlighted in 3D, if any */
  wearSel: { lo: number; hi: number } | null
  /** simulated time a fast-forward is heading for, or 0 */
  skipTarget: number
}

export interface SimPanel {
  sync(compare: PolicyId | null): void
  update(sim: Sim, playing: boolean, speed: number, load: number, wearRange: { min: number; max: number }, extra: PanelExtra): void
  setView(v: BlockView): void
  /** re-read palette colours into the legend and capacity bar */
  repaint(): void
  dispose(): void
}

/* ---- formatting ------------------------------------------------------------------ */

function clock(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d > 0 ? `${t('clock.days', { d })} ` : ''}${two(h)}:${two(m)}:${two(s)}`
}

/** [value, unit] for a duration */
function dur(s: number): [string, string] {
  if (!Number.isFinite(s) || s <= 0) return ['—', '']
  if (s < 1) return [(s * 1000).toFixed(0), 'ms']
  if (s < 120) return [s.toFixed(1), 's']
  return [(s / 60).toFixed(1), 'min']
}

/** [value, unit] for a byte rate */
function rate(bps: number): [string, string] {
  if (bps >= 1e12) return [(bps / 1e12).toFixed(2), 'TB/s']
  if (bps >= 1e9) return [(bps / 1e9).toFixed(1), 'GB/s']
  if (bps >= 1e6) return [(bps / 1e6).toFixed(0), 'MB/s']
  return [(bps / 1e3).toFixed(0), 'kB/s']
}

function count(n: number): string {
  if (n >= 1e4) return `${(n / 1e3).toFixed(0)}k`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return n.toFixed(n < 10 ? 2 : 0)
}

/** a whole count: exact below 1,000, then in thousands */
function whole(n: number): string {
  return n < 1000 ? String(Math.round(n)) : count(n)
}

function life(s: number): [string, string] {
  if (!Number.isFinite(s) || s <= 0) return ['—', '']
  const y = s / (365 * 86400)
  if (y >= 100) return ['>100', t('unit.years')]
  if (y >= 1) return [y.toFixed(1), t('unit.years')]
  const d = s / 86400
  if (d >= 1.5) return [d.toFixed(0), t('unit.days')]
  if (d >= 1) return ['1', t('unit.day')]
  return [(s / 3600).toFixed(1), t('unit.hours')]
}

/* ---- small builders ------------------------------------------------------------------ */

interface Tile {
  root: HTMLElement
  set(value: string, unit: string, sub?: string, tone?: 'warn' | 'bad' | ''): void
  /** the series its sparkline draws, if any */
  series?: SeriesKey
  spark?: Spark
}

function tile(key: string, series?: SeriesKey, fmt?: (v: number) => string): Tile {
  const v = el('span', { class: 'tile__v' })
  const u = el('span', { class: 'tile__u' })
  const sub = el('span', { class: 'tile__sub' })
  const sp = series ? spark(fmt ?? ((x) => x.toPrecision(3))) : undefined
  const num = el('span', { class: 'tile__num' }, v, u)
  if (sp) num.append(sp.root)
  const root = el('div', { class: 'tile', title: t(`${key}.title`) }, el('span', { class: 'tile__lab' }, t(key)), num, sub)
  return {
    root,
    series,
    spark: sp,
    set(value, unit, s = '', tone = '') {
      if (v.textContent !== value) v.textContent = value
      if (u.textContent !== unit) u.textContent = unit
      if (sub.textContent !== s) sub.textContent = s
      root.dataset.tone = tone
    },
  }
}

/* ---- sparklines ---------------------------------------------------------------------- */

const SVGNS = 'http://www.w3.org/2000/svg'
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const n = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
  return n
}

const SW = 100
const SH = 24

/** Smallest and largest value of a series (0 included, so a rate never looks like it starts from nothing). */
function extent(h: History, key: SeriesKey, floor = 0): [number, number] {
  let lo = floor
  let hi = floor
  for (let i = 0; i < h.n; i++) {
    const v = h.value(key, i)
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  return [lo, hi]
}

/** Polyline through the samples, x over [0, tEnd], y over [lo, hi]. */
function linePath(h: History, key: SeriesKey, tEnd: number, lo: number, hi: number): string {
  if (h.n < 2 || tEnd <= 0) return ''
  const span = hi - lo || 1
  let d = ''
  for (let i = 0; i < h.n; i++) {
    const x = (h.time(i) / tEnd) * SW
    const y = SH - 1.5 - ((h.value(key, i) - lo) / span) * (SH - 3)
    d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`
  }
  return d
}

interface Spark {
  root: SVGSVGElement
  draw(h: History, key: SeriesKey, floor?: number): void
}

/** One floating readout shared by every sparkline. */
let sparkTip: HTMLElement | null = null
function showSparkTip(text: string, x: number, y: number): void {
  if (!sparkTip) {
    sparkTip = el('div', { class: 'sparktip', role: 'tooltip' })
    document.body.append(sparkTip)
  }
  sparkTip.textContent = text
  sparkTip.hidden = false
  const w = sparkTip.offsetWidth
  sparkTip.style.transform = `translate(${Math.round(Math.max(4, Math.min(window.innerWidth - w - 4, x - w / 2)))}px, ${Math.round(y - 30)}px)`
}
function hideSparkTip(): void {
  if (sparkTip) sparkTip.hidden = true
}

/**
 * A sparkline of one series since t = 0. Moving the pointer along it reads
 * out the value at that moment of the run; a marker follows the pointer.
 */
function spark(fmt: (v: number) => string): Spark {
  const root = svgEl('svg', { class: 'spark', viewBox: `0 0 ${SW} ${SH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })
  const area = svgEl('path', { class: 'spark__area' })
  const line = svgEl('path', { class: 'spark__line' })
  const mark = svgEl('line', { class: 'spark__mark', y1: '0', y2: String(SH), visibility: 'hidden' })
  root.append(area, line, mark)
  let cur: { h: History; key: SeriesKey } | null = null
  root.addEventListener('mousemove', (e) => {
    if (!cur || cur.h.n < 2) return
    const r = root.getBoundingClientRect()
    const h = cur.h
    const tEnd = h.time(h.n - 1)
    const at = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * tEnd
    // samples are evenly spaced from t = 0
    const i = Math.max(0, Math.min(h.n - 1, Math.round(at / h.interval)))
    const x = ((h.time(i) / tEnd) * SW).toFixed(2)
    mark.setAttribute('x1', x)
    mark.setAttribute('x2', x)
    mark.setAttribute('visibility', 'visible')
    showSparkTip(`${clock(h.time(i))} · ${fmt(h.value(cur.key, i))}`, e.clientX, r.top)
  })
  root.addEventListener('mouseleave', () => {
    mark.setAttribute('visibility', 'hidden')
    hideSparkTip()
  })
  return {
    root,
    draw(h, key, floor = 0) {
      cur = { h, key }
      if (h.n < 2) {
        line.setAttribute('d', '')
        area.setAttribute('d', '')
        return
      }
      const tEnd = h.time(h.n - 1)
      const [lo, hi] = extent(h, key, floor)
      const d = linePath(h, key, tEnd, lo, hi)
      line.setAttribute('d', d)
      area.setAttribute('d', `${d}L${SW} ${SH}L0 ${SH}Z`)
    },
  }
}

function select<T extends string | number>(
  label: string,
  options: { value: T; label: string; group?: string }[],
  get: () => T,
  set: (v: T) => void,
): { root: HTMLElement; sync(): void } {
  const s = el('select', { 'aria-label': label })
  // consecutive options with the same group share an <optgroup>
  let group: HTMLOptGroupElement | null = null
  for (const o of options) {
    const opt = el('option', { value: String(o.value) }, o.label)
    if (o.group === undefined) {
      group = null
      s.append(opt)
    } else {
      if (!group || group.label !== o.group) {
        group = el('optgroup', { label: o.group })
        s.append(group)
      }
      group.append(opt)
    }
  }
  s.addEventListener('change', () => {
    const o = options.find((x) => String(x.value) === s.value)
    if (o) set(o.value)
  })
  return {
    root: el('label', { class: 'field' }, el('span', { class: 'field__lab' }, label), s),
    sync() {
      s.value = String(get())
    },
  }
}

const STATE_LEGEND: { key: keyof Palette; label: string }[] = [
  { key: 'weights', label: 'legend.weights' },
  { key: 'kv', label: 'legend.valid' },
  { key: 'invalid', label: 'legend.invalid' },
  { key: 'kvTail', label: 'legend.writing' },
  { key: 'free', label: 'legend.free' },
]
const STRUCTURE_LEGEND: { key: keyof Palette; label: string }[] = [
  { key: 'compute', label: 'legend.compute' },
  { key: 'sram', label: 'legend.sram' },
  { key: 'link', label: 'legend.ucie' },
  { key: 'tsv', label: 'legend.tsv' },
]

export function createSimPanel(
  bottom: HTMLElement,
  leftCol: HTMLElement,
  rightCol: HTMLElement,
  scenario: Scenario,
  act: SimPanelActions,
): SimPanel {
  /* ---- playback bar ------------------------------------------------------- */
  const play = el('button', { type: 'button', class: 'btn play', title: t('play.title') })
  play.addEventListener('click', () => act.togglePlay())
  const speedBtns = SPEEDS.map((v) => {
    const b = el('button', { type: 'button', class: 'btn speed', title: t(`speed.${v}.title`) }, t(`speed.${v}`))
    b.addEventListener('click', () => act.setSpeed(v))
    return { b, v: v as number }
  })
  const clockEl = el('span', { class: 'clock', title: t('clock.title') })
  const rateEl = el('span', { class: 'rate' })
  bottom.append(
    el('section', { class: 'playbar' },
      play,
      el('div', { class: 'speeds' }, ...speedBtns.map((x) => x.b)),
      el('div', { class: 'clockbox' }, clockEl, rateEl),
    ),
  )

  /* ---- scenario card -------------------------------------------------------- */
  const cur = { ...scenario }
  const apply = () => act.setScenario({ ...cur })
  const fModel = select(t('f.model'), Object.values(MODELS).map((m) => ({ value: m.id, label: m.name })), () => cur.model, (v) => {
    cur.model = v
    apply()
  })
  const fWork = select(t('f.workload'), Object.values(TRACES).map((tr) => ({ value: tr.id, label: t(`wl.${tr.id}.name`) })), () => cur.workload, (v) => {
    cur.workload = v
    apply()
  })
  const fPolicy = select(t('f.blocks'), (Object.keys(POLICIES) as PolicyId[]).map((p) => ({ value: p, label: t(`pol.${p}.short`), group: t(POLICIES[p].group) })), () => cur.policy, (v) => {
    cur.policy = v
    apply()
  })
  const fMemory = select(t('f.memory'), (Object.keys(MEMORY) as MemoryId[]).map((m) => ({ value: m, label: t(`mem.${m}`) })), () => cur.memory, (v) => {
    cur.memory = v
    apply()
  })
  const fRole = select(t('f.hbmRole'), HBM_ROLES.map((r) => ({ value: r, label: t(`role.${r}`) })), () => cur.hbmRole, (v) => {
    cur.hbmRole = v
    apply()
  })
  const fEvict = select(t('f.evict'), EVICT_POLICIES.map((e) => ({ value: e, label: t(`evict.${e}`) })), () => cur.evict, (v) => {
    cur.evict = v
    apply()
  })
  const evictNote = el('p', { class: 'note' })
  const memNote = el('p', { class: 'note' })
  const roleNote = el('p', { class: 'note' })
  const fWidth = select(t('f.interleave'), WIDTHS.map((w) => ({ value: w, label: w === 1 ? t('width.one') : t('width.n', { n: w }) })), () => cur.width, (v) => {
    cur.width = v as InterleaveWidth
    apply()
  })
  const loadIn = el('input', { type: 'range', min: '0.25', max: '1.5', step: '0.05', class: 'slider', 'aria-label': t('f.load') }) as HTMLInputElement
  const loadVal = el('span', { class: 'row__val' })
  loadIn.addEventListener('change', () => {
    cur.loadScale = Number(loadIn.value)
    apply()
  })
  loadIn.addEventListener('input', () => {
    loadVal.textContent = `${Number(loadIn.value).toFixed(2)}×`
  })
  const workNote = el('p', { class: 'note' })
  const modelNote = el('p', { class: 'note' })
  const policySpec = el('dl', { class: 'spec', 'aria-label': t('spec.aria') })
  const policyNote = el('p', { class: 'note' })
  function renderSpec(id: PolicyId): void {
    const sp = POLICIES[id]
    const rows: [string, string][] = [
      [t('spec.place'), t(`place.${sp.place}`)],
      [t('spec.reclaim'), t(`reclaim.${sp.reclaim}`)],
    ]
    // with immediate reclaim there is no victim to choose: eviction names the blocks
    if (sp.reclaim === 'delayed') {
      rows.push([t('spec.victim'), t(sp.place === 'tail' ? (sp.wearAware ? 'victim.tamerWear' : 'victim.tamer') : `victim.${sp.victim ?? 'greedy'}`)])
    }
    rows.push([t('spec.take'), t(sp.wearAware ? 'take.wear' : 'take.fifo')])
    rows.push([t('spec.weights'), t(sp.rotate ? 'weights.rotate' : sp.staticWl ? 'weights.static' : 'weights.fixed')])
    policySpec.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))
  }
  const loadNote = el('p', { class: 'note' })
  const skip = el('button', { type: 'button', class: 'btn btn--small', title: t('sc.skip.title') }, t('sc.skip'))
  skip.addEventListener('click', (e) => {
    e.stopPropagation()
    act.skip(6 * 3600)
  })
  const reset = el('button', { type: 'button', class: 'btn btn--small', title: t('sc.restart.title') }, t('sc.restart'))
  reset.addEventListener('click', (e) => {
    e.stopPropagation()
    apply()
  })
  const sc = card('scenario', t('sc.title'))
  sc.tools.append(skip, reset)
  sc.body.append(
    fModel.root,
    modelNote,
    fWork.root,
    workNote,
    fMemory.root,
    memNote,
    fRole.root,
    roleNote,
    fPolicy.root,
    policySpec,
    policyNote,
    fEvict.root,
    evictNote,
    fWidth.root,
    el('label', { class: 'row' }, el('span', { class: 'row__lab' }, t('f.load')), loadIn, loadVal),
    loadNote,
  )
  leftCol.append(sc.root)

  /* ---- comparison ---------------------------------------------------------------- */
  let cmpPolicy: PolicyId | null = null
  const cmpSel = el('select', { 'aria-label': t('f.compare') })
  cmpSel.append(el('option', { value: '' }, t('cmp.none')))
  {
    let group: HTMLOptGroupElement | null = null
    for (const p of Object.keys(POLICIES) as PolicyId[]) {
      const g = t(POLICIES[p].group)
      if (!group || group.label !== g) {
        group = el('optgroup', { label: g })
        cmpSel.append(group)
      }
      group.append(el('option', { value: p }, t(`pol.${p}.short`)))
    }
  }
  cmpSel.addEventListener('change', () => act.setCompare(cmpSel.value ? (cmpSel.value as PolicyId) : null))
  sc.body.insertBefore(el('label', { class: 'field' }, el('span', { class: 'field__lab' }, t('f.compare')), cmpSel), fWidth.root)

  const swapBtn = el('button', { type: 'button', class: 'btn btn--small', title: t('cmp.swap.title') }, t('cmp.swap'))
  swapBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    act.swapCompare()
  })
  const cmpCard = card('compare', t('cmp.title'))
  cmpCard.tools.append(swapBtn)
  const cmpKeyA = el('span', { class: 'cmp__name' })
  const cmpKeyB = el('span', { class: 'cmp__name' })
  const cmpBehind = el('p', { class: 'note cmp__behind', hidden: '' })
  interface CmpRow {
    key: string
    series?: SeriesKey
    floor?: number
    a: HTMLElement
    b: HTMLElement
    lineA: SVGPathElement
    lineB: SVGPathElement
    get(sim: Sim): string
    /** lower is better: the better value is marked */
    lower?: boolean
    /** differences up to this much are a tie (default: 2% of the larger) */
    tol?: number
    num?(sim: Sim): number
  }
  const lifeOf = (sim: Sim): number => {
    const w = sim.wear()
    return w.max === 0 || Number.isNaN(w.lifeSeconds) ? NaN : w.lifeSeconds
  }
  type CmpSpec = Omit<CmpRow, 'a' | 'b' | 'lineA' | 'lineB'>
  const cmpSpecs: CmpSpec[] = [
    { key: 'cmp.waf', series: 'waf', floor: 1, get: (x) => `${x.waf().toFixed(2)}×`, num: (x) => x.waf(), lower: true },
    { key: 'cmp.gc', series: 'gcBps', get: (x) => rateS(x.metrics.gcBps), num: (x) => x.metrics.gcBps, lower: true },
    { key: 'cmp.erases', series: 'eraseBlocksPerSec', get: (x) => `${x.metrics.erasesPerSec.toFixed(0)}/s`, num: (x) => x.metrics.erasesPerSec, lower: true },
    { key: 'cmp.wear', series: 'wearMax', get: (x) => String(x.store.stats.maxErase), num: (x) => x.store.stats.maxErase, lower: true },
    {
      key: 'cmp.life',
      get: (x) => {
        const l = lifeOf(x)
        return Number.isFinite(l) ? life(l).join(' ') : t('cmp.lifeWait')
      },
      num: (x) => -lifeOf(x),
      lower: true,
    },
    { key: 'cmp.valid', series: 'validShare', get: (x) => `${(x.capacity().valid * 100).toFixed(0)}%` },
    { key: 'cmp.open', series: 'openShare', get: (x) => `${(x.capacity().open * 100).toFixed(0)}%`, num: (x) => x.capacity().open, lower: true, tol: 0.01 },
    { key: 'cmp.tpot', series: 'tpot', get: (x) => durS(x.metrics.tpot), num: (x) => x.metrics.tpot, lower: true },
    { key: 'cmp.tok', series: 'outputTokPerSec', get: (x) => count(x.metrics.outputTokPerSec), num: (x) => -x.metrics.outputTokPerSec, lower: true },
    { key: 'cmp.dropped', series: 'dropped', get: (x) => String(x.metrics.dropped), num: (x) => x.metrics.dropped, lower: true },
  ]
  const cmpRows: CmpRow[] = cmpSpecs.map((r) => ({ ...r, a: el('span', { class: 'cmp__v' }), b: el('span', { class: 'cmp__v' }), lineA: svgEl('path', { class: 'spark__line' }), lineB: svgEl('path', { class: 'spark__line spark__line--b' }) }))
  const cmpGrid = el('div', { class: 'cmp', role: 'table', 'aria-label': t('cmp.title') })
  cmpGrid.append(el('span', { class: 'cmp__h' }), el('span', { class: 'cmp__h' }, 'A'), el('span', { class: 'cmp__h' }, 'B'))
  for (const r of cmpRows) {
    // the label, with both runs' trend under it
    const lab = el('span', { class: 'cmp__lab', title: t(`${r.key}.title`) }, el('span', { class: 'cmp__name' }, t(r.key)))
    if (r.series) {
      const sp = svgEl('svg', { class: 'spark spark--cmp', viewBox: `0 0 ${SW} ${SH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })
      sp.append(r.lineB, r.lineA)
      lab.append(sp)
    }
    cmpGrid.append(lab, r.a, r.b)
  }
  cmpCard.body.append(
    el('p', { class: 'cmp__keys' },
      el('span', { class: 'cmp__key' }, el('i', { class: 'cmp__swatch' }), 'A ', cmpKeyA),
      el('span', { class: 'cmp__key' }, el('i', { class: 'cmp__swatch cmp__swatch--b' }), 'B ', cmpKeyB),
    ),
    cmpGrid,
    cmpBehind,
    el('p', { class: 'note' }, t('cmp.note')),
  )
  cmpCard.root.hidden = true
  leftCol.append(cmpCard.root)

  function drawCompare(a: Sim, b: Sim, behind: boolean): void {
    cmpKeyA.textContent = t(`pol.${a.store.policy}.short`)
    cmpKeyB.textContent = t(`pol.${b.store.policy}.short`)
    cmpBehind.hidden = !behind
    if (behind) cmpBehind.textContent = t('cmp.behind', { t: clock(b.now), a: clock(a.now) })
    const ha = a.history
    const hb = b.history
    // both lines on one time axis and one value axis
    const tEnd = Math.max(ha.n ? ha.time(ha.n - 1) : 0, hb.n ? hb.time(hb.n - 1) : 0)
    for (const r of cmpRows) {
      r.a.textContent = r.get(a)
      r.b.textContent = behind ? '…' : r.get(b)
      r.a.title = r.a.textContent === t('cmp.lifeWait') ? t('cmp.lifeWait.title') : ''
      r.b.title = r.b.textContent === t('cmp.lifeWait') && !behind ? t('cmp.lifeWait.title') : ''
      if (r.num && !behind) {
        const va = r.num(a)
        const vb = r.num(b)
        const tie = !Number.isFinite(va) || !Number.isFinite(vb) || Math.abs(va - vb) <= (r.tol ?? 0.02 * Math.max(Math.abs(va), Math.abs(vb)))
        r.a.dataset.better = String(!tie && (r.lower ? va < vb : va > vb))
        r.b.dataset.better = String(!tie && (r.lower ? vb < va : vb > va))
      } else {
        r.a.dataset.better = 'false'
        r.b.dataset.better = 'false'
      }
      if (!r.series) continue
      const [loA, hiA] = extent(ha, r.series, r.floor ?? 0)
      const [loB, hiB] = extent(hb, r.series, r.floor ?? 0)
      const lo = Math.min(loA, loB)
      const hi = Math.max(hiA, hiB)
      r.lineA.setAttribute('d', linePath(ha, r.series, tEnd, lo, hi))
      r.lineB.setAttribute('d', linePath(hb, r.series, tEnd, lo, hi))
    }
  }

  /* ---- followed session ------------------------------------------------------------- */
  const followCard = card('follow', t('fol.title'))
  const folStart = el('button', { type: 'button', class: 'btn btn--small btn--accent', title: t('fol.start.title') }, t('fol.start'))
  folStart.addEventListener('click', (e) => {
    e.stopPropagation()
    act.follow()
  })
  const folLocate = el('button', { type: 'button', class: 'btn btn--small', title: t('fol.locate.title') }, t('fol.locate'))
  folLocate.addEventListener('click', (e) => {
    e.stopPropagation()
    act.locateFollow()
  })
  const folStop = el('button', { type: 'button', class: 'btn btn--small', title: t('fol.stop.title') }, '×')
  folStop.setAttribute('aria-label', t('fol.stop.title'))
  folStop.addEventListener('click', (e) => {
    e.stopPropagation()
    act.unfollow()
  })
  followCard.tools.append(folLocate, folStart, folStop)
  const folIntro = el('p', { class: 'note' }, t('fol.intro'))
  const folHead = el('p', { class: 'fol__head' })
  const folStatus = el('p', { class: 'fol__status' })
  const folFacts = el('dl', { class: 'spec fol__facts' })
  const folShare = el('p', { class: 'fol__share' })
  const folBlocks = el('div', { class: 'fol__blocks', role: 'list', 'aria-label': t('fol.blocks.aria') })
  const folMore = el('p', { class: 'note fol__more' })
  const folNote = el('p', { class: 'note' })
  const folBody = el('div', { class: 'fol', hidden: '' }, folHead, folStatus, folFacts, folShare, folBlocks, folMore, folNote)
  followCard.body.append(folIntro, folBody)
  leftCol.append(followCard.root)
  const FOL_MAX_BLOCKS = 32
  let folKey = ''

  function mib(bytes: number): string {
    if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(2)} GiB`
    if (bytes >= 2 ** 20) return `${(bytes / 2 ** 20).toFixed(bytes >= 10 * 2 ** 20 ? 0 : 1)} MiB`
    return `${(bytes / 2 ** 10).toFixed(0)} KiB`
  }

  function drawFollow(sim: Sim, f: FollowInfo | null): void {
    folStart.textContent = f ? t('fol.next') : t('fol.start')
    folStart.title = f ? t('fol.next.title') : t('fol.start.title')
    folLocate.hidden = !f
    folStop.hidden = !f
    folIntro.hidden = !!f
    folBody.hidden = !f
    if (!f) {
      folKey = ''
      return
    }
    const w = sim.store.width
    const dies = domainDies(w, f.domain)
    const g = dies[0]
    const stack = Math.floor(g / HBF.diesPerStack)
    folHead.textContent =
      w === 1
        ? t('fol.head1', { id: f.id, s: stack, d: g % HBF.diesPerStack })
        : t('fol.headN', { id: f.id, s: stack, d: dies.map((x) => x % HBF.diesPerStack).join(', ') })
    const turn = t('fol.turn', { i: Math.max(1, f.turn), n: f.turns })
    folStatus.dataset.status = f.status
    folStatus.textContent =
      f.status === 'running'
        ? `${turn} · ${t(`fol.phase.${f.phase ?? 'decode'}`, { n: whole(f.left) })}`
        : f.status === 'idle'
          ? `${turn} · ${t('fol.idle', { t: dur(f.nextAt - sim.now).join(' ').trim() })}`
          : f.status === 'done'
            ? `${turn} · ${t('fol.done')}`
            : f.turn < f.turns
              ? `${turn} · ${t('fol.evicted', { t: dur(f.nextAt - sim.now).join(' ').trim() })}`
              : `${turn} · ${t('fol.gone')}`
    const kvBytes = f.kvPages * sim.store.pageBytes
    const rows: [string, string][] = [
      [t('fol.ctx'), f.status === 'evicted' ? '—' : t('fol.tokens', { n: whole(f.ctxTokens) })],
      [t('fol.kv'), f.blocks.length === 1 ? t('fol.kvv1', { b: mib(kvBytes) }) : t('fol.kvv', { b: mib(kvBytes), n: f.blocks.length })],
    ]
    if (f.sramBytes > 0) rows.push([t('fol.sram'), mib(f.sramBytes)])
    if (sim.store.spec.place === 'label') rows.push([t('fol.label'), t('fol.labelv', { k: f.label, m: LABEL_WINDOW / 60 })])
    if (f.evictions > 0) rows.push([t('fol.evictions'), String(f.evictions)])
    folFacts.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))

    // how much of the valid data in its blocks is its own: the placement policy at work
    let mine = 0
    let validAll = 0
    for (const b of f.blocks) {
      mine += b.mine
      validAll += b.valid
    }
    folShare.textContent = f.blocks.length ? t('fol.share', { p: ((100 * mine) / Math.max(1, validAll)).toFixed(0) }) : ''

    const key = f.blocks.map((b) => `${b.sb}.${b.mine}.${b.valid}.${b.written}.${b.state}`).join('|') + lang()
    if (key !== folKey) {
      folKey = key
      const cells: HTMLElement[] = []
      for (const b of f.blocks.slice(0, FOL_MAX_BLOCKS)) {
        const others = b.valid - b.mine
        const invalid = b.written - b.valid
        const unwritten = HBF.pagesPerBlock - b.written
        const seg = (n: number, cls: string) => {
          const i = el('i', { class: cls })
          i.style.flexGrow = String(n)
          return i
        }
        const at = blockPlace(w, b.sb)
        const blk = at.block
        const open = b.state === SbState.Open
        cells.push(
          el('span', {
            class: `fol__blk${open ? ' fol__blk--open' : ''}`,
            role: 'listitem',
            title: t(open ? 'fol.blk.open' : 'fol.blk', { d: at.die % HBF.diesPerStack, p: at.plane, b: blk, m: b.mine, o: others, i: invalid, u: unwritten }),
          },
          el('span', { class: 'fol__bar' }, seg(b.mine, 'fol__mine'), seg(others, 'fol__other'), seg(invalid, 'fol__inv'), seg(unwritten, 'fol__free')),
          el('span', { class: 'fol__id' }, String(blk)),
          ),
        )
      }
      folBlocks.replaceChildren(...cells)
    }
    folMore.hidden = f.blocks.length <= FOL_MAX_BLOCKS
    folMore.textContent = t('fol.more', { n: f.blocks.length - FOL_MAX_BLOCKS })
    folNote.textContent = t(`fol.note.${sim.store.spec.place}`)
  }

  /* ---- metrics card ------------------------------------------------------------- */
  const durS = (v: number) => dur(v).join(' ').trim()
  const rateS = (v: number) => rate(v).join(' ')
  const tl = {
    tpot: tile('tile.tpot', 'tpot', durS),
    ttft: tile('tile.ttft', 'ttft', durS),
    tokens: tile('tile.decode', 'outputTokPerSec', (v) => `${count(v)} tok/s`),
    reqs: tile('tile.reqs', 'completedPerSec', (v) => `${v.toFixed(2)}/s`),
    reads: tile('tile.reads', 'readBps', rateS),
    writes: tile('tile.writes', 'kvWriteBps', rateS),
    gc: tile('tile.gc', 'gcBps', rateS),
    erases: tile('tile.erases', 'eraseBlocksPerSec', (v) => `${v.toFixed(v < 10 ? 1 : 0)}/s`),
    waf: tile('tile.waf', 'waf', (v) => `${v.toFixed(2)}×`),
    turn: tile('tile.turn', 'turnovers', (v) => `${v.toFixed(2)}×`),
    wear: tile('tile.wear', 'wearMax', (v) => v.toFixed(0)),
    life: tile('tile.life'),
  }
  const sparkTiles = Object.values(tl).filter((x) => x.spark)
  let drawnVersion = -1
  let drawnHistory: History | null = null
  const grid = (...ts: Tile[]) => el('div', { class: 'tiles' }, ...ts.map((x) => x.root))
  const capValid = el('i', {})
  const capInvalid = el('i', {})
  const capOpen = el('i', {})
  const capFree = el('i', {})
  const capLine = el('p', { class: 'cap__line', title: t('cap.title') })
  const hbmLine = el('p', { class: 'cap__line cap__hbm', title: t('hbm.title') })
  const capTotal = el('span', { class: 'sec__aside' })
  // KV capacity over the run: the four shares stacked, bottom to top as in the bar, left to right
  const capHist = svgEl('svg', { class: 'caphist', viewBox: `0 0 ${SW} ${SH}`, preserveAspectRatio: 'none', role: 'img' })
  const capHistTip = svgEl('title')
  const CAP_SERIES: { key: SeriesKey; color: keyof Palette }[] = [
    { key: 'validShare', color: 'kv' },
    { key: 'reclaimableShare', color: 'invalid' },
    { key: 'openShare', color: 'kvTail' },
    { key: 'freeShare', color: 'free' },
  ]
  const capAreas = CAP_SERIES.map(() => svgEl('path'))
  capHist.append(capHistTip, ...capAreas)
  function drawCapHist(h: History): void {
    capHist.setAttribute('aria-label', t('caphist.aria'))
    if (h.n < 2) {
      for (const a of capAreas) a.setAttribute('d', '')
      capHistTip.textContent = ''
      return
    }
    const tEnd = h.time(h.n - 1)
    // the stack's lower edge, per sample, from the top of the chart down
    const base = new Float64Array(h.n)
    for (let k = 0; k < CAP_SERIES.length; k++) {
      const key = CAP_SERIES[k].key
      let top = ''
      let bottom = ''
      for (let i = 0; i < h.n; i++) {
        const x = ((h.time(i) / tEnd) * SW).toFixed(2)
        const y0 = base[i]
        const y1 = Math.min(1, y0 + h.value(key, i))
        base[i] = y1
        top += `${i ? 'L' : 'M'}${x} ${(y0 * SH).toFixed(2)}`
        bottom = `L${x} ${(y1 * SH).toFixed(2)}${bottom}`
      }
      capAreas[k].setAttribute('d', `${top}${bottom}Z`)
    }
    capHistTip.textContent = t('caphist.title', { t: clock(tEnd) })
  }
  const viewState = el('button', { type: 'button', class: 'seg__b' }, t('seg.state'))
  const viewWear = el('button', { type: 'button', class: 'seg__b' }, t('seg.wear'))
  viewState.addEventListener('click', (e) => {
    e.stopPropagation()
    act.setView('state')
  })
  viewWear.addEventListener('click', (e) => {
    e.stopPropagation()
    act.setView('wear')
  })

  const legendState = el('div', { class: 'legend' })
  const dots: { dot: HTMLElement; key: keyof Palette }[] = []
  const legendGroup = (title: string, items: { key: keyof Palette; label: string }[]) => {
    const g = el('div', { class: 'legend__group' }, el('span', { class: 'legend__title' }, title))
    for (const it of items) {
      const dot = el('i', { class: 'legend__dot' })
      dots.push({ dot, key: it.key })
      g.append(el('span', { class: 'legend__item' }, dot, t(it.label)))
    }
    return g
  }
  legendState.append(legendGroup(t('legend.blocks'), STATE_LEGEND), legendGroup(t('legend.structure'), STRUCTURE_LEGEND))
  const wearLo = el('span', {})
  const wearHi = el('span', {})
  const legendWear = el('div', { class: 'legend legend--wear', hidden: '' },
    el('span', { class: 'legend__title' }, t('legend.wearTitle')),
    el('div', { class: 'ramp' }, wearLo, el('i', { class: 'ramp__bar' }), wearHi),
    el('span', { class: 'legend__note' }, t('legend.wearNote')),
  )

  /* ---- wear distribution ----------------------------------------------------------- */
  const HIST_BINS = 24
  const histSvg = svgEl('svg', { class: 'hist', viewBox: `0 0 ${SW} ${SH}`, preserveAspectRatio: 'none', role: 'img' })
  const histAside = el('span', { class: 'sec__aside' })
  const histLine = el('p', { class: 'cap__line', title: t('hist.title') })
  const histCount = new Float64Array(HIST_BINS)
  let lastHist = 0
  /**
   * Erase counts of the blocks that can wear: every KV block, and weight
   * blocks once the policy rotates them (or once one has been erased).
   */
  function drawHist(sim: Sim, sel: { lo: number; hi: number } | null): void {
    const st = sim.store
    // the store counts blocks per erase count; weights that were never erased are left out unless the policy rotates them
    const h = st.eraseCounts
    const idle = st.spec.rotate === true ? 0 : st.weightsNeverErased
    const at = (e: number) => (h[e] ?? 0) - (e === 0 ? idle : 0)
    let max = 0
    let n = 0
    let sum = 0
    let sq = 0
    for (let e = 0; e < h.length; e++) {
      const k = at(e)
      if (k <= 0) continue
      max = e
      n += k
      sum += k * e
      sq += k * e * e
    }
    // one bar per erase count while they fit, wider bins after that
    const width = Math.max(1, Math.ceil((max + 1) / HIST_BINS))
    const bins = Math.max(1, Math.ceil((max + 1) / width))
    histCount.fill(0)
    for (let e = 0; e <= max; e++) histCount[Math.floor(e / width)] += Math.max(0, at(e))
    let peak = 1
    for (let i = 0; i < bins; i++) peak = Math.max(peak, histCount[i])
    const bw = SW / bins
    const bars: SVGElement[] = []
    histSvg.setAttribute('aria-label', t('hist.aria'))
    for (let i = 0; i < bins; i++) {
      const lo = i * width
      const hi = lo + width - 1
      const h = histCount[i] > 0 ? Math.max(1, (histCount[i] / peak) * (SH - 1)) : 0
      const on = sel !== null && sel.lo === lo && sel.hi === hi
      // a full-height hit area, so short bars are easy to click
      const hit = svgEl('rect', { x: (i * bw).toFixed(2), y: '0', width: bw.toFixed(2), height: String(SH), class: `hist__hit${on ? ' hist__hit--on' : ''}` })
      const bar = svgEl('rect', { x: (i * bw + bw * 0.08).toFixed(2), y: (SH - h).toFixed(2), width: (bw * 0.84).toFixed(2), height: h.toFixed(2), class: 'hist__bar' })
      bar.setAttribute('fill', wearCss((lo + hi) / 2, max))
      const tip = svgEl('title')
      tip.textContent = t(width === 1 ? 'hist.bar1' : 'hist.barN', { lo, hi, n: histCount[i].toLocaleString('en-US'), p: ((100 * histCount[i]) / Math.max(1, n)).toFixed(1) })
      hit.append(tip)
      hit.addEventListener('click', (e) => {
        e.stopPropagation()
        act.selectWear(on ? null : { lo, hi })
      })
      bars.push(bar, hit)
    }
    histSvg.replaceChildren(...bars)
    const mean = n ? sum / n : 0
    const cv = mean > 0 ? Math.sqrt(Math.max(0, sq / n - mean * mean)) / mean : 0
    histAside.textContent = t('hist.axis', { max })
    histLine.textContent =
      max === 0
        ? t('hist.none')
        : t(st.stats.rotated > 0 ? 'hist.lineRot' : 'hist.line', { r: (max / mean).toFixed(2), cv: cv.toFixed(2), n: st.stats.rotated })
  }

  const mc = card('metrics', t('mc.title'))
  const csvBtn = el('button', { type: 'button', class: 'btn btn--small', title: t('csv.title') }, t('csv'))
  csvBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    act.exportCsv()
  })
  mc.tools.append(csvBtn)
  mc.tools.append(el('div', { class: 'seg', role: 'group', 'aria-label': t('seg.aria'), title: t('seg.title') }, viewState, viewWear))
  mc.body.append(
    el('h4', { class: 'sec' }, t('sec.serving')),
    grid(tl.tpot, tl.ttft, tl.tokens, tl.reqs),
    el('h4', { class: 'sec' }, t('sec.traffic')),
    grid(tl.reads, tl.writes, tl.gc, tl.erases),
    el('h4', { class: 'sec sec--split' }, el('span', {}, t('sec.capacity')), capTotal),
    el('div', { class: 'cap', title: t('cap.title') }, capValid, capInvalid, capOpen, capFree),
    capLine,
    hbmLine,
    capHist,
    el('h4', { class: 'sec' }, t('sec.endurance')),
    grid(tl.waf, tl.turn, tl.wear, tl.life),
    el('h4', { class: 'sec sec--split' }, el('span', {}, t('sec.wearHist')), histAside),
    histSvg,
    histLine,
    legendState,
    legendWear,
    el('p', { class: 'note' }, t('mc.note')),
    el('p', { class: 'note' }, t('mc.spark')),
  )
  // On narrow screens the right column is hidden: the Live card joins the left
  // column, under the scenario, so the metrics the tour refers to stay reachable.
  const narrow = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 900px)') : null
  const place = () => (narrow?.matches ? leftCol : rightCol).append(mc.root)
  place()
  narrow?.addEventListener?.('change', place)

  let view: BlockView = 'state'
  let histSel: { lo: number; hi: number } | null = null
  let histSim: Sim | null = null
  let lastWear = 0
  let wearCache = { mean: 0, max: 0, lifeSeconds: Infinity, rate: 0 }

  function repaint(): void {
    lastHist = 0
    for (const { dot, key } of dots) dot.style.background = cssHex(P[key])
    CAP_SERIES.forEach((c, k) => capAreas[k].setAttribute('fill', cssHex(P[c.color])))
    capValid.style.background = cssHex(P.kv)
    capInvalid.style.background = cssHex(P.invalid)
    capOpen.style.background = cssHex(P.kvTail)
    capFree.style.background = cssHex(P.free)
  }
  repaint()

  return {
    dispose() {
      narrow?.removeEventListener?.('change', place)
    },
    sync(compare) {
      cmpPolicy = compare
      cmpSel.value = compare ?? ''
      // comparing a policy with itself says nothing
      for (const o of cmpSel.querySelectorAll('option')) o.disabled = o.value === cur.policy
      cmpCard.root.hidden = compare === null
      fModel.sync()
      fWork.sync()
      fPolicy.sync()
      fWidth.sync()
      fMemory.sync()
      fRole.sync()
      fEvict.sync()
      evictNote.textContent = t(`evict.${cur.evict}.detail`)
      const hybrid = MEMORY[cur.memory].hbmStacks > 0
      fRole.root.hidden = !hybrid
      roleNote.hidden = !hybrid
      memNote.textContent = t(`mem.${cur.memory}.note`, { g: HBM.stackBytes / 1e9, kv: ((HBM.stackBytes * HBM.kvShare) / 1e9).toFixed(1) })
      roleNote.textContent = t(`role.${cur.hbmRole}.detail`)
      hbmLine.hidden = !hybrid
      loadIn.value = String(cur.loadScale)
      loadVal.textContent = `${cur.loadScale.toFixed(2)}×`
      renderSpec(cur.policy)
      policyNote.textContent = t(`pol.${cur.policy}.detail`)
      workNote.textContent = t(`wl.${cur.workload}.desc`)
      const m = MODELS[cur.model]
      const vars = {
        t: (m.weightBytes / 1e9).toFixed(0),
        a: (activeBytesPerToken(m) / 1e9).toFixed(1),
        kv: (m.kvBytesPerToken / 1024).toFixed(0),
        e: m.routedExperts,
        k: m.expertsPerToken,
        w: ((100 * m.weightBytes) / (HBF.stacksPerGpu * stackBytes())).toFixed(0),
      }
      modelNote.textContent = m.routedExperts > 0 ? t('model.moe', vars) : t('model.dense', vars)
    },
    update(sim, playing, speed, load, wearRange, extra) {
      play.textContent = playing ? '❚❚' : '▶'
      play.classList.toggle('btn--on', playing)
      play.setAttribute('aria-label', playing ? t('play.pause') : t('play.play'))
      for (const s of speedBtns) s.b.classList.toggle('btn--on', s.v === speed)
      clockEl.textContent = clock(sim.now)
      const eff = sim.effectiveSpeed
      rateEl.textContent =
        extra.skipTarget > sim.now
          ? t('rate.skipping', { h: (extra.skipTarget / 3600).toFixed(0) })
          : !playing
            ? t('rate.paused')
            : eff > 0 && eff < speed * 0.8
              ? t('rate.cpu', { x: count(eff) })
              : ''
      const loadVars = { p: (load * 100).toFixed(0), r: (sim.trace.reqPerSec * load).toFixed(2), x: cur.loadScale.toFixed(2) }
      loadNote.textContent = Math.abs(cur.loadScale - 1) < 0.005 ? t('load.note', loadVars) : t('load.noteX', loadVars)

      const x = sim.metrics
      const [tpV, tpU] = dur(x.tpot)
      const [ttV, ttU] = dur(x.ttft)
      tl.tpot.set(tpV, tpU, t('sub.batch', { n: x.batch }))
      tl.ttft.set(ttV, ttU, x.queue ? t('sub.queue', { n: x.queue }) : t('sub.noQueue'), x.queue > 200 ? 'warn' : '')
      tl.tokens.set(count(x.outputTokPerSec), 'tok/s', t('sub.prefill', { n: count(x.prefillTokPerSec) }))
      // without drops, the caption says how often a follow-up turn found its KV still cached
      const hit = x.followUps > 0 ? t('sub.hit', { p: ((100 * x.followUpHits) / x.followUps).toFixed(0) }) : ''
      tl.reqs.set(x.completedPerSec.toFixed(2), '/s', x.dropped ? t('sub.dropped', { n: x.dropped }) : hit, x.dropped ? 'bad' : '')
      const [rdV, rdU] = rate(x.readBps)
      const [wrV, wrU] = rate(x.kvWriteBps)
      const [gcV, gcU] = rate(x.gcBps)
      tl.reads.set(rdV, rdU, t('sub.reads'))
      // staging beyond the base dies' SRAM is shown, not stalled for: say so in red
      const sramCap = HBF.stacksPerGpu * HBF.baseDieSramMB
      const sramMB = x.sramBytes / 1e6
      tl.writes.set(wrV, wrU, t('sub.sram', { a: sramMB.toFixed(0), b: sramCap }), sramMB > sramCap ? 'bad' : '')
      tl.gc.set(gcV, gcU, '', x.gcBps > x.kvWriteBps ? 'bad' : '')
      tl.erases.set(x.erasesPerSec.toFixed(x.erasesPerSec < 10 ? 1 : 0), '/s', t('sub.blocks'))

      const c = sim.capacity()
      const inv = c.reclaimable
      capValid.style.width = `${(c.valid * 100).toFixed(1)}%`
      capInvalid.style.width = `${(inv * 100).toFixed(1)}%`
      capOpen.style.width = `${(c.open * 100).toFixed(1)}%`
      capFree.style.width = `${(c.free * 100).toFixed(1)}%`
      capLine.textContent = t('cap.line', {
        v: (c.valid * 100).toFixed(0),
        i: (inv * 100).toFixed(0),
        o: (c.open * 100).toFixed(0),
        f: (c.free * 100).toFixed(0),
      })
      capTotal.textContent = `${((sim.store.kvPages * sim.store.pageBytes) / 2 ** 40).toFixed(2)} TiB`
      const hb = sim.hbm()
      if (hb.bps > 0) {
        const [spV, spU] = rate(x.spillBps)
        hbmLine.textContent =
          hb.role === 'scratch'
            ? t('hbm.lineScratch')
            : t('hbm.line', { u: (hb.used / 1e9).toFixed(1), b: (hb.budget / 1e9).toFixed(1), s: `${spV} ${spU}` })
      }

      const now = performance.now()
      if (now - lastWear > 400) {
        wearCache = sim.wear()
        lastWear = now
      }
      if (now - lastHist > 1000 || extra.wearSel !== histSel || sim !== histSim) {
        lastHist = now
        histSel = extra.wearSel
        histSim = sim
        drawHist(sim, extra.wearSel)
      }
      const waf = sim.waf()
      tl.waf.set(waf.toFixed(2), '×', t('sub.waf'), waf > 2 ? 'bad' : waf > 1.3 ? 'warn' : '')
      tl.turn.set(sim.turnovers().toFixed(2), '×', t('sub.turn'))
      tl.wear.set(String(wearCache.max), t('unit.max'), t('sub.mean', { x: wearCache.mean.toFixed(1) }))
      const ls = wearCache.lifeSeconds
      if (wearCache.max === 0) tl.life.set('—', '', t('sub.lifeNone'))
      else if (Number.isNaN(ls)) tl.life.set('—', '', t('sub.lifeWait'))
      else if (!Number.isFinite(ls)) tl.life.set('—', '', t('sub.lifeIdle'))
      else {
        const [lV, lU] = life(ls)
        const years = ls / (365 * 86400)
        tl.life.set(lV, lU, t('sub.life', { k: HBF.peCycles / 1000 }), years < 1 ? 'bad' : years < 5 ? 'warn' : '')
      }

      const h = sim.history
      if (h !== drawnHistory || h.version !== drawnVersion) {
        drawnHistory = h
        drawnVersion = h.version
        for (const x of sparkTiles) x.spark!.draw(h, x.series!, x.series === 'waf' ? 1 : 0)
        drawCapHist(h)
      }
      if (extra.cmp && cmpPolicy) drawCompare(sim, extra.cmp, extra.cmpBehind)
      drawFollow(sim, extra.follow)

      viewState.classList.toggle('seg__b--on', view === 'state')
      viewWear.classList.toggle('seg__b--on', view === 'wear')
      legendState.hidden = view !== 'state'
      legendWear.hidden = view !== 'wear'
      wearLo.textContent = '0'
      wearHi.textContent = String(wearRange.max)
    },
    setView(v) {
      view = v
    },
    repaint,
  }
}
