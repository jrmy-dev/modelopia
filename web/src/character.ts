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
const POSE_BLEND_SECONDS = 0.25;
const CHEER_SECONDS = 0.5;
const WAKE_SECONDS = 0.4;
/** Idle this long and a character nods off; sooner after dark. */
const DOZE_AFTER_SECONDS = 180;
const NIGHT_DOZE_AFTER_SECONDS = 20;
const DOZE_FADE_SECONDS = 2;
const ZZZ_SECONDS = 2.4;

// Feathered rather than a hard disc, so it reads as contact shade and not as a sticker on the grass.
const shadowTexture = (() => {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgb(255 255 255 / 1)');
  gradient.addColorStop(0.45, 'rgb(255 255 255 / 0.5)');
  gradient.addColorStop(1, 'rgb(255 255 255 / 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
})();
const shadowGeometry = new THREE.CircleGeometry(0.42, 12).rotateX(-Math.PI / 2);
const shadowMaterial = new THREE.MeshBasicMaterial({
  color: 0x1b2a1b,
  map: shadowTexture,
  transparent: true,
  opacity: 0.32,
  depthWrite: false,
});

let groundBlobs = false;
/** Without a shadow map (Low quality) nothing else ties a standing character to the ground. */
export function setGroundBlobs(on: boolean): void {
  groundBlobs = on;
}

let nightLevel = 0;
/** 0 by day to 1 at night: characters doze off sooner after dark. */
export function setNight(night: number): void {
  nightLevel = night;
}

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

let dozeFrame: { map: THREE.Texture; aspect: number } | undefined;

function dozeLabel(): { map: THREE.Texture; aspect: number } {
  if (!dozeFrame) {
    const label = makeLabel('z', 'rgba(255,255,255,0.88)');
    dozeFrame = { map: label.material.map!, aspect: label.scale.x / label.scale.y };
  }
  return dozeFrame;
}

interface Pose {
  pitch: number;
  yaw: number;
  roll: number;
  squash: number;
  eyeOpen: number;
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
  /** What the slow pose currently follows (an activity, walking, a startle...); a change starts a crossfade. */
  private poseKey: string | undefined;
  private blend = 1;
  private from: Pose = { pitch: 0, yaw: 0, roll: 0, squash: 1, eyeOpen: 1 };
  /** The last slow pose applied, where the next crossfade starts from. */
  private pose: Pose = { pitch: 0, yaw: 0, roll: 0, squash: 1, eyeOpen: 1 };
  // Kept apart from state.activity because the in-browser demo mutates the state object in place.
  private seenActivity: AgentState['activity'];
  private cheerTime = 0;
  private idleFor = 0;
  private drowsy = false;
  private dozeLevel = 0;
  private wakeTime = 0;
  private zzz: THREE.Sprite | undefined;

  constructor(assets: Assets, state: AgentState, sessionModel: string | undefined) {
    this.assets = assets;
    this.state = state;
    this.seenActivity = state.activity;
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

  /** `still` (reduced motion) drops the decorative hops and freezes the doze 'z'. */
  update(dt: number, t: number, destination: Destination, still = false): void {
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
    this.watchActivity(dt, walking || dropping);

    this.phase += dt;
    this.animate(walking, dropping, t + this.phase, dt, still);
    this.rig.position.y += this.dropHeight;
    // On the ground the sun casts the real shadow, except on Low quality where the blob stands in;
    // in the air it marks the landing spot, closing in as the parachute comes down. Never on shoulders.
    this.shadow.visible = dropping || (groundBlobs && destination.position.y < 0.01);
    this.shadow.scale.setScalar(dropping ? 1.1 - 0.7 * Math.min(1, this.dropHeight / DROP_HEIGHT) : 1);
    this.updateParachute(dt, dropping);
    this.blink(dt);
    this.updateBubble(t);
    this.updateThought(t + this.phase, walking || dropping);
    this.updateZzz(t + this.phase, still);
    this.updateTask();
    this.startleTime = Math.max(0, this.startleTime - dt);
    this.cheerTime = Math.max(0, this.cheerTime - dt);
    this.wakeTime = Math.max(0, this.wakeTime - dt);
  }

  /** A main agent hops when its turn ends; a long idle one nods off, and wakes with a start on the next prompt. */
  private watchActivity(dt: number, moving: boolean): void {
    const activity = this.state.activity;
    if (activity !== this.seenActivity) {
      if (this.seenActivity !== 'idle' && activity === 'idle' && !this.isHelper && this.presence === 1) {
        this.cheerTime = CHEER_SECONDS;
      }
      this.seenActivity = activity;
    }
    // needsUser counts as awake, so the '!' bubble is never left on a sleeping character.
    this.idleFor = activity === 'idle' && !this.state.needsUser ? this.idleFor + dt : 0;
    const drowsy = this.idleFor > (nightLevel > 0.6 ? NIGHT_DOZE_AFTER_SECONDS : DOZE_AFTER_SECONDS);
    // Only work wakes with a start; dawn shortening the night threshold just lets it fade.
    if (this.drowsy && !drowsy && this.idleFor === 0) {
      this.wakeTime = WAKE_SECONDS;
      // Woken with a start, not eased out: the crossfade to the new activity handles the head.
      this.dozeLevel = 0;
    }
    this.drowsy = drowsy;
    // Eased because a slow nod-off is no activity change, so the pose crossfade would not cover it.
    const target = drowsy && !moving ? 1 : 0;
    const step = dt / DOZE_FADE_SECONDS;
    this.dozeLevel += THREE.MathUtils.clamp(target - this.dozeLevel, -step, step);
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

  /** A 'z' that drifts up and fades over a dozing character, on a loop. */
  private updateZzz(t: number, still: boolean): void {
    if (this.dozeLevel <= 0.05) {
      if (this.zzz) this.zzz.visible = false;
      return;
    }
    const frame = dozeLabel();
    if (!this.zzz) {
      this.zzz = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: frame.map, transparent: true, depthWrite: false, toneMapped: false }),
      );
      this.root.add(this.zzz);
    }
    const c = still ? 0.5 : (t % ZZZ_SECONDS) / ZZZ_SECONDS;
    const height = 0.22 * (0.7 + 0.5 * c);
    this.zzz.scale.set(height * frame.aspect, height, 1);
    this.zzz.position.set(0.15 + c * 0.2, (2.15 + this.headroom + c * 0.5) * this.baseScale, 0);
    this.zzz.material.opacity = Math.sin(Math.PI * c) * this.dozeLevel;
    this.zzz.visible = true;
  }

  private updateLeaving(dt: number): void {
    if (this.thought) this.thought.visible = false;
    if (this.zzz) this.zzz.visible = false;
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

  private animate(walking: boolean, dropping: boolean, t: number, dt: number, still: boolean): void {
    const rig = this.rig;
    const head = this.head;
    // The slow pose, crossfaded whenever the character switches to something else...
    let headPitch = 0;
    let headYaw = 0;
    let headRoll = 0;
    let squash = 1;
    let eyeOpen = 1;
    // ...and the quick motion on top of it, which a crossfade would only blur.
    let lift = 0;
    let shake = 0;
    let sway = 0;
    let bounce = 1;
    let lean = 0;
    let roll = 0;
    let key: string;

    if (this.landTime > 0) {
      // Touchdown: the legs give a little, then spring back.
      key = 'air';
      const k = this.landTime / LAND_SECONDS;
      bounce = 1 - 0.28 * Math.sin(Math.PI * k);
    } else if (this.startleTime > 0) {
      // A jump back and a shake of the head: something just went wrong.
      key = 'startle';
      const k = this.startleTime / STARTLE_SECONDS;
      lift = Math.sin(Math.PI * (1 - k)) * 0.4;
      shake = Math.sin(t * 38) * 0.3 * k;
      bounce = 1 + 0.12 * k;
    } else if (this.state.needsUser) {
      key = 'ask';
      lift = Math.abs(Math.sin(t * 5)) * 0.22;
      eyeOpen = 1.25;
    } else if (dropping) {
      key = 'air';
      roll = Math.sin(t * 3) * 0.16;
    } else if (walking) {
      key = 'walk';
      const stride = Math.sin(t * 9);
      lift = Math.abs(stride) * 0.11;
      // Each footfall squashes a little, the body leans into the walk and waddles from foot to foot.
      bounce = 1 - 0.07 * (1 - Math.abs(stride));
      lean = 0.13;
      roll = stride * 0.07;
      sway = -stride * 0.04;
    } else {
      key = this.state.activity;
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
            eyeOpen = 1 - 0.65 * stretch;
          }
          // Nodding off: head drooping, slow deep breaths, eyes down to slits. Mixed in rather than
          // switched, so a look round that was under way fades out instead of snapping.
          const doze = this.dozeLevel;
          if (doze > 0) {
            headPitch = THREE.MathUtils.lerp(headPitch, 0.3 + Math.sin(t * 0.9) * 0.06, doze);
            headYaw *= 1 - doze;
            squash = THREE.MathUtils.lerp(squash, 1 + Math.sin(t * 1.1) * 0.04, doze);
            eyeOpen = THREE.MathUtils.lerp(eyeOpen, 0.12, doze);
          }
          break;
        }
      }
    }

    // Keyed on the pose branch, not only the activity: a station task starts with a walk, and the
    // snap would otherwise just move to the moment the character arrives.
    const from = this.from;
    const pose = this.pose;
    if (key !== this.poseKey) {
      this.blend = this.poseKey === undefined ? 1 : 0;
      this.poseKey = key;
      Object.assign(from, pose);
    }
    this.blend = Math.min(1, this.blend + dt / POSE_BLEND_SECONDS);
    const k = THREE.MathUtils.smoothstep(this.blend, 0, 1);
    pose.pitch = THREE.MathUtils.lerp(from.pitch, headPitch, k);
    pose.yaw = THREE.MathUtils.lerp(from.yaw, headYaw, k);
    pose.roll = THREE.MathUtils.lerp(from.roll, headRoll, k);
    pose.squash = THREE.MathUtils.lerp(from.squash, squash, k);
    pose.eyeOpen = THREE.MathUtils.lerp(from.eyeOpen, eyeOpen, k);

    this.eyeOpen = pose.eyeOpen;
    let stretch = pose.squash * bounce;
    if (this.startleTime > 0) {
      this.eyeOpen = 1.4;
    } else if (this.landTime === 0 && !this.state.needsUser) {
      if (this.cheerTime > 0) {
        // Turn done: a little hop with a content squint.
        const c = 1 - this.cheerTime / CHEER_SECONDS;
        if (!still) lift += Math.sin(Math.PI * c) * 0.28;
        stretch *= 1 + 0.08 * Math.sin(Math.PI * c);
        this.eyeOpen = 0.35;
      } else if (this.wakeTime > 0) {
        // Back to work from a doze: a start with wide eyes, but no head shake, nothing went wrong.
        const w = 1 - this.wakeTime / WAKE_SECONDS;
        if (!still) lift += Math.sin(Math.PI * w) * 0.25;
        this.eyeOpen = 1.4;
      }
    }

    rig.position.y = lift + (this.hover ? this.hover + Math.sin(t * 2.2) * 0.05 : 0);
    // Squash keeps the volume: taller means thinner.
    const girth = this.baseScale / Math.sqrt(stretch);
    rig.scale.set(girth, this.baseScale * stretch, girth);
    // Rates rather than a fixed share per frame, so leaning looks the same at the 20 fps idle rate as at 60.
    rig.rotation.x = THREE.MathUtils.lerp(rig.rotation.x, lean, 1 - Math.exp(-dt * 12));
    rig.rotation.z = THREE.MathUtils.lerp(rig.rotation.z, roll, 1 - Math.exp(-dt * 20));
    if (head) head.rotation.set(pose.pitch, pose.yaw + shake, pose.roll + sway);
    // The beanie's propeller spins faster on the move.
    if (this.spinner) this.spinner.rotation.y = t * (walking ? 22 : 9);
  }

  private blink(dt: number): void {
    this.nextBlink -= dt;
    const closed = this.nextBlink < 0.12 || this.dozeLevel > 0.9;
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
    // The thought and doze sprites borrow shared textures: only their own materials go.
    this.thought?.material.dispose();
    this.zzz?.material.dispose();
  }
}
