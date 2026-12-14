import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSample, emptyAt, type Sample } from '../web/src/forecast.ts';

const MINUTE = 60_000;

function history(points: [number, number][]): Sample[] {
  return points.reduce<Sample[]>((samples, [minute, usedPercent]) => addSample(samples, { at: minute * MINUTE, usedPercent }), []);
}

test('projects the moment the window runs out at the recent pace', () => {
  assert.equal(emptyAt(history([[0, 40], [20, 50]])), 120 * MINUTE);
});

test('says nothing with too little history or no growth', () => {
  assert.equal(emptyAt(history([[0, 40], [5, 50]])), undefined);
  assert.equal(emptyAt(history([[0, 40], [30, 40]])), undefined);
});

test('says nothing when the window resets before running out', () => {
  assert.equal(emptyAt(history([[0, 40], [20, 50]]), 60 * MINUTE), undefined);
});

test('starts over after a reset', () => {
  assert.deepEqual(history([[0, 80], [20, 90], [30, 5]]), [{ at: 30 * MINUTE, usedPercent: 5 }]);
});

test('keeps only the ends of a flat stretch', () => {
  const samples = history([[0, 40], [10, 40], [20, 40], [30, 50]]);
  assert.deepEqual(samples.map((sample) => sample.at / MINUTE), [0, 20, 30]);
});
