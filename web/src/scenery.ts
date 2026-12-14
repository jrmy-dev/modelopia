import * as THREE from 'three';
import { mergeStatic } from './merge.ts';
import type { Assets } from './assets.ts';

interface Biome {
  name: string;
  grass: string;
  grassAccent: string;
  dirt: string;
  rock: string;
  foliage: string;
  accent: string;
  /** Tall plants, kept to the diagonals between stations. */
  trees: string[];
  /** Small things scattered around the trees and along the rim. */
  ground: string[];
  /** One of these gives the island its signature. */
  landmarks: string[];
  particles: { color: string; motion: 'fall' | 'float' };
}

const BIOMES: Biome[] = [
  {
    name: 'meadow',
    grass: '#8fd16a', grassAccent: '#6fb552', dirt: '#9a6b46', rock: '#8c8794', foliage: '#5fae5a', accent: '#ffd966',
    trees: ['tree', 'tree', 'pine'],
    ground: ['bush', 'flowers', 'mushroom', 'stump', 'rock'],
    landmarks: ['pond', 'lantern', 'cairn'],
    particles: { color: '#ffe27a', motion: 'float' },
  },
  {
    name: 'autumn',
    grass: '#d6b65c', grassAccent: '#bd9642', dirt: '#8c5a3c', rock: '#7b727a', foliage: '#d46b42', accent: '#f2a93b',
    trees: ['tree'],
    ground: ['pumpkin', 'stump', 'bush', 'rock', 'mushroom'],
    landmarks: ['pumpkin', 'lantern', 'cairn'],
    particles: { color: '#f2a93b', motion: 'fall' },
  },
  {
    name: 'sakura',
    grass: '#a5d48a', grassAccent: '#86be6e', dirt: '#9c7968', rock: '#9892a6', foliage: '#f2a4bc', accent: '#ffe0eb',
    trees: ['tree'],
    ground: ['flowers', 'bush', 'rock', 'flowers'],
    landmarks: ['lantern', 'pond'],
    particles: { color: '#ffd0e0', motion: 'fall' },
  },
  {
    name: 'alpine',
    grass: '#c4ddec', grassAccent: '#a5c7dc', dirt: '#7e8da3', rock: '#6a768c', foliage: '#4b8778', accent: '#8fe3ff',
    trees: ['pine'],
    ground: ['rock', 'crystal', 'stump', 'rock'],
    landmarks: ['snowman', 'crystal', 'cairn'],
    particles: { color: '#ffffff', motion: 'fall' },
  },
  {
    name: 'oasis',
    grass: '#e2c483', grassAccent: '#cca862', dirt: '#b58052', rock: '#9e7866', foliage: '#5fa664', accent: '#49c4be',
    trees: ['palm', 'palm', 'cactus'],
    ground: ['cactus', 'rock', 'bush', 'rock'],
    landmarks: ['pond', 'cairn'],
    particles: { color: '#fff2b0', motion: 'float' },
  },
];

const ISLAND_SHAPES = ['island_a', 'island_b', 'island_c', 'island_d'];
const TREE_RADIUS = 4.0;
/** Beyond the path the crowd marches along, so sprinkles are never walked through. */
const RIM_INNER = 4.74;
const RIM_OUTER = 4.92;
const PARTICLE_COUNT = 12;
const PARTICLE_CEILING = 4.2;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Small deterministic generator (mulberry32): the same seed always grows the same island. */
function random(seed: string): () => number {
  let state = hash(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shade(hex: string, factor: number): string {
  return `#${new THREE.Color(hex).multiplyScalar(factor).getHexString()}`;
}

/** Which biome colour replaces each of the materials the Blender script names by role. */
function palette(biome: Biome): Record<string, string> {
  return {
    grass: biome.grass,
    grass_dark: biome.grassAccent,
    dirt: biome.dirt,
    rock: biome.rock,
    rock_dark: shade(biome.rock, 0.8),
    leaf: biome.foliage,
    leaf_dark: shade(biome.foliage, 0.82),
    leaf_light: shade(biome.foliage, 1.16),
    petal: biome.accent,
  };
}

// Which biome each project on screen holds, and how many of its islands are up. A project keeps
// its own biome unless another project on screen already has it, so neighbours look different.
const claims = new Map<string, { biome: Biome; islands: number }>();

function claimBiome(project: string, first: number): Biome {
  const claim = claims.get(project);
  if (claim) {
    claim.islands++;
    return claim.biome;
  }
  const taken = new Set([...claims.values()].map((other) => other.biome));
  let biome = BIOMES[first]!;
  for (let step = 0; step < BIOMES.length; step++) {
    const candidate = BIOMES[(first + step) % BIOMES.length]!;
    if (!taken.has(candidate)) {
      biome = candidate;
      break;
    }
  }
  claims.set(project, { biome, islands: 1 });
  return biome;
}

/** Takes back a biome an island already wears, even if another project picked it up meanwhile. */
function holdBiome(project: string, biome: Biome): void {
  const claim = claims.get(project);
  if (claim) claim.islands++;
  else claims.set(project, { biome, islands: 1 });
}

function releaseBiome(project: string): void {
  const claim = claims.get(project);
  if (claim && --claim.islands === 0) claims.delete(project);
}

// One recoloured material per biome and role, shared by every island of that biome.
const dyed = new Map<string, THREE.Material>();

/** Swaps the materials named in `colors` for recoloured copies, shared through `cacheKey`. */
export function dye(object: THREE.Object3D, colors: Record<string, string>, cacheKey: string): void {
  object.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const material = node.material as THREE.MeshStandardMaterial;
    const color = colors[material.name];
    if (!color) return;
    const key = `${cacheKey}:${material.name}`;
    let replacement = dyed.get(key);
    if (!replacement) {
      const clone = material.clone();
      clone.color.set(color);
      dyed.set(key, (replacement = clone));
    }
    node.material = replacement;
  });
}

/**
 * Everything that makes one island unlike its neighbours. The project name decides the biome (unless
 * another project on screen already has it), the rock underneath, the plants and the landmark, so a
 * project is recognisable from one session to the next; the session itself only adds its own
 * orientation, size and loose details.
 */
export class Scenery {
  readonly group = new THREE.Group();
  /** Rotation and size of the whole island, unique to the session. */
  readonly yaw: number;
  readonly size: number;

  private project: string;
  private biome: Biome;
  private holding = true;
  private particles: THREE.Points;
  private motion: 'fall' | 'float';
  private phases: number[] = [];
  private merged: THREE.BufferGeometry[];

  constructor(assets: Assets, project: string, sessionKey: string, providerColor: string) {
    const fixed = random(`project:${project}`);
    const loose = random(`session:${sessionKey}`);
    const pick = <T>(list: T[], next: () => number): T => list[Math.floor(next() * list.length)]!;

    this.project = project;
    const biome = claimBiome(project, Math.floor(fixed() * BIOMES.length));
    this.biome = biome;
    const colors = palette(biome);
    const place = (name: string, radius: number, angle: number, scale: number, turn: number) => {
      const model = assets.clone(name);
      model.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      model.rotation.y = turn;
      model.scale.setScalar(scale);
      dye(model, colors, biome.name);
      this.group.add(model);
      return model;
    };

    const base = assets.clone(pick(ISLAND_SHAPES, fixed));
    base.rotation.y = fixed() * Math.PI * 2;
    dye(base, colors, biome.name);
    this.group.add(base);

    // The four stations sit on the axes; plants own the diagonals between them.
    const landmarkCorner = Math.floor(fixed() * 4);
    for (let corner = 0; corner < 4; corner++) {
      const diagonal = Math.PI / 4 + (corner * Math.PI) / 2 + (fixed() - 0.5) * 0.3;
      if (fixed() > 0.15) {
        place(pick(biome.trees, fixed), TREE_RADIUS, diagonal, 0.75 + fixed() * 0.4, fixed() * Math.PI * 2);
      }
      const extras = Math.floor(fixed() * 3);
      for (let i = 0; i < extras; i++) {
        const side = i % 2 ? 1 : -1;
        const angle = diagonal + side * (0.2 + fixed() * 0.22);
        place(pick(biome.ground, fixed), 3.5 + fixed() * 0.8, angle, 0.8 + fixed() * 0.4, fixed() * Math.PI * 2);
      }
      if (corner === landmarkCorner) {
        place(pick(biome.landmarks, fixed), 3.15, diagonal, 1, diagonal + Math.PI);
      }
    }

    const sprinkles = 6 + Math.floor(loose() * 5);
    for (let i = 0; i < sprinkles; i++) {
      const name = pick(['flowers', 'bush', 'rock', ...biome.ground], loose);
      place(name, RIM_INNER + loose() * (RIM_OUTER - RIM_INNER), loose() * Math.PI * 2, 0.32 + loose() * 0.25, loose() * Math.PI * 2);
    }

    // The flag tells which CLI runs here, whatever the biome.
    const flagAngle = loose() * Math.PI * 2;
    const flag = place('flag', 4.82, flagAngle, 1, -flagAngle);
    dye(flag, { cloth: providerColor }, providerColor);

    this.yaw = loose() * Math.PI * 2;
    this.size = 0.94 + loose() * 0.12;

    const positions = new Float32Array(PARTICLE_COUNT * 3);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const angle = loose() * Math.PI * 2;
      const radius = Math.sqrt(loose()) * 4.6;
      positions.set([Math.cos(angle) * radius, 0.4 + loose() * PARTICLE_CEILING, Math.sin(angle) * radius], i * 3);
      this.phases.push(loose() * Math.PI * 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.particles = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ color: biome.particles.color, size: 3, sizeAttenuation: false, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.motion = biome.particles.motion;
    this.merged = mergeStatic(this.group);
    this.group.add(this.particles);
  }

  /** Petals, leaves and snow drift down; butterflies and fireflies wander. */
  update(dt: number, t: number): void {
    const attribute = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const phase = this.phases[i]!;
      const sway = Math.sin(t * 0.9 + phase) * 0.35 * dt;
      let y = attribute.getY(i);
      if (this.motion === 'fall') {
        y -= (0.35 + (phase % 1) * 0.25) * dt;
        if (y < 0.05) y = PARTICLE_CEILING;
      } else {
        y += Math.sin(t * 1.3 + phase) * 0.25 * dt;
      }
      attribute.setXYZ(i, attribute.getX(i) + sway, y, attribute.getZ(i) + Math.cos(t * 0.7 + phase) * 0.35 * dt);
    }
    attribute.needsUpdate = true;
  }

  /** A sinking island frees its biome at once, so a project arriving meanwhile can have it. */
  release(): void {
    if (!this.holding) return;
    releaseBiome(this.project);
    this.holding = false;
  }

  /** The island came back up before it was gone. */
  hold(): void {
    if (this.holding) return;
    holdBiome(this.project, this.biome);
    this.holding = true;
  }

  dispose(): void {
    this.release();
    for (const geometry of this.merged) geometry.dispose();
    this.particles.geometry.dispose();
    (this.particles.material as THREE.Material).dispose();
  }
}
