// Pure geometry helpers. No DOM, no three.js — unit-tested with `node --test`.
//
// Coordinate system (inside a storage unit):
//   x: along the unit's Length  (0 = left wall)
//   y: up, along the unit's Height (0 = floor)
//   z: along the unit's Breadth (0 = back wall, B = front / door)
//
// A box is { x, y, z, sx, sy, sz } where (x, y, z) is its minimum corner.
//
// An item's orientation is a permutation `perm` of indices into its own
// dimensions [L, B, H]: perm[0] is the dimension along x, perm[1] along y
// (height), perm[2] along z. The default [0, 2, 1] keeps the item as entered:
// length along x, height up, breadth along z.

export const EPS = 1e-6;
export const DEFAULT_PERM = Object.freeze([0, 2, 1]);
export const ALL_PERMS = Object.freeze([
  [0, 2, 1], [1, 2, 0], // upright (the item's own height stays vertical)
  [0, 1, 2], [2, 1, 0], // lying on its front/back
  [1, 0, 2], [2, 0, 1], // lying on its side
]);

export function isValidPerm(p) {
  return Array.isArray(p) && p.length === 3 &&
    [0, 1, 2].every((i) => p.includes(i));
}

export function isUprightPerm(p) {
  return p[1] === 2;
}

export function permsFor(upright) {
  return ALL_PERMS.filter((p) => !upright || isUprightPerm(p)).map((p) => [...p]);
}

/** Size [sx, sy, sz] of an item with dims [L, B, H] in orientation perm. */
export function sizeFor(dims, perm) {
  return [dims[perm[0]], dims[perm[1]], dims[perm[2]]];
}

export function slotAt(slots, gap, wx) {
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const lo = i === 0 ? -Infinity : slot.ox - gap / 2;
    const hi = slot.ox + slot.L + gap / 2;
    if (wx >= lo && wx < hi) return slot;
  }
  return null;
}

function dragPositionOk(slots, gap, bounds, unitId, x, z, sx, sz) {
  const slot = slots.find((candidate) => candidate.id === unitId);
  if (!slot || !bounds) return false;
  const wx = slot.ox + x;
  return wx >= bounds.x0 - EPS && wx + sx <= bounds.x1 + EPS
    && z >= bounds.z0 - EPS && z + sz <= bounds.z1 + EPS
    && slotAt(slots, gap, wx + sx / 2)?.id === unitId;
}

export function resolveDraggedPosition(slots, gap, bounds, unitId, raw, snapped, size) {
  const { sx, sz } = size;
  return {
    x: dragPositionOk(slots, gap, bounds, unitId, snapped.x, raw.z, sx, sz) ? snapped.x : raw.x,
    z: dragPositionOk(slots, gap, bounds, unitId, raw.x, snapped.z, sx, sz) ? snapped.z : raw.z,
  };
}

export function framingBounds(bounds, label, placed) {
  const result = bounds && { ...bounds };
  if (!result) return null;
  if (label) {
    result.x0 = Math.min(result.x0, label.x0);
    result.x1 = Math.max(result.x1, label.x1);
    result.y1 = Math.max(result.y1, label.y1);
  }
  for (const entry of placed) {
    result.x0 = Math.min(result.x0, entry.wx);
    result.x1 = Math.max(result.x1, entry.wx + entry.box.sx);
    result.y0 = Math.min(result.y0, entry.wy);
    result.y1 = Math.max(result.y1, entry.wy + entry.box.sy);
    result.z0 = Math.min(result.z0, entry.wz);
    result.z1 = Math.max(result.z1, entry.wz + entry.box.sz);
  }
  return result;
}

export function exceedsBounds(b, frame, eps) {
  return b.x0 < frame.x0 - eps || b.x1 > frame.x1 + eps
    || b.y0 < frame.y0 - eps || b.y1 > frame.y1 + eps
    || b.z0 < frame.z0 - eps || b.z1 > frame.z1 + eps;
}

/** Rotate 90° around the vertical axis (footprint turns, height unchanged). */
export function turnPerm(p) {
  return [p[2], p[1], p[0]];
}

/** Tip over forwards/backwards: swaps height and depth. */
export function tipForwardPerm(p) {
  return [p[0], p[2], p[1]];
}

/** Tip over sideways: swaps width and height. */
export function tipSidewaysPerm(p) {
  return [p[1], p[0], p[2]];
}

function rangesOverlap(a0, a1, b0, b1) {
  return a0 < b1 - EPS && b0 < a1 - EPS;
}

/** True when two boxes share volume (touching faces do not count). */
export function boxesOverlap(a, b) {
  return rangesOverlap(a.x, a.x + a.sx, b.x, b.x + b.sx) &&
    rangesOverlap(a.y, a.y + a.sy, b.y, b.y + b.sy) &&
    rangesOverlap(a.z, a.z + a.sz, b.z, b.z + b.sz);
}

/** True when the floor-plan footprints (x/z) of two boxes share area. */
export function footprintsOverlap(a, b) {
  return rangesOverlap(a.x, a.x + a.sx, b.x, b.x + b.sx) &&
    rangesOverlap(a.z, a.z + a.sz, b.z, b.z + b.sz);
}

export function footprintIntersectionArea(a, b) {
  const w = Math.min(a.x + a.sx, b.x + b.sx) - Math.max(a.x, b.x);
  const d = Math.min(a.z + a.sz, b.z + b.sz) - Math.max(a.z, b.z);
  return w > EPS && d > EPS ? w * d : 0;
}

/**
 * Which of the unit's dimensions the box breaks out of.
 * unit = { L, B, H }. Returns a subset of ['length', 'height', 'breadth'].
 */
export function outOfBoundsAxes(box, unit) {
  const axes = [];
  if (box.x < -EPS || box.x + box.sx > unit.L + EPS) axes.push('length');
  if (box.y < -EPS || box.y + box.sy > unit.H + EPS) axes.push('height');
  if (box.z < -EPS || box.z + box.sz > unit.B + EPS) axes.push('breadth');
  return axes;
}

/** Height of the top of the tallest box whose footprint overlaps `box`. */
export function columnTop(box, others) {
  let top = 0;
  for (const o of others) {
    if (footprintsOverlap(box, o)) top = Math.max(top, o.y + o.sy);
  }
  return top;
}

/** Fraction (0..1) of the box's base that rests on the floor or other boxes. */
export function supportRatio(box, others) {
  if (box.y <= EPS) return 1;
  const rectangles = [];
  for (const o of others) {
    if (Math.abs(o.y + o.sy - box.y) > 1e-4) continue;
    const x0 = Math.max(box.x, o.x);
    const x1 = Math.min(box.x + box.sx, o.x + o.sx);
    const z0 = Math.max(box.z, o.z);
    const z1 = Math.min(box.z + box.sz, o.z + o.sz);
    if (x1 - x0 > EPS && z1 - z0 > EPS) rectangles.push({ x0, x1, z0, z1 });
  }
  let area = 0;
  const xs = uniqueSorted(rectangles.flatMap((r) => [r.x0, r.x1]));
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const intervals = rectangles
      .filter((r) => rangesOverlap(x0, x1, r.x0, r.x1))
      .map((r) => [r.z0, r.z1])
      .sort((a, b) => a[0] - b[0]);
    if (!intervals.length) continue;
    let [z0, z1] = intervals[0];
    for (let j = 1; j < intervals.length; j++) {
      if (intervals[j][0] <= z1 + EPS) z1 = Math.max(z1, intervals[j][1]);
      else {
        area += (x1 - x0) * (z1 - z0);
        [z0, z1] = intervals[j];
      }
    }
    area += (x1 - x0) * (z1 - z0);
  }
  return Math.min(1, area / (box.sx * box.sz));
}

/**
 * Gravity: let every box fall until it rests on the floor or on a box that
 * started out entirely below it, now or before the change (optional `prevY` /
 * `prevTop` on both boxes), so a stack rides along when its support is tipped
 * or grows. Boxes that newly intersect never climb on top of each other, so a
 * collision stays a (visible) collision. Mutates `y`.
 */
export function settle(boxes) {
  const order = boxes
    .map((b, i) => ({ b, i, y0: b.y }))
    .sort((p, q) => p.y0 - q.y0 || p.i - q.i);
  const done = [];
  for (const p of order) {
    let y = 0;
    for (const d of done) {
      const wasBelow = d.b.prevTop !== undefined && p.b.prevY !== undefined &&
        d.b.prevTop <= p.b.prevY + EPS;
      if ((d.y0 + d.b.sy <= p.y0 + EPS || wasBelow) && footprintsOverlap(d.b, p.b)) {
        y = Math.max(y, d.b.y + d.b.sy);
      }
    }
    p.b.y = y;
    done.push(p);
  }
}

function uniqueSorted(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const out = [];
  for (const v of sorted) {
    if (!out.length || v - out[out.length - 1] > EPS) out.push(v);
  }
  return out;
}

/**
 * Find a free, well-supported spot for a box inside a unit.
 *
 * options: [{ perm, size: [sx, sy, sz] }] — orientations to try, in order of
 *          preference (ties go to the earlier option).
 * others:  boxes already in the unit.
 *
 * Strategy: fill from the back wall forwards, floor to ceiling, left to right
 * (lowest z, then lowest y, then lowest x). Candidate corners come from the
 * walls and from the right/front/top faces of existing boxes, so a box can
 * also slide in underneath an overhang. It must not overlap anything and must
 * rest on the floor or on boxes covering at least `minSupport` of its base.
 *
 * Returns { x, y, z, perm } or null when nothing fits.
 */
export function findSpot(unit, options, others, minSupport = 0.7) {
  const xs = uniqueSorted([0, ...others.map((o) => o.x + o.sx)]);
  const zs = uniqueSorted([0, ...others.map((o) => o.z + o.sz)]);
  for (const z of zs) {
    let best = null;
    for (const opt of options) {
      const [sx, sy, sz] = opt.size;
      if (z + sz > unit.B + EPS) continue;
      const near = others.filter((o) => rangesOverlap(z, z + sz, o.z, o.z + o.sz));
      for (const x of xs) {
        if (x + sx > unit.L + EPS) continue;
        const probe = { x, y: 0, z, sx, sy, sz };
        const column = near.filter((o) => footprintsOverlap(probe, o));
        const ys = uniqueSorted([0, ...column.map((o) => o.y + o.sy)]);
        for (const y of ys) {
          if (y + sy > unit.H + EPS) break;
          if (best && (y > best.box.y + EPS ||
            (Math.abs(y - best.box.y) <= EPS && x >= best.box.x - EPS))) break;
          const box = { x, y, z, sx, sy, sz };
          if (outOfBoundsAxes(box, unit).length) continue;
          if (column.some((o) => boxesOverlap(box, o))) continue;
          if (supportRatio(box, column) < minSupport - EPS) continue;
          best = { box, perm: opt.perm };
          break;
        }
      }
    }
    if (best) return { x: best.box.x, y: best.box.y, z: best.box.z, perm: [...best.perm] };
  }
  return null;
}

/**
 * Snap a coordinate along one axis. Prefers aligning with walls and with the
 * faces of other boxes (within `threshold`), otherwise rounds to `grid`.
 * edges: candidate min-corner positions (already adjusted for the box size).
 */
export function snapAxis(raw, edges, threshold, grid) {
  let best = null;
  let bestD = threshold;
  for (const c of edges) {
    const d = Math.abs(raw - c);
    if (d <= bestD) { best = c; bestD = d; }
  }
  const v = best !== null ? best : grid > 0 ? Math.round(raw / grid) * grid : raw;
  return roundTiny(v);
}

/** Remove floating point noise such as 0.30000000000000004. */
export function roundTiny(v) {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}
