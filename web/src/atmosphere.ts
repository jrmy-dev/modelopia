import * as THREE from 'three';

/**
 * Values shared by every material: the sky gradient behind the canvas, the hour's rim and
 * reflection tints, and the clock of the GPU-side animations. The sky writes them; materials hold
 * these very objects as uniforms, so nothing recompiles when they change.
 */
export const ATMOSPHERE = {
  // Raw sRGB, like the CSS gradient: three applies fog after the colour-space conversion.
  skyTop: { value: new THREE.Color() },
  skyMiddle: { value: new THREE.Color() },
  skyBottom: { value: new THREE.Color() },
  /** Drawing-buffer height in pixels, to place a fragment on the CSS gradient. */
  skyHeight: { value: 1 },
  rimColor: { value: new THREE.Color(0, 0, 0) },
  envTint: { value: new THREE.Color(1, 1, 1) },
  /** Seconds, wrapped every hour so float32 sines stay smooth in a tab open for days; frozen by reduced motion. */
  worldTime: { value: 0 },
  night: { value: 0 },
  pixelRatio: { value: 1 },
  calm: { value: 0 },
};

/**
 * Fog that fades into the exact sky colour behind each fragment, a thin sky-coloured rim light
 * and reflections tinted by the hour. Installed on Material.prototype, so any material that sets
 * its own onBeforeCompile (wind, flutter, liquid...) must call this first or it silently loses
 * fog and rim.
 */
export function patchAtmosphere(shader: THREE.WebGLProgramParametersWithUniforms): void {
  if (!shader.fragmentShader.includes('#include <fog_pars_fragment>')) return;
  const { skyTop, skyMiddle, skyBottom, skyHeight, rimColor, envTint } = ATMOSPHERE;
  Object.assign(shader.uniforms, { skyTop, skyMiddle, skyBottom, skyHeight, rimColor, envTint });
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <fog_pars_fragment>',
      `#include <fog_pars_fragment>
uniform vec3 skyTop; uniform vec3 skyMiddle; uniform vec3 skyBottom; uniform float skyHeight; uniform vec3 rimColor; uniform vec3 envTint;`,
    )
    .replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  float atmoV = 1.0 - gl_FragCoord.y / skyHeight;
  vec3 atmoSky = atmoV < 0.55 ? mix( skyTop, skyMiddle, atmoV / 0.55 ) : mix( skyMiddle, skyBottom, ( atmoV - 0.55 ) / 0.45 );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, atmoSky, fogFactor );
#endif`,
    )
    .replace(
      '#include <lights_fragment_end>',
      `#if defined( RE_IndirectSpecular ) && defined( USE_ENVMAP )
  iblIrradiance *= envTint;
  radiance *= envTint;
#endif
#include <lights_fragment_end>
#if defined( RE_IndirectDiffuse )
  // Starts at 0.55 so island tops, seen at about 0.48 from the default view, stay unlit; the
  // albedo keeps provider hues and the baked AO keeps crevices dark.
  float atmoRim = smoothstep( 0.55, 1.0, 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ) );
  reflectedLight.indirectDiffuse += rimColor * atmoRim * diffuseColor.rgb;
#endif`,
    );
}

/**
 * Must run before the first compile. The default customProgramCacheKey is onBeforeCompile's
 * source, the same for every material, so programs are shared exactly as before.
 */
export function installAtmosphere(): void {
  THREE.Material.prototype.onBeforeCompile = patchAtmosphere;
}
