// App controller: owns the plan state, undo history, persistence, the sidebar
// and the selection panel, and wires the 3D viewer's pointer callbacks.

import * as G from './geometry.js';
import * as M from './model.js';
import { Viewer } from './viewer.js';

const STORAGE_KEY = 'storage-unit-planner/v2';
// Plans saved before layouts existed. Read once to migrate; never written or deleted.
const LEGACY_STORAGE_KEY = 'storage-unit-planner/v1';
const HISTORY_LIMIT = 200;
const $ = (sel, root = document) => root.querySelector(sel);

const app = {
  state: null,
  selectedId: null,
  activeUnitId: null,
  past: [],
  future: [],
  status: null,
  drag: null, // { id, before, last: { unitId, x, z } }
  saveWarned: false,
};

// ------------------------------------------------------------- helpers ----

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const fmt = M.fmt;
const inputNumber = (el) => (el.value.trim() === '' ? NaN : Number(el.value));
const lu = () => app.state.settings.lengthUnit;
const dimsText = (a, b, c) => `${fmt(a)} × ${fmt(b)} × ${fmt(c)} ${esc(lu())}`;

function toast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('out'), 4200);
  setTimeout(() => el.remove(), 4700);
}

function selectedInstance() {
  return app.selectedId ? M.findInstance(app.state, app.selectedId) : null;
}

function conflictCount(status) {
  let n = 0;
  for (const st of status.units.values()) n += st.conflicts;
  return n;
}

// ------------------------------------------------ state, undo, storage ----

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(app.state));
  } catch {
    if (!app.saveWarned) {
      app.saveWarned = true;
      toast('Could not save to this browser’s storage. Use Export to keep a copy.', 'error');
    }
  }
}

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; /* storage blocked */ }
}

function loadInitial() {
  const raw = readStorage(STORAGE_KEY);
  // No v2 plan yet: migrate a v1 plan (sanitizeState wraps it into one layout) and save it as v2.
  const legacy = raw ? null : readStorage(LEGACY_STORAGE_KEY);
  if (raw || legacy) {
    try {
      return { state: M.sanitizeState(JSON.parse(raw || legacy)), saveInitial: !raw };
    } catch (err) {
      console.error(err);
      setTimeout(() => toast('Your saved plan could not be read, so the sample plan was loaded.', 'error'), 0);
    }
  }
  return { state: M.sampleState(), saveInitial: true };
}

function pushHistory(before) {
  app.past.push(before);
  if (app.past.length > HISTORY_LIMIT) app.past.shift();
  app.future = [];
}

/** Apply a change as one undoable step, then re-apply gravity, save and redraw. */
function commit(mutate) {
  if (app.drag) return;
  const before = JSON.stringify(app.state);
  mutate(app.state);
  if (JSON.stringify(app.state) === before) { renderAll(); return; }
  if (app.state.settings.gravity) M.settleExistingLayouts(app.state, JSON.parse(before));
  pushHistory(before);
  save();
  renderAll();
}

function replaceState(next) {
  app.drag = null;
  document.body.classList.remove('dragging');
  viewer.cancelPointer();
  app.state = next;
  app.selectedId = null;
  renderAll(true);
}

function undo() {
  if (app.drag || !app.past.length) return;
  app.future.push(JSON.stringify(app.state));
  app.state = JSON.parse(app.past.pop());
  save();
  renderAll();
}

function redo() {
  if (app.drag || !app.future.length) return;
  app.past.push(JSON.stringify(app.state));
  app.state = JSON.parse(app.future.pop());
  save();
  renderAll();
}

// ------------------------------------------------------------ rendering ----

let viewer;

function renderAll(forceRefit = false) {
  const s = app.state;
  const layout = M.activeLayout(s);
  // Placed or waiting in the Not placed area, any instance of the active layout can stay selected.
  if (app.selectedId && !layout.instances.some((i) => i.id === app.selectedId)) app.selectedId = null;
  if (!layout.units.some((u) => u.id === app.activeUnitId)) app.activeUnitId = layout.units[0]?.id ?? null;
  app.status = M.computeStatus(s);
  viewer.sync(s, app.status, app.selectedId, app.activeUnitId, forceRefit);
  renderToolbar();
  renderSettings();
  renderLayouts();
  renderUnits();
  renderItems();
  renderSelection();
  const hint = $('#emptyHint');
  hint.hidden = layout.units.length > 0;
  // With items there, the Not placed area sits mid-view: move the hint up out of its way.
  hint.classList.toggle('top', s.items.length > 0);
}

/** Cheap redraw while dragging: 3D view and selection panel only. */
function renderLive() {
  app.status = M.computeStatus(app.state);
  viewer.sync(app.state, app.status, app.selectedId, app.activeUnitId);
  renderSelection();
}

function renderToolbar() {
  $('#undoBtn').disabled = !app.past.length;
  $('#redoBtn').disabled = !app.future.length;
  const conflicts = conflictCount(app.status);
  const badge = $('#conflictBadge');
  badge.hidden = conflicts === 0;
  badge.textContent = `${conflicts} conflict${conflicts === 1 ? '' : 's'}`;
}

function renderSettings() {
  const st = app.state.settings;
  const unitSel = $('#setLengthUnit');
  if (![...unitSel.options].some((o) => o.value === st.lengthUnit)) {
    unitSel.append(new Option(st.lengthUnit, st.lengthUnit));
  }
  unitSel.value = st.lengthUnit;
  if (document.activeElement !== $('#setSnap')) $('#setSnap').value = st.snap;
  $('#setGravity').checked = st.gravity;
  $('#setEdgeSnap').checked = st.edgeSnap;
  document.querySelectorAll('.lu').forEach((el) => { el.textContent = st.lengthUnit; });
}

/** Rebuild a keyed list only when its rows change; otherwise update rows in place so buttons survive. */
function patchList(list, ids, rows) {
  const current = [...list.children].map((li) => li.dataset.id);
  if (current.length !== ids.length || ids.some((id, i) => id !== current[i])) {
    list.innerHTML = rows.join('');
    return;
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = rows.join('');
  [...tpl.content.children].forEach((next, i) => morph(list.children[i], next));
}

function morph(el, next) {
  for (const { name } of [...el.attributes]) if (!next.hasAttribute(name)) el.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  const a = [...el.childNodes];
  const b = [...next.childNodes];
  const same = a.length === b.length && a.every((n, i) => n.nodeName === b[i].nodeName);
  if (!same) { el.replaceChildren(...b); return; }
  a.forEach((n, i) => {
    if (n.nodeType === Node.ELEMENT_NODE) morph(n, b[i]);
    else if (n.nodeValue !== b[i].nodeValue) n.nodeValue = b[i].nodeValue;
  });
}

function renderLayouts() {
  const s = app.state;
  const only = s.layouts.length === 1;
  patchList($('#layoutList'), s.layouts.map((l) => l.id), s.layouts.map((l) => {
    const active = l.id === s.activeLayoutId;
    const st = active ? app.status : M.computeStatus(s, l.id);
    const conflicts = conflictCount(st);
    return `<li class="row layout-row${active ? ' active' : ''}" data-id="${esc(l.id)}">
      <button class="row-main" data-act="switch-layout" title="${active ? 'The layout shown in the 3D view' : 'Switch to this layout'}">
        <span class="row-title">${esc(l.label)}</span>
        <span class="row-sub">${l.units.length ? l.units.map((u) => esc(u.label)).join(' · ') : 'No storage units yet'}</span>
        <span class="row-sub">${st.placed} of ${st.total} item${st.total === 1 ? '' : 's'} placed${
          conflicts ? ` · <b class="bad">${conflicts} conflict${conflicts === 1 ? '' : 's'}</b>` : ''}</span>
      </button>
      <div class="row-actions">
        <button data-act="duplicate-layout" title="Copy this layout’s units and item positions into a new layout">Duplicate</button>
        <button data-act="rename-layout" title="Rename">Rename</button>
        <button data-act="delete-layout" class="danger" ${only ? 'disabled title="A plan needs at least one layout"' : 'title="Delete"'}>Delete</button>
      </div>
    </li>`;
  }));
}

function renderUnits() {
  const units = M.activeLayout(app.state).units;
  const list = $('#unitList');
  if (!units.length) {
    list.innerHTML = '<li class="empty">No storage units in this layout yet. Add one to start planning.</li>';
    return;
  }
  patchList(list, units.map((u) => u.id), units.map((u) => {
    const st = app.status.units.get(u.id);
    const pct = Math.min(100, st.pct);
    return `<li class="row unit-row${u.id === app.activeUnitId ? ' active' : ''}" data-id="${esc(u.id)}">
      <button class="row-main" data-act="activate" title="Make this the active unit and focus the camera on it">
        <span class="row-title">${esc(u.label)}</span>
        <span class="row-sub">${dimsText(u.L, u.B, u.H)} <span class="muted">(L × B × H)</span></span>
        <span class="meter"><span style="width:${pct.toFixed(1)}%"></span></span>
        <span class="row-sub">${st.count} item${st.count === 1 ? '' : 's'} · ${fmt(st.pct)}% of volume used${
          st.conflicts ? ` · <b class="bad">${st.conflicts} conflict${st.conflicts === 1 ? '' : 's'}</b>` : ''}</span>
      </button>
      <div class="row-actions">
        <button data-act="edit-unit" title="Edit">Edit</button>
        <button data-act="delete-unit" class="danger" title="Delete">Delete</button>
      </div>
    </li>`;
  }));
}

function renderItems() {
  const s = app.state;
  const layout = M.activeLayout(s);
  const active = M.findUnit(s, app.activeUnitId);
  $('#placeTarget').innerHTML = active
    ? `“Place” puts items into <b>${esc(active.label)}</b> (the active unit).`
    : 'Add a storage unit to this layout to place items.';
  const list = $('#itemList');
  if (!s.items.length) {
    list.innerHTML = '<li class="empty">No items yet. Add the things you want to store.</li>';
    return;
  }
  patchList(list, s.items.map((it) => it.id), s.items.map((it) => {
    const mine = layout.instances.filter((i) => i.itemId === it.id);
    const placed = mine.filter((i) => i.unitId).length;
    const conflicts = mine.filter((i) => app.status.errors.has(i.id)).length;
    const unplaced = mine.length - placed;
    const fits = !layout.units.length || M.fitsSomewhere(s, it);
    return `<li class="row item-row" data-id="${esc(it.id)}">
      <span class="swatch" style="background:${esc(it.color)}"></span>
      <div class="row-info">
        <span class="row-title">${esc(it.label)} <span class="muted">× ${it.qty}</span></span>
        <span class="row-sub">${dimsText(it.L, it.B, it.H)}${it.upright ? ' · keep upright' : ''}</span>
        <span class="row-sub">${placed} of ${it.qty} placed${
          conflicts ? ` · <b class="bad">${conflicts} conflict${conflicts === 1 ? '' : 's'}</b>` : ''}</span>
        ${fits ? '' : '<span class="row-sub bad">Too big for every unit in this layout, in every allowed orientation</span>'}
      </div>
      <div class="row-actions">
        <button data-act="place-one" ${unplaced && active ? '' : 'disabled'} title="Place one into the active unit">Place 1</button>
        <button data-act="place-all" ${unplaced && active ? '' : 'disabled'} title="Place all remaining into the active unit">Place all</button>
        <button data-act="edit-item">Edit</button>
        <button data-act="delete-item" class="danger">Delete</button>
      </div>
    </li>`;
  }));
}

function renderSelection() {
  const panel = $('#selection');
  const inst = selectedInstance();
  if (!inst) { panel.hidden = true; return; }
  const s = app.state;
  const layout = M.activeLayout(s);
  const placed = !!inst.unitId;
  const item = M.findItem(s, inst.itemId);
  const [sx, sy, sz] = M.instanceSize(item, inst);
  const mine = layout.instances.filter((i) => i.itemId === item.id);
  const errs = app.status.errors.get(inst.id) || [];
  const warns = app.status.warnings.get(inst.id) || [];
  const gravity = s.settings.gravity;
  const structureKey = JSON.stringify([
    inst.id,
    placed,
    layout.units.map((u) => [u.id, u.label]),
    item.upright,
    gravity,
  ]);
  if (panel.dataset.structureKey !== structureKey) {
    panel.dataset.structureKey = structureKey;
    // Items waiting in the Not placed area have no position to edit: they are packed there automatically.
    panel.innerHTML = `
      <div class="sel-head">
        <span class="swatch" data-selection="swatch"></span>
        <strong data-selection="label"></strong>
        <span class="muted" data-selection="count"></span>
        <button class="icon" data-sel="close" title="Deselect (Esc)" aria-label="Deselect">×</button>
      </div>
      <div class="sel-sub" data-selection="dimensions"></div>
      <label class="sel-unit">In
        <select name="sel-unit" data-field="unit"><option value="">Not placed</option>${
          layout.units.map((u) => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join('')}</select>
      </label>
      ${placed ? `<div class="sel-pos">
        <label title="Distance from the left wall">From left<input type="number" step="any" name="sel-x" data-field="x"></label>
        <label title="Distance from the back wall">From back<input type="number" step="any" name="sel-z" data-field="z"></label>
        <label data-selection="height-label">From floor<input type="number" step="any" name="sel-y" data-field="y"></label>
      </div>` : ''}
      <div class="sel-buttons">
        <button data-sel="turn" title="Rotate 90° around the vertical axis">⟳ Turn <kbd>R</kbd></button>
        <button data-sel="tip-forward">Tip fwd <kbd>T</kbd></button>
        <button data-sel="tip-side">Tip side <kbd>F</kbd></button>
        ${placed ? `<button data-sel="find-spot" title="Move to the first free spot in this unit">Find free spot</button>
        <button data-sel="unplace" title="Take out of the unit (Delete)">Take out <kbd>Del</kbd></button>` : ''}
      </div>
      <div data-selection="problems"></div>
    `;
  }
  panel.hidden = false;
  $('[data-selection="swatch"]', panel).style.background = item.color;
  $('[data-selection="label"]', panel).textContent = item.label;
  $('[data-selection="count"]', panel).textContent = `#${mine.indexOf(inst) + 1} of ${mine.length}`;
  $('[data-selection="dimensions"]', panel).textContent = placed
    ? `As placed: ${fmt(sx)} wide × ${fmt(sz)} deep × ${fmt(sy)} tall ${lu()}`
    : `Not placed yet — pick a unit or drag it into one. ${fmt(sx)} wide × ${fmt(sz)} deep × ${fmt(sy)} tall ${lu()}`;
  $('[data-field="unit"]', panel).value = inst.unitId ?? '';
  if (placed) {
    for (const field of ['x', 'y', 'z']) {
      const input = $(`[data-field="${field}"]`, panel);
      if (input !== document.activeElement) input.value = fmt(inst[field]);
    }
    const heightInput = $('[data-field="y"]', panel);
    heightInput.disabled = gravity;
    $('[data-selection="height-label"]', panel).title = gravity ? 'Set by gravity — turn gravity off to edit' : 'Height above the floor';
  }
  for (const [action, title] of [
    ['tip-forward', 'Tip over forwards/backwards'],
    ['tip-side', 'Tip over sideways'],
  ]) {
    const button = $(`[data-sel="${action}"]`, panel);
    button.disabled = item.upright;
    button.title = item.upright ? 'Marked keep upright' : title;
  }
  $('[data-selection="problems"]', panel).innerHTML = [
    ...errs.map((t) => `<div class="problem bad">✖ ${esc(t)}</div>`),
    ...warns.map((t) => `<div class="problem warn">⚠ ${esc(t)}</div>`),
  ].join('');
}

// --------------------------------------------------------- 3D handlers ----

function snapPosition(unit, others, x, z, sx, sz) {
  const st = app.state.settings;
  const xEdges = [];
  const zEdges = [];
  if (st.edgeSnap) {
    xEdges.push(0, unit.L - sx);
    zEdges.push(0, unit.B - sz);
    for (const o of others) {
      xEdges.push(o.x + o.sx, o.x - sx, o.x, o.x + o.sx - sx);
      zEdges.push(o.z + o.sz, o.z - sz, o.z, o.z + o.sz - sz);
    }
  }
  const threshold = Math.max(unit.L, unit.B, unit.H) * 0.02;
  return { x: G.snapAxis(x, xEdges, threshold, st.snap), z: G.snapAxis(z, zEdges, threshold, st.snap) };
}

/**
 * Move the dragged instance; with gravity it rides on top of whatever is under it.
 * unitId null means it is over the Not placed area: take it out of its unit.
 */
function applyDrag(id, unitId, rawX, rawZ) {
  const s = app.state;
  const inst = M.findInstance(s, id);
  if (!inst) return;
  if (!unitId) {
    if (inst.unitId) {
      M.unplace(inst);
      // Whatever rested on it in the unit it left falls down.
      if (s.settings.gravity) M.settleUnits(s, s.activeLayoutId, id);
    }
    return;
  }
  const unit = M.findUnit(s, unitId);
  if (!unit) return;
  const item = M.findItem(s, inst.itemId);
  const [sx, sy, sz] = M.instanceSize(item, inst);
  const others = M.unitEntries(s, unitId, id).map((e) => e.box);
  const snapped = snapPosition(unit, others, rawX, rawZ, sx, sz);
  const { x, z } = viewer.resolveDragPosition(unitId, rawX, rawZ, snapped.x, snapped.z, sx, sz);
  inst.unitId = unitId;
  inst.x = x;
  inst.z = z;
  if (s.settings.gravity) {
    M.settleUnits(s, s.activeLayoutId, id);
    const below = M.unitEntries(s, unitId, id).map((e) => e.box);
    inst.y = G.columnTop({ x, y: 0, z, sx, sy, sz }, below);
  }
  app.activeUnitId = unitId;
}

const handlers = {
  onSelect(id) {
    app.selectedId = id;
    const inst = selectedInstance();
    if (inst && inst.unitId) app.activeUnitId = inst.unitId;
    renderAll();
  },
  onDragStart(id) {
    app.drag = { id, before: JSON.stringify(app.state), last: null };
    $('#tooltip').hidden = true;
    document.body.classList.add('dragging');
  },
  onDragMove(id, unitId, x, z) {
    if (!app.drag) return;
    app.drag.last = { unitId, x, z };
    applyDrag(id, unitId, x, z);
    renderLive();
  },
  onDragEnd() {
    const d = app.drag;
    if (!d) return;
    app.drag = null;
    document.body.classList.remove('dragging');
    if (JSON.stringify(app.state) !== d.before) {
      pushHistory(d.before);
      save();
    }
    renderAll();
  },
  onHover(id, cx, cy) {
    const tip = $('#tooltip');
    const inst = id && M.findInstance(app.state, id);
    if (!inst || app.drag) { tip.hidden = true; return; }
    const item = M.findItem(app.state, inst.itemId);
    const [sx, sy, sz] = M.instanceSize(item, inst);
    const errs = app.status.errors.get(id) || [];
    const warns = app.status.warnings.get(id) || [];
    tip.innerHTML = `<strong>${esc(item.label)}</strong><br>${fmt(sx)} × ${fmt(sz)} footprint · ${fmt(sy)} tall ${esc(lu())}${
      inst.unitId ? '' : '<div>Not placed — drag it into a unit</div>'}${
      errs.map((t) => `<div class="bad">✖ ${esc(t)}</div>`).join('')}${
      warns.map((t) => `<div class="warn">⚠ ${esc(t)}</div>`).join('')}`;
    const r = $('#viewport').getBoundingClientRect();
    tip.style.left = `${cx - r.left + 14}px`;
    tip.style.top = `${cy - r.top + 14}px`;
    tip.hidden = false;
  },
};

// ------------------------------------------------------------- actions ----

function rotateSelected(kind) {
  const inst = selectedInstance();
  if (!inst) return;
  const item = M.findItem(app.state, inst.itemId);
  const next = kind === 'turn' ? G.turnPerm(inst.perm)
    : kind === 'tip-forward' ? G.tipForwardPerm(inst.perm) : G.tipSidewaysPerm(inst.perm);
  if (item.upright && !G.isUprightPerm(next)) {
    toast(`“${item.label}” is marked keep upright, so it can only be turned.`);
    return;
  }
  if (app.drag) {
    // Rotating mid-drag: re-run the drag step with the new footprint.
    inst.perm = next;
    const l = app.drag.last;
    if (l) applyDrag(inst.id, l.unitId, l.x, l.z);
    renderLive();
    return;
  }
  commit(() => { inst.perm = next; });
}

function nudgeSelected(dx, dy, dz) {
  const inst = selectedInstance();
  if (!inst || !inst.unitId) return;
  commit(() => {
    inst.x = G.roundTiny(inst.x + dx);
    inst.y = G.roundTiny(Math.max(0, inst.y + dy));
    inst.z = G.roundTiny(inst.z + dz);
  });
}

/** Take the selected item out of its unit; it stays selected in the Not placed area. */
function unplaceSelected() {
  const inst = selectedInstance();
  if (!inst || !inst.unitId) return;
  commit(() => M.unplace(inst));
}

function findSpotForSelected() {
  const inst = selectedInstance();
  if (!inst || !inst.unitId || app.drag) return;
  const unit = M.findUnit(app.state, inst.unitId);
  let ok = false;
  // autoPlace leaves the instance untouched when there is no free spot.
  commit((s) => { ok = M.autoPlace(s, inst, inst.unitId); });
  if (!ok) toast(`No free spot left in ${unit.label}. Try moving or turning other items.`, 'error');
}

/** The "In" dropdown: unitId null takes the item out, a unit auto-places it there if there is room. */
function moveSelectedToUnit(unitId) {
  const inst = selectedInstance();
  if (!inst || app.drag || inst.unitId === unitId) return;
  if (!unitId) { unplaceSelected(); return; }
  const unit = M.findUnit(app.state, unitId);
  const item = M.findItem(app.state, inst.itemId);
  if (!unit || !item) { renderAll(); return; }
  let ok = false;
  commit((s) => { ok = M.autoPlace(s, inst, unitId); });
  if (ok) {
    app.activeUnitId = unitId;
    renderAll();
  } else {
    // commit() already redrew, which put the dropdown back on where the item still is.
    toast(`No free spot in ${unit.label} — “${item.label}” stayed where it was.`, 'error');
  }
}

function placeItems(itemId, all) {
  const s = app.state;
  const unit = M.findUnit(s, app.activeUnitId);
  const item = M.findItem(s, itemId);
  if (!unit || !item) return;
  let placed = 0;
  let failed = false;
  let lastId = null;
  commit((st) => {
    const waiting = M.activeLayout(st).instances.filter((i) => i.itemId === itemId && !i.unitId);
    for (const inst of all ? waiting : waiting.slice(0, 1)) {
      if (M.autoPlace(st, inst, unit.id)) {
        placed++;
        lastId = inst.id;
      } else {
        // No room: it stays in the Not placed area. Place 1 selects it there so it is easy to spot.
        failed = true;
        if (!all) lastId = inst.id;
        break;
      }
    }
  });
  if (lastId) { app.selectedId = lastId; renderAll(); }
  if (!all && failed) {
    toast(`No free spot in ${unit.label} for “${item.label}” — it is waiting in the Not placed area.`, 'error');
  } else if (all && failed) {
    toast(`Placed ${placed}; no room in ${unit.label} for the rest of “${item.label}” — they are waiting in the Not placed area.`, 'error');
  }
}

function autoPackAll() {
  if (!M.activeLayout(app.state).units.length) { toast('Add a storage unit to this layout first.'); return; }
  if (!confirm('Auto-pack takes everything out of this layout’s units and re-packs all items, largest first, starting with the active unit. Continue? (You can undo.)')) return;
  let result = null;
  commit((st) => {
    const ids = M.activeLayout(st).units.map((u) => u.id);
    const order = [app.activeUnitId, ...ids.filter((id) => id !== app.activeUnitId)];
    result = M.autoPackAll(st, order);
  });
  if (!result) return;
  toast(result.placed === result.total
    ? `Packed all ${result.total} items.`
    : `Packed ${result.placed} of ${result.total} items — the rest are waiting in the Not placed area.`, result.placed === result.total ? 'info' : 'error');
}

// ------------------------------------------------------------- layouts ----

/** After switching to another layout: start fresh there and frame it. */
function showActiveLayout() {
  app.selectedId = null;
  app.activeUnitId = null;
  renderAll(true);
}

/** Switching is saved but is not an undo step. */
function switchLayout(id) {
  if (app.drag || id === app.state.activeLayoutId) return;
  if (!M.setActiveLayout(app.state, id)) return;
  save();
  showActiveLayout();
}

function duplicateLayout(id) {
  if (app.drag) return;
  let created = null;
  commit((s) => {
    const copy = M.duplicateLayout(s, id);
    if (copy && M.setActiveLayout(s, copy.id)) created = copy.id;
  });
  if (created) showActiveLayout();
}

function deleteLayout(layout) {
  if (app.drag || app.state.layouts.length <= 1) return;
  if (!confirm(`Delete the layout “${layout.label}”? Its storage units and item positions go with it; your items stay in the list. (You can undo.)`)) return;
  const wasActive = layout.id === app.state.activeLayoutId;
  let removed = false;
  commit((s) => { removed = M.removeLayout(s, layout.id); });
  if (removed && wasActive) showActiveLayout();
}

function exportPlan() {
  const blob = new Blob([JSON.stringify(app.state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `storage-plan-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importPlan(file) {
  let next;
  try {
    next = M.sanitizeState(JSON.parse(await file.text()));
  } catch (err) {
    toast(`Import failed: ${err.message}`, 'error');
    return;
  }
  if (!confirm('Replace the current plan with the imported one? (You can undo.)')) return;
  pushHistory(JSON.stringify(app.state));
  replaceState(next);
  save();
  toast('Plan imported.');
}

function newPlan(sample) {
  const msg = sample
    ? 'Replace the current plan with the sample plan? (You can undo.)'
    : 'Start a new, empty plan? (You can undo.)';
  if (!confirm(msg)) return;
  pushHistory(JSON.stringify(app.state));
  const next = sample ? M.sampleState() : M.emptyState();
  if (!sample) next.settings = { ...app.state.settings };
  replaceState(next);
  save();
}

// ------------------------------------------------------------- dialogs ----

function numberField(form, name, label, errors) {
  const v = Number(form.elements[name].value);
  if (!Number.isFinite(v) || v <= 0) errors.push(`${label} must be a number greater than 0.`);
  return v;
}

function openUnitDialog(unit = null) {
  const d = $('#unitDialog');
  const f = $('form', d);
  f.reset();
  d.dataset.id = unit ? unit.id : '';
  $('h2', d).textContent = unit ? 'Edit storage unit' : 'Add storage unit';
  $('[type=submit]', d).textContent = unit ? 'Save' : 'Add unit';
  f.elements.label.value = unit ? unit.label : `Unit ${M.activeLayout(app.state).units.length + 1}`;
  f.elements.L.value = unit ? unit.L : '';
  f.elements.B.value = unit ? unit.B : '';
  f.elements.H.value = unit ? unit.H : '';
  $('.form-error', d).textContent = '';
  d.showModal();
  f.elements[unit ? 'label' : 'L'].focus();
}

function submitUnitDialog(e) {
  e.preventDefault();
  const d = $('#unitDialog');
  const f = e.target;
  const errors = [];
  const L = numberField(f, 'L', 'Length', errors);
  const B = numberField(f, 'B', 'Breadth', errors);
  const H = numberField(f, 'H', 'Height', errors);
  if (errors.length) { $('.form-error', d).textContent = errors.join(' '); return; }
  const label = f.elements.label.value;
  const id = d.dataset.id;
  let newId = null;
  commit((s) => {
    if (id) M.updateUnit(s, id, { label, L, B, H });
    else newId = M.addUnit(s, { label, L, B, H }).id;
  });
  d.close();
  if (newId) {
    app.activeUnitId = newId;
    renderAll();
  }
}

/** New layout (layout null) or rename one. */
function openLayoutDialog(layout = null) {
  const d = $('#layoutDialog');
  const f = $('form', d);
  f.reset();
  d.dataset.id = layout ? layout.id : '';
  $('h2', d).textContent = layout ? 'Rename layout' : 'New layout';
  $('[type=submit]', d).textContent = layout ? 'Save' : 'Create layout';
  f.elements.label.value = layout ? layout.label : `Layout ${app.state.layouts.length + 1}`;
  f.elements.copy.checked = false;
  $('.copy-row', d).hidden = !!layout;
  d.showModal();
  f.elements.label.focus();
  f.elements.label.select();
}

function submitLayoutDialog(e) {
  e.preventDefault();
  const d = $('#layoutDialog');
  const f = e.target;
  const label = f.elements.label.value;
  const id = d.dataset.id;
  if (id) {
    commit((s) => { M.renameLayout(s, id, label); });
    d.close();
    return;
  }
  const copy = f.elements.copy.checked;
  let created = null;
  commit((s) => {
    const layout = copy ? M.duplicateLayout(s, s.activeLayoutId, { label }) : M.addLayout(s, { label });
    if (layout && M.setActiveLayout(s, layout.id)) created = layout.id;
  });
  d.close();
  if (created) showActiveLayout();
}

function openItemDialog(item = null) {
  const d = $('#itemDialog');
  const f = $('form', d);
  f.reset();
  d.dataset.id = item ? item.id : '';
  $('h2', d).textContent = item ? 'Edit item' : 'Add item';
  $('[type=submit]', d).textContent = item ? 'Save' : 'Add item';
  f.elements.label.value = item ? item.label : '';
  f.elements.L.value = item ? item.L : '';
  f.elements.B.value = item ? item.B : '';
  f.elements.H.value = item ? item.H : '';
  f.elements.qty.value = item ? item.qty : 1;
  f.elements.color.value = item ? item.color : M.nextColor(app.state);
  f.elements.upright.checked = item ? item.upright : false;
  f.elements.place.checked = !item && !!app.activeUnitId;
  $('.place-row', d).hidden = !!item || !app.activeUnitId;
  $('.form-error', d).textContent = '';
  d.showModal();
  f.elements.label.focus();
}

function submitItemDialog(e) {
  e.preventDefault();
  const d = $('#itemDialog');
  const f = e.target;
  const errors = [];
  const L = numberField(f, 'L', 'Length', errors);
  const B = numberField(f, 'B', 'Breadth', errors);
  const H = numberField(f, 'H', 'Height', errors);
  const qty = Number(f.elements.qty.value);
  if (!Number.isInteger(qty) || qty < 1 || qty > M.MAX_QTY) errors.push(`Quantity must be a whole number from 1 to ${M.MAX_QTY}.`);
  if (errors.length) { $('.form-error', d).textContent = errors.join(' '); return; }
  const data = {
    label: f.elements.label.value, L, B, H, qty,
    color: f.elements.color.value, upright: f.elements.upright.checked,
  };
  const id = d.dataset.id;
  const place = !id && f.elements.place.checked;
  let newId = null;
  commit((s) => {
    if (id) M.updateItem(s, id, data);
    else newId = M.addItem(s, data).id;
  });
  d.close();
  if (newId && place) placeItems(newId, true);
}

// ---------------------------------------------------------------- wire ----

function wire() {
  $('#undoBtn').addEventListener('click', undo);
  $('#redoBtn').addEventListener('click', redo);
  $('#addLayoutBtn').addEventListener('click', () => openLayoutDialog());
  $('#addUnitBtn').addEventListener('click', () => openUnitDialog());
  $('#addItemBtn').addEventListener('click', () => openItemDialog());
  $('#emptyAddUnit').addEventListener('click', () => openUnitDialog());

  const menu = $('#menu');
  menu.addEventListener('click', (e) => {
    const act = e.target.closest('[data-menu]')?.dataset.menu;
    if (!act) return;
    menu.open = false;
    if (act === 'autopack') autoPackAll();
    if (act === 'unplace-all') commit((s) => M.activeLayout(s).instances.forEach((inst) => M.unplace(inst)));
    if (act === 'export') exportPlan();
    if (act === 'import') $('#importFile').click();
    if (act === 'new') newPlan(false);
    if (act === 'sample') newPlan(true);
  });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
  $('#importFile').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) importPlan(file);
  });

  $('#setLengthUnit').addEventListener('change', (e) => commit((s) => { s.settings.lengthUnit = e.target.value; }));
  $('#setSnap').addEventListener('change', (e) => {
    const v = inputNumber(e.target);
    if (!Number.isFinite(v) || v < 0) { e.target.value = app.state.settings.snap; return; }
    commit((s) => { s.settings.snap = v; });
  });
  $('#setGravity').addEventListener('change', (e) => commit((s) => { s.settings.gravity = e.target.checked; }));
  $('#setEdgeSnap').addEventListener('change', (e) => commit((s) => { s.settings.edgeSnap = e.target.checked; }));

  $('#layoutList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!btn || !id) return;
    const layout = M.findLayout(app.state, id);
    if (!layout) return;
    if (btn.dataset.act === 'switch-layout') switchLayout(id);
    else if (btn.dataset.act === 'duplicate-layout') duplicateLayout(id);
    else if (btn.dataset.act === 'rename-layout') openLayoutDialog(layout);
    else if (btn.dataset.act === 'delete-layout') deleteLayout(layout);
  });

  $('#unitList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!btn || !id) return;
    const unit = M.findUnit(app.state, id);
    if (btn.dataset.act === 'activate') {
      app.activeUnitId = id;
      renderAll();
      viewer.setView(viewer.view, id);
    } else if (btn.dataset.act === 'edit-unit') {
      openUnitDialog(unit);
    } else if (btn.dataset.act === 'delete-unit') {
      const n = app.status.units.get(id).count;
      if (confirm(`Delete “${unit.label}”?${n ? ` The ${n} item${n === 1 ? '' : 's'} in it will move to the Not placed area (not deleted).` : ''}`)) {
        commit((s) => M.removeUnit(s, id));
      }
    }
  });

  $('#itemList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!btn || !id) return;
    const item = M.findItem(app.state, id);
    if (btn.dataset.act === 'place-one') placeItems(id, false);
    else if (btn.dataset.act === 'place-all') placeItems(id, true);
    else if (btn.dataset.act === 'edit-item') openItemDialog(item);
    else if (btn.dataset.act === 'delete-item') {
      const everywhere = app.state.layouts.length > 1 ? ' from every layout' : '';
      if (confirm(`Delete “${item.label}” (all ${item.qty})${everywhere}?`)) commit((s) => M.removeItem(s, id));
    }
  });

  const panel = $('#selection');
  panel.addEventListener('click', (e) => {
    const act = e.target.closest('[data-sel]')?.dataset.sel;
    if (!act) return;
    if (act === 'close') { app.selectedId = null; renderAll(); }
    else if (act === 'turn' || act === 'tip-forward' || act === 'tip-side') rotateSelected(act);
    else if (act === 'find-spot') findSpotForSelected();
    else if (act === 'unplace') unplaceSelected();
  });
  panel.addEventListener('change', (e) => {
    const field = e.target.dataset.field;
    const inst = selectedInstance();
    if (!field || !inst) return;
    if (field === 'unit') { moveSelectedToUnit(e.target.value || null); return; }
    const v = inputNumber(e.target);
    if (!Number.isFinite(v)) { e.target.value = fmt(inst[field]); return; }
    commit(() => { inst[field] = G.roundTiny(v); });
  });

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    viewer.setView(b.dataset.view);
  }));
  $('#focusBtn').addEventListener('click', () => viewer.setView(viewer.view, app.activeUnitId));

  for (const [dlg, submit] of [
    ['#layoutDialog', submitLayoutDialog],
    ['#unitDialog', submitUnitDialog],
    ['#itemDialog', submitItemDialog],
  ]) {
    const d = $(dlg);
    $('form', d).addEventListener('submit', submit);
    $('[data-cancel]', d).addEventListener('click', () => d.close());
  }

  window.addEventListener('keydown', onKey);
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY && e.newValue) {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const next = M.sanitizeState(JSON.parse(raw));
        if (JSON.stringify(next) === JSON.stringify(app.state)) return;
        app.past = [];
        app.future = [];
        replaceState(next);
      } catch { /* ignore */ }
    }
  });
}

function onKey(e) {
  if (e.key === 'Escape' && e.target.closest?.('#selection')) {
    e.target.blur();
    e.preventDefault();
    app.selectedId = null;
    renderAll();
    return;
  }
  if (e.target.closest && e.target.closest('input, select, textarea, dialog, [contenteditable]')) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (mod || e.altKey) return;
  if (key === '?') { $('#help').open = !$('#help').open; return; }
  const inst = selectedInstance();
  if (!inst) return;
  const st = app.state.settings;
  const step = (st.snap > 0 ? st.snap : 1) * (e.shiftKey ? 10 : 1);
  const actions = {
    r: () => rotateSelected('turn'),
    t: () => rotateSelected('tip-forward'),
    f: () => rotateSelected('tip-side'),
    escape: () => { app.selectedId = null; renderAll(); },
    delete: unplaceSelected,
    backspace: unplaceSelected,
    arrowleft: () => nudgeSelected(-step, 0, 0),
    arrowright: () => nudgeSelected(step, 0, 0),
    arrowup: () => nudgeSelected(0, 0, -step),
    arrowdown: () => nudgeSelected(0, 0, step),
    pageup: () => (st.gravity ? toast('Turn gravity off to move items up and down.') : nudgeSelected(0, step, 0)),
    pagedown: () => (st.gravity ? toast('Turn gravity off to move items up and down.') : nudgeSelected(0, -step, 0)),
  };
  const fn = actions[key];
  if (!fn) return;
  if (app.drag && !['r', 't', 'f'].includes(key)) return;
  // Items in the Not placed area can only be turned, tipped or deselected.
  if (!inst.unitId && !['r', 't', 'f', 'escape'].includes(key)) return;
  e.preventDefault();
  fn();
}

// ---------------------------------------------------------------- boot ----

const initial = loadInitial();
app.state = initial.state;
try {
  viewer = new Viewer($('#viewport'), handlers);
} catch (err) {
  console.error(err);
  // No WebGL: keep the planner usable (lists, dialogs, import/export) and say why the 3D view is empty.
  viewer = { view: '3d', sync() {}, setView() {}, cancelPointer() {} };
  $('#noWebgl').hidden = false;
}
wire();
renderAll();
if (initial.saveInitial) save();

// Handle for debugging from the browser console.
window.storagePlanner = { app, viewer };
