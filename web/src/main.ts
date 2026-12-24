import '@fontsource-variable/nunito';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { AgentState, ServerMessage } from '../../shared/protocol.ts';
import { Alerts } from './alerts.ts';
import { Assets } from './assets.ts';
import { installAtmosphere } from './atmosphere.ts';
import { setGroundBlobs, setNight } from './character.ts';
import { UsageHub } from './hub.ts';
import { ICONS } from './icons.ts';
import { Inspector } from './inspector.ts';
import { Island, islandHome, setFireGlow } from './island.ts';
import { cliLogo } from './logos.ts';
import { PROVIDER_COLORS, PROVIDER_NAMES, shortModel } from './look.ts';
import { createSettingsPanel, loadSettings, showNetworkAddresses, type Settings } from './settings.ts';
import { Sky } from './sky.ts';
import { readStore, writeStore } from './storage.ts';
import { createUsageDock } from './usage.ts';

// Before anything can compile: a program built without it would miss the sky fog and rim light.
installAtmosphere();

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
// Neutral rather than AgX: it keeps the CLI colours of flags and bodies recognisable.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// The tab stays open all day: shadows are redrawn every other frame, which the slow bob of the islands hides.
renderer.shadowMap.autoUpdate = false;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfeaff, 60, 160);
// The old texture is not disposed on a restore: its GPU memory went with the lost context, and
// disposing it would only make WebGL warn about deleting objects from another context.
function buildEnvironment(): void {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  room.dispose();
  pmrem.dispose();
}
buildEnvironment();
// A lost context (GPU reset, sleep) takes the prefiltered environment with it, and three cannot
// re-render a render target on its own: without this the reflections stay gone until a reload.
renderer.domElement.addEventListener('webglcontextrestored', () => {
  buildEnvironment();
  renderer.shadowMap.needsUpdate = true;
});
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

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const params = new URLSearchParams(location.search);
// The landing page embeds the demo: the world only, and the wheel left to scroll the page.
const embedded = import.meta.env.MODE === 'demo' && params.get('embed') === '1';
controls.enableZoom = !embedded;
document.body.classList.toggle('compact', embedded || params.get('compact') === '1');
document.body.classList.toggle('demo', import.meta.env.MODE === 'demo');
const settings = loadSettings();
const calm = () => (settings.motion === 'system' ? reducedMotion.matches : settings.motion === 'reduced');
/** Frame-rate cap while agents work; 0 leaves it to the screen. */
let maxFps = 0;

// An idle archipelago does not need 60 frames a second: past a few seconds without an agent at
// work, a server message or a hand on the view, it drops to a slow frame rate.
const IDLE_FPS = 20;
const WAKE_MS = 8000;
let lastWake = performance.now();
let anyoneWorking = false;
const wake = () => (lastWake = performance.now());
// Not OrbitControls' 'change': auto-framing follows the bobbing islands, so it fires nearly every frame.
for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) window.addEventListener(type, wake, { passive: true });

let autoFrame = true;
/** Session whose island the camera follows; undefined frames the whole archipelago. */
let focusedSession: string | undefined;
controls.addEventListener('start', () => (autoFrame = false));

function recenter(): void {
  focusedSession = undefined;
  autoFrame = true;
  wake();
  markFollowed();
}
document.getElementById('recenter')!.innerHTML = ICONS.recenter;
document.getElementById('recenter')!.addEventListener('click', recenter);

const hudEl = document.getElementById('hud')!;
const collapseEl = document.getElementById('collapse')!;
function renderCollapse(): void {
  const collapsed = hudEl.classList.contains('collapsed');
  collapseEl.innerHTML = collapsed ? ICONS.down : ICONS.up;
  collapseEl.title = collapsed ? 'Show the sessions' : 'Hide the sessions';
  collapseEl.setAttribute('aria-label', collapseEl.title);
  collapseEl.setAttribute('aria-expanded', String(!collapsed));
}
collapseEl.addEventListener('click', () => {
  hudEl.classList.toggle('collapsed');
  writeStore('modelopia.hud', hudEl.classList.contains('collapsed') ? 'collapsed' : 'open');
  renderCollapse();
});
// A phone starts with the list folded, so the islands are what it sees first.
const hudDefault = window.innerWidth < 600 ? 'collapsed' : 'open';
hudEl.classList.toggle('collapsed', (readStore('modelopia.hud') ?? hudDefault) === 'collapsed');
renderCollapse();

const pixelRatio = () => Math.min(window.devicePixelRatio, settings.quality === 'high' ? 2 : settings.quality === 'balanced' ? 1.5 : 1);

function resize(): void {
  // Browser zoom and a move to another screen change devicePixelRatio and fire a resize.
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// Labels are drawn into canvases once: the font has to be there before the first one.
const [assets] = await Promise.all([Assets.load(`${import.meta.env.BASE_URL}models.glb`), document.fonts.load('700 44px "Nunito Variable"')]);

const clouds: THREE.Object3D[] = [];
const CLOUD_SHAPES = ['cloud', 'cloud_long', 'cloud_tall', 'cloud_small', 'cloud_wide'];
for (let i = 0; i < 9; i++) {
  const cloud = assets.clone(CLOUD_SHAPES[i % CLOUD_SHAPES.length]!);
  // Mirrored and turned, the same shape reads as another cloud.
  cloud.rotation.y = (Math.random() - 0.5) * 0.8 + (Math.random() < 0.5 ? Math.PI : 0);
  cloud.position.set((Math.random() - 0.5) * 140, -6 + Math.random() * 16, -20 - Math.random() * 60);
  cloud.userData.size = 1.5 + Math.random() * 2.5;
  cloud.scale.setScalar(cloud.userData.size);
  scene.add(cloud);
  clouds.push(cloud);
}

const sky = new Sky(scene, assets, sun, ambient);
// The library's white also dresses mushrooms and stations: the clouds get their own copy to blush at dusk.
for (const cloud of clouds) {
  cloud.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    sky.cloudMaterial ??= (node.material as THREE.MeshStandardMaterial).clone();
    node.material = sky.cloudMaterial;
  });
}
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

const sessionRow = (sessionKey: string) => [...sessionsEl.querySelectorAll<HTMLElement>('li')].find((row) => row.dataset.session === sessionKey);
const inspector = new Inspector(document.getElementById('inspector')!, (sessionKey) => sessionRow(sessionKey)?.focus());

function upsert(agent: AgentState): void {
  agents.set(agent.id, agent);
  inspector.record(agent);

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
  inspector.forget(id);
  islands.get(agent.sessionKey)?.remove(id);
}

function handle(message: ServerMessage): void {
  if (message.type === 'snapshot') {
    const alive = new Set(message.agents.map((a) => a.id));
    for (const id of [...agents.keys()]) if (!alive.has(id)) remove(id);
    // Main agents first so helpers find their session's model.
    for (const agent of [...message.agents].sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId))) upsert(agent);
    showUsage(message.usage);
    // The demo has no server, so nothing to share.
    if (message.lan) showNetworkAddresses(settingsEl, message.lan);
  } else if (message.type === 'agent') {
    upsert(message.agent);
  } else if (message.type === 'usage') {
    showUsage(message.usage);
  } else {
    remove(message.id);
  }
  wake();
  renderHud();
}

const showUsage = createUsageDock(document.getElementById('usage')!, hub);

const statusEl = document.getElementById('status')!;
const sessionsEl = document.getElementById('sessions')!;
const emptyEl = document.getElementById('empty')!;

function focusSession(sessionKey: string): void {
  focusedSession = sessionKey;
  autoFrame = true;
  wake();
  markFollowed();
}

/** Marks the row of the island the camera follows, without rebuilding the list. */
function markFollowed(): void {
  // Not sessionsEl: recenter() can run from a click while the models still load, before it exists.
  for (const row of document.querySelectorAll<HTMLElement>('#sessions li')) {
    if (row.dataset.session === focusedSession) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
}

/** When each session started waiting: rows are rebuilt on every message, so the pulse resumes where it was. */
const pulsed = new Map<string, number>();
/** Three 1.6 s pings (index.html). */
const PULSE_MS = 4800;

const sessionName = (main: AgentState) => main.project ?? PROVIDER_NAMES[main.provider];
const alerts = new Alerts(document.getElementById('alerts')!, focusSession);

function renderHud(): void {
  anyoneWorking = [...agents.values()].some((a) => a.activity !== 'idle');
  const mains = [...agents.values()].filter((a) => !a.parentId);
  emptyEl.hidden = mains.length > 0;
  // Rows are rebuilt on every message: keep the keyboard focus on the same session's row.
  const focusedRow = (document.activeElement as HTMLElement | null)?.dataset.session;
  const waiting = new Set<string>();
  sessionsEl.replaceChildren(
    ...mains.map((main, index) => {
      const team = [...agents.values()].filter((a) => a.sessionKey === main.sessionKey);
      const li = document.createElement('li');
      li.dataset.session = main.sessionKey;
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      li.title = index < 9 ? `Look at this island (${index + 1})` : 'Look at this island';
      li.style.setProperty('--accent', PROVIDER_COLORS[main.provider]);
      li.classList.toggle('idle', team.every((a) => a.activity === 'idle'));
      if (main.sessionKey === focusedSession) li.setAttribute('aria-current', 'true');
      li.addEventListener('click', () => focusSession(main.sessionKey));
      li.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        focusSession(main.sessionKey);
        // The keyboard cannot click a character, so the row opens its leader's card instead.
        inspector.show(main.id, true);
      });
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
        alert.setAttribute('role', 'img');
        alert.setAttribute('aria-label', alert.title);
        waiting.add(main.sessionKey);
        const now = performance.now();
        const start = pulsed.get(main.sessionKey) ?? now;
        pulsed.set(main.sessionKey, start);
        if (now - start < PULSE_MS) {
          alert.classList.add('fresh');
          // Negative delay: a rebuilt row picks the pulse up mid-way instead of restarting it.
          alert.style.animationDelay = `${start - now}ms`;
        }
        li.append(alert);
      }
      return li;
    }),
  );
  for (const key of pulsed.keys()) if (!waiting.has(key)) pulsed.delete(key);
  if (focusedRow) sessionRow(focusedRow)?.focus();
  // Last, so a failing alert can never leave the session list unrendered.
  alerts.update(agents.values(), sessionName);
}

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
  const key = event.key.toLowerCase();
  if (key === 'escape' && inspector.open) inspector.close();
  else if (key === 'r' || key === 'escape') recenter();
  // The demo hides the bell: no chime or notification prompt for a page of simulated agents.
  else if (key === 'm' && import.meta.env.MODE !== 'demo') alerts.toggle();
  else if (/^[1-9]$/.test(key)) {
    const row = sessionsEl.children[Number(key) - 1] as HTMLElement | undefined;
    if (row?.dataset.session) focusSession(row.dataset.session);
  }
});

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function pick(event: PointerEvent | MouseEvent): { sessionKey: string; agentId?: string } | undefined {
  pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  let best: { sessionKey: string; agentId?: string; distance: number } | undefined;
  for (const [sessionKey, island] of islands) {
    const hit = island.pick(raycaster.ray);
    // A character always wins over the island under it, however near the island's rim is.
    if (hit && (!best || (!!hit.agentId === !!best.agentId ? hit.distance < best.distance : !!hit.agentId))) best = { sessionKey, ...hit };
  }
  return best;
}

// A click is a press that did not drag the view around.
let pressedAt: { x: number; y: number } | undefined;
renderer.domElement.addEventListener('pointerdown', (event) => (pressedAt = { x: event.clientX, y: event.clientY }));
renderer.domElement.addEventListener('pointerup', (event) => {
  const moved = pressedAt ? Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) : Infinity;
  pressedAt = undefined;
  if (moved > 5 || event.button !== 0) return;
  const hit = pick(event);
  if (!hit) return;
  focusSession(hit.sessionKey);
  if (hit.agentId) inspector.show(hit.agentId);
});
renderer.domElement.addEventListener('dblclick', (event) => {
  if (!pick(event)) recenter();
});
renderer.domElement.addEventListener('pointermove', (event) => {
  if (event.buttons !== 0) return;
  renderer.domElement.style.cursor = pick(event) ? 'pointer' : '';
});

function applySettings(next: Settings): void {
  sky.hourOverride = next.theme === 'day' ? 13 : next.theme === 'night' ? 23 : undefined;
  sky.latitude = next.latitude;
  sky.refresh();
  alerts.volume = next.volume;
  // castShadow rather than shadowMap.enabled: switching the latter would recompile every material.
  sun.castShadow = next.quality !== 'low';
  setGroundBlobs(next.quality === 'low');
  resize();
  maxFps = next.quality === 'high' ? 0 : 30;
  document.body.classList.toggle('calm', calm());
  document.body.classList.toggle('low', next.quality === 'low');
  wake();
}

const settingsEl = document.getElementById('settings')!;
const settingsButton = document.getElementById('settings-button')!;
settingsButton.innerHTML = ICONS.settings;
settingsButton.addEventListener('click', () => {
  settingsEl.hidden = !settingsEl.hidden;
  settingsButton.setAttribute('aria-expanded', String(!settingsEl.hidden));
});
createSettingsPanel(settingsEl, settings, applySettings);
reducedMotion.addEventListener('change', () => applySettings(settings));
applySettings(settings);

const statusText = statusEl.querySelector<HTMLElement>('.sr-only')!;
function setStatus(live: boolean, text: string): void {
  statusEl.classList.toggle('live', live);
  statusEl.title = text;
  // A live region announces its text, not its label; and only a real change, not every retry.
  if (statusText.textContent !== text) statusText.textContent = text;
}

/** Pending switch to the offline look, armed by the first failed connection, not by each retry. */
let offlineTimer: ReturnType<typeof setTimeout> | undefined;
function connect(): void {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.addEventListener('open', () => {
    setStatus(true, 'Live');
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    // The snapshot that follows puts the world right again.
    document.body.classList.remove('offline');
  });
  socket.addEventListener('message', (event) => handle(JSON.parse(event.data as string) as ServerMessage));
  socket.addEventListener('close', () => {
    setStatus(false, 'Reconnecting…');
    // A restart takes a moment; past that, the last state on screen would pass for the present.
    offlineTimer ??= setTimeout(() => {
      document.body.classList.add('offline');
      anyoneWorking = false;
      alerts.resetTab();
    }, 5000);
    setTimeout(connect, 1500);
  });
}
if (import.meta.env.MODE === 'demo') {
  setStatus(true, 'Demo: simulated sessions');
  const { startDemo } = await import('./demo.ts');
  startDemo(handle);
} else {
  connect();
}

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

  // A long glide across the sky is the kind of motion reduced-motion users ask to be spared.
  const ease = calm() ? 1 : Math.min(1, dt * 2);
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

const themeMeta = document.querySelector<HTMLMetaElement>('meta[name=theme-color]');
/** Set once the first frame is on screen, so the page can fade its loading state out. */
let ready = false;

const clock = new THREE.Clock();
let frame = 0;
let lastFrame = 0;
let offscreen = false;
if (embedded) new IntersectionObserver(([entry]) => (offscreen = !entry!.isIntersecting)).observe(renderer.domElement);
renderer.setAnimationLoop((now) => {
  if (offscreen) return;
  const idle = !anyoneWorking && now - lastWake > WAKE_MS;
  // A little slack, so a 60 Hz screen does not skip every other frame it could have kept.
  const fps = idle ? IDLE_FPS : maxFps;
  if (fps > 0 && now - lastFrame < 1000 / fps - 4) return;
  lastFrame = now;
  // At the slow rate every frame redraws its shadows, or they would lag visibly behind the bobbing islands.
  renderer.shadowMap.needsUpdate = idle || frame++ % 2 === 0;
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  // Reduced motion stills the purely decorative motion; characters keep moving, since that is the news.
  const still = calm();

  for (const [key, island] of islands) {
    island.labelsWanted = settings.labels || (focusedSession ? key === focusedSession : islands.size === 1);
    island.update(dt, t, still);
    if (island.gone) {
      island.dispose();
      islands.delete(key);
      if (focusedSession === key) {
        focusedSession = undefined;
        markFollowed();
      }
    }
  }
  hub.update(dt, t, still);
  sky.update(dt, renderer.getPixelRatio(), still);
  setFireGlow(sky.night);
  setNight(sky.night);
  // Two thresholds, so dusk does not flicker the panels between their day and night looks.
  if (sky.night > 0.6 !== document.body.classList.contains('night') && (sky.night > 0.6 || sky.night < 0.4)) {
    document.body.classList.toggle('night', sky.night > 0.6);
    themeMeta?.setAttribute('content', sky.night > 0.6 ? '#141a33' : '#8ecbff');
  }
  for (const cloud of clouds) {
    if (!still) cloud.position.x += dt * 0.6;
    if (cloud.position.x > 80) cloud.position.x = -80;
    // Clouds swell in at one end of their lane and shrink away at the other instead of popping back.
    const edge = Math.min(1, (80 - Math.abs(cloud.position.x)) / 20);
    cloud.scale.setScalar(Math.max(edge * edge * (3 - 2 * edge), 0.001) * cloud.userData.size);
  }

  frameIslands(dt);
  fitShadow(dt);
  controls.update();
  renderer.render(scene, camera);
  if (!ready) {
    ready = true;
    document.body.classList.add('ready');
  }
});
