import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { AgentState, ServerMessage } from '../../shared/protocol.ts';
import { Alerts } from './alerts.ts';
import { Assets } from './assets.ts';
import { UsageHub } from './hub.ts';
import { ICONS } from './icons.ts';
import { Island, islandHome, setFireGlow } from './island.ts';
import { cliLogo } from './logos.ts';
import { PROVIDER_COLORS, PROVIDER_NAMES, shortModel } from './look.ts';
import { Sky } from './sky.ts';
import { createUsageDock } from './usage.ts';

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
// Neutral rather than AgX: it keeps the CLI colours of flags and bodies recognisable.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// The tab stays open all day: shadows are redrawn every other frame, which the slow bob of the islands hides.
renderer.shadowMap.autoUpdate = false;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfeaff, 60, 160);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();
const ambient = new THREE.HemisphereLight(0xffffff, 0x9fb7c9, 1.5);
scene.add(ambient);
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 800);
camera.position.set(13, 11, 17);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = 1.45;
controls.minDistance = 6;
controls.maxDistance = 120;

let autoFrame = true;
/** Session whose island the camera follows; undefined frames the whole archipelago. */
let focusedSession: string | undefined;
controls.addEventListener('start', () => (autoFrame = false));
document.getElementById('recenter')!.innerHTML = ICONS.recenter;
document.getElementById('recenter')!.addEventListener('click', () => {
  focusedSession = undefined;
  autoFrame = true;
});

function resize(): void {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const assets = await Assets.load('/models.glb');

const clouds: THREE.Object3D[] = [];
for (let i = 0; i < 9; i++) {
  const cloud = assets.clone('cloud');
  cloud.position.set((Math.random() - 0.5) * 140, -6 + Math.random() * 16, -20 - Math.random() * 60);
  cloud.scale.setScalar(1.5 + Math.random() * 2.5);
  scene.add(cloud);
  clouds.push(cloud);
}

const sky = new Sky(scene, assets, sun, ambient);
const hub = new UsageHub(assets);
scene.add(hub.group);

const agents = new Map<string, AgentState>();
const islands = new Map<string, Island>();

// Handle for poking at the live world from the browser console while developing.
if (import.meta.env.DEV) Object.assign(window, { modelopia: { islands, agents, renderer, scene, camera } });

function freeSlot(): number {
  const used = new Set([...islands.values()].map((island) => island.slot));
  let slot = 0;
  while (used.has(slot)) slot++;
  return slot;
}

function upsert(agent: AgentState): void {
  agents.set(agent.id, agent);

  let island = islands.get(agent.sessionKey);
  if (!island) {
    const slot = freeSlot();
    // The island is grown from the project name, so the same project always looks the same;
    // its flag takes the colour of the CLI that owns the session.
    const owner = agent.sessionKey.split(':')[0] as keyof typeof PROVIDER_COLORS;
    const project = agent.project ?? agent.sessionKey;
    island = new Island(assets, agent.sessionKey, project, PROVIDER_COLORS[owner], slot, islandHome(slot));
    islands.set(agent.sessionKey, island);
    scene.add(island.group);
  }
  island.upsert(agent);
  if (!agent.parentId) {
    // A long folder name would stretch its sign across the whole archipelago.
    const name = agent.project ?? PROVIDER_NAMES[agent.provider];
    island.setLabel(name.length > 24 ? `${name.slice(0, 23)}…` : name, PROVIDER_COLORS[agent.provider]);
  }
}

function remove(id: string): void {
  const agent = agents.get(id);
  if (!agent) return;
  agents.delete(id);
  islands.get(agent.sessionKey)?.remove(id);
}

function handle(message: ServerMessage): void {
  if (message.type === 'snapshot') {
    const alive = new Set(message.agents.map((a) => a.id));
    for (const id of [...agents.keys()]) if (!alive.has(id)) remove(id);
    // Main agents first so helpers find their session's model.
    for (const agent of [...message.agents].sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId))) upsert(agent);
    showUsage(message.usage);
  } else if (message.type === 'agent') {
    upsert(message.agent);
  } else if (message.type === 'usage') {
    showUsage(message.usage);
  } else {
    remove(message.id);
  }
  renderHud();
}

const showUsage = createUsageDock(document.getElementById('usage')!, hub);

const statusEl = document.getElementById('status')!;
const sessionsEl = document.getElementById('sessions')!;
const emptyEl = document.getElementById('empty')!;

function focusSession(sessionKey: string): void {
  focusedSession = sessionKey;
  autoFrame = true;
}

const sessionName = (main: AgentState) => main.project ?? PROVIDER_NAMES[main.provider];
const alerts = new Alerts(document.getElementById('alerts')!, focusSession);

function renderHud(): void {
  alerts.update(agents.values(), sessionName);
  const mains = [...agents.values()].filter((a) => !a.parentId);
  emptyEl.hidden = mains.length > 0;
  sessionsEl.replaceChildren(
    ...mains.map((main) => {
      const team = [...agents.values()].filter((a) => a.sessionKey === main.sessionKey);
      const li = document.createElement('li');
      li.style.cursor = 'pointer';
      li.title = 'Look at this island';
      li.addEventListener('click', () => focusSession(main.sessionKey));
      const dot = cliLogo(main.provider, PROVIDER_NAMES[main.provider]);

      const meta = document.createElement('div');
      meta.className = 'meta';
      const title = document.createElement('b');
      title.textContent = main.project ?? PROVIDER_NAMES[main.provider];
      const detail = document.createElement('span');
      const helpers = team.length - 1;
      // The coloured dot already says which CLI runs the session.
      detail.textContent = [
        shortModel(main.model),
        // "Edit island.ts" says more than "Edit" alone.
        [main.tool ?? main.activity, main.target].filter(Boolean).join(' '),
        helpers ? `+${helpers} helper${helpers > 1 ? 's' : ''}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      meta.append(title, detail);
      li.append(dot, meta);

      if (team.some((a) => a.needsUser)) {
        const alert = document.createElement('span');
        alert.className = 'alert';
        alert.innerHTML = ICONS.waiting;
        alert.title = 'Waiting for you';
        li.append(alert);
      }
      return li;
    }),
  );
}

function connect(): void {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  const setStatus = (live: boolean) => {
    statusEl.classList.toggle('live', live);
    statusEl.title = live ? 'Live' : 'Reconnecting…';
  };
  socket.addEventListener('open', () => setStatus(true));
  socket.addEventListener('message', (event) => handle(JSON.parse(event.data as string) as ServerMessage));
  socket.addEventListener('close', () => {
    setStatus(false);
    setTimeout(connect, 1500);
  });
}
connect();

const focus = new THREE.Vector3();
const desiredCamera = new THREE.Vector3();

function frameIslands(dt: number): void {
  if (!autoFrame || (islands.size === 0 && !hub.group.visible)) return;
  const focused = focusedSession ? islands.get(focusedSession) : undefined;
  const framed = focused ? [focused.group] : [...islands.values()].map((island) => island.group);
  // The hub sits at the centre of the spiral, so the wide shot always keeps it in view.
  if (!focused && hub.group.visible) framed.push(hub.group);
  focus.set(0, 0, 0);
  for (const group of framed) focus.add(group.position);
  focus.divideScalar(framed.length);
  let radius = focused ? 6 : 9;
  for (const group of framed) radius = Math.max(radius, group.position.distanceTo(focus) + 9);

  const ease = Math.min(1, dt * 2);
  controls.target.lerp(focus, ease);
  desiredCamera.set(0.55, 0.5, 0.72).normalize().multiplyScalar(radius * 2.3).add(focus);
  camera.position.lerp(desiredCamera, ease);
}

const SHADOW_DISTANCE = 80;
const lightDirection = new THREE.Vector3(0.5, 1, 0.4).normalize();
const lightBasis = new THREE.Matrix4();
const lightAxes = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
const shadowCentre = new THREE.Vector3();
let shadowPlaced = false;
const ORIGIN = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The sun's shadow box covers the whole archipelago, whatever the camera looks at. Its centre is
 * snapped to whole shadow texels across the light, so shadow edges do not shimmer as islands bob.
 */
function fitShadow(dt: number): void {
  // Eased, so the handover from sun to moon swings the shadows round instead of popping them.
  lightDirection.lerp(sky.lightDirection, shadowPlaced ? Math.min(1, dt * 0.5) : 1).normalize();
  shadowPlaced = true;

  const groups = [...islands.values()].map((island) => island.group);
  if (hub.group.visible) groups.push(hub.group);
  shadowCentre.set(0, 0, 0);
  for (const group of groups) shadowCentre.add(group.position);
  if (groups.length > 0) shadowCentre.divideScalar(groups.length);
  let radius = 10;
  for (const group of groups) radius = Math.max(radius, group.position.distanceTo(shadowCentre) + 8);
  // Whole steps, so the box (and texel size) does not change every frame.
  radius = Math.ceil(radius / 4) * 4;

  const box = sun.shadow.camera;
  if (box.right !== radius) {
    box.left = box.bottom = -radius;
    box.right = box.top = radius;
    box.near = 1;
    box.far = SHADOW_DISTANCE * 2;
    box.updateProjectionMatrix();
  }
  const texel = (2 * radius) / sun.shadow.mapSize.x;
  lightBasis.lookAt(lightDirection, ORIGIN, UP).extractBasis(...lightAxes);
  for (const axis of [lightAxes[0], lightAxes[1]]) {
    const along = shadowCentre.dot(axis);
    shadowCentre.addScaledVector(axis, Math.round(along / texel) * texel - along);
  }
  sun.target.position.copy(shadowCentre);
  sun.position.copy(shadowCentre).addScaledVector(lightDirection, SHADOW_DISTANCE);
}

const clock = new THREE.Clock();
let frame = 0;
renderer.setAnimationLoop(() => {
  renderer.shadowMap.needsUpdate = frame++ % 2 === 0;
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;

  for (const [key, island] of islands) {
    island.labelsWanted = focusedSession ? key === focusedSession : islands.size === 1;
    island.update(dt, t);
    if (island.gone) {
      island.dispose();
      islands.delete(key);
    }
  }
  hub.update(dt, t);
  sky.update(dt);
  setFireGlow(sky.night);
  // Two thresholds, so dusk does not flicker the panels between their day and night looks.
  if (sky.night > 0.6 !== document.body.classList.contains('night') && (sky.night > 0.6 || sky.night < 0.4)) {
    document.body.classList.toggle('night', sky.night > 0.6);
  }
  for (const cloud of clouds) {
    cloud.position.x += dt * 0.6;
    if (cloud.position.x > 80) cloud.position.x = -80;
  }

  frameIslands(dt);
  fitShadow(dt);
  controls.update();
  renderer.render(scene, camera);
});
