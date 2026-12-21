import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';
import { boxesOverlap, outOfBoundsAxes } from '../js/geometry.js';

function noConflicts(state) {
  const st = M.computeStatus(state);
  assert.equal(st.errors.size, 0, JSON.stringify([...st.errors]));
  for (const unit of state.units) {
    const entries = M.unitEntries(state, unit.id);
    for (const e of entries) {
      assert.deepEqual(outOfBoundsAxes(e.box, unit), []);
      for (const o of entries) if (o !== e) assert.equal(boxesOverlap(e.box, o.box), false);
    }
  }
}

test('addItem creates qty unplaced instances; qty changes add/remove', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  const it = M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 3 });
  assert.equal(s.instances.length, 3);
  assert.ok(s.instances.every((i) => i.unitId === null));
  M.autoPlace(s, s.instances[0], u.id);
  M.updateItem(s, it.id, { qty: 5 });
  assert.equal(s.instances.length, 5);
  M.updateItem(s, it.id, { qty: 1 });
  assert.equal(s.instances.length, 1);
  assert.equal(s.instances[0].unitId, u.id, 'placed instance is kept over unplaced ones');
});

test('quantity is clamped to 1..MAX_QTY', () => {
  const s = M.emptyState();
  const it = M.addItem(s, { label: 'X', L: 1, B: 1, H: 1, qty: 0 });
  assert.equal(it.qty, 1);
  M.updateItem(s, it.id, { qty: 100000 });
  assert.equal(it.qty, M.MAX_QTY);
  assert.equal(s.instances.length, M.MAX_QTY);
});

test('marking an item upright resets tipped instances', () => {
  const s = M.emptyState();
  const it = M.addItem(s, { label: 'Fridge', L: 60, B: 60, H: 180, qty: 1 });
  s.instances[0].perm = [0, 1, 2];
  M.updateItem(s, it.id, { upright: true });
  assert.deepEqual(s.instances[0].perm, [0, 2, 1]);
  assert.ok(M.orientationOptions(it).every((o) => o.size[1] === 180));
});

test('computeStatus flags out-of-bounds and overlapping items in red', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 50, H: 100 });
  M.addItem(s, { label: 'A', L: 60, B: 50, H: 50, qty: 2 });
  const [a, b] = s.instances;
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0 });
  Object.assign(b, { unitId: u.id, x: 50, y: 0, z: 0 });
  let st = M.computeStatus(s);
  assert.ok(st.errors.get(a.id).some((t) => t.startsWith('Overlaps A')));
  assert.ok(st.errors.get(b.id).some((t) => t.includes('length')));
  assert.equal(st.units.get(u.id).conflicts, 2);
  b.x = 40; b.y = 50; // on top, overlapping a's top area and still in bounds
  st = M.computeStatus(s);
  assert.equal(st.errors.size, 0);
  M.updateUnit(s, u.id, { H: 90 }); // shrink the unit: the stack no longer fits
  st = M.computeStatus(s);
  assert.deepEqual(st.errors.get(b.id), ['Does not fit inside U (height)']);
});

test('computeStatus warns about floating and barely supported items', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 10, B: 10, H: 10, qty: 2 });
  const [a, b] = s.instances;
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0 });
  Object.assign(b, { unitId: u.id, x: 50, y: 30, z: 0 });
  assert.match(M.computeStatus(s).warnings.get(b.id)[0], /Floating/);
  Object.assign(b, { x: 8, y: 10 });
  assert.match(M.computeStatus(s).warnings.get(b.id)[0], /Unstable/);
});

test('autoPlace with allowConflict still places, visibly in conflict', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 20 });
  M.addItem(s, { label: 'Support', L: 60, B: 100, H: 10, qty: 1, upright: true });
  M.addItem(s, { label: 'Plank', L: 100, B: 100, H: 10, qty: 1, upright: true });
  const [support, plank] = s.instances;
  assert.equal(M.autoPlace(s, support, u.id), true);
  assert.equal(M.autoPlace(s, plank, u.id), false);
  assert.equal(plank.unitId, null);
  assert.equal(M.autoPlace(s, plank, u.id, { allowConflict: true }), false);
  assert.deepEqual([plank.unitId, plank.x, plank.y, plank.z], [u.id, 0, 0, 0]);
  assert.ok(M.computeStatus(s).errors.has(plank.id));
});

test('autoPackAll packs without conflicts and reports leftovers', () => {
  const s = M.emptyState();
  M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Cube', L: 50, B: 50, H: 50, qty: 9 });
  const r = M.autoPackAll(s);
  assert.deepEqual(r, { placed: 8, total: 9 });
  noConflicts(s);
});

test('the sample plan has no conflicts', () => {
  const s = M.sampleState();
  noConflicts(s);
  assert.ok(s.instances.every((i) => i.unitId), 'everything in the sample is placed');
});

test('removing a unit takes its items out; removing an item deletes its instances', () => {
  const s = M.sampleState();
  const unit = s.units[0];
  M.removeUnit(s, unit.id);
  assert.ok(s.instances.every((i) => i.unitId !== unit.id));
  const item = s.items[0];
  M.removeItem(s, item.id);
  assert.ok(s.instances.every((i) => i.itemId !== item.id));
});

test('settleUnits applies gravity', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 10, B: 10, H: 10, qty: 1 });
  Object.assign(s.instances[0], { unitId: u.id, y: 42 });
  M.settleUnits(s);
  assert.equal(s.instances[0].y, 0);
});

test('the no-room fallback stays red under gravity without moving other items', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 50, H: 100 });
  M.addItem(s, { label: 'Shelf', L: 30, B: 50, H: 80, qty: 1, upright: true });
  M.addItem(s, { label: 'Board', L: 100, B: 50, H: 10, qty: 1, upright: true });
  M.addItem(s, { label: 'Tall', L: 60, B: 50, H: 90, qty: 1, upright: true });
  const [shelf, board, tall] = s.instances;
  Object.assign(shelf, { unitId: u.id, x: 70, y: 0, z: 0 });
  Object.assign(board, { unitId: u.id, x: 0, y: 80, z: 0 });
  const before = JSON.parse(JSON.stringify(s));
  assert.equal(M.autoPlace(s, tall, u.id, { allowConflict: true }), false);
  assert.deepEqual([tall.x, tall.y, tall.z], [0, 0, 0]);
  M.settleUnits(s, null, before);
  assert.equal(board.y, 80, 'the board is not lifted');
  assert.equal(tall.y, 0);
  assert.ok(M.computeStatus(s).errors.has(tall.id), 'the fallback item is red');
});

test('settleUnits lifts what rested on an item when it is tipped taller', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 40, B: 40, H: 20, qty: 1 });
  M.addItem(s, { label: 'B', L: 40, B: 40, H: 10, qty: 1 });
  M.addItem(s, { label: 'C', L: 40, B: 40, H: 10, qty: 1 });
  const [a, b, c] = s.instances;
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0, perm: [0, 2, 1] });
  Object.assign(b, { unitId: u.id, x: 0, y: 20, z: 0 });
  Object.assign(c, { unitId: u.id, x: 0, y: 30, z: 0 });
  const before = JSON.parse(JSON.stringify(s));
  a.perm = [0, 1, 2];
  M.settleUnits(s, null, before);
  assert.deepEqual([a.y, b.y, c.y], [0, 40, 50]);
  noConflicts(s);
});

test('sanitizeState round-trips a real plan', () => {
  const s = M.sampleState();
  const back = M.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back, s);
});

test('sanitizeState rejects garbage and repairs inconsistencies', () => {
  assert.throws(() => M.sanitizeState(null), /not a Storage Unit Planner file/);
  assert.throws(() => M.sanitizeState({ units: [{ label: 'U', L: -1, B: 1, H: 1 }], items: [] }), /length must be a positive number/);
  const fixed = M.sanitizeState({
    units: [{ id: 'u1', label: 'U', L: 10, B: 10, H: 10 }],
    items: [{ id: 'i1', label: 'I', L: 1, B: 1, H: 1, qty: 3, color: 'red', upright: true }],
    instances: [
      { id: 'x1', itemId: 'i1', unitId: 'gone', x: 5, y: 5, z: 5, perm: [0, 1, 2] },
      { id: 'x1', itemId: 'nope', unitId: 'u1', x: 0, y: 0, z: 0, perm: [0, 2, 1] },
    ],
  });
  assert.equal(fixed.instances.length, 3, 'topped up to qty');
  assert.equal(fixed.instances[0].unitId, null, 'unknown unit -> unplaced');
  assert.deepEqual(fixed.instances[0].perm, [0, 2, 1], 'upright enforced');
  assert.match(fixed.items[0].color, /^#[0-9a-f]{6}$/i);
  assert.equal(new Set(fixed.instances.map((i) => i.id)).size, 3, 'ids are unique');
});
