import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Sky bodies and clouds float far from the islands, and the fire makes its own light.
const UNSHADOWED = new Set(['cloud', 'cloud_long', 'cloud_tall', 'cloud_small', 'cloud_wide', 'sun', 'moon', 'flame']);
// Ground scatter is too low for its shadow to show, and an island base has nothing below to darken:
// they still receive shadows, but skipping them roughly halves the shadow pass.
const NO_CAST = new Set(['flowers', 'rock', 'bush', 'stump', 'sprout', 'pumpkin', 'cairn', 'crystal', 'pond']);

/** The Blender-built model library; every asset is cloned by name. */
export class Assets {
  private library: THREE.Object3D;

  private constructor(library: THREE.Object3D) {
    this.library = library;
  }

  static async load(url: string): Promise<Assets> {
    const gltf = await new GLTFLoader().loadAsync(url);
    gltf.scene.traverse((node) => {
      // Smooth fog and sky ramps band on 8-bit screens; Material.copy carries the flag to dyed clones.
      if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) node.material.dithering = true;
    });
    return new Assets(gltf.scene);
  }

  /** Every library material with this name, since several meshes may each carry their own instance. */
  materials(name: string): THREE.MeshStandardMaterial[] {
    const found = new Set<THREE.MeshStandardMaterial>();
    this.library.traverse((node) => {
      if (node instanceof THREE.Mesh && !Array.isArray(node.material) && node.material.name === name) found.add(node.material as THREE.MeshStandardMaterial);
    });
    return [...found];
  }

  clone(name: string): THREE.Object3D {
    const source = this.library.getObjectByName(name);
    if (!source) throw new Error(`Missing model "${name}" in models.glb`);
    const copy = source.clone(true);
    copy.position.set(0, 0, 0);
    if (!UNSHADOWED.has(name)) {
      const casts = !NO_CAST.has(name) && !name.startsWith('island_');
      copy.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        const material = node.material as THREE.Material;
        // A blossom-sized shadow is invisible, and a casting petal would split off a draw call of its
        // own on every island; the snowman's scarf is already shaded by its body.
        node.castShadow = casts && !material.transparent && material.name !== 'petal';
        node.receiveShadow = true;
      });
    }
    return copy;
  }
}

/** A pill of text that always faces the camera; `dot` adds a coloured mark before the text. */
export function makeLabel(text: string, background: string, color = '#2b3440', dot?: string): THREE.Sprite {
  const fontSize = 44;
  const padding = 22;
  const dotSize = dot ? 22 : 0;
  const dotGap = dot ? 14 : 0;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `700 ${fontSize}px "Nunito Variable", system-ui, sans-serif`;
  ctx.font = font;
  const textWidth = Math.ceil(ctx.measureText(text).width);
  canvas.width = textWidth + dotSize + dotGap + padding * 2;
  canvas.height = fontSize + padding * 1.4;

  ctx.font = font;
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, canvas.height, canvas.height / 2);
  ctx.fill();
  if (dot) {
    ctx.fillStyle = dot;
    ctx.beginPath();
    ctx.arc(padding + dotSize / 2, canvas.height / 2, dotSize / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, padding + dotSize + dotGap + textWidth / 2, canvas.height / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }));
  const height = 0.34;
  sprite.scale.set((height * canvas.width) / canvas.height, height, 1);
  return sprite;
}

export function disposeLabel(sprite: THREE.Sprite): void {
  sprite.removeFromParent();
  sprite.material.map?.dispose();
  sprite.material.dispose();
}
