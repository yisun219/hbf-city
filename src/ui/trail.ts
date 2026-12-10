import { t } from '../core/i18n'
import { el } from './dom'

/* ============================================================================
 * TRAIL — where the reader is, and what a click does next.
 *
 * A breadcrumb above the playback bar: Package › HBF stack 3 › Core die 9 ›
 * Block 300. Every step but the last is a button that zooms back out to it,
 * and a short hint names the next thing to click at this level and the keys
 * that work here. With nothing selected it shows the hint alone, so the first
 * click is discoverable. Hidden while the tour is open.
 * ==========================================================================*/

export interface Crumb {
  label: string
  /** absent for the current (last) step */
  go?: () => void
}

export interface Trail {
  root: HTMLElement
  set(crumbs: readonly Crumb[], hint: string): void
  setVisible(v: boolean): void
}

export function createTrail(): Trail {
  const list = el('ol', { class: 'trail__list' })
  const hint = el('span', { class: 'trail__hint' })
  const root = el('nav', { class: 'trail', 'aria-label': t('trail.aria') }, list, hint)
  return {
    root,
    set(crumbs, text) {
      const items: HTMLElement[] = []
      crumbs.forEach((c, i) => {
        const last = i === crumbs.length - 1
        if (c.go && !last) {
          const b = el('button', { type: 'button', class: 'trail__step', title: t('trail.back', { name: c.label }) }, c.label)
          b.addEventListener('click', (e) => {
            e.stopPropagation()
            c.go!()
          })
          items.push(el('li', {}, b))
        } else items.push(el('li', { class: 'trail__here', 'aria-current': 'location' }, c.label))
      })
      list.replaceChildren(...items)
      list.hidden = crumbs.length < 2
      hint.textContent = text
    },
    setVisible(v) {
      root.hidden = !v
    },
  }
}
