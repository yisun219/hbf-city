import { HBF } from '../core/hbf-spec'

/* ============================================================================
 * KV STORE — where every KV page lives, on every block of the package.
 *
 * Allocation unit. OCP §5.7 derives one block number for all banks of a
 * channel, and §11.2.2 asks that "All banks within the same NAND die shall
 * have the same page number for maximum performance." A die therefore takes a
 * write as one multi-plane program across its 32 planes, and a block index is
 * used on all 32 planes together.
 *
 * Interleaving. OCP §4.6 and §13 leave it to the host how widely to spread
 * data over its host channels (one die per channel here). A session's KV is
 * interleaved over a *domain* of `width` dies in one stack, written in
 * lockstep, so a domain superblock is the same block index on width x 32
 * planes and a stripe-page is width x 32 x 4 KiB. Width 1 keeps a session on
 * one die; width 16 spreads it over the whole stack.
 *
 * Weights are striped over every die (OCP §13.3.1) and fill the first block
 * rows of every die. This store never erases them: data refresh (OCP §11.5,
 * typically every 24-48 hours and after a read-count limit) is not modelled.
 *
 * Policies. A policy is two choices (PolicySpec):
 *   place    which open superblock a write goes to: one shared log per
 *            domain in arrival order; one per lifetime label (HBFlex §5.4);
 *            or blocks of its own per session, so no block ever holds two
 *            sessions' KV (FlashAccel §6.1)
 *   reclaim  immediate: evicting a session reclaims every superblock it
 *            touched at once, copying other sessions' valid pages out first.
 *            delayed: eviction only marks pages invalid, and a domain
 *            reclaims once 95 % of its KV superblocks are written (HBFlex
 *            §5.4 "GC at 95%"), until 10 % are free (this store's choice):
 *            entirely invalid superblocks first, oldest first, then the
 *            least-valid ones (greedy), if at least a quarter stale
 * The policies offered, and the papers they come from, are in POLICIES.
 *
 * GC copies keep their placement: under label placement they go to a block
 * of their own label, or the closest one open (HBFlex §5.4: "GC-relocated
 * pages retain these labels"). The shared log reclaimed immediately writes
 * them into the log; the delayed one gives them an open block of their own.
 *
 * No page is ever dropped. GC copies need somewhere to go, so delayed
 * policies keep GC_RESERVE free superblocks per domain that host writes may
 * not take; a write that finds no room in its domain spills to the domain
 * with the most free blocks, and if none has room it is refused and stays in
 * base-die SRAM until eviction frees space.
 *
 * Wear. Except under TAMER, free superblocks are taken in queue order and
 * nothing looks at erase counts: that is what wear looks like without wear
 * leveling, which OCP §11.4 recommends enabling in the base die or the host,
 * and weights are never moved, so their blocks are never erased.
 *
 * TAMER (arXiv 2611.40457) is a host-side wear-leveling scheme in three
 * steps, offered here as its own ablation:
 *   T1  session packing and garbage collection ('tail' placement, delayed
 *       reclaim). A session writes blocks of its own; once it has no request
 *       in flight it releases its partly written tail block, and the first
 *       write of the next request that has no tail takes the oldest released
 *       one. Reclaim takes entirely invalid blocks; only when none is left
 *       does it copy out a block at most half valid, into a relocation block.
 *   T2  wear-aware block selection: allocation takes the least erased free
 *       block, reclaim the least erased entirely invalid block, and copy
 *       victims are ranked by valid pages in steps of 5 % of a block, then
 *       by erase count.
 *   T3  rotation: every 24 hours each plane's four least erased weight
 *       blocks swap with its most erased resting blocks, when that evens
 *       wear out.
 * TAMER chooses blocks per plane; this store's unit is a block row of a
 * domain (one block on each of its planes), so its per-plane rules run per
 * domain here. Four block rows per domain are four blocks per plane.
 *
 * With `trackPages`, the store also records which session owns every stripe-
 * page, so a block can be shown page by page.
 * ==========================================================================*/

export const DIES = HBF.stacksPerGpu * HBF.diesPerStack
export const BLOCKS = HBF.blocksPerPlane
export const PAGES_PER_SB = HBF.pagesPerBlock
/** One page on each of a die's 32 planes. */
export const DIE_STRIPE_BYTES = HBF.planesPerDie * HBF.pageBytes
/** Bytes of one block row on one die: 32 planes x 2 MiB. */
export const DIE_ROW_BYTES = PAGES_PER_SB * DIE_STRIPE_BYTES

export type InterleaveWidth = 1 | 4 | 16
export const WIDTHS: readonly InterleaveWidth[] = [1, 4, 16]

export enum SbState {
  Free = 0,
  Weights = 1,
  Open = 2,
  Closed = 3,
}

/** Which open superblock a host write goes to. */
export type Placement = 'shared' | 'label' | 'session' | 'tail'
/** When the space of evicted KV is reclaimed. */
export type ReclaimTiming = 'immediate' | 'delayed'

export interface PolicySpec {
  place: Placement
  reclaim: ReclaimTiming
  /** allocation and reclaim take the least erased block (TAMER T2) */
  wearAware?: boolean
  /** weight blocks swap with worn resting blocks every ROTATE_PERIOD_S (TAMER T3) */
  rotate?: boolean
  /** which block garbage collection copies out when none is entirely invalid (default greedy) */
  victim?: VictimPolicy
  /** threshold-triggered static wear leveling: weights move once a resting block is STATIC_WL_GAP erases ahead */
  staticWl?: boolean
  /** heading the scenario card lists it under (i18n key) */
  group: 'pg.hbflex' | 'pg.other' | 'pg.tamer' | 'pg.ftl'
}

/**
 * GC victim selection for a log-structured store, from the SSD literature:
 *   greedy       the block with the fewest valid pages (Hu et al., SYSTOR 2009)
 *   costBenefit  the largest (1 - u) x age / (1 + u), u the valid share and
 *                age the time since the block was written (Rosenblum and
 *                Ousterhout's LFS cleaner, 1992)
 *   fifo         the block written longest ago, as a circular log cleans
 *   dchoices     the fewest valid pages among d = 10 blocks drawn at random
 *                (Van Houdt, SIGMETRICS 2013)
 */
export type VictimPolicy = 'greedy' | 'costBenefit' | 'fifo' | 'dchoices'

export type PolicyId =
  | 'arrival'
  | 'hbflex-pack'
  | 'hbflex'
  | 'flashaccel'
  | 'tamer-pack'
  | 'tamer-wear'
  | 'tamer'
  | 'greedy'
  | 'costbenefit'
  | 'fifo'
  | 'dchoices'
  | 'swl'

/**
 * Block-allocation policies, in the order the scenario card lists them. The
 * first three are HBFlex's write-amplification ablation (HBFlex §6.4,
 * Fig. 19: 11.98x, 1.24x, 1.04x on average); the interface text and sources
 * for each live in core/i18n (pol.<id>.short, pol.<id>.detail).
 */
export const POLICIES: Record<PolicyId, PolicySpec> = {
  arrival: { place: 'shared', reclaim: 'immediate', group: 'pg.hbflex' },
  'hbflex-pack': { place: 'label', reclaim: 'immediate', group: 'pg.hbflex' },
  hbflex: { place: 'label', reclaim: 'delayed', group: 'pg.hbflex' },
  flashaccel: { place: 'session', reclaim: 'immediate', group: 'pg.other' },
  // TAMER's three steps, as its evaluation adds them (arXiv 2611.40457)
  'tamer-pack': { place: 'tail', reclaim: 'delayed', group: 'pg.tamer' },
  'tamer-wear': { place: 'tail', reclaim: 'delayed', wearAware: true, group: 'pg.tamer' },
  tamer: { place: 'tail', reclaim: 'delayed', wearAware: true, rotate: true, group: 'pg.tamer' },
  // what a conventional SSD's flash translation layer would do: one log, and
  // the classic GC victim rules and wear leveling of the SSD literature
  greedy: { place: 'shared', reclaim: 'delayed', group: 'pg.ftl' },
  costbenefit: { place: 'shared', reclaim: 'delayed', victim: 'costBenefit', group: 'pg.ftl' },
  fifo: { place: 'shared', reclaim: 'delayed', victim: 'fifo', group: 'pg.ftl' },
  dchoices: { place: 'shared', reclaim: 'delayed', victim: 'dchoices', group: 'pg.ftl' },
  swl: { place: 'shared', reclaim: 'delayed', wearAware: true, staticWl: true, group: 'pg.ftl' },
}

/** Delayed reclaim thresholds, as fractions of a domain's KV superblocks. */
export const RECLAIM_START_FREE = 0.05
export const RECLAIM_STOP_FREE = 0.1
/** Lifetime-label window for HBFlex packing, seconds. */
export const LABEL_WINDOW = 600
/**
 * Open superblocks per domain under label placement. Sessions last up to an
 * hour, so about six 10-minute labels are live at once; a label beyond the
 * limit shares the open block with the closest label (HBFlex §5.4).
 */
export const MAX_OPEN = 8
/** Free superblocks per domain kept for GC copies under delayed reclaim; host writes may not take them. */
export const GC_RESERVE = 2
/** A GC victim must be at least this stale: copying out a nearly full block frees almost nothing. */
export const VICTIM_MAX_VALID = Math.floor(PAGES_PER_SB * 0.75)
/** TAMER copies out only blocks at most half valid (§III-B), ranked in steps of 5 % of a block (§III-C). */
export const TAMER_VICTIM_MAX_VALID = Math.floor(PAGES_PER_SB * 0.5)
export const TAMER_VALID_STEP = Math.round(PAGES_PER_SB * 0.05)
/** TAMER rotation (§III-D): every 24 hours, four weight blocks per plane, onto resting blocks at most 5 % valid. */
export const ROTATE_PERIOD_S = 24 * 3600
export const ROTATE_BLOCKS = 4
export const ROTATE_TARGET_MAX_VALID = Math.floor(PAGES_PER_SB * 0.05)
/** d of the d-choices GC rule; Van Houdt shows d = 10 is close to greedy. */
export const D_CHOICES = 10
/**
 * Static wear leveling moves a weight block once a resting block is this many
 * erases ahead of it, and checks every STATIC_WL_PERIOD_S. The published
 * schemes leave the threshold to the product; these two are this simulator's.
 */
export const STATIC_WL_GAP = 16
export const STATIC_WL_PERIOD_S = 600
/** Open-block key of the delayed shared log's GC copies; placement keys (labels, session ids) are never negative. */
const GC_KEY = -1

/** Dies of a domain: stack-major, strided so a domain's dies interleave in the stack. */
export function domainDies(width: InterleaveWidth, domain: number): number[] {
  const perStack = HBF.diesPerStack / width
  const stack = Math.floor(domain / perStack)
  const k = domain % perStack
  const out: number[] = []
  for (let j = 0; j < width; j++) out.push(stack * HBF.diesPerStack + k + j * perStack)
  return out
}

const tables = new Map<InterleaveWidth, readonly (readonly number[])[]>()

/** domainDies for every domain, built once per width; safe in per-frame code. */
export function domainDieTable(width: InterleaveWidth): readonly (readonly number[])[] {
  let tab = tables.get(width)
  if (!tab) {
    tab = Array.from({ length: DIES / width }, (_, d) => domainDies(width, d))
    tables.set(width, tab)
  }
  return tab
}

export interface StoreStats {
  /** stripe-pages programmed for host KV writes (padding included) */
  hostPages: number
  /** stripe-pages programmed by garbage-collection copies */
  gcPages: number
  /** superblock erases */
  erases: number
  validPages: number
  writtenPages: number
  /** erase count of the most-erased KV superblock */
  maxErase: number
  /** stripe-pages a write asked for and could not place (they stay in SRAM) */
  refusedPages: number
  /** weight superblocks moved by rotation */
  rotated: number
}

export interface Store {
  readonly policy: PolicyId
  readonly spec: PolicySpec
  readonly width: InterleaveWidth
  readonly domains: number
  readonly stripeBytes: number
  readonly superblocks: number
  readonly weightRows: number
  readonly kvSuperblocks: number
  readonly kvPages: number
  readonly state: Uint8Array
  readonly written: Uint16Array
  readonly valid: Uint16Array
  readonly erase: Uint32Array
  readonly stats: StoreStats
  /** per-domain counters since the last drain */
  readonly domProgram: Float64Array
  readonly domErase: Float64Array
  readonly domGc: Float64Array
  /** superblocks changed since the last drain */
  readonly dirty: Int32Array
  readonly dirtyCount: number
  freeCount(domain: number): number
  /** stripe-pages per superblock (pages per block) */
  readonly pagesPerSuperblock: number
  /** unwritten pages at the end of every open superblock: writable without an erase */
  openTailPages(): number
  /**
   * Append `pages` stripe-pages of request `req` in `domain`. `label` is its
   * lifetime label and `session` its session (placement keys). Returns the
   * pages that found no room anywhere.
   */
  write(req: number, domain: number, label: number, pages: number, now: number, session?: number): number
  /** Invalidate every page of these requests (evicted together). Immediate-reclaim policies erase here. */
  invalidate(reqs: readonly number[], now: number): void
  /** Background reclamation (delayed policies). Returns erases performed. */
  reclaim(now: number): number
  /** A session has no request in flight: under tail placement its tail block is released for others to fill. */
  release(session: number): void
  /** One round of weight rotation (policies with `rotate`). Returns the swaps made. */
  rotate(now: number): number
  /** One check of static wear leveling (policies with `staticWl`). Returns the swaps made. */
  levelStatic(now: number): number
  /** weight superblocks rewritten per domain since the last drain (rotation) */
  readonly domRotate: Float64Array
  /**
   * Owner of every stripe-page of superblock `sb`, for `trackPages` stores:
   * a session id for a valid page, -1 for an invalid or unwritten one (pages
   * from `written[sb]` on are unwritten). Null without tracking, or for weights.
   */
  pageOwners(sb: number): Int32Array | null
  /** what an open superblock is open for: a label, a session, GC copies, anyone (a released tail) or the shared log; null if not open */
  openInfo(sb: number): { kind: 'label' | 'session' | 'gc' | 'released' | 'log'; key: number } | null
  pagesOf(req: number): number
  /** call `fn` once per run of request `req`: its pages in superblock `sb` */
  runsOf(req: number, fn: (sb: number, pages: number) => void): void
  clearDirty(): void
  /** for tests: verify every internal invariant */
  check(): void
}

export function createStore(
  policy: PolicyId,
  weightBytes: number,
  width: InterleaveWidth = 4,
  hbfStacks: number = HBF.stacksPerGpu,
  trackPages = false,
): Store {
  /** dies of the HBF stacks; a hybrid package has fewer, on the first sites */
  const dies = hbfStacks * HBF.diesPerStack
  const spec = POLICIES[policy]
  const delayed = spec.reclaim === 'delayed'
  /** open-block key of a shared log's GC copies (see the header) */
  const gcKey = delayed ? GC_KEY : 0

  const domains = dies / width
  const N = domains * BLOCKS
  const stripeBytes = width * DIE_STRIPE_BYTES
  const state = new Uint8Array(N)
  const written = new Uint16Array(N)
  const valid = new Uint16Array(N)
  const erase = new Uint32Array(N)
  const closedAt = new Float64Array(N)
  /** placement key an open superblock is filed under */
  const openKey = new Float64Array(N)

  const weightRows = Math.min(BLOCKS - 8, Math.ceil(weightBytes / (dies * DIE_ROW_BYTES)))
  const kvPerDomain = BLOCKS - weightRows
  const kvSuperblocks = domains * kvPerDomain
  const kvPages = kvSuperblocks * PAGES_PER_SB

  // Free block indices per domain, a ring buffer in freeQ[d * BLOCKS ...].
  const freeQ = new Int32Array(N)
  const freeHead = new Int32Array(domains)
  const freeLen = new Int32Array(domains)
  const open: Map<number, number>[] = Array.from({ length: domains }, () => new Map())

  const stats: StoreStats = { hostPages: 0, gcPages: 0, erases: 0, validPages: 0, writtenPages: 0, maxErase: 0, refusedPages: 0, rotated: 0 }
  const domProgram = new Float64Array(domains)
  const domErase = new Float64Array(domains)
  const domGc = new Float64Array(domains)
  const dirty = new Int32Array(N)
  const isDirty = new Uint8Array(N)
  let dirtyCount = 0

  function mark(sb: number): void {
    if (isDirty[sb]) return
    isDirty[sb] = 1
    dirty[dirtyCount++] = sb
  }

  /* ---- runs: (request, superblock, pages), doubly linked both ways ------------ */
  let cap = 1 << 15
  let runReq = new Int32Array(cap)
  let runSb = new Int32Array(cap)
  let runPages = new Int32Array(cap)
  let nextR = new Int32Array(cap)
  let prevR = new Int32Array(cap)
  let nextB = new Int32Array(cap)
  let prevB = new Int32Array(cap)
  const freeRuns: number[] = []
  let used = 0
  const sbHead = new Int32Array(N).fill(-1)
  const reqHead = new Map<number, number>()
  /** placement key of every request with pages: its label or session */
  const reqKey = new Map<number, number>()
  /** session of every request with pages */
  const reqSession = new Map<number, number>()
  /** owner session of every stripe-page, -1 if none (only with trackPages) */
  const owner = trackPages ? new Int32Array(N * PAGES_PER_SB).fill(-1) : null
  const domRotate = new Float64Array(domains)

  /* ---- tail placement (TAMER T1) -------------------------------------------- */
  const tail = spec.place === 'tail'
  /** released tail blocks per domain, oldest first */
  const released: number[][] = tail ? Array.from({ length: domains }, () => []) : []
  /** sessions that have written since they last released: they take fresh blocks, not released tails */
  const active = new Set<number>()
  /** open blocks of each active session (its home domain, and any it spilled to) */
  const sessionOpen = new Map<number, number[]>()
  /** map key of a released tail: unique per block, never a session id or the GC key */
  const releasedKey = (sb: number) => -(sb + 2)
  const isReleased = (sb: number) => tail && state[sb] === SbState.Open && openKey[sb] === releasedKey(sb)

  function grow(): void {
    const n = cap * 2
    const g = (a: Int32Array) => {
      const b = new Int32Array(n)
      b.set(a)
      return b
    }
    runReq = g(runReq)
    runSb = g(runSb)
    runPages = g(runPages)
    nextR = g(nextR)
    prevR = g(prevR)
    nextB = g(nextB)
    prevB = g(prevB)
    cap = n
  }

  function newRun(req: number, sb: number, pages: number): void {
    let r: number
    if (freeRuns.length) r = freeRuns.pop()!
    else {
      if (used >= cap) grow()
      r = used++
    }
    runReq[r] = req
    runSb[r] = sb
    runPages[r] = pages
    const hr = reqHead.get(req) ?? -1
    prevR[r] = -1
    nextR[r] = hr
    if (hr >= 0) prevR[hr] = r
    reqHead.set(req, r)
    const hb = sbHead[sb]
    prevB[r] = -1
    nextB[r] = hb
    if (hb >= 0) prevB[hb] = r
    sbHead[sb] = r
  }

  function unlink(r: number): void {
    const req = runReq[r]
    if (prevR[r] >= 0) nextR[prevR[r]] = nextR[r]
    else if (nextR[r] >= 0) reqHead.set(req, nextR[r])
    else reqHead.delete(req)
    if (nextR[r] >= 0) prevR[nextR[r]] = prevR[r]
    const sb = runSb[r]
    if (prevB[r] >= 0) nextB[prevB[r]] = nextB[r]
    else sbHead[sb] = nextB[r]
    if (nextB[r] >= 0) prevB[nextB[r]] = prevB[r]
    runReq[r] = -1
    freeRuns.push(r)
  }

  /* ---- free superblocks ------------------------------------------------------- */
  /** Move the free-queue entry at offset `at` to the head, then pop it. */
  function popFree(d: number, at: number): number {
    const base = d * BLOCKS
    const hi = base + freeHead[d]
    const ci = base + ((freeHead[d] + at) % BLOCKS)
    const b = freeQ[ci]
    freeQ[ci] = freeQ[hi]
    freeHead[d] = (freeHead[d] + 1) % BLOCKS
    freeLen[d]--
    return base + b
  }

  function takeFree(d: number): number {
    if (freeLen[d] === 0) return -1
    if (!spec.wearAware) return popFree(d, 0)
    // TAMER T2: the least erased free block of the domain
    const base = d * BLOCKS
    let at = 0
    let best = Infinity
    for (let i = 0; i < freeLen[d]; i++) {
      const e = erase[base + freeQ[base + ((freeHead[d] + i) % BLOCKS)]]
      if (e < best) {
        best = e
        at = i
      }
    }
    return popFree(d, at)
  }

  /** Take a specific free superblock out of the queue (rotation). */
  function removeFree(sb: number): void {
    const d = Math.floor(sb / BLOCKS)
    const base = d * BLOCKS
    for (let i = 0; i < freeLen[d]; i++) {
      if (freeQ[base + ((freeHead[d] + i) % BLOCKS)] === sb % BLOCKS) {
        popFree(d, i)
        return
      }
    }
    throw new Error(`sb ${sb}: not in the free queue`)
  }

  function putFree(sb: number): void {
    const d = Math.floor(sb / BLOCKS)
    freeQ[d * BLOCKS + ((freeHead[d] + freeLen[d]) % BLOCKS)] = sb % BLOCKS
    freeLen[d]++
  }

  for (let d = 0; d < domains; d++) {
    for (let b = 0; b < BLOCKS; b++) {
      const sb = d * BLOCKS + b
      if (b < weightRows) {
        state[sb] = SbState.Weights
        written[sb] = PAGES_PER_SB
        valid[sb] = PAGES_PER_SB
      } else {
        putFree(sb)
      }
      mark(sb)
    }
  }

  function closeSb(sb: number, now: number): void {
    if (state[sb] !== SbState.Open) return
    open[Math.floor(sb / BLOCKS)].delete(openKey[sb])
    state[sb] = SbState.Closed
    closedAt[sb] = now
    mark(sb)
  }

  function eraseSb(sb: number): void {
    let r = sbHead[sb]
    while (r >= 0) {
      const n = nextB[r]
      unlink(r)
      r = n
    }
    stats.writtenPages -= written[sb]
    stats.validPages -= valid[sb]
    if (owner) owner.fill(-1, sb * PAGES_PER_SB, sb * PAGES_PER_SB + written[sb])
    written[sb] = 0
    valid[sb] = 0
    erase[sb]++
    if (erase[sb] > stats.maxErase) stats.maxErase = erase[sb]
    state[sb] = SbState.Free
    stats.erases++
    domErase[Math.floor(sb / BLOCKS)]++
    putFree(sb)
    mark(sb)
  }

  function openFor(d: number, key: number, gc: boolean, mayAdopt = false): number {
    const m = open[d]
    const cur = m.get(key)
    if (cur !== undefined) return cur
    if (tail && mayAdopt) {
      // TAMER T1: the first write of a request whose session has no tail
      // fills the oldest tail block another session released
      const q = released[d]
      while (q.length) {
        const sb = q.shift()!
        if (state[sb] !== SbState.Open || openKey[sb] !== releasedKey(sb)) continue
        m.delete(openKey[sb])
        openKey[sb] = key
        m.set(key, sb)
        noteOpen(key, sb)
        return sb
      }
    }
    const reserved = delayed && !gc && freeLen[d] <= GC_RESERVE
    if (spec.place === 'label') {
      // HBFlex §5.4: with no block for this interval, open a free block for
      // it "or use a block with the closest label". A write shares the
      // closest label's open block once the domain has MAX_OPEN open, or when
      // the free blocks left are the GC reserve, instead of closing a block
      // half written (a half-written closed block is GC's cheapest victim,
      // and recycling it over and over wears a few blocks out fast). GC
      // copies share whenever any block is open, so a copy never needs more
      // free blocks than the reserve holds.
      if (m.size >= MAX_OPEN || reserved || (gc && m.size > 0)) {
        let best = -1
        let gap = Infinity
        for (const [k, sb] of m) {
          if (Math.abs(k - key) < gap) {
            gap = Math.abs(k - key)
            best = sb
          }
        }
        if (best >= 0 || reserved) return best
      }
    } else if (reserved) return -1
    const sb = takeFree(d)
    if (sb < 0) return -1
    state[sb] = SbState.Open
    openKey[sb] = key
    m.set(key, sb)
    if (tail && !gc) noteOpen(key, sb)
    mark(sb)
    return sb
  }

  function noteOpen(session: number, sb: number): void {
    const list = sessionOpen.get(session)
    if (list) list.push(sb)
    else sessionOpen.set(session, [sb])
  }

  const reclaiming = new Uint8Array(domains)

  /** Append pages for a request in one domain. Returns pages that did not fit. */
  function program(req: number, d: number, key: number, pages: number, now: number, gc: boolean, adopt = false): number {
    let left = pages
    // only the first block of a write may be a released tail; the rest are fresh
    let mayAdopt = adopt
    while (left > 0) {
      let sb = openFor(d, key, gc, mayAdopt)
      if (sb < 0 && delayed && !reclaiming[d]) {
        reclaimDomain(d, now, true)
        sb = openFor(d, key, gc, mayAdopt)
      }
      if (sb < 0) break
      mayAdopt = false
      const take = Math.min(left, PAGES_PER_SB - written[sb])
      if (owner) owner.fill(reqSession.get(req) ?? req, sb * PAGES_PER_SB + written[sb], sb * PAGES_PER_SB + written[sb] + take)
      written[sb] += take
      valid[sb] += take
      stats.writtenPages += take
      stats.validPages += take
      const head = reqHead.get(req) ?? -1
      if (head >= 0 && runSb[head] === sb) runPages[head] += take
      else newRun(req, sb, take)
      if (gc) {
        stats.gcPages += take
        domGc[d] += take
      } else stats.hostPages += take
      domProgram[d] += take
      left -= take
      if (written[sb] >= PAGES_PER_SB) closeSb(sb, now)
      mark(sb)
    }
    return left
  }

  function mostFree(except: number): number {
    let best = -1
    let bestLen = 0
    for (let d = 0; d < domains; d++) {
      if (d !== except && freeLen[d] > bestLen) {
        best = d
        bestLen = freeLen[d]
      }
    }
    return best
  }

  /**
   * Pages a GC copy could land on in domain `d` right now: free superblocks,
   * and the open tails copies may use (every open block under label
   * placement, whose copies share; the log's own open block otherwise).
   */
  function gcRoom(d: number): number {
    let tails = 0
    if (spec.place === 'label') for (const sb of open[d].values()) tails += PAGES_PER_SB - written[sb]
    else if (spec.place === 'shared' || tail) {
      const cur = open[d].get(gcKey)
      if (cur !== undefined) tails = PAGES_PER_SB - written[cur]
    }
    return freeLen[d] * PAGES_PER_SB + tails
  }

  /** Pages a copy out of domain `d` could land on: its own room, then the domain with the most free blocks. */
  function copyRoom(d: number): number {
    const alt = mostFree(d)
    return gcRoom(d) + (alt >= 0 ? gcRoom(alt) : 0)
  }

  /** Copy every valid page out of `sb` (same domain where possible), then erase it. */
  function collect(sb: number, now: number): void {
    const d = Math.floor(sb / BLOCKS)
    if (state[sb] === SbState.Open) closeSb(sb, now)
    // Detach every run first: no copy may land back in this block.
    const reqs: number[] = []
    const pages: number[] = []
    let r = sbHead[sb]
    while (r >= 0) {
      const n = nextB[r]
      reqs.push(runReq[r])
      pages.push(runPages[r])
      valid[sb] -= runPages[r]
      stats.validPages -= runPages[r]
      unlink(r)
      r = n
    }
    for (let i = 0; i < reqs.length; i++) {
      // a copy keeps its request's label or session; a shared log's copies go to its GC stream
      // TAMER copies into a relocation block of the same plane
      const key = spec.place === 'shared' || tail ? gcKey : (reqKey.get(reqs[i]) ?? 0)
      let left = program(reqs[i], d, key, pages[i], now, true)
      if (left > 0) {
        const alt = mostFree(d)
        if (alt >= 0) left = program(reqs[i], alt, key, left, now, true)
      }
      // callers check room first; this would be a modelling error, not a policy outcome
      if (left > 0) throw new Error(`GC copy of ${left} pages found no room`)
    }
    eraseSb(sb)
  }

  /** a small deterministic generator for the d-choices draw */
  let lcg = 0x2545f491
  function rand(n: number): number {
    lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0
    return Math.floor((lcg / 4294967296) * n)
  }

  /**
   * The closed superblock of domain `d` to copy out, if its pages fit in
   * `room`; -1 otherwise. Every rule skips blocks less than a quarter stale
   * (half, under TAMER): copying out a nearly full block frees almost nothing.
   *   greedy       the least valid
   *   costBenefit  the largest (1 - u) x age / (1 + u)
   *   fifo         the one closed longest ago
   *   dchoices     the least valid of D_CHOICES drawn at random
   * TAMER: the least valid first; with wear-aware selection, valid pages
   * count in steps of 5 % of a block and ties go to the least erased.
   */
  function pickVictim(d: number, room: number, now: number): number {
    const limit = Math.min(tail ? TAMER_VICTIM_MAX_VALID : VICTIM_MAX_VALID, room)
    const eligible = (sb: number) =>
      // closed blocks, and under tail placement released tails nobody is writing
      (state[sb] === SbState.Closed || isReleased(sb)) && valid[sb] <= limit && written[sb] > 0
    const rule = spec.victim ?? 'greedy'
    if (rule === 'dchoices') {
      // a few redraws when the sample holds nothing eligible
      for (let attempt = 0; attempt < 8; attempt++) {
        let pick = -1
        for (let i = 0; i < D_CHOICES; i++) {
          const sb = d * BLOCKS + rand(BLOCKS)
          if (eligible(sb) && (pick < 0 || valid[sb] < valid[pick])) pick = sb
        }
        if (pick >= 0) return pick
      }
      return -1
    }
    let pick = -1
    let best = Infinity
    let bestErase = Infinity
    for (let b = 0; b < BLOCKS; b++) {
      const sb = d * BLOCKS + b
      if (!eligible(sb)) continue
      let v: number
      if (rule === 'fifo') v = closedAt[sb]
      else if (rule === 'costBenefit') {
        const u = valid[sb] / PAGES_PER_SB
        // smallest cost over benefit, so the comparison below can stay "less than"
        v = -((1 - u) * Math.max(1e-9, now - closedAt[sb])) / (1 + u)
      } else v = spec.wearAware && tail ? Math.floor(valid[sb] / TAMER_VALID_STEP) : valid[sb]
      if (v < best || (v === best && spec.wearAware && erase[sb] < bestErase)) {
        pick = sb
        best = v
        bestErase = erase[sb]
      }
    }
    return pick
  }

  function reclaimDomain(d: number, now: number, urgent: boolean): number {
    const startAt = Math.ceil(kvPerDomain * RECLAIM_START_FREE)
    // an urgent call (a write found no block) only needs room for that write;
    // the background pass refills to the full target
    const stopAt = urgent ? Math.min(GC_RESERVE + 2, Math.ceil(kvPerDomain * RECLAIM_STOP_FREE)) : Math.ceil(kvPerDomain * RECLAIM_STOP_FREE)
    if (reclaiming[d] || (!urgent && freeLen[d] >= startAt)) return 0
    reclaiming[d] = 1
    try {
      let n = 0
      let copies = 0
      while (freeLen[d] < stopAt) {
        // entirely invalid closed superblocks first: nothing to copy. Oldest
        // first, or with wear-aware selection the least erased first, which
        // leaves the most erased ones resting once enough blocks are free
        let pick = -1
        let pickT = Infinity
        // a circular log and a random draw take what their rule names, stale or not
        const staleFirst = spec.victim !== 'fifo' && spec.victim !== 'dchoices'
        for (let b = 0; staleFirst && b < BLOCKS; b++) {
          const sb = d * BLOCKS + b
          if (state[sb] !== SbState.Closed || valid[sb] !== 0) continue
          const rank = spec.wearAware ? erase[sb] : closedAt[sb]
          if (rank < pickT) {
            pick = sb
            pickT = rank
          }
        }
        // then a released tail block with no valid page left: nobody is
        // writing it, and waiting for a new request to fill it would hold
        // its free pages back
        if (pick < 0 && tail) {
          for (let b = 0; b < BLOCKS; b++) {
            const sb = d * BLOCKS + b
            if (!isReleased(sb) || valid[sb] !== 0 || written[sb] === 0) continue
            if (erase[sb] < pickT) {
              pick = sb
              pickT = erase[sb]
            }
          }
          if (pick >= 0) closeSb(pick, now)
        }
        if (pick >= 0) {
          eraseSb(pick)
        } else {
          // otherwise copy one out: that still frees space as long as some of
          // its pages are stale
          pick = pickVictim(d, gcRoom(d), now)
          if (pick < 0) break
          collect(pick, now)
          // bound the work of one call; the next pass carries on
          if (++copies >= 64) break
        }
        n++
      }
      return n
    } finally {
      reclaiming[d] = 0
    }
  }

  /* ---- public ------------------------------------------------------------------ */
  function write(req: number, d: number, label: number, pages: number, now: number, session = req): number {
    const key = spec.place === 'label' ? label : spec.place === 'session' || tail ? session : 0
    reqKey.set(req, key)
    reqSession.set(req, session)
    // a session that has not written since it released its tail may fill a released one
    const adopt = tail && !active.has(session)
    if (tail) active.add(session)
    let left = program(req, d, key, pages, now, false, adopt)
    if (left > 0) {
      const alt = mostFree(d)
      // a write that spills into another domain fills a released tail there before opening a block
      if (alt >= 0) left = program(req, alt, key, left, now, false, tail)
    }
    stats.refusedPages += left
    return left
  }

  const touchedMark = new Uint8Array(N)

  function invalidate(reqs: readonly number[], now: number): void {
    const touched: number[] = []
    for (const req of reqs) {
      let r = reqHead.get(req) ?? -1
      const who = reqSession.get(req) ?? req
      while (r >= 0) {
        const n = nextR[r]
        const sb = runSb[r]
        if (owner) {
          // its pages are wherever this session's id stands in the block
          const end = sb * PAGES_PER_SB + written[sb]
          for (let i = sb * PAGES_PER_SB; i < end; i++) if (owner[i] === who) owner[i] = -1
        }
        valid[sb] -= runPages[r]
        stats.validPages -= runPages[r]
        if (!touchedMark[sb]) {
          touchedMark[sb] = 1
          touched.push(sb)
        }
        mark(sb)
        unlink(r)
        r = n
      }
      reqKey.delete(req)
      reqSession.delete(req)
    }
    for (const sb of touched) touchedMark[sb] = 0
    if (delayed) return
    // Immediate reclaim. Erase what is empty now, then copy out the rest,
    // open blocks first so no copy lands in a block about to be collected.
    const partial: number[] = []
    for (const sb of touched) {
      if (valid[sb] > 0) partial.push(sb)
      else {
        if (state[sb] === SbState.Open) closeSb(sb, now)
        eraseSb(sb)
      }
    }
    partial.sort((a, b) => (state[a] === SbState.Open ? 0 : 1) - (state[b] === SbState.Open ? 0 : 1))
    for (const sb of partial) {
      if (state[sb] === SbState.Free || state[sb] === SbState.Weights) continue
      if (valid[sb] <= copyRoom(Math.floor(sb / BLOCKS))) collect(sb, now)
      // else: no room to copy into yet; the block stays and is reclaimed when it empties
    }
  }

  function release(session: number): void {
    if (!tail) return
    active.delete(session)
    const list = sessionOpen.get(session)
    if (!list) return
    for (const sb of list) {
      // filled, collected or already handed on since it was opened
      if (state[sb] !== SbState.Open || openKey[sb] !== session) continue
      const d = Math.floor(sb / BLOCKS)
      open[d].delete(session)
      openKey[sb] = releasedKey(sb)
      open[d].set(openKey[sb], sb)
      released[d].push(sb)
      mark(sb)
    }
    sessionOpen.delete(session)
  }

  const swapSrc: number[] = []
  const swapTgt: number[] = []
  /**
   * Swap weight blocks of domain `d` with more erased resting blocks (free,
   * entirely invalid, or closed and at most 5 % valid): the least erased
   * weight block with the most erased target, ranked by the erase count the
   * target will have once it holds weights. A pair swaps only if the target
   * ends up more than `gap` erases ahead of the source; at most `max` swaps.
   */
  function swapWeights(d: number, now: number, max: number, gap: number): number {
    const after = (sb: number) => erase[sb] + (state[sb] === SbState.Free ? 0 : 1)
    swapSrc.length = 0
    swapTgt.length = 0
    for (let b = 0; b < BLOCKS; b++) {
      const sb = d * BLOCKS + b
      if (state[sb] === SbState.Weights) swapSrc.push(sb)
      else if (state[sb] === SbState.Free || (state[sb] === SbState.Closed && valid[sb] <= ROTATE_TARGET_MAX_VALID)) swapTgt.push(sb)
    }
    swapSrc.sort((a, b) => erase[a] - erase[b] || a - b)
    swapTgt.sort((a, b) => after(b) - after(a) || a - b)
    const n = Math.min(max, swapSrc.length, swapTgt.length)
    let swaps = 0
    for (let i = 0; i < n; i++) {
      const from = swapSrc[i]
      const to = swapTgt[i]
      if (after(to) - erase[from] <= gap) break
      if (state[to] === SbState.Closed) {
        if (valid[to] > gcRoom(d)) continue
        if (valid[to] > 0) collect(to, now)
        else eraseSb(to)
      }
      // an earlier copy may have opened this block in the meantime
      if (state[to] !== SbState.Free) continue
      removeFree(to)
      state[to] = SbState.Weights
      written[to] = PAGES_PER_SB
      valid[to] = PAGES_PER_SB
      mark(to)
      // the source goes back to the KV cache, erased before its first write
      written[from] = 0
      valid[from] = 0
      erase[from]++
      if (erase[from] > stats.maxErase) stats.maxErase = erase[from]
      stats.erases++
      domErase[d]++
      state[from] = SbState.Free
      putFree(from)
      mark(from)
      stats.rotated++
      domRotate[d]++
      swaps++
    }
    return swaps
  }

  /**
   * TAMER T3, one round: four weight blocks per domain, swapped only if the
   * target still ends up more erased than the source after the erase that
   * returns the source to the KV cache (a gap of more than one).
   */
  function rotate(now: number): number {
    if (!spec.rotate) return 0
    let swaps = 0
    for (let d = 0; d < domains; d++) swaps += swapWeights(d, now, ROTATE_BLOCKS, 1)
    return swaps
  }

  /**
   * Static wear leveling, one check: cold data (here the weights) moves onto
   * a worn block once that block is STATIC_WL_GAP erases ahead, as in the
   * threshold-triggered schemes of the SSD literature.
   */
  function levelStatic(now: number): number {
    if (!spec.staticWl) return 0
    let swaps = 0
    for (let d = 0; d < domains; d++) swaps += swapWeights(d, now, ROTATE_BLOCKS, STATIC_WL_GAP)
    return swaps
  }

  function reclaim(now: number): number {
    if (!delayed) return 0
    let n = 0
    for (let d = 0; d < domains; d++) n += reclaimDomain(d, now, false)
    return n
  }

  function pagesOf(req: number): number {
    let s = 0
    for (let r = reqHead.get(req) ?? -1; r >= 0; r = nextR[r]) s += runPages[r]
    return s
  }

  function check(): void {
    let v = 0
    let w = 0
    let free = 0
    for (let sb = 0; sb < N; sb++) {
      if (state[sb] === SbState.Weights) continue
      if (valid[sb] > written[sb]) throw new Error(`sb ${sb}: valid ${valid[sb]} > written ${written[sb]}`)
      if (written[sb] > PAGES_PER_SB) throw new Error(`sb ${sb}: overfull`)
      let s = 0
      for (let r = sbHead[sb]; r >= 0; r = nextB[r]) s += runPages[r]
      if (s !== valid[sb]) throw new Error(`sb ${sb}: runs ${s} != valid ${valid[sb]}`)
      if (state[sb] === SbState.Free) {
        free++
        if (written[sb] !== 0) throw new Error(`sb ${sb}: free but written`)
      }
      if (state[sb] === SbState.Open && open[Math.floor(sb / BLOCKS)].get(openKey[sb]) !== sb) throw new Error(`sb ${sb}: open but not filed`)
      v += valid[sb]
      w += written[sb]
    }
    let queued = 0
    for (let d = 0; d < domains; d++) {
      queued += freeLen[d]
      const base = d * BLOCKS
      for (let i = 0; i < freeLen[d]; i++) {
        const b = freeQ[base + ((freeHead[d] + i) % BLOCKS)]
        if (state[base + b] !== SbState.Free) throw new Error(`domain ${d}: block ${b} queued but not free`)
      }
      for (const sb of open[d].values()) if (state[sb] !== SbState.Open) throw new Error(`sb ${sb}: filed open but not open`)
    }
    if (queued !== free) throw new Error(`free queue ${queued} != free blocks ${free}`)
    for (let d = 0; d < domains; d++) {
      let wRows = 0
      for (let b = 0; b < BLOCKS; b++) if (state[d * BLOCKS + b] === SbState.Weights) wRows++
      if (wRows !== weightRows) throw new Error(`domain ${d}: ${wRows} weight blocks, not ${weightRows}`)
    }
    if (owner) {
      for (let sb = 0; sb < N; sb++) {
        if (state[sb] === SbState.Weights) continue
        let owned = 0
        for (let i = sb * PAGES_PER_SB; i < (sb + 1) * PAGES_PER_SB; i++) {
          if (owner[i] < 0) continue
          owned++
          if (i - sb * PAGES_PER_SB >= written[sb]) throw new Error(`sb ${sb}: an unwritten page has an owner`)
        }
        if (owned !== valid[sb]) throw new Error(`sb ${sb}: ${owned} owned pages != valid ${valid[sb]}`)
      }
    }
    if (v !== stats.validPages) throw new Error(`validPages ${stats.validPages} != ${v}`)
    if (w !== stats.writtenPages) throw new Error(`writtenPages ${stats.writtenPages} != ${w}`)
  }

  return {
    policy,
    spec,
    width,
    domains,
    stripeBytes,
    superblocks: N,
    weightRows,
    kvSuperblocks,
    kvPages,
    state,
    written,
    valid,
    erase,
    stats,
    domProgram,
    domErase,
    domGc,
    dirty,
    get dirtyCount() {
      return dirtyCount
    },
    freeCount: (d) => freeLen[d],
    pagesPerSuperblock: PAGES_PER_SB,
    openTailPages() {
      let n = 0
      for (const m of open) for (const sb of m.values()) n += PAGES_PER_SB - written[sb]
      return n
    },
    write,
    invalidate,
    reclaim,
    release,
    rotate,
    levelStatic,
    domRotate,
    pageOwners(sb) {
      if (!owner || state[sb] === SbState.Weights) return null
      return owner.subarray(sb * PAGES_PER_SB, (sb + 1) * PAGES_PER_SB)
    },
    openInfo(sb) {
      if (state[sb] !== SbState.Open) return null
      const key = openKey[sb]
      if (key === GC_KEY) return { kind: 'gc', key }
      if (key <= -2) return { kind: 'released', key }
      if (spec.place === 'label') return { kind: 'label', key }
      if (spec.place === 'session' || tail) return { kind: 'session', key }
      return { kind: 'log', key }
    },
    pagesOf,
    runsOf(req, fn) {
      for (let r = reqHead.get(req) ?? -1; r >= 0; r = nextR[r]) fn(runSb[r], runPages[r])
    },
    clearDirty() {
      for (let i = 0; i < dirtyCount; i++) isDirty[dirty[i]] = 0
      dirtyCount = 0
    },
    check,
  }
}
