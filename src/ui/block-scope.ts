import { HBF } from '../core/hbf-spec'
import { t } from '../core/i18n'
import { cssHex, P } from '../core/theme'
import type { Sim } from '../sim/sim'
import { LABEL_WINDOW, SbState, blockPlace } from '../sim/store'
import { el } from './dom'

/* ============================================================================
 * BLOCK SCOPE — one NAND block, page by page.
 *
 * Clicking a block on a core die pins it. Its 512 pages of 4 KiB are drawn
 * in write order, 32 to a row: valid pages in the valid-KV colour (two tones
 * that alternate from one session to the next, so runs of one session show),
 * the followed session's pages in the follow colour, invalid pages pink and
 * unwritten pages grey. Hovering a page names its session; clicking a valid
 * page follows that session.
 *
 * The page owners come from the store's valid extents of the block.
 * ==========================================================================*/

export interface BlockScopeActions {
  follow(session: number): void
  close(): void
}

export interface BlockScope {
  root: HTMLElement
  /** redraw for block `sb` of the shown simulation; `followed` is the followed session or -1 */
  update(sim: Sim, sb: number, followed: number): void
}

const COLS = 32
const ROWS = HBF.pagesPerBlock / COLS
const CELL = 10
const GAP = 1

export function createBlockScope(act: BlockScopeActions): BlockScope {
  const title = el('h3', { class: 'scope__title' })
  const close = el('button', { type: 'button', class: 'scope__close', 'aria-label': t('scope.close'), title: t('scope.close') }, '×')
  close.addEventListener('click', () => act.close())
  const stateLine = el('p', { class: 'scope__state' })
  const canvas = el('canvas', { class: 'scope__map', role: 'img' })
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const W = COLS * (CELL + GAP) + GAP
  const H = ROWS * (CELL + GAP) + GAP
  canvas.width = W * dpr
  canvas.height = H * dpr
  canvas.style.aspectRatio = `${W} / ${H}`
  const g = canvas.getContext('2d')!
  const hover = el('p', { class: 'scope__hover' })
  const summary = el('p', { class: 'scope__sum' })
  const legend = el('p', { class: 'scope__legend' })
  const note = el('p', { class: 'occ__note' })
  const root = el('section', { class: 'scope' }, el('header', { class: 'scope__head' }, title, close), stateLine, canvas, hover, legend, summary, note)

  /** owner session of every page of the pinned block, -1 if none */
  const owners = new Int32Array(HBF.pagesPerBlock)
  let written = 0
  let followedNow = -1
  let hoverPage = -1
  let lastKey = ''

  /** page index under a pointer event, or -1 */
  function pageAt(e: MouseEvent): number {
    const r = canvas.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * W
    const y = ((e.clientY - r.top) / r.height) * H
    const c = Math.floor((x - GAP / 2) / (CELL + GAP))
    const row = Math.floor((y - GAP / 2) / (CELL + GAP))
    if (c < 0 || c >= COLS || row < 0 || row >= ROWS) return -1
    return row * COLS + c
  }

  function describe(i: number): string {
    if (i < 0) return t('scope.hint')
    if (i >= written) return t('scope.page.unwritten', { i })
    const o = owners[i]
    if (o < 0) return t('scope.page.invalid', { i })
    return o === followedNow ? t('scope.page.followed', { i, s: o }) : t('scope.page.valid', { i, s: o })
  }

  canvas.addEventListener('mousemove', (e) => {
    const i = pageAt(e)
    if (i === hoverPage) return
    hoverPage = i
    hover.textContent = describe(i)
    canvas.style.cursor = i >= 0 && i < written && owners[i] >= 0 ? 'pointer' : 'default'
  })
  canvas.addEventListener('mouseleave', () => {
    hoverPage = -1
    hover.textContent = describe(-1)
  })
  canvas.addEventListener('click', (e) => {
    const i = pageAt(e)
    if (i >= 0 && i < written && owners[i] >= 0) act.follow(owners[i])
  })

  /** a lighter tone of a colour, for alternating sessions */
  function tone(hex: number, k: number): string {
    const ch = (s: number) => {
      const v = (hex >> s) & 255
      return Math.round(v + (255 - v) * k)
    }
    return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`
  }

  return {
    root,
    update(sim, sb, followed) {
      const st = sim.store
      const w = st.width
      const at = blockPlace(w, sb)
      const block = at.block
      const state = st.state[sb] as SbState
      const isWeights = state === SbState.Weights
      written = isWeights ? HBF.pagesPerBlock : st.written[sb]
      owners.fill(-1)
      if (!isWeights) st.blockRuns(sb, (start, pages, session) => owners.fill(session, start, start + pages))
      followedNow = followed

      title.textContent = t('scope.title', { b: block, s: Math.floor(at.die / HBF.diesPerStack), d: at.die % HBF.diesPerStack, p: at.plane })
      const info = st.openInfo(sb)
      const erases = t('scope.erases', { n: st.erase[sb] })
      stateLine.textContent =
        state === SbState.Weights
          ? `${t('scope.st.weights')} · ${erases}`
          : state === SbState.Free
            ? `${t('scope.st.free')} · ${erases}`
            : state === SbState.Closed
              ? `${t('scope.st.closed')} · ${erases}`
              : `${
                  info?.kind === 'session'
                    ? t('scope.st.session', { s: info.key })
                    : info?.kind === 'label'
                      ? t('scope.st.label', { k: info.key, m: LABEL_WINDOW / 60 })
                      : info?.kind === 'gc'
                        ? t('scope.st.gc')
                        : info?.kind === 'released'
                          ? t('scope.st.released')
                          : t('scope.st.log')
                } · ${erases}`

      // count, and redraw only when something changed
      let valid = 0
      let sessions = 0
      let mine = 0
      const seen = new Set<number>()
      // a cheap fingerprint of the page map, so a different layout with the same counts still redraws
      let print = 0
      if (isWeights) valid = written
      else {
        for (let i = 0; i < written; i++) {
          const o = owners[i]
          if (o < 0) continue
          valid++
          print = (Math.imul(print, 31) + o + i) | 0
          if (o === followed) mine++
          if (!seen.has(o)) {
            seen.add(o)
            sessions++
          }
        }
      }
      const key = `${sb}.${state}.${written}.${valid}.${sessions}.${mine}.${followed}.${cssHex(P.kv)}.${print}`
      if (key !== lastKey) {
        lastKey = key
        g.setTransform(dpr, 0, 0, dpr, 0, 0)
        g.clearRect(0, 0, W, H)
        const cA = cssHex(P.kv)
        const cB = tone(P.kv, 0.42)
        const cInv = cssHex(P.invalid)
        const cFree = cssHex(P.free)
        const cFol = cssHex(P.follow)
        const cW = cssHex(P.weights)
        let prev = -1
        let flip = false
        for (let i = 0; i < HBF.pagesPerBlock; i++) {
          let c: string
          if (state === SbState.Weights) c = cW
          else if (i >= written) c = cFree
          else {
            const o = owners[i]
            if (o < 0) c = cInv
            else {
              if (o !== prev) {
                flip = !flip
                prev = o
              }
              c = o === followed ? cFol : flip ? cA : cB
            }
          }
          g.fillStyle = c
          g.fillRect(GAP + (i % COLS) * (CELL + GAP), GAP + Math.floor(i / COLS) * (CELL + GAP), CELL, CELL)
        }
      }
      canvas.setAttribute('aria-label', t('scope.aria', { b: block }))
      hover.textContent = describe(hoverPage)

      const invalid = written - valid
      const unwritten = HBF.pagesPerBlock - written
      summary.textContent =
        state === SbState.Weights
          ? t('scope.sum.weights', { n: HBF.pagesPerBlock })
          : t('scope.sum', { v: valid, n: sessions, i: invalid, u: unwritten })
      legend.replaceChildren(
        ...(
          [
            ['kv', 'scope.lg.valid'],
            ['follow', 'scope.lg.followed'],
            ['invalid', 'scope.lg.invalid'],
            ['free', 'scope.lg.unwritten'],
          ] as const
        ).flatMap(([k, label]) => {
          const dot = el('i', { class: 'scope__dot' })
          dot.style.background = cssHex(P[k])
          return [el('span', { class: 'scope__lg' }, dot, t(label))]
        }),
      )
      note.textContent = isWeights ? t('scope.note.weights') : t('scope.note')
    },
  }
}
