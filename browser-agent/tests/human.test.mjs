import test from 'node:test';
import assert from 'node:assert/strict';
import { personaFor, idle, humanClick, glance } from '../dist/human.js';

const fakePage = () => {
  const moves = [];
  return {
    moves,
    isClosed: () => false,
    viewportSize: () => ({ width: 1600, height: 900 }),
    evaluate: async () => undefined,
    mouse: { move: async (x, y) => { moves.push([x, y]); } },
  };
};

test('each account has its own stable hand; accounts differ', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const hands = ids.map(personaFor);
  assert.deepEqual(personaFor(ids[0]), hands[0], 'same account → same habits');
  assert.equal(new Set(hands.map(h => JSON.stringify(h))).size, ids.length, 'no two accounts alike');
  assert.ok(new Set(hands.map(h => h.maxTime)).size > 20, 'move speed varies between accounts');
  for (const h of hands) {
    assert.ok(h.maxTime >= 0.6 && h.maxTime <= 1.8);
    assert.ok(h.idleMin < h.idleMax && h.hoverMin < h.hoverMax);
    assert.ok(h.restX >= 0.3 && h.restX <= 0.7 && h.restY >= 0.3 && h.restY <= 0.7);
  }
});

test('idle moves stay on the page and never repeat the same path', async () => {
  const hand = { ...personaFor('a'), idleMin: 5, idleMax: 15 };
  const a = fakePage(), b = fakePage();
  await idle(a, hand, 250); await idle(b, hand, 250);
  assert.ok(a.moves.length >= 5, `the hand moved (${a.moves.length})`);
  for (const [x, y] of [...a.moves, ...b.moves]) assert.ok(x >= 8 && x <= 1592 && y >= 8 && y <= 892, `${x},${y} inside`);
  assert.notDeepEqual(a.moves.slice(0, 5), b.moves.slice(0, 5), 'random every time');
  let stopped = false;
  await assert.rejects(idle(fakePage(), hand, 5000, () => { if (stopped) throw new Error('INTERRUPTED'); stopped = true; }), /INTERRUPTED/);
});

test('a click lands at a random point inside the control, after reaching for it', async () => {
  const page = fakePage();
  const hand = { ...personaFor('b'), hoverMin: 1, hoverMax: 3 };
  const clicks = [];
  const target = { boundingBox: async () => ({ x: 100, y: 200, width: 80, height: 30 }), click: async o => { clicks.push(o); } };
  for (let i = 0; i < 12; i++) await humanClick(page, target, hand, { timeout: 1000 });
  assert.equal(clicks.length, 12);
  for (const c of clicks) {
    assert.ok(c.position.x >= 2 && c.position.x <= 78 && c.position.y >= 2 && c.position.y <= 28);
    assert.equal(c.timeout, 1000); assert.ok(c.delay >= 35 && c.delay <= 140);
  }
  assert.ok(new Set(clicks.map(c => `${c.position.x},${c.position.y}`)).size > 6, 'not the same pixel every time');
  assert.deepEqual(page.moves.at(-1), [Math.round(100 + clicks.at(-1).position.x), Math.round(200 + clicks.at(-1).position.y)], 'the cursor goes where it clicks');
  // No box (hidden / detached): falls back to a plain click.
  const plain = []; await humanClick(page, { boundingBox: async () => null, click: async o => { plain.push(o); } }, hand, { timeout: 5 });
  assert.deepEqual(plain, [{ timeout: 5 }]);
  await glance(page, hand); // smoke
});
