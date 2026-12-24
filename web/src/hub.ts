import * as THREE from 'three';
import type { UsageEntry } from '../../shared/protocol.ts';
import { disposeLabel, makeLabel } from './assets.ts';
import type { Assets } from './assets.ts';
import { USAGE_COLORS } from './look.ts';
import { SHORT_NAMES } from './names.ts';

const ISLET_SCALE = 0.42;
const RING_RADIUS = 1.25;
const LIQUID_BASE = 0.1;
const LIQUID_HEIGHT = 1.04;
const WEEKLY_SCALE = 0.6;

/** Plenty left is green, getting low is amber, nearly out is red. */
export function levelColor(left: number): string {
  if (left > 50) return '#5fd08a';
  return left > 20 ? '#f2b84b' : '#ef6a5b';
}

// The bubbles' own clock, frozen under reduced motion. Wrapped at a multiple of their 4 s cycle so
// float32 never gets coarse in a tab left open for days.
const liquidTime = { value: 0 };

interface LiquidUniforms {
  liquidFill: { value: number };
  liquidTilt: { value: THREE.Vector2 };
}

/**
 * Turns the plain liquid cylinder (y 0 to 1, top ring at y = 1) into a living one: a tilting surface,
 * a lit meniscus, darker depths, a glassy fresnel edge and rising bubbles. All in the shader, so the
 * CPU only writes three numbers per jar per frame.
 */
function liquidPatch(
  shader: THREE.WebGLProgramParametersWithUniforms,
  renderer: THREE.WebGLRenderer,
  material: THREE.Material,
  uniforms: LiquidUniforms,
): void {
  // A scene-wide hook (fog, rim light) may sit on the prototype; an own hook replaces it, so chain it first.
  THREE.Material.prototype.onBeforeCompile.call(material, shader, renderer);
  Object.assign(shader.uniforms, uniforms, { liquidTime });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nuniform float liquidFill;\nuniform vec2 liquidTilt;\nvarying float vLocalY;\nvarying vec2 vLocalXZ;')
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vLocalY = position.y;
      vLocalXZ = position.xz;
      // Divided by the fill because the mesh is scaled on y afterwards: the tilt stays the same height in any jar.
      transformed.y += step(0.99, position.y) * dot(position.xz, liquidTilt) / max(liquidFill, 0.05);`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float liquidFill;\nuniform float liquidTime;\nvarying float vLocalY;\nvarying vec2 vLocalXZ;')
    .replace(
      '#include <opaque_fragment>',
      `float liquidDepth = (1.0 - vLocalY) * liquidFill;
      outgoingLight *= mix(0.6, 1.0, vLocalY);
      outgoingLight += emissive * (1.0 - smoothstep(0.0, 0.05, liquidDepth)) * 0.7;
      float liquidRim = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
      outgoingLight += emissive * liquidRim * liquidRim * 0.25;
      // Seven columns round the jar, each with its own phase. The 1e-5 keeps atan away from (0, 0); the
      // 0.5 puts the atan seam on a column edge, where nothing is drawn, instead of through a bubble.
      float bubbleColumn = atan(vLocalXZ.y, vLocalXZ.x + 1e-5) * 1.114 + 0.5;
      float bubbleRise = fract(vLocalY * liquidFill * 2.0 - liquidTime * 0.25 + floor(bubbleColumn) * 0.37);
      float bubble = 1.0 - smoothstep(0.0, 0.08, length(vec2(fract(bubbleColumn) - 0.5, (bubbleRise - 0.5) * 3.0)));
      // Bubbles pop just under the surface, which also keeps them off the top face.
      outgoingLight += emissive * 0.5 * bubble * smoothstep(0.03, 0.1, liquidDepth);
      #include <opaque_fragment>`,
    );
}

class Gauge {
  readonly group = new THREE.Group();
  private liquid: THREE.Object3D;
  private material: THREE.MeshStandardMaterial;
  private uniforms: LiquidUniforms = { liquidFill: { value: 1 }, liquidTilt: { value: new THREE.Vector2() } };
  private level = 0;
  private target = 0;

  constructor(assets: Assets, scale: number) {
    this.group.add(assets.clone('jar'));
    this.liquid = assets.clone('liquid');
    this.liquid.position.y = LIQUID_BASE;
    this.material = new THREE.MeshStandardMaterial({ roughness: 0.35 });
    this.material.onBeforeCompile = (shader, renderer) => liquidPatch(shader, renderer, this.material, this.uniforms);
    // Every gauge's hook is the same code with its own uniforms: one shared program, not one per jar.
    this.material.customProgramCacheKey = () => 'liquid';
    this.liquid.traverse((node) => {
      if (node instanceof THREE.Mesh) node.material = this.material;
    });
    this.group.add(this.liquid);
    this.group.scale.setScalar(scale);
  }

  set(left: number | undefined): void {
    this.liquid.visible = left !== undefined;
    if (left === undefined) return;
    this.target = left / 100;
    this.material.color.set(levelColor(left));
    this.material.emissive.set(levelColor(left));
    this.material.emissiveIntensity = 0.35;
  }

  update(dt: number, t: number, still: boolean): void {
    this.level += (this.target - this.level) * Math.min(1, dt * 2);
    const fill = Math.max(this.level * LIQUID_HEIGHT, 0.01);
    this.liquid.scale.set(1, fill, 1);
    this.uniforms.liquidFill.value = fill;
    const seed = this.group.position.x * 3;
    // Calmer as the jar fills up, so a full one never pokes through its lid.
    const sway = still ? 0 : 0.12 * (1 - THREE.MathUtils.smoothstep(this.level, 0.9, 1));
    this.uniforms.liquidTilt.value.set(Math.sin(t * 1.9 + seed), Math.cos(t * 1.4 + seed)).multiplyScalar(sway);
  }

  dispose(): void {
    this.material.dispose();
  }
}

interface Pedestal {
  group: THREE.Group;
  /** The big jar holds the shortest window, the small one the next. */
  gauges: [Gauge, Gauge];
  label?: THREE.Sprite;
  text: string;
}

/** The islet at the heart of the archipelago: one pair of jars per subscription, filled with what is left. */
export class UsageHub {
  readonly group = new THREE.Group();
  private assets: Assets;
  private pedestals = new Map<string, Pedestal>();
  private title: THREE.Sprite;

  constructor(assets: Assets) {
    this.assets = assets;
    const islet = assets.clone('island_a');
    islet.scale.setScalar(ISLET_SCALE);
    this.group.add(islet);
    this.title = makeLabel('Usage', '#2b3440', '#ffffff');
    this.title.scale.multiplyScalar(1.8);
    this.title.position.y = 3.1;
    this.group.add(this.title);
    this.group.visible = false;
  }

  setUsage(entries: UsageEntry[]): void {
    this.group.visible = entries.length > 0;
    for (const [id, pedestal] of this.pedestals) {
      if (entries.some((e) => e.id === id)) continue;
      for (const gauge of pedestal.gauges) gauge.dispose();
      if (pedestal.label) disposeLabel(pedestal.label);
      pedestal.group.removeFromParent();
      this.pedestals.delete(id);
    }

    entries.forEach((entry, index) => {
      let pedestal = this.pedestals.get(entry.id);
      if (!pedestal) {
        pedestal = { group: new THREE.Group(), gauges: [new Gauge(this.assets, 1), new Gauge(this.assets, WEEKLY_SCALE)], text: '' };
        pedestal.gauges[1].group.position.set(0.5, 0, 0.15);
        pedestal.group.add(pedestal.gauges[0].group, pedestal.gauges[1].group);
        this.group.add(pedestal.group);
        this.pedestals.set(entry.id, pedestal);
      }
      const angle = (index / entries.length) * Math.PI * 2 + Math.PI / 4;
      pedestal.group.position.set(Math.cos(angle) * RING_RADIUS, 0, Math.sin(angle) * RING_RADIUS);
      pedestal.group.rotation.y = -angle + Math.PI / 2;

      const left = entry.windows.map((window) => 100 - window.usedPercent);
      pedestal.gauges[0].set(left[0]);
      pedestal.gauges[1].set(left[1]);
      pedestal.gauges[1].group.visible = left.length > 1;

      const short = SHORT_NAMES[entry.id] ?? entry.label;
      // The pill's colour and the usage dock already name the subscription: the jar only says what is left.
      const text = left.length ? `${left[0]}%` : `${short} ?`;
      if (text !== pedestal.text) {
        if (pedestal.label) disposeLabel(pedestal.label);
        pedestal.label = makeLabel(text, USAGE_COLORS[entry.provider], '#ffffff');
        pedestal.label.position.y = 1.75;
        pedestal.group.add(pedestal.label);
        pedestal.text = text;
      }
    });
  }

  /** `still` (reduced motion) stops the bob, the tilt and the bubbles; the jars still fill and drain. */
  update(dt: number, t: number, still: boolean): void {
    this.group.position.y = still ? 0 : Math.sin(t * 0.45) * 0.15;
    if (!still) liquidTime.value = (liquidTime.value + dt) % 3600;
    for (const pedestal of this.pedestals.values()) {
      for (const gauge of pedestal.gauges) gauge.update(dt, t, still);
    }
  }
}
