import * as THREE from 'three'
import { HBM, MEMORY } from '../core/hbf-spec'
import { t } from '../core/i18n'
import { surface, themed } from '../core/theme'
import type { SceneState, WorldContext, WorldModule } from '../core/types'
import { MM, STACK, STACK_SITES, umToY } from './layout'

/* ============================================================================
 * HBM STACK — the DRAM stack of a hybrid package.
 *
 * FlashAccel's CLI configuration replaces one of the six HBF stacks with an
 * HBM stack (FlashAccel §7.1). It stands on the last site, so the HBF stacks
 * keep sites 0-4 and their die numbering. It is a base die and eight DRAM
 * dies (an HBM3e 24 GB stack), drawn at the 11 x 11 mm footprint of an HBM3e
 * cube on the GPU-facing half of the site and at JEDEC's 720 µm height.
 *
 * Each DRAM die's top shows its floor plan: a centre strip of TSVs and
 * periphery, and 16 channels of 4 bank groups x 4 banks. KV in HBM is drawn
 * as a uniform tint over every bank, in the valid-KV colour: HBM interleaves
 * addresses across all channels and banks, so stored KV is spread over all of
 * them rather than filling some first.
 * ==========================================================================*/

export interface HbmModule extends WorldModule {
  /** KV bytes in HBM and its KV budget, for the tint */
  setFill(used: number, budget: number): void
}

/** The site the HBM stack takes in a hybrid package. */
export const HBM_SITE = MEMORY.hbm1.hbfStacks

const FOOT_MM = 11

export function createHbmStack(ctx: WorldContext): HbmModule {
  const group = new THREE.Group()
  group.name = 'hbm'
  const site = STACK_SITES[HBM_SITE]
  const len = FOOT_MM * MM
  const wid = Math.min(STACK.width, FOOT_MM * MM)
  // the GPU-facing half of the site, so its PHY edge meets the same lanes
  const cx = site.phyEdgeX - site.inward * (len / 2)

  /* ---- floor-plan texture -------------------------------------------------- */
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 512
  const g2 = canvas.getContext('2d')!
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  let colors = { bank: '#2a3346', bankEdge: '#1a2130', strip: '#3a4252', kv: '#3d8be6', base: '#111722' }
  let fill = 0
  let painted = -1

  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`
  function mix(a: string, b: string, k: number): string {
    const pa = parseInt(a.slice(1), 16)
    const pb = parseInt(b.slice(1), 16)
    const ch = (s: number) => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * k)
    return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`
  }

  function paint(): void {
    const W = canvas.width
    const H = canvas.height
    g2.fillStyle = colors.base
    g2.fillRect(0, 0, W, H)
    // centre strip: TSVs and periphery, along the GPU-facing axis
    const strip = H * 0.12
    g2.fillStyle = colors.strip
    g2.fillRect(0, H / 2 - strip / 2, W, strip)
    g2.fillStyle = colors.bankEdge
    for (let i = 0; i < 48; i++) {
      const x = W * 0.03 + (i / 47) * W * 0.94
      g2.fillRect(x - 2, H / 2 - 3, 4, 6)
    }
    // 16 channels: 4 along the die x 2 rows on each side of the strip
    const bank = mix(colors.bank, colors.kv, Math.min(1, fill) * 0.85)
    const pad = W * 0.025
    const cw = (W - 2 * pad) / 4
    const ch = (H / 2 - strip / 2 - 2 * pad) / 2
    for (let side = 0; side < 2; side++) {
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 4; col++) {
          const x0 = pad + col * cw
          const y0 = side === 0 ? pad + row * ch : H / 2 + strip / 2 + pad + row * ch
          g2.fillStyle = colors.bankEdge
          g2.fillRect(x0 + 3, y0 + 3, cw - 6, ch - 6)
          // 4 bank groups x 4 banks
          const bw = (cw - 14) / 4
          const bh = (ch - 14) / 4
          g2.fillStyle = bank
          for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) g2.fillRect(x0 + 7 + i * bw + 1, y0 + 7 + j * bh + 1, bw - 2, bh - 2)
        }
      }
    }
    tex.needsUpdate = true
    painted = fill
  }

  const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.2 })
  // lighter than the gaps between them, so the eight dies read as layers
  const side = surface({ color: 'seal', roughness: 0.45, metalness: 0.45 })
  const bottom = surface({ color: 'bond', roughness: 0.9 })
  themed((mode, p) => {
    colors = {
      bank: mode === 'night' ? '#283247' : '#9aa3b0',
      bankEdge: mode === 'night' ? '#151b27' : '#6f7886',
      strip: mode === 'night' ? '#3a4252' : '#b5bcc6',
      kv: hex(p.kv),
      base: hex(p.siliconTop),
    }
    top.emissive.set(mode === 'night' ? 0x223355 : 0x000000)
    top.emissiveMap = mode === 'night' ? tex : null
    top.emissiveIntensity = mode === 'night' ? 0.35 : 0
    top.needsUpdate = true
    paint()
  })

  const unit = new THREE.BoxGeometry(1, 1, 1)
  const base = new THREE.Mesh(unit, [side, side, surface({ color: 'siliconTop', roughness: 0.55, metalness: 0.3 }), bottom, side, side])
  base.name = 'hbm.base'
  const dies = new THREE.InstancedMesh(unit, [side, side, top, bottom, side, side], HBM.dies)
  dies.name = 'hbm.dies'
  dies.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  dies.frustumCulled = false
  group.add(base, dies)

  /* ---- vertical layout --------------------------------------------------------- */
  // JEDEC's 720 µm: a 60 µm base die (estimate) and eight DRAM dies with their bonds
  const BASE_UM = 60
  const LAYER_UM = (HBM.heightUm - BASE_UM) / HBM.dies
  const DIE_UM = LAYER_UM * 0.86
  const _m = new THREE.Matrix4()
  const _q = new THREE.Quaternion()
  const _p = new THREE.Vector3()
  const _s = new THREE.Vector3()
  let lastV = NaN
  let height = 0
  function layout(v: number): void {
    if (v === lastV) return
    lastV = v
    const b = umToY(BASE_UM, v)
    base.scale.set(len, b, wid)
    base.position.set(cx, b / 2, site.z)
    const layer = umToY(LAYER_UM, v)
    const die = umToY(DIE_UM, v)
    for (let i = 0; i < HBM.dies; i++) {
      const y0 = b + i * layer + (layer - die)
      _p.set(cx, y0 + die / 2, site.z)
      _s.set(len * 0.995, die, wid * 0.995)
      _m.compose(_p, _q, _s)
      dies.setMatrixAt(i, _m)
    }
    dies.instanceMatrix.needsUpdate = true
    dies.computeBoundingSphere()
    dies.boundingBox = null
    height = b + HBM.dies * layer
  }

  let shown = false
  function show(v: boolean): void {
    shown = v
    group.visible = v
    // the picker skips invisible meshes, not invisible groups
    base.visible = v
    dies.visible = v
  }
  show(ctx.state.memory === 'hbm1')
  layout(ctx.state.verticalScale)

  const _a = new THREE.Vector3()
  const _b = new THREE.Vector3()
  ctx.register({
    id: `hbm.${HBM_SITE}`,
    name: () => t('comp.hbm.name', { s: HBM_SITE }),
    role: () => t('comp.hbm.role', { d: HBM.dies, g: HBM.stackBytes / 1e9 }),
    kind: 'die',
    district: 'stack',
    object: dies,
    bounds: (out) => out.set(_a.set(cx - len / 2, 0, site.z - wid / 2), _b.set(cx + len / 2, height, site.z + wid / 2)),
    labelWhen: () => shown,
    tier: 0,
    doc: 'hbmStack',
    color: 'kv',
    readout: () => t('hbm.readout', { u: (fillUsed / 1e9).toFixed(1) }),
  })
  let fillUsed = 0

  return {
    id: 'hbm',
    group,
    update(_dt, state: SceneState) {
      const want = state.memory === 'hbm1'
      if (want !== shown) show(want)
      if (shown) layout(state.verticalScale)
    },
    setFill(used, budget) {
      fillUsed = used
      // the tint shows KV against the whole stack's capacity
      fill = HBM.stackBytes > 0 ? used / HBM.stackBytes : 0
      void budget
      if (Math.abs(fill - painted) > 0.01) paint()
    },
  }
}
