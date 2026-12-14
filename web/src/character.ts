import * as THREE from 'three';
import type { AgentState, ProviderId } from '../../shared/protocol.ts';
import { disposeLabel, makeLabel } from './assets.ts';
import type { Assets } from './assets.ts';
import { PROVIDER_COLORS, lookKey, lookOf, shortModel } from './look.ts';
import type { Look } from './look.ts';
import { dye } from './scenery.ts';

const WALK_SPEED = 2.4;
/** Below this speed a character is standing, even if it is still creeping after a slow target. */
const WALK_ANIMATION_SPEED = 0.3;
/** Keeps the walk cycle going through the tiny pauses of a stop-and-go chase. */
const WALK_LINGER_SECONDS = 0.25;
/** Further than this from its spot, a character looks where it is going rather than at its task. */
const STEERING_DISTANCE = 0.2;
const HEAD_Y = 0.7;
/** Where an accessory meets the top of each kind of head, measured from the neck. */
const HEAD_TOP = { claude: 0.79, other: 0.79, gpt: 0.71, gemini: 0.83 } as const;
/** Where the name pill sits without a tall accessory; everything stacked above it follows. */
const LABEL_Y = 1.85;
/** Room between the top of an accessory and the centre of the name pill (half its height plus a gap). */
const LABEL_CLEARANCE = 0.36;
const HOVER_HEIGHT = 0.16;
const STARTLE_SECONDS = 0.7;
const LAND_SECONDS = 0.35;
const IDLE_BEAT_SECONDS = 6;
const DROP_HEIGHT = 9;
const DROP_SPEED = 4.5;
const JOY_HOP_SECONDS = 0.4;
const FLY_TO_FIRE_SECONDS = 0.45;

const shadowGeometry = new THREE.CircleGeometry(0.34, 20).rotateX(-Math.PI / 2);
const shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x1b2a1b, transparent: true, opacity: 0.2, depthWrite: false });

export const FIRE = new THREE.Vector3(0, 0.3, 0);

// Copilot and OpenCode borrow the robot body in their own colours.
const DYED_BODIES: Partial<Record<ProviderId, Record<string, string>>> = {
  copilot: { slate: '#5b4a8a', slate_dark: '#3b2f5c', mint_dark: '#8b6fd6' },
  opencode: { slate: '#3a3b41', slate_dark: '#1f2024', mint_dark: '#e4e6ea' },
};
const THOUGHT_STEPS = ['·', '· ·', '· · ·'];
const THOUGHT_STEP_SECONDS = 0.45;
let thoughtFrames: { map: THREE.Texture; aspect: number }[] | undefined;

/** The three frames of the thought bubble are drawn once and shared by every character. */
function thoughts(): { map: THREE.Texture; aspect: number }[] {
  thoughtFrames ??= THOUGHT_STEPS.map((text) => {
    const label = makeLabel(text, 'rgba(255,255,255,0.92)');
    return { map: label.material.map!, aspect: label.scale.x / label.scale.y };
  });
  return thoughtFrames;
}

export interface Destination {
  /** y is non-zero when standing on someone's shoulders. */
  position: THREE.Vector3;
  /** Point the character looks at once it has arrived. */
  facing: THREE.Vector3;
}

export class Character {
  readonly root = new THREE.Group();
  readonly isHelper: boolean;
  state: AgentState;
  gone = false;

  private assets: Assets;
  private rig = new THREE.Group();
  private shadow = new THREE.Mesh(shadowGeometry, shadowMaterial);
  private head: THREE.Object3D | undefined;
  private eyes: THREE.Object3D[] = [];
  private label: THREE.Sprite | undefined;
  private labelText = '';
  private labelVisible = true;
  private bubble: THREE.Sprite | undefined;
  private thought: THREE.Sprite | undefined;
  private spinner: THREE.Object3D | undefined;
  private task: THREE.Sprite | undefined;
  private taskText = '';
  private startleTime = 0;
  private seenFailure: number | undefined;
  private parachute: THREE.Object3D | undefined;
  private currentLook = '';
  private baseScale = 1;
  /** Extra lift for the pills over the head when the accessory reaches above the name. */
  private headroom = 0;
  private hover = 0;
  private presence = 0;
  private dropHeight = 0;
  private placed: boolean;
  private walkTime = 0;
  private leaveTime = -1;
  private fliesToFire = false;
  private leaveFrom = new THREE.Vector3();
  private nextBlink = 1 + Math.random() * 3;
  /** Height of the eyes: wide when surprised, squinting when content. */
  private eyeOpen = 1;
  private wasDropping = false;
  private landTime = 0;
  private phase = Math.random() * 10;

  constructor(assets: Assets, state: AgentState, sessionModel: string | undefined) {
    this.assets = assets;
    this.state = state;
    this.isHelper = state.parentId !== undefined;
    this.shadow.position.y = 0.02;
    this.root.add(this.rig, this.shadow);

    // Helpers parachute straight onto their first task; the session's own agent simply appears.
    this.placed = !this.isHelper;
    if (this.isHelper) {
      this.dropHeight = DROP_HEIGHT * (0.8 + Math.random() * 0.4);
      this.parachute = assets.clone('parachute');
      this.root.add(this.parachute);
    }

    this.root.scale.setScalar(0.001);
    // A failure that happened before this character existed is old news.
    this.seenFailure = state.failedAt;
    this.setState(state, sessionModel);
  }

  setState(state: AgentState, sessionModel: string | undefined): void {
    this.state = state;
    const look = lookOf(state, sessionModel);
    if (lookKey(look) !== this.currentLook) this.dress(look);

    const text = this.isHelper ? (state.agentType ?? shortModel(state.model) ?? 'helper') : (shortModel(state.model) ?? '');
    if (text !== this.labelText) {
      if (this.label) disposeLabel(this.label);
      this.label = text ? makeLabel(text, 'rgba(22,28,44,0.72)', '#ffffff', PROVIDER_COLORS[state.provider]) : undefined;
      if (this.label) {
        this.label.position.y = (LABEL_Y + this.headroom) * this.baseScale;
        this.label.visible = this.labelVisible;
        this.root.add(this.label);
      }
      this.labelText = text;
    }
  }

  /** True once per failed tool call, so the island can answer with a puff of smoke. */
  takeFailure(): boolean {
    if (this.state.failedAt === this.seenFailure) return false;
    this.seenFailure = this.state.failedAt;
    this.startleTime = STARTLE_SECONDS;
    return true;
  }

  /** What the agent is working on right now, shown in a dark pill over its head. */
  private updateTask(): void {
    const text = this.labelVisible ? (this.state.target ?? '') : '';
    if (text !== this.taskText) {
      if (this.task) disposeLabel(this.task);
      this.task = text ? makeLabel(text, 'rgba(43,52,64,0.88)', '#ffffff') : undefined;
      if (this.task) this.root.add(this.task);
      this.taskText = text;
    }
    if (this.task) this.task.position.y = (2.25 + this.headroom) * this.baseScale;
  }

  setLabelVisible(visible: boolean): void {
    this.labelVisible = visible;
    if (this.label) this.label.visible = visible;
  }

  /** Helpers celebrate and dive into the campfire; a session's own agent just fades out. */
  leave(): void {
    if (this.leaveTime >= 0) return;
    this.leaveTime = 0;
    this.fliesToFire = this.isHelper && this.dropHeight === 0;
  }

  placeAt(position: THREE.Vector3): void {
    this.root.position.copy(position);
  }

  update(dt: number, t: number, destination: Destination): void {
    if (this.leaveTime >= 0) {
      this.updateLeaving(dt);
      return;
    }

    this.presence = Math.min(1, this.presence + dt * 3);
    // Overshoot slightly on the way in so characters pop into existence.
    const pop = this.presence < 1 ? this.presence * (1.3 - 0.3 * this.presence) : 1;
    this.root.scale.setScalar(Math.max(pop, 0.001));

    const position = this.root.position;
    if (!this.placed) {
      position.copy(destination.position);
      this.placed = true;
    }
    const dropping = this.dropHeight > 0;
    if (dropping) this.dropHeight = Math.max(0, this.dropHeight - dt * DROP_SPEED);

    const dx = destination.position.x - position.x;
    const dz = destination.position.z - position.z;
    const distance = Math.hypot(dx, dz);
    const step = Math.min(WALK_SPEED * dt, distance);
    if (distance > 1e-4) {
      position.x += (dx / distance) * step;
      position.z += (dz / distance) * step;
    }
    // Speed, not distance, decides the walk cycle: a pacing target is caught up with every frame,
    // and switching state on each catch made characters shake.
    this.walkTime = dt > 0 && step / dt > WALK_ANIMATION_SPEED ? WALK_LINGER_SECONDS : this.walkTime - dt;
    const walking = !dropping && this.walkTime > 0;

    const yaw =
      distance > STEERING_DISTANCE
        ? Math.atan2(dx, dz)
        : Math.atan2(destination.facing.x - position.x, destination.facing.z - position.z);
    position.y += (destination.position.y - position.y) * Math.min(1, dt * 8);
    const turn = Math.atan2(Math.sin(yaw - this.root.rotation.y), Math.cos(yaw - this.root.rotation.y));
    this.root.rotation.y += turn * Math.min(1, dt * 9);

    if (this.wasDropping && !dropping) this.landTime = LAND_SECONDS;
    this.wasDropping = dropping;
    this.landTime = Math.max(0, this.landTime - dt);

    this.phase += dt;
    this.animate(walking, dropping, t + this.phase);
    this.rig.position.y += this.dropHeight;
    // On the ground the sun casts the real shadow; the blob only marks the landing spot, closing in as the parachute comes down.
    this.shadow.visible = dropping;
    if (dropping) this.shadow.scale.setScalar(1.1 - 0.7 * Math.min(1, this.dropHeight / DROP_HEIGHT));
    this.updateParachute(dt, dropping);
    this.blink(dt);
    this.updateBubble(t);
    this.updateThought(t + this.phase, walking || dropping);
    this.updateTask();
    this.startleTime = Math.max(0, this.startleTime - dt);
  }

  private updateParachute(dt: number, dropping: boolean): void {
    const parachute = this.parachute;
    if (!parachute) return;
    if (dropping) {
      parachute.position.y = this.rig.position.y + 1.25 * this.baseScale;
      parachute.rotation.z = this.rig.rotation.z;
      return;
    }
    // Landed: the canopy folds away.
    parachute.scale.multiplyScalar(Math.max(0, 1 - dt * 6));
    if (parachute.scale.x < 0.02) {
      parachute.removeFromParent();
      this.parachute = undefined;
    }
  }

  private updateBubble(t: number): void {
    if (this.state.needsUser && !this.bubble) {
      this.bubble = makeLabel('!', '#ffcf4a');
      this.bubble.scale.multiplyScalar(1.5);
      this.root.add(this.bubble);
    }
    if (!this.bubble) return;
    this.bubble.visible = this.state.needsUser;
    this.bubble.position.y = (2.35 + this.headroom + Math.abs(Math.sin(t * 4)) * 0.18) * this.baseScale;
  }

  /** Dots that fill in one by one above a character that is thinking on the spot. */
  private updateThought(t: number, moving: boolean): void {
    const thinking = this.state.activity === 'thinking' && !this.state.needsUser && !moving;
    if (!thinking) {
      if (this.thought) this.thought.visible = false;
      return;
    }
    if (!this.thought) {
      this.thought = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
      this.root.add(this.thought);
    }
    const frames = thoughts();
    const frame = frames[Math.floor(t / THOUGHT_STEP_SECONDS) % frames.length]!;
    const material = this.thought.material;
    if (material.map !== frame.map) {
      material.map = frame.map;
      material.needsUpdate = true;
    }
    const height = 0.3;
    this.thought.scale.set(height * frame.aspect, height, 1);
    this.thought.position.y = (2.3 + this.headroom + Math.sin(t * 2) * 0.04) * this.baseScale;
    this.thought.visible = true;
  }

  private updateLeaving(dt: number): void {
    if (this.thought) this.thought.visible = false;
    this.leaveTime += dt;
    if (!this.fliesToFire) {
      this.presence = Math.max(0, this.presence - dt * 3);
      this.root.scale.setScalar(Math.max(this.presence, 0.001));
      this.gone = this.presence === 0;
      return;
    }
    if (this.leaveTime < JOY_HOP_SECONDS) {
      this.rig.position.y = this.hover + Math.sin((Math.PI * this.leaveTime) / JOY_HOP_SECONDS) * 0.55;
      this.leaveFrom.copy(this.root.position);
      return;
    }
    const k = Math.min(1, (this.leaveTime - JOY_HOP_SECONDS) / FLY_TO_FIRE_SECONDS);
    this.root.position.lerpVectors(this.leaveFrom, FIRE, k * k);
    this.root.position.y += Math.sin(Math.PI * k) * 1.2;
    this.root.scale.setScalar(Math.max(1 - 0.9 * k, 0.001));
    this.shadow.visible = false;
    this.gone = k === 1;
  }

  private animate(walking: boolean, dropping: boolean, t: number): void {
    const rig = this.rig;
    const head = this.head;
    let lift = 0;
    let headPitch = 0;
    let headYaw = 0;
    let headRoll = 0;
    let squash = 1;
    let lean = 0;
    let roll = 0;
    this.eyeOpen = 1;

    if (this.landTime > 0) {
      // Touchdown: the legs give a little, then spring back.
      const k = this.landTime / LAND_SECONDS;
      squash = 1 - 0.28 * Math.sin(Math.PI * k);
    } else if (this.startleTime > 0) {
      // A jump back and a shake of the head: something just went wrong.
      const k = this.startleTime / STARTLE_SECONDS;
      lift = Math.sin(Math.PI * (1 - k)) * 0.4;
      headYaw = Math.sin(t * 38) * 0.3 * k;
      squash = 1 + 0.12 * k;
      this.eyeOpen = 1.4;
    } else if (this.state.needsUser) {
      lift = Math.abs(Math.sin(t * 5)) * 0.22;
      this.eyeOpen = 1.25;
    } else if (dropping) {
      roll = Math.sin(t * 3) * 0.16;
    } else if (walking) {
      const stride = Math.sin(t * 9);
      lift = Math.abs(stride) * 0.11;
      // Each footfall squashes a little, the body leans into the walk and waddles from foot to foot.
      squash = 1 - 0.07 * (1 - Math.abs(stride));
      lean = 0.13;
      roll = stride * 0.07;
      headRoll = -stride * 0.04;
    } else {
      switch (this.state.activity) {
        case 'read':
          headPitch = 0.28 + Math.sin(t * 1.4) * 0.05;
          headYaw = Math.sin(t * 0.7) * 0.18;
          break;
        case 'edit':
        case 'tool':
          lift = Math.abs(Math.sin(t * 6.5)) * 0.07;
          headPitch = 0.16;
          break;
        case 'shell':
          headPitch = 0.08;
          headRoll = Math.sin(t * 6) * 0.07;
          break;
        case 'web':
          headPitch = -0.38;
          headYaw = Math.sin(t * 0.8) * 0.3;
          break;
        case 'thinking':
          // Chin up, slowly weighing it from side to side.
          headPitch = -0.2;
          headRoll = Math.sin(t * 1.3) * 0.13;
          break;
        case 'delegate':
          // Keeping an eye on the team.
          headYaw = Math.sin(t * 0.6) * 0.5;
          break;
        case 'idle': {
          squash = 1 + Math.sin(t * 2) * 0.025;
          headPitch = 0.06;
          // Every few seconds an idle agent does something else: looks round at its neighbours,
          // or stretches with a contented squint.
          const beat = (t % IDLE_BEAT_SECONDS) / IDLE_BEAT_SECONDS;
          const pose = Math.floor(t / IDLE_BEAT_SECONDS) % 3;
          const swell = Math.sin(Math.PI * beat);
          if (pose === 1) {
            headYaw = Math.sin(beat * Math.PI * 2) * 0.7 * swell;
          } else if (pose === 2) {
            const stretch = swell ** 3;
            squash += 0.1 * stretch;
            headPitch = -0.3 * stretch;
            this.eyeOpen = 1 - 0.65 * stretch;
          }
          break;
        }
      }
    }

    rig.position.y = lift + (this.hover ? this.hover + Math.sin(t * 2.2) * 0.05 : 0);
    // Squash keeps the volume: taller means thinner.
    const girth = this.baseScale / Math.sqrt(squash);
    rig.scale.set(girth, this.baseScale * squash, girth);
    rig.rotation.x = THREE.MathUtils.lerp(rig.rotation.x, lean, 0.2);
    rig.rotation.z = roll;
    if (head) head.rotation.set(headPitch, headYaw, headRoll);
    // The beanie's propeller spins faster on the move.
    if (this.spinner) this.spinner.rotation.y = t * (walking ? 22 : 9);
  }

  private blink(dt: number): void {
    this.nextBlink -= dt;
    const closed = this.nextBlink < 0.12;
    for (const eye of this.eyes) eye.scale.y = closed ? 0.12 : this.eyeOpen;
    if (this.nextBlink < 0) this.nextBlink = 2 + Math.random() * 3.5;
  }

  private dress(look: Look): void {
    this.rig.clear();
    this.eyes = [];

    const dyed = DYED_BODIES[look.provider];
    const body = this.assets.clone(dyed ? 'body_codex' : `body_${look.provider}`);
    if (dyed) dye(body, dyed, `body_${look.provider}`);
    const head = this.assets.clone(`head_${look.family}`);
    head.position.y = HEAD_Y;
    head.traverse((node) => {
      if (/_eye_[lr]$/.test(node.name)) this.eyes.push(node);
    });
    this.rig.add(body, head);
    this.head = head;

    const { variant } = look;
    if (variant.tint) dye(head, variant.tint, variant.id);
    this.spinner = undefined;
    this.headroom = 0;
    if (variant.accessory) {
      const accessory = this.assets.clone(variant.accessory);
      // Measured before it is placed, so the box is in the accessory's own space.
      const accessoryHeight = new THREE.Box3().setFromObject(accessory).max.y;
      accessory.position.y = HEAD_TOP[look.family];
      head.add(accessory);
      const top = HEAD_Y + HEAD_TOP[look.family] + accessoryHeight;
      this.headroom = Math.max(0, top + LABEL_CLEARANCE - LABEL_Y);
      if (variant.accessory === 'propeller') this.spinner = accessory;
    }

    this.hover = look.provider === 'antigravity' ? HOVER_HEIGHT : 0;
    this.baseScale = look.scale;
    if (this.label) this.label.position.y = (LABEL_Y + this.headroom) * this.baseScale;
    this.currentLook = lookKey(look);
  }

  dispose(): void {
    this.root.removeFromParent();
    if (this.label) disposeLabel(this.label);
    if (this.bubble) disposeLabel(this.bubble);
    if (this.task) disposeLabel(this.task);
    // The thought sprite borrows shared textures: only its own material goes.
    this.thought?.material.dispose();
  }
}
