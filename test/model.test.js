import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';
import { boxesOverlap, outOfBoundsAxes } from '../js/geometry.js';

/** Checks the active layout. */
function noConflicts(state) {
  const st = M.computeStatus(state);
  assert.equal(st.errors.size, 0, JSON.stringify([...st.errors]));
  for (const unit of M.activeLayout(state).units) {
    const entries = M.unitEntries(state, unit.id);
    for (const e of entries) {
      assert.deepEqual(outOfBoundsAxes(e.box, unit), []);
      for (const o of entries) if (o !== e) assert.equal(boxesOverlap(e.box, o.box), false);
    }
  }
}

const units = (s) => M.activeLayout(s).units;
const instances = (s) => M.activeLayout(s).instances;
const allIds = (s) => [
  ...s.layouts.map((l) => l.id),
  ...s.items.map((i) => i.id),
  ...s.layouts.flatMap((l) => [...l.units.map((u) => u.id), ...l.instances.map((x) => x.id)]),
];

test('emptyState has one empty, active layout', () => {
  const s = M.emptyState();
  assert.equal(s.version, 2);
  assert.equal(s.layouts.length, 1);
  assert.equal(s.activeLayoutId, s.layouts[0].id);
  assert.equal(M.activeLayout(s), s.layouts[0]);
  assert.deepEqual([s.layouts[0].label, s.layouts[0].units, s.layouts[0].instances], ['Layout 1', [], []]);
  assert.deepEqual(s.items, []);
});

test('addItem creates qty unplaced instances; qty changes add/remove', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  const it = M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 3 });
  assert.equal(instances(s).length, 3);
  assert.ok(instances(s).every((i) => i.unitId === null));
  M.autoPlace(s, instances(s)[0], u.id);
  M.updateItem(s, it.id, { qty: 5 });
  assert.equal(instances(s).length, 5);
  M.updateItem(s, it.id, { qty: 1 });
  assert.equal(instances(s).length, 1);
  assert.equal(instances(s)[0].unitId, u.id, 'placed instance is kept over unplaced ones');
});

test('quantity is clamped to 1..MAX_QTY', () => {
  const s = M.emptyState();
  const it = M.addItem(s, { label: 'X', L: 1, B: 1, H: 1, qty: 0 });
  assert.equal(it.qty, 1);
  M.updateItem(s, it.id, { qty: 100000 });
  assert.equal(it.qty, M.MAX_QTY);
  assert.equal(instances(s).length, M.MAX_QTY);
});

test('marking an item upright resets tipped instances', () => {
  const s = M.emptyState();
  const it = M.addItem(s, { label: 'Fridge', L: 60, B: 60, H: 180, qty: 1 });
  instances(s)[0].perm = [0, 1, 2];
  M.updateItem(s, it.id, { upright: true });
  assert.deepEqual(instances(s)[0].perm, [0, 2, 1]);
  assert.ok(M.orientationOptions(it).every((o) => o.size[1] === 180));
});

test('computeStatus flags out-of-bounds and overlapping items in red', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 50, H: 100 });
  M.addItem(s, { label: 'A', L: 60, B: 50, H: 50, qty: 2 });
  const [a, b] = instances(s);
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
  const [a, b] = instances(s);
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0 });
  Object.assign(b, { unitId: u.id, x: 50, y: 30, z: 0 });
  assert.match(M.computeStatus(s).warnings.get(b.id)[0], /Floating/);
  Object.assign(b, { x: 8, y: 10 });
  assert.match(M.computeStatus(s).warnings.get(b.id)[0], /Unstable/);
});

test('computeStatus counts placed and total instances of the requested layout', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 3 });
  const other = M.addLayout(s);
  let st = M.computeStatus(s);
  assert.deepEqual([st.placed, st.total], [0, 3]);
  assert.equal(M.autoPlace(s, instances(s)[0], u.id), true);
  assert.equal(M.autoPlace(s, instances(s)[1], u.id), true);
  st = M.computeStatus(s);
  assert.deepEqual([st.placed, st.total], [2, 3]);
  assert.deepEqual([st.units.get(u.id).count], [2]);
  st = M.computeStatus(s, other.id);
  assert.deepEqual([st.placed, st.total, st.units.size, st.errors.size], [0, 3, 0, 0]);
});

test('a failed autoPlace leaves the instance untouched', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 20 });
  M.addItem(s, { label: 'Support', L: 60, B: 100, H: 10, qty: 1, upright: true });
  M.addItem(s, { label: 'Plank', L: 100, B: 100, H: 10, qty: 1, upright: true });
  const [support, plank] = instances(s);
  assert.equal(M.autoPlace(s, support, u.id), true);
  const unplaced = structuredClone(plank);
  assert.equal(M.autoPlace(s, plank, u.id), false);
  assert.deepEqual(plank, unplaced, 'an unplaced instance stays unplaced, as it was');
  assert.equal(M.computeStatus(s).errors.size, 0);

  // A placed instance that cannot move into a full unit stays where it is.
  const full = M.addUnit(s, { label: 'Full', L: 60, B: 100, H: 10 });
  const filler = M.addItem(s, { label: 'Filler', L: 60, B: 100, H: 10, qty: 1, upright: true });
  const fillerInst = instances(s).find((x) => x.itemId === filler.id);
  assert.equal(M.autoPlace(s, fillerInst, full.id), true);
  const placed = structuredClone(support);
  assert.equal(M.autoPlace(s, support, full.id), false);
  assert.deepEqual(support, placed);
  assert.equal(M.autoPlace(s, plank, 'no-such-unit'), false);
  assert.deepEqual(plank, unplaced);
});

test('autoPackAll packs without conflicts and reports leftovers', () => {
  const s = M.emptyState();
  M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Cube', L: 50, B: 50, H: 50, qty: 9 });
  const r = M.autoPackAll(s);
  assert.deepEqual(r, { placed: 8, total: 9 });
  noConflicts(s);
  const left = instances(s).filter((i) => !i.unitId);
  assert.equal(left.length, 1);
  assert.deepEqual([left[0].x, left[0].y, left[0].z], [0, 0, 0], 'the leftover is unplaced');
});

test('autoPackAll only repacks the active layout', () => {
  const s = M.emptyState();
  const first = M.activeLayout(s);
  M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Cube', L: 50, B: 50, H: 50, qty: 2 });
  M.autoPackAll(s);
  const snapshot = structuredClone(first);
  const second = M.addLayout(s);
  M.setActiveLayout(s, second.id);
  M.addUnit(s, { label: 'V', L: 50, B: 50, H: 50 });
  assert.deepEqual(M.autoPackAll(s), { placed: 1, total: 2 });
  assert.deepEqual(first, snapshot);
});

test('the sample plan has two conflict-free, fully placed layouts', () => {
  const s = M.sampleState();
  assert.deepEqual(s.layouts.map((l) => l.label), ['Option A', 'Option B']);
  assert.equal(s.activeLayoutId, s.layouts[0].id);
  assert.deepEqual(s.layouts[0].units.map((u) => [u.label, u.L, u.B, u.H]),
    [['Unit A', 300, 150, 240], ['Closet', 120, 60, 200]]);
  assert.deepEqual(s.layouts[1].units.map((u) => [u.label, u.L, u.B, u.H]), [['Big unit', 250, 200, 250]]);
  const total = s.items.reduce((n, it) => n + it.qty, 0);
  for (const layout of s.layouts) {
    assert.ok(M.setActiveLayout(s, layout.id));
    noConflicts(s);
    const st = M.computeStatus(s);
    assert.equal(st.warnings.size, 0, JSON.stringify([...st.warnings]));
    assert.deepEqual([st.placed, st.total], [total, total], `everything in ${layout.label} is placed`);
  }
  assert.equal(new Set(allIds(s)).size, allIds(s).length, 'ids are unique');
});

test('removing a unit takes its items out; removing an item deletes its instances', () => {
  const s = M.sampleState();
  const unit = units(s)[0];
  M.removeUnit(s, unit.id);
  assert.equal(M.findUnit(s, unit.id), null);
  assert.ok(instances(s).every((i) => i.unitId !== unit.id));
  const item = s.items[0];
  M.removeItem(s, item.id);
  assert.equal(M.findItem(s, item.id), null);
  assert.ok(instances(s).every((i) => i.itemId !== item.id));
});

test('settleUnits applies gravity', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 10, B: 10, H: 10, qty: 1 });
  Object.assign(instances(s)[0], { unitId: u.id, y: 42 });
  M.settleUnits(s);
  assert.equal(instances(s)[0].y, 0);
});

test('settleUnits lifts what rested on an item when it is tipped taller', () => {
  const s = M.emptyState();
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 40, B: 40, H: 20, qty: 1 });
  M.addItem(s, { label: 'B', L: 40, B: 40, H: 10, qty: 1 });
  M.addItem(s, { label: 'C', L: 40, B: 40, H: 10, qty: 1 });
  const [a, b, c] = instances(s);
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0, perm: [0, 2, 1] });
  Object.assign(b, { unitId: u.id, x: 0, y: 20, z: 0 });
  Object.assign(c, { unitId: u.id, x: 0, y: 30, z: 0 });
  const before = JSON.parse(JSON.stringify(s));
  a.perm = [0, 1, 2];
  M.settleUnits(s, s.activeLayoutId, null, before);
  assert.deepEqual([a.y, b.y, c.y], [0, 40, 50]);
  noConflicts(s);
});

test('settleUnits takes previous positions from the same layout of `before`', () => {
  const s = M.emptyState();
  M.addItem(s, { label: 'A', L: 40, B: 40, H: 20, qty: 1 });
  M.addItem(s, { label: 'B', L: 40, B: 40, H: 10, qty: 1 });
  const other = M.addLayout(s);
  M.setActiveLayout(s, other.id);
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  const [a, b] = instances(s);
  Object.assign(a, { unitId: u.id, x: 0, y: 0, z: 0 });
  Object.assign(b, { unitId: u.id, x: 0, y: 20, z: 0 });
  const before = JSON.parse(JSON.stringify(s));
  M.setActiveLayout(before, before.layouts[0].id); // `before` was saved while another layout was active
  a.perm = [0, 1, 2]; // tipped: now 40 tall
  M.settleUnits(s, s.activeLayoutId, null, before);
  assert.deepEqual([a.y, b.y], [0, 40], 'b rested on a before, so it rides along');
  noConflicts(s);
});

test('settleExistingLayouts applies gravity to every pre-existing layout', () => {
  const s = M.emptyState();
  const first = M.activeLayout(s);
  const firstUnit = M.addUnit(s, { label: 'First', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 1 });
  Object.assign(first.instances[0], { unitId: firstUnit.id, y: 42 });
  const second = M.addLayout(s);
  M.setActiveLayout(s, second.id);
  const secondUnit = M.addUnit(s, { label: 'Second', L: 100, B: 100, H: 100 });
  Object.assign(second.instances[0], { unitId: secondUnit.id, y: 84 });
  const before = structuredClone(s);

  M.settleExistingLayouts(s, before);

  assert.equal(first.instances[0].y, 0);
  assert.equal(second.instances[0].y, 0);
  assert.equal(s.activeLayoutId, second.id);
});

test('settleExistingLayouts preserves a newly duplicated layout exactly', () => {
  const s = M.emptyState();
  const source = M.activeLayout(s);
  const unit = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 1 });
  Object.assign(source.instances[0], { unitId: unit.id, x: 7, y: 42, z: 9 });
  const before = structuredClone(s);
  const copy = M.duplicateLayout(s, source.id);
  const exactCopy = structuredClone(copy);
  M.setActiveLayout(s, copy.id);

  M.settleExistingLayouts(s, before);

  assert.equal(source.instances[0].y, 0, 'the pre-existing source settles');
  assert.deepEqual(copy, exactCopy, 'the new copy keeps every copied position');
  assert.equal(s.activeLayoutId, copy.id);
});

test('layouts keep independent positions for the same items', () => {
  const s = M.emptyState();
  const first = M.activeLayout(s);
  const u1 = M.addUnit(s, { label: 'U1', L: 100, B: 100, H: 100 });
  const it = M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 2 });
  M.autoPackAll(s);
  const firstPositions = structuredClone(first.instances);

  const second = M.addLayout(s, { label: 'Other' });
  assert.equal(s.activeLayoutId, first.id, 'addLayout does not switch');
  assert.ok(M.setActiveLayout(s, second.id));
  assert.equal(M.findUnit(s, u1.id), null, 'units belong to their own layout');
  assert.equal(M.findInstance(s, first.instances[0].id), null);
  assert.deepEqual(instances(s).map((x) => [x.itemId, x.unitId]), [[it.id, null], [it.id, null]]);
  const u2 = M.addUnit(s, { label: 'U2', L: 30, B: 30, H: 30 });
  assert.equal(M.autoPlace(s, instances(s)[1], u2.id), true);
  M.updateUnit(s, u2.id, { label: 'Renamed' });
  M.removeUnit(s, u2.id);
  M.settleUnits(s);
  assert.deepEqual(first.instances, firstPositions, 'the first layout is untouched');
  assert.equal(first.units[0].label, 'U1');

  assert.ok(M.setActiveLayout(s, first.id));
  assert.deepEqual(instances(s), firstPositions);
});

test('item changes apply to every layout', () => {
  const s = M.emptyState();
  const first = M.activeLayout(s);
  const u = M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  const second = M.addLayout(s);
  const box = M.addItem(s, { label: 'Box', L: 10, B: 10, H: 10, qty: 3 });
  const fridge = M.addItem(s, { label: 'Fridge', L: 60, B: 60, H: 80, qty: 1 });
  const count = (layout, item) => layout.instances.filter((x) => x.itemId === item.id).length;
  assert.deepEqual([count(first, box), count(second, box), count(second, fridge)], [3, 3, 1]);

  // Quantity: the per-layout rule keeps placed instances over unplaced ones.
  const placed = first.instances.find((x) => x.itemId === box.id);
  assert.equal(M.autoPlace(s, placed, u.id), true);
  M.updateItem(s, box.id, { qty: 5 });
  assert.deepEqual([count(first, box), count(second, box)], [5, 5]);
  M.updateItem(s, box.id, { qty: 1 });
  assert.deepEqual([count(first, box), count(second, box)], [1, 1]);
  assert.equal(first.instances.find((x) => x.itemId === box.id), placed);

  // Upright: tipped instances in every layout stand up again.
  for (const layout of s.layouts) layout.instances.find((x) => x.itemId === fridge.id).perm = [0, 1, 2];
  M.updateItem(s, fridge.id, { upright: true });
  for (const layout of s.layouts) {
    assert.deepEqual(layout.instances.find((x) => x.itemId === fridge.id).perm, [0, 2, 1]);
  }

  // Removal: gone from every layout.
  M.removeItem(s, fridge.id);
  assert.ok(s.layouts.every((l) => l.instances.every((x) => x.itemId !== fridge.id)));
  assert.deepEqual([count(first, box), count(second, box)], [1, 1]);
});

test('addLayout appends an empty layout with every item unplaced', () => {
  const s = M.emptyState();
  M.addUnit(s, { label: 'U', L: 100, B: 100, H: 100 });
  M.addItem(s, { label: 'A', L: 10, B: 10, H: 10, qty: 2 });
  M.addItem(s, { label: 'B', L: 20, B: 20, H: 20, qty: 1 });
  M.autoPackAll(s);
  const active = s.activeLayoutId;
  const l2 = M.addLayout(s);
  assert.equal(l2.label, 'Layout 2');
  assert.equal(s.layouts[1], l2);
  assert.equal(s.activeLayoutId, active);
  assert.deepEqual(l2.units, []);
  assert.equal(l2.instances.length, 3);
  assert.ok(l2.instances.every((x) => x.unitId === null));
  assert.equal(M.addLayout(s, { label: '  Unit C vs Unit D  ' }).label, 'Unit C vs Unit D');
  assert.equal(M.addLayout(s, { label: '   ' }).label, 'Layout 4');
  assert.equal(new Set(allIds(s)).size, allIds(s).length, 'ids are unique');
});

test('duplicateLayout makes an independent copy with new ids', () => {
  const s = M.sampleState();
  const [src, last] = s.layouts;
  const active = s.activeLayoutId;
  const copy = M.duplicateLayout(s, src.id);
  assert.deepEqual(s.layouts.map((l) => l.id), [src.id, copy.id, last.id], 'inserted right after the source');
  assert.equal(copy.label, 'Option A (copy)');
  assert.equal(s.activeLayoutId, active);
  assert.equal(new Set(allIds(s)).size, allIds(s).length, 'ids are unique across the plan');

  // Same units and positions, mapped to the copied units.
  const unitIndex = (layout, id) => layout.units.findIndex((u) => u.id === id);
  assert.deepEqual(copy.units.map(({ label, L, B, H }) => [label, L, B, H]),
    src.units.map(({ label, L, B, H }) => [label, L, B, H]));
  assert.equal(copy.instances.length, src.instances.length);
  src.instances.forEach((x, n) => {
    const c = copy.instances[n];
    assert.deepEqual([c.itemId, c.x, c.y, c.z, c.perm], [x.itemId, x.x, x.y, x.z, x.perm]);
    assert.equal(unitIndex(copy, c.unitId), unitIndex(src, x.unitId));
    assert.ok(unitIndex(copy, c.unitId) >= 0);
  });

  // Independent: changing the copy leaves the source alone.
  const before = structuredClone(src);
  M.setActiveLayout(s, copy.id);
  noConflicts(s);
  copy.instances[0].perm.reverse();
  copy.units[0].L = 1;
  M.removeUnit(s, copy.units[1].id);
  M.autoPackAll(s);
  assert.deepEqual(src, before);

  assert.equal(M.duplicateLayout(s, src.id, { label: 'Mine' }).label, 'Mine');
  M.renameLayout(s, src.id, 'x'.repeat(M.MAX_LABEL));
  assert.equal(M.duplicateLayout(s, src.id).label.length, M.MAX_LABEL);
  assert.equal(M.duplicateLayout(s, 'nope'), null);
});

test('renameLayout cleans the label and keeps the old one when blank', () => {
  const s = M.emptyState();
  const l = M.activeLayout(s);
  assert.equal(M.renameLayout(s, l.id, '  Unit A and Unit B ').label, 'Unit A and Unit B');
  assert.equal(M.renameLayout(s, l.id, '   ').label, 'Unit A and Unit B');
  assert.equal(M.renameLayout(s, l.id, 'y'.repeat(100)).label.length, M.MAX_LABEL);
  assert.equal(M.renameLayout(s, 'nope', 'X'), null);
});

test('removeLayout refuses the last layout and falls back to a neighbour when the active one goes', () => {
  const s = M.emptyState();
  const a = M.activeLayout(s);
  assert.equal(M.removeLayout(s, a.id), false, 'the only layout stays');
  assert.deepEqual(s.layouts, [a]);
  const b = M.addLayout(s);
  const c = M.addLayout(s);
  assert.equal(M.removeLayout(s, 'nope'), false);
  assert.equal(s.layouts.length, 3);

  M.setActiveLayout(s, b.id);
  assert.equal(M.removeLayout(s, a.id), true, 'removing an inactive layout keeps the active one');
  assert.equal(s.activeLayoutId, b.id);
  assert.equal(M.removeLayout(s, b.id), true);
  assert.equal(s.activeLayoutId, c.id, 'the next layout takes over');
  const d = M.addLayout(s);
  M.setActiveLayout(s, d.id);
  assert.equal(M.removeLayout(s, d.id), true);
  assert.equal(s.activeLayoutId, c.id, 'or else the previous one');
  assert.equal(M.removeLayout(s, c.id), false);
  assert.equal(M.findLayout(s, a.id), null);
});

test('setActiveLayout switches only to a known layout', () => {
  const s = M.emptyState();
  const a = M.activeLayout(s);
  const b = M.addLayout(s);
  assert.equal(M.setActiveLayout(s, b.id), true);
  assert.equal(M.activeLayout(s), b);
  assert.equal(M.setActiveLayout(s, 'nope'), false);
  assert.equal(M.activeLayout(s), b);
  assert.equal(M.findLayout(s, a.id), a);
  assert.equal(M.findLayout(s, 'nope'), null);
});

test('sanitizeState round-trips a real plan', () => {
  const s = M.sampleState();
  M.duplicateLayout(s, s.layouts[1].id);
  M.setActiveLayout(s, s.layouts[1].id);
  M.unplace(instances(s)[0]);
  const back = M.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back, s);
});

test('sanitizeState migrates a version 1 plan into one layout, keeping positions', () => {
  const v1 = {
    version: 1,
    settings: { lengthUnit: 'in', snap: 2, gravity: false, edgeSnap: false },
    units: [{ id: 'u1', label: 'Garage', L: 100, B: 50, H: 80 }],
    items: [{ id: 'i1', label: 'Box', L: 10, B: 20, H: 30, qty: 2, color: '#123456', upright: false }],
    instances: [
      { id: 'x1', itemId: 'i1', unitId: 'u1', x: 5, y: 0, z: 7, perm: [1, 0, 2] },
      { id: 'x2', itemId: 'i1', unitId: null, x: 0, y: 0, z: 0, perm: [0, 2, 1] },
    ],
  };
  const s = M.sanitizeState(JSON.parse(JSON.stringify(v1)));
  assert.equal(s.version, 2);
  assert.deepEqual(s.settings, v1.settings);
  assert.deepEqual(s.items, v1.items);
  assert.equal(s.layouts.length, 1);
  const [layout] = s.layouts;
  assert.equal(layout.label, 'Layout 1');
  assert.equal(s.activeLayoutId, layout.id);
  assert.deepEqual(layout.units, v1.units);
  assert.deepEqual(layout.instances, v1.instances);
  assert.equal(M.computeStatus(s).placed, 1);
  assert.deepEqual(M.sanitizeState(JSON.parse(JSON.stringify(s))), s, 'the migrated plan round-trips');
});

test('sanitizeState rejects garbage and repairs inconsistencies', () => {
  assert.throws(() => M.sanitizeState(null), /not a Storage Unit Planner file/);
  assert.throws(() => M.sanitizeState({ hello: 1 }), /not a Storage Unit Planner file/);
  assert.throws(() => M.sanitizeState({ units: [{ label: 'U', L: -1, B: 1, H: 1 }], items: [] }),
    /Storage unit "U" length must be a positive number/);
  assert.throws(() => M.sanitizeState({
    version: 2, items: [], layouts: [{ label: 'L', units: [{ label: 'U', L: 1, B: 0, H: 1 }], instances: [] }],
  }), /Storage unit "U" breadth must be a positive number/);
  const fixed = M.sanitizeState({
    units: [{ id: 'u1', label: 'U', L: 10, B: 10, H: 10 }],
    items: [{ id: 'i1', label: 'I', L: 1, B: 1, H: 1, qty: 3, color: 'red', upright: true }],
    instances: [
      { id: 'x1', itemId: 'i1', unitId: 'gone', x: 5, y: 5, z: 5, perm: [0, 1, 2] },
      { id: 'x1', itemId: 'nope', unitId: 'u1', x: 0, y: 0, z: 0, perm: [0, 2, 1] },
    ],
  });
  const inst = fixed.layouts[0].instances;
  assert.equal(inst.length, 3, 'topped up to qty');
  assert.equal(inst[0].unitId, null, 'unknown unit -> unplaced');
  assert.deepEqual([inst[0].x, inst[0].y, inst[0].z], [0, 0, 0]);
  assert.deepEqual(inst[0].perm, [0, 2, 1], 'upright enforced');
  assert.match(fixed.items[0].color, /^#[0-9a-f]{6}$/i);
  assert.equal(new Set(inst.map((i) => i.id)).size, 3, 'ids are unique');
});

test('sanitizeState repairs valid version 2 layouts and rejects invalid shapes', () => {
  const item = { id: 'i1', label: 'I', L: 1, B: 1, H: 1, qty: 2, color: '#123456', upright: false };
  const unit = (id) => ({ id, label: id, L: 10, B: 10, H: 10 });
  const s = M.sanitizeState({
    version: 2,
    items: [item],
    layouts: [
      { id: 'a', label: 'A', units: [unit('ua')], instances: [
        { id: 'x1', itemId: 'i1', unitId: 'ua', x: 1, y: 0, z: 2, perm: [0, 2, 1] },
        { id: 'x2', itemId: 'i1', unitId: 'ub', x: 3, y: 0, z: 0, perm: [0, 2, 1] },
      ] },
      { id: 'b', label: 'B', units: [unit('ub'), unit('ua')], instances: [
        { id: 'x1', itemId: 'i1', unitId: 'ub', x: 4, y: 0, z: 0, perm: [0, 2, 1] },
      ] },
    ],
    activeLayoutId: 'missing',
  });
  const [a, b] = s.layouts;
  assert.equal(s.activeLayoutId, a.id, 'unknown activeLayoutId -> first layout');
  assert.deepEqual(a.instances.map((x) => x.unitId), ['ua', null], 'a unit of another layout -> unplaced');
  assert.deepEqual([a.instances[0].x, a.instances[0].z], [1, 2]);
  assert.equal(b.instances.length, 2, 'every layout is topped up to qty');
  assert.equal(b.instances[0].unitId, 'ub');
  assert.equal(b.instances[0].x, 4);
  assert.notEqual(b.units[1].id, 'ua', 'a repeated unit id is replaced');
  assert.equal(new Set(allIds(s)).size, allIds(s).length, 'ids are unique across the plan');

  const active = M.sanitizeState({
    version: 2,
    items: [],
    layouts: [
      { id: 'a', units: [], instances: [] },
      { id: 'b', units: [], instances: [] },
    ],
    activeLayoutId: 'b',
  });
  assert.equal(active.activeLayoutId, 'b');
  assert.deepEqual(active.layouts.map((l) => l.label), ['Layout 1', 'Layout 2']);

  assert.throws(() => M.sanitizeState({ version: 2, items: [item] }), /not a Storage Unit Planner file/);
  assert.throws(() => M.sanitizeState({ version: 2, items: [item], layouts: [] }), /at least one layout/);
  assert.throws(() => M.sanitizeState({ version: 2, items: [item], layouts: [null] }), /Layout #1 is invalid/);
  assert.throws(() => M.sanitizeState({ version: 2, items: [item], layouts: [{ label: 'No instances', units: [] }] }),
    /Layout "No instances" is invalid/);
  assert.throws(() => M.sanitizeState({ version: 2, items: [item], layouts: [{ label: 'No units', instances: [] }] }),
    /Layout "No units" is invalid/);
});
