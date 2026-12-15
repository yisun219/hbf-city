import type { PolicyId } from '../sim/store'
import type { BlockView } from '../world/sim-view'
import type { Scenario } from './sim-panel'

/* ============================================================================
 * SHARE — the page's state as URL parameters.
 *
 * The scenario (and the policy it is compared with) is kept in the address
 * bar as it changes, so reloading keeps it. The share link adds what a reader
 * needs to land on the same picture: language, light or dark mode, block
 * view, playback speed, the selected part and the simulated time, which the
 * receiving page replays before it starts (the simulator is deterministic for
 * a scenario, so the same hours give the same cache, up to how finely the
 * run was cut into steps). Parameter names match the boot code in main.ts.
 * ==========================================================================*/

export interface ShareState {
  lang: 'en' | 'zh'
  theme: 'day' | 'night'
  scenario: Scenario
  compare: PolicyId | null
  blocks: BlockView
  speed: number
  /** simulated seconds so far */
  now: number
  selected: string | null
  /** block pinned on the selected die, and its plane, or null */
  block: number | null
  plane: number | null
}

/** Longest replay a link asks for, matching main.ts's limit on `skip`. */
export const MAX_SKIP_HOURS = 72

/** Write the scenario parameters into `params`, dropping the ones at their defaults. */
export function writeScenario(params: URLSearchParams, s: Scenario, compare: PolicyId | null): void {
  params.set('model', s.model)
  params.set('workload', s.workload)
  params.set('policy', s.policy)
  params.set('width', String(s.width))
  if (s.memory !== 'hbf') {
    params.set('memory', s.memory)
    params.set('hbm', s.hbmRole)
  } else {
    params.delete('memory')
    params.delete('hbm')
  }
  if (s.evict !== 'lru') params.set('evict', s.evict)
  else params.delete('evict')
  if (Math.abs(s.loadScale - 1) > 1e-9) params.set('load', String(Math.round(s.loadScale * 100) / 100))
  else params.delete('load')
  if (compare) params.set('compare', compare)
  else params.delete('compare')
}

/** The address of `href` carrying the whole shareable state. */
export function shareUrl(href: string, st: ShareState): string {
  const u = new URL(href)
  const p = new URLSearchParams()
  p.set('lang', st.lang)
  p.set('theme', st.theme)
  writeScenario(p, st.scenario, st.compare)
  p.set('speed', String(st.speed))
  if (st.blocks !== 'state') p.set('blocks', st.blocks)
  // whole minutes are plenty, and keep the link short
  const hours = Math.min(MAX_SKIP_HOURS, Math.floor(st.now / 60) / 60)
  if (hours > 0) p.set('skip', String(Math.round(hours * 1000) / 1000))
  if (st.selected) p.set('select', st.selected)
  if (st.selected && st.block !== null) {
    p.set('block', String(st.block))
    if (st.plane) p.set('plane', String(st.plane))
  }
  u.search = p.toString()
  u.hash = ''
  return u.toString()
}
