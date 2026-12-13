import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDestination, endsBeforeRevier } from '../src/destination.js';

const revier = { vonKm: 693.0, bisKm: 695.8 };

test('Ziele erkennen', () => {
  assert.equal(parseDestination('KARLSRUHE').km, 360);
  assert.equal(parseDestination('ANTWERPEN HAFEN - KA').km, 900);
  assert.equal(parseDestination('GODORF  SHELL').place, 'Köln-Godorf');
  const c = parseDestination('DEWLG03900TERMC06722');
  assert.equal(c.place, 'Wesseling');
  assert.equal(c.km, 672.2);
  assert.equal(parseDestination('KOLN').place, 'Köln');
  assert.equal(parseDestination(''), null);
});

test('Bergfahrer, die vor dem Revier halten', () => {
  const at = (dest, posKm, group = 'Güterschiff') => endsBeforeRevier(parseDestination(dest), { posKm, direction: 'upstream', group, revier });
  assert.equal(at('LEVERKUSEN', 730)?.state, 'vorher');
  assert.equal(at('KOELN NIEHL', 720)?.state, 'vorher');
  assert.equal(at('KARLSRUHE', 730), null); // fährt durch
  assert.equal(at('ROTTERDAM', 730), null); // Ziel hinter dem Schiff → veraltet
  assert.equal(at('KOLN', 730)?.state, 'unklar');
  assert.equal(at('KOLN', 730, 'Fahrgastschiff'), null);
  assert.equal(at('DECGN03900TERMC06890', 730), null); // Köln km 689 → nach dem Revier
  assert.equal(at('DECGN03900TERMC06950', 730)?.state, 'vorher'); // Köln km 695 (Niehl)
  assert.equal(endsBeforeRevier(parseDestination('LEVERKUSEN'), { posKm: 730, direction: 'downstream', revier }), null);
});
