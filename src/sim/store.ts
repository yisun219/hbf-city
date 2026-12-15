import { HBF } from '../core/hbf-spec'

/* ============================================================================
 * KV STORE — where every KV page lives, on every block of the package.
 *
 * Unit. The store manages NAND blocks one by one, as HBFlex and TAMER do:
 * a block is one block number on one plane, 512 pages of 4 KiB (2 MiB), and
 * it is what gets erased. There are 6 x 16 x 32 x 512 = 1,572,864 of them.
 *
 * Interleaving. OCP §4.6 and §13 leave it to the host how widely to spread
 * data over its host channels (one die per channel here). A session's KV is
 * kept in a *domain* of `width` dies in one stack: width 1 keeps it on one
 * die, width 16 spreads it over the whole stack. A domain owns the
 * width x 32 planes of its dies, and a block is found within its domain as
 * plane x 512 + block number.
 *
 * Writing. A write appends to an open block until it is full, then takes
 * the next free block. Free blocks start out ordered so that consecutive
 * blocks lie on consecutive planes: a write longer than a block therefore
 * runs on several planes at once ("whole blocks, one from each plane in
 * turn", TAMER §III-B). The serving loop charges every byte against the
 * domain's bandwidth, all of its planes together; the store does not time
 * planes one by one.
 *
 * Weights are striped over every die and plane (OCP §13.3.1) and fill the
 * first block numbers of every plane. Only weight rotation and static wear
 * leveling ever move them; data refresh (OCP §11.5, typically every 24-48
 * hours and after a read-count limit) is not modelled.
 *
 * Policies. A policy is a few choices (PolicySpec):
 *   place    which open block a write goes to: one shared log per domain in
 *            arrival order; one per lifetime label (HBFlex §5.4); blocks of
 *            its own per session, so no block ever holds two sessions' KV
 *            (FlashAccel §6.1); or blocks of its own per session whose partly
 *            written tail block is handed on (TAMER §III-B)
 *   reclaim  immediate: evicting a session reclaims every block it touched
 *            at once, copying other sessions' valid pages out first.
 *            delayed: eviction only marks pages invalid, and a domain
 *            reclaims once 95 % of its KV blocks are written (HBFlex §5.4
 *            "GC at 95%"), until 10 % are free (this store's choice):
 *            entirely invalid blocks first, then a block copied out
 *   victim   which block is copied out (VictimPolicy)
 *   wearAware, rotate, staticWl   wear leveling (below)
 * The policies offered, and the papers they come from, are in POLICIES.
 *
 * GC copies keep their placement: under label placement they go to a block
 * of their own label, or the closest one open (HBFlex §5.4: "GC-relocated
 * pages retain these labels"). The shared log reclaimed immediately writes
 * them into the log; the delayed one, and TAMER, give them a relocation
 * block of their own.
 *
 * No page is ever dropped. GC copies need somewhere to go, so delayed
 * policies keep a reserve of free blocks per domain that host writes may not
 * take; a write that finds no room in its domain spills to the domain with
 * the most free blocks, and if none has room it is refused and stays in
 * base-die SRAM until eviction frees space.
 *
 * Wear. Unless a policy says otherwise, free blocks are taken in queue order
 * and nothing looks at erase counts: that is what wear looks like without
 * wear leveling, which OCP §11.4 recommends enabling in the base die or the
 * host.
 *
 * TAMER (arXiv 2611.40457) is a host-side wear-leveling scheme in three
 * steps, offered here as its own ablation:
 *   T1  session packing and garbage collection ('tail' placement, delayed
 *       reclaim). A session writes blocks of its own; once it has no request
 *       in flight it releases its partly written tail block, and the first
 *       write of the next request that has no tail takes the oldest released
 *       one. Reclaim takes entirely invalid blocks; only when none is left
 *       does it copy out a block at most half valid, into a relocation block.
 *   T2  wear-aware block selection: allocation follows a cursor that cycles
 *       through the planes and takes the least erased free block of the
 *       current plane; reclaim takes the least erased entirely invalid
 *       block, and copy victims are ranked by valid pages in steps of 5 % of
 *       a block, then by erase count.
 *   T3  rotation: every 24 hours each plane's four least erased weight
 *       blocks swap with its most erased resting blocks, when that evens
 *       wear out.
 * TAMER reclaims plane by plane; here the free pool, the reclaim thresholds
 * and the choice of what to reclaim are per domain (a die, at width 1), and a
 * copy may land on another plane of the domain.
 *
 * Runs. Every valid extent of a block is a run: a request, a first page and
 * a page count. A block's runs give its page map exactly, so any block can
 * be shown page by page.
 * ==========================================================================*/

export const DIES = HBF.stacksPerGpu * HBF.diesPerStack
/** Blocks per plane. */
export const BLOCKS = HBF.blocksPerPlane
/** Pages per block. */
export const PAGES_PER_BLOCK = HBF.pagesPerBlock
export const PAGE_BYTES = HBF.pageBytes
/** Bytes of one block number on a die's 32 planes: 32 x 2 MiB. */
export const DIE_ROW_BYTES = HBF.planesPerDie * PAGES_PER_BLOCK * PAGE_BYTES

export type InterleaveWidth = 1 | 4 | 16
export const WIDTHS: readonly InterleaveWidth[] = [1, 4, 16]

export enum SbState {
  Free = 0,
  Weights = 1,
  Open = 2,
  Closed = 3,
}

/** Which open block a host write goes to. */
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
 *                (entirely invalid blocks still go first)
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

/** Delayed reclaim thresholds, as fractions of a domain's KV blocks. */
export const RECLAIM_START_FREE = 0.05
export const RECLAIM_STOP_FREE = 0.1
/** Lifetime-label window for HBFlex packing, seconds. */
export const LABEL_WINDOW = 600
/**
 * Open blocks per domain under label placement. Sessions last up to an
 * hour, so about six 10-minute labels are live at once; a label beyond the
 * limit shares the open block with the closest label (HBFlex §5.4).
 */
export const MAX_OPEN = 8
/**
 * Free blocks per plane kept for GC copies under delayed reclaim; host
 * writes may not take them. A domain's reserve is this times its planes.
 */
export const GC_RESERVE = 2
/** A GC victim must be at least this stale: copying out a nearly full block frees almost nothing. */
export const VICTIM_MAX_VALID = Math.floor(PAGES_PER_BLOCK * 0.75)
/** TAMER copies out only blocks at most half valid (§III-B), ranked in steps of 5 % of a block (§III-C). */
export const TAMER_VICTIM_MAX_VALID = Math.floor(PAGES_PER_BLOCK * 0.5)
export const TAMER_VALID_STEP = Math.round(PAGES_PER_BLOCK * 0.05)
/** TAMER rotation (§III-D): every 24 hours, four weight blocks per plane, onto resting blocks at most 5 % valid. */
export const ROTATE_PERIOD_S = 24 * 3600
export const ROTATE_BLOCKS = 4
export const ROTATE_TARGET_MAX_VALID = Math.floor(PAGES_PER_BLOCK * 0.05)
/** d of the d-choices GC rule; Van Houdt shows d = 10 is close to greedy. */
export const D_CHOICES = 10
/**
 * Static wear leveling moves a weight block once a resting block of its
 * plane is this many erases ahead of it, and checks every STATIC_WL_PERIOD_S.
 * The published schemes leave the threshold to the product; these two are
 * this simulator's.
 */
export const STATIC_WL_GAP = 16
export const STATIC_WL_PERIOD_S = 600
/** Open-block key of GC copies; placement keys (labels, session ids) are never negative. */
const GC_KEY = -1

/** Planes of a domain: its dies' 32 planes each. */
export const planesPerDomain = (width: InterleaveWidth): number => width * HBF.planesPerDie
/** Blocks of a domain. */
export const blocksPerDomain = (width: InterleaveWidth): number => planesPerDomain(width) * BLOCKS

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

/**
 * The store's index of a block: its domain, then its plane within the domain
 * (the domain's dies in order, 32 planes each), then its block number.
 * `die` is the package-wide die, stack x 16 + die.
 */
export function blockId(width: InterleaveWidth, die: number, plane: number, block: number): number {
  const perStack = HBF.diesPerStack / width
  const stack = Math.floor(die / HBF.diesPerStack)
  const inStack = die % HBF.diesPerStack
  const domain = stack * perStack + (inStack % perStack)
  const j = Math.floor(inStack / perStack)
  return domain * blocksPerDomain(width) + (j * HBF.planesPerDie + plane) * BLOCKS + block
}

/** Where a block is: its package-wide die, its plane on that die and its block number. */
export function blockPlace(width: InterleaveWidth, id: number, out = { domain: 0, die: 0, plane: 0, block: 0 }): { domain: number; die: number; plane: number; block: number } {
  const per = blocksPerDomain(width)
  const domain = Math.floor(id / per)
  const local = id - domain * per
  const p = Math.floor(local / BLOCKS)
  out.domain = domain
  out.die = domainDieTable(width)[domain][Math.floor(p / HBF.planesPerDie)]
  out.plane = p % HBF.planesPerDie
  out.block = local % BLOCKS
  return out
}

export interface StoreStats {
  /** pages programmed for host KV writes (padding included) */
  hostPages: number
  /** pages programmed by garbage-collection copies */
  gcPages: number
  /** block erases */
  erases: number
  validPages: number
  writtenPages: number
  /** erase count of the most-erased block */
  maxErase: number
  /** pages a write asked for and could not place (they stay in SRAM) */
  refusedPages: number
  /** weight blocks moved by rotation or static wear leveling */
  rotated: number
  /** valid extents tracked right now */
  runs: number
}

export interface Store {
  readonly policy: PolicyId
  readonly spec: PolicySpec
  readonly width: InterleaveWidth
  readonly domains: number
  /** planes of a domain */
  readonly planes: number
  readonly blocksPerDomain: number
  readonly pageBytes: number
  readonly pagesPerBlock: number
  /** every block of the HBF stacks */
  readonly blocks: number
  /** block numbers at the start of every plane that hold weights when the model is loaded */
  readonly weightRows: number
  readonly kvBlocks: number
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
  /** weight blocks rewritten per domain since the last drain (rotation, static wear leveling) */
  readonly domRotate: Float64Array
  /** erases per domain since the start */
  readonly domEraseTotal: Float64Array
  /** blocks changed since the last drain */
  readonly dirty: Int32Array
  readonly dirtyCount: number
  /** number of blocks at each erase count, weights included */
  readonly eraseCounts: readonly number[]
  /** weight blocks that have never been erased */
  readonly weightsNeverErased: number
  freeCount(domain: number): number
  /** unwritten pages at the end of every open block: writable without an erase */
  openTailPages(): number
  /**
   * Append `pages` pages of request `req` in `domain`. `label` is its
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
  /** what an open block is open for: a label, a session, GC copies, anyone (a released tail) or the shared log; null if not open */
  openInfo(block: number): { kind: 'label' | 'session' | 'gc' | 'released' | 'log'; key: number } | null
  pagesOf(req: number): number
  /** call `fn` once per run of request `req`: its pages in a block */
  runsOf(req: number, fn: (block: number, pages: number) => void): void
  /** call `fn` once per valid extent of a block: its first page, its length and the session that owns it */
  blockRuns(block: number, fn: (start: number, pages: number, session: number) => void): void
  clearDirty(): void
  /** for tests: verify every internal invariant */
  check(): void
}

export function createStore(policy: PolicyId, weightBytes: number, width: InterleaveWidth = 4, hbfStacks: number = HBF.stacksPerGpu): Store {
  /** dies of the HBF stacks; a hybrid package has fewer, on the first sites */
  const dies = hbfStacks * HBF.diesPerStack
  const spec = POLICIES[policy]
  const delayed = spec.reclaim === 'delayed'
  const tail = spec.place === 'tail'
  const wearAware = spec.wearAware === true
  const rule: VictimPolicy = spec.victim ?? 'greedy'
  /** open-block key of a shared log's GC copies (see the header) */
  const gcKey = delayed ? GC_KEY : 0

  const domains = dies / width
  const P = planesPerDomain(width)
  const BD = P * BLOCKS
  const N = domains * BD
  const planesTotal = domains * P
  const state = new Uint8Array(N)
  const written = new Uint16Array(N)
  const valid = new Uint16Array(N)
  const erase = new Uint32Array(N)
  /** placement key an open block is filed under */
  const openKey = new Int32Array(N)

  const weightRows = Math.min(BLOCKS - 8, Math.ceil(weightBytes / (dies * DIE_ROW_BYTES)))
  const kvPerDomain = (BLOCKS - weightRows) * P
  const kvBlocks = domains * kvPerDomain
  const kvPages = kvBlocks * PAGES_PER_BLOCK
  const gcReserve = GC_RESERVE * P

  const stats: StoreStats = { hostPages: 0, gcPages: 0, erases: 0, validPages: 0, writtenPages: 0, maxErase: 0, refusedPages: 0, rotated: 0, runs: 0 }
  const domProgram = new Float64Array(domains)
  const domErase = new Float64Array(domains)
  const domGc = new Float64Array(domains)
  const domRotate = new Float64Array(domains)
  const domEraseTotal = new Float64Array(domains)
  const dirty = new Int32Array(N)
  const isDirty = new Uint8Array(N)
  let dirtyCount = 0
  const eraseCounts: number[] = [N]
  let weightsNeverErased = 0
  /** planes with an erase since static wear leveling last looked at them */
  const planeTouched = new Uint8Array(planesTotal)
  const open: Map<number, number>[] = Array.from({ length: domains }, () => new Map())

  const domainOf = (sb: number) => Math.floor(sb / BD)
  /** package-wide plane index of a block: BD is a multiple of BLOCKS */
  const planeOf = (sb: number) => Math.floor(sb / BLOCKS)

  function mark(sb: number): void {
    if (isDirty[sb]) return
    isDirty[sb] = 1
    dirty[dirtyCount++] = sb
  }

  /* ---- runs: (request, block, first page, pages), doubly linked both ways ---- */
  let cap = 1 << 16
  let runReq = new Int32Array(cap)
  let runSb = new Int32Array(cap)
  let runStart = new Uint16Array(cap)
  let runPages = new Uint16Array(cap)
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

  function grow(): void {
    const n = cap * 2
    const g32 = (a: Int32Array) => {
      const b = new Int32Array(n)
      b.set(a)
      return b
    }
    const g16 = (a: Uint16Array) => {
      const b = new Uint16Array(n)
      b.set(a)
      return b
    }
    runReq = g32(runReq)
    runSb = g32(runSb)
    runStart = g16(runStart)
    runPages = g16(runPages)
    nextR = g32(nextR)
    prevR = g32(prevR)
    nextB = g32(nextB)
    prevB = g32(prevB)
    cap = n
  }

  function newRun(req: number, sb: number, start: number, pages: number): void {
    let r: number
    if (freeRuns.length) r = freeRuns.pop()!
    else {
      if (used >= cap) grow()
      r = used++
    }
    runReq[r] = req
    runSb[r] = sb
    runStart[r] = start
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
    stats.runs++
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
    stats.runs--
  }

  /* ---- free blocks --------------------------------------------------------------
   * In queue order: one ring per domain, first filled so that consecutive
   * blocks lie on consecutive planes. Wear-aware: a min-heap of free blocks
   * per plane, by erase count, and a cursor per domain that cycles through
   * its planes (TAMER §III-C).
   */
  const freeLen = new Int32Array(domains)
  const freeQ = wearAware ? new Int32Array(0) : new Int32Array(N)
  const freeHead = new Int32Array(domains)
  const heap = wearAware ? new Int32Array(N) : new Int32Array(0)
  const heapLen = new Int32Array(wearAware ? planesTotal : 0)
  const cursor = new Int32Array(domains)
  const lessWorn = (a: number, b: number) => erase[a] < erase[b] || (erase[a] === erase[b] && a < b)

  function heapUp(base: number, i: number): void {
    const x = heap[base + i]
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!lessWorn(x, heap[base + p])) break
      heap[base + i] = heap[base + p]
      i = p
    }
    heap[base + i] = x
  }
  function heapDown(base: number, i: number, n: number): void {
    const x = heap[base + i]
    for (;;) {
      let c = 2 * i + 1
      if (c >= n) break
      if (c + 1 < n && lessWorn(heap[base + c + 1], heap[base + c])) c++
      if (!lessWorn(heap[base + c], x)) break
      heap[base + i] = heap[base + c]
      i = c
    }
    heap[base + i] = x
  }
  function heapPop(pl: number): number {
    const base = pl * BLOCKS
    const n = --heapLen[pl]
    const top = heap[base]
    if (n > 0) {
      heap[base] = heap[base + n]
      heapDown(base, 0, n)
    }
    return top
  }

  function takeFree(d: number): number {
    if (freeLen[d] === 0) return -1
    freeLen[d]--
    if (!wearAware) {
      const b = freeQ[d * BD + freeHead[d]]
      freeHead[d] = (freeHead[d] + 1) % BD
      return d * BD + b
    }
    // the least erased free block of the next plane that has one
    for (let i = 0; i < P; i++) {
      const p = (cursor[d] + i) % P
      const pl = d * P + p
      if (heapLen[pl] > 0) {
        cursor[d] = (p + 1) % P
        return heapPop(pl)
      }
    }
    throw new Error(`domain ${d}: free count ${freeLen[d] + 1} but no plane has a free block`)
  }

  function putFree(sb: number): void {
    const d = domainOf(sb)
    if (!wearAware) freeQ[d * BD + ((freeHead[d] + freeLen[d]) % BD)] = sb - d * BD
    else {
      const pl = planeOf(sb)
      const base = pl * BLOCKS
      heap[base + heapLen[pl]] = sb
      heapUp(base, heapLen[pl]++)
    }
    freeLen[d]++
  }

  /** Take a specific free block out of the pool (rotation). */
  function removeFree(sb: number): void {
    const d = domainOf(sb)
    if (wearAware) {
      const pl = planeOf(sb)
      const base = pl * BLOCKS
      for (let i = 0; i < heapLen[pl]; i++) {
        if (heap[base + i] !== sb) continue
        const n = --heapLen[pl]
        if (i < n) {
          heap[base + i] = heap[base + n]
          heapDown(base, i, n)
          heapUp(base, i)
        }
        freeLen[d]--
        return
      }
    } else {
      for (let i = 0; i < freeLen[d]; i++) {
        const at = d * BD + ((freeHead[d] + i) % BD)
        if (freeQ[at] !== sb - d * BD) continue
        // the head takes its place
        freeQ[at] = freeQ[d * BD + freeHead[d]]
        freeHead[d] = (freeHead[d] + 1) % BD
        freeLen[d]--
        return
      }
    }
    throw new Error(`block ${sb}: not in the free pool`)
  }

  // block number outermost, so consecutive free blocks lie on consecutive planes
  for (let d = 0; d < domains; d++) {
    for (let b = 0; b < BLOCKS; b++) {
      for (let p = 0; p < P; p++) {
        const sb = d * BD + p * BLOCKS + b
        if (b < weightRows) {
          state[sb] = SbState.Weights
          written[sb] = PAGES_PER_BLOCK
          valid[sb] = PAGES_PER_BLOCK
          weightsNeverErased++
        } else putFree(sb)
        mark(sb)
      }
    }
  }

  /* ---- tail placement (TAMER T1) -------------------------------------------- */
  /** released tail blocks per domain, oldest first */
  const released: number[][] = tail ? Array.from({ length: domains }, () => []) : []
  /** sessions that have written since they last released: they take fresh blocks, not released tails */
  const active = new Set<number>()
  /** open blocks of each active session (its home domain, and any it spilled to) */
  const sessionOpen = new Map<number, number[]>()
  /** map key of a released tail: unique per block, never a session id or the GC key */
  const releasedKey = (sb: number) => -(sb + 2)
  const isReleased = (sb: number) => tail && state[sb] === SbState.Open && openKey[sb] === releasedKey(sb)

  /* ---- what delayed reclaim chooses from -------------------------------------------
   * Entirely invalid blocks wait in a queue per domain (a heap by erase count
   * when the policy is wear-aware); its entries are checked when taken, and
   * a block that has since been erased or reopened is skipped. Closed blocks
   * that still hold valid pages sit in one list per valid-page count, so the
   * least valid is found at once. For the FIFO and cost-benefit rules the
   * lists a victim can come from are kept oldest first, so the oldest block
   * of each valid count is at its head. The random draw of d-choices needs
   * neither: it looks at the blocks it draws.
   */
  const useStale = delayed && rule !== 'dchoices'
  const useBuckets = delayed && rule !== 'dchoices'
  /** lists kept in closing order */
  const byAge = delayed && (rule === 'fifo' || rule === 'costBenefit')
  const stale: number[][] = Array.from({ length: useStale ? domains : 0 }, () => [])
  const staleHead = new Int32Array(domains)
  const NB = PAGES_PER_BLOCK + 1
  const bHead = new Int32Array(useBuckets ? domains * NB : 0).fill(-1)
  const bNext = new Int32Array(useBuckets ? N : 0)
  const bPrev = new Int32Array(useBuckets ? N : 0)
  /** the list a closed block is in (its valid-page count), or -1 */
  const inB = new Int16Array(useBuckets ? N : 0).fill(-1)
  const closedAt = new Float64Array(byAge ? N : 0)

  const isStale = (sb: number) => (state[sb] === SbState.Closed || isReleased(sb)) && valid[sb] === 0 && written[sb] > 0

  function stalePush(sb: number): void {
    if (!useStale) return
    const a = stale[domainOf(sb)]
    a.push(sb)
    if (!wearAware) return
    // sift up: least erased first
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!lessWorn(sb, a[p])) break
      a[i] = a[p]
      i = p
    }
    a[i] = sb
  }

  /** The next entirely invalid block of domain `d` (oldest, or least erased), or -1. */
  function stalePop(d: number): number {
    if (!useStale) return -1
    const a = stale[d]
    if (wearAware) {
      while (a.length) {
        const top = a[0]
        const last = a.pop()!
        const n = a.length
        if (n > 0) {
          let i = 0
          for (;;) {
            let c = 2 * i + 1
            if (c >= n) break
            if (c + 1 < n && lessWorn(a[c + 1], a[c])) c++
            if (!lessWorn(a[c], last)) break
            a[i] = a[c]
            i = c
          }
          a[i] = last
        }
        if (isStale(top)) return top
      }
      return -1
    }
    while (staleHead[d] < a.length) {
      const sb = a[staleHead[d]++]
      if (staleHead[d] > 4096 && staleHead[d] * 2 > a.length) {
        a.splice(0, staleHead[d])
        staleHead[d] = 0
      }
      if (isStale(sb)) return sb
    }
    a.length = 0
    staleHead[d] = 0
    return -1
  }

  function bucketAdd(sb: number): void {
    const h = domainOf(sb) * NB + valid[sb]
    inB[sb] = valid[sb]
    // lists a victim can come from stay oldest first; they are short
    let after = -1
    if (byAge && valid[sb] <= VICTIM_MAX_VALID) {
      for (let cur = bHead[h]; cur >= 0 && closedAt[cur] <= closedAt[sb]; cur = bNext[cur]) after = cur
    }
    if (after < 0) {
      bPrev[sb] = -1
      bNext[sb] = bHead[h]
      if (bHead[h] >= 0) bPrev[bHead[h]] = sb
      bHead[h] = sb
    } else {
      bPrev[sb] = after
      bNext[sb] = bNext[after]
      if (bNext[after] >= 0) bPrev[bNext[after]] = sb
      bNext[after] = sb
    }
  }
  function bucketDel(sb: number): void {
    const h = domainOf(sb) * NB + inB[sb]
    if (bPrev[sb] >= 0) bNext[bPrev[sb]] = bNext[sb]
    else bHead[h] = bNext[sb]
    if (bNext[sb] >= 0) bPrev[bNext[sb]] = bPrev[sb]
    inB[sb] = -1
  }

  /** A block's valid pages went down by `pages`: keep the reclaim structures in step. */
  function dropValid(sb: number, pages: number): void {
    valid[sb] -= pages
    stats.validPages -= pages
    if (!delayed) return
    if (state[sb] === SbState.Closed) {
      if (useBuckets) {
        if (inB[sb] >= 0) bucketDel(sb)
        if (valid[sb] > 0) bucketAdd(sb)
      }
      if (valid[sb] === 0) stalePush(sb)
    } else if (valid[sb] === 0 && written[sb] > 0 && isReleased(sb)) stalePush(sb)
  }

  function closeSb(sb: number, now: number): void {
    if (state[sb] !== SbState.Open) return
    const d = domainOf(sb)
    open[d].delete(openKey[sb])
    state[sb] = SbState.Closed
    if (delayed) {
      if (byAge) closedAt[sb] = now
      if (valid[sb] === 0) stalePush(sb)
      if (useBuckets && valid[sb] > 0) bucketAdd(sb)
    }
    mark(sb)
  }

  function countErase(sb: number): void {
    const e = erase[sb]
    eraseCounts[e]--
    eraseCounts[e + 1] = (eraseCounts[e + 1] ?? 0) + 1
    erase[sb] = e + 1
    if (e + 1 > stats.maxErase) stats.maxErase = e + 1
    stats.erases++
    const d = domainOf(sb)
    domErase[d]++
    domEraseTotal[d]++
    planeTouched[planeOf(sb)] = 1
  }

  function eraseSb(sb: number): void {
    let r = sbHead[sb]
    while (r >= 0) {
      const n = nextB[r]
      unlink(r)
      r = n
    }
    if (useBuckets && inB[sb] >= 0) bucketDel(sb)
    stats.writtenPages -= written[sb]
    stats.validPages -= valid[sb]
    written[sb] = 0
    valid[sb] = 0
    countErase(sb)
    state[sb] = SbState.Free
    putFree(sb)
    mark(sb)
  }

  function noteOpen(session: number, sb: number): void {
    const list = sessionOpen.get(session)
    if (list) list.push(sb)
    else sessionOpen.set(session, [sb])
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
        mark(sb)
        return sb
      }
    }
    const reserved = delayed && !gc && freeLen[d] <= gcReserve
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
      const take = Math.min(left, PAGES_PER_BLOCK - written[sb])
      // one run per extent: it grows only while the request keeps appending right behind itself
      const head = reqHead.get(req) ?? -1
      if (head >= 0 && runSb[head] === sb && runStart[head] + runPages[head] === written[sb]) runPages[head] += take
      else newRun(req, sb, written[sb], take)
      written[sb] += take
      valid[sb] += take
      stats.writtenPages += take
      stats.validPages += take
      if (gc) {
        stats.gcPages += take
        domGc[d] += take
      } else stats.hostPages += take
      domProgram[d] += take
      left -= take
      if (written[sb] >= PAGES_PER_BLOCK) closeSb(sb, now)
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
   * Pages a GC copy could land on in domain `d` right now: free blocks, and
   * the open tails copies may use (every open block under label placement,
   * whose copies share; the relocation block otherwise).
   */
  function gcRoom(d: number): number {
    let tails = 0
    if (spec.place === 'label') for (const sb of open[d].values()) tails += PAGES_PER_BLOCK - written[sb]
    else if (spec.place === 'shared' || tail) {
      const cur = open[d].get(gcKey)
      if (cur !== undefined) tails = PAGES_PER_BLOCK - written[cur]
    }
    return freeLen[d] * PAGES_PER_BLOCK + tails
  }

  /** Pages a copy out of domain `d` could land on: its own room, then the domain with the most free blocks. */
  function copyRoom(d: number): number {
    const alt = mostFree(d)
    return gcRoom(d) + (alt >= 0 ? gcRoom(alt) : 0)
  }

  const movedReq: number[] = []
  const movedPages: number[] = []
  /** Copy every valid page out of `sb` (same domain where possible), then erase it. */
  function collect(sb: number, now: number): void {
    const d = domainOf(sb)
    if (state[sb] === SbState.Open) closeSb(sb, now)
    if (useBuckets && inB[sb] >= 0) bucketDel(sb)
    // Detach every run first: no copy may land back in this block.
    const from = movedReq.length
    let r = sbHead[sb]
    while (r >= 0) {
      const n = nextB[r]
      movedReq.push(runReq[r])
      movedPages.push(runPages[r])
      valid[sb] -= runPages[r]
      stats.validPages -= runPages[r]
      unlink(r)
      r = n
    }
    for (let i = from; i < movedReq.length; i++) {
      // a copy keeps its request's label or session; a shared log's and TAMER's copies go to a relocation block
      const key = spec.place === 'shared' || tail ? gcKey : (reqKey.get(movedReq[i]) ?? 0)
      let left = program(movedReq[i], d, key, movedPages[i], now, true)
      if (left > 0) {
        const alt = mostFree(d)
        if (alt >= 0) left = program(movedReq[i], alt, key, left, now, true)
      }
      // callers check room first; this would be a modelling error, not a policy outcome
      if (left > 0) throw new Error(`GC copy of ${left} pages found no room`)
    }
    movedReq.length = from
    movedPages.length = from
    eraseSb(sb)
  }

  /** a small deterministic generator for the d-choices draw */
  let lcg = 0x2545f491
  function rand(n: number): number {
    lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0
    return Math.floor((lcg / 4294967296) * n)
  }

  /**
   * The closed block of domain `d` to copy out, if its pages fit in `room`;
   * -1 otherwise. Every rule skips blocks less than a quarter stale (half,
   * under TAMER): copying out a nearly full block frees almost nothing.
   *   greedy       the least valid; with wear-aware selection ties go to the
   *                least erased, and under TAMER valid pages count in steps
   *                of 5 % of a block
   *   costBenefit  the largest (1 - u) x age / (1 + u)
   *   fifo         the one closed longest ago
   *   dchoices     the least valid of D_CHOICES drawn at random
   */
  function pickVictim(d: number, room: number, now: number): number {
    const limit = Math.min(tail ? TAMER_VICTIM_MAX_VALID : VICTIM_MAX_VALID, room)
    if (rule === 'greedy') {
      const base = d * NB
      for (let v = 1; v <= limit; v++) {
        if (bHead[base + v] < 0) continue
        if (!wearAware) return bHead[base + v]
        // the same step of valid pages, the least erased
        const top = tail ? Math.min(limit, (Math.floor(v / TAMER_VALID_STEP) + 1) * TAMER_VALID_STEP - 1) : v
        let pick = -1
        for (let u = v; u <= top; u++) {
          for (let sb = bHead[base + u]; sb >= 0; sb = bNext[sb]) if (pick < 0 || lessWorn(sb, pick)) pick = sb
        }
        return pick
      }
      return -1
    }
    if (rule === 'dchoices') {
      // a few redraws when the sample holds nothing eligible
      for (let attempt = 0; attempt < 8; attempt++) {
        let pick = -1
        for (let i = 0; i < D_CHOICES; i++) {
          const sb = d * BD + rand(BD)
          if (state[sb] === SbState.Closed && valid[sb] <= limit && (pick < 0 || valid[sb] < valid[pick])) pick = sb
        }
        if (pick >= 0) return pick
      }
      return -1
    }
    // the oldest block of each valid-page count is at the head of its list
    const base = d * NB
    let pick = -1
    if (rule === 'fifo') {
      for (let v = 1; v <= limit; v++) {
        const sb = bHead[base + v]
        if (sb >= 0 && (pick < 0 || closedAt[sb] < closedAt[pick])) pick = sb
      }
      return pick
    }
    let best = 0
    for (let v = 1; v <= limit; v++) {
      const sb = bHead[base + v]
      if (sb < 0) continue
      const u = v / PAGES_PER_BLOCK
      const score = ((1 - u) * Math.max(1e-9, now - closedAt[sb])) / (1 + u)
      if (score > best) {
        best = score
        pick = sb
      }
    }
    return pick
  }

  function reclaimDomain(d: number, now: number, urgent: boolean): number {
    const startAt = Math.ceil(kvPerDomain * RECLAIM_START_FREE)
    // an urgent call (a write found no block) only needs room for that write;
    // the background pass refills to the full target
    const stopAt = urgent ? Math.min(gcReserve + 2 * P, Math.ceil(kvPerDomain * RECLAIM_STOP_FREE)) : Math.ceil(kvPerDomain * RECLAIM_STOP_FREE)
    if (reclaiming[d] || (!urgent && freeLen[d] >= startAt)) return 0
    reclaiming[d] = 1
    try {
      let n = 0
      let copies = 0
      while (freeLen[d] < stopAt) {
        // entirely invalid blocks first: nothing to copy. Oldest first, or
        // with wear-aware selection the least erased first, which leaves the
        // most erased ones resting once enough blocks are free. Under tail
        // placement that includes released tail blocks with no valid page
        // left: nobody is writing them. Only the random draw of d-choices
        // takes what it draws, stale or not.
        let pick = stalePop(d)
        if (pick >= 0) {
          if (state[pick] === SbState.Open) {
            open[d].delete(openKey[pick])
            state[pick] = SbState.Closed
          }
          eraseSb(pick)
        } else {
          // otherwise copy one out: that still frees space as long as some of
          // its pages are stale
          pick = pickVictim(d, gcRoom(d), now)
          if (pick < 0) break
          collect(pick, now)
          // bound the work of one call; the next pass carries on
          if (++copies >= 64 * P) break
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

  const touchedMark = new Uint8Array(delayed ? 0 : N)
  const touched: number[] = []
  const partial: number[] = []

  function invalidate(reqs: readonly number[], now: number): void {
    touched.length = 0
    for (const req of reqs) {
      let r = reqHead.get(req) ?? -1
      while (r >= 0) {
        const n = nextR[r]
        const sb = runSb[r]
        dropValid(sb, runPages[r])
        if (!delayed && !touchedMark[sb]) {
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
    if (delayed) return
    for (const sb of touched) touchedMark[sb] = 0
    // Immediate reclaim. Erase what is empty now, then copy out the rest,
    // open blocks first so no copy lands in a block about to be collected.
    partial.length = 0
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
      if (valid[sb] <= copyRoom(domainOf(sb))) collect(sb, now)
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
      const d = domainOf(sb)
      open[d].delete(session)
      openKey[sb] = releasedKey(sb)
      open[d].set(openKey[sb], sb)
      released[d].push(sb)
      if (valid[sb] === 0 && written[sb] > 0) stalePush(sb)
      mark(sb)
    }
    sessionOpen.delete(session)
  }

  const swapSrc: number[] = []
  const swapTgt: number[] = []
  /**
   * Swap weight blocks of one plane with its more erased resting blocks
   * (free, entirely invalid, or closed and at most 5 % valid): the least
   * erased weight block with the most erased target, ranked by the erase
   * count the target will have once it holds weights. A pair swaps only if
   * the target ends up more than `gap` erases ahead of the source; at most
   * `max` swaps.
   */
  function swapWeights(pl: number, now: number, max: number, gap: number): number {
    const d = Math.floor(pl / P)
    const first = pl * BLOCKS
    const after = (sb: number) => erase[sb] + (state[sb] === SbState.Free ? 0 : 1)
    swapSrc.length = 0
    swapTgt.length = 0
    for (let sb = first; sb < first + BLOCKS; sb++) {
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
      written[to] = PAGES_PER_BLOCK
      valid[to] = PAGES_PER_BLOCK
      mark(to)
      // the source goes back to the KV cache, erased before its first write
      if (erase[from] === 0) weightsNeverErased--
      written[from] = 0
      valid[from] = 0
      countErase(from)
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
   * TAMER T3, one round: four weight blocks per plane, swapped only if the
   * target still ends up more erased than the source after the erase that
   * returns the source to the KV cache (a gap of more than one).
   */
  function rotate(now: number): number {
    if (!spec.rotate) return 0
    let swaps = 0
    for (let pl = 0; pl < planesTotal; pl++) swaps += swapWeights(pl, now, ROTATE_BLOCKS, 1)
    return swaps
  }

  /**
   * Static wear leveling, one check: cold data (here the weights) moves onto
   * a worn block of its plane once that block is STATIC_WL_GAP erases ahead,
   * as in the threshold-triggered schemes of the SSD literature. Only planes
   * erased since the last check are looked at.
   */
  function levelStatic(now: number): number {
    if (!spec.staticWl) return 0
    let swaps = 0
    for (let pl = 0; pl < planesTotal; pl++) {
      if (!planeTouched[pl]) continue
      planeTouched[pl] = 0
      swaps += swapWeights(pl, now, ROTATE_BLOCKS, STATIC_WL_GAP)
    }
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

  const pageSeen = new Uint8Array(PAGES_PER_BLOCK)
  function check(): void {
    let v = 0
    let w = 0
    let free = 0
    let runs = 0
    let eraseSum = 0
    for (let sb = 0; sb < N; sb++) {
      eraseSum += erase[sb]
      if (state[sb] === SbState.Weights) continue
      if (valid[sb] > written[sb]) throw new Error(`block ${sb}: valid ${valid[sb]} > written ${written[sb]}`)
      if (written[sb] > PAGES_PER_BLOCK) throw new Error(`block ${sb}: overfull`)
      let s = 0
      // every eighth block: its extents lie within what was written and do not overlap
      const deep = sb % 8 === 0 && sbHead[sb] >= 0
      if (deep) pageSeen.fill(0)
      for (let r = sbHead[sb]; r >= 0; r = nextB[r]) {
        s += runPages[r]
        runs++
        if (runStart[r] + runPages[r] > written[sb]) throw new Error(`block ${sb}: an extent runs past what was written`)
        if (deep) {
          for (let i = runStart[r]; i < runStart[r] + runPages[r]; i++) {
            if (pageSeen[i]) throw new Error(`block ${sb}: page ${i} is in two extents`)
            pageSeen[i] = 1
          }
        }
      }
      if (s !== valid[sb]) throw new Error(`block ${sb}: runs ${s} != valid ${valid[sb]}`)
      if (state[sb] === SbState.Free) {
        free++
        if (written[sb] !== 0) throw new Error(`block ${sb}: free but written`)
      }
      if (state[sb] === SbState.Open && open[domainOf(sb)].get(openKey[sb]) !== sb) throw new Error(`block ${sb}: open but not filed`)
      if (useBuckets && (state[sb] === SbState.Closed && valid[sb] > 0 ? inB[sb] !== valid[sb] : inB[sb] !== -1)) {
        throw new Error(`block ${sb}: listed under ${inB[sb]} valid pages, has ${valid[sb]}`)
      }
      v += valid[sb]
      w += written[sb]
    }
    let queued = 0
    for (let d = 0; d < domains; d++) {
      queued += freeLen[d]
      if (!wearAware) {
        for (let i = 0; i < freeLen[d]; i++) {
          const b = freeQ[d * BD + ((freeHead[d] + i) % BD)]
          if (state[d * BD + b] !== SbState.Free) throw new Error(`domain ${d}: block ${b} queued but not free`)
        }
      }
      for (const sb of open[d].values()) if (state[sb] !== SbState.Open) throw new Error(`block ${sb}: filed open but not open`)
    }
    if (wearAware) {
      let heaped = 0
      for (let pl = 0; pl < planesTotal; pl++) {
        heaped += heapLen[pl]
        for (let i = 0; i < heapLen[pl]; i++) {
          const sb = heap[pl * BLOCKS + i]
          if (state[sb] !== SbState.Free || planeOf(sb) !== pl) throw new Error(`plane ${pl}: block ${sb} in the free heap but not free there`)
          if (i > 0 && lessWorn(sb, heap[pl * BLOCKS + ((i - 1) >> 1)])) throw new Error(`plane ${pl}: free heap out of order`)
        }
      }
      if (heaped !== free) throw new Error(`free heaps ${heaped} != free blocks ${free}`)
    }
    if (queued !== free) throw new Error(`free count ${queued} != free blocks ${free}`)
    for (let pl = 0; pl < planesTotal; pl++) {
      let wRows = 0
      for (let sb = pl * BLOCKS; sb < (pl + 1) * BLOCKS; sb++) if (state[sb] === SbState.Weights) wRows++
      if (wRows !== weightRows) throw new Error(`plane ${pl}: ${wRows} weight blocks, not ${weightRows}`)
    }
    let histBlocks = 0
    let histErases = 0
    for (let e = 0; e < eraseCounts.length; e++) {
      histBlocks += eraseCounts[e] ?? 0
      histErases += e * (eraseCounts[e] ?? 0)
    }
    if (histBlocks !== N || histErases !== eraseSum) throw new Error(`erase histogram ${histBlocks} blocks / ${histErases} erases != ${N} / ${eraseSum}`)
    if (eraseSum !== stats.erases) throw new Error(`erases ${stats.erases} != ${eraseSum}`)
    if (runs !== stats.runs) throw new Error(`runs ${stats.runs} != ${runs}`)
    if (v !== stats.validPages) throw new Error(`validPages ${stats.validPages} != ${v}`)
    if (w !== stats.writtenPages) throw new Error(`writtenPages ${stats.writtenPages} != ${w}`)
  }

  return {
    policy,
    spec,
    width,
    domains,
    planes: P,
    blocksPerDomain: BD,
    pageBytes: PAGE_BYTES,
    pagesPerBlock: PAGES_PER_BLOCK,
    blocks: N,
    weightRows,
    kvBlocks,
    kvPages,
    state,
    written,
    valid,
    erase,
    stats,
    domProgram,
    domErase,
    domGc,
    domRotate,
    domEraseTotal,
    dirty,
    get dirtyCount() {
      return dirtyCount
    },
    eraseCounts,
    get weightsNeverErased() {
      return weightsNeverErased
    },
    freeCount: (d) => freeLen[d],
    openTailPages() {
      let n = 0
      for (const m of open) for (const sb of m.values()) n += PAGES_PER_BLOCK - written[sb]
      return n
    },
    write,
    invalidate,
    reclaim,
    release,
    rotate,
    levelStatic,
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
    blockRuns(sb, fn) {
      for (let r = sbHead[sb]; r >= 0; r = nextB[r]) fn(runStart[r], runPages[r], reqSession.get(runReq[r]) ?? runReq[r])
    },
    clearDirty() {
      for (let i = 0; i < dirtyCount; i++) isDirty[dirty[i]] = 0
      dirtyCount = 0
    },
    check,
  }
}
