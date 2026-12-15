import { describe, expect, it } from 'vitest'
import { HISTORY_CAP, HISTORY_FIRST_INTERVAL, SERIES, createHistory } from '../src/sim/history'
import type { Sample } from '../src/sim/history'
import { createSim, suggestedLoad } from '../src/sim/sim'
import { PAGES_PER_BLOCK, SbState, createStore } from '../src/sim/store'
import { MAX_SKIP_HOURS, shareUrl, writeScenario } from '../src/ui/share'

const sampleOf = (v: number): Sample => Object.fromEntries(SERIES.map((k) => [k, v])) as Sample

describe('metric history', () => {
  it('samples on an even grid and halves its resolution when full, keeping t = 0', () => {
    const h = createHistory()
    for (let now = 0; now <= 100_000; now += 1.7) h.record(now, () => sampleOf(now))
    expect(h.n).toBeGreaterThan(HISTORY_CAP / 2)
    expect(h.n).toBeLessThanOrEqual(HISTORY_CAP)
    expect(h.time(0)).toBe(0)
    for (let i = 1; i < h.n; i++) expect(h.time(i) - h.time(i - 1)).toBeCloseTo(h.interval, 9)
    // a power-of-two multiple of the first interval
    expect(Math.log2(h.interval / HISTORY_FIRST_INTERVAL) % 1).toBe(0)
    // each sample is the value at the first step at or after its grid time
    for (let i = 0; i < h.n; i++) {
      expect(h.value('waf', i)).toBeGreaterThanOrEqual(h.time(i))
      expect(h.value('waf', i) - h.time(i)).toBeLessThan(1.7 + 1e-9)
    }
  })

  it('is recorded by the simulator however the run is stepped', () => {
    const a = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'hbflex', load: 0.5 })
    a.run(2 * 3600)
    const h = a.history
    expect(h.time(h.n - 1)).toBeLessThanOrEqual(a.now)
    expect(a.now - h.time(h.n - 1)).toBeLessThan(h.interval + 2)
    expect(h.value('waf', h.n - 1)).toBeCloseTo(a.waf(), 1)
    const c = a.capacity()
    const last = h.n - 1
    expect(h.value('validShare', last) + h.value('reclaimableShare', last) + h.value('openShare', last) + h.value('freeShare', last)).toBeCloseTo(1, 6)
    expect(c.valid).toBeGreaterThan(0)
  })
})

describe('comparison', () => {
  it('feeds two policies the same requests: identical until the cache first fills', () => {
    const load = suggestedLoad('qwen3-235b', 'toC')
    const a = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'hbflex', load })
    const b = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'arrival', load })
    a.run(1800)
    b.run(1800)
    expect(b.logicalBytes()).toBe(a.logicalBytes())
    expect(b.metrics.completedPerSec).toBe(a.metrics.completedPerSec)
  })

  it('a compared run catches up in budgeted slices and lands on the same time', () => {
    const b = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'arrival', load: 0.5 })
    for (let i = 0; i < 1000 && b.now < 600; i++) b.catchUp(600, 5)
    expect(b.now).toBeGreaterThanOrEqual(600)
    expect(b.now).toBeLessThan(603)
  })
})

describe('following a session', () => {
  for (const policy of ['hbflex', 'arrival', 'flashaccel'] as const) {
    it(`reports exactly the pages and blocks the store holds for it (${policy})`, () => {
      const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy, load: suggestedLoad('qwen3-235b', 'toC') })
      sim.run(3 * 3600)
      const id = sim.follow()
      expect(id).not.toBeNull()
      for (let k = 0; k < 20; k++) {
        const f = sim.followInfo()!
        expect(f.id).toBe(id)
        const sum = f.blocks.reduce((a, b) => a + b.mine, 0)
        expect(sum).toBe(f.kvPages)
        for (const b of f.blocks) {
          expect(b.mine).toBeGreaterThan(0)
          expect(b.mine).toBeLessThanOrEqual(b.valid)
          expect(b.valid).toBeLessThanOrEqual(b.written)
          expect([SbState.Open, SbState.Closed]).toContain(b.state)
          // per-session blocks hold nobody else's valid pages
          if (policy === 'flashaccel') expect(b.mine).toBe(b.valid)
          // the session's domain owns every block of it, unless a full domain spilled it elsewhere
        }
        if (f.status === 'evicted') expect(f.kvPages).toBe(0)
        if (f.status === 'running') expect(f.phase).not.toBeNull()
        if (f.status === 'idle') expect(f.nextAt).toBeGreaterThan(sim.now)
        expect(f.turn).toBeLessThanOrEqual(f.turns)
        sim.run(120)
      }
      sim.store.check()
    })
  }

  it('picks a different session each time it is asked for another', () => {
    const sim = createSim({ model: 'deepseek-v3', workload: 'coding', policy: 'hbflex', load: 0.5 })
    sim.run(3600)
    const seen = new Set<number>()
    for (let i = 0; i < 5; i++) seen.add(sim.follow()!)
    expect(seen.size).toBe(5)
    sim.unfollow()
    expect(sim.followInfo()).toBeNull()
  })
})

describe('share link', () => {
  const scenario = { model: 'hunyuan3', workload: 'coding', policy: 'greedy', width: 4, loadScale: 0.75, memory: 'hbm1', hbmRole: 'writeback', evict: 'reuse' } as const

  it('carries the scenario, comparison, view and time, in whole minutes', () => {
    const u = new URL(
      shareUrl('https://example.org/hbf-city/?tour=3&x=1#a', {
        lang: 'zh',
        theme: 'day',
        scenario,
        compare: 'arrival',
        blocks: 'wear',
        speed: 3600,
        now: 5 * 3600 + 17 * 60 + 41,
        selected: 'stack.2.die.7',
        block: 137,
        plane: 5,
      }),
    )
    const p = u.searchParams
    expect(u.pathname).toBe('/hbf-city/')
    expect(u.hash).toBe('')
    expect(p.get('tour')).toBeNull()
    expect(Object.fromEntries(p)).toEqual({
      lang: 'zh',
      theme: 'day',
      model: 'hunyuan3',
      workload: 'coding',
      policy: 'greedy',
      width: '4',
      memory: 'hbm1',
      hbm: 'writeback',
      evict: 'reuse',
      load: '0.75',
      compare: 'arrival',
      speed: '3600',
      blocks: 'wear',
      skip: String(Math.round(((5 * 60 + 17) / 60) * 1000) / 1000),
      select: 'stack.2.die.7',
      block: '137',
      plane: '5',
    })
  })

  it('caps the replay and leaves defaults out', () => {
    const p = new URL(shareUrl('https://example.org/', { lang: 'en', theme: 'night', scenario: { ...scenario, loadScale: 1, memory: 'hbf' }, compare: null, blocks: 'state', speed: 600, now: 500 * 3600, selected: null, block: null, plane: null })).searchParams
    expect(p.get('skip')).toBe(String(MAX_SKIP_HOURS))
    expect(p.has('load')).toBe(false)
    expect(p.has('compare')).toBe(false)
    expect(p.has('blocks')).toBe(false)
    expect(p.has('memory')).toBe(false)
    expect(p.has('hbm')).toBe(false)
    const q = new URLSearchParams('compare=hbflex&load=0.5&lang=en')
    writeScenario(q, { ...scenario, loadScale: 1, memory: 'hbf' }, null)
    expect(q.has('compare')).toBe(false)
    expect(q.has('load')).toBe(false)
    expect(q.get('lang')).toBe('en')
  })
})

describe('hybrid package: one HBM stack and five HBF stacks', () => {
  const base = { model: 'qwen3-235b', workload: 'toC', policy: 'hbflex', memory: 'hbm1' } as const
  const load = suggestedLoad('qwen3-235b', 'toC', 1, 1024, 'hbm1')

  it('lays KV over the five HBF stacks only', () => {
    const sim = createSim({ ...base, hbmRole: 'scratch', load })
    expect(sim.store.domains).toBe(5 * 16)
    expect(sim.hbm().budget).toBe(0)
    sim.run(3600)
    expect(sim.hbm().used).toBe(0)
    sim.store.check()
  })

  for (const hbmRole of ['decode', 'writeback'] as const) {
    it(`keeps HBM within its KV budget and every KV byte accounted for (${hbmRole})`, () => {
      const sim = createSim({ ...base, hbmRole, load })
      // before the cache first fills nothing is evicted: flash + HBM + SRAM hold every byte produced
      sim.run(1800)
      const h = sim.hbm()
      expect(h.used).toBeGreaterThan(0)
      expect(h.used).toBeLessThanOrEqual(h.budget + sim.store.pageBytes * 64)
      const flash = sim.store.stats.hostPages * sim.store.pageBytes
      const held = flash + h.used + sim.metrics.sramBytes
      expect(held).toBeGreaterThanOrEqual(sim.logicalBytes() * 0.999)
      // padding is at most a stripe per request
      expect(held / sim.logicalBytes()).toBeLessThan(1.02)
      sim.run(6 * 3600)
      expect(sim.hbm().used).toBeLessThanOrEqual(sim.hbm().budget + sim.store.pageBytes * 64)
      expect(sim.metrics.dropped).toBe(0)
      sim.store.check()
    })
  }

  it('write-back fills whole blocks: with blocks per session, flushed blocks are written to the end', () => {
    const sim = createSim({ ...base, policy: 'flashaccel', hbmRole: 'writeback', load: load * 0.3 })
    sim.run(1200)
    const st = sim.store
    let full = 0
    let closed = 0
    for (let sb = 0; sb < st.blocks; sb++) {
      if (st.state[sb] !== SbState.Closed) continue
      closed++
      if (st.written[sb] === st.pagesPerBlock) full++
    }
    expect(closed).toBeGreaterThan(0)
    expect(full / closed).toBeGreaterThan(0.95)
  })
})

describe('TAMER (arXiv 2611.40457)', () => {
  /** owner session of every page of a block, -1 where none */
  const ownersOf = (st: ReturnType<typeof createStore>, sb: number): Int32Array => {
    const o = new Int32Array(PAGES_PER_BLOCK).fill(-1)
    st.blockRuns(sb, (start, pages, session) => o.fill(session, start, start + pages))
    return o
  }

  it('releases a tail block for the next request and never mixes sessions in a full block', () => {
    const st = createStore('tamer-pack', 100e9, 1, 6)
    // session 1 writes 700 pages: one full block and a tail of 188
    expect(st.write(1, 0, 0, 700, 0, 1)).toBe(0)
    st.release(1)
    // session 2 has no tail: it fills session 1's released tail first, then a fresh block
    expect(st.write(2, 0, 0, 400, 1, 2)).toBe(0)
    let shared = -1
    let full = 0
    for (let sb = 0; sb < st.blocksPerDomain; sb++) {
      if (st.state[sb] === SbState.Weights || st.written[sb] === 0) continue
      const owners = new Set([...ownersOf(st, sb).subarray(0, st.written[sb])])
      if (owners.size === 2) shared = sb
      // a block one session filled from end to end holds nobody else
      else if (st.written[sb] === PAGES_PER_BLOCK) full++
    }
    expect(full).toBe(1)
    expect(shared).toBeGreaterThanOrEqual(0)
    const o = ownersOf(st, shared)
    // the tail: 188 pages of session 1, then session 2's pages after them
    expect(o[0]).toBe(1)
    expect(o[187]).toBe(1)
    expect(o[188]).toBe(2)
    // while session 2 is in flight its later blocks are fresh, not released tails
    st.release(2)
    st.invalidate([1], 2)
    // eviction only marks pages invalid under TAMER
    expect(st.stats.erases).toBe(0)
    expect(ownersOf(st, shared)[0]).toBe(-1)
    expect(ownersOf(st, shared)[188]).toBe(2)
    st.check()
  })

  it('takes the least erased free block and leaves the most erased resting', () => {
    const run = (policy: 'tamer-pack' | 'tamer-wear') => {
      const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy, width: 4, load: suggestedLoad('qwen3-235b', 'toC', 4) })
      sim.run(12 * 3600)
      sim.store.check()
      const st = sim.store
      let n = 0
      let sum = 0
      let max = 0
      for (let sb = 0; sb < st.blocks; sb++) {
        if (st.state[sb] === SbState.Weights) continue
        n++
        sum += st.erase[sb]
        max = Math.max(max, st.erase[sb])
      }
      expect(sim.metrics.dropped).toBe(0)
      return { spread: max / (sum / n), waf: sim.waf() }
    }
    const pack = run('tamer-pack')
    const wear = run('tamer-wear')
    // the same writes, spread more evenly
    expect(wear.waf).toBeCloseTo(pack.waf, 1)
    // TAMER's packing: next to no copies, as the paper reports (at most 1.01)
    expect(pack.waf).toBeLessThan(1.01)
    expect(wear.spread).toBeLessThan(pack.spread)
  }, 240_000)

  it('rotates four weight blocks per domain a day onto more erased blocks, and keeps every count', () => {
    const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'tamer', width: 4, load: suggestedLoad('qwen3-235b', 'toC', 4) })
    sim.run(23 * 3600)
    const st = sim.store
    expect(st.stats.rotated).toBe(0)
    for (let sb = 0; sb < st.blocks; sb++) if (st.state[sb] === SbState.Weights) expect(st.erase[sb]).toBe(0)
    sim.run(2 * 3600)
    expect(st.stats.rotated).toBeGreaterThan(0)
    // at most four blocks on each plane
    expect(st.stats.rotated).toBeLessThanOrEqual(st.domains * st.planes * 4)
    // weights now sit on blocks that have been erased, and each domain still holds the same number of weight blocks
    let moved = 0
    for (let sb = 0; sb < st.blocks; sb++) if (st.state[sb] === SbState.Weights && st.erase[sb] > 0) moved++
    expect(moved).toBe(st.stats.rotated)
    st.check()
    sim.run(3600)
    st.check()
    expect(sim.metrics.dropped).toBe(0)
  }, 240_000)
})

describe('page map', () => {
  for (const policy of ['arrival', 'hbflex', 'greedy', 'flashaccel', 'tamer'] as const) {
    it(`agrees with the block counts through eviction and garbage collection (${policy})`, () => {
      const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy, width: 4, load: suggestedLoad('qwen3-235b', 'toC', 4) })
      // long enough for the cache to fill and start turning over
      sim.run(3 * 3600)
      expect(sim.store.stats.erases).toBeGreaterThan(0)
      // check() compares every block's extents with its valid count, and that they do not overlap
      sim.store.check()
      // a followed session's pages in the map are the pages the store counts for it
      const id = sim.follow()!
      const f = sim.followInfo()!
      for (const b of f.blocks.slice(0, 200)) {
        let mine = 0
        sim.store.blockRuns(b.sb, (_start, pages, session) => {
          if (session === id) mine += pages
        })
        expect(mine).toBe(b.mine)
      }
    }, 120_000)
  }
})

describe('conventional SSD policies', () => {
  const run = (policy: 'greedy' | 'costbenefit' | 'fifo' | 'dchoices' | 'swl', hours: number) => {
    const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy, width: 4, load: suggestedLoad('qwen3-235b', 'toC', 4) })
    sim.run(hours * 3600)
    sim.store.check()
    expect(sim.metrics.dropped).toBe(0)
    const st = sim.store
    let n = 0
    let sum = 0
    let max = 0
    for (let sb = 0; sb < st.blocks; sb++) {
      if (st.state[sb] === SbState.Weights && st.erase[sb] === 0) continue
      n++
      sum += st.erase[sb]
      max = Math.max(max, st.erase[sb])
    }
    return { waf: sim.waf(), spread: max / (sum / n), rotated: st.stats.rotated, gc: st.stats.gcPages }
  }

  it('every GC victim rule keeps the log turning over, greedy copying least', () => {
    const greedy = run('greedy', 3)
    for (const p of ['costbenefit', 'fifo', 'dchoices'] as const) {
      const r = run(p, 3)
      expect(r.gc, p).toBeGreaterThan(0)
      expect(r.waf, p).toBeLessThan(2)
      // no rule copies less than always taking the least valid block, give or take the luck of the draw
      expect(r.waf, p).toBeGreaterThan(greedy.waf * 0.97)
    }
  }, 240_000)

  it('static wear leveling moves weights onto a plane\'s worn blocks once they are 16 erases ahead', () => {
    // one stack as one domain; write and evict sessions until blocks have been erased some twenty times
    const st = createStore('swl', 100e9, 16, 1)
    let id = 0
    let t = 0
    const live: number[] = []
    const fill = (until: number) => {
      while (st.stats.maxErase < until) {
        st.write(id, 0, 0, 40000, ++t, id)
        live.push(id++)
        if (st.stats.validPages > 0.8 * st.kvPages) st.invalidate([live.shift()!], t)
        st.reclaim(t)
      }
    }
    fill(10)
    // no block is 16 erases ahead of the weights yet
    expect(st.levelStatic(t)).toBe(0)
    expect(st.stats.rotated).toBe(0)
    fill(24)
    const swaps = st.levelStatic(t)
    expect(swaps).toBeGreaterThan(0)
    expect(swaps).toBeLessThanOrEqual(st.planes * 4)
    expect(st.stats.rotated).toBe(swaps)
    // every moved weight block now sits on a block erased more than 16 times
    let moved = 0
    for (let sb = 0; sb < st.blocks; sb++) {
      if (st.state[sb] !== SbState.Weights || st.erase[sb] === 0) continue
      moved++
      expect(st.erase[sb]).toBeGreaterThan(16)
    }
    expect(moved).toBe(swaps)
    expect(st.weightsNeverErased).toBe(st.planes * st.weightRows - swaps)
    st.check()
    // the cache keeps working with weights in new places
    fill(26)
    st.check()
  }, 120_000)
})

describe('eviction policies', () => {
  for (const evict of ['lru', 'fifo', 'reuse'] as const) {
    it(`keeps valid KV under the high-water mark and counts reuse (${evict})`, () => {
      const sim = createSim({ model: 'qwen3-235b', workload: 'toC', policy: 'hbflex', width: 4, evict, load: suggestedLoad('qwen3-235b', 'toC', 4) })
      sim.run(4 * 3600)
      sim.store.check()
      expect(sim.capacity().valid).toBeLessThanOrEqual(0.91)
      expect(sim.store.stats.erases).toBeGreaterThan(0)
      const m = sim.metrics
      expect(m.followUps).toBeGreaterThan(1000)
      expect(m.followUpHits).toBeLessThanOrEqual(m.followUps)
      // a cache this large keeps nearly every conversation that comes back
      expect(m.followUpHits / m.followUps).toBeGreaterThan(evict === 'fifo' ? 0.5 : 0.9)
      expect(m.dropped).toBe(0)
    }, 120_000)
  }
})
