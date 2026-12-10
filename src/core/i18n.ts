/* ============================================================================
 * I18N — English and 简体中文.
 *
 * Every string the reader sees goes through `t(key, vars)`. Placeholders are
 * written {name}. Chinese text follows these rules:
 *   - terms Chinese hardware papers keep in English stay English: die, plane,
 *     block, bank, zone, string, lane, token, batch, prefill, trace, KV, TSV,
 *     UCIe, PHY, SRAM, ECC, AXI, P/E, TTFT, TPOT, scratchpad. A page is 页
 *     (only OCP's "page 0" stays), write amplification is 写放大, garbage
 *     collection is 垃圾回收 in prose and GC in labels;
 *   - invalid data are 无效 (失效 means a failure, as in 首块失效); NAND
 *     program is 编程 and a host write is 写入; erase counts are 擦除次数;
 *   - a space between Chinese and Latin letters or digits, none around
 *     full-width punctuation; × after the number (12×);
 *   - stacked dies take 层 (16 层 die), channels 个, links 条.
 * English capitalises a term only at the start of a title, label or legend.
 *
 * The choice is remembered; without one, the browser language decides.
 * ==========================================================================*/

export type Lang = 'en' | 'zh'

const STORAGE_KEY = 'hbfcity.lang'

function initialLang(): Lang {
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lang') : null
    if (q === 'zh' || q === 'en') return q
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
    if (v === 'zh' || v === 'en') return v
  } catch {
    /* fall through */
  }
  const nav = typeof navigator !== 'undefined' ? navigator.language || '' : ''
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

let current: Lang = initialLang()
const listeners = new Set<(l: Lang) => void>()

export function lang(): Lang {
  return current
}

export function setLang(l: Lang): void {
  if (l === current) return
  current = l
  try {
    localStorage.setItem(STORAGE_KEY, l)
  } catch {
    /* private mode */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en'
  for (const fn of listeners) fn(l)
}

export function onLang(fn: (l: Lang) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Pick the string for the current language from an inline pair. */
export function tr(pair: { en: string; zh: string }): string {
  return pair[current]
}

type Vars = Record<string, string | number>

function fill(s: string, vars?: Vars): string {
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

export function t(key: string, vars?: Vars): string {
  const e = STRINGS[key]
  if (!e) return key
  return fill(current === 'zh' ? e[1] : e[0], vars)
}

/** [English, 中文] */
export const STRINGS: Record<string, [string, string]> = {
  /* ---- boot ---- */
  'boot.renderer': ['Renderer', '渲染器'],
  'boot.camera': ['Camera', '相机'],
  'boot.sky': ['Sky', '天空'],
  'boot.package': ['Package and interposer', '封装与中介层'],
  'boot.gpu': ['GPU die', 'GPU die'],
  'boot.atlas': ['NAND block atlas (1.57 M blocks)', 'NAND block 图集（157 万个 block）'],
  'boot.stacks': ['HBF stacks', 'HBF 堆叠'],
  'boot.sim': ['Serving simulator', '推理服务仿真'],
  'boot.skip': ['Simulating {h} h of serving', '正在仿真 {h} 小时的推理服务'],
  'boot.labels': ['Labels', '标签'],
  'boot.ready': ['Ready', '就绪'],
  'boot.noWebgl': ['This browser has no WebGL 2. Try a recent Chrome, Edge, Firefox or Safari.', '这个浏览器不支持 WebGL 2，请换用较新的 Chrome、Edge、Firefox 或 Safari。'],
  'boot.failed': ['Failed to start: {msg}', '启动失败：{msg}'],
  'doc.title': ['HBFCity — a GPU package with High Bandwidth Flash', 'HBFCity — 带高带宽闪存（HBF）的 GPU 封装'],

  /* ---- brand and toolbar ---- */
  'brand.sub': ['A GPU package with High Bandwidth Flash, serving LLMs', '带 HBF 的 GPU 封装，运行大模型推理'],
  'brand.trust': ['A model · how much to trust it', '这是模型 · 可信度如何'],
  'trust.title': ['How much to trust this', '可信度说明'],
  'tip.where': ['Stack {s} · die {d} · plane {p} · block {b}', '堆叠 {s} · die {d} · plane {p} · block {b}'],
  'tip.weights': ['Model weights, written at load', '模型权重，加载时写入'],
  'tip.free': ['Free: erased, ready to program', '空闲：已擦除，可以编程'],
  'tip.open': ['Being written: {w} of {n} pages programmed', '正在写入：{n} 页中已编程 {w} 页'],
  'tip.closed': ['KV cache: {v} of {w} written pages still valid', 'KV 缓存：已写入 {w} 页，其中 {v} 页仍有效'],
  'tip.erases': ['Erases: {n} (rated for {k}k P/E cycles)', '已擦除 {n} 次（额定 {k}k 次 P/E）'],
  'tip.never': ['Not erased in this simulation (no refresh modelled)', '仿真中不擦除（未建模数据刷新）'],
  'tip.unit1': ['Block {b} on all 32 planes of this die is written and erased as one unit', '这层 die 32 个 plane 上的 block {b} 作为一个整体写入和擦除'],
  'tip.unitN': ['Block {b} on all 32 planes of the {w} interleaved dies is written and erased as one unit', '交织在一起的 {w} 层 die 上、各 32 个 plane 的 block {b} 作为一个整体写入和擦除'],
  'trust.repo': ['Code, sources and method on GitHub →', '代码、资料来源和方法见 GitHub →'],
  'tb.tour': ['Tour', '导览'],
  'tb.tour.title': ['A guided tour in eight stops (T)', '分八站的导览（T）'],
  'tb.light': ['Light', '浅色'],
  'tb.dark': ['Dark', '深色'],
  'tb.theme.title': ['Light or dark mode (N)', '浅色或深色模式（N）'],
  'tb.theme.aria': ['Colour mode', '配色模式'],
  'tb.labels': ['Labels', '标签'],
  'tb.labels.title': ['Show labels (L)', '显示标签（L）'],
  'tb.silicon': ['Silicon', '体硅'],
  'tb.silicon.title': ['Show the GPU’s bulk silicon (B)', '显示 GPU 的体硅（B）'],
  'tb.height': ['Height {x}×', '高度 {x}×'],
  'tb.trueScale': ['True scale', '真实比例'],
  'tb.scale.title': ['Vertical exaggeration (V)', '竖直放大（V）'],
  'tb.overview': ['Overview', '俯视'],
  'tb.overview.title': ['Top-down plan (O)', '从正上方看（O）'],
  'tb.home': ['Home', '初始视角'],
  'tb.home.title': ['Back to the starting view (H)', '回到初始视角（H）'],
  'tb.lang': ['中文', 'EN'],
  'tb.aria': ['View', '视图'],
  'tb.lang.title': ['切换到中文', 'Switch to English'],
  'common.close': ['Close', '关闭'],

  /* ---- explore ---- */
  'explore.title': ['Explore the stacks', '拆开看堆叠'],
  'explore.stack.title': ['HBF stack {s} (key {k})', 'HBF 堆叠 {s}（按键 {k}）'],
  'explore.open': ['Open stack {s}', '拆开堆叠 {s}'],
  'explore.openAll': ['Open all', '全部拆开'],
  'explore.closeAll': ['Close all', '全部合上'],
  'explore.openAll.title': ['Open or close every stack (A)', '拆开或合上全部堆叠（A）'],
  'explore.note': [
    'Click a core die to slide it out of its stack, or a part of the base die to lift the core dies off it. Up close, hover over a die to read the block under the cursor. Drag to pan, Shift-drag to orbit, scroll to zoom.',
    '点一层 core die，它会从堆叠里滑出来；点 base die 上的模块，上面的 core die 会整体抬起。镜头拉近后把鼠标停在 die 上，可以看到光标下那个 block 的详情。拖动平移，按住 Shift 拖动旋转，滚轮缩放。',
  ],

  /* ---- playback ---- */
  'play.title': ['Play / pause (Space)', '播放 / 暂停（空格）'],
  'play.play': ['Play', '播放'],
  'play.pause': ['Pause', '暂停'],
  'speed.1': ['1×', '1×'],
  'speed.1.title': ['Real time: one simulated second per second', '实时：每秒仿真 1 秒'],
  'speed.60': ['1 min/s', '1 分钟/秒'],
  'speed.60.title': ['One simulated minute per second', '每秒仿真 1 分钟'],
  'speed.600': ['10 min/s', '10 分钟/秒'],
  'speed.600.title': ['Ten simulated minutes per second', '每秒仿真 10 分钟'],
  'speed.3600': ['1 h/s', '1 小时/秒'],
  'speed.3600.title': ['One simulated hour per second', '每秒仿真 1 小时'],
  'speed.21600': ['6 h/s', '6 小时/秒'],
  'speed.21600.title': ['Six simulated hours per second, or as fast as the CPU allows', '每秒仿真 6 小时，受 CPU 速度限制'],
  'clock.title': ['Simulated time since the KV cache was empty', '从 KV 缓存为空起的仿真时间'],
  'rate.cpu': ['CPU-limited · {x}×', '受 CPU 限制 · 实际 {x}×'],
  'rate.paused': ['paused', '已暂停'],

  /* ---- scenario ---- */
  'sc.title': ['Scenario', '推理场景'],
  'sc.skip': ['+6 h', '+6 小时'],
  'sc.skip.title': ['Simulate six hours at once', '一次仿真 6 小时'],
  'sc.restart': ['Restart', '重新开始'],
  'sc.restart.title': ['Restart from an empty KV cache', '清空 KV 缓存，从头开始'],
  'f.model': ['Model', '模型'],
  'model.moe': [
    '{t} B parameters, {a} B used per token ({k} of {e} experts per MoE layer) · KV {kv} KiB per token · weights fill {w}% of the flash',
    '{t} B 参数，每个 token 用到 {a} B（每个 MoE 层 {e} 个专家里选 {k} 个）· 每个 token 的 KV {kv} KiB · 权重占闪存的 {w}%',
  ],
  'model.dense': [
    '{t} B parameters, dense: each iteration reads all {a} B, and each token computes with all of it · KV {kv} KiB per token · weights fill {w}% of the flash',
    '{t} B 参数，稠密模型：每次迭代读一遍全部 {a} B，每个 token 都要用全部参数计算 · 每个 token 的 KV {kv} KiB · 权重占闪存的 {w}%',
  ],
  'f.workload': ['Workload', '业务'],
  'f.blocks': ['Allocation', '分配策略'],
  'f.interleave': ['Interleave', '交织'],
  'f.load': ['Load', '流量'],
  'width.one': ['1 die per session', '每会话 1 层 die'],
  'width.n': ['{n} dies per session', '每会话 {n} 层 die'],
  'load.note': [
    '{p}% of the trace’s traffic, {r} requests/s: about what one GPU sustains with HBFlex packing.',
    '取 trace 流量的 {p}%，即每秒 {r} 个请求，约为单张 GPU 在 HBFlex 打包下能持续承载的量。',
  ],
  'load.noteX': [
    '{p}% of the trace’s traffic, {r} requests/s: {x}× what one GPU sustains with HBFlex packing.',
    '取 trace 流量的 {p}%，即每秒 {r} 个请求，是单张 GPU 在 HBFlex 打包下可持续承载量的 {x} 倍。',
  ],
  'wl.toC.name': ['To-C chat', 'To-C 聊天'],
  'wl.toC.desc': ['Consumer chat, multi-turn.', '面向个人用户的聊天，多轮对话。'],
  'wl.toB.name': ['To-B API', 'To-B API'],
  'wl.toB.desc': ['Business API calls, single turn.', '面向企业的 API 调用，单轮。'],
  'wl.coding.name': ['Coding', '代码'],
  'wl.coding.desc': ['Coding assistant, long prompts.', '代码助手，提示词很长。'],
  'wl.thinking.name': ['Thinking', '思考模式'],
  'wl.thinking.desc': ['Reasoning turned on, long outputs.', '开启深度思考的请求，输出很长。'],
  'spec.aria': ['What this policy chooses', '该策略的选择'],
  'spec.place': ['Placement', '放置'],
  'spec.reclaim': ['Reclaim', '回收'],
  'spec.victim': ['GC victim', 'GC 选块'],
  'place.shared': ['One log, arrival order', '按到达顺序共用日志'],
  'place.label': ['By lifetime label', '按寿命标签分 block'],
  'place.session': ['Per-session blocks', '每个会话独占 block'],
  'reclaim.immediate': ['At eviction', '淘汰时立即回收'],
  'reclaim.delayed': ['Once 95% written', '95% 的 block 写满后'],
  'victim.greedy': ['Fewest valid pages', '有效页最少的先回收'],
  'victim.costBenefit': ['Best benefit ÷ cost', '收益 ÷ 成本最高的'],
  'victim.fifo': ['Written longest ago', '最早写满的先回收'],
  'victim.dchoices': ['Fewest valid of 10 random', '随机 10 个里有效页最少'],
  'weights.static': ['Move at a 16-erase gap', '差 16 次擦除就搬'],
  'victim.tamer': ['≤ half valid, fewest first', '不过半，有效页少的先'],
  'victim.tamerWear': ['≤ half valid, least erased', '不过半，再比擦除次数'],
  'spec.take': ['Free block', '取空块'],
  'take.fifo': ['In queue order', '按空闲队列顺序'],
  'take.wear': ['Least erased first', '擦除最少的先用'],
  'spec.weights': ['Weights', '权重'],
  'weights.fixed': ['Never moved', '从不移动'],
  'weights.rotate': ['Rotate every 24 h', '每 24 小时轮换'],
  'place.tail': ['Per session, tails shared', '会话独占，尾块共用'],
  'pg.hbflex': ['HBFlex and its ablation (Fig. 19)', 'HBFlex 及其消融（图 19）'],
  'pg.other': ['Other HBF designs', '其他 HBF 设计'],
  'pg.ftl': ['What an SSD would do (FTL)', '传统 SSD 的做法（FTL）'],
  'pol.arrival.short': ['Baseline: arrival order', '基线：按到达顺序'],
  'pol.arrival.detail': [
    'Sessions in a domain share blocks in arrival order. Evicting a session reclaims every block it wrote to at once, copying other sessions’ valid pages out first. A stand-in for HBFlex’s baseline (11.98× on average in its Fig. 19), which the paper does not define.',
    '一个交织域里的会话按到达顺序混写在同一批 block 里。淘汰一个会话时，立即回收它写过的每个 block，回收前先把其他会话的有效页搬走。用来近似 HBFlex 的基线（其图 19 中平均 11.98×），论文没有给出它的定义。',
  ],
  'pol.hbflex-pack.short': ['HBFlex: packing only', 'HBFlex：只打包'],
  'pol.hbflex-pack.detail': [
    'HBFlex’s lifetime labels without its deferral: sessions that started in the same 10-minute window share blocks (the window is this simulator’s choice), but evicting a session still reclaims its blocks at once. HBFlex reports 1.24× for this step with per-plane blocks (Fig. 19); a block here spans 32 planes of every die in the domain, so it mixes more sessions and immediate reclaim copies more.',
    'HBFlex 的寿命标签，但不延迟回收：同一个 10 分钟窗口内开始的会话共用 block（窗口长度由本仿真设定），淘汰会话时仍立即回收它的 block。HBFlex 用单 plane 的 block 报告这一步为 1.24×（图 19）；这里一个 block 横跨域内每层 die 的 32 个 plane，混进的会话更多，立即回收时搬得也更多。',
  ],
  'pol.hbflex.short': ['HBFlex: full scheme', 'HBFlex：完整方案'],
  'pol.hbflex.detail': [
    'Sessions that started in the same 10-minute window share blocks: HBFlex labels blocks by root-request start time (the window length is this simulator’s choice), and GC copies keep their label. Eviction only invalidates pages; a domain reclaims once 95% of its blocks are written (HBFlex §5.4; 1.04× on average in its Fig. 19).',
    '同一个 10 分钟窗口内开始的会话共用 block：HBFlex 按根请求的开始时间给 block 打标签（窗口长度由本仿真设定），GC 搬走的页保留原标签。淘汰时只把页标为无效，等一个交织域 95% 的 block 写满后才回收（HBFlex §5.4；其图 19 中平均 1.04×）。',
  ],
  'pol.greedy.short': ['Log + greedy GC', '日志 + 贪心 GC'],
  'pol.greedy.detail': [
    'A log-structured FTL with HBFlex’s delayed reclaim but no labels: sessions share one log in arrival order, GC copies get a block of their own, and once 95% of a domain’s blocks are written GC reclaims the blocks with the fewest valid pages first, the greedy policy whose write amplification Hu et al. analyse (SYSTOR 2009, cited by HBFlex).',
    '日志结构 FTL：用 HBFlex 的延迟回收，但不打标签。会话按到达顺序共用一个日志，GC 搬运的页单独写进自己的 block；一个交织域 95% 的 block 写满后，GC 先回收有效页最少的 block，即 Hu 等人分析写放大时用的贪心策略（SYSTOR 2009，HBFlex 引用）。',
  ],
  'pol.flashaccel.short': ['FlashAccel: per session', 'FlashAccel：会话独占'],
  'pol.flashaccel.detail': [
    'Each session writes only into blocks of its own, so evicting it erases them without copying anything: FlashAccel places each request’s KV in separate blocks (§6.1), and Park et al. (IEEE CAL 2026) gather each user’s KV into erase-block-sized entries. A session’s turns share their KV here, so the session is the unit. The cost: a session’s last block stays open, its unwritten end unusable by anyone else, and is erased partly written.',
    '每个会话只写自己的 block，淘汰时直接擦除，不用搬任何页：FlashAccel 把每个请求的 KV 放在单独的 block 里（§6.1），Park 等人（IEEE CAL 2026）也按用户把 KV 攒成擦除块大小的条目。这里同一会话的多轮共用 KV，所以以会话为单位。代价是每个会话的最后一个 block 一直开着，没写的部分别人用不了，最后没写满就被擦掉。',
  ],
  'pg.tamer': ['TAMER and its ablation', 'TAMER 及其消融'],
  'pol.tamer-pack.short': ['TAMER: packing + GC', 'TAMER：打包 + 回收'],
  'pol.tamer-pack.detail': [
    'TAMER’s first step (arXiv 2611.40457, §III-B). A session writes blocks of its own; once it has no request in flight it releases its partly written tail block, and the next request with no tail fills the oldest released one, so no free page is stranded. Eviction only marks pages invalid; a domain reclaims once 95% of its blocks are written, entirely invalid blocks first, and copies out a block only if none is left and it is at most half valid. The paper reports at most 1.01× with blocks per plane; a block here spans 32 planes of every die in the domain, so a shared tail mixes more sessions and more is copied.',
    'TAMER 的第一步（arXiv 2611.40457，§III-B）。每个会话写自己的 block；没有请求在处理时，它把没写满的尾块让出来，下一个没有尾块的请求接着写最早让出的那个，所以不会有空页被卡住。淘汰时只把页标为无效；交织域 95% 的 block 写满后才回收，先收整块无效的，实在没有才搬一个有效页不过半的 block。论文用单 plane 的 block 报告写放大至多 1.01×；这里一个 block 横跨域内每层 die 的 32 个 plane，共用尾块里混进的会话更多，搬得也更多。',
  ],
  'pol.tamer-wear.short': ['TAMER: + wear-aware', 'TAMER：+ 按磨损取块'],
  'pol.tamer-wear.detail': [
    'Adds TAMER’s second step (§III-C): a write takes the least erased free block, reclaim takes the least erased of the entirely invalid blocks and stops once enough are free, which leaves the most erased ones resting; copy victims are ranked by valid pages in steps of 5% of a block, then by erase count. Watch the wear histogram narrow.',
    '加上 TAMER 的第二步（§III-C）：写入时取擦除次数最少的空块；回收时先收擦除最少的整块无效 block，够用就停，擦除最多的留着休息；要搬页时按有效页（以 block 的 5% 为一档）再按擦除次数挑。可以看到磨损分布直方图变窄。',
  ],
  'pol.tamer.short': ['TAMER: full scheme', 'TAMER：完整方案'],
  'pol.tamer.detail': [
    'Adds TAMER’s third step (§III-D): every 24 hours each domain’s four least erased weight blocks swap places with its most erased resting blocks, if the target still ends up more erased than the source, so the blocks that hold weights share the wear. In the 3D view amber weight blocks appear among the KV blocks after the first day. The paper rotates at low load; the load here has no daily cycle. TAMER chooses blocks per plane; here its rules run per interleave domain.',
    '加上 TAMER 的第三步（§III-D）：每 24 小时，每个交织域里擦除最少的四个权重 block 和擦除最多、正在休息的 block 对调（对调后目标仍比源擦得多才换），让存权重的 block 也分担磨损。第一天过后，3D 里可以看到琥珀色的权重 block 出现在 KV block 中间。论文在低负载时轮换；这里的负载没有昼夜起伏。TAMER 按 plane 挑块，这里按交织域执行同样的规则。',
  ],

  /* ---- metrics ---- */
  'mc.title': ['Live', '实时指标'],
  'seg.aria': ['Block colours show', 'block 颜色表示'],
  'seg.title': ['Colour blocks by state or by wear (W)', '按状态或磨损给 block 着色（W）'],
  'seg.state': ['State', '状态'],
  'seg.wear': ['Wear', '磨损'],
  'sec.serving': ['Serving', '推理服务'],
  'sec.traffic': ['HBF traffic', 'HBF 流量'],
  'sec.capacity': ['KV capacity', 'KV 容量'],
  'sec.endurance': ['Endurance', '寿命'],
  'tile.tpot': ['TPOT', 'TPOT'],
  'tile.tpot.title': ['Time per output token: one decode iteration', '每个输出 token 的时延，即一次解码迭代的耗时'],
  'tile.ttft': ['TTFT', 'TTFT'],
  'tile.ttft.title': ['Time to first token, including queueing', '首 token 时延，含排队时间'],
  'tile.decode': ['Decode', '解码'],
  'tile.decode.title': ['Output tokens generated per second', '每秒生成的输出 token 数'],
  'tile.reqs': ['Requests', '请求'],
  'tile.reqs.title': ['Requests completed per second. Below: the share of follow-up turns that found their session’s KV still cached; the rest prefilled their whole context again.', '每秒完成的请求数。下方：后续轮次到达时会话的 KV 还在缓存里的比例；不在的要把整个上下文重新 prefill。'],
  'tile.reads': ['Reads', '读取'],
  'tile.reads.title': ['Bytes sensed from NAND per second: weights and KV', '每秒从 NAND 读出的字节数，含权重和 KV'],
  'tile.writes': ['KV writes', 'KV 写入'],
  'tile.writes.title': ['New KV bytes per second, before stripe padding. Below: KV staged in base-die SRAM against the package’s total, red when it exceeds it (the simulator does not stall for this)', '每秒新写入的 KV 字节数（不含条带填充）。下方是暂存在 base die SRAM 中的 KV 与整个封装 SRAM 总量的对比，超出时变红（仿真不会因此停顿）'],
  'tile.gc': ['GC copies', 'GC 搬运'],
  'tile.gc.title': ['Bytes of valid pages copied out before erases, per second, averaged over about 5 simulated minutes', '擦除前搬走的有效页字节数（每秒），取约 5 分钟仿真时间的平均'],
  'tile.erases': ['Erases', '擦除'],
  'tile.erases.title': ['Block rows erased per second, averaged over about 5 simulated minutes; a block row is one block on all 32 planes of a die', '每秒擦除的 block 行数，按约 5 分钟仿真时间平均；一个 block 行是一层 die 上 32 个 plane 的同号 block'],
  'tile.waf': ['Write amp.', '写放大'],
  'tile.waf.title': ['Bytes programmed per KV byte, including GC copies and stripe padding', '每写入 1 字节 KV 实际编程的字节数，含 GC 搬运和条带填充'],
  'tile.turn': ['Turnovers', '容量周转'],
  'tile.turn.title': ['Times the KV capacity has been written', 'KV 容量被写满的次数'],
  'tile.wear': ['Erases/block', '每块擦除'],
  'tile.wear.title': ['Erase count of the most-erased KV block, and the mean over all KV blocks', '擦除最多的 KV block 的擦除次数，以及所有 KV block 的平均值'],
  'tile.life': ['First wear-out', '首块失效'],
  'tile.life.title': ['When the most-erased block would reach its P/E limit, at the rate the mean erase count of the 16 most-erased blocks has grown since the KV cache was written over twice; shown 2 simulated hours after that', '按 KV 缓存被写满两遍之后、擦除最多的 16 个 block 的平均擦除次数的增长速度，推算擦除最多的 block 何时到达 P/E 上限；此后再过 2 小时仿真时间才显示'],
  'sub.batch': ['batch {n}', 'batch {n}'],
  'sub.queue': ['queue {n}', '排队 {n}'],
  'sub.noQueue': ['no queue', '无排队'],
  'sub.prefill': ['prefill {n}/s', 'prefill {n}/s'],
  'sub.dropped': ['{n} turned away', '拒绝 {n} 个'],
  'sub.hit': ['KV reused {p}%', 'KV 复用 {p}%'],
  'sub.reads': ['weights + KV', '权重 + KV'],
  'sub.sram': ['SRAM {a} / {b} MB', 'SRAM {a} / {b} MB'],
  'sub.rows': ['block rows', 'block 行'],
  'sub.waf': ['GC + padding', 'GC + 填充'],
  'sub.turn': ['KV capacity written', '写满 KV 容量的次数'],
  'sub.mean': ['mean {x}', '平均 {x}'],
  'sub.life': ['at {k}k P/E', '按 {k}k P/E 算'],
  'sub.lifeNone': ['no erases yet', '还没有擦除'],
  'sub.lifeWait': ['after the cache settles', '等缓存进入稳态'],
  'sub.lifeIdle': ['no recent erases', '最近没有擦除'],
  'unit.max': ['max', '最大'],
  'unit.years': ['years', '年'],
  'unit.day': ['day', '天'],
  'clock.days': ['{d}d', '{d} 天'],
  'unit.days': ['days', '天'],
  'unit.hours': ['hours', '小时'],
  'cap.line': ['{v}% valid · {i}% awaiting erase · {o}% open · {f}% free', '有效 {v}% · 待擦除 {i}% · 未写满 {o}% · 空闲 {f}%'],
  'cap.title': [
    'Valid KV; pages that need an erase before reuse (invalid pages and the unwritten ends of closed blocks); the unwritten ends of open blocks, which only the writes they are open for can fill; erased blocks',
    '有效 KV；要先擦除才能再用的页（无效页和已关闭 block 末尾没写的页）；打开中的 block 末尾还没写的页，只有该 block 所属的写入能用；已擦除的 block',
  ],
  'legend.blocks': ['Blocks', 'Block'],
  'legend.structure': ['Structure', '结构'],
  'legend.weights': ['Weights', '权重'],
  'legend.valid': ['Valid KV', '有效 KV'],
  'legend.invalid': ['Invalid KV', '无效 KV'],
  'legend.writing': ['Being written', '正在写入'],
  'legend.free': ['Free', '空闲'],
  'legend.compute': ['Compute', '计算'],
  'legend.sram': ['SRAM', 'SRAM'],
  'legend.ucie': ['Links and PHYs', '链路与 PHY'],
  'legend.tsv': ['Signal TSV', '信号 TSV'],
  'legend.wearTitle': ['Erases per block (log scale)', '每块擦除次数（对数刻度）'],
  'legend.wearNote': ['Weight blocks that were never erased are grey: refresh is not modelled, and only TAMER’s rotation moves weights.', '从没擦过的权重 block 显示为灰色：仿真不含数据刷新，只有 TAMER 的轮换会搬动权重。'],
  'mc.note': ['Simulated, not measured. Rates are per simulated second.', '仿真结果，不是实测。速率按仿真时间计。'],

  /* ---- inspector ---- */
  'insp.simplified': ['Simplified here', '这里做了简化'],
  'insp.sources': ['Sources', '出处'],
  'insp.focus': ['Focus', '对准'],
  'occ.pages.die': ['Pages on this die', '这层 die 上的页'],
  'occ.pages.dieN': ['Pages on this die and the {n} it is interleaved with', '这层 die 及与它交织的 {n} 层上的页'],
  'occ.pages.stack': ['Pages on this stack', '这个堆叠上的页'],
  'occ.weights': ['Weights', '权重'],
  'occ.valid': ['Valid KV', '有效 KV'],
  'occ.invalid': ['Awaiting erase', '待擦除'],
  'occ.free': ['Free', '空闲'],
  'occ.sub': ['Block rows being written: {open} · erases per block: mean {mean}, max {max}', '正在写入的 block 行：{open} 个 · 每块擦除次数：平均 {mean}，最大 {max}'],
  'occ.note': ['Simulated: {model}, {workload}, {policy}.', '仿真条件：{model}，{workload}，{policy}。'],
  'toast.skipped': ['Simulated {h} hours', '已仿真 {h} 小时'],

  /* ---- components ---- */
  'side.west': ['west', '西侧'],
  'side.east': ['east', '东侧'],
  'comp.stack.name': ['HBF stack {s}', 'HBF 堆叠 {s}'],
  'comp.stack.role': ['{side} side · 16 core dies on a base die', '{side} · base die 上叠 16 层 core die'],
  'comp.base.name': ['Base die', 'Base die'],
  'comp.base.role': ['stack {s} · logic die on the interposer', '堆叠 {s} · 中介层上的逻辑 die'],
  'comp.phy.name': ['UCIe PHY (16 modules)', 'UCIe PHY（16 个模块）'],
  'comp.phy.role': ['stack {s} · one x64 module per host channel', '堆叠 {s} · 每个主机通道一个 x64 模块'],
  'comp.ctrl.name': ['Channel controllers', '通道控制器'],
  'comp.ctrl.role': ['stack {s} · scheduling, ECC, write accumulation', '堆叠 {s} · 调度、ECC、写聚合'],
  'comp.sram.name': ['Base-die SRAM', 'Base die SRAM'],
  'comp.sram.role': ['stack {s} · 40 MB staging and scratchpad', '堆叠 {s} · 40 MB 暂存与 scratchpad'],
  'comp.landing.name': ['NAND-side PHY', 'NAND 侧 PHY'],
  'comp.landing.role': ['stack {s} · TSV landing for the core dies', '堆叠 {s} · core die 的 TSV 落点'],
  'comp.debug.name': ['Test & debug', '测试与调试'],
  'comp.debug.role': ['stack {s} · DA port, TSV repair, IEEE 1500/1149.1, BIST', '堆叠 {s} · DA 端口、TSV 修复、IEEE 1500/1149.1、BIST'],
  'comp.die.name': ['Core die {d}', 'Core die {d}'],
  'comp.die.role': ['stack {s} · host channel {c} · 32 planes', '堆叠 {s} · 主机通道 {c} · 32 个 plane'],
  'comp.tsv.name': ['Signal TSVs', '信号 TSV'],
  'comp.tsv.role': ['stack {s} · centre strip (sampled)', '堆叠 {s} · 中间信号带（抽样画）'],
  'comp.tsvPower.name': ['Power TSVs', '电源 TSV'],
  'comp.tsvPower.role': ['stack {s} · supply columns along both long edges (sampled)', '堆叠 {s} · 沿两条长边的供电柱（抽样画）'],
  'comp.gpu.name': ['GPU die', 'GPU die'],
  'comp.gpu.role': ['GH100-class · circuits seen through the silicon', 'GH100 级 · 透过体硅看电路'],
  'comp.bulk.name': ['Bulk silicon', '体硅'],
  'comp.bulk.role': ['the back of a flip-chip die', '倒装芯片的背面'],
  'comp.gpc.name': ['GPC {g}', 'GPC {g}'],
  'comp.gpc.role': ['{t} TPCs · {s} SMs', '{t} 个 TPC · {s} 个 SM'],
  'comp.l2.name': ['L2 cache', 'L2 缓存'],
  'comp.l2.role': ['{m} MB enabled, in two partitions', '启用 {m} MB，分两个分区'],
  'comp.gpuPhy.name': ['HBF PHY {s}', 'HBF PHY {s}'],
  'comp.gpuPhy.role': ['16 UCIe modules facing stack {s}', '16 个 UCIe 模块，正对堆叠 {s}'],
  'comp.mc.name': ['Memory controller {s}', '存储控制器 {s}'],
  'comp.mc.role': ['drives stack {s}’s 16 host channels', '驱动堆叠 {s} 的 16 个主机通道'],
  'comp.nvlink.name': ['NVLink', 'NVLink'],
  'comp.nvlink.role': ['18 links to other GPUs', '连向其他 GPU 的 18 条链路'],
  'comp.host.name': ['Host interface', '主机接口'],
  'comp.host.role': ['PCIe · where requests enter', 'PCIe · 请求从这里进来'],
  'comp.interposer.name': ['Silicon interposer', '硅中介层'],
  'comp.interposer.role': ['wiring between the GPU and six HBF stacks', 'GPU 与六个 HBF 堆叠之间的走线'],
  'comp.substrate.name': ['Package substrate', '封装基板'],
  'comp.substrate.role': ['organic substrate with decoupling capacitors', '有机基板与去耦电容'],
  'comp.ucie.name': ['UCIe links {s}', 'UCIe 链路 {s}'],
  'comp.ucie.role': ['16 host channels · GPU to stack {s}', '16 个主机通道 · GPU 到堆叠 {s}'],

  /* ---- history, CSV, share ---- */
  'spark.title': ['From 00:00:00 to {t}: lowest {lo}, highest {hi}', '从 00:00:00 到 {t}：最低 {lo}，最高 {hi}'],
  'mc.spark': [
    'Each tile’s line runs from the start of the run to now, on simulated time; its own scale starts at zero (write amplification at 1). The band under the capacity bar is the same four shares over time.',
    '每个格子里的细线是从开始到现在的走势，横轴是仿真时间，纵轴从 0 起（写放大从 1 起）。容量条下面的色带是同样四种占比随时间的变化。',
  ],
  'caphist.aria': ['KV capacity shares over time', 'KV 容量占比随时间的变化'],
  'caphist.title': ['From 00:00:00 to {t}, top to bottom: valid, awaiting erase, open, free', '从 00:00:00 到 {t}，自上而下：有效、待擦除、未写满、空闲'],
  'csv': ['CSV', 'CSV'],
  'csv.title': ['Download every metric over the run as CSV, with the compared policy if any', '把整段运行的各项指标导出为 CSV（有对比策略时一并导出）'],
  'tb.share': ['Share', '分享'],
  'tb.share.title': ['Copy a link to this scenario, view and simulated time', '复制链接：带上当前场景、视图和仿真时间'],
  'share.prompt': ['Copy this link:', '复制这个链接：'],
  'toast.shared': ['Link copied{t}', '链接已复制{t}'],
  'toast.sharedAt': [' · opens after replaying {h} simulated hours', '，打开时会先重放 {h} 小时仿真'],

  /* ---- comparison ---- */
  'f.compare': ['Compare', '对比'],
  'cmp.none': ['No comparison', '不对比'],
  'cmp.title': ['Policy comparison', '策略对比'],
  'cmp.swap': ['Show B', '看 B'],
  'cmp.swap.title': ['Show B in 3D and compare it with A', '在 3D 里显示 B，改拿 A 来对比'],
    'cmp.note': [
    'Both runs see the same requests (same seed and load); only the allocation policy differs. The 3D view shows A. Solid line A, dashed B, on one scale; the better value is marked when they differ by more than 2%.',
    '两边收到的是同一串请求（相同的随机种子和负载），只有分配策略不同。3D 视图显示 A。实线是 A、虚线是 B，共用一个纵轴；两边相差超过 2% 时，标出更好的一边。',
  ],
  'cmp.behind': ['B is catching up: at {t} of {a}; A waits for it', 'B 正在追上 A：已到 {t}，A 在 {a}；A 先暂停等它'],
  'toast.cmpBehind': ['B is still catching up with A', 'B 还没追上 A'],
  'cmp.waf': ['Write amplification', '写放大'],
  'cmp.waf.title': ['Pages programmed per page of KV the model produced, since the start', '从开始到现在，每写一页 KV 实际编程的页数'],
  'cmp.gc': ['GC copies', 'GC 搬运'],
  'cmp.gc.title': ['Valid pages copied by garbage collection, about a 5-minute average', '垃圾回收搬运的有效页，约 5 分钟平均'],
  'cmp.erases': ['Erases', '擦除'],
  'cmp.erases.title': ['Block rows erased per second, about a 5-minute average', '每秒擦除的 block 行数，约 5 分钟平均'],
  'cmp.wear': ['Most erases', '擦除最多'],
  'cmp.wear.title': ['Erase count of the most-erased KV block', '擦除次数最多的 KV block 的擦除次数'],
  'cmp.life': ['Projected life', '预计寿命'],
  'cmp.life.title': ['When the most-erased block would reach its P/E limit, as in the Live panel', '擦除最多的 block 何时达到 P/E 上限，算法同实时指标'],
  'cmp.lifeWait': ['…', '…'],
  'cmp.lifeWait.title': ['Still measuring: the projection starts two simulated hours after the cache has been written over twice', '还在测量：KV 缓存被写满两遍后，再过两小时仿真时间才开始推算'],
  'cmp.valid': ['Valid KV', '有效 KV'],
  'cmp.valid.title': ['Share of KV capacity holding valid pages', 'KV 容量中有效页的占比'],
  'cmp.open': ['Open tails', '未写满'],
  'cmp.open.title': ['Share of KV capacity in the unwritten ends of open blocks', 'KV 容量中卡在开着的 block 未写部分的占比'],
  'cmp.tpot': ['TPOT', 'TPOT'],
  'cmp.tpot.title': ['Time per output token, about a 20-second average', '每个输出 token 的时间，约 20 秒平均'],
  'cmp.tok': ['Output, tok/s', '输出吞吐，tok/s'],
  'cmp.tok.title': ['Output tokens per second', '每秒输出的 token 数'],
  'cmp.dropped': ['Turned away', '被拒请求'],
  'cmp.dropped.title': ['Requests turned away because the queue was full, since the start', '从开始到现在，因排队已满被拒绝的请求数'],

  /* ---- followed session ---- */
  'fol.title': ['Follow a session', '跟踪会话'],
  'fol.intro': [
    'Pick a session and watch where its KV lies: its blocks light up in 3D and every other block dims. The busiest session with the most turns still ahead is picked first.',
    '挑一个会话，看它的 KV 落在哪些 block 里：3D 中它的 block 被点亮，其余 block 变暗。优先挑后面轮次最多、正在处理的会话。',
  ],
  'fol.start': ['Follow', '开始跟踪'],
  'fol.start.title': ['Follow a session and highlight its blocks', '跟踪一个会话，高亮它的 block'],
  'fol.next': ['Another', '换一个'],
  'fol.next.title': ['Follow a different session', '改为跟踪另一个会话'],
  'fol.locate': ['Find', '定位'],
  'fol.locate.title': ['Pull out the die that holds its KV', '把存放它 KV 的 die 抽出来看'],
  'fol.stop.title': ['Stop following', '停止跟踪'],
  'fol.blocks.aria': ['Blocks holding its KV', '存放它 KV 的 block'],
  'fol.head1': ['Session #{id} · stack {s}, die {d}', '会话 #{id} · 堆叠 {s}，die {d}'],
  'fol.headN': ['Session #{id} · stack {s}, dies {d}', '会话 #{id} · 堆叠 {s}，die {d}'],
  'fol.turn': ['Turn {i} of {n}', '第 {i}/{n} 轮'],
  'fol.phase.queued': ['queued, {n} prompt tokens to prefill', '排队中，待 prefill {n} 个 token'],
  'fol.phase.prefill': ['prefilling, {n} tokens left', 'prefill 中，还剩 {n} 个 token'],
  'fol.phase.decode': ['decoding, {n} tokens left', '解码中，还要生成 {n} 个 token'],
  'fol.idle': ['done; the next turn arrives in {t}', '已完成，下一轮 {t} 后到达'],
  'fol.done': ['all turns done; its KV stays until evicted', '全部轮次已完成，KV 留到被淘汰为止'],
  'fol.evicted': ['evicted; the next turn, in {t}, prefills its whole context again', '已被淘汰；下一轮 {t} 后到达，要重新 prefill 全部上下文'],
  'fol.gone': ['evicted after its last turn', '最后一轮后已被淘汰'],
  'fol.ctx': ['Context', '上下文'],
  'fol.tokens': ['{n} tokens', '{n} 个 token'],
  'fol.kv': ['KV in flash', '闪存中的 KV'],
  'fol.kvv': ['{b} in {n} blocks', '{b}，分布在 {n} 个 block'],
  'fol.kvv1': ['{b} in 1 block', '{b}，在 1 个 block 里'],
  'fol.sram': ['Still in SRAM', '仍在 SRAM'],
  'fol.label': ['Lifetime label', '寿命标签'],
  'fol.labelv': ['#{k} ({m}-minute window of its first turn)', '#{k}（首轮所在的 {m} 分钟窗口）'],
  'fol.evictions': ['Times evicted', '被淘汰次数'],
  'fol.share': ['Of the valid pages in these blocks, {p}% are its own.', '这些 block 的有效页里，{p}% 是它自己的。'],
  'fol.blk': ['Block {b}: {m} pages its own · {o} valid of other sessions · {i} invalid · {u} unwritten', 'block {b}：本会话 {m} 页 · 其他会话有效 {o} 页 · 无效 {i} 页 · 未写 {u} 页'],
  'fol.blk.open': ['Block {b}, being written: {m} pages its own · {o} valid of other sessions · {i} invalid · {u} not yet written', 'block {b}，正在写入：本会话 {m} 页 · 其他会话有效 {o} 页 · 无效 {i} 页 · 尚未写 {u} 页'],
  'fol.more': ['and {n} more blocks', '另有 {n} 个 block'],
  'fol.note.shared': [
    'Each bar is one block: its pages, then other sessions’ valid pages, invalid pages and unwritten pages. In arrival order a session shares its blocks with whatever arrived alongside it.',
    '每根条是一个 block：依次是本会话的页、其他会话的有效页、无效页和未写的页。按到达顺序写时，会话和同时到达的其他会话混在同一批 block 里。',
  ],
  'fol.note.label': [
    'Each bar is one block: its pages, then other sessions’ valid pages, invalid pages and unwritten pages. Under lifetime labels it shares blocks only with sessions that started in the same window.',
    '每根条是一个 block：依次是本会话的页、其他会话的有效页、无效页和未写的页。按寿命标签放置时，它只和同一窗口内开始的会话共用 block。',
  ],
  'fol.note.tail': [
    'Each bar is one block: its pages, then other sessions’ valid pages, invalid pages and unwritten pages. Under TAMER its full blocks are its own; only a tail block is shared, with sessions that were active at about the same time.',
    '每根条是一个 block：依次是本会话的页、其他会话的有效页、无效页和未写的页。TAMER 下它写满的 block 都是自己的，只有尾块和差不多同时活跃的会话共用。',
  ],
  'fol.note.session': [
    'Each bar is one block: its pages, then other sessions’ valid pages, invalid pages and unwritten pages. With blocks per session nobody else writes to them, so evicting it erases them without copying.',
    '每根条是一个 block：依次是本会话的页、其他会话的有效页、无效页和未写的页。会话独占时别人不会写进它的 block，淘汰时直接擦除，不用搬页。',
  ],
  'toast.noSession': ['No session holds KV yet', '还没有会话在闪存里存 KV'],
  'tip.mine': ['Followed session: {m} of its {v} valid pages', '跟踪的会话：占其中 {v} 个有效页里的 {m} 页'],

  /* ---- package configuration and HBM ---- */
  'f.memory': ['Package', '封装'],
  'mem.hbf': ['6 HBF (HBFlex)', '6 个 HBF（HBFlex）'],
  'mem.hbm1': ['1 HBM + 5 HBF (FlashAccel)', '1 HBM + 5 HBF（FlashAccel）'],
  'mem.hbf.note': [
    'All memory is flash: weights and KV share the six HBF stacks, with base-die SRAM in front (HBFlex).',
    '全部是闪存：权重和 KV 共用六个 HBF 堆叠，前面有 base die 的 SRAM（HBFlex）。',
  ],
  'mem.hbm1.note': [
    'FlashAccel’s CLI configuration: stack 5 becomes an HBM3e stack ({g} GB, 0.8 TB/s, as on an H200), so the flash shrinks by a sixth. At most {kv} GB of the HBM holds KV, the share DASH keeps (§VI-F); the rest is for activations.',
    'FlashAccel 的 CLI 配置：堆叠 5 换成一个 HBM3e 堆叠（{g} GB、0.8 TB/s，与 H200 的一样），闪存少了六分之一。HBM 里最多 {kv} GB 放 KV，比例取自 DASH（§VI-F），其余留给激活值。',
  ],
  'f.hbmRole': ['HBM holds', 'HBM 放什么'],
  'role.scratch': ['Activations only', '只放中间数据'],
  'role.decode': ['DASH: decode KV', 'DASH：解码 KV'],
  'role.writeback': ['Write-back buffer', '按用户攒块再写'],
  'role.scratch.detail': [
    'All KV goes to flash; the HBM holds activations and other intermediate data, as in Son et al.’s HBF configuration (one HBM stack, the rest HBF), which keeps them off flash because they would multiply its writes.',
    'KV 全部写进闪存；HBM 只放激活值等中间数据，同 Son 等人的 HBF 配置（一个 HBM 堆叠，其余是 HBF）：中间数据要是写进闪存，写入量会成倍增加。',
  ],
  'role.decode.detail': [
    'DASH (§V-A): prefill KV is written straight to flash; decode KV collects in HBM, and once HBM holds its KV budget the oldest decode KV is spilled to flash a whole stripe at a time. Evicting a session frees its HBM KV without writing it.',
    'DASH（§V-A）：prefill 的 KV 直接写进闪存；解码 KV 先放在 HBM，HBM 里的 KV 到上限后，把最旧的解码 KV 按整条 stripe 刷到闪存。淘汰会话时，它在 HBM 里的 KV 直接丢掉，不用写。',
  ],
  'role.writeback.detail': [
    'Park et al.’s buffered write-back (IEEE CAL 2026): each session’s new KV, prefill and decode, collects in HBM and is written to flash a whole erase block at a time. With one HBM stack the buffers outgrow the budget; the oldest then spill their whole stripes early (this simulator’s rule).',
    'Park 等人的缓冲回写（IEEE CAL 2026）：每个会话新产生的 KV（prefill 和解码）先在 HBM 里攒着，攒满一个擦除块再整块写进闪存。只有一个 HBM 堆叠时，缓冲区总量会超过上限，这时最旧的缓冲区提前按整条 stripe 刷出（这条规则是本仿真定的）。',
  ],
  'hbm.title': ['KV in HBM against its KV budget, and KV moved from HBM to flash, about a 5-minute average', 'HBM 中的 KV 与其上限，以及从 HBM 刷到闪存的 KV（约 5 分钟平均）'],
  'hbm.line': ['HBM: {u} of {b} GB KV · to flash {s}', 'HBM：KV {u} / {b} GB · 刷到闪存 {s}'],
  'hbm.lineScratch': ['HBM: activations only, no KV', 'HBM：只放中间数据，不放 KV'],
  'hbm.readout': ['KV {u} GB', 'KV {u} GB'],
  'comp.hbm.name': ['HBM stack {s}', 'HBM 堆叠 {s}'],
  'comp.hbm.role': ['HBM3e · {d} DRAM dies · {g} GB', 'HBM3e · {d} 层 DRAM die · {g} GB'],
  'comp.hbmBus.name': ['HBM interface {s}', 'HBM 接口 {s}'],
  'comp.hbmBus.role': ['1,024 bits in 16 channels · GPU to HBM stack {s}', '1024 位、16 个通道 · GPU 到 HBM 堆叠 {s}'],
  'comp.hbmPhy.name': ['HBM PHY {s}', 'HBM PHY {s}'],
  'comp.hbmPhy.role': ['the GPU end of HBM stack {s}’s interface', 'HBM 堆叠 {s} 接口在 GPU 一侧的 PHY'],
  'comp.hbmMc.name': ['HBM controller {s}', 'HBM 控制器 {s}'],
  'comp.hbmMc.role': ['drives HBM stack {s}’s 16 channels', '驱动 HBM 堆叠 {s} 的 16 个通道'],

  /* ---- trail and search ---- */
  'trail.aria': ['Where you are', '当前位置'],
  'trail.package': ['Package', '封装'],
  'trail.block': ['Block {b}', 'Block {b}'],
  'trail.back': ['Back out to {name}', '退回到{name}'],
  'trail.hint.top': ['Click the GPU or a stack to zoom in', '点击 GPU 或任一堆叠，放大看细节'],
  'trail.hint.stack': ['Click a die to pull it out · Esc back', '点一层 die 把它抽出来 · Esc 返回'],
  'trail.hint.die': ['Click a block for its pages · ↑ ↓ other dies · Esc back', '点一个 block 逐页查看 · ↑ ↓ 换层 · Esc 返回'],
  'trail.hint.block': ['Click a page to follow its session · ← → other blocks · Esc back', '点一页跟踪它的会话 · ← → 换 block · Esc 返回'],
  'trail.hint.gpu': ['Click a GPC, the L2 cache or a PHY · Esc back', '点 GPC、L2 缓存或 PHY 看细节 · Esc 返回'],
  'trail.hint.other': ['Esc steps back out', 'Esc 返回上一级'],
  'tb.search': ['Search', '搜索'],
  'tb.search.title': ['Find a part by name (/)', '按名称查找部件（/）'],
  'search.aria': ['Find a part', '查找部件'],
  'search.placeholder': ['GPU, die 9, SRAM, UCIe …', 'GPU、die 9、SRAM、UCIe …'],
  'search.hint': ['Type a name; Enter flies to the first match.', '输入名称，回车飞到第一个结果。'],
  'search.none': ['Nothing by that name', '没有这个名字的部件'],

  'rate.skipping': ['fast-forwarding to hour {h}', '快进到第 {h} 小时'],

  /* ---- wear histogram ---- */
  'sec.wearHist': ['Wear distribution', '磨损分布'],
  'hist.aria': ['Number of blocks at each erase count', '各擦除次数上的 block 数'],
  'hist.axis': ['0 … {max} erases', '0 … {max} 次擦除'],
  'hist.title': ['Erase counts of every block that can wear: KV blocks, and weight blocks once rotation involves them. Click a bar to light up its blocks in 3D.', '所有会磨损的 block 的擦除次数：KV block，以及参与轮换后的权重 block。点一根柱子，在 3D 里点亮对应的 block。'],
  'hist.bar1': ['{lo} erases: {n} block rows ({p}%). Click to show them in 3D.', '擦除 {lo} 次：{n} 个 block 行（{p}%）。点击在 3D 里显示。'],
  'hist.barN': ['{lo}–{hi} erases: {n} block rows ({p}%). Click to show them in 3D.', '擦除 {lo}–{hi} 次：{n} 个 block 行（{p}%）。点击在 3D 里显示。'],
  'hist.none': ['No block erased yet', '还没有 block 被擦除'],
  'hist.line': ['most ÷ mean {r} · spread (CV) {cv}', '最多 ÷ 平均 {r} · 离散系数 {cv}'],
  'hist.lineRot': ['most ÷ mean {r} · spread (CV) {cv} · {n} weight blocks rotated', '最多 ÷ 平均 {r} · 离散系数 {cv} · 已轮换 {n} 个权重 block'],

  /* ---- block scope ---- */
  'scope.pinHint': ['Click a block on this die, up close, to see it page by page.', '镜头拉近后点这层 die 上的一个 block，可以逐页查看。'],
  'scope.title': ['Block {b} · stack {s}, die {d}', 'Block {b} · 堆叠 {s}，die {d}'],
  'scope.close': ['Unpin this block', '取消固定这个 block'],
  'scope.aria': ['Pages of block {b}, in write order', 'block {b} 的各页，按写入顺序'],
  'scope.erases': ['erased {n} times', '已擦除 {n} 次'],
  'scope.st.weights': ['Holds weights', '存放权重'],
  'scope.st.free': ['Erased, free', '已擦除，空闲'],
  'scope.st.closed': ['Written to the end', '已写满'],
  'scope.st.session': ['Being written by session #{s}', '会话 #{s} 正在写'],
  'scope.st.label': ['Open for lifetime label #{k} ({m}-minute window)', '开给寿命标签 #{k}（{m} 分钟窗口）'],
  'scope.st.gc': ['Open for GC copies', '开给 GC 搬运'],
  'scope.st.released': ['A released tail block, waiting for the next request', '让出的尾块，等下一个请求来写'],
  'scope.st.log': ['The open block of the shared log', '共用日志正在写的 block'],
  'scope.hint': ['Hover a page to see whose it is; click a valid page to follow its session.', '鼠标移到某一页上看它属于谁；点一个有效页，跟踪它的会话。'],
  'scope.page.unwritten': ['Page {i}: not written yet', '第 {i} 页：还没写'],
  'scope.page.invalid': ['Page {i}: invalid, its session was evicted', '第 {i} 页：无效，所属会话已被淘汰'],
  'scope.page.valid': ['Page {i}: valid KV of session #{s} (click to follow)', '第 {i} 页：会话 #{s} 的有效 KV（点击跟踪）'],
  'scope.page.followed': ['Page {i}: valid KV of the followed session #{s}', '第 {i} 页：正在跟踪的会话 #{s} 的有效 KV'],
  'scope.page.unknown': ['Page {i}: written', '第 {i} 页：已写入'],
  'scope.sum': ['{v} valid pages of {n} sessions · {i} invalid · {u} unwritten', '有效 {v} 页，属于 {n} 个会话 · 无效 {i} 页 · 未写 {u} 页'],
  'scope.sum.counts': ['{v} valid · {i} invalid · {u} unwritten', '有效 {v} 页 · 无效 {i} 页 · 未写 {u} 页'],
  'scope.sum.weights': ['All {n} pages hold weights', '{n} 页全部存放权重'],
  'scope.lg.valid': ['valid (tone changes with the session)', '有效（换会话时深浅交替）'],
  'scope.lg.followed': ['followed session', '跟踪的会话'],
  'scope.lg.invalid': ['invalid', '无效'],
  'scope.lg.unwritten': ['unwritten', '未写'],
  'scope.note': [
    'Pages run left to right, top to bottom, in the order they were programmed. One square is one page number on all {p} planes of this block row ({kb} KiB), which the simulator programs together.',
    '页按编程顺序从左到右、从上到下排列。一格是这个 block 行所有 {p} 个 plane 上的同一个页号（共 {kb} KiB），仿真里它们一起编程。',
  ],
  'scope.note.weights': ['Weights are written once when the model loads and read on every token.', '权重在加载模型时写入一次，之后每个 token 都要读。'],
  'scope.note.untracked': ['Page owners are recorded only for the run shown in 3D on a desktop screen; this run has counts only, drawn valid first.', '只有桌面屏幕上 3D 显示的那次运行会记录每页属于谁；这次运行只有计数，图里先画有效页。'],
  'toast.sessionGone': ['That session is no longer in the cache', '这个会话已经不在缓存里了'],

  /* ---- classic FTL policies ---- */
  'pol.costbenefit.short': ['Log + cost-benefit GC', '日志 + 收益成本比 GC'],
  'pol.costbenefit.detail': [
    'The same log, but GC copies out the block with the largest (1 − u) × age ÷ (1 + u), where u is its valid share and age the time since it was written: the cleaner of Rosenblum and Ousterhout’s log-structured file system (1992), which prefers old blocks because their remaining data are likely to stay. KV dies roughly in the order it was written, so here it behaves much like greedy.',
    '还是同一个日志，但 GC 搬的是 (1 − u) × 年龄 ÷ (1 + u) 最大的 block，u 是有效页占比，年龄是写满后经过的时间。这是 Rosenblum 和 Ousterhout 的日志结构文件系统（1992）里的清理策略：偏向老的 block，因为里面剩下的数据多半还会留着。KV 大致按写入顺序失效，所以这里它和贪心差别不大。',
  ],
  'pol.fifo.short': ['Log + FIFO GC', '日志 + 先进先出 GC'],
  'pol.fifo.detail': [
    'The log is cleaned as a circular log: GC always takes the block written longest ago, copying out whatever is still valid, even when a younger block is entirely invalid. Blocks less than a quarter stale are skipped, as in the other rules. All blocks are erased in turn, which evens wear out without any wear leveling.',
    '把日志当环形日志来清理：GC 总是取最早写满的 block，还有效的页就搬走，哪怕更新的 block 已经整块无效。和其他规则一样，无效页不到四分之一的 block 跳过。所有 block 轮流被擦，不做磨损均衡也比较均匀。',
  ],
  'pol.dchoices.short': ['Log + d-choices GC', '日志 + d 选一 GC'],
  'pol.dchoices.detail': [
    'GC draws d = 10 blocks at random and copies out the one with the fewest valid pages (Van Houdt, SIGMETRICS 2013): close to greedy’s write amplification without keeping every block sorted, and the random draw spreads erases.',
    'GC 随机抽 d = 10 个 block，搬其中有效页最少的那个（Van Houdt，SIGMETRICS 2013）：不用给所有 block 排序，写放大接近贪心，随机抽取也让擦除更分散。',
  ],
  'pol.swl.short': ['Log + SSD wear leveling', '日志 + SSD 磨损均衡'],
  'pol.swl.detail': [
    'Greedy GC with the two wear-leveling steps of a conventional SSD. Dynamic: a write takes the least erased free block. Static: cold data, here the weights, is moved onto a worn block once that block is 16 erases ahead (threshold-triggered static wear leveling, as surveyed by Gal and Toledo, 2005, and in Chang et al., DAC 2007; the threshold and the 10-minute check are this simulator’s choice). Compare with TAMER’s rotation, which swaps a fixed four blocks per plane once a day.',
    '贪心 GC，加上传统 SSD 的两步磨损均衡。动态：写入时取擦除最少的空块。静态：某个 block 比存冷数据（这里是权重）的 block 多擦 16 次时，把冷数据搬到这个磨损多的 block 上（阈值触发的静态磨损均衡，见 Gal 和 Toledo 2005 年的综述及 Chang 等 DAC 2007；阈值和每 10 分钟检查一次是本仿真定的）。可以和 TAMER 的轮换对比：TAMER 每天固定每个 plane 换四个 block。',
  ],

  /* ---- eviction ---- */
  'f.evict': ['Eviction', '淘汰'],
  'evict.lru': ['Least recently used', '最久未使用（LRU）'],
  'evict.fifo': ['First cached, first out', '先进先出（FIFO）'],
  'evict.reuse': ['By reuse probability', '按复用概率（Wang 等）'],
  'evict.lru.detail': [
    'When valid KV passes 90% of capacity, the sessions unused for longest lose their KV first, down to 85% (HBFlex §5.4).',
    '有效 KV 超过容量的 90% 时，最久没用的会话先被淘汰，直到降到 85%（HBFlex §5.4）。',
  ],
  'evict.fifo.detail': [
    'Sessions lose their KV in the order it was first cached, however recently they were used: one of the standard policies Wang et al. compare against. KV then dies in the order it was written, so whole blocks go stale together and GC copies less.',
    '按 KV 最初缓存的先后顺序淘汰，不管最近用没用过。这是 Wang 等人拿来对比的标准策略之一。这样 KV 按写入顺序失效，整块整块地变无效，GC 要搬的页更少。',
  ],
  'evict.reuse.detail': [
    'The workload-aware policy of Wang et al. (USENIX ATC 2025), whose traces drive this simulator. Sessions are grouped by how many turns they have had; the chance of reuse in the near future is F(t + life) − F(t), with t the time since last use and F an exponential fitted to the group; the session with the lowest chance goes first. A one-turn chat is less likely to return than a ten-turn one that has been idle just as long. Here F is fitted to the trace’s own turn counts and gaps, life is the 90th-percentile gap, and a session’s KV is evicted whole. The paper’s gain is with a cache about the size of the GPU’s HBM; with terabytes of flash nearly every returning conversation finds its KV under any policy (see “KV reused” in the Live panel).',
    'Wang 等人（USENIX ATC 2025）的负载感知策略，本仿真用的 trace 就出自这篇论文。会话按已有的轮数分组；近期被复用的概率是 F(t + life) − F(t)，t 是距上次使用的时间，F 是对这一组拟合的指数分布；概率最低的会话先淘汰。同样闲置这么久，只聊过一轮的会话比聊了十轮的更不可能回来。这里 F 按 trace 自身的轮数和间隔分布拟合，life 取间隔的 90 分位，会话的 KV 整个淘汰。论文里的收益是在缓存只有 GPU 的 HBM 那么大时测到的；闪存有几个 TB，不管用哪种策略，几乎每个回来的对话都能找到自己的 KV（见实时指标里的“KV 复用”）。',
  ],

  /* ---- tour ---- */
  'tour.prev': ['Back', '上一站'],
  'tour.next': ['Next', '下一站'],
  'tour.end': ['End tour', '结束导览'],
  'tour.done': ['Done', '完成'],
  'tour.step': ['{i} of {n}', '第 {i} 站，共 {n} 站'],
}
