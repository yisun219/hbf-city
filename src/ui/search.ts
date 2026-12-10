import { t } from '../core/i18n'
import type { Registry } from '../core/registry'
import { el } from './dom'

/* ============================================================================
 * SEARCH — jump to any part by name.
 *
 * "/" or the toolbar button opens a small box; typing lists the matching
 * components (names in the current language, or ids), arrow keys move through
 * them, Enter or a click flies to one, Esc closes.
 * ==========================================================================*/

export interface Search {
  root: HTMLElement
  open(): void
  close(): void
  readonly isOpen: boolean
}

export function createSearch(registry: Registry, go: (id: string) => void): Search {
  const input = el('input', { type: 'search', class: 'search__in', placeholder: t('search.placeholder'), 'aria-label': t('search.aria'), autocomplete: 'off', spellcheck: 'false' })
  const list = el('ul', { class: 'search__list', role: 'listbox' })
  const empty = el('p', { class: 'search__empty' })
  const root = el('div', { class: 'search', hidden: '', role: 'dialog', 'aria-label': t('search.aria') }, input, list, empty)
  let hits: { id: string }[] = []
  let at = 0

  function render(): void {
    const found = registry.search(input.value, 8)
    hits = found.map((d) => ({ id: d.id }))
    at = Math.min(at, Math.max(0, hits.length - 1))
    list.replaceChildren(
      ...found.map((d, i) => {
        const li = el('li', { class: `search__item${i === at ? ' search__item--on' : ''}`, role: 'option', 'aria-selected': String(i === at) },
          el('span', { class: 'search__name' }, d.name()),
          el('span', { class: 'search__role' }, d.role()),
        )
        li.addEventListener('mousedown', (e) => {
          // before the input loses focus
          e.preventDefault()
          pick(i)
        })
        return li
      }),
    )
    empty.textContent = input.value.trim() === '' ? t('search.hint') : found.length === 0 ? t('search.none') : ''
    empty.hidden = empty.textContent === ''
  }

  function pick(i: number): void {
    const h = hits[i]
    if (!h) return
    close()
    go(h.id)
  }

  function close(): void {
    root.hidden = true
    input.blur()
  }

  input.addEventListener('input', () => {
    at = 0
    render()
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (hits.length) at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length
      render()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(at)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
    // keep the page's own shortcuts out of the text box
    e.stopPropagation()
  })
  input.addEventListener('blur', () => {
    root.hidden = true
  })

  return {
    root,
    open() {
      root.hidden = false
      input.value = ''
      at = 0
      render()
      input.focus()
    },
    close,
    get isOpen() {
      return !root.hidden
    },
  }
}
