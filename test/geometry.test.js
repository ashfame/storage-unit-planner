import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../js/geometry.js';

const box = (x, y, z, sx, sy, sz) => ({ x, y, z, sx, sy, sz });
const unit = { L: 100, B: 50, H: 100 };

test('sizeFor maps [L, B, H] through the orientation', () => {
  assert.deepEqual(G.sizeFor([10, 20, 30], G.DEFAULT_PERM), [10, 30, 20]);
  assert.deepEqual(G.sizeFor([10, 20, 30], [2, 0, 1]), [30, 10, 20]);
});

test('resolveDraggedPosition keeps snaps inside scene bounds and the assigned slot', () => {
  const slots = [
    { id: 'a', ox: 0, L: 100 },
    { id: 'b', ox: 130, L: 100 },
  ];
  const bounds = { x0: 0, x1: 400, z0: -3, z1: 103 };
  const raw = { x: 90, z: 93 };
  const size = { sx: 10, sz: 10 };

  assert.equal(G.slotAt(slots, 30, raw.x + size.sx / 2).id, 'a');
  assert.ok(raw.x >= bounds.x0 && raw.x + size.sx <= bounds.x1);
  assert.ok(raw.z >= bounds.z0 && raw.z + size.sz <= bounds.z1);
  assert.equal(G.slotAt(slots, 30, 205).id, 'b');
  assert.deepEqual(G.resolveDraggedPosition(slots, 30, bounds, 'a', raw, { x: 200, z: 100 }, size), raw);
  assert.deepEqual(G.resolveDraggedPosition(slots, 30, bounds, 'a', raw, { x: 80, z: 100 }, size), { x: 80, z: 93 });
  assert.deepEqual(G.resolveDraggedPosition(slots, 30, bounds, 'a', raw, raw, size), raw);
});

test('framingBounds includes labels and every placed box without changing stable bounds', () => {
  const stable = { x0: 0, x1: 300, y0: 0, y1: 100, z0: -3, z1: 103 };
  const label = { x0: -20, x1: 320, y1: 120 };
  const placed = [
    { wx: 10, wy: 0, wz: 10, box: { sx: 20, sy: 200, sz: 20 } },
    { wx: 310, wy: -5, wz: 110, box: { sx: 30, sy: 20, sz: 40 } },
  ];

  assert.deepEqual(G.framingBounds(stable, label, placed),
    { x0: -20, x1: 340, y0: -5, y1: 200, z0: -3, z1: 150 });
  assert.deepEqual(stable, { x0: 0, x1: 300, y0: 0, y1: 100, z0: -3, z1: 103 });
});

test('a wider area label is framed but does not count as scene growth', () => {
  const area = { x0: 0, x1: 300, y0: 0, y1: 100, z0: -3, z1: 103 };
  const shortLabel = { x0: 200, x1: 280, y1: 110 };
  const longLabel = { x0: 100, x1: 380, y1: 110 };
  const framed = G.framingBounds(area, shortLabel, []);

  assert.equal(G.framingBounds(area, longLabel, []).x1, 380);
  assert.equal(G.exceedsBounds(G.framingBounds(area, null, []), framed, 1e-6), false);
  assert.equal(G.exceedsBounds({ ...area, x1: 290 }, framed, 1e-6), false);
  const tall = [{ wx: 10, wy: 0, wz: 10, box: { sx: 20, sy: 200, sz: 20 } }];
  assert.equal(G.exceedsBounds(G.framingBounds(area, null, tall), framed, 1e-6), true);
  assert.equal(G.exceedsBounds({ ...area, x1: 301 }, framed, 1e-6), true);
});

test('turn keeps height; tips change it; repeated rotation returns to start', () => {
  const dims = [10, 20, 30];
  const p = [...G.DEFAULT_PERM];
  const turned = G.turnPerm(p);
  assert.deepEqual(G.sizeFor(dims, turned), [20, 30, 10]);
  assert.equal(G.sizeFor(dims, turned)[1], 30);
  assert.ok(G.isUprightPerm(turned));
  assert.ok(!G.isUprightPerm(G.tipForwardPerm(p)));
  assert.ok(!G.isUprightPerm(G.tipSidewaysPerm(p)));
  assert.deepEqual(G.turnPerm(G.turnPerm(p)), p);
  assert.deepEqual(G.tipForwardPerm(G.tipForwardPerm(p)), p);
  assert.deepEqual(G.tipSidewaysPerm(G.tipSidewaysPerm(p)), p);
});

test('rotations reach all six orientations', () => {
  const seen = new Set();
  const queue = [[...G.DEFAULT_PERM]];
  while (queue.length) {
    const p = queue.pop();
    if (seen.has(p.join())) continue;
    seen.add(p.join());
    queue.push(G.turnPerm(p), G.tipForwardPerm(p), G.tipSidewaysPerm(p));
  }
  assert.equal(seen.size, 6);
  assert.equal(G.permsFor(true).length, 2);
  assert.equal(G.permsFor(false).length, 6);
});

test('touching boxes do not overlap; intersecting ones do', () => {
  assert.equal(G.boxesOverlap(box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 10, 10, 10)), false);
  assert.equal(G.boxesOverlap(box(0, 0, 0, 10, 10, 10), box(0, 10, 0, 10, 10, 10)), false);
  assert.equal(G.boxesOverlap(box(0, 0, 0, 10, 10, 10), box(9.5, 9.5, 9.5, 10, 10, 10)), true);
  assert.equal(G.boxesOverlap(box(0, 0, 0, 10, 10, 10), box(2, 2, 2, 1, 1, 1)), true);
});

test('outOfBoundsAxes names every broken dimension', () => {
  assert.deepEqual(G.outOfBoundsAxes(box(0, 0, 0, 100, 100, 50), unit), []);
  assert.deepEqual(G.outOfBoundsAxes(box(1, 0, 0, 100, 100, 50), unit), ['length']);
  assert.deepEqual(G.outOfBoundsAxes(box(0, 1, 1, 10, 100, 50), unit), ['height', 'breadth']);
  assert.deepEqual(G.outOfBoundsAxes(box(-1, -1, -1, 10, 10, 10), unit), ['length', 'height', 'breadth']);
  // floating point sums that land on the wall are inside
  assert.deepEqual(G.outOfBoundsAxes(box(0.1 + 0.2, 0, 0, 99.7, 10, 10), unit), []);
});

test('supportRatio measures how much of the base rests on something', () => {
  const base = box(0, 0, 0, 10, 10, 10);
  assert.equal(G.supportRatio(box(0, 0, 0, 10, 10, 10), []), 1);
  assert.equal(G.supportRatio(box(0, 10, 0, 10, 10, 10), [base]), 1);
  assert.equal(G.supportRatio(box(5, 10, 0, 10, 10, 10), [base]), 0.5);
  assert.equal(G.supportRatio(box(0, 20, 0, 10, 10, 10), [base]), 0);
});

test('supportRatio counts overlapping supports only once', () => {
  const supportA = box(0, 0, 0, 4, 10, 10);
  const supportB = box(0, 0, 0, 4, 10, 10);
  const plank = box(0, 10, 0, 10, 10, 10);
  assert.equal(G.supportRatio(plank, [supportA, supportB]), 0.4);
  assert.equal(G.findSpot({ L: 10, B: 10, H: 20 }, [
    { perm: [0, 2, 1], size: [10, 10, 10] },
  ], [supportA, supportB]), null);
});

test('settle drops boxes onto what is below them', () => {
  const a = box(0, 0, 0, 10, 10, 10);
  const b = box(0, 50, 0, 10, 5, 10); // floating above a
  const c = box(30, 40, 0, 10, 10, 10); // floating above nothing
  G.settle([b, a, c]);
  assert.equal(a.y, 0);
  assert.equal(b.y, 10);
  assert.equal(c.y, 0);
});

test('settle never stacks boxes that collide at the same level', () => {
  const a = box(0, 0, 0, 10, 10, 10);
  const b = box(5, 0, 0, 10, 10, 10);
  G.settle([a, b]);
  assert.equal(a.y, 0);
  assert.equal(b.y, 0);
  assert.ok(G.boxesOverlap(a, b));
});

test('settle never lifts a box onto one it intersects', () => {
  const shelf = box(70, 0, 0, 30, 80, 50);
  const board = box(0, 80, 0, 100, 10, 50);
  const tall = box(0, 0, 0, 60, 90, 50);
  G.settle([shelf, board, tall]);
  assert.equal(board.y, 80);
  assert.equal(tall.y, 0);
  assert.ok(G.boxesOverlap(board, tall));
});

test('settle lands a floating box on a box fully below it', () => {
  const base = box(0, 0, 0, 10, 20, 10);
  const floater = box(2, 35, 2, 5, 5, 5);
  G.settle([floater, base]);
  assert.equal(floater.y, 20);
});

test('settle keeps a box on a support that was below it before the change', () => {
  const grown = { ...box(0, 0, 0, 10, 40, 10), prevY: 0, prevTop: 20 };
  const rider = { ...box(0, 20, 0, 10, 10, 10), prevY: 20, prevTop: 30 };
  G.settle([rider, grown]);
  assert.equal(rider.y, 40);
});

test('settle uses the current layout for boxes that moved', () => {
  const base = { ...box(0, 0, 0, 10, 30, 10), prevY: 0, prevTop: 60 };
  const top = { ...box(0, 30, 0, 10, 10, 10), prevY: 30, prevTop: 40 };
  G.settle([top, base]);
  assert.equal(top.y, 30);
});

test('settle lets a stack ride down when its support drops', () => {
  const a = box(0, 0, 0, 10, 20, 10);
  const b = box(0, 20, 0, 10, 10, 10);
  a.sy = 5; // e.g. the bottom box was tipped over and is now shorter
  G.settle([a, b]);
  assert.equal(b.y, 5);
});

test('findSpot fills from the back wall, floor first, and reports full', () => {
  const u = { L: 100, B: 100, H: 50 };
  const opts = [{ perm: [0, 2, 1], size: [50, 50, 50] }];
  const placed = [];
  for (let k = 0; k < 4; k++) {
    const spot = G.findSpot(u, opts, placed);
    assert.ok(spot, `box ${k} should fit`);
    const b = box(spot.x, spot.y, spot.z, 50, 50, 50);
    for (const o of placed) assert.equal(G.boxesOverlap(b, o), false);
    assert.deepEqual(G.outOfBoundsAxes(b, u), []);
    placed.push(b);
  }
  assert.deepEqual(placed.map((b) => [b.x, b.z]), [[0, 0], [50, 0], [0, 50], [50, 50]]);
  assert.equal(G.findSpot(u, opts, placed), null);
});

test('findSpot stacks when the floor is full and respects the ceiling', () => {
  const u = { L: 50, B: 50, H: 100 };
  const opts = [{ perm: [0, 2, 1], size: [50, 50, 50] }];
  const first = G.findSpot(u, opts, []);
  const b1 = box(first.x, first.y, first.z, 50, 50, 50);
  const second = G.findSpot(u, opts, [b1]);
  assert.deepEqual([second.x, second.y, second.z], [0, 50, 0]);
  const b2 = box(0, 50, 0, 50, 50, 50);
  assert.equal(G.findSpot(u, opts, [b1, b2]), null);
});

test('findSpot tries other orientations when needed', () => {
  const u = { L: 30, B: 100, H: 100 };
  const opts = [
    { perm: [0, 2, 1], size: [100, 10, 30] }, // too long as is
    { perm: [1, 2, 0], size: [30, 10, 100] }, // fits once turned
  ];
  const spot = G.findSpot(u, opts, []);
  assert.deepEqual(spot.perm, [1, 2, 0]);
});

test('findSpot refuses poorly supported spots', () => {
  const u = { L: 100, B: 10, H: 100 };
  const small = box(0, 0, 0, 10, 10, 10);
  const opts = [{ perm: [0, 2, 1], size: [90, 10, 10] }];
  // On the floor next to the small box is free and fully supported.
  const spot = G.findSpot(u, opts, [small]);
  assert.deepEqual([spot.x, spot.y], [10, 0]);
  // A 100-long plank can only go on top of the small box, with 10% support.
  const plank = [{ perm: [0, 2, 1], size: [100, 10, 10] }];
  assert.equal(G.findSpot(u, plank, [small]), null);
});

test('findSpot ignores candidate faces outside every unit boundary', () => {
  const u = { L: 10, B: 10, H: 10 };
  const opts = [{ perm: [0, 2, 1], size: [5, 5, 5] }];
  const outsideX = box(-20, 0, 0, 10, 5, 5);
  const outsideY = box(0, -20, 0, 5, 10, 5);
  const outsideZ = box(0, 0, -20, 5, 5, 10);
  for (const existing of [outsideX, outsideY, outsideZ]) {
    const spot = G.findSpot(u, opts, [existing]);
    assert.deepEqual([spot.x, spot.y, spot.z], [0, 0, 0]);
  }
});

test('snapAxis prefers nearby edges, else the grid', () => {
  assert.equal(G.snapAxis(48.7, [50], 2, 1), 50);
  assert.equal(G.snapAxis(40.4, [50], 2, 1), 40);
  assert.equal(G.snapAxis(40.4, [], 2, 0), 40.4);
  assert.equal(G.snapAxis(0.1 + 0.2, [], 0, 0.1), 0.3);
});

test('findSpot slides boxes in underneath an overhang', () => {
  const u = { L: 50, B: 100, H: 100 };
  const shelf = box(0, 0, 0, 50, 80, 30);
  const overhang = box(0, 80, 0, 50, 10, 40); // sticks out 10 past the shelf
  const opts = [{ perm: [0, 2, 1], size: [50, 30, 30] }];
  const spot = G.findSpot(u, opts, [shelf, overhang]);
  assert.deepEqual([spot.x, spot.y, spot.z], [0, 0, 30]);
});
