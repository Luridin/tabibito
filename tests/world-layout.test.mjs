import test from 'node:test';
import assert from 'node:assert/strict';
import load from './load-typescript.mjs';

const { computeWorldLayout, getFolderStandPoint } = load('lib/world-layout.ts');

function makeCountries(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `C${i + 1}`,
    name: `Country ${i + 1}`,
    flag: '🏳️',
  }));
}

test('up to 4 countries fit on a single non-scrolling screen', () => {
  for (const n of [1, 2, 3, 4]) {
    const layout = computeWorldLayout(makeCountries(n));
    assert.equal(layout.isScrollable, false);
    assert.equal(layout.worldWidthVw, 100);
    assert.equal(Object.keys(layout.folderPositions).length, n);
  }
});

test('6, 12, and 20 countries auto-expand horizontally with non-overlapping spacing', () => {
  for (const n of [6, 12, 20]) {
    const countries = makeCountries(n);
    const layout = computeWorldLayout(countries);
    assert.equal(layout.isScrollable, true);
    assert.ok(layout.worldWidthVw > 100);

    const screenXs = countries.map((c) => (layout.folderPositions[c.id].x / 100) * layout.worldWidthVw);
    for (let i = 1; i < screenXs.length; i++) {
      const gapVw = screenXs[i] - screenXs[i - 1];
      assert.ok(gapVw >= 28, `Expected >=28vw between folders for n=${n}, got ${gapVw}`);
    }

    for (const c of countries) {
      const pt = layout.folderPositions[c.id];
      const stand = getFolderStandPoint(pt, layout.worldWidthVw);
      assert.ok(stand.x > 0 && stand.x < 100);
      assert.ok(stand.y >= 20 && stand.y <= 85);
    }
  }
});
