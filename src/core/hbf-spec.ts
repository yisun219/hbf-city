/* ============================================================================
 * HBF SPEC — every device number the city draws or prints, with its source.
 *
 * One rule: a number that appears in geometry, a label or the inspector comes
 * from this file, and this file says where it came from. Values the public
 * documents do not give are marked `estimate` and the inspector says so.
 *
 * Sources (short keys used in `SOURCES` below and in the inspector):
 *   OCP       Open Compute Project, High Bandwidth Flash (HBF) High-Level Base
 *             Die Specification, version 0.7.0 (3 Aug 2026)
 *   HBFLEX    HBFlex, arXiv 2609.18675 (device geometry and timing)
 *   SANDISK   Ilkbahar, Ramanujan, Coughlin, "High Bandwidth Flash: A New
 *             Memory for the Next Generation of AI Computing", IEEE Computer,
 *             May 2026, pp. 134-138 (CBA, 16-die stack, TSVs, logic die)
 *   FLASHACC  FlashAccel, arXiv 2607.10186 (array die over circuit die,
 *             per-plane R/W circuits, TSV strip, base-die controller + SRAM)
 *   HBFSUCKS  "HBF Sucks!", arXiv 2608.11668 (centre signal TSVs, edge power
 *             TSVs, distributed NAND subarrays)
 *   DASH      Kim et al., arXiv 2608.14333 (UCIe-A x64 module width, base-die
 *             scheduler/controller/SRAM)
 *   TAMER     arXiv 2611.40457 (host-side wear leveling: session packing and
 *             GC, wear-aware block selection, weight-KV rotation)
 * ==========================================================================*/

export type SourceKey = 'OCP' | 'HBFLEX' | 'SANDISK' | 'FLASHACC' | 'HBFSUCKS' | 'DASH' | 'GH100' | 'BAILIAN' | 'JEDEC' | 'TAMER'

export interface SourceRef {
  key: SourceKey
  label: string
  /** Public URL when one exists. Omitted rather than guessed. */
  url?: string
}

export const SOURCES: Record<SourceKey, SourceRef> = {
  OCP: { key: 'OCP', label: 'OCP, High Bandwidth Flash (HBF) High-Level Base Die Specification v0.7.0 (Aug 2026)' },
  HBFLEX: { key: 'HBFLEX', label: 'HBFlex, arXiv 2609.18675', url: 'https://arxiv.org/abs/2609.18675' },
  SANDISK: {
    key: 'SANDISK',
    label: 'Ilkbahar et al., "High Bandwidth Flash: A New Memory for the Next Generation of AI Computing", IEEE Computer, May 2026',
    url: 'https://doi.org/10.1109/MC.2026.3670627',
  },
  FLASHACC: { key: 'FLASHACC', label: 'FlashAccel, arXiv 2607.10186', url: 'https://arxiv.org/abs/2607.10186' },
  HBFSUCKS: { key: 'HBFSUCKS', label: '"HBF Sucks!", arXiv 2608.11668', url: 'https://arxiv.org/abs/2608.11668' },
  DASH: { key: 'DASH', label: 'DASH, arXiv 2608.14333', url: 'https://arxiv.org/abs/2608.14333' },
  GH100: { key: 'GH100', label: 'NVIDIA H100 Tensor Core GPU Architecture whitepaper (GH100)' },
  TAMER: { key: 'TAMER', label: 'TAMER, arXiv 2611.40457', url: 'https://arxiv.org/abs/2611.40457' },
  JEDEC: { key: 'JEDEC', label: 'JEDEC JESD238, High Bandwidth Memory (HBM3) DRAM' },
  BAILIAN: {
    key: 'BAILIAN',
    label: 'Wang et al., "KVCache Cache in the Wild" (Qwen-Bailian usage traces), arXiv 2506.02634',
    url: 'https://arxiv.org/abs/2506.02634',
  },
}

/* ---------------------------------------------------------------------------
 * The stack.
 * -------------------------------------------------------------------------*/

export const HBF = {
  /** HBFlex's H200-class GPU carries six stacks (three per side). */
  stacksPerGpu: 6,
  /** OCP §4.1 "Supports 16 NAND die stack"; §4.3 "The Core die contains 16 NAND dies". */
  diesPerStack: 16,
  /** OCP §4.1 / §4.5: 16 independent host channels per stack. */
  channelsPerStack: 16,
  /** HBFlex geometry. OCP Table 3 instead lists 16 banks per channel. */
  planesPerDie: 32,
  /** HBFlex geometry. */
  blocksPerPlane: 512,
  /** HBFlex geometry. */
  pagesPerBlock: 512,
  /** OCP §4.1 "4KiB NAND page size". */
  pageBytes: 4096,
  /** HBFlex: 4 µs page read (tR). */
  readUs: 4,
  /** HBFlex: 75 µs page program (tPROG). */
  programUs: 75,
  /** HBFlex §3.3: 100K P/E cycles; SLC-class endurance (FlashAccel §2.3). */
  peCycles: 100_000,
  /** estimate: block erase time, typical of SLC NAND */
  eraseUs: 1_500,
  /** HBFlex §4.1: "40 MB of SRAM per stack, or 240 MB across six stacks". */
  baseDieSramMB: 40,
  /**
   * OCP §4.1: "approximate footprint is 10.975mm x 16mm x 775um". The UCIe
   * bumps run along one 10.975 mm edge, which faces the GPU (OCP Fig. 37).
   * (The §10.3 table names 16 mm the width X and 10.975 mm the length Y.)
   */
  footprintMm: { width: 10.975, length: 16 },
  heightUm: 775,
} as const

/* ---------------------------------------------------------------------------
 * HBM, for the hybrid package. FlashAccel's CLI configuration puts one HBM
 * stack and five HBF stacks around the GPU (FlashAccel §7.1); its baseline,
 * an H200, carries six HBM3e stacks with 141 GB at 4.8 TB/s, so one stack is
 * about 24 GB at 0.8 TB/s.
 * -------------------------------------------------------------------------*/

export const HBM = {
  /** H200: 141 GB in six HBM3e stacks (FlashAccel §7.1), 24 GB stacks of eight 24 Gb dies */
  stackBytes: 24e9,
  /** H200: 4.8 TB/s over six stacks (FlashAccel §7.1) */
  stackBps: 0.8e12,
  /** HBM3e 24 GB stacks are eight dies of 24 Gb on a base die */
  dies: 8,
  /** JEDEC HBM3 (JESD238): 720 µm stack height */
  heightUm: 720,
  /**
   * Share of the HBM a hybrid design may fill with KV: DASH keeps at most
   * 24.46 GB of decode KV in its two 24 GB HBM stacks (§VI-F), about half; the
   * rest holds activations and replicated attention weights.
   */
  kvShare: 24.46 / 48,
} as const

export type MemoryId = 'hbf' | 'hbm1'

/** Package configurations: which of the six stack sites hold HBF and which HBM. */
export const MEMORY: Record<MemoryId, { hbfStacks: number; hbmStacks: number }> = {
  /** HBFlex: six HBF stacks, no HBM */
  hbf: { hbfStacks: 6, hbmStacks: 0 },
  /** FlashAccel's CLI: five HBF stacks and one HBM stack, on the last site */
  hbm1: { hbfStacks: 5, hbmStacks: 1 },
}

/** OCP Table 2: UCIe host interface. */
export const UCIE = {
  gtPerS: 32,
  lanesPerChannel: 64,
  efficiency: 0.75,
  /** DASH §IV-A: one UCIe-A x64 module is about 0.389 mm wide. */
  moduleWidthMm: 0.389,
} as const

/* ---------------------------------------------------------------------------
 * Physical thicknesses. Only the total is published; the split is an estimate
 * that sums to about OCP's 775 µm (775.2 µm: 60 + 16 x (36 + 8.7)).
 * -------------------------------------------------------------------------*/

export const THICKNESS_UM = {
  /** estimate */
  baseDie: 60,
  /** estimate: array wafer + CMOS wafer bonded face to face (CBA) */
  coreDie: 36,
  /** estimate: microbump / hybrid-bond layer under each core die */
  bond: 8.7,
  /** typical CoWoS-class silicon interposer; estimate */
  interposer: 100,
} as const

/* ---------------------------------------------------------------------------
 * The GPU (GH100-class; the floor plan is approximate, not a die photo).
 * -------------------------------------------------------------------------*/

/**
 * Dense FP8 tensor throughput of an H100 / H200 SXM: 1,979 TFLOPS (NVIDIA lists
 * 3,958 TFLOPS with sparsity), and an assumed utilisation.
 */
export const GPU_COMPUTE = { fp8Flops: 1979e12, utilisation: 0.5 } as const

export const GPU = {
  /** Reticle-class die, approximately GH100's 814 mm². */
  dieMm: { width: 26, length: 32 },
  gpcs: 8,
  tpcsPerGpc: 9,
  smsPerTpc: 2,
  /** H100 SXM5 enables 132 of GH100's 144 SMs (GH100 whitepaper). */
  enabledSms: 132,
  /** H100 SXM5 enables 50 MB of L2; the full GH100 die has 60 MB (whitepaper). */
  l2MB: 50,
  l2FullMB: 60,
} as const

/* ---------------------------------------------------------------------------
 * Derived quantities. Pure functions so tests can pin the arithmetic.
 * -------------------------------------------------------------------------*/

export const blockBytes = (): number => HBF.pagesPerBlock * HBF.pageBytes
export const planeBytes = (): number => HBF.blocksPerPlane * blockBytes()
export const dieBytes = (): number => HBF.planesPerDie * planeBytes()
export const stackBytes = (): number => HBF.diesPerStack * dieBytes()
export const planesPerStack = (): number => HBF.diesPerStack * HBF.planesPerDie
export const blocksPerStack = (): number => planesPerStack() * HBF.blocksPerPlane

/** Array-limited read bandwidth: every plane senses one page per tR. Bytes/s. */
export const stackArrayReadBps = (): number =>
  (planesPerStack() * HBF.pageBytes) / (HBF.readUs * 1e-6)

/** Array-limited program bandwidth: every plane programs one page per tPROG. */
export const stackArrayProgramBps = (): number =>
  (planesPerStack() * HBF.pageBytes) / (HBF.programUs * 1e-6)

/** OCP Table 2: 32 GT/s x 64 bit = 256 GB/s per channel, raw. */
export const ucieChannelRawBps = (): number => (UCIE.gtPerS * 1e9 * UCIE.lanesPerChannel) / 8

/** OCP Table 2: 16 channels x 256 GB/s x 75 % = 3,072 GB/s effective per stack. */
export const ucieStackEffectiveBps = (): number =>
  ucieChannelRawBps() * HBF.channelsPerStack * UCIE.efficiency

/** Sum of the estimated layer thicknesses; tests pin it to OCP's 775 µm. */
export const stackHeightUm = (): number =>
  THICKNESS_UM.baseDie + HBF.diesPerStack * (THICKNESS_UM.coreDie + THICKNESS_UM.bond)

/**
 * Host channel that owns a core die. OCP §4.3 says each host channel connects
 * to "an independent NAND die"; OCP Fig. 4 shows an alternative where one
 * channel spans four dies. The city draws the first reading.
 */
export const channelOfDie = (die: number): number => die % HBF.channelsPerStack

