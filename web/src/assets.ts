import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Sky bodies and clouds float far from the islands, and the fire makes its own light.
const UNSHADOWED = new Set(['cloud', 'sun', 'moon', 'flame']);

/** The Blender-built model library; every asset is cloned by name. */
export class Assets {
  private library: THREE.Object3D;

  private constructor(library: THREE.Object3D) {
    this.library = library;
  }

  static async load(url: string): Promise<Assets> {
    const gltf = await new GLTFLoader().loadAsync(url);
    return new Assets(gltf.scene);
  }

  clone(name: string): THREE.Object3D {
    const source = this.library.getObjectByName(name);
    if (!source) throw new Error(`Missing model "${name}" in models.glb`);
    const copy = source.clone(true);
    copy.position.set(0, 0, 0);
    if (!UNSHADOWED.has(name)) {
      copy.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        node.castShadow = !(node.material as THREE.Material).transparent;
        node.receiveShadow = true;
      });
    }
    return copy;
  }
}

export function makeLabel(text: string, background: string, color = '#2b3440'): THREE.Sprite {
  const fontSize = 44;
  const padding = 22;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `600 ${fontSize}px system-ui, "Segoe UI", sans-serif`;
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + padding * 2;
  canvas.height = fontSize + padding * 1.4;

  ctx.font = font;
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, canvas.height, canvas.height / 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);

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
