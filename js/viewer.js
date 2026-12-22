// 3D view: draws the active layout's storage units with the items placed in
// them, plus a "Not placed" area on the floor to the right of the units where
// every item that is not in a unit waits, so nothing can go missing. It turns
// pointer input into select / drag / hover callbacks. It owns no plan state —
// main.js calls sync() with the current state after every change.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { exceedsBounds, framingBounds, resolveDraggedPosition, slotAt } from './geometry.js';
import { activeLayout, instanceBox, findItem } from './model.js';

const BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
const EDGE_GEO = new THREE.EdgesGeometry(BOX_GEO);
const ERROR_BG = '#ef4444';
const ERROR_STRIPE = '#b91c1c';
const WARN_STRIPE = '#f59e0b';
const AREA_FLOOR = '#f4eadb';
const AREA_LINE = '#b45309';
const AREA_TEXT = '#92400e';
const DRAG_THRESHOLD_PX = 4;
const VIEW_DIRS = {
  '3d': [0.75, 0.62, 1],
  top: [0, 1, 0.001],
  front: [0, 0.12, 1],
  side: [1, 0.12, 0],
};

export class Viewer {
  /**
   * handlers: {
   *   onSelect(instanceId | null), onDragStart(instanceId),
   *   onDragMove(instanceId, unitId | null, x, z), onDragEnd(instanceId),
   *   onHover(instanceId | null, clientX, clientY),
   * }
   * onDragMove with unitId null means the item is over the Not placed area
   * (x and z are then 0 and meaningless).
   */
  constructor(container, handlers) {
    this.container = container;
    this.h = handlers;
    this.unitViews = new Map();
    this.instViews = new Map();
    this.areaView = null;
    this.slots = []; // the active layout's units side by side: { id, ox, L, B, H }
    this.area = null; // Not placed area: { x0, x1, z1, margin, top, count }
    this.bounds = null; // stable units + Not placed area, in world coordinates
    this.contentBounds = null;
    this.wholeBounds = null;
    this.framed = null;
    this.frame = null;
    this.viewSet = false;
    this.refitPending = false;
    this.gap = 0;
    this.maxDim = 1;
    this.maxB = 0;
    this.textures = new Map();
    this.view = '3d';
    this.layoutKey = null;
    this.selectedKey = null;
    this.pointer = null;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const el = this.renderer.domElement;
    el.className = 'scene-canvas';
    container.prepend(el);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#eef1f5');
    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 10000);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#9aa5b1', 1.9));
    const sun = new THREE.DirectionalLight('#ffffff', 1.4);
    sun.position.set(0.5, 1, 0.8);
    this.scene.add(sun);

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: '#dde2e8' }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.scene.add(this.ground);

    this.selOutline = new THREE.LineSegments(EDGE_GEO, new THREE.LineBasicMaterial({ color: '#2563eb' }));
    this.selOutline.visible = false;
    this.scene.add(this.selOutline);

    this.raycaster = new THREE.Raycaster();

    // Our pointer listeners are registered before OrbitControls' so that a
    // press on an item can disable orbiting before the controls see it.
    el.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    el.addEventListener('pointermove', (e) => this.onPointerMove(e));
    el.addEventListener('pointerup', (e) => this.onPointerUp(e));
    el.addEventListener('pointercancel', (e) => this.onPointerUp(e, true));
    el.addEventListener('pointerleave', () => { if (!this.pointer) this.h.onHover(null); });

    this.controls = new OrbitControls(this.camera, el);
    this.controls.addEventListener('change', () => this.requestRender());

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.renderer.render(this.scene, this.camera);
    });
  }

  /** True while an item is being dragged (not while orbiting or just pressing). */
  dragging() {
    return !!(this.pointer?.moved && this.pointer.hitId);
  }

  // ------------------------------------------------------------- sync ----

  sync(state, status, selectedId, activeUnitId, forceRefit = false) {
    this.state = state;
    const layout = activeLayout(state);
    const units = layout.units;
    const lengthUnit = state.settings.lengthUnit;
    // The layout id is part of the key so switching layouts always refits,
    // even between layouts whose units happen to match.
    const layoutKey = JSON.stringify([layout.id, units.map((u) => [u.id, u.L, u.B, u.H])]);
    if (forceRefit || layoutKey !== this.layoutKey) this.refitPending = true;
    this.layoutKey = layoutKey;

    // Gaps, labels and padding scale with the units; with no units, with the
    // items, so the Not placed area is still drawn at a readable size.
    const dims = units.length
      ? units.flatMap((u) => [u.L, u.B, u.H])
      : state.items.flatMap((i) => [i.L, i.B, i.H]);
    const maxDim = Math.max(1, ...dims);
    this.maxDim = maxDim;
    this.gap = maxDim * 0.3;
    let ox = 0;
    this.slots = units.map((u) => {
      const slot = { id: u.id, ox, L: u.L, B: u.B, H: u.H };
      ox += u.L + this.gap;
      return slot;
    });
    this.maxB = Math.max(0, ...units.map((u) => u.B));

    // Units
    const seenUnits = new Set();
    units.forEach((u, i) => {
      const slot = this.slots[i];
      const active = u.id === activeUnitId;
      const key = [u.L, u.B, u.H, u.label, slot.ox, active, lengthUnit, maxDim].join('|');
      let v = this.unitViews.get(u.id);
      if (!v || v.key !== key) {
        if (v) this.disposeGroup(v);
        v = this.buildUnit(u, slot, active, lengthUnit, maxDim);
        v.key = key;
        this.unitViews.set(u.id, v);
      }
      seenUnits.add(u.id);
    });
    for (const [id, v] of this.unitViews) {
      if (!seenUnits.has(id)) { this.disposeGroup(v); this.unitViews.delete(id); }
    }

    // Items: placed ones inside their unit, the rest in the Not placed area.
    // An instance whose unit is not drawn counts as not placed, so it can
    // never become invisible.
    const slotOf = new Map(this.slots.map((s) => [s.id, s]));
    const entries = [];
    const placed = [];
    const staged = [];
    for (const inst of layout.instances) {
      const item = findItem(state, inst.itemId);
      if (!item) continue;
      const box = instanceBox(item, inst);
      const slot = inst.unitId ? slotOf.get(inst.unitId) : undefined;
      const e = { inst, item, box, wx: 0, wy: 0, wz: 0, look: 'ok' };
      if (slot) {
        e.wx = slot.ox + box.x;
        e.wy = box.y;
        e.wz = box.z;
        e.look = status.errors.has(inst.id) ? 'error' : status.warnings.has(inst.id) ? 'warn' : 'ok';
        placed.push(e);
      } else {
        staged.push(e);
      }
      entries.push(e);
    }
    this.layoutArea(state, staged);
    this.syncArea();
    this.bounds = this.sceneBounds();
    this.contentBounds = framingBounds(this.bounds, null, placed);
    this.wholeBounds = framingBounds(this.contentBounds, this.areaView?.label, []);
    const gb = this.bounds || { x0: 0, x1: 1, z0: 0, z1: 1 };
    this.ground.scale.set(gb.x1 - gb.x0 + maxDim * 4, gb.z1 - gb.z0 + maxDim * 4, 1);
    this.ground.position.set((gb.x0 + gb.x1) / 2, -maxDim * 0.002, (gb.z0 + gb.z1) / 2);

    const seen = new Set();
    this.selOutline.visible = false;
    for (const e of entries) {
      const { inst, item, box, look } = e;
      seen.add(inst.id);
      let v = this.instViews.get(inst.id);
      if (!v) {
        const mesh = new THREE.Mesh(BOX_GEO, []);
        const edges = new THREE.LineSegments(EDGE_GEO, new THREE.LineBasicMaterial({ color: '#1f2937' }));
        mesh.add(edges);
        mesh.userData.instanceId = inst.id;
        this.scene.add(mesh);
        v = { mesh, edges, key: '' };
        this.instViews.set(inst.id, v);
      }
      // World position of the box's min corner as drawn: drag offsets are
      // measured from it, so staged items drag exactly like placed ones.
      v.box = box;
      v.wx = e.wx;
      v.wz = e.wz;
      const matKey = [item.color, item.label, box.sx, box.sy, box.sz, look].join('|');
      if (v.key !== matKey) {
        v.mesh.material.forEach((m) => m.dispose());
        v.mesh.material = this.faceMaterials(item, box, look);
        v.edges.material.color.set(look === 'error' ? '#7f1d1d' : look === 'warn' ? '#92400e' : '#1f2937');
        v.key = matKey;
      }
      // Draw a hair smaller than the real size so neighbours stay distinct.
      const k = 0.996;
      v.mesh.scale.set(box.sx * k, box.sy * k, box.sz * k);
      v.mesh.position.set(e.wx + box.sx / 2, e.wy + box.sy / 2, e.wz + box.sz / 2);
      const selected = inst.id === selectedId;
      for (const m of v.mesh.material) m.emissive.set(selected ? '#262626' : '#000000');
      if (selected) {
        const pad = maxDim * 0.006;
        this.selOutline.visible = true;
        this.selOutline.scale.set(box.sx + pad, box.sy + pad, box.sz + pad);
        this.selOutline.position.copy(v.mesh.position);
      }
    }
    for (const [id, v] of this.instViews) {
      if (!seen.has(id)) {
        this.scene.remove(v.mesh);
        v.mesh.material.forEach((m) => m.dispose());
        v.edges.material.dispose();
        this.instViews.delete(id);
      }
    }
    this.pruneTextures();

    // Refit on request, on a new unit layout, or when the scene content
    // outgrew the last framing — but
    // never under a dragged item; a pending refit waits for the drag to end.
    if (!this.dragging() && (this.refitPending || this.grewSinceFramed())) {
      const direction = this.viewSet ? this.camera.position.clone().sub(this.controls.target) : null;
      this.refitPending = false;
      this.setView(this.view, null, direction);
    }
    const sel = entries.find((e) => e.inst.id === selectedId);
    const selectedKey = sel ? JSON.stringify([
      selectedId, sel.box.sx, sel.box.sy, sel.box.sz,
      slotOf.has(sel.inst.unitId) ? [sel.inst.unitId, sel.wx, sel.wy, sel.wz] : null,
    ]) : null;
    const selectedChanged = selectedKey !== this.selectedKey;
    this.selectedKey = selectedKey;
    if (selectedChanged && !this.pointer) this.refitIfOutsideFrame(selectedId);
    this.requestRender();
  }

  /**
   * Position the staged (not placed) entries in the Not placed area and set
   * this.area. The area starts one gap right of the last unit (x = 0 without
   * units). A staged item being dragged over the area follows the cursor
   * instead and is left out of the packing until the drag ends.
   */
  layoutArea(state, staged) {
    if (!state.items.length && !staged.length) { this.area = null; return; }
    const pad = this.maxDim * 0.03;
    const itemSpan = Math.max(0, ...state.items.flatMap((item) => [item.L, item.B, item.H]));
    const depth = Math.max(this.maxB, this.maxDim * 0.4, itemSpan, ...staged.map((e) => e.box.sz));
    const p = this.dragging() ? this.pointer : null;
    const follow = p?.stagePos ? staged.find((e) => e.inst.id === p.hitId) : undefined;
    const packed = staged.filter((e) => e !== follow);
    const { pos, width } = packColumns(packed.map((e) => e.box), depth, pad);
    const x0 = this.slots.length ? this.unitsEnd() + this.gap : 0;
    packed.forEach((e, k) => { e.wx = x0 + pos[k].x; e.wz = pos[k].z; });
    if (follow) { follow.wx = p.stagePos.x; follow.wz = p.stagePos.z; }
    this.area = {
      x0,
      x1: x0 + Math.max(width, depth * 0.5, this.maxDim * 0.25, itemSpan),
      z1: depth,
      margin: pad,
      top: Math.max(0, ...packed.map((e) => e.box.sy)),
      count: staged.length,
    };
  }

  /** Right edge of the last unit (0 without units). */
  unitsEnd() {
    const last = this.slots[this.slots.length - 1];
    return last ? last.ox + last.L : 0;
  }

  syncArea() {
    const a = this.area;
    const key = a ? [a.x0, a.x1, a.z1, a.margin, a.top, a.count, this.maxDim].join('|') : null;
    if ((this.areaView?.key ?? null) === key) return;
    if (this.areaView) this.disposeGroup(this.areaView);
    this.areaView = a ? this.buildArea(a, this.maxDim) : null;
    if (this.areaView) this.areaView.key = key;
  }

  buildArea(a, maxDim) {
    const g = new THREE.Group();
    const m = a.margin;
    const x0 = a.x0 - m;
    const x1 = a.x1 + m;
    const z0 = -m;
    const z1 = a.z1 + m;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(x1 - x0, z1 - z0),
      new THREE.MeshLambertMaterial({ color: AREA_FLOOR }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
    g.add(floor);

    // Dashed outline, so it does not read as another storage unit. A closed
    // Line (not LineLoop) keeps the dashes even on the last side.
    const gy = maxDim * 0.0008;
    const outlineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(x0, gy, z0), new THREE.Vector3(x1, gy, z0), new THREE.Vector3(x1, gy, z1),
      new THREE.Vector3(x0, gy, z1), new THREE.Vector3(x0, gy, z0),
    ]);
    const outline = new THREE.Line(outlineGeo, new THREE.LineDashedMaterial({
      color: AREA_LINE, dashSize: maxDim * 0.03, gapSize: maxDim * 0.02,
    }));
    outline.computeLineDistances();
    g.add(outline);

    const text = a.count ? `Not placed (${a.count})` : 'Not placed — drag items here to take them out';
    const { canvas, aspect } = textCanvas(text, AREA_TEXT);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    const hgt = maxDim * 0.07;
    const labelX = (x0 + x1) / 2;
    const labelY = a.top + hgt * 0.75;
    sprite.scale.set(hgt * aspect, hgt, 1);
    sprite.position.set(labelX, labelY, z1);
    g.add(sprite);

    this.scene.add(g);
    return { group: g, label: { x0: labelX - (hgt * aspect) / 2, x1: labelX + (hgt * aspect) / 2, y1: labelY + hgt / 2 } };
  }

  /** Box around the units and the Not placed area (null when there is neither). */
  sceneBounds() {
    let b = null;
    const add = (x0, x1, y0, y1, z0, z1) => {
      if (!b) { b = { x0, x1, y0, y1, z0, z1 }; return; }
      b.x0 = Math.min(b.x0, x0); b.x1 = Math.max(b.x1, x1);
      b.y0 = Math.min(b.y0, y0); b.y1 = Math.max(b.y1, y1);
      b.z0 = Math.min(b.z0, z0); b.z1 = Math.max(b.z1, z1);
    };
    for (const s of this.slots) add(s.ox, s.ox + s.L, 0, s.H, 0, s.B);
    const a = this.area;
    if (a) add(a.x0 - a.margin, a.x1 + a.margin, 0, a.top, -a.margin, a.z1 + a.margin);
    return b;
  }

  /** Have the units, area or placed items grown past the last whole-scene framing? */
  grewSinceFramed() {
    const b = this.contentBounds;
    const f = this.framed;
    if (!b) return false;
    if (!f) return true;
    return exceedsBounds(b, f, this.maxDim * 1e-6);
  }

  resolveDragPosition(unitId, rawX, rawZ, snappedX, snappedZ, sx, sz) {
    return resolveDraggedPosition(this.slots, this.gap, this.bounds, unitId,
      { x: rawX, z: rawZ }, { x: snappedX, z: snappedZ }, { sx, sz });
  }

  buildUnit(u, slot, active, lengthUnit, maxDim) {
    const g = new THREE.Group();
    g.position.set(slot.ox, 0, 0);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(u.L, u.B),
      new THREE.MeshLambertMaterial({ color: active ? '#dbe6fb' : '#f1f3f6' }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(u.L / 2, 0, u.B / 2);
    g.add(floor);

    // Floor grid
    const step = niceStep(Math.max(u.L, u.B) / 12);
    const pts = [];
    const gy = maxDim * 0.0008;
    for (let x = step; x < u.L - 1e-9; x += step) pts.push(x, gy, 0, x, gy, u.B);
    for (let z = step; z < u.B - 1e-9; z += step) pts.push(0, gy, z, u.L, gy, z);
    if (pts.length) {
      const gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.add(new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({
        color: '#94a3b8', transparent: true, opacity: 0.35,
      })));
    }

    // Faint back and side walls
    const wallMat = new THREE.MeshBasicMaterial({
      color: active ? '#3b82f6' : '#64748b', transparent: true, opacity: 0.06,
      side: THREE.DoubleSide, depthWrite: false,
    });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(u.L, u.H), wallMat);
    back.position.set(u.L / 2, u.H / 2, 0);
    const left = new THREE.Mesh(new THREE.PlaneGeometry(u.B, u.H), wallMat);
    left.rotation.y = Math.PI / 2;
    left.position.set(0, u.H / 2, u.B / 2);
    const right = left.clone();
    right.position.x = u.L;
    g.add(back, left, right);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(u.L, u.H, u.B)),
      new THREE.LineBasicMaterial({ color: active ? '#2563eb' : '#64748b' }),
    );
    edges.position.set(u.L / 2, u.H / 2, u.B / 2);
    g.add(edges);

    // Label floating above the front edge
    const text = `${u.label}  ·  ${fmtN(u.L)} × ${fmtN(u.B)} × ${fmtN(u.H)} ${lengthUnit}`;
    const { canvas, aspect } = textCanvas(text, active ? '#1d4ed8' : '#334155');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    const hgt = maxDim * 0.07;
    sprite.scale.set(hgt * aspect, hgt, 1);
    sprite.position.set(u.L / 2, u.H + hgt * 0.75, u.B);
    g.add(sprite);

    this.scene.add(g);
    return { group: g };
  }

  /** Remove a unit or Not placed area group and free what it owns. */
  disposeGroup(v) {
    this.scene.remove(v.group);
    v.group.traverse((o) => {
      // Sprites share one geometry inside three.js; it is not ours to free.
      if (o.geometry && !o.isSprite) o.geometry.dispose();
      if (o.material) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
  }

  faceMaterials(item, box, look) {
    const bg = look === 'error' ? ERROR_BG : item.color;
    const stripe = look === 'error' ? ERROR_STRIPE : look === 'warn' ? WARN_STRIPE : null;
    const side = (w, h) => new THREE.MeshLambertMaterial({ map: this.faceTexture(item.label, bg, stripe, w, h) });
    const plain = new THREE.MeshLambertMaterial({ color: bg });
    // BoxGeometry face order: +x, -x, +y, -y, +z, -z
    return [
      side(box.sz, box.sy), side(box.sz, box.sy),
      side(box.sx, box.sz), plain,
      side(box.sx, box.sy), side(box.sx, box.sy),
    ];
  }

  faceTexture(label, bg, stripe, w, h) {
    const aspect = w / h;
    const key = [label, bg, stripe, aspect.toFixed(3)].join('|');
    let tex = this.textures.get(key);
    if (tex) return tex;
    const max = 256;
    const cw = aspect >= 1 ? max : Math.max(16, Math.round(max * aspect));
    const ch = aspect >= 1 ? Math.max(16, Math.round(max / aspect)) : max;
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cw, ch);
    if (stripe) {
      ctx.strokeStyle = stripe;
      ctx.lineWidth = 7;
      for (let s = -ch; s < cw + ch; s += 22) {
        ctx.beginPath(); ctx.moveTo(s, ch); ctx.lineTo(s + ch, 0); ctx.stroke();
      }
    }
    let size = Math.min(ch * 0.32, 40);
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    const fit = (cw * 0.9) / Math.max(1, ctx.measureText(label).width);
    if (fit < 1) size = Math.max(9, size * fit);
    if (size >= 9 && ch >= 12) {
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      let text = label;
      while (text.length > 1 && ctx.measureText(text).width > cw * 0.92) text = text.slice(0, -2) + '…';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, size / 6);
      const dark = luminance(bg) > 0.55;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,.75)' : 'rgba(0,0,0,.45)';
      ctx.fillStyle = dark ? '#111827' : '#ffffff';
      ctx.strokeText(text, cw / 2, ch / 2);
      ctx.fillText(text, cw / 2, ch / 2);
    }
    tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.textures.set(key, tex);
    return tex;
  }

  pruneTextures() {
    const used = new Set();
    for (const v of this.instViews.values()) {
      for (const material of v.mesh.material) {
        if (material.map) used.add(material.map);
      }
    }
    for (const [key, texture] of this.textures) {
      if (!used.has(texture)) {
        texture.dispose();
        this.textures.delete(key);
      }
    }
  }

  // ----------------------------------------------------------- camera ----

  /**
   * view: '3d' | 'top' | 'front' | 'side'. With a unitId, frames just that
   * unit; otherwise the whole scene.
   */
  setView(view = this.view, unitId = null, direction = null) {
    this.view = view;
    const slot = unitId ? this.slots.find((s) => s.id === unitId) : null;
    let b = null;
    if (slot) {
      b = { x0: slot.ox, x1: slot.ox + slot.L, y0: 0, y1: slot.H, z0: 0, z1: slot.B };
    } else {
      this.framed = this.wholeBounds && { ...this.wholeBounds };
      b = this.wholeBounds && { ...this.wholeBounds };
    }
    if (!b) b = { x0: 0, x1: 100, y0: 0, y1: 100, z0: 0, z1: 100 };
    this.frame = { ...b };
    const min = new THREE.Vector3(b.x0, b.y0, b.z0);
    const max = new THREE.Vector3(b.x1, b.y1, b.z1);
    const center = min.clone().add(max).multiplyScalar(0.5);
    const radius = Math.max(1e-3, max.clone().sub(min).length() / 2);
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const dist = (radius / Math.sin(Math.min(vfov, hfov) / 2)) * 1.05;
    const dir = direction?.lengthSq() > 1e-12
      ? direction.clone().normalize()
      : new THREE.Vector3(...VIEW_DIRS[view]).normalize();
    this.camera.near = dist / 200;
    this.camera.far = dist * 50;
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.viewSet = true;
    this.requestRender();
  }

  refitIfOutsideFrame(id) {
    const v = this.instViews.get(id);
    const f = this.frame;
    if (!v || !f) return;
    const eps = this.maxDim * 1e-6;
    const outside = v.wx < f.x0 - eps || v.wx + v.box.sx > f.x1 + eps
      || v.wz < f.z0 - eps || v.wz + v.box.sz > f.z1 + eps
      || v.box.y < f.y0 - eps || v.box.y + v.box.sy > f.y1 + eps;
    if (!outside) return;
    const direction = this.camera.position.clone().sub(this.controls.target);
    this.setView(this.view, null, direction);
  }

  // ---------------------------------------------------------- pointer ----

  ndc(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  pick(e) {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const meshes = [...this.instViews.values()].map((v) => v.mesh);
    return this.raycaster.intersectObjects(meshes, false)[0] || null;
  }

  onPointerDown(e) {
    if (this.pointer || !e.isPrimary) return;
    const hit = e.button === 0 ? this.pick(e) : null;
    this.pointer = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, hitId: null, stagePos: null };
    if (!hit) return; // empty space: OrbitControls rotates/pans
    const id = hit.object.userData.instanceId;
    const v = this.instViews.get(id);
    this.controls.enabled = false;
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    this.h.onHover(null);
    this.h.onSelect(id);
    // Drag on a horizontal plane at the height where the item was grabbed,
    // keeping the grab point's offset from the box's drawn min corner.
    this.pointer.hitId = id;
    this.pointer.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);
    this.pointer.offX = v.wx - hit.point.x;
    this.pointer.offZ = v.wz - hit.point.z;
  }

  onPointerMove(e) {
    const p = this.pointer;
    if (!p) {
      if (e.buttons === 0) {
        const hit = this.pick(e);
        this.h.onHover(hit ? hit.object.userData.instanceId : null, e.clientX, e.clientY);
      }
      return;
    }
    if (e.pointerId !== p.id) return;
    if (!p.moved && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < DRAG_THRESHOLD_PX) return;
    if (!p.moved) {
      p.moved = true;
      if (p.hitId) this.h.onDragStart(p.hitId);
    }
    if (!p.hitId) return;
    p.clientX = e.clientX;
    p.clientY = e.clientY;
    this.moveDrag(e.clientX, e.clientY);
  }

  moveDrag(clientX, clientY) {
    const p = this.pointer;
    if (!p?.hitId) return false;
    const v = this.instViews.get(p.hitId);
    if (!v) return false;
    this.raycaster.setFromCamera(this.ndc({ clientX, clientY }), this.camera);
    const hitPoint = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(p.plane, hitPoint)) return false;
    // Nothing may leave the framed scene when grazing-angle rays produce very
    // distant intersections.
    const { sx, sz } = v.box;
    const b = this.bounds;
    if (!b) return false;
    const minX = clamp(hitPoint.x + p.offX, b.x0, b.x1 - sx);
    const minZ = clamp(hitPoint.z + p.offZ, b.z0, b.z1 - sz);
    const slot = this.slotAt(minX + sx / 2);
    if (slot) {
      p.stagePos = null;
      this.h.onDragMove(p.hitId, slot.id, minX - slot.ox, minZ);
    } else {
      // Over the Not placed area: set the follow position before the handler
      // runs, because main.js redraws (sync) from inside it.
      p.stagePos = { x: minX, z: minZ };
      this.h.onDragMove(p.hitId, null, 0, 0);
    }
    return true;
  }

  replayDrag() {
    const p = this.pointer;
    if (!p?.moved || p.clientX == null || p.clientY == null) return false;
    return this.moveDrag(p.clientX, p.clientY);
  }

  cancelPointer() {
    const p = this.pointer;
    this.pointer = null;
    this.controls.enabled = true;
    if (p?.hitId) {
      try { this.renderer.domElement.releasePointerCapture(p.id); } catch { /* not captured */ }
    }
  }

  onPointerUp(e, cancelled = false) {
    const p = this.pointer;
    if (!p || e.pointerId !== p.id) return;
    this.cancelPointer();
    if (p.hitId) {
      if (p.moved) {
        this.h.onDragEnd(p.hitId);
        this.refitIfOutsideFrame(p.hitId);
      }
    } else if (!p.moved && !cancelled && e.button === 0) {
      this.h.onSelect(null);
    }
  }

  /**
   * The unit whose slot (including half the gap either side) contains world
   * x; null past the last unit's slot, which is the Not placed area.
   */
  slotAt(wx) {
    return slotAt(this.slots, this.gap, wx);
  }
}

/**
 * Pack footprints ({ sx, sz }) in columns: down along z from 0 until the next
 * one would pass `depth`, then a new column to the right, `pad` apart. A
 * column's first footprint always goes in, even if deeper than `depth`.
 * Returns min-corner positions relative to the area's back-left corner and the
 * total width used.
 */
function packColumns(sizes, depth, pad) {
  const pos = [];
  let colX = 0;
  let colW = 0;
  let z = 0;
  for (const { sx, sz } of sizes) {
    if (z > 0 && z + sz > depth + 1e-9) {
      colX += colW + pad;
      colW = 0;
      z = 0;
    }
    pos.push({ x: colX, z });
    z += sz + pad;
    colW = Math.max(colW, sx);
  }
  return { pos, width: sizes.length ? colX + colW : 0 };
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

function fmtN(n) { return String(Math.round(n * 100) / 100); }

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function textCanvas(text, color) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '600 44px system-ui, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 40;
  c.width = w; c.height = 64;
  ctx.font = font;
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  roundRect(ctx, 0, 0, w, 64, 14);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 34);
  return { canvas: c, aspect: w / 64 };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
