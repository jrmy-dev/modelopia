import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { patchAtmosphere, TINTED_LIGHTS_FRAGMENT_MAPS } from '../web/src/atmosphere.ts';

// The shader patches are string replacements on three's chunks: a three upgrade that renames or
// rewrites one fails silently or breaks compilation, and CI never renders a frame to notice.
const LIT = ['standard', 'physical', 'lambert', 'phong'] as const;

test('every chunk the shader patches anchor on still exists in the lit materials', () => {
  for (const name of LIT) {
    const { vertexShader, fragmentShader } = THREE.ShaderLib[name];
    for (const anchor of ['common', 'begin_vertex']) assert.ok(vertexShader.includes(`#include <${anchor}>`), `${name} vertex: ${anchor}`);
    for (const anchor of ['common', 'fog_pars_fragment', 'fog_fragment', 'lights_fragment_maps', 'lights_fragment_end', 'opaque_fragment']) {
      assert.ok(fragmentShader.includes(`#include <${anchor}>`), `${name} fragment: ${anchor}`);
    }
  }
});

test('the environment tint reaches both image-based lighting terms', () => {
  assert.match(TINTED_LIGHTS_FRAGMENT_MAPS, /envTint \* getIBLIrradiance\( geometryNormal \)/);
  assert.match(TINTED_LIGHTS_FRAGMENT_MAPS, /radiance \+= envTint \* iblRadiance;/);
});

test('the patched fragment shader keeps no anchor unreplaced and declares its uniforms', () => {
  for (const name of LIT) {
    const shader = { ...THREE.ShaderLib[name], uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib[name].uniforms) };
    patchAtmosphere(shader as unknown as THREE.WebGLProgramParametersWithUniforms);
    assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'), name);
    assert.ok(!shader.fragmentShader.includes('#include <fog_fragment>'), name);
    assert.ok(shader.fragmentShader.includes('uniform vec3 envTint;'), name);
    assert.ok('envTint' in shader.uniforms && 'rimColor' in shader.uniforms, name);
  }
});
