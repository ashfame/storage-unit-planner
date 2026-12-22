// Plan data model. No DOM — unit-tested with `node --test`.
//
// state = {
//   version: 2,
//   settings: { lengthUnit, snap, gravity, edgeSnap },
//   items:    [{ id, label, L, B, H, qty, color, upright }],
//   layouts:  [{ id, label,
//                units:     [{ id, label, L, B, H }],
//                instances: [{ id, itemId, unitId | null, x, y, z, perm }] }],
//   activeLayoutId,
// }
// Items are the global list of things to store. A layout is one choice of
// storage units ("Unit A + Unit B" vs "Unit C") with its own arrangement of
// those items, so switching layouts keeps both arrangements.
//
// Invariants: at least one layout; activeLayoutId names one of them; in every
// layout each item has exactly `qty` instances; unit and instance ids are
// unique across the whole state; an instance's unitId is null (not placed yet)
// or a unit of the same layout.
//
// Unit and instance helpers (findUnit, addUnit, autoPlace, ...) work on the
// active layout; item helpers keep every layout in step.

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

function newLayout(label) {
  return { id: uid('l'), label, units: [], instances: [] };
}

export function emptyState() {
  const layout = newLayout('Layout 1');
  return {
    version: 2,
    settings: { lengthUnit: 'cm', snap: 1, gravity: true, edgeSnap: true },
    items: [],
    layouts: [layout],
    activeLayoutId: layout.id,
  };
}

export function fmt(n) {
  const r = Math.round(n * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

// ---------------------------------------------------------------- layouts ----

export function findLayout(state, id) { return state.layouts.find((l) => l.id === id) || null; }

/** The layout being worked on (the first one if activeLayoutId is stale). */
export function activeLayout(state) { return findLayout(state, state.activeLayoutId) || state.layouts[0]; }

export function findUnit(state, id) { return activeLayout(state).units.find((u) => u.id === id) || null; }
export function findItem(state, id) { return state.items.find((i) => i.id === id) || null; }
export function findInstance(state, id) { return activeLayout(state).instances.find((i) => i.id === id) || null; }

export function itemDims(item) { return [item.L, item.B, item.H]; }

export function instanceSize(item, inst) { return sizeFor(itemDims(item), inst.perm); }

export function instanceBox(item, inst) {
  const [sx, sy, sz] = instanceSize(item, inst);
  return { x: inst.x, y: inst.y, z: inst.z, sx, sy, sz };
}

/** Placed instances of a unit of `layout` as [{ inst, item, box }], optionally minus one. */
function layoutEntries(state, layout, unitId, excludeId = null) {
  const out = [];
  for (const inst of layout.instances) {
    if (inst.unitId !== unitId || inst.id === excludeId) continue;
    const item = findItem(state, inst.itemId);
    if (item) out.push({ inst, item, box: instanceBox(item, inst) });
  }
  return out;
}

/** Placed instances of a unit of the active layout as [{ inst, item, box }], optionally minus one. */
export function unitEntries(state, unitId, excludeId = null) {
  return layoutEntries(state, activeLayout(state), unitId, excludeId);
}

export function nextColor(state) {
  const used = new Set(state.items.map((i) => i.color.toLowerCase()));
  return PALETTE.find((c) => !used.has(c)) || PALETTE[state.items.length % PALETTE.length];
}

function cleanLabel(label, fallback) {
  const s = String(label ?? '').trim().slice(0, MAX_LABEL);
  return s || fallback;
}

/** A new layout with no units and every item waiting to be placed. Does not switch to it. */
export function addLayout(state, { label } = {}) {
  const layout = newLayout(cleanLabel(label, `Layout ${state.layouts.length + 1}`));
  state.layouts.push(layout);
  for (const item of state.items) syncLayoutQuantity(layout, item);
  return layout;
}

/**
 * Copy a layout's units and positions, with fresh ids so ids stay unique
 * across the plan, right after the original. Does not switch to it.
 */
export function duplicateLayout(state, id, { label } = {}) {
  const index = state.layouts.findIndex((l) => l.id === id);
  if (index < 0) return null;
  const src = state.layouts[index];
  const unitIds = new Map();
  const units = src.units.map((u) => {
    const unit = { ...u, id: uid('u') };
    unitIds.set(u.id, unit.id);
    return unit;
  });
  const instances = src.instances.map((x) => ({
    ...x,
    id: uid('x'),
    unitId: unitIds.get(x.unitId) ?? null,
    perm: [...x.perm],
  }));
  const copy = {
    id: uid('l'),
    label: cleanLabel(label, cleanLabel(`${src.label} (copy)`, src.label)),
    units,
    instances,
  };
  state.layouts.splice(index + 1, 0, copy);
  return copy;
}

export function renameLayout(state, id, label) {
  const layout = findLayout(state, id);
  if (!layout) return null;
  layout.label = cleanLabel(label, layout.label);
  return layout;
}

/**
 * Delete a layout. The last remaining layout cannot be deleted. When the
 * active one goes, the next layout (or else the previous one) takes over.
 */
export function removeLayout(state, id) {
  const index = state.layouts.findIndex((l) => l.id === id);
  if (index < 0 || state.layouts.length <= 1) return false;
  const wasActive = activeLayout(state).id === id;
  state.layouts.splice(index, 1);
  if (wasActive) state.activeLayoutId = (state.layouts[index] || state.layouts[index - 1]).id;
  return true;
}

export function setActiveLayout(state, id) {
  if (!findLayout(state, id)) return false;
  state.activeLayoutId = id;
  return true;
}

// ------------------------------------------------------- units and items ----

export function addUnit(state, { label, L, B, H }) {
  const layout = activeLayout(state);
  const unit = { id: uid('u'), label: cleanLabel(label, `Unit ${layout.units.length + 1}`), L, B, H };
  layout.units.push(unit);
  return unit;
}

export function updateUnit(state, id, patch) {
  const unit = findUnit(state, id);
  if (!unit) return null;
  if ('label' in patch) unit.label = cleanLabel(patch.label, unit.label);
  for (const k of ['L', 'B', 'H']) if (k in patch) unit[k] = patch[k];
  return unit;
}

/** Delete a unit of the active layout; whatever was in it goes back to "not placed". */
export function removeUnit(state, id) {
  const layout = activeLayout(state);
  layout.units = layout.units.filter((u) => u.id !== id);
  for (const inst of layout.instances) if (inst.unitId === id) unplace(inst);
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
    // Items are shared, so a tipped copy in any layout must stand up again.
    for (const layout of state.layouts) {
      for (const inst of layout.instances) {
        if (inst.itemId === id && !isUprightPerm(inst.perm)) inst.perm = [...DEFAULT_PERM];
      }
    }
  }
  syncQuantity(state, item);
  return item;
}

/** Delete an item and its instances in every layout. */
export function removeItem(state, id) {
  state.items = state.items.filter((i) => i.id !== id);
  for (const layout of state.layouts) layout.instances = layout.instances.filter((i) => i.itemId !== id);
}

function clampQty(q) {
  const n = Math.round(Number(q));
  return Number.isFinite(n) ? Math.min(MAX_QTY, Math.max(1, n)) : 1;
}

function newInstance(item) {
  return { id: uid('x'), itemId: item.id, unitId: null, x: 0, y: 0, z: 0, perm: [...DEFAULT_PERM] };
}

/**
 * Make the number of instances of an item in one layout match item.qty. When
 * reducing, instances that are not placed go first, then the most recently
 * added placed ones.
 */
function syncLayoutQuantity(layout, item) {
  const mine = layout.instances.filter((i) => i.itemId === item.id);
  if (mine.length < item.qty) {
    for (let k = mine.length; k < item.qty; k++) layout.instances.push(newInstance(item));
  } else if (mine.length > item.qty) {
    const unplaced = mine.filter((i) => !i.unitId).reverse();
    const placed = mine.filter((i) => i.unitId).reverse();
    const drop = new Set([...unplaced, ...placed].slice(0, mine.length - item.qty).map((i) => i.id));
    layout.instances = layout.instances.filter((i) => !drop.has(i.id));
  }
}

/** Make the number of instances match item.qty in every layout. */
export function syncQuantity(state, item) {
  for (const layout of state.layouts) syncLayoutQuantity(layout, item);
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

/** Can the item fit in at least one unit of the active layout in at least one allowed orientation? */
export function fitsSomewhere(state, item) {
  return activeLayout(state).units.some((u) => orientationOptions(item).some(({ size: [sx, sy, sz] }) =>
    sx <= u.L + EPS && sy <= u.H + EPS && sz <= u.B + EPS));
}

/**
 * Put an instance into a unit of the active layout at the first free,
 * supported spot. Returns true when a conflict-free spot was found; otherwise
 * returns false and leaves the instance exactly as it was (an unplaced one
 * stays in the "Not placed" area, a placed one stays where it is).
 */
export function autoPlace(state, inst, unitId) {
  const item = findItem(state, inst.itemId);
  const unit = findUnit(state, unitId);
  if (!item || !unit) return false;
  const others = unitEntries(state, unitId, inst.id).map((e) => e.box);
  const spot = findSpot(unit, orientationOptions(item, inst.perm), others);
  if (!spot) return false;
  Object.assign(inst, { unitId, x: spot.x, y: spot.y, z: spot.z, perm: spot.perm });
  return true;
}

/**
 * Clear every unit of the active layout and pack everything again, largest
 * items first, trying the units in `unitOrder` (default: list order).
 * Leftovers stay unplaced. Returns { placed, total }.
 */
export function autoPackAll(state, unitOrder = activeLayout(state).units.map((u) => u.id)) {
  const layout = activeLayout(state);
  for (const inst of layout.instances) unplace(inst);
  const volume = (inst) => {
    const it = findItem(state, inst.itemId);
    return it ? it.L * it.B * it.H : 0;
  };
  const queue = [...layout.instances].sort((a, b) => volume(b) - volume(a));
  let placed = 0;
  for (const inst of queue) {
    inst.perm = [...DEFAULT_PERM];
    if (unitOrder.some((uid) => autoPlace(state, inst, uid))) placed++;
  }
  return { placed, total: queue.length };
}

/**
 * Apply gravity in every unit of one layout (optionally leaving one instance
 * untouched). `before` is the whole state prior to the change, so what rested
 * on an item before keeps resting on it; positions are taken from the prior
 * layout with the same id.
 */
export function settleUnits(state, layoutId = state.activeLayoutId, excludeId = null, before = null) {
  const layout = findLayout(state, layoutId);
  if (!layout) return;
  const prev = new Map();
  const old = before && Array.isArray(before.layouts) ? findLayout(before, layout.id) : null;
  if (old) {
    for (const unit of old.units) {
      for (const e of layoutEntries(before, old, unit.id)) prev.set(e.inst.id, { unitId: unit.id, box: e.box });
    }
  }
  for (const unit of layout.units) {
    const entries = layoutEntries(state, layout, unit.id, excludeId);
    for (const e of entries) {
      const p = prev.get(e.inst.id);
      if (p && p.unitId === unit.id) Object.assign(e.box, { prevY: p.box.y, prevTop: p.box.y + p.box.sy });
    }
    settle(entries.map((e) => e.box));
    for (const e of entries) e.inst.y = e.box.y;
  }
}

/** Apply gravity to every surviving layout that was present before a change. */
export function settleExistingLayouts(state, before) {
  for (const layout of state.layouts) {
    if (findLayout(before, layout.id)) settleUnits(state, layout.id, null, before);
  }
}

/**
 * Problems per placed instance and per-unit stats for one layout (default:
 * the active one), plus how many of its instances are placed.
 * errors (red):     outside the unit's dimensions, or overlapping another item.
 * warnings (amber): resting on less than half of its base, or floating.
 */
export function computeStatus(state, layoutId = state.activeLayoutId) {
  const errors = new Map();
  const warnings = new Map();
  const units = new Map();
  const layout = findLayout(state, layoutId) || (layoutId === state.activeLayoutId ? activeLayout(state) : null);
  if (!layout) return { errors, warnings, units, placed: 0, total: 0 };
  for (const unit of layout.units) {
    const entries = layoutEntries(state, layout, unit.id);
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
  const placed = layout.instances.filter((i) => i.unitId).length;
  return { errors, warnings, units, placed, total: layout.instances.length };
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

/**
 * Validate untrusted data (an imported file or localStorage) into a state.
 * Accepts version 2 (`layouts`) and version 1 files (top-level `units` and
 * `instances`, which become a single layout "Layout 1").
 */
export function sanitizeState(raw) {
  const isObject = raw && typeof raw === 'object';
  const isV2 = isObject && Array.isArray(raw.layouts);
  if (!isObject || !Array.isArray(raw.items) || (!isV2 && !Array.isArray(raw.units))) {
    throw new Error('This is not a Storage Unit Planner file');
  }
  const s = emptyState();
  const st = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  if (typeof st.lengthUnit === 'string' && st.lengthUnit.trim()) s.settings.lengthUnit = st.lengthUnit.trim().slice(0, 8);
  if (Number.isFinite(Number(st.snap)) && Number(st.snap) >= 0) s.settings.snap = Number(st.snap);
  if (typeof st.gravity === 'boolean') s.settings.gravity = st.gravity;
  if (typeof st.edgeSnap === 'boolean') s.settings.edgeSnap = st.edgeSnap;

  // Ids must be unique across the whole plan; a missing or repeated one is replaced.
  const ids = new Set();
  const takeId = (id, prefix) => {
    const ok = typeof id === 'string' && id && !ids.has(id);
    const out = ok ? id : uid(prefix);
    ids.add(out);
    return out;
  };

  // Units first, then items, then instances: the same order (and so the same
  // first error message) as version 1 files always had.
  const rawLayouts = isV2
    ? raw.layouts
    : [{ label: 'Layout 1', units: raw.units, instances: raw.instances }];
  if (!rawLayouts.length) throw new Error('A version 2 plan must contain at least one layout');
  if (isV2) {
    rawLayouts.forEach((layout, n) => {
      const name = layout && typeof layout === 'object' && typeof layout.label === 'string' && layout.label.trim()
        ? `"${layout.label.trim()}"` : `#${n + 1}`;
      if (!layout || typeof layout !== 'object' || !Array.isArray(layout.units) || !Array.isArray(layout.instances)) {
        throw new Error(`Layout ${name} is invalid`);
      }
    });
  }
  const layoutIdMap = new Map();
  const unitIdMaps = []; // per layout: unit id in the file -> id kept here
  const layouts = rawLayouts.map((l, n) => {
    if (!l || typeof l !== 'object') throw new Error(`Layout #${n + 1} is invalid`);
    const layout = {
      id: takeId(l.id, 'l'),
      label: cleanLabel(l.label, `Layout ${n + 1}`),
      units: [],
      instances: [],
    };
    if (typeof l.id === 'string' && !layoutIdMap.has(l.id)) layoutIdMap.set(l.id, layout.id);
    const unitIdMap = new Map();
    l.units.forEach((u, k) => {
      if (!u || typeof u !== 'object') throw new Error(`Storage unit #${k + 1} is invalid`);
      const name = `Storage unit "${u.label ?? k + 1}"`;
      const unit = {
        id: takeId(u.id, 'u'),
        label: cleanLabel(u.label, `Unit ${k + 1}`),
        L: positive(u.L, `${name} length`),
        B: positive(u.B, `${name} breadth`),
        H: positive(u.H, `${name} height`),
      };
      if (typeof u.id === 'string' && !unitIdMap.has(u.id)) unitIdMap.set(u.id, unit.id);
      layout.units.push(unit);
    });
    unitIdMaps.push(unitIdMap);
    return layout;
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

  rawLayouts.forEach((l, n) => {
    const layout = layouts[n];
    // An instance may only sit in a unit of its own layout.
    const unitIdMap = unitIdMaps[n];
    const rawInstances = isV2 ? l.instances : (Array.isArray(l.instances) ? l.instances : []);
    for (const x of rawInstances) {
      if (!x || typeof x !== 'object') continue;
      const item = itemIdMap.get(x.itemId);
      if (!item) continue;
      let perm = isValidPerm(x.perm) ? x.perm.map(Number) : [...DEFAULT_PERM];
      if (item.upright && !isUprightPerm(perm)) perm = [...DEFAULT_PERM];
      const inst = {
        id: takeId(x.id, 'x'),
        itemId: item.id,
        unitId: unitIdMap.get(x.unitId) ?? null,
        x: finiteOr(x.x, 0), y: finiteOr(x.y, 0), z: finiteOr(x.z, 0),
        perm,
      };
      if (!inst.unitId) unplace(inst);
      layout.instances.push(inst);
    }
  });
  s.layouts = layouts;
  s.activeLayoutId = layoutIdMap.get(raw.activeLayoutId) ?? s.layouts[0].id;
  for (const item of s.items) syncQuantity(s, item);
  return s;
}

// ---------------------------------------------------------------- sample ----

export function sampleState() {
  const s = emptyState();
  const optionA = activeLayout(s);
  renameLayout(s, optionA.id, 'Option A');
  addUnit(s, { label: 'Unit A', L: 300, B: 150, H: 240 });
  addUnit(s, { label: 'Closet', L: 120, B: 60, H: 200 });
  addItem(s, { label: 'Wardrobe', L: 100, B: 60, H: 180, qty: 1, upright: true });
  addItem(s, { label: 'Bookshelf', L: 80, B: 30, H: 180, qty: 2, upright: true });
  addItem(s, { label: 'Mattress', L: 190, B: 90, H: 25, qty: 1 });
  addItem(s, { label: 'Suitcase', L: 70, B: 45, H: 30, qty: 2 });
  addItem(s, { label: 'Moving box', L: 45, B: 35, H: 35, qty: 10 });
  autoPackAll(s);

  const optionB = addLayout(s, { label: 'Option B' });
  setActiveLayout(s, optionB.id);
  addUnit(s, { label: 'Big unit', L: 250, B: 200, H: 250 });
  autoPackAll(s);

  setActiveLayout(s, optionA.id);
  return s;
}
