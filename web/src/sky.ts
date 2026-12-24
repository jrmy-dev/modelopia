import * as THREE from 'three';
import { ATMOSPHERE } from './atmosphere.ts';
import type { Assets } from './assets.ts';

interface Look {
  top: string;
  middle: string;
  bottom: string;
  /** Colour and strength of the main light (sun by day, moon by night). */
  light: string;
  lightPower: number;
  ambientPower: number;
  /** Ambient light from above and the bounce from below, tinted like the sky around the islands. */
  skyBounce: string;
  groundBounce: string;
  stars: number;
  /** Edge light from the sky around a silhouette, and its strength (it scales the albedo). */
  rim: string;
  rimPower: number;
  /** Strength of the wide warm glow around a low sun. */
  glow: number;
}

const NIGHT: Look = { top: '#0b1030', middle: '#1a2352', bottom: '#2c3a73', light: '#9db4ff', lightPower: 0.55, ambientPower: 0.5, skyBounce: '#8fa3ff', groundBounce: '#2a3466', stars: 1, rim: '#9db4ff', rimPower: 0.6, glow: 0 };
// A cool sky bounce against a warm sun gives shadows a blue tint instead of a flat grey.
const DAY: Look = { top: '#8ecbff', middle: '#cfeaff', bottom: '#fff3dc', light: '#fff0d2', lightPower: 2.4, ambientPower: 1.15, skyBounce: '#dcecff', groundBounce: '#c2b08f', stars: 0, rim: '#dcecff', rimPower: 0.22, glow: 0 };
const DAWN: Look = { top: '#6f86c9', middle: '#f4b8a0', bottom: '#ffd9a8', light: '#ffc79a', lightPower: 1.4, ambientPower: 1.0, skyBounce: '#c9c4f0', groundBounce: '#d99a7a', stars: 0.15, rim: '#ffb08a', rimPower: 0.5, glow: 0.9 };
const DUSK: Look = { top: '#3f4f9a', middle: '#e58f86', bottom: '#ffb37a', light: '#ff9d6e', lightPower: 1.3, ambientPower: 0.95, skyBounce: '#a9a3e6', groundBounce: '#d9825f', stars: 0.2, rim: '#ffb08a', rimPower: 0.5, glow: 1 };
// Golden hour, between the twilight and the full day.
const GOLDEN_AM: Look = { top: '#7fb4ef', middle: '#f6d9b8', bottom: '#ffe2b0', light: '#ffcf8a', lightPower: 2.0, ambientPower: 1.05, skyBounce: '#cfe0ff', groundBounce: '#d8b48a', stars: 0, rim: '#ffd2a0', rimPower: 0.45, glow: 0.35 };
const GOLDEN_PM: Look = { ...GOLDEN_AM, light: '#ffbf78', middle: '#f7cfa6' };

/** Strength of the image-based light (soft reflections) at full day; it fades with the night. */
const ENVIRONMENT_POWER = 0.35;

/** Hours of twilight on each side of sunrise and sunset. */
const TWILIGHT_HOURS = 1.2;
const FULL_DAY_AFTER_HOURS = 1.5;

// Without a location, the sun's course is computed for mid-latitude Europe; `?lat=` overrides it.
const DEFAULT_LATITUDE = 46;
const AXIAL_TILT = 23.44;
const SYNODIC_MONTH_DAYS = 29.530588853;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);

// The islands float in an endless sky seen from above, so "the back of the world" is a far wall
// behind them, in the direction the default view looks, and the sun's arc is drawn on that wall.
const WALL_CENTRE = new THREE.Vector3(-121, 0, -159);
const WALL_ALONG = new THREE.Vector3(0.79, 0, -0.61);
const ARC_HALF_WIDTH = 115;
const HORIZON_Y = -185;
const ARC_HEIGHT = 140;
const STAR_COUNT = 700;
const STAR_RADIUS = 330;
/** GPU clocks wrap here: float32 sines step visibly once the seconds count runs into the hundreds of thousands. */
const TIME_WRAP = 3600;

const from = new THREE.Color();
const to = new THREE.Color();
const tint = new THREE.Color();

function mix(a: string, b: string, k: number): string {
  return `#${from.set(a).lerp(to.set(b), k).getHexString()}`;
}

function parameter(name: string): number | undefined {
  const raw = new URLSearchParams(location.search).get(name);
  const value = raw === null ? NaN : Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** A soft glow behind the sun and moon, so they melt into the sky instead of sitting on it. */
function haloSprite(color: string, mid = '88', midStop = 0.35): THREE.Sprite {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, color);
  gradient.addColorStop(midStop, `${color}${mid}`);
  gradient.addColorStop(1, `${color}00`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const material = new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(canvas),
    transparent: true,
    depthWrite: false,
    fog: false,
    opacity: 0.75,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(6.5);
  return sprite;
}

export interface SunTimes {
  sunrise: number;
  sunset: number;
  /** Midday height of the sun, 0 (on the horizon) to 1 (overhead). */
  peak: number;
}

/** Sunrise and sunset in local clock hours for a date and latitude (standard solar declination formula). */
export function sunTimes(date: Date, latitude: number): SunTimes {
  const dayOfYear = Math.floor((date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) / 86_400_000);
  const declination = AXIAL_TILT * Math.sin(((2 * Math.PI) / 365) * (284 + dayOfYear));
  const rad = Math.PI / 180;
  const cosHourAngle = THREE.MathUtils.clamp(-Math.tan(latitude * rad) * Math.tan(declination * rad), -1, 1);
  const halfDay = Math.acos(cosHourAngle) / rad / 15;

  // Clocks run ahead of the sun: about half an hour in most zones, one more in summer time.
  const january = new Date(date.getFullYear(), 0, 1).getTimezoneOffset();
  const summerTime = date.getTimezoneOffset() < january ? 1 : 0;
  const solarNoon = 12.5 + summerTime;
  return {
    sunrise: solarNoon - halfDay,
    sunset: solarNoon + halfDay,
    peak: Math.max(0, Math.sin((90 - Math.abs(latitude - declination)) * rad)),
  };
}

/** Position on the daily course: 0 at rising, π at setting, then on below the horizon until 2π. */
function courseAngle(hour: number, times: SunTimes): number {
  const day = times.sunset - times.sunrise;
  const sinceRise = (((hour - times.sunrise) % 24) + 24) % 24;
  if (sinceRise <= day) return (sinceRise / day) * Math.PI;
  return Math.PI + ((sinceRise - day) / (24 - day)) * Math.PI;
}

/** 0 at new moon, 0.5 at full moon. */
export function moonPhase(date: Date): number {
  const days = (date.getTime() - KNOWN_NEW_MOON) / 86_400_000;
  return (((days % SYNODIC_MONTH_DAYS) + SYNODIC_MONTH_DAYS) % SYNODIC_MONTH_DAYS) / SYNODIC_MONTH_DAYS;
}

function skyLook(hour: number, times: SunTimes): Look {
  const stops: [number, Look][] = [
    [times.sunrise - TWILIGHT_HOURS, NIGHT],
    [times.sunrise, DAWN],
    [times.sunrise + 0.7, GOLDEN_AM],
    [times.sunrise + FULL_DAY_AFTER_HOURS + 0.3, DAY],
    [times.sunset - FULL_DAY_AFTER_HOURS - 0.3, DAY],
    [times.sunset - 0.7, GOLDEN_PM],
    [times.sunset, DUSK],
    [times.sunset + TWILIGHT_HOURS, NIGHT],
  ];
  // Short days (winter, `?lat=` near the poles) would otherwise put the stops out of order.
  for (let i = 1; i < stops.length; i++) stops[i]![0] = Math.max(stops[i]![0], stops[i - 1]![0]);
  if (hour <= stops[0]![0] || hour >= stops.at(-1)![0]) return NIGHT;
  const next = stops.findIndex(([at]) => at > hour);
  const [startHour, a] = stops[next - 1]!;
  const [endHour, b] = stops[next]!;
  const k = (hour - startHour) / Math.max(1e-6, endHour - startHour);
  const blend = (x: number, y: number) => x + (y - x) * k;
  return {
    top: mix(a.top, b.top, k),
    middle: mix(a.middle, b.middle, k),
    bottom: mix(a.bottom, b.bottom, k),
    light: mix(a.light, b.light, k),
    lightPower: blend(a.lightPower, b.lightPower),
    ambientPower: blend(a.ambientPower, b.ambientPower),
    skyBounce: mix(a.skyBounce, b.skyBounce, k),
    groundBounce: mix(a.groundBounce, b.groundBounce, k),
    stars: blend(a.stars, b.stars),
    rim: mix(a.rim, b.rim, k),
    rimPower: blend(a.rimPower, b.rimPower),
    glow: blend(a.glow, b.glow),
  };
}

/**
 * The sky follows the computer's clock: the sun rises and sets at the hours of the current date,
 * the moon trails it by its phase, and both sit in the world behind the islands like the clouds.
 * `?hour=21.5` freezes the time of day to preview it.
 */
export class Sky {
  /** Where the main light comes from (sun by day, moon by night); the caller places the light itself. */
  readonly lightDirection = new THREE.Vector3(0.5, 1, 0.4).normalize();
  /** 0 in full day, 1 at night. */
  night = 0;
  /** Pinned time of day from the settings; `?hour=` still wins. */
  hourOverride: number | undefined;
  latitude: number | undefined;
  /** The clouds' own copy of their material, blushed by the sky's colour. */
  cloudMaterial?: THREE.MeshStandardMaterial;
  private scene: THREE.Scene;
  private sun: THREE.Object3D;
  private moon: THREE.Object3D;
  private stars: THREE.Points;
  private glow: THREE.Sprite;
  private mainLight: THREE.DirectionalLight;
  private ambient: THREE.HemisphereLight;
  private sinceUpdate = Infinity;

  constructor(scene: THREE.Scene, assets: Assets, mainLight: THREE.DirectionalLight, ambient: THREE.HemisphereLight) {
    this.scene = scene;
    this.mainLight = mainLight;
    this.ambient = ambient;

    // Small enough to read as far away rather than as a prop behind the nearest island.
    this.sun = this.celestial(assets.clone('sun'), 8, '#ffe9a8');
    this.moon = this.celestial(assets.clone('moon'), 6.5, '#cfd8ff');

    // Stars all around, below included: the view looks down into the sky as much as up.
    const positions = new Float32Array(STAR_COUNT * 3);
    const phases = new Float32Array(STAR_COUNT);
    const direction = new THREE.Vector3();
    for (let i = 0; i < STAR_COUNT; i++) {
      direction.randomDirection().multiplyScalar(STAR_RADIUS);
      positions.set([direction.x, direction.y, direction.z], i * 3);
      phases[i] = Math.random() * Math.PI * 2;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('phase', new THREE.BufferAttribute(phases, 1));
    // Each star twinkles on its own beat, which a plain PointsMaterial cannot do.
    this.stars = new THREE.Points(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: { time: { value: 0 }, opacity: { value: 0 }, pixelRatio: { value: 1 } },
        vertexShader: `
          attribute float phase;
          uniform float time;
          uniform float pixelRatio;
          varying float vGlow;
          void main() {
            vGlow = 0.55 + 0.45 * sin(time * (0.8 + fract(phase) * 1.6) + phase);
            gl_PointSize = (1.4 + vGlow * 1.4) * pixelRatio;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          uniform float opacity;
          varying float vGlow;
          void main() {
            float edge = 1.0 - smoothstep(0.2, 0.5, length(gl_PointCoord - 0.5));
            gl_FragColor = vec4(vec3(1.0), opacity * vGlow * edge);
          }`,
        transparent: true,
        depthWrite: false,
      }),
    );
    scene.add(this.stars);

    // Normal blending, not additive: the canvas is drawn with alpha over the CSS sky.
    this.glow = haloSprite('#ffb47a', '40', 0.2);
    this.glow.scale.setScalar(150);
    this.glow.visible = false;
    scene.add(this.glow);
  }

  private celestial(model: THREE.Object3D, scale: number, glow: string): THREE.Object3D {
    model.scale.setScalar(scale);
    model.traverse((node) => {
      // Distance fog would wash the sun and moon out completely.
      if (node instanceof THREE.Mesh) {
        const material = (node.material as THREE.MeshStandardMaterial).clone();
        material.fog = false;
        node.material = material;
      }
    });
    model.add(haloSprite(glow));
    // The models face +Z; turn that face back toward the islands, away from the far wall.
    model.rotation.y = Math.atan2(-WALL_CENTRE.x, -WALL_CENTRE.z);
    this.scene.add(model);
    return model;
  }

  /** Applies changed settings on the next frame instead of up to five seconds later. */
  refresh(): void {
    this.sinceUpdate = Infinity;
  }

  /** `still` (reduced motion) holds the stars' twinkle. */
  update(dt: number, pixelRatio: number, still: boolean): void {
    const stars = (this.stars.material as THREE.ShaderMaterial).uniforms;
    if (!still) stars.time!.value = (stars.time!.value + dt) % TIME_WRAP;
    stars.pixelRatio!.value = pixelRatio;
    ATMOSPHERE.pixelRatio.value = pixelRatio;
    ATMOSPHERE.skyHeight.value = Math.floor(window.innerHeight * pixelRatio);
    ATMOSPHERE.calm.value = still ? 1 : 0;
    if (!still) ATMOSPHERE.worldTime.value = (ATMOSPHERE.worldTime.value + dt) % TIME_WRAP;
    this.sinceUpdate += dt;
    if (this.sinceUpdate < 5) return;
    this.sinceUpdate = 0;

    const now = new Date();
    const clock = parameter('hour') ?? this.hourOverride ?? now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
    const hour = ((clock % 24) + 24) % 24;
    const times = sunTimes(now, parameter('lat') ?? this.latitude ?? DEFAULT_LATITUDE);
    const look = skyLook(hour, times);

    document.body.style.background = `linear-gradient(${look.top} 0%, ${look.middle} 55%, ${look.bottom} 100%)`;
    // Linear means no conversion: the fog gradient takes the same raw sRGB values as the CSS one.
    ATMOSPHERE.skyTop.value.setStyle(look.top, THREE.LinearSRGBColorSpace);
    ATMOSPHERE.skyMiddle.value.setStyle(look.middle, THREE.LinearSRGBColorSpace);
    ATMOSPHERE.skyBottom.value.setStyle(look.bottom, THREE.LinearSRGBColorSpace);
    // USE_FOG only exists while the scene has a fog.
    (this.scene.fog as THREE.Fog).color.set(look.middle);
    ATMOSPHERE.rimColor.value.set(look.rim).multiplyScalar(look.rimPower);
    // Hue only: normalised to unit luminance, so reflections keep their strength.
    const env = ATMOSPHERE.envTint.value.set(look.skyBounce).lerp(tint.set(look.middle), 0.3);
    env.multiplyScalar(1 / Math.max(0.05, 0.2126 * env.r + 0.7152 * env.g + 0.0722 * env.b));
    ATMOSPHERE.night.value = look.stars;
    this.cloudMaterial?.emissive.set(look.middle).multiplyScalar(0.22);
    this.mainLight.color.set(look.light);
    this.mainLight.intensity = look.lightPower;
    this.ambient.intensity = look.ambientPower;
    this.ambient.color.set(look.skyBounce);
    this.ambient.groundColor.set(look.groundBounce);
    this.night = look.stars;
    this.scene.environmentIntensity = ENVIRONMENT_POWER * (1 - 0.7 * look.stars);
    stars.opacity!.value = look.stars;
    this.stars.visible = look.stars > 0.001;

    const sunAngle = courseAngle(hour, times);
    // The moon crosses the same sky later than the sun, by a full day over one lunar month.
    const moonAngle = courseAngle(hour - moonPhase(now) * 24, times);
    this.place(this.sun, sunAngle, times.peak);
    this.place(this.moon, moonAngle, times.peak);
    // A daytime moon is real but read as a second sun in this sky.
    if (look.stars < 0.3) this.moon.visible = false;

    const glow = look.glow * THREE.MathUtils.smoothstep(Math.sin(sunAngle), -0.15, 0.1);
    this.glow.position.copy(this.sun.position);
    // Kept faint, so the area behind the usage dock is not washed out.
    (this.glow.material as THREE.SpriteMaterial).opacity = 0.45 * glow;
    (this.glow.material as THREE.SpriteMaterial).color.set(look.light);
    this.glow.visible = glow > 0.01;

    const lightAngle = Math.sin(sunAngle) > 0 ? sunAngle : moonAngle;
    // Slanted across the view rather than from behind the camera, so shadows show beside things.
    this.lightDirection.set(-Math.cos(lightAngle) * 14, Math.abs(Math.sin(lightAngle)) * 10 + 6, -3).normalize();
  }

  private place(body: THREE.Object3D, angle: number, peak: number): void {
    const height = Math.sin(angle);
    // A low winter sun draws a flatter arc than a summer one.
    const arc = ARC_HEIGHT * (0.55 + 0.45 * peak);
    body.position
      .copy(WALL_CENTRE)
      .addScaledVector(WALL_ALONG, -Math.cos(angle) * ARC_HALF_WIDTH)
      .setY(HORIZON_Y + height * arc);
    body.visible = height > -0.05;
  }
}
