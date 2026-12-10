/* ============================================================================
 * HISTORY — the Live panel's metrics, sampled at even steps of simulated time.
 *
 * Samples are taken every `interval` simulated seconds, starting at 10 s.
 * When the buffer is full, every other sample is dropped and the interval
 * doubles, so a run of any length keeps between CAP / 2 and CAP evenly spaced
 * points from t = 0 to now. The series are what the tiles show at that
 * moment: the same averages, not raw per-iteration values.
 * ==========================================================================*/

/** Series kept for every run; units in SERIES_UNITS. */
export const SERIES = [
  'tpot',
  'ttft',
  'outputTokPerSec',
  'completedPerSec',
  'batch',
  'queue',
  'dropped',
  'readBps',
  'kvWriteBps',
  'gcBps',
  'eraseRowsPerSec',
  'validShare',
  'reclaimableShare',
  'openShare',
  'freeShare',
  'waf',
  'turnovers',
  'wearMean',
  'wearMax',
  'hbmKvBytes',
  'spillBps',
  'kvHitRatio',
] as const
export type SeriesKey = (typeof SERIES)[number]

/** Column units for the CSV header. */
export const SERIES_UNITS: Record<SeriesKey, string> = {
  tpot: 's',
  ttft: 's',
  outputTokPerSec: 'tok/s',
  completedPerSec: 'req/s',
  batch: 'requests',
  queue: 'requests',
  dropped: 'requests',
  readBps: 'B/s',
  kvWriteBps: 'B/s',
  gcBps: 'B/s',
  eraseRowsPerSec: 'block rows/s',
  validShare: 'fraction',
  reclaimableShare: 'fraction',
  openShare: 'fraction',
  freeShare: 'fraction',
  waf: 'x',
  turnovers: 'x',
  wearMean: 'erases',
  wearMax: 'erases',
  hbmKvBytes: 'B',
  spillBps: 'B/s',
  kvHitRatio: 'fraction',
}

export const HISTORY_CAP = 720
export const HISTORY_FIRST_INTERVAL = 10

export type Sample = Record<SeriesKey, number>

export interface History {
  /** samples held */
  readonly n: number
  /** simulated seconds between samples */
  readonly interval: number
  /** bumped on every change, so a view can skip redrawing */
  readonly version: number
  /** sample times, seconds */
  time(i: number): number
  value(key: SeriesKey, i: number): number
  /** record every sample due up to `now`; `read` is called once if any is due */
  record(now: number, read: () => Sample): void
}

export function createHistory(): History {
  let n = 0
  let interval = HISTORY_FIRST_INTERVAL
  let version = 0
  let next = 0
  const t = new Float64Array(HISTORY_CAP)
  const cols = Object.fromEntries(SERIES.map((k) => [k, new Float64Array(HISTORY_CAP)])) as Record<SeriesKey, Float64Array>

  function compact(): void {
    const keep = Math.ceil(n / 2)
    for (let i = 0; i < keep; i++) {
      t[i] = t[2 * i]
      for (const k of SERIES) cols[k][i] = cols[k][2 * i]
    }
    n = keep
    interval *= 2
    // the next sample lands on the coarser grid
    next = t[n - 1] + interval
  }

  return {
    get n() {
      return n
    },
    get interval() {
      return interval
    },
    get version() {
      return version
    },
    time: (i) => t[i],
    value: (key, i) => cols[key][i],
    record(now, read) {
      if (now < next) return
      const s = read()
      // a long jump (an idle stretch) repeats the current values on the grid
      while (next <= now) {
        if (n === HISTORY_CAP) compact()
        if (next > now) break
        t[n] = next
        for (const k of SERIES) cols[k][n] = s[k]
        n++
        next += interval
      }
      version++
    },
  }
}
