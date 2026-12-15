import { HBF } from '../core/hbf-spec'
import type { Palette } from '../core/theme'
import type { ThemeMode } from '../core/types'
import { BLOCKS, PAGES_PER_BLOCK, SbState, domainDieTable } from '../sim/store'
import type { Store } from '../sim/store'
import type { OccupancyAtlas } from './occupancy'

/* ============================================================================
 * SIM VIEW — paints the block atlas from the simulator's store.
 *
 * A store block is one block number on one plane, and the atlas has a texel
 * for each. Only blocks the store marked dirty are repainted, except in the
 * wear view, where every colour depends on the current maximum and the whole
 * atlas is repainted about once a second.
 *
 *   state view  weights amber · open block light blue · closed blocks from
 *               blue (all pages valid) to pink (all invalid) · free grey
 *   wear view   erase count on a single-hue orange ramp (log scale) from 0 to
 *               the most-erased block; weight blocks that were never erased
 *               are neutral grey and sit outside the ramp
 *
 * An erase flashes the erased block bright for a moment, so a storm of
 * reclamation is visible exactly where it happens; when more blocks are
 * erased in one frame than could be told apart, they are repainted plainly.
 *
 * While a session is followed, its blocks are painted in the follow colour
 * and every other block is dimmed toward the free colour, in either view.
 * ==========================================================================*/

export type BlockView = 'state' | 'wear'

export interface SimView {
  mode: BlockView
  /** flash a block when it is erased; off while fast-forwarding, when hours of erases land in one frame */
  flashErases: boolean
  /** apply the store's dirty list (and a periodic wear repaint) */
  update(store: Store, nowMs: number): void
  repaintAll(store: Store): void
  setPalette(mode: ThemeMode, p: Palette): void
  /**
   * Blocks to paint in the follow colour (a followed session's blocks, a
   * wear range, a pinned block), or null; repaints what changed. With `dim`
   * every other block fades toward the free colour.
   */
  setHighlight(store: Store, sbs: readonly number[] | null, dim?: boolean): void
  /** erase-count range of the last wear repaint, for the legend */
  readonly wearRange: { min: number; max: number }
}

/**
 * Wear ramps, one hue each: by day light to dark, by night dark to bright, so
 * "more erases" always means "further from the background". The CSS legend
 * (--wear-0..4 in styles/app.css) mirrors these stops.
 */
const WEAR_RAMP: Record<ThemeMode, [number, number, number][]> = {
  day: [0xf3dccb, 0xeaa36f, 0xd9622b, 0xa33d12, 0x6b2408].map((h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]),
  night: [0x3b2418, 0x7a3a18, 0xc05a22, 0xf08a3c, 0xffc38a].map((h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]),
}
/** Weight blocks in the wear view: neutral, outside the ramp. */
const WEAR_WEIGHTS: Record<ThemeMode, number> = { day: 0x8a919b, night: 0x565e6b }

let RAMP = WEAR_RAMP.night

function ramp(t: number, out: number[]): void {
  const x = Math.min(0.9999, Math.max(0, t)) * (RAMP.length - 1)
  const i = Math.floor(x)
  const f = x - i
  const a = RAMP[i]
  const b = RAMP[i + 1]
  out[0] = a[0] + (b[0] - a[0]) * f
  out[1] = a[1] + (b[1] - a[1]) * f
  out[2] = a[2] + (b[2] - a[2]) * f
}

const rgb = (hex: number): [number, number, number] => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]

const _css = [0, 0, 0]
/** CSS colour of an erase count on the wear ramp of the current mode, as the blocks are painted (log scale up to `max`). */
export function wearCss(erases: number, max: number): string {
  ramp(Math.log1p(erases) / Math.log1p(Math.max(1, max)), _css)
  return `rgb(${Math.round(_css[0])}, ${Math.round(_css[1])}, ${Math.round(_css[2])})`
}

export function createSimView(atlas: OccupancyAtlas): SimView {
  let night = true
  let weights = rgb(0)
  let kv = rgb(0)
  let invalid = rgb(0)
  let openC = rgb(0)
  let free = rgb(0)
  let wearWeights = rgb(0)
  let followC = rgb(0)
  /** 1 for a highlighted block; empty when nothing is followed */
  let hl = new Uint8Array(0)
  let hlList: number[] = []
  let hlOn = false
  let hlDim = true
  /** share of the way a non-followed block moves toward the free colour */
  const DIM = 0.72
  const wearRange = { min: 0, max: 0 }
  let lastWear = -Infinity
  const tmp = [0, 0, 0]
  /** erase counts as last painted, to notice erases */
  let seen = new Uint32Array(0)
  /** blocks flashing, and when each flash ends (ms) */
  const flashing = new Map<number, number>()
  const FLASH_MS = 650
  /** more erases than this in one update are not flashed one by one */
  const FLASH_MAX = 1500
  /** wear-view colour and glow per erase count, rebuilt with the range */
  let wearLut = new Uint8Array(0)
  let flashRgb = rgb(0)

  function paint(store: Store, sb: number, flash = false): void {
    const st = store.state[sb]
    let r: number
    let g: number
    let b: number
    let glow: number
    if (flash) {
      r = flashRgb[0]
      g = flashRgb[1]
      b = flashRgb[2]
      glow = 1
    } else if (view.mode === 'wear' && (st !== SbState.Weights || store.erase[sb] > 0)) {
      // a weight block that rotation moved onto a worn block shows that block's wear
      const o = Math.min(store.erase[sb], wearLut.length / 4 - 1) * 4
      r = wearLut[o]
      g = wearLut[o + 1]
      b = wearLut[o + 2]
      glow = wearLut[o + 3] / 255
    } else if (st === SbState.Weights) {
      const c = view.mode === 'wear' ? wearWeights : weights
      r = c[0]
      g = c[1]
      b = c[2]
      glow = view.mode === 'wear' ? 0 : 0.3
    } else if (st === SbState.Free) {
      r = free[0]
      g = free[1]
      b = free[2]
      glow = 0.015
    } else if (st === SbState.Open) {
      r = openC[0]
      g = openC[1]
      b = openC[2]
      glow = 0.7
    } else {
      // closed: fraction of its written pages still valid
      const w = Math.max(1, store.written[sb])
      const v = store.valid[sb] / w
      r = invalid[0] + (kv[0] - invalid[0]) * v
      g = invalid[1] + (kv[1] - invalid[1]) * v
      b = invalid[2] + (kv[2] - invalid[2]) * v
      // a closed block that was never filled shows as partly free
      const filled = store.written[sb] / PAGES_PER_BLOCK
      r = free[0] + (r - free[0]) * (0.35 + 0.65 * filled)
      g = free[1] + (g - free[1]) * (0.35 + 0.65 * filled)
      b = free[2] + (b - free[2]) * (0.35 + 0.65 * filled)
      glow = 0.26 + (1 - v) * 0.1
    }
    if (hlOn && !flash) {
      if (hl[sb]) {
        r = followC[0]
        g = followC[1]
        b = followC[2]
        glow = 0.9
      } else if (hlDim) {
        r += (free[0] - r) * DIM
        g += (free[1] - g) * DIM
        b += (free[2] - b) * DIM
        glow *= 0.2
      }
    }
    const a = night ? Math.round(glow * 255) : 0
    // domain, then plane within the domain (its dies in order, 32 planes each), then block number
    const per = store.blocksPerDomain
    const domain = Math.floor(sb / per)
    const local = sb - domain * per
    const p = Math.floor(local / BLOCKS)
    atlas.paintBlock(domainDieTable(store.width)[domain][Math.floor(p / HBF.planesPerDie)], p % HBF.planesPerDie, local % BLOCKS, r, g, b, a)
  }

  function syncSeen(store: Store): void {
    if (seen.length !== store.blocks) seen = new Uint32Array(store.blocks)
    seen.set(store.erase)
    flashing.clear()
  }

  function refreshWearRange(store: Store): void {
    const h = store.eraseCounts
    // a weight block counts once rotation has put it on an erased block
    const idle = store.weightsNeverErased
    let min = -1
    let max = 0
    for (let e = 0; e < h.length; e++) {
      const n = (h[e] ?? 0) - (e === 0 ? idle : 0)
      if (n <= 0) continue
      if (min < 0) min = e
      max = e
    }
    wearRange.min = Math.max(0, min)
    wearRange.max = max
    // log scale: a few hot blocks would otherwise squash everything else to one end
    if (wearLut.length !== (max + 1) * 4) wearLut = new Uint8Array((max + 1) * 4)
    for (let e = 0; e <= max; e++) {
      const t = Math.log1p(e) / Math.log1p(Math.max(1, max))
      ramp(t, tmp)
      wearLut[e * 4] = tmp[0]
      wearLut[e * 4 + 1] = tmp[1]
      wearLut[e * 4 + 2] = tmp[2]
      wearLut[e * 4 + 3] = Math.round((0.1 + 0.25 * t) * 255)
    }
  }

  const view: SimView = {
    mode: 'state',
    flashErases: true,
    wearRange,
    update(store, nowMs) {
      if (seen.length !== store.blocks) syncSeen(store)
      if (view.mode === 'wear' && nowMs - lastWear > 1000) {
        lastWear = nowMs
        refreshWearRange(store)
        for (let sb = 0; sb < store.blocks; sb++) paint(store, sb)
        seen.set(store.erase)
        store.clearDirty()
        atlas.touch()
      } else if (store.dirtyCount > 0) {
        const n = store.dirtyCount
        // a frame that covers minutes of simulated time erases thousands of blocks: no flashes then
        const flashes = view.mode === 'state' && view.flashErases && n <= FLASH_MAX && flashing.size <= FLASH_MAX
        for (let i = 0; i < n; i++) {
          const sb = store.dirty[i]
          const erased = store.erase[sb] !== seen[sb]
          seen[sb] = store.erase[sb]
          if (erased && flashes) {
            flashing.set(sb, nowMs + FLASH_MS)
            paint(store, sb, true)
          } else if (!flashing.has(sb)) paint(store, sb)
        }
        store.clearDirty()
        atlas.touch()
      }
      if (flashing.size) {
        for (const [sb, until] of flashing) {
          if (nowMs >= until) {
            flashing.delete(sb)
            paint(store, sb)
            atlas.touch()
          }
        }
      }
      atlas.flush(nowMs)
    },
    setHighlight(store, sbs, dim = true) {
      if (hl.length !== store.blocks) hl = new Uint8Array(store.blocks)
      const was = hlOn
      const wasDim = hlDim
      hlOn = sbs !== null
      hlDim = dim
      if (was !== hlOn || (hlOn && wasDim !== dim)) {
        hl.fill(0)
        if (sbs) for (const sb of sbs) hl[sb] = 1
        hlList = sbs ? [...sbs] : []
        view.repaintAll(store)
        return
      }
      if (!sbs) return
      // the same set as last time: nothing to repaint (dirty blocks repaint themselves)
      if (sbs.length === hlList.length) {
        let same = true
        for (let i = 0; i < sbs.length; i++) {
          if (sbs[i] !== hlList[i]) {
            same = false
            break
          }
        }
        if (same) return
      }
      // repaint only the blocks that joined or left the set
      const old = hlList
      for (const sb of old) hl[sb] = 0
      for (const sb of sbs) hl[sb] = 1
      let changed = false
      for (const sb of [...old, ...sbs]) {
        if (flashing.has(sb)) continue
        paint(store, sb)
        changed = true
      }
      hlList = [...sbs]
      if (changed) atlas.touch()
    },
    repaintAll(store) {
      refreshWearRange(store)
      syncSeen(store)
      for (let sb = 0; sb < store.blocks; sb++) paint(store, sb)
      store.clearDirty()
      atlas.touch()
      lastWear = -Infinity
    },
    setPalette(mode, p) {
      night = mode === 'night'
      flashRgb = rgb(mode === 'night' ? 0xff6b5a : 0xe0442f)
      weights = rgb(p.weights)
      kv = rgb(p.kv)
      invalid = rgb(p.invalid)
      openC = rgb(p.kvTail)
      free = rgb(p.free)
      wearWeights = rgb(WEAR_WEIGHTS[mode])
      followC = rgb(p.follow)
      RAMP = WEAR_RAMP[mode]
    },
  }
  return view
}
