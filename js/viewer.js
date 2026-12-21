// 3D view: draws the storage units and the placed items, and turns pointer
// input into select / drag / hover callbacks. It owns no plan state — main.js
// calls sync() with the current state after every change.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { instanceBox, findItem } from './model.js';

const BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
const EDGE_GEO = new THREE.EdgesGeometry(BOX_GEO);
const ERROR_BG = '#ef4444';
const ERROR_STRIPE = '#b91c1c';
const WARN_STRIPE = '#f59e0b';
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
   *   onDragMove(instanceId, unitId, x, z), onDragEnd(instanceId),
   *   onHover(instanceId | null, clientX, clientY),
   * }
   */
  constructor(container, handlers) {
    this.container = container;
    this.h = handlers;
    this.unitViews = new Map();
    this.instViews = new Map();
    this.layout = [];
    this.gap = 0;
    this.textures = new Map();
    this.view = '3d';
    this.layoutKey = null;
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

  // ------------------------------------------------------------- sync ----

  sync(state, status, selectedId, activeUnitId, forceRefit = false) {
    this.state = state;
    const layoutKey = JSON.stringify(state.units.map((u) => [u.id, u.L, u.B, u.H]));
    const layoutChanged = layoutKey !== this.layoutKey;
    const refit = forceRefit || layoutChanged;
    const direction = refit && this.layoutKey !== null
      ? this.camera.position.clone().sub(this.controls.target)
      : null;
    this.layoutKey = layoutKey;
    const maxDim = Math.max(1, ...state.units.flatMap((u) => [u.L, u.B, u.H]));
    this.maxDim = maxDim;
    this.gap = maxDim * 0.3;
    let ox = 0;
    this.layout = state.units.map((u) => {
      const lay = { id: u.id, ox, L: u.L, B: u.B, H: u.H };
      ox += u.L + this.gap;
      return lay;
    });
    const totalX = Math.max(ox - this.gap, 1);
    const maxB = Math.max(1, ...state.units.map((u) => u.B));
    this.ground.scale.set(totalX + maxDim * 4, maxB + maxDim * 4, 1);
    this.ground.position.set(totalX / 2, -maxDim * 0.002, maxB / 2);

    // Units
    const seenUnits = new Set();
    for (const lay of this.layout) {
      const u = state.units.find((x) => x.id === lay.id);
      const active = u.id === activeUnitId;
      const key = [u.L, u.B, u.H, u.label, lay.ox, active, state.settings.lengthUnit, maxDim].join('|');
      let v = this.unitViews.get(u.id);
      if (!v || v.key !== key) {
        if (v) this.disposeUnit(v);
        v = this.buildUnit(u, lay, active, state.settings.lengthUnit, maxDim);
        v.key = key;
        this.unitViews.set(u.id, v);
      }
      seenUnits.add(u.id);
    }
    for (const [id, v] of this.unitViews) {
      if (!seenUnits.has(id)) { this.disposeUnit(v); this.unitViews.delete(id); }
    }

    // Items
    const seen = new Set();
    this.selOutline.visible = false;
    for (const inst of state.instances) {
      const lay = this.layout.find((l) => l.id === inst.unitId);
      const item = lay && findItem(state, inst.itemId);
      if (!item) continue;
      seen.add(inst.id);
      const box = instanceBox(item, inst);
      const look = status.errors.has(inst.id) ? 'error' : status.warnings.has(inst.id) ? 'warn' : 'ok';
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
      v.box = box;
      v.ox = lay.ox;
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
      v.mesh.position.set(lay.ox + box.x + box.sx / 2, box.y + box.sy / 2, box.z + box.sz / 2);
      const selected = inst.id === selectedId;
      for (const m of v.mesh.material) m.emissive.set(selected ? '#262626' : '#000000');
      if (selected) {
        const pad = this.maxDim * 0.006;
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

    if (refit) this.setView(this.view, null, direction);
    this.requestRender();
  }

  buildUnit(u, lay, active, lengthUnit, maxDim) {
    const g = new THREE.Group();
    g.position.set(lay.ox, 0, 0);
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

  disposeUnit(v) {
    this.scene.remove(v.group);
    v.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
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

  /** view: '3d' | 'top' | 'front' | 'side'; unitId limits the framing to one unit. */
  setView(view = this.view, unitId = null, direction = null) {
    this.view = view;
    const lays = unitId ? this.layout.filter((l) => l.id === unitId) : this.layout;
    const min = new THREE.Vector3(Infinity, 0, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const l of lays) {
      min.x = Math.min(min.x, l.ox); max.x = Math.max(max.x, l.ox + l.L);
      min.z = Math.min(min.z, 0); max.z = Math.max(max.z, l.B);
      max.y = Math.max(max.y, l.H);
    }
    if (!lays.length) { min.set(0, 0, 0); max.set(100, 100, 100); }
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
    this.requestRender();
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
    this.pointer = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, hitId: null };
    if (!hit) return; // empty space: OrbitControls rotates/pans
    const id = hit.object.userData.instanceId;
    const v = this.instViews.get(id);
    this.controls.enabled = false;
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    this.h.onHover(null);
    this.h.onSelect(id);
    // Drag on a horizontal plane at the height where the item was grabbed.
    this.pointer.hitId = id;
    this.pointer.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);
    this.pointer.offX = v.ox + v.box.x - hit.point.x;
    this.pointer.offZ = v.box.z - hit.point.z;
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
    const v = this.instViews.get(p.hitId);
    if (!v) return;
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const hitPoint = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(p.plane, hitPoint)) return;
    // Keep grazing-angle rays from flinging the item to infinity.
    const last = this.layout[this.layout.length - 1];
    const span = this.maxDim * 2;
    hitPoint.x = clamp(hitPoint.x, -span, (last ? last.ox + last.L : 0) + span);
    hitPoint.z = clamp(hitPoint.z, -span, Math.max(...this.layout.map((l) => l.B), 0) + span);
    const minX = hitPoint.x + p.offX;
    const minZ = hitPoint.z + p.offZ;
    const lay = this.unitAt(minX + v.box.sx / 2);
    if (!lay) return;
    this.h.onDragMove(p.hitId, lay.id, minX - lay.ox, minZ);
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
      if (p.moved) this.h.onDragEnd(p.hitId);
    } else if (!p.moved && !cancelled && e.button === 0) {
      this.h.onSelect(null);
    }
  }

  /** The unit whose slot (including half the gap either side) contains world x. */
  unitAt(wx) {
    const n = this.layout.length;
    for (let i = 0; i < n; i++) {
      const l = this.layout[i];
      const lo = i === 0 ? -Infinity : l.ox - this.gap / 2;
      const hi = i === n - 1 ? Infinity : l.ox + l.L + this.gap / 2;
      if (wx >= lo && wx < hi) return l;
    }
    return null;
  }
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
