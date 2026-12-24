import * as THREE from 'three';
import type { Activity, AgentState } from '../../shared/protocol.ts';
import { disposeLabel, makeLabel } from './assets.ts';
import type { Assets } from './assets.ts';
import { Character, FIRE } from './character.ts';
import type { Destination } from './character.ts';
import { FAMILY_COLORS, lookOf } from './look.ts';
import { mergeStatic } from './merge.ts';
import { Scenery } from './scenery.ts';

type Station = 'library' | 'workshop' | 'console' | 'observatory';

// The campfire's light is faked with additive glows (a halo and a pool on the ground) rather than
// a real light per island, which would recompile every material each time an island comes or goes.
const glowTexture = (() => {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgb(255 255 255 / 1)');
  gradient.addColorStop(0.4, 'rgb(255 255 255 / 0.35)');
  gradient.addColorStop(1, 'rgb(255 255 255 / 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
})();
const glow = { map: glowTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false };
const haloMaterial = new THREE.SpriteMaterial({ ...glow, color: 0xffa04d });
const poolMaterial = new THREE.MeshBasicMaterial({ ...glow, color: 0xff8a3d });
const poolGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
/** A lantern's second cosy light at night, shared by every lantern landmark. */
const lampHaloMaterial = new THREE.SpriteMaterial({ ...glow, color: 0xffc46b });
/** Lamps and crystals with their authored glow, read once the library is loaded. */
let nightGlow: { material: THREE.MeshStandardMaterial; base: number; day: number; night: number }[] | undefined;

/** The fire glow barely shows in daylight and lights up the island at night; lamps read as off by day. */
export function setFireGlow(night: number): void {
  haloMaterial.opacity = 0.15 + night * 0.55;
  poolMaterial.opacity = 0.03 + night * 0.55;
  lampHaloMaterial.opacity = night * 0.6;
  // No draw call at all by day.
  lampHaloMaterial.visible = night > 0.01;
  // Uniform writes only: nothing recompiles.
  for (const lamp of nightGlow ?? []) lamp.material.emissiveIntensity = lamp.base * (lamp.day + lamp.night * night);
}

const STATIONS: Record<Station, { at: [number, number]; yaw: number }> = {
  library: { at: [0, -3.4], yaw: 0 },
  workshop: { at: [3.4, 0], yaw: -Math.PI / 2 },
  console: { at: [-3.4, 0], yaw: Math.PI / 2 },
  observatory: { at: [0, 3.3], yaw: Math.PI },
};
const STATION_NAMES = Object.keys(STATIONS) as Station[];

const ACTIVITY_STATION: Partial<Record<Activity, Station>> = {
  read: 'library',
  edit: 'workshop',
  tool: 'workshop',
  shell: 'console',
  web: 'observatory',
};

/** Past this many full-size helpers, newcomers join as tiny instanced minis. */
const FULL_HELPER_LIMIT = 12;
const LABELLED_HELPER_LIMIT = 8;
const MINI_CAPACITY = 256;
const MINI_SPEED = 3.2;
const MINI_DROP_HEIGHT = 7;

// Audience arcs in front of a station: [distance from the station, seats, half-angle of the arc].
const ARC_ROWS: [number, number, number][] = [
  [1.4, 4, 0.75],
  [2.15, 6, 0.95],
];
const ARC_SEATS = ARC_ROWS.reduce((sum, row) => sum + row[1], 0);
// Campfire rings: [radius, seats].
const FIRE_RINGS: [number, number][] = [
  [1.2, 8],
  [1.9, 12],
];
const FIRE_SEATS = FIRE_RINGS.reduce((sum, ring) => sum + ring[1], 0);
/** When the ground is full, the overflow climbs onto shoulders. */
const STACK_HEIGHT = 0.95;
const MAX_STACK = 4;

// Minis leave the centre to the full-size cast: they flank each station in two small blocks,
// and march along the island rim while thinking.
const MINI_WING_COLUMNS = 3;
const MINI_WING_ROWS = 3;
const MINI_WING_START = 1.3;
const MINI_SPACING = 0.42;
const MINI_STACK_HEIGHT = 0.4;
const RIM_RADIUS = 4.55;
const PICK_RADIUS = 5.5;
const pickSphere = new THREE.Sphere();
const pickPoint = new THREE.Vector3();
const pickScale = new THREE.Vector3();
const RIM_STEP = 0.16;
const RIM_SEATS = Math.floor((Math.PI * 2) / RIM_STEP);

const PUFF_SECONDS = 1.4;
const puffGeometry = new THREE.IcosahedronGeometry(0.16, 1);

/** A few grey blobs that rise and fade where a tool call just failed. */
class Puff {
  readonly group = new THREE.Group();
  private material = new THREE.MeshLambertMaterial({ color: 0x6b6f78, transparent: true, depthWrite: false });
  private age = 0;

  constructor(position: THREE.Vector3) {
    for (let i = 0; i < 5; i++) {
      const blob = new THREE.Mesh(puffGeometry, this.material);
      const angle = (i / 5) * Math.PI * 2;
      blob.position.set(Math.cos(angle) * 0.18, i * 0.07, Math.sin(angle) * 0.18);
      blob.scale.setScalar(0.7 + (i % 3) * 0.25);
      this.group.add(blob);
    }
    this.group.position.copy(position).setY(position.y + 1.1);
  }

  /** Returns false once it has faded away. */
  update(dt: number): boolean {
    this.age += dt;
    const k = this.age / PUFF_SECONDS;
    this.group.position.y += dt * 0.9;
    this.group.scale.setScalar(1 + k * 1.3);
    this.material.opacity = Math.max(0, 0.85 * (1 - k));
    return k < 1;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.material.dispose();
  }
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

/** Seat order that fills a row from its middle outwards, as -1..1. */
function centreOut(index: number, count: number): number {
  if (count === 1) return 0;
  const side = index % 2 ? 1 : -1;
  const offset = count % 2 ? Math.ceil(index / 2) * side : (Math.floor(index / 2) + 0.5) * -side;
  return offset / ((count - 1) / 2);
}

function stationSeat(station: Station, index: number): Destination {
  const [x, z] = STATIONS[station].at;
  const inward = Math.atan2(-z, -x);
  const level = Math.min(Math.floor(index / ARC_SEATS), MAX_STACK);
  let seat = index % ARC_SEATS;
  let row = 0;
  while (seat >= ARC_ROWS[row]![1]) seat -= ARC_ROWS[row++]![1];
  const [distance, count, spread] = ARC_ROWS[row]!;
  const angle = inward + centreOut(seat, count) * spread;
  return {
    position: new THREE.Vector3(x + Math.cos(angle) * distance, level * STACK_HEIGHT, z + Math.sin(angle) * distance),
    facing: new THREE.Vector3(x, 0, z),
  };
}

function miniStationSeat(station: Station, index: number): Destination {
  const [x, z] = STATIONS[station].at;
  const length = Math.hypot(x, z);
  const outward = { x: x / length, z: z / length };
  const side = index % 2 ? 1 : -1;
  const wingSeats = MINI_WING_COLUMNS * MINI_WING_ROWS;
  const seat = Math.floor(index / 2);
  const level = Math.min(Math.floor(seat / wingSeats), MAX_STACK * 2);
  const column = (seat % wingSeats) % MINI_WING_COLUMNS;
  const row = Math.floor((seat % wingSeats) / MINI_WING_COLUMNS) - (MINI_WING_ROWS - 1) / 2;
  const along = side * (MINI_WING_START + column * MINI_SPACING);
  const across = row * MINI_SPACING;
  return {
    position: new THREE.Vector3(
      x - outward.z * along + outward.x * across,
      level * MINI_STACK_HEIGHT,
      z + outward.x * along + outward.z * across,
    ),
    facing: new THREE.Vector3(x, 0, z),
  };
}

function rimSeat(index: number, turn: number): Destination {
  const level = Math.floor(index / RIM_SEATS);
  const angle = turn - (index % RIM_SEATS) * RIM_STEP;
  const ahead = angle + 0.3;
  return {
    position: new THREE.Vector3(Math.cos(angle) * RIM_RADIUS, level * MINI_STACK_HEIGHT, Math.sin(angle) * RIM_RADIUS),
    facing: new THREE.Vector3(Math.cos(ahead) * RIM_RADIUS, 0, Math.sin(ahead) * RIM_RADIUS),
  };
}

function ringSeat(rings: [number, number][], total: number, index: number, turn: number): Destination {
  const level = Math.min(Math.floor(index / total), MAX_STACK);
  let seat = index % total;
  let ring = 0;
  while (seat >= rings[ring]![1]) seat -= rings[ring++]![1];
  const [radius, count] = rings[ring]!;
  const angle = turn + (seat / count) * Math.PI * 2 + ring * 0.4;
  const ahead = angle + 0.3;
  return {
    position: new THREE.Vector3(Math.cos(angle) * radius, level * STACK_HEIGHT, Math.sin(angle) * radius),
    // Facing a point further along the circle makes pacers look where they walk.
    facing: new THREE.Vector3(Math.cos(ahead) * radius, 0, Math.sin(ahead) * radius),
  };
}

interface Mini {
  state: AgentState;
  position: THREE.Vector3;
  yaw: number;
  phase: number;
  drop: number;
  presence: number;
  leaving: boolean;
  color: THREE.Color;
  /** Smoothed share of full speed, 0 standing to 1 running. */
  pace: number;
}

export class Island {
  readonly group = new THREE.Group();
  readonly slot: number;
  gone = false;
  /** Helpers' names and tasks clutter the wide view: they show on the followed island, or a lone one. */
  labelsWanted = true;

  private assets: Assets;
  private home: THREE.Vector3;
  private seed: number;
  private scenery: Scenery;
  private flame: THREE.Object3D;
  private stationGeometries: THREE.BufferGeometry[];
  private halo = new THREE.Sprite(haloMaterial);
  private pool = new THREE.Mesh(poolGeometry, poolMaterial);
  private flameBoost = 0;
  private model: string | undefined;
  private characters = new Map<string, Character>();
  private departing: Character[] = [];
  private puffs: Puff[] = [];
  private minis = new Map<string, Mini>();
  /** Where each agent last worked, so it can stay there while it thinks. */
  private lastStation = new Map<string, Station>();
  private miniMeshes: THREE.InstancedMesh[] = [];
  private badges = new Map<Station, { sprite: THREE.Sprite; text: string }>();
  private label: THREE.Sprite | undefined;
  private labelText = '';
  private presence = 0;
  private sinking = false;
  /** Seconds into the wobble after landing; -1 when not settling. */
  private settleAge = -1;
  /** Only a rise from nothing overshoots: a sinking island called back would pop up in size. */
  private springy = true;
  private arrivals = 0;
  private dummy = new THREE.Object3D();

  constructor(assets: Assets, key: string, project: string, providerColor: string, slot: number, home: THREE.Vector3) {
    this.assets = assets;
    this.slot = slot;
    this.home = home;
    this.seed = hash(key);

    nightGlow ??= [
      ...assets.materials('lamp').map((material) => ({ material, base: material.emissiveIntensity, day: 0.6, night: 0.55 })),
      ...assets.materials('crystal').map((material) => ({ material, base: material.emissiveIntensity, day: 0.85, night: 0.4 })),
    ];
    this.scenery = new Scenery(assets, project, key, providerColor);
    this.group.add(this.scenery.group);
    for (const spot of this.scenery.lampSpots) {
      // The material is shared and never disposed; dropping the island drops the sprite.
      const halo = new THREE.Sprite(lampHaloMaterial);
      halo.position.copy(spot);
      halo.scale.setScalar(1.1);
      this.scenery.group.add(halo);
    }
    this.group.rotation.y = this.scenery.yaw;
    const statics = new THREE.Group();
    for (const name of STATION_NAMES) {
      const station = STATIONS[name];
      const model = assets.clone(name);
      model.position.set(station.at[0], 0, station.at[1]);
      model.rotation.y = station.yaw;
      statics.add(model);
    }
    statics.add(assets.clone('campfire'));
    this.stationGeometries = mergeStatic(statics);
    this.flame = assets.clone('flame');
    this.group.add(statics, this.flame);
    this.halo.position.y = 0.6;
    this.pool.position.y = 0.04;
    this.group.add(this.halo, this.pool);

    this.group.position.copy(home);
    this.group.scale.setScalar(0.001);
  }

  /**
   * What a click along the ray lands on: one of the full-size characters, else the island itself.
   * Spheres rather than meshes, so a stray label, glow or star never steals the click.
   */
  pick(ray: THREE.Ray): { distance: number; agentId?: string } | undefined {
    let best: { distance: number; agentId?: string } | undefined;
    for (const [id, character] of this.characters) {
      const size = character.root.getWorldScale(pickScale).y;
      character.root.getWorldPosition(pickSphere.center);
      pickSphere.center.y += 0.8 * size;
      pickSphere.radius = 0.9 * size;
      if (!ray.intersectSphere(pickSphere, pickPoint)) continue;
      const distance = pickPoint.distanceTo(ray.origin);
      if (!best || distance < best.distance) best = { distance, agentId: id };
    }
    if (best || this.sinking) return best;
    pickSphere.center.copy(this.group.position);
    pickSphere.radius = PICK_RADIUS * this.group.scale.x;
    return ray.intersectSphere(pickSphere, pickPoint) ? { distance: pickPoint.distanceTo(ray.origin) } : undefined;
  }

  get empty(): boolean {
    return this.characters.size === 0 && this.minis.size === 0;
  }

  setLabel(text: string, color: string): void {
    if (text === this.labelText) return;
    if (this.label) disposeLabel(this.label);
    this.label = makeLabel(text, color, '#ffffff');
    this.label.scale.multiplyScalar(2.2);
    this.label.position.y = 4.6;
    this.group.add(this.label);
    this.labelText = text;
  }

  upsert(agent: AgentState): void {
    if (this.sinking) {
      this.springy = false;
      this.settleAge = -1;
    }
    this.sinking = false;
    this.scenery.hold();
    if (!agent.parentId) {
      this.model = agent.model;
      // The session's model can arrive after its helpers did: let them pick up the right head.
      for (const helper of this.characters.values()) {
        if (helper.isHelper) helper.setState(helper.state, this.model);
      }
      for (const mini of this.minis.values()) this.tint(mini);
    }

    const character = this.characters.get(agent.id);
    if (character) {
      character.setState(agent, this.model);
      return;
    }
    const mini = this.minis.get(agent.id);
    if (mini) {
      mini.state = agent;
      // Back before its fade-out finished: it walks back to its seat instead of vanishing.
      mini.leaving = false;
      this.tint(mini);
      return;
    }

    const helpers = [...this.characters.values()].filter((c) => c.isHelper).length;
    if (agent.parentId && helpers >= FULL_HELPER_LIMIT) {
      this.addMini(agent);
      return;
    }
    const created = new Character(this.assets, agent, this.model);
    if (!created.isHelper) {
      const angle = this.arrivals++ * 2.4;
      created.placeAt(new THREE.Vector3(Math.cos(angle) * 0.9, 0, Math.sin(angle) * 0.9));
    }
    this.characters.set(agent.id, created);
    this.group.add(created.root);
  }

  remove(id: string): void {
    this.lastStation.delete(id);
    const character = this.characters.get(id);
    if (character) {
      this.characters.delete(id);
      character.leave();
      this.departing.push(character);
    }
    const mini = this.minis.get(id);
    if (mini) mini.leaving = true;
  }

  /** `still` (reduced motion) stops the bob and the flicker; the team keeps moving. */
  update(dt: number, t: number, still: boolean): void {
    const seats = this.assignSeats();

    const helpers = [...this.characters.values()].filter((c) => c.isHelper).length;
    const showLabels = this.labelsWanted && helpers <= LABELLED_HELPER_LIMIT;
    for (const character of this.characters.values()) {
      if (character.isHelper) character.setLabelVisible(showLabels);
      character.update(dt, t, seats.get(character.state.id)!, still);
      if (character.takeFailure()) {
        const puff = new Puff(character.root.position);
        this.puffs.push(puff);
        this.group.add(puff.group);
      }
    }
    for (let i = this.departing.length - 1; i >= 0; i--) {
      const character = this.departing[i]!;
      character.update(dt, t, { position: FIRE, facing: FIRE }, still);
      if (character.gone) {
        if (character.isHelper) this.flameBoost = Math.min(1.2, this.flameBoost + 0.35);
        character.dispose();
        this.departing.splice(i, 1);
      }
    }
    this.updateMinis(dt, t, seats);
    this.puffs = this.puffs.filter((puff) => {
      const alive = puff.update(dt);
      if (!alive) puff.dispose();
      return alive;
    });

    if (this.empty && this.departing.length === 0) {
      this.sinking = true;
      this.scenery.release();
    }
    const landing = !this.sinking && this.presence < 1;
    this.presence = THREE.MathUtils.clamp(this.presence + (this.sinking ? -dt * 0.9 : dt * 1.5), 0, 1);
    if (landing && this.presence === 1 && !still) this.settleAge = 0;
    if (this.sinking && this.presence === 0) {
      this.gone = true;
      return;
    }
    const eased = 1 - (1 - this.presence) ** 3;
    let grown = eased;
    if (!this.sinking && !still && this.springy) {
      // An ease-out-back: it swells a few percent past its size before settling.
      const x = this.presence - 1;
      grown = 1 + 1.9 * x ** 3 + 0.9 * x ** 2;
    }
    this.group.scale.setScalar(Math.max(grown * this.scenery.size, 0.001));
    // It rocks gently once landed, and tips as it sinks (and untips if called back up).
    let tipX = 0;
    let tipZ = 0;
    if (!still && (this.sinking || !this.springy)) {
      tipZ = (1 - eased) * 0.18;
    } else if (!still && this.settleAge >= 0 && this.settleAge < 2) {
      const wobble = Math.exp(-this.settleAge * 3) * Math.sin(this.settleAge * 8);
      tipX = wobble * 0.04;
      tipZ = wobble * 0.03;
      this.settleAge += dt;
    }
    this.group.rotation.x = tipX;
    this.group.rotation.z = tipZ;
    const bob = still ? 0 : Math.sin(t * 0.5 + this.seed * 6.28) * 0.18;
    this.group.position.y = this.home.y + bob - (1 - eased) * 6;

    // The fire burns higher with a bigger team, and flares when a helper reports back.
    this.flameBoost = Math.max(0, this.flameBoost - dt * 1.5);
    const team = Math.min(helpers + this.minis.size, 50);
    const size = 1 + team * 0.016 + this.flameBoost;
    const flicker = still ? 1 : 1 + Math.sin(t * 11 + this.seed * 10) * 0.12 + Math.sin(t * 17) * 0.06;
    this.flame.scale.set(size, size * flicker, size);
    this.halo.scale.setScalar(2.2 * size * flicker);
    this.pool.scale.setScalar(5.5 * Math.sqrt(size) * (0.94 + 0.06 * flicker));
  }

  /** Seats depend on who is actually present, so gaps close as soon as someone leaves. */
  private assignSeats(): Map<string, Destination> {
    const seats = new Map<string, Destination>();
    const taken: Record<string, number> = {};
    const crowd: Partial<Record<Station, number>> = {};
    const minisAt: Partial<Record<Station, number>> = {};

    const place = (state: AgentState, isMini: boolean) => {
      const working = ACTIVITY_STATION[state.activity];
      if (working) this.lastStation.set(state.id, working);
      else if (state.activity !== 'thinking') this.lastStation.delete(state.id);
      // Between two tools an agent thinks where it stands, instead of crossing the island and back.
      const station = working ?? this.lastStation.get(state.id);

      const group = (isMini ? 'mini-' : '') + (station ?? 'fire');
      const index = taken[group] ?? 0;
      taken[group] = index + 1;
      if (station) {
        crowd[station] = (crowd[station] ?? 0) + 1;
        if (isMini) minisAt[station] = (minisAt[station] ?? 0) + 1;
        seats.set(state.id, isMini ? miniStationSeat(station, index) : stationSeat(station, index));
      } else if (isMini) {
        // Helpers with nothing to do yet wait in line along the rim.
        seats.set(state.id, rimSeat(index, this.seed * 6.28));
      } else {
        const seat = ringSeat(FIRE_RINGS, FIRE_SEATS, index, this.seed * 6.28);
        seat.facing = FIRE;
        seats.set(state.id, seat);
      }
    };
    // Full-size characters take the ground seats; minis fill in behind and on top of them.
    for (const character of this.characters.values()) place(character.state, false);
    for (const mini of this.minis.values()) if (!mini.leaving) place(mini.state, true);

    for (const name of STATION_NAMES) this.setBadge(name, minisAt[name] ? `×${crowd[name]}` : '');
    return seats;
  }

  private setBadge(station: Station, text: string): void {
    const badge = this.badges.get(station);
    if ((badge?.text ?? '') === text) return;
    if (badge) disposeLabel(badge.sprite);
    this.badges.delete(station);
    if (!text) return;
    const sprite = makeLabel(text, '#2b3440', '#ffffff');
    sprite.scale.multiplyScalar(1.7);
    sprite.position.set(STATIONS[station].at[0], 3.1, STATIONS[station].at[1]);
    this.group.add(sprite);
    this.badges.set(station, { sprite, text });
  }

  private addMini(agent: AgentState): void {
    if (this.miniMeshes.length === 0) {
      this.assets.clone('mini').traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        const mesh = new THREE.InstancedMesh(node.geometry, node.material, MINI_CAPACITY);
        mesh.count = 0;
        // Instances roam the whole island, far from the bounds of the source mesh.
        mesh.frustumCulled = false;
        // An InstancedMesh starts with both off, unlike the clone it is built from.
        mesh.castShadow = node.castShadow;
        mesh.receiveShadow = node.receiveShadow;
        this.miniMeshes.push(mesh);
        this.group.add(mesh);
      });
    }
    const mini: Mini = {
      state: agent,
      position: new THREE.Vector3(),
      yaw: 0,
      phase: Math.random() * 10,
      drop: MINI_DROP_HEIGHT * (0.7 + Math.random() * 0.6),
      presence: 0,
      leaving: false,
      color: new THREE.Color(),
      pace: 0,
    };
    this.tint(mini);
    this.minis.set(agent.id, mini);
  }

  private tint(mini: Mini): void {
    mini.color.set(FAMILY_COLORS[lookOf(mini.state, this.model).family]);
  }

  private updateMinis(dt: number, t: number, seats: Map<string, Destination>): void {
    if (this.miniMeshes.length === 0) return;
    const dummy = this.dummy;
    let index = 0;

    for (const [id, mini] of this.minis) {
      const position = mini.position;
      let scale: number;
      let lift = 0;

      if (mini.leaving) {
        mini.presence -= dt * 2.4;
        if (mini.presence <= 0) {
          this.minis.delete(id);
          this.flameBoost = Math.min(1.2, this.flameBoost + 0.15);
          continue;
        }
        // Same exit as the full-size helpers: an arc into the campfire.
        position.lerp(FIRE, Math.min(1, dt * 5));
        lift = Math.sin(Math.PI * mini.presence) * 0.9;
        scale = mini.presence;
      } else {
        const seat = seats.get(id)!;
        if (mini.presence === 0) position.copy(seat.position);
        mini.presence = Math.min(1, mini.presence + dt * 4);
        mini.drop = Math.max(0, mini.drop - dt * 6);

        const dx = seat.position.x - position.x;
        const dz = seat.position.z - position.z;
        const distance = Math.hypot(dx, dz);
        const step = Math.min(MINI_SPEED * dt, distance);
        if (distance > 1e-4) {
          position.x += (dx / distance) * step;
          position.z += (dz / distance) * step;
        }
        // Blend the hop with speed instead of switching it, so a slow march does not flicker.
        const pace = Math.min(1, dt > 0 ? step / dt / MINI_SPEED : 0);
        mini.pace += (pace - mini.pace) * Math.min(1, dt * 6);
        // The hop rhythm is accumulated: changing a frequency applied to absolute time would skip.
        mini.phase += dt * (4 + 8 * mini.pace);
        lift = Math.abs(Math.sin(mini.phase)) * (0.04 + 0.05 * mini.pace);
        const yaw =
          distance > 0.2
            ? Math.atan2(dx, dz)
            : Math.atan2(seat.facing.x - position.x, seat.facing.z - position.z);
        position.y += (seat.position.y - position.y) * Math.min(1, dt * 8);
        mini.yaw += Math.atan2(Math.sin(yaw - mini.yaw), Math.cos(yaw - mini.yaw)) * Math.min(1, dt * 9);
        lift += mini.drop;
        scale = mini.presence;
      }

      dummy.position.set(position.x, position.y + lift, position.z);
      dummy.rotation.set(0, mini.yaw, 0);
      dummy.scale.setScalar(Math.max(scale, 0.001));
      dummy.updateMatrix();
      if (index < MINI_CAPACITY) {
        for (const mesh of this.miniMeshes) {
          mesh.setMatrixAt(index, dummy.matrix);
          mesh.setColorAt(index, mini.color);
        }
        index++;
      }
    }

    for (const mesh of this.miniMeshes) {
      mesh.count = index;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const character of [...this.characters.values(), ...this.departing]) character.dispose();
    for (const badge of this.badges.values()) disposeLabel(badge.sprite);
    for (const mesh of this.miniMeshes) mesh.dispose();
    for (const geometry of this.stationGeometries) geometry.dispose();
    this.scenery.dispose();
    for (const puff of this.puffs) puff.dispose();
    if (this.label) disposeLabel(this.label);
    this.group.removeFromParent();
  }
}

const ISLAND_SPACING = 15;

/** Hex-spiral position for the nth island; the centre of the spiral belongs to the usage hub. */
export function islandHome(slot: number): THREE.Vector3 {
  let ring = 1;
  let index = slot;
  while (index >= ring * 6) {
    index -= ring * 6;
    ring++;
  }
  const side = Math.floor(index / ring);
  const step = index % ring;
  const corner = (side * Math.PI) / 3;
  const next = ((side + 1) * Math.PI) / 3;
  const x = ring * Math.cos(corner) + (step / ring) * ring * (Math.cos(next) - Math.cos(corner));
  const z = ring * Math.sin(corner) + (step / ring) * ring * (Math.sin(next) - Math.sin(corner));
  // Uneven heights keep the archipelago from looking like a grid.
  const y = ((slot * 37) % 5) * 0.5 - 1;
  return new THREE.Vector3(x * ISLAND_SPACING, y, z * ISLAND_SPACING);
}
