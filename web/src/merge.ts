import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Bakes every plain mesh under `group` into one mesh per material and shadow setting, in the
 * group's own space: an island's trees, rocks and stations never move on their own, and a few
 * dozen draw calls each add up fast across an archipelago. Returns the new geometries, which the
 * caller owns and must dispose.
 */
export function mergeStatic(group: THREE.Object3D): THREE.BufferGeometry[] {
  group.updateMatrixWorld(true);
  const toGroup = group.matrixWorld.clone().invert();
  const buckets = new Map<string, { material: THREE.Material; cast: boolean; receive: boolean; parts: THREE.BufferGeometry[]; sources: THREE.Mesh[] }>();

  group.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || node instanceof THREE.InstancedMesh || node instanceof THREE.SkinnedMesh) return;
    if (Array.isArray(node.material) || Object.keys(node.geometry.morphAttributes).length > 0) return;
    // A vertex shader that reads the mesh's own space (the flag's flutter) needs it left alone.
    if ((node.material as THREE.Material).userData.keepLocal) return;
    const geometry = node.geometry as THREE.BufferGeometry;
    // Geometries only merge when they carry the same attributes the same way.
    const layout = Object.keys(geometry.attributes).sort().join(',') + (geometry.index ? ':indexed' : '');
    const key = `${node.material.uuid}|${node.castShadow}|${node.receiveShadow}|${layout}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: node.material, cast: node.castShadow, receive: node.receiveShadow, parts: [], sources: [] };
      buckets.set(key, bucket);
    }
    bucket.parts.push(geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(toGroup, node.matrixWorld)));
    bucket.sources.push(node);
  });

  const created: THREE.BufferGeometry[] = [];
  for (const bucket of buckets.values()) {
    // A single mesh gains nothing; a bucket that fails to merge keeps its original meshes.
    const merged = bucket.parts.length > 1 ? mergeGeometries(bucket.parts) : null;
    for (const part of bucket.parts) part.dispose();
    if (!merged) continue;
    for (const source of bucket.sources) source.removeFromParent();
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.cast;
    mesh.receiveShadow = bucket.receive;
    group.add(mesh);
    created.push(merged);
  }
  return created;
}
