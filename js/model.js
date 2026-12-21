// Plan data model. No DOM — unit-tested with `node --test`.
//
// state = {
//   version: 1,
//   settings: { lengthUnit, snap, gravity, edgeSnap },
//   units:     [{ id, label, L, B, H }],
//   items:     [{ id, label, L, B, H, qty, color, upright }],
//   instances: [{ id, itemId, unitId | null, x, y, z, perm }],
// }
// Every item type has exactly `qty` instances; an instance with unitId null is
// not placed yet.

import {
  DEFAULT_PERM, EPS, boxesOverlap, findSpot, isUprightPerm,
  isValidPerm, outOfBoundsAxes, permsFor, settle, sizeFor, supportRatio,
} from './geometry.js';

export const MAX_QTY = 500;
export const MAX_LABEL = 60;
export const LENGTH_UNITS = ['cm', 'mm', 'm', 'in', 'ft'];
export const PALETTE = [
  '#4e79a7', '#59a14f', '#b07aa1', '#76b7b2', '#edc948',
  '#9c755f', '#a0cbe8', '#8cd17d', '#d4a6c8', '#b6992d',
  '#86bcb6', '#bab0ac', '#6b8fd6', '#5c9e8f', '#c9a3e6',
];
const COLOR_RE = /^#[0-9a-f]{6}$/i;

let counter = 0;
export function uid(prefix) {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function emptyState() {
  return {
    version: 1,
    settings: { lengthUnit: 'cm', snap: 1, gravity: true, edgeSnap: true },
    units: [],
    items: [],
    instances: [],
  };
}

export function fmt(n) {
  const r = Math.round(n * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

export function findUnit(state, id) { return state.units.find((u) => u.id === id) || null; }
export function findItem(state, id) { return state.items.find((i) => i.id === id) || null; }
export function findInstance(state, id) { return state.instances.find((i) => i.id === id) || null; }

export function itemDims(item) { return [item.L, item.B, item.H]; }

export function instanceSize(item, inst) { return sizeFor(itemDims(item), inst.perm); }

export function instanceBox(item, inst) {
  const [sx, sy, sz] = instanceSize(item, inst);
  return { x: inst.x, y: inst.y, z: inst.z, sx, sy, sz };
}

/** Placed instances of a unit as [{ inst, item, box }], optionally minus one. */
export function unitEntries(state, unitId, excludeId = null) {
  const out = [];
  for (const inst of state.instances) {
    if (inst.unitId !== unitId || inst.id === excludeId) continue;
    const item = findItem(state, inst.itemId);
    if (item) out.push({ inst, item, box: instanceBox(item, inst) });
  }
  return out;
}

export function nextColor(state) {
  const used = new Set(state.items.map((i) => i.color.toLowerCase()));
  return PALETTE.find((c) => !used.has(c)) || PALETTE[state.items.length % PALETTE.length];
}

function cleanLabel(label, fallback) {
  const s = String(label ?? '').trim().slice(0, MAX_LABEL);
  return s || fallback;
}

export function addUnit(state, { label, L, B, H }) {
  const unit = { id: uid('u'), label: cleanLabel(label, `Unit ${state.units.length + 1}`), L, B, H };
  state.units.push(unit);
  return unit;
}

export function updateUnit(state, id, patch) {
  const unit = findUnit(state, id);
  if (!unit) return null;
  if ('label' in patch) unit.label = cleanLabel(patch.label, unit.label);
  for (const k of ['L', 'B', 'H']) if (k in patch) unit[k] = patch[k];
  return unit;
}

/** Delete a unit; whatever was in it goes back to "not placed". */
export function removeUnit(state, id) {
  state.units = state.units.filter((u) => u.id !== id);
  for (const inst of state.instances) if (inst.unitId === id) unplace(inst);
}

export function addItem(state, { label, L, B, H, qty = 1, color, upright = false }) {
  const item = {
    id: uid('i'),
    label: cleanLabel(label, `Item ${state.items.length + 1}`),
    L, B, H,
    qty: clampQty(qty),
    color: COLOR_RE.test(color || '') ? color : nextColor(state),
    upright: !!upright,
  };
  state.items.push(item);
  syncQuantity(state, item);
  return item;
}

export function updateItem(state, id, patch) {
  const item = findItem(state, id);
  if (!item) return null;
  if ('label' in patch) item.label = cleanLabel(patch.label, item.label);
  for (const k of ['L', 'B', 'H']) if (k in patch) item[k] = patch[k];
  if ('qty' in patch) item.qty = clampQty(patch.qty);
  if ('color' in patch && COLOR_RE.test(patch.color)) item.color = patch.color;
  if ('upright' in patch) item.upright = !!patch.upright;
  if (item.upright) {
    for (const inst of state.instances) {
      if (inst.itemId === id && !isUprightPerm(inst.perm)) inst.perm = [...DEFAULT_PERM];
    }
  }
  syncQuantity(state, item);
  return item;
}

export function removeItem(state, id) {
  state.items = state.items.filter((i) => i.id !== id);
  state.instances = state.instances.filter((i) => i.itemId !== id);
}

function clampQty(q) {
  const n = Math.round(Number(q));
  return Number.isFinite(n) ? Math.min(MAX_QTY, Math.max(1, n)) : 1;
}

function newInstance(item) {
  return { id: uid('x'), itemId: item.id, unitId: null, x: 0, y: 0, z: 0, perm: [...DEFAULT_PERM] };
}

/**
 * Make the number of instances match item.qty. When reducing, instances that
 * are not placed go first, then the most recently added placed ones.
 */
export function syncQuantity(state, item) {
  const mine = state.instances.filter((i) => i.itemId === item.id);
  if (mine.length < item.qty) {
    for (let k = mine.length; k < item.qty; k++) state.instances.push(newInstance(item));
  } else if (mine.length > item.qty) {
    const unplaced = mine.filter((i) => !i.unitId).reverse();
    const placed = mine.filter((i) => i.unitId).reverse();
    const drop = new Set([...unplaced, ...placed].slice(0, mine.length - item.qty).map((i) => i.id));
    state.instances = state.instances.filter((i) => !drop.has(i.id));
  }
}

export function unplace(inst) {
  inst.unitId = null;
  inst.x = 0; inst.y = 0; inst.z = 0;
}

/** Orientations to try for an item, `preferred` first, duplicates by size removed. */
export function orientationOptions(item, preferred = DEFAULT_PERM) {
  const perms = permsFor(item.upright);
  const first = perms.findIndex((p) => p.join() === preferred.join());
  if (first > 0) perms.unshift(...perms.splice(first, 1));
  const seen = new Set();
  const out = [];
  for (const perm of perms) {
    const size = sizeFor(itemDims(item), perm);
    const key = size.join('x');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ perm, size });
  }
  return out;
}

/** Can the item fit in at least one unit in at least one allowed orientation? */
export function fitsSomewhere(state, item) {
  return state.units.some((u) => orientationOptions(item).some(({ size: [sx, sy, sz] }) =>
    sx <= u.L + EPS && sy <= u.H + EPS && sz <= u.B + EPS));
}

/**
 * Put an instance into a unit at the first free, supported spot.
 * Returns true when a conflict-free spot was found. With allowConflict, an
 * instance that does not fit is still put at floor level in the back-left
 * corner so it shows up red and can be moved.
 */
export function autoPlace(state, inst, unitId, { allowConflict = false } = {}) {
  const item = findItem(state, inst.itemId);
  const unit = findUnit(state, unitId);
  if (!item || !unit) return false;
  const others = unitEntries(state, unitId, inst.id).map((e) => e.box);
  const spot = findSpot(unit, orientationOptions(item, inst.perm), others);
  if (spot) {
    Object.assign(inst, { unitId, x: spot.x, y: spot.y, z: spot.z, perm: spot.perm });
    return true;
  }
  if (allowConflict) {
    inst.unitId = unitId;
    inst.x = 0; inst.y = 0; inst.z = 0;
  }
  return false;
}

/**
 * Clear every unit and pack everything again, largest items first, trying the
 * units in `unitOrder` (default: list order). Returns { placed, total }.
 */
export function autoPackAll(state, unitOrder = state.units.map((u) => u.id)) {
  for (const inst of state.instances) unplace(inst);
  const volume = (inst) => {
    const it = findItem(state, inst.itemId);
    return it ? it.L * it.B * it.H : 0;
  };
  const queue = [...state.instances].sort((a, b) => volume(b) - volume(a));
  let placed = 0;
  for (const inst of queue) {
    inst.perm = [...DEFAULT_PERM];
    if (unitOrder.some((uid) => autoPlace(state, inst, uid))) placed++;
    else unplace(inst);
  }
  return { placed, total: queue.length };
}

/**
 * Apply gravity in every unit (optionally leaving one instance untouched).
 * `before` is the state prior to the change, so what rested on an item before
 * keeps resting on it.
 */
export function settleUnits(state, excludeId = null, before = null) {
  const prev = new Map();
  if (before) {
    for (const unit of before.units) {
      for (const e of unitEntries(before, unit.id)) prev.set(e.inst.id, { unitId: unit.id, box: e.box });
    }
  }
  for (const unit of state.units) {
    const entries = unitEntries(state, unit.id, excludeId);
    for (const e of entries) {
      const p = prev.get(e.inst.id);
      if (p && p.unitId === unit.id) Object.assign(e.box, { prevY: p.box.y, prevTop: p.box.y + p.box.sy });
    }
    settle(entries.map((e) => e.box));
    for (const e of entries) e.inst.y = e.box.y;
  }
}

/**
 * Problems per placed instance and per-unit stats.
 * errors (red):     outside the unit's dimensions, or overlapping another item.
 * warnings (amber): resting on less than half of its base, or floating.
 */
export function computeStatus(state) {
  const errors = new Map();
  const warnings = new Map();
  const units = new Map();
  for (const unit of state.units) {
    const entries = unitEntries(state, unit.id);
    let volume = 0;
    let conflicts = 0;
    for (const e of entries) {
      volume += e.box.sx * e.box.sy * e.box.sz;
      const errs = [];
      const axes = outOfBoundsAxes(e.box, unit);
      if (axes.length) errs.push(`Does not fit inside ${unit.label} (${axes.join(', ')})`);
      const hits = new Map();
      for (const o of entries) {
        if (o !== e && boxesOverlap(e.box, o.box)) hits.set(o.item.label, (hits.get(o.item.label) || 0) + 1);
      }
      for (const [label, n] of hits) errs.push(`Overlaps ${label}${n > 1 ? ` (×${n})` : ''}`);
      if (errs.length) {
        errors.set(e.inst.id, errs);
        conflicts++;
        continue;
      }
      if (e.box.y > EPS) {
        const others = entries.filter((o) => o !== e).map((o) => o.box);
        const ratio = supportRatio(e.box, others);
        if (ratio <= EPS) warnings.set(e.inst.id, ['Floating — nothing underneath']);
        else if (ratio < 0.5) warnings.set(e.inst.id, [`Unstable — only ${Math.round(ratio * 100)}% of its base is supported`]);
      }
    }
    units.set(unit.id, {
      count: entries.length,
      volume,
      pct: unit.L * unit.B * unit.H > 0 ? (volume / (unit.L * unit.B * unit.H)) * 100 : 0,
      conflicts,
    });
  }
  return { errors, warnings, units };
}

// ---------------------------------------------------------------- import ----

function positive(v, what) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
  return n;
}

function finiteOr(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** Validate untrusted data (an imported file or localStorage) into a state. */
export function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.units) || !Array.isArray(raw.items)) {
    throw new Error('This is not a Storage Unit Planner file');
  }
  const s = emptyState();
  const st = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  if (typeof st.lengthUnit === 'string' && st.lengthUnit.trim()) s.settings.lengthUnit = st.lengthUnit.trim().slice(0, 8);
  if (Number.isFinite(Number(st.snap)) && Number(st.snap) >= 0) s.settings.snap = Number(st.snap);
  if (typeof st.gravity === 'boolean') s.settings.gravity = st.gravity;
  if (typeof st.edgeSnap === 'boolean') s.settings.edgeSnap = st.edgeSnap;

  const ids = new Set();
  const takeId = (id, prefix) => {
    const ok = typeof id === 'string' && id && !ids.has(id);
    const out = ok ? id : uid(prefix);
    ids.add(out);
    return out;
  };

  raw.units.forEach((u, n) => {
    if (!u || typeof u !== 'object') throw new Error(`Storage unit #${n + 1} is invalid`);
    const name = `Storage unit "${u.label ?? n + 1}"`;
    s.units.push({
      id: takeId(u.id, 'u'),
      label: cleanLabel(u.label, `Unit ${n + 1}`),
      L: positive(u.L, `${name} length`),
      B: positive(u.B, `${name} breadth`),
      H: positive(u.H, `${name} height`),
    });
  });
  const itemIdMap = new Map();
  raw.items.forEach((it, n) => {
    if (!it || typeof it !== 'object') throw new Error(`Item #${n + 1} is invalid`);
    const name = `Item "${it.label ?? n + 1}"`;
    const item = {
      id: takeId(it.id, 'i'),
      label: cleanLabel(it.label, `Item ${n + 1}`),
      L: positive(it.L, `${name} length`),
      B: positive(it.B, `${name} breadth`),
      H: positive(it.H, `${name} height`),
      qty: clampQty(it.qty),
      color: COLOR_RE.test(it.color || '') ? it.color : PALETTE[n % PALETTE.length],
      upright: !!it.upright,
    };
    if (typeof it.id === 'string' && !itemIdMap.has(it.id)) itemIdMap.set(it.id, item);
    s.items.push(item);
  });
  const unitIds = new Set(s.units.map((u) => u.id));
  for (const x of Array.isArray(raw.instances) ? raw.instances : []) {
    if (!x || typeof x !== 'object') continue;
    const item = itemIdMap.get(x.itemId);
    if (!item) continue;
    let perm = isValidPerm(x.perm) ? x.perm.map(Number) : [...DEFAULT_PERM];
    if (item.upright && !isUprightPerm(perm)) perm = [...DEFAULT_PERM];
    const inst = {
      id: takeId(x.id, 'x'),
      itemId: item.id,
      unitId: unitIds.has(x.unitId) ? x.unitId : null,
      x: finiteOr(x.x, 0), y: finiteOr(x.y, 0), z: finiteOr(x.z, 0),
      perm,
    };
    if (!inst.unitId) unplace(inst);
    s.instances.push(inst);
  }
  for (const item of s.items) syncQuantity(s, item);
  return s;
}

// ---------------------------------------------------------------- sample ----

export function sampleState() {
  const s = emptyState();
  addUnit(s, { label: 'Unit A', L: 300, B: 150, H: 240 });
  addUnit(s, { label: 'Closet', L: 120, B: 60, H: 200 });
  addItem(s, { label: 'Wardrobe', L: 100, B: 60, H: 180, qty: 1, upright: true });
  addItem(s, { label: 'Bookshelf', L: 80, B: 30, H: 180, qty: 2, upright: true });
  addItem(s, { label: 'Mattress', L: 190, B: 90, H: 25, qty: 1 });
  addItem(s, { label: 'Suitcase', L: 70, B: 45, H: 30, qty: 2 });
  addItem(s, { label: 'Moving box', L: 45, B: 35, H: 35, qty: 10 });
  autoPackAll(s);
  return s;
}
