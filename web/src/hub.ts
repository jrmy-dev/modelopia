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

class Gauge {
  readonly group = new THREE.Group();
  private liquid: THREE.Object3D;
  private material: THREE.MeshStandardMaterial;
  private level = 0;
  private target = 0;

  constructor(assets: Assets, scale: number) {
    this.group.add(assets.clone('jar'));
    this.liquid = assets.clone('liquid');
    this.liquid.position.y = LIQUID_BASE;
    this.material = new THREE.MeshStandardMaterial({ roughness: 0.35 });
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
    const slosh = still ? 1 : 1 + Math.sin(t * 2 + this.group.position.x * 3) * 0.012;
    this.liquid.scale.set(1, Math.max(this.level * LIQUID_HEIGHT * slosh, 0.01), 1);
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

  /** `still` (reduced motion) stops the bob and the slosh; the jars still fill and drain. */
  update(dt: number, t: number, still: boolean): void {
    this.group.position.y = still ? 0 : Math.sin(t * 0.45) * 0.15;
    for (const pedestal of this.pedestals.values()) {
      for (const gauge of pedestal.gauges) gauge.update(dt, t, still);
    }
  }
}
