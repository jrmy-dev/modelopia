import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { PROVIDERS } from '../shared/protocol.ts';
import { FAMILY_COLORS } from '../web/src/look.ts';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');

/** Every node name in the GLB, read from its JSON chunk so the test needs no loader. */
function glbNames(): Set<string> {
  const glb = readFileSync(new URL('web/public/models.glb', root));
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.toString('ascii', 16, 20), 'JSON');
  const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as { nodes: { name?: string }[] };
  // Assets.clone() uses getObjectByName, which searches the whole tree, not only the scene roots.
  return new Set(json.nodes.flatMap((node) => (node.name ? [node.name] : [])));
}

const literals = (text: string) => [...text.matchAll(/'([^']+)'/g)].map((match) => match[1]!);

/** Matches each pattern against a source file; an empty match means the scan went stale, not that nothing is used. */
function scan(path: string, pattern: RegExp): string[] {
  const found = [...source(path).matchAll(pattern)].flatMap((match) => literals(match[1]!));
  assert.ok(found.length > 0, `no model names matched ${pattern} in ${path}: update this test`);
  return found;
}

/** The names the page asks models.glb for, read from the client source so the list follows it. */
function requestedNames(): Set<string> {
  const names = new Set<string>();
  const add = (list: string[]) => list.forEach((name) => names.add(name));

  for (const file of readdirSync(new URL('web/src/', root)).filter((name) => name.endsWith('.ts'))) {
    add([...source(`web/src/${file}`).matchAll(/\bclone\('([^']+)'\)/g)].map((match) => match[1]!));
  }
  add(scan('web/src/look.ts', /accessory: ('[^']+')/g));
  add(scan('web/src/main.ts', /CLOUD_SHAPES = \[([^\]]*)\]/g));
  add(scan('web/src/scenery.ts', /ISLAND_SHAPES = \[([^\]]*)\]/g));
  add(scan('web/src/scenery.ts', /(?:trees|ground|landmarks): \[([^\]]*)\]/g));
  add(scan('web/src/scenery.ts', /\bplace\(('[^']+')/g));
  add(scan('web/src/scenery.ts', /pick\(\[([^\]]*)\]/g));

  const stations = source('web/src/island.ts').match(/const STATIONS[^=]*= \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(stations, 'STATIONS not found in web/src/island.ts: update this test');
  add([...stations.matchAll(/^\s*(\w+):/gm)].map((match) => match[1]!));

  // Dyed providers borrow body_codex instead of having a body of their own (character.ts).
  const dyedBlock = source('web/src/character.ts').match(/const DYED_BODIES[^=]*= \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(dyedBlock, 'DYED_BODIES not found in web/src/character.ts: update this test');
  const dyed = new Set([...dyedBlock.matchAll(/^\s*(\w+):/gm)].map((match) => match[1]!));
  add(PROVIDERS.filter((provider) => !dyed.has(provider)).map((provider) => `body_${provider}`));
  if (dyed.size > 0) names.add('body_codex');
  add(Object.keys(FAMILY_COLORS).map((family) => `head_${family}`));
  return names;
}

test('models.glb has every model the page clones by name', () => {
  const available = glbNames();
  const requested = requestedNames();
  // A floor so a broken scan cannot pass by finding almost nothing.
  assert.ok(requested.size >= 40, `only ${requested.size} names found in web/src`);
  const missing = [...requested].filter((name) => !available.has(name)).sort();
  assert.deepEqual(missing, [], `missing from web/public/models.glb: ${missing.join(', ')}`);
});
