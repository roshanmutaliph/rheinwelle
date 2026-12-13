import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compassName, beaufort, windVsRiver } from '../src/wind.js';

test('Windrichtung, Beaufort und Wind zum Fluss', () => {
  assert.equal(compassName(0), 'N');
  assert.equal(compassName(359), 'N');
  assert.equal(compassName(247), 'WSW');
  assert.equal(compassName(90), 'O');
  assert.equal(beaufort(0), 0);
  assert.equal(beaufort(18), 3);
  assert.equal(beaufort(30), 5);
  // Rhein fließt im Revier nach Norden (≈ 350°): Wind aus Nord weht flussauf → gegen die Strömung
  assert.equal(windVsRiver(0, 350), 'gegen die Strömung');
  assert.equal(windVsRiver(180, 350), 'mit der Strömung');
  assert.equal(windVsRiver(270, 350), 'quer zum Fluss');
});
