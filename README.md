# HBFCity

**A GPU package with High Bandwidth Flash, drawn as a city you can open up.**

**Open it in a browser: <https://yisun219.github.io/hbf-city/>**
(中文界面: <https://yisun219.github.io/hbf-city/?lang=zh>). Nothing to install.

An explorable 3D model of a GH100-class GPU (the die in H100 and H200) and six HBF stacks on a silicon
interposer. Each stack is a base (logic) die and sixteen NAND core dies joined
by TSVs; open a stack to see its layers, slide a die out to see all 32 planes
and 16,384 blocks, or lift the core dies to see the base die's UCIe PHYs,
channel controllers and SRAM.

![HBFCity in dark mode with the serving simulator running: ten simulated hours of DeepSeek-V3 on the To-C trace, live metrics on the right](docs/sim-night.jpg)

A serving simulator runs underneath: synthetic LLM sessions drawn from
production trace statistics are batched on the GPU, their KV cache is written
to HBF block by block and evicted, and its blocks are reclaimed and erased; every one of the
1.57 million blocks on the package shows its live state or its wear. Hover
over a die up close to read the block under the cursor: its plane and block
number, what it holds, how many of its pages are still valid and how often it
has been erased.

**中文说明**：把一个带 HBF 的 GPU 封装做成可探索的 3D 城市，直接用浏览器打开上面的网址即可，界面右上角可以切换中文 / English、浅色 / 深色。中间是 GPU，两侧各三个 HBF 堆叠；每个堆叠是一个 base die 加 16 层 NAND core die，用 TSV 连起来。可以把堆叠拆开看分层，把某一层 die 像抽屉一样拉出来看 32 个 plane、16,384 个 block，或把 core die 整体抬起来看 base die 上的 UCIe PHY、通道控制器和 SRAM。底下跑着一个大模型推理服务仿真：按生产 trace 的统计生成会话，做连续批处理，KV 按 block 写入 HBF，再经历淘汰、回收和擦除；每个 block 实时显示状态或磨损，镜头拉近后把鼠标停在 die 上，还能看到光标下那个 block 的编号、内容、有效页数和擦除次数。第一次来可以点“导览”，八站走完整个结构和仿真。

| | |
|---|---|
| ![中文界面，浅色模式](docs/zh-day.jpg) | ![A core die slid out of its stack: 32 planes in two rows around the signal-TSV strip, blocks coloured by state](docs/die-drawer.jpg) |
| ![Wear view of a core die after a simulated day of the Coding trace: weight blocks grey, KV blocks orange by erase count](docs/die-wear.jpg) | ![The arrival-order baseline on Qwen3: heavy GC traffic](docs/arrival-baseline.jpg) |
| ![The base die uncovered: UCIe PHYs, channel controllers, SRAM](docs/base-die.jpg) | ![Top-down plan of the package](docs/overview.jpg) |

## Using it

- **Tour** (top right, or `T`) walks through the package, a stack, a core die,
  the base die, serving traffic, the cache filling up and wear, in eight stops.
- **Light / Dark** switches the colour mode; by default it follows the
  operating system. **中文 / EN** switches the language.
- Click anything for its notes: what it is, its numbers, and the source of
  each number. **A model · how much to trust it** lists what is simplified.
- The scenario card on the left picks the model, workload, allocation policy,
  interleave width and load; the Live panel on the right shows serving,
  traffic, capacity and endurance as the simulation runs, each with a
  sparkline of the run so far. **CSV** downloads every metric over time.
- **Compare** runs a second allocation policy on the same requests (same seed
  and load) and lists both side by side, with both trends on one scale;
  **Show B** swaps which one the 3D view draws.
- **Follow a session** picks a busy session and lights up the blocks that hold
  its KV, dimming the rest; its card shows the turn it is on, its context, and
  for each block how many pages are its own, other sessions’ valid pages,
  invalid or unwritten. **Find** pulls out its die.
- **Click a block** on a core die, up close, to pin it: the notes then show
  its 512 pages in write order (valid pages, with the tone changing from one
  session to the next; invalid; unwritten), what it is open for and how often
  it was erased. Click a valid page to follow its session.
- **Wear distribution** in the Live panel is a histogram of erase counts;
  click a bar to light up those blocks in 3D.
- **Share** copies a link with the scenario, the comparison, the view and the
  simulated time; the page replays that much time when the link opens.
- Works best in a desktop browser with WebGL 2. Phones get a compact layout.

## Controls

| Input | Action |
|---|---|
| Drag | Pan |
| Shift-drag, Ctrl-drag or right-drag | Orbit |
| Wheel | Zoom toward the cursor |
| Click | Select and zoom in: a closed stack opens, a core die slides out, a base-die part lifts the core dies |
| Click a block on the selected die | Pin it for the page-by-page view and move in on it |
| Double-click | Frame the part again |
| Hover a die, up close | Read the block under the cursor |
| `T` | Start the tour (`←` `→` to step, `Esc` to leave) |
| `X` / `A` | Open or close the selected stack / all stacks |
| `1`–`6` | Go to stack 0–5 |
| `Space` | Play or pause the simulation |
| `W` | Block state / wear view |
| `H` / `O` | Home view / top-down overview |
| `N` / `L` / `B` / `V` | Light–dark / labels / GPU bulk silicon / true scale |
| `Esc` | Step back out one level (block, die, stack, package) |
| `↑` / `↓` | With a core die selected: the die above or below |
| `←` / `→` | With a block pinned: the block before or after |
| `/` | Search for a part by name |

## Run it locally

```bash
npm install --legacy-peer-deps
npm run dev      # http://127.0.0.1:5181
```

```bash
npm test
npm run typecheck
npm run build    # static bundle in dist/
```

Every push to `main` rebuilds the site with GitHub Actions
(`.github/workflows/pages.yml`) and publishes it to GitHub Pages.

URL parameters, for links and screenshots: `lang=en|zh`,
`theme=light|dark`, `view=overview|stack`, `stack=0..5`, `open=0..1`,
`die=0..15`, `select=<component id>`, `focus=<component id>`, `scale=1..12`,
`labels=0|1`, `model=deepseek-v3|qwen3-235b|hunyuan3|kimi-k2|llama3-405b|llama4-maverick`,
`workload=toC|toB|coding|thinking`,
`policy=arrival|hbflex-pack|hbflex|flashaccel|tamer-pack|tamer-wear|tamer|greedy|costbenefit|fifo|dchoices|swl`,
`evict=lru|fifo|reuse`,
`compare=<policy>`, `block=0..511` (pins that block of the selected die),
`memory=hbf|hbm1`, `hbm=scratch|decode|writeback`,
`width=1|4|16`,
`load=<multiplier>`, `speed=<sim s per s>`, `play=0|1`,
`skip=<hours to simulate before the first frame>`, `blocks=state|wear`,
`tour=1..8`, and `settle=1` to skip animations. A link's `lang` and `theme`
apply to that visit only.

## Where the numbers come from

Every device number lives in `src/core/hbf-spec.ts` with its source, and the
inspector prints the source next to each fact.

| Quantity | Value | Source |
|---|---|---|
| Stacks per GPU | 6 | HBFlex (arXiv 2609.18675) |
| Core dies per stack | 16 | OCP HBF High-Level Base Die Specification v0.7.0, §4.1 |
| Host channels per stack | 16 × UCIe x64, 32 GT/s | OCP §4.5, Table 2 |
| Link bandwidth | 3,072 GB/s per stack (75% AXI efficiency) | OCP Table 2 |
| Footprint, height | ≈ 10.975 × 16 mm, 775 µm; UCIe bumps on a 10.975 mm edge | OCP §4.1, Fig. 37 |
| Planes × blocks × pages × page | 32 × 512 × 512 × 4 KiB = 32 GiB per die → 512 GiB per stack | HBFlex; page size OCP §4.1 |
| tR, tPROG | 4 µs, 75 µs | HBFlex §6.1 (after FlashAccel) |
| Endurance | 100,000 P/E | HBFlex §3.3 |
| Base-die SRAM | 40 MB per stack | HBFlex §4.1 |
| Array-limited read | 512 planes × 4 KiB / 4 µs ≈ 524 GB/s per stack | derived |

Floor plans inside the stack are not public. The core die follows the
published diagram (FlashAccel Fig. 6c): signal TSVs in a centre strip and
planes in two rows; the power TSVs along the long edges are an assumption. The base
die follows OCP Fig. 1 functionally. The word-line staircases at the ends of
each plane are generic 3D-NAND structure, not taken from those figures. The
GPU follows the GH100 block diagram and is approximate.

## The serving simulator

`src/sim/` has no three.js in it. Each iteration decodes one token for every
running request and prefills up to 2,048 prompt tokens. Its time is the larger
of compute (2 × active parameters × tokens at half of an H100/H200's dense FP8
peak) and the busiest interleave domain's work: the reads of its share of the
weights and of its sessions' KV, its KV programs and leftover
garbage-collection work, added together because they share the same planes.

| Piece | What it does | Source |
|---|---|---|
| Models | DeepSeek-V3, Qwen3-235B-A22B, Hunyuan3, Kimi K2, Llama 3.1 405B (dense) and Llama 4 Maverick, the models the HBF papers evaluate; 8-bit weights and KV (one byte per element, as HBFlex assumes) rebuilt from their public configs (35,136 / 96,256 / 163,840 / 35,136 / 258,048 / 98,304 KV bytes per token). Llama 4's chunked attention is not modelled: its KV counts every layer for every token | Hugging Face configs |
| Workload | Synthetic sessions from statistics computed from four 2-hour production traces: To-C chat, To-B API, Coding, Thinking | Qwen-Bailian traces (Wang et al., arXiv 2506.02634) |
| Load | The default is the share of a trace one GPU sustains with HBFlex packing, with room to spare, from a small model of the iteration (batch by Little's law, length-biased contexts, the slowest domain, the prefill chunk on one or two domains, GC). The tests run every model and workload at it for eight hours and require that no queue builds | this simulator |
| Blocks | The store manages NAND blocks one by one, as HBFlex and TAMER do: one block number on one plane, 512 pages of 4 KiB (2 MiB), 1,572,864 in all. A write appends to an open block and then takes the next free one; free blocks are handed out plane after plane, so a long write runs on several planes at once. Every valid extent of a block is tracked, so any block can be shown page by page | HBFlex geometry; TAMER §III-B |
| Writes | KV collects in base-die SRAM and is programmed 512 KiB (128 pages) at a time, a finished request's remainder at once with its last page padded. A write the store cannot place yet stays in SRAM and is retried; no page is ever dropped. Time is charged against a domain's whole bandwidth, not plane by plane | 512 KiB is this simulator's choice |
| Eviction | Least-recently-used sessions are evicted when valid KV passes 90% of capacity, down to 85%, and a little at a time whenever a write finds no room anywhere | HBFlex §5.4 (90%); 85% and eviction on refused writes are this simulator's choice |
| Policies | Five here and TAMER's three steps below, each a placement (one shared log in arrival order, a block per lifetime label, or blocks of its own per session) and a reclaim timing (at eviction, copying other sessions' valid pages out first; or delayed until a domain is 95% written, then fully stale blocks first and the least-valid ones at least a quarter stale, with two blocks per plane kept for GC copies). **Baseline: arrival order**, shared and immediate, a stand-in for HBFlex's baseline (11.98× in its Fig. 19), which the paper does not define. **HBFlex: packing only**, labels and immediate, the middle step of that figure (1.24× there). **HBFlex: full scheme**, labels and delayed (1.04× there): blocks labelled by root-request start time (the 10-minute window is this simulator's choice), GC copies keep their label, and a session whose interval has no open block opens a free one, or shares the one with the closest label once the domain has eight open or is down to its GC reserve. **Log + greedy GC**, shared and delayed: a log-structured FTL with greedy GC, whose write amplification Hu et al. analyse (SYSTOR 2009). **FlashAccel: per session**, blocks of its own per session and immediate, so nothing is ever copied | HBFlex §5.4, §6.4; FlashAccel §6.1 (arXiv 2607.10186); Park et al., IEEE CAL 2026 |
| Package | Six HBF stacks (HBFlex), or FlashAccel's CLI configuration: one HBM3e stack on the last site (24 GB, 0.8 TB/s, as on an H200) and five HBF stacks, so the flash shrinks by a sixth. At most 12.2 GB of the HBM holds KV, the share DASH keeps (24.46 of 48 GB); the HBM then holds activations only (Son et al.), decode KV that spills its oldest pages to flash once full (DASH §V-A), or each session's new KV until it fills an erase block (Park et al.'s buffered write-back; over budget the oldest buffers spill early, this simulator's rule). KV in HBM is read from HBM in parallel with the flash; evicting a session frees it unwritten | FlashAccel §7.1; DASH §V-A, §VI-F; Son et al., IEEE CAL 2026; Park et al., IEEE CAL 2026 |


With one HBM stack the KV budget fills within minutes at full load, so nearly
every KV byte still reaches flash (the HBM spares it under 1% of the writes),
and the flash loses a sixth of its capacity and bandwidth. What the HBM does
change is how the KV arrives: it leaves the HBM a session at a time, in long
runs, so a block mixes fewer sessions. With HBFlex's labels over 24 simulated
hours of Qwen3 To-C, write amplification is 1.11× with the HBM holding
activations only, 1.01× with DASH's decode buffering and 1.00× with buffered
write-back. HBM+HBF designs whose gains come from moving
weights (HMA's expert migration, Mem-Village's layer streaming, H3's shared
read-only context, the pooling paper's weights in HBM) or from cluster-level
placement are not modelled.

**TAMER** (arXiv 2611.40457) is the one policy family here that levels wear,
offered as its three steps. *Packing + GC*: a session writes blocks of its
own, releases its partly written tail block once it has no request in flight,
and the next request with no tail fills the oldest released one; reclaim is
delayed, takes entirely invalid blocks first, and copies out a block only if
none is left and it is at most half valid. *+ wear-aware*: allocation takes
the least erased free block, reclaim the least erased entirely invalid block,
and copy victims are ranked by valid pages in steps of 5% of a block, then by
erase count. *Full scheme*: every 24 hours each plane's four least erased
weight blocks swap with its most erased resting blocks, when the target still
ends up more erased than the source. Allocation and rotation work plane by
plane as in the paper; the free pool and the reclaim thresholds are kept per
interleave domain. Its write amplification here is 1.000–1.002× (the paper
reports at most 1.01×), and wear-aware selection brings the most-erased block
from 1.17× to 1.12× of the mean after 24 simulated hours. The benefit of
rotation builds up over months and does not show in a run of days beyond the
weights visibly moving.

**What an SSD would do.** Five policies treat the KV cache as a conventional
flash translation layer would, with one log per domain and delayed reclaim,
and differ in the block garbage collection copies out: the fewest valid pages
(greedy; Hu et al., SYSTOR 2009), the best benefit over cost,
(1 − u) × age ÷ (1 + u) (Rosenblum and Ousterhout, 1992), the block written
longest ago (as a circular log cleans, entirely invalid blocks still first), or the fewest valid pages among ten drawn at
random (d-choices; Van Houdt, SIGMETRICS 2013). The fifth adds an SSD's wear
leveling to greedy: writes take the least erased free block, and the weights
move onto a worn block once it is 16 erases ahead (threshold-triggered static
wear leveling, as surveyed by Gal and Toledo, 2005, and in Chang et al.,
DAC 2007; the threshold and the 10-minute check are this simulator's choice).
Over 24 simulated hours of Qwen3 To-C their write amplification is 1.12–1.16×,
and static wear leveling brings the most-erased block from 1.52× to 1.27× of
the mean.

**Eviction** is a separate choice: least recently used (HBFlex §5.4), first
cached first out, or the workload-aware policy of Wang et al. (USENIX ATC
2025), which evicts the session least likely to be reused soon, from an
exponential fitted to the reuse times of sessions with the same number of
turns. With terabytes of flash nearly every returning conversation finds its
KV under any of them (99.6–100% over 24 simulated hours of Qwen3 To-C), so the
policy mostly changes which blocks go stale: FIFO eviction lets KV die in the
order it was written and lowered HBFlex's write amplification from 1.08× to
1.05×.

Apart from TAMER and the SSD wear-leveling policy, the policies do no wear leveling: free blocks are taken in queue order.
OCP §11.4 recommends enabling base-die or host-controlled wear leveling; they
leave it out, so the wear view, the wear distribution and the "first
wear-out" projection show what wear looks like without it. Data refresh,
which OCP §11.5 calls for typically every 24–48 hours and after a
product-specific number of reads, is not simulated, so weight blocks never
wear unless TAMER rotates them.

Simplifications that matter:

- Experts are routed uniformly, and with no HBM every iteration rereads all
  the weights it touches from flash: for DeepSeek-V3 that is nearly all of its
  670 GB once the batch passes a few hundred tokens.
- Compute counts 2 × active parameters per token and leaves attention FLOPs
  out; iterations stay bound by flash reads in every setting tried.
- A session's KV lives on one interleave domain (1, 4 or 16 dies). At one die
  per session a whole 2,048-token prefill chunk is programmed on one die, at
  1.75 GB/s, which is what limits prefill.
- Prefix reuse follows a session's turns, not hashes across sessions. A
  session that was evicted and comes back prefills, and writes, its whole
  context again: that raises turnovers, not write amplification.
- Eviction runs in 5% batches (90% down to 85%), so GC comes in bursts; the
  Live panel averages GC copies and erases over about five simulated minutes.
- Write amplification by policy, over 24 simulated hours of Qwen3 To-C at the
  suggested load (8 hours for arrival order at 16 dies), against HBFlex's
  11.98×, 1.24× and 1.04× (its Fig. 19) and TAMER's at most 1.01×:

  | Dies per session | Arrival order | HBFlex: packing only | HBFlex: full | FlashAccel | TAMER |
  |---|---|---|---|---|---|
  | 1 | 1.63× | 1.34× | 1.08× | 1.000× | 1.002× |
  | 4 | 2.10× | 1.74× | 1.09× | 1.000× | 1.001× |
  | 16 | 2.51× | 2.28× | 1.07× | 1.000× | 1.000× |

  DeepSeek-V3 at one die: 1.68×, 1.38×, 1.04×, 1.000×, 1.002×. The immediate-
  reclaim policies copy more as a domain widens, because more sessions share
  each block; the arrival-order baseline here is this simulator's stand-in,
  not HBFlex's undefined one.
- Base-die SRAM capacity is not enforced. A request stages up to 512 KiB
  before each program, about 130 MB across a typical batch; past the
  package's 240 MB the Live panel shows it in red rather than stalling.
- The "first wear-out" projection uses how fast the mean erase count of the
  512 most-erased blocks has grown since the KV cache was written over twice,
  which leaves the first fill out, and appears two simulated hours after that.
- Estimates: 1.5 ms block erase, 0.5 ms launch overhead per iteration, 50%
  of dense FP8 peak, a 4,000-request queue limit.
- While the batch has room, a step never runs past the next arrival, so time
  to first token does not depend on playback speed. At high speed the loop
  still advances many identical iterations per step; every byte written and
  every erase is counted, but live numbers depend on frame timing, and only a
  fixed-length `run()` is exactly reproducible.

## Colours

Colour always means something. Blocks: weights amber, valid KV blue, KV still
being written light blue, invalid KV pink, free grey; a followed session's
blocks white in dark mode and near-black in light mode, with every other block
dimmed, so they stand out by lightness alone. Structure: compute
violet, SRAM green, UCIe and other links copper-orange, signal TSVs steel,
power TSVs copper. An erase flashes the erased block red for a moment.
Wear is a single orange ramp (light to dark in light mode, dark to bright in
dark mode), with weight blocks, which are never erased here, in grey.
The block colours were checked with a colour-vision validator in both modes:
every pair stays distinguishable for deuteranopia, protanopia and normal
vision.

## How much to trust this

- It is a model, not a die photo. Unpublished layouts are marked in the inspector.
- Heights are exaggerated 12× by default (`V` shows true scale); circuit
  blocks are raised for legibility; opening a stack and sliding a die out are
  viewing aids.
- The GPU's circuits sit at the bottom, facing the interposer, as on a real
  flip-chip package. Its bulk silicon above them is a translucent volume as tall
  as the stacks, and the circuit blocks are drawn facing up so they show.
- OCP Table 3 counts 16 banks per channel; this model uses HBFlex's 32 planes
  per die. One host channel per die follows OCP §4.3; OCP Fig. 4 shows another
  arrangement.
- Block colours come from the simulator, not from a measurement. It manages
  blocks per plane as HBFlex and TAMER do, but keeps the free pool and the
  reclaim thresholds per interleave domain and times a domain as a whole, so
  its numbers are close to the published ones, not identical.

## How it is built

```text
src/
  core/    contracts, bus, registry, theme, i18n (English / 中文), HBF spec table
  sim/     models, workload, KV store and policies, serving loop (no three.js)
  world/   package, GPU, HBF stacks, die floor-plan shader, block atlas,
           sim view (store -> atlas), activity, flow pulses, sky
  engine/  renderer, camera, labels, picking
  ui/      HUD, inspector, simulation panels, tour, block tooltip, sourced notes
test/      arithmetic, geometry, atlas, block picking, store invariants,
           serving, translations
```

Stack: three.js r185, TypeScript, Vite. three.js is the only runtime
dependency. The world reads `SceneState`; the UI edits it and talks over the
bus. All 96 core dies are one instanced draw; their floor plans are drawn in a
fragment shader from a 1024 × 1536 atlas with one texel per NAND block, and
the block under the cursor is found with the same floor-plan arithmetic.

## Licence

Apache-2.0. Derived from PGSimCity (Copyright 2026 Nikolay Samokhvalov); see
[NOTICE](NOTICE). Not affiliated with the Open Compute Project, Sandisk,
SK hynix, NVIDIA or Electronic Arts.
