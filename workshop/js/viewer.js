import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { bakePrintGroup, printMatrixOf } from "./print-export.js";
import { bakeToRoot, cutGeometry, planeFromRecord, replayCuts, roundPlane } from "./mesh-cut.js";
import { hitProxy, syncProxy } from "./hit-proxy.js";

const UP = new THREE.Vector3(0, 1, 0);
const CLAY = new THREE.MeshStandardMaterial({ color: 0xe9dfcf, roughness: 0.82, metalness: 0 });
const WIRE = new THREE.MeshBasicMaterial({ color: 0xb7a6ff, wireframe: true, transparent: true, opacity: 0.5 });
// 切口线：不做深度测试，透过模型显示（被挡住的切口也看得见）；橙色，和拆件分色都能分开
const CUT_LINE = new THREE.LineBasicMaterial({ color: 0xff7a3d, depthTest: false, transparent: true, opacity: 0.95 });

// 部件分色：按黄金角取色相，相邻编号差别够大。
export function partColor(index) {
  const h = (index * 137.508) % 360;
  return new THREE.Color().setHSL(h / 360, 0.58, 0.6);
}

export async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + " 返回 " + r.status);
  return r.json();
}

export async function loadTaskIndex(url) {
  const index = await fetchJSON(url || "../tasks/index.json");
  if (!index || !Array.isArray(index.tasks) || !index.tasks.length) throw new Error("任务索引为空");
  return index;
}

function meshList(root) {
  const list = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (o.isMesh) list.push(o);
  });
  return list;
}

// 部件对象：网格本身，或它所属的节点组（多 primitive 时 GLTFLoader 会建 Group）。
function partObjectOf(mesh, root) {
  let o = mesh;
  while (o.parent && o.parent !== root) o = o.parent;
  return o;
}

// 把清单里的部件条目挂到场景里的网格上：先按节点名匹配，匹配不到再按顺序。
function linkParts(root, items) {
  const byNode = new Map(items.map((it) => [it.node, it]));
  const meshes = meshList(root);
  const used = new Set();
  const parts = [];
  meshes.forEach((m, i) => {
    let node = null;
    for (let o = m; o && o !== root; o = o.parent) {
      if (byNode.has(o.name)) {
        node = o.name;
        break;
      }
    }
    const item = node ? byNode.get(node) : items[i];
    if (!item || used.has(item.id)) return;
    used.add(item.id);
    m.userData.partId = item.id;
    const obj = partObjectOf(m, root);
    const box = new THREE.Box3().setFromObject(m);
    parts.push({
      id: item.id,
      item,
      obj,
      mesh: m,
      home: obj.position.clone(),
      center: box.getCenter(new THREE.Vector3()),
      radius: box.getBoundingSphere(new THREE.Sphere()).radius,
      selected: false,
      orig: m.material,
      color: new THREE.MeshStandardMaterial({ color: partColor(item.index), roughness: 0.62, metalness: 0.04 }),
      selCache: {},
    });
  });
  return parts;
}

export function buildContent(scene, items) {
  const meshes = meshList(scene);
  const box = new THREE.Box3().setFromObject(scene);
  return {
    root: scene,
    meshes,
    parts: items && items.length ? linkParts(scene, items) : [],
    box,
    size: box.getSize(new THREE.Vector3()),
    center: box.getCenter(new THREE.Vector3()),
  };
}

// 按任务清单加载：原始模型 + 真实拆件部件（如果有）。路径相对清单文件解析。
export async function loadTask(manifest, manifestUrl) {
  const base = manifestUrl || window.location.href;
  const url = (f) => new URL(f, base).href;
  const [modelGltf, partsGltf] = await Promise.all([
    new GLTFLoader().loadAsync(url(manifest.model.file)),
    manifest.parts && manifest.parts.file ? new GLTFLoader().loadAsync(url(manifest.parts.file)) : Promise.resolve(null),
  ]);
  const model = buildContent(modelGltf.scene, null);
  const parts = partsGltf ? buildContent(partsGltf.scene, manifest.parts.items) : null;
  const frontDir = manifest.model.frontAxis === "x" ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  return {
    id: manifest.id,
    manifest,
    manifestUrl: base,
    model,
    parts,
    frontDir,
    mmPerUnit: manifest.scale.mmPerUnit,
  };
}

// 逐网格统计：三角形、唯一顶点、开放边、非流形边。位置按 1e-4 焊接后数边。
export function meshStats(geo) {
  const pos = geo.attributes.position;
  const idx = geo.index ? geo.index.array : null;
  const ids = new Int32Array(pos.count);
  const map = new Map();
  for (let i = 0; i < pos.count; i++) {
    const k = Math.round(pos.getX(i) * 1e4) + "," + Math.round(pos.getY(i) * 1e4) + "," + Math.round(pos.getZ(i) * 1e4);
    let id = map.get(k);
    if (id === undefined) {
      id = map.size;
      map.set(k, id);
    }
    ids[i] = id;
  }
  const edges = new Map();
  const add = (a, b) => {
    if (a === b) return;
    const k = a < b ? a + "_" + b : b + "_" + a;
    edges.set(k, (edges.get(k) || 0) + 1);
  };
  const triCount = idx ? idx.length / 3 : pos.count / 3;
  for (let i = 0; i < triCount; i++) {
    const a = ids[idx ? idx[i * 3] : i * 3];
    const b = ids[idx ? idx[i * 3 + 1] : i * 3 + 1];
    const c = ids[idx ? idx[i * 3 + 2] : i * 3 + 2];
    add(a, b);
    add(b, c);
    add(c, a);
  }
  let boundary = 0;
  let nonManifold = 0;
  edges.forEach((n) => {
    if (n === 1) boundary++;
    else if (n > 2) nonManifold++;
  });
  return {
    triangles: triCount,
    vertices: map.size,
    boundaryEdges: boundary,
    nonManifoldEdges: nonManifold,
    closed: boundary === 0 && nonManifold === 0,
  };
}

export function statsOf(meshes) {
  const out = { triangles: 0, vertices: 0, boundaryEdges: 0, nonManifoldEdges: 0 };
  for (const m of meshes) {
    const s = meshStats(m.geometry);
    out.triangles += s.triangles;
    out.vertices += s.vertices;
    out.boundaryEdges += s.boundaryEdges;
    out.nonManifoldEdges += s.nonManifoldEdges;
  }
  out.closed = out.boundaryEdges === 0 && out.nonManifoldEdges === 0;
  return out;
}

function addLights(scene, front, right) {
  // 半球光的地面色不能太黑：褶皱和朝下的面只吃地面色，太黑会让浅色模型显得发脏、发灰
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a86a8, 1.6));
  const key = new THREE.DirectionalLight(0xfff3e8, 1.9);
  key.position.copy(front).multiplyScalar(2.4).addScaledVector(right, 1.3).addScaledVector(UP, 2.8);
  scene.add(key);
  // 正面左侧的补光：和主光对称，把背光面的暗部托起来
  const fill = new THREE.DirectionalLight(0xe6e0ff, 0.9);
  fill.position.copy(front).multiplyScalar(1.4).addScaledVector(right, -2.4).addScaledVector(UP, 1.2);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0x9d7bff, 0.6);
  rim.position.copy(front).multiplyScalar(-2.8).addScaledVector(right, 0.4).addScaledVector(UP, 1.8);
  scene.add(rim);
  // 两盏侧后方的轮廓光：把边缘勾出来，浅色模型的高光更干净
  const rimL = new THREE.DirectionalLight(0xbfe0ff, 1.2);
  rimL.position.copy(front).multiplyScalar(-2.2).addScaledVector(right, -2.2).addScaledVector(UP, 1.6);
  scene.add(rimL);
  const rimR = new THREE.DirectionalLight(0xcdb8ff, 1.0);
  rimR.position.copy(front).multiplyScalar(-2.2).addScaledVector(right, 2.2).addScaledVector(UP, 1.4);
  scene.add(rimR);
}

function glowTexture(inner, outer, mid) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, inner);
  if (mid) {
    // 提前收尾，让光晕在到达画布边缘之前就淡出，避免被画布边界切出硬边
    grad.addColorStop(mid.at, mid.color);
    grad.addColorStop(mid.end, outer);
  }
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function makeBaseMesh(style) {
  const material =
    style === "purple"
      ? new THREE.MeshStandardMaterial({ color: 0x8f6bff, roughness: 0.45, metalness: 0.05, emissive: 0x3b1d9e, emissiveIntensity: 0.45 })
      : new THREE.MeshStandardMaterial({ color: 0xe9dfcf, roughness: 0.8, metalness: 0 });
  return new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 72), material);
}

// 用同一套灯光把物体渲染成一张小图，供卡片和缩略图使用。
export function partsExplodeSnapshot(content, items, front, size = 512) {
  if (!content?.root || !items?.length) return "";
  const root = content.root.clone(true);
  const linked = linkParts(root, items);
  const center = content.box.getCenter(new THREE.Vector3());
  for (const part of linked) {
    const dir = part.center.clone().sub(center);
    part.obj.position.copy(part.home).addScaledVector(dir, 0.51);
    part.mesh.material = new THREE.MeshStandardMaterial({ color: partColor(part.item.index), roughness: 0.62, metalness: 0.04 });
  }
  root.updateMatrixWorld(true);
  return snapshot(root, { mode: "color", size, front, fit: 1.85, webp: true });
}

export function snapshot(object, opts) {
  const mode = opts.mode || "color";
  const size = opts.size || 256;
  const front = opts.front || new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3().crossVectors(UP, front);
  const dir = new THREE.Vector3()
    .copy(front)
    .addScaledVector(right, opts.right === undefined ? 0.5 : opts.right)
    .addScaledVector(UP, opts.up === undefined ? 0.28 : opts.up)
    .normalize();
  const fit = opts.fit || 1.2;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);

  const scene = new THREE.Scene();
  addLights(scene, front, right);
  const obj = object.clone(true);
  if (mode !== "color") {
    const m = mode === "wire" ? WIRE : CLAY;
    obj.traverse((o) => {
      if (o.isMesh) o.material = m;
    });
  }
  scene.add(obj);
  obj.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(obj);
  const center = box.getCenter(new THREE.Vector3());
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const camera = new THREE.PerspectiveCamera(28, 1, 0.01, 100);
  const dist = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(14))) * fit;
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.lookAt(center);

  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL(opts.webp ? "image/webp" : "image/png", 0.94);
  renderer.dispose();
  renderer.forceContextLoss();
  return url;
}

export class TaskViewer {
  constructor(opts) {
    const container = opts.container;
    this.container = container;
    this.task = opts.task;
    this.content = opts.content;
    this.view = opts.view;
    this.onChange = opts.onChange || function () {};
    this.onPick = opts.onPick || null;
    this.axes = opts.axes || null;
    this.pedestal = !!opts.pedestal;
    this.fitMargin = opts.fitMargin || (this.pedestal ? 1.95 : 1.65);
    this.mmPerUnit = opts.task.mmPerUnit;
    this.frontDir = opts.task.frontDir.clone();
    this.widthAxis = Math.abs(this.frontDir.x) > 0.5 ? "z" : "x";
    this.depthAxis = this.widthAxis === "x" ? "z" : "x";
    this.colorMode = "original";
    this.editHighlight = false;
    this.explode = 0;
    this.focused = false;
    // 手动平面切割状态
    this.cutMode = false;
    this.cutObj = null;
    this.cutTc = null;
    this.cutPreview = null;
    this.cutHidden = null;
    this.cutTarget = null;
    this.cutOpts = { cap: true, gap: false };
    this.cutDirty = false;
    this.cutForce = false;
    this.cutLast = 0;
    this.cutSpan = 1;
    this.onCutPreview = null;
    this.visibleMap = null;
    // 切口线叠加：按节点名挂在部件网格下面，部件爆炸、隐藏时线跟着走
    this.cutLineData = null;
    this.cutLines = [];
    this.cutLinesOn = false;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.02, 60);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.className = "gl";
    container.appendChild(this.renderer.domElement);
    addLights(this.scene, this.frontDir, new THREE.Vector3().crossVectors(UP, this.frontDir));

    this.stage = new THREE.Group();
    this.holder = new THREE.Group();
    this.inner = new THREE.Group();
    this.root = this.content.root.clone(true);
    this.meshes = meshList(this.root);
    this.meshes.forEach((m) => {
      m.userData.orig = m.material;
    });
    this.parts = this.content.parts.length ? linkParts(this.root, this.content.parts.map((p) => p.item)) : [];
    // 原始拆件快照：切割记录重放时从它重建，原始几何永远不被改动。
    this.origParts = this.parts.slice();
    // 部件对象 → 原始装配位置。导出时用它代替当前（含爆炸偏移）的位置。
    this.homeByObj = new Map(this.parts.map((p) => [p.obj, p.home]));
    this.explodeCenter = this.content.center.clone();
    this.inner.add(this.root);
    this.inner.position.y = -this.content.box.min.y;
    this.holder.add(this.inner);
    this.stage.add(this.holder);
    this.scene.add(this.stage);

    if (opts.grid) {
      const grid = new THREE.GridHelper(6, 30, 0x4f4a9a, 0x2b2858);
      grid.material.transparent = true;
      grid.material.opacity = 0.6;
      this.scene.add(grid);
    }
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: glowTexture("rgba(0,0,0,0.55)", "rgba(0,0,0,0)"), transparent: true, depthWrite: false })
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.scene.add(this.shadow);
    if (this.pedestal) {
      this.halo = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({
          map: glowTexture("rgba(139,92,246,0.8)", "rgba(139,92,246,0)", { at: 0.45, end: 0.8, color: "rgba(139,92,246,0.22)" }),
          transparent: true,
          depthWrite: false,
        })
      );
      this.halo.rotation.x = -Math.PI / 2;
      this.scene.add(this.halo);
    }

    this.base = makeBaseMesh(this.pedestal ? "purple" : "cream");
    this.scene.add(this.base);
    this.baseOn = this.pedestal;
    this.baseVisible = true;
    this.baseMm = this.pedestal ? 13 : 4;

    if (opts.dims) {
      this.dimsLayer = opts.dims;
      this.boxLines = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
        new THREE.LineBasicMaterial({ color: 0x8f86ff, transparent: true, opacity: 0.6 })
      );
      this.boxLines.matrixAutoUpdate = false;
      this.scene.add(this.boxLines);
      this.dimEls = {};
      for (const k of ["x", "y", "z"]) {
        const el = document.createElement("div");
        el.className = "dim-label";
        opts.dims.appendChild(el);
        this.dimEls[k] = el;
      }
    }

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.3;
    this.controls.maxDistance = 14;
    this.controls.maxPolarAngle = Math.PI / 2 + 0.08;
    this.controls.autoRotateSpeed = 1.4;
    this.autoRotate = !!opts.autoRotate;

    this.tc = null;
    this.tool = "select";
    this.nav = "select";
    this.anim = null;
    this.active = false;
    this.raf = 0;
    this.axesKey = "";
    this.lastFrame = null;

    if (opts.pickable) {
      let down = null;
      const el = this.renderer.domElement;
      el.addEventListener("pointerdown", (e) => {
        down = { x: e.clientX, y: e.clientY, t: performance.now() };
      });
      el.addEventListener("pointerup", (e) => {
        if (!down) return;
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        const dt = performance.now() - down.t;
        down = null;
        if (moved > 4 || dt > 450) return;
        if (this.tc && this.tc.dragging) return;
        if (this.cutTc && this.cutTc.dragging) return;
        // 切割模式下画布点击只用来摆平面，不改选择
        if (this.cutMode) return;
        const hit = this.raycast(e);
        if (this.onPick) this.onPick(hit ? hit.object.userData.partId || null : null, { shift: !!e.shiftKey });
      });
    }

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.applyMaterials();
    this.updateBase();
    this.updateBox();
    this.resize();
    this.resetView(false);
  }

  setActive(on) {
    this.active = on;
    if (on) {
      this.resize();
      if (!this.raf) this.raf = requestAnimationFrame((t) => this.tick(t));
    } else if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    // 容器尺寸真的变了才重新取景：模型始终完整落在画布里，不会因为窗口变化被裁切。
    // 尺寸没变（例如只是切到这一屏）时不动镜头，手动旋转和缩放保持原样。
    const changed = this.viewW !== undefined && (w !== this.viewW || h !== this.viewH);
    this.viewW = w;
    this.viewH = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (changed && !this.anim && !this.focused) this.resetView(false);
  }

  tick(now) {
    if (!this.active) {
      this.raf = 0;
      return;
    }
    this.raf = requestAnimationFrame((t) => this.tick(t));
    if (this.anim) {
      const a = this.anim;
      const k = Math.min(1, Math.max(0, (now - a.t0) / a.ms));
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(a.c0, a.c1, e);
      this.controls.target.lerpVectors(a.t0v, a.t1, e);
      if (k >= 1) {
        this.anim = null;
        this.controls.enabled = true;
      }
    }
    this.controls.autoRotate = this.autoRotate && !this.anim && !this.focused;
    this.controls.update();
    if (this.cutMode && this.cutDirty) this.refreshCutPreview();
    this.renderer.render(this.scene, this.camera);
    this.updateOverlays();
  }

  // 换掉视口里的内容（例如打印准备在补齐结果、原始拆件和整体模型之间切换）。
  // 新内容来自另一份内容对象：原内容的几何和材质都不被改动。
  setContent(content) {
    if (!content || content === this.content) return;
    this.inner.remove(this.root);
    this.content = content;
    this.root = content.root.clone(true);
    this.meshes = meshList(this.root);
    this.meshes.forEach((m) => {
      m.userData.orig = m.material;
    });
    this.parts = content.parts.length ? linkParts(this.root, content.parts.map((p) => p.item)) : [];
    this.origParts = this.parts.slice();
    this.homeByObj = new Map(this.parts.map((p) => [p.obj, p.home]));
    this.explodeCenter = content.center.clone();
    this.inner.position.y = -content.box.min.y;
    this.inner.add(this.root);
    this.visibleMap = null;
    this.explode = 0;
    this.lastFrame = null;
    this.applyMaterials();
    this.updateBase();
    this.updateBox();
    this.resetView(false);
    // 新内容里的部件换了对象：切口线按节点名重新挂一遍
    this.buildCutLines();
  }

  // ---------- 切口线叠加 ----------
  // list: [{ node, positions }]，positions 是装配坐标（root 空间），每条边 6 个数。
  // 线不画在内容对象上，只画在这个视口自己的副本上；原内容的几何和材质都不被改动。
  setCutLines(list) {
    this.cutLineData = Array.isArray(list) ? list : null;
    this.buildCutLines();
  }

  setCutLinesVisible(on) {
    this.cutLinesOn = !!on;
    for (const l of this.cutLines) l.visible = this.cutLinesOn;
  }

  buildCutLines() {
    this.clearCutLines();
    if (!this.cutLineData) return;
    const v = new THREE.Vector3();
    for (const d of this.cutLineData) {
      const p = this.parts.find((x) => x.item && x.item.node === d.node);
      if (!p || !d.positions || d.positions.length < 6) continue;
      // 装配坐标 → 这个网格自己的坐标：之后线跟着网格走（爆炸偏移、隐藏都对得上）
      const inv = this.assemblyMatrix(p.mesh).invert();
      const arr = new Float32Array(d.positions.length);
      for (let i = 0; i < d.positions.length; i += 3) {
        v.set(d.positions[i], d.positions[i + 1], d.positions[i + 2]).applyMatrix4(inv);
        arr[i] = v.x;
        arr[i + 1] = v.y;
        arr[i + 2] = v.z;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
      const line = new THREE.LineSegments(geo, CUT_LINE);
      line.renderOrder = 10;
      line.visible = this.cutLinesOn;
      line.userData.cutLine = true;
      p.mesh.add(line);
      this.cutLines.push(line);
    }
  }

  clearCutLines() {
    for (const l of this.cutLines) {
      if (l.parent) l.parent.remove(l);
      l.geometry.dispose();
    }
    this.cutLines = [];
  }

  // ---------- 可见性与测量 ----------
  isVisible(obj) {
    for (let o = obj; o; o = o.parent) {
      if (!o.visible) return false;
    }
    return true;
  }

  // neutral 为 true 时按打印姿态取角点（不含爆炸偏移），用于导出和底座尺寸。
  cornersOf(mesh, neutral) {
    const g = mesh.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox;
    let M;
    if (neutral) {
      M = printMatrixOf(mesh, (o) => this.homeByObj.get(o) || null);
    } else {
      mesh.updateWorldMatrix(true, false);
      M = mesh.matrixWorld;
    }
    const pts = [];
    for (let i = 0; i < 8; i++) {
      pts.push(
        new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(M)
      );
    }
    return pts;
  }

  visiblePoints(neutral) {
    const pts = [];
    for (const m of this.meshes) {
      if (this.isVisible(m)) pts.push(...this.cornersOf(m, neutral));
    }
    return pts;
  }

  axesOf() {
    const q = this.holder.getWorldQuaternion(new THREE.Quaternion());
    const front = this.frontDir.clone().applyQuaternion(q);
    const up = UP.clone().applyQuaternion(q);
    const right = new THREE.Vector3().crossVectors(up, front);
    return { front, up, right };
  }

  // 把一组世界坐标点投影到模型的右/前/上三轴上，得到中心和三个半宽。
  measure(pts, ax) {
    const center = new THREE.Vector3();
    const half = { hw: 0, hd: 0, hh: 0 };
    const pairs = [
      [ax.right, "hw"],
      [ax.front, "hd"],
      [ax.up, "hh"],
    ];
    for (const [axis, key] of pairs) {
      let mn = Infinity;
      let mx = -Infinity;
      for (const p of pts) {
        const d = p.dot(axis);
        if (d < mn) mn = d;
        if (d > mx) mx = d;
      }
      center.addScaledVector(axis, (mn + mx) / 2);
      half[key] = (mx - mn) / 2;
    }
    return { center, ...half };
  }

  // 当前可见内容的范围（跟随旋转、缩放、隐藏和爆炸间距）。
  // neutral 为 true 时按打印姿态计算（不含爆炸偏移），不写入显示用的缓存。
  frame(neutral) {
    const ax = this.axesOf();
    const pts = this.visiblePoints(neutral);
    if (!pts.length) {
      if (!neutral && this.lastFrame) return this.lastFrame;
      return { center: new THREE.Vector3(), ...ax, hw: 0.001, hd: 0.001, hh: 0.001 };
    }
    const f = { ...this.measure(pts, ax), ...ax };
    if (!neutral) this.lastFrame = f;
    return f;
  }

  sizeMm() {
    const f = this.frame();
    return { x: 2 * f.hw * this.mmPerUnit, y: 2 * f.hd * this.mmPerUnit, z: 2 * f.hh * this.mmPerUnit };
  }

  partSizeMm(id) {
    const p = this.parts.find((x) => x.id === id);
    if (!p) return null;
    const m = this.measure(this.cornersOf(p.mesh), this.axesOf());
    return { x: 2 * m.hw * this.mmPerUnit, y: 2 * m.hd * this.mmPerUnit, z: 2 * m.hh * this.mmPerUnit };
  }

  setSizeMm(axis, value, lock) {
    const cur = this.sizeMm();
    if (!(cur[axis] > 0) || !(value > 0)) return;
    const ratio = value / cur[axis];
    const f = new THREE.Vector3(1, 1, 1);
    if (lock || axis === "x") f[this.widthAxis] = ratio;
    if (lock || axis === "y") f[this.depthAxis] = ratio;
    if (lock || axis === "z") f.y = ratio;
    this.holder.scale.multiply(f);
    this.afterChange();
  }

  afterChange() {
    this.updateBase();
    this.updateBox();
    this.onChange();
  }

  updateBase() {
    const f = this.frame();
    const fp = Math.max(f.hw * 2, f.hd * 2);
    const h = this.baseMm / this.mmPerUnit;
    const r = fp * (this.pedestal ? 0.62 : 0.56);
    const on = this.baseOn && this.baseVisible;
    this.base.visible = on;
    this.base.scale.set(r, h, r);
    this.base.position.set(f.center.x, h / 2, f.center.z);
    this.stage.position.y = on ? h : 0;
    this.shadow.position.set(f.center.x, 0.003, f.center.z);
    this.shadow.scale.set(fp * 1.9, fp * 1.9, 1);
    if (this.halo) {
      this.halo.position.set(f.center.x, 0.001, f.center.z);
      this.halo.scale.set(r * 3.6, r * 3.6, 1);
    }
  }

  updateBox() {
    if (!this.boxLines) return;
    const f = this.frame();
    const m = new THREE.Matrix4().makeBasis(
      f.right.clone().multiplyScalar(Math.max(2 * f.hw, 1e-4)),
      f.up.clone().multiplyScalar(Math.max(2 * f.hh, 1e-4)),
      f.front.clone().multiplyScalar(Math.max(2 * f.hd, 1e-4))
    );
    this.boxLines.matrix.copy(m).setPosition(f.center);
    this.boxLines.matrixWorldNeedsUpdate = true;
    this.dimEls.x.textContent = Math.round(2 * f.hw * this.mmPerUnit) + " mm";
    this.dimEls.y.textContent = Math.round(2 * f.hd * this.mmPerUnit) + " mm";
    this.dimEls.z.textContent = Math.round(2 * f.hh * this.mmPerUnit) + " mm";
  }

  setBoxVisible(on) {
    if (!this.boxLines) return;
    this.boxLines.visible = on;
    this.dimsLayer.hidden = !on;
  }

  setModelVisible(on) {
    this.root.visible = on;
    this.afterChange();
  }

  setBaseVisible(on) {
    this.baseVisible = on;
    this.afterChange();
  }

  setBase(on, mm) {
    this.baseOn = on;
    if (mm) this.baseMm = mm;
    this.afterChange();
  }

  // ---------- 材质、选择、拆件 ----------
  setColorMode(mode) {
    this.colorMode = mode;
    this.applyMaterials();
  }

  applyMaterials() {
    if (!this.parts.length) {
      const clay = this.colorMode === "clay";
      for (const m of this.meshes) m.material = clay ? CLAY : m.userData.orig;
      return;
    }
    const mode = this.colorMode;
    for (const p of this.parts) {
      const base = mode === "parts" ? p.color : mode === "clay" ? CLAY : p.orig;
      let mat = base;
      if (p.selected) {
        // 选中态只换材质副本（保留原贴图），不改几何也不改共享材质
        const key = mode + "|sel|" + (this.editHighlight ? "edit" : "view");
        if (!p.selCache[key]) {
          const c = base.clone();
          c.emissive = new THREE.Color(0x7c4dff);
          c.emissiveIntensity = this.editHighlight ? 0.95 : 0.55;
          p.selCache[key] = c;
        }
        mat = p.selCache[key];
      }
      p.mesh.material = mat;
    }
  }

  setSelected(ids) {
    const set = new Set(ids || []);
    for (const p of this.parts) p.selected = set.has(p.id);
    this.applyMaterials();
  }

  setVisibleMap(map) {
    this.visibleMap = map || null;
    for (const p of this.parts) p.obj.visible = map ? !!map[p.id] : true;
    this.applyCutHide();
    this.afterChange();
  }

  // 切割预览期间，被切的来源部件暂时隐藏（预览网格顶替它们的位置）。
  applyCutHide() {
    if (!this.cutHidden || !this.cutHidden.size) return;
    for (const p of this.parts) if (this.cutHidden.has(p.id)) p.obj.visible = false;
  }

  setExplode(t) {
    this.explode = t;
    // 切割按装配坐标进行：切割模式下不显示爆炸偏移，否则看到的平面和实际切的位置对不上
    const k = (this.cutMode ? 0 : t) * 0.85;
    for (const p of this.parts) {
      const dir = p.center.clone().sub(this.explodeCenter);
      p.obj.position.copy(p.home).addScaledVector(dir, k);
    }
    this.afterChange();
  }

  partIds() {
    return this.parts.map((p) => p.id);
  }

  focusPart(id) {
    const p = this.parts.find((x) => x.id === id);
    if (!p) return false;
    p.mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(p.mesh);
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getBoundingSphere(new THREE.Sphere()).radius;
    const f = this.frame();
    const dir = f.front.clone().addScaledVector(f.right, 0.42).addScaledVector(f.up, 0.3).normalize();
    const dist = Math.max(r * 4.6, this.controls.minDistance * 1.2);
    this.focused = true;
    this.flyTo(c.clone().addScaledVector(dir, dist), c, 800);
    return true;
  }

  // 手动编辑模式下的选中高亮更强；只影响材质副本，原贴图不变。
  setEditHighlight(on) {
    this.editHighlight = !!on;
    this.applyMaterials();
  }

  // 聚焦到一组部件（编辑组）：取成员包围盒的并集。
  focusParts(ids) {
    const set = new Set(ids || []);
    const meshes = this.parts.filter((p) => set.has(p.id) && this.isVisible(p.mesh)).map((p) => p.mesh);
    if (!meshes.length) return false;
    const box = new THREE.Box3();
    for (const m of meshes) {
      m.updateWorldMatrix(true, false);
      box.expandByObject(m);
    }
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getBoundingSphere(new THREE.Sphere()).radius;
    const f = this.frame();
    const dir = f.front.clone().addScaledVector(f.right, 0.42).addScaledVector(f.up, 0.3).normalize();
    const dist = Math.max(r * 4.6, this.controls.minDistance * 1.2);
    this.focused = true;
    this.flyTo(c.clone().addScaledVector(dir, dist), c, 800);
    return true;
  }

  // ---------- 切割记录重放 ----------
  // 部件局部 → 装配坐标（root 空间）。顶层部件对象用原始装配位置，不含爆炸偏移。
  assemblyMatrix(mesh) {
    const chain = [];
    for (let o = mesh; o && o !== this.root; o = o.parent) chain.unshift(o);
    const m = new THREE.Matrix4();
    for (const o of chain) {
      const home = o.parent === this.root ? this.homeByObj.get(o) : null;
      m.multiply(o.matrixAutoUpdate === false ? o.matrix.clone() : new THREE.Matrix4().compose(home || o.position, o.quaternion, o.scale));
    }
    return m;
  }

  // 按切割记录重建部件表。原始几何和原始节点都不改：被切掉的原始部件只是从场景里摘下来，
  // 撤销时原样挂回；新部件是独立网格，挂在 root 下、几何直接落在装配坐标里。
  applyEditCuts(cuts) {
    if (this.cutMode) this.setCutMode(false);
    for (const p of this.parts) {
      if (!p.derived) continue;
      if (p.obj.parent) p.obj.parent.remove(p.obj);
      p.mesh.geometry.dispose();
    }
    for (const p of this.origParts) {
      if (p.obj.parent !== this.root) this.root.add(p.obj);
      p.obj.position.copy(p.home);
      p.selected = false;
    }
    const base = this.origParts.map((p) => ({ id: p.id, geometry: p.mesh.geometry, matrix: this.assemblyMatrix(p.mesh) }));
    let out;
    try {
      out = replayCuts(base, cuts || []);
    } catch (e) {
      this.parts = this.origParts.slice();
      this.meshes = meshList(this.root).filter((m) => !m.userData.cutHelper);
      this.homeByObj = new Map(this.parts.map((p) => [p.obj, p.home]));
      this.applyMaterials();
      this.afterChange();
      return { ok: false, error: e.message };
    }
    const byId = new Map(this.origParts.map((p) => [p.id, p]));
    const stepOf = new Map(out.steps.map((s) => [s.cut.id, s]));
    const parts = [];
    out.parts.forEach((rp, i) => {
      const src = byId.get(rp.id);
      if (src) {
        parts.push(src);
        return;
      }
      const step = stepOf.get(rp.cutId);
      const first = step ? byId.get(step.cut.sourceIds[0]) : null;
      const mat = first ? first.orig : CLAY;
      const g = rp.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData.partId = rp.id;
      mesh.userData.orig = mat;
      this.root.add(mesh);
      parts.push({
        id: rp.id,
        item: { id: rp.id, node: rp.id, name: rp.id, index: 1000 + i, triangles: g.attributes.position.count / 3, tiny: false, tinyReason: "" },
        obj: mesh,
        mesh,
        home: new THREE.Vector3(0, 0, 0),
        center: g.boundingBox.getCenter(new THREE.Vector3()),
        radius: g.boundingBox.getBoundingSphere(new THREE.Sphere()).radius,
        selected: false,
        orig: mat,
        color: new THREE.MeshStandardMaterial({ color: partColor(1000 + i), roughness: 0.62, metalness: 0.04 }),
        selCache: {},
        derived: true,
        cutId: rp.cutId,
        side: rp.side,
      });
    });
    const keep = new Set(parts.map((p) => p.obj));
    for (const p of this.origParts) if (!keep.has(p.obj) && p.obj.parent) p.obj.parent.remove(p.obj);
    this.parts = parts;
    this.meshes = meshList(this.root).filter((m) => !m.userData.cutHelper);
    this.homeByObj = new Map(parts.map((p) => [p.obj, p.home]));
    this.applyMaterials();
    this.afterChange();
    return { ok: true, parts: parts.map((p) => p.id) };
  }

  // ---------- 手动平面切割 ----------
  buildCutGizmo() {
    const g = new THREE.Group();
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x8f6bff, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false })
    );
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)), new THREE.LineBasicMaterial({ color: 0xc4b5fd }));
    quad.userData.cutHelper = true;
    g.add(quad, edge);
    g.userData.cutHelper = true;
    g.userData.quad = quad;
    g.userData.edge = edge;
    g.visible = false;
    this.root.add(g);
    this.cutObj = g;
    const tc = new TransformControls(this.camera, this.renderer.domElement);
    tc.setSize(0.7);
    tc.setSpace("local");
    tc.addEventListener("dragging-changed", (e) => {
      this.controls.enabled = !e.value;
      if (!e.value) {
        this.cutDirty = true;
        this.cutForce = true;
      }
    });
    tc.addEventListener("objectChange", () => {
      this.cutDirty = true;
    });
    tc.attach(g);
    tc.visible = false;
    tc.enabled = false;
    this.scene.add(tc);
    this.cutTc = tc;
  }

  setCutMode(on) {
    const want = !!on;
    if (this.cutMode === want) return;
    if (want && !this.cutObj) this.buildCutGizmo();
    this.cutMode = want;
    if (want) {
      this.cutObj.visible = true;
      this.cutTc.visible = true;
      this.cutTc.enabled = true;
      if (this.tc) {
        this.tc.visible = false;
        this.tc.enabled = false;
      }
    } else {
      this.clearCutPreview(true);
      this.cutTarget = null;
      if (this.cutObj) this.cutObj.visible = false;
      if (this.cutTc) {
        this.cutTc.visible = false;
        this.cutTc.enabled = false;
      }
      if (this.tc && (this.tool === "translate" || this.tool === "rotate" || this.tool === "scale")) {
        this.tc.visible = true;
        this.tc.enabled = true;
      }
    }
    this.setExplode(this.explode);
    this.afterChange();
  }

  setCutTool(mode) {
    if (!this.cutTc) return;
    this.cutTc.setMode(mode === "rotate" ? "rotate" : "translate");
    this.cutTc.setSpace("local");
  }

  setCutOptions(o) {
    this.cutOpts = { cap: !o || o.cap !== false, gap: !!(o && o.gap) };
    this.cutDirty = true;
    this.cutForce = true;
  }

  setCutTarget(ids) {
    this.cutTarget = (ids || []).slice();
    return this.resetCutPlane();
  }

  // 把平面摆到目标包围盒中心，法线朝上（装配坐标的 +Y）。
  resetCutPlane() {
    const targets = this.parts.filter((p) => this.cutTarget && this.cutTarget.includes(p.id));
    if (!targets.length || !this.cutObj) return false;
    const box = new THREE.Box3();
    for (const p of targets) {
      const g = p.mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.union(g.boundingBox.clone().applyMatrix4(this.assemblyMatrix(p.mesh)));
    }
    const size = box.getSize(new THREE.Vector3());
    this.cutSpan = Math.max(size.x, size.y, size.z, 1e-4);
    const span = this.cutSpan * 1.5;
    this.cutObj.position.copy(box.getCenter(new THREE.Vector3()));
    this.cutObj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
    this.cutObj.scale.set(1, 1, 1);
    this.cutObj.userData.quad.scale.set(span, span, 1);
    this.cutObj.userData.edge.scale.set(span, span, 1);
    this.cutDirty = true;
    this.cutForce = true;
    return true;
  }

  // 当前切割平面（装配坐标），已按记录格式取整：保存后重放与预览逐位一致。
  cutPlaneRecord() {
    if (!this.cutObj) return null;
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(this.cutObj.quaternion).normalize();
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, this.cutObj.position.clone());
    return roundPlane(pl);
  }

  clearCutPreview(restore) {
    if (this.cutPreview) {
      this.root.remove(this.cutPreview);
      this.cutPreview.traverse((o) => {
        if (o.isMesh) {
          o.geometry.dispose();
          o.material.dispose();
        }
      });
      this.cutPreview = null;
    }
    this.cutHidden = null;
    if (restore) {
      for (const p of this.parts) p.obj.visible = this.visibleMap ? !!this.visibleMap[p.id] : true;
      this.afterChange();
    }
  }

  // 真实几何切割的预览：两侧各一份独立网格，A 侧紫色、B 侧橙色。预览网格不进 this.meshes，不会被导出。
  previewCut() {
    if (!this.cutMode || !this.cutObj) return { ok: false, error: "没有进入切割模式" };
    const targets = this.parts.filter((p) => this.cutTarget && this.cutTarget.includes(p.id));
    if (!targets.length) return { ok: false, error: "没有可切割的部件" };
    const t0 = performance.now();
    const record = this.cutPlaneRecord();
    let res;
    try {
      const baked = bakeToRoot(targets.map((p) => ({ geometry: p.mesh.geometry, matrix: this.assemblyMatrix(p.mesh) })));
      res = cutGeometry(baked, planeFromRecord(record), { cap: this.cutOpts.cap !== false });
      baked.dispose();
    } catch (e) {
      return { ok: false, error: e.message };
    }
    this.clearCutPreview(false);
    this.cutDirty = false;
    this.cutForce = false;
    this.cutLast = performance.now();
    if (res.report.crossed) {
      const n = new THREE.Vector3(record.n[0], record.n[1], record.n[2]);
      const gap = this.cutOpts.gap ? this.cutSpan * 0.06 : 0;
      const mk = (color) =>
        new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
      const ga = new THREE.Mesh(res.a, mk(0x8f6bff));
      const gb = new THREE.Mesh(res.b, mk(0xff9f43));
      ga.userData.cutHelper = true;
      gb.userData.cutHelper = true;
      ga.position.copy(n).multiplyScalar(gap);
      gb.position.copy(n).multiplyScalar(-gap);
      this.cutPreview = new THREE.Group();
      this.cutPreview.add(ga, gb);
      this.root.add(this.cutPreview);
      this.cutHidden = new Set(targets.map((p) => p.id));
      this.applyCutHide();
    }
    this.afterChange();
    return { ok: true, record, report: res.report, durationMs: Math.round(performance.now() - t0) };
  }

  // 拖动平面时节流刷新预览（太慢就只在松手时刷新）。
  refreshCutPreview() {
    const now = performance.now();
    if (!this.cutForce && now - this.cutLast < 220) return;
    this.cutDirty = false;
    this.cutForce = false;
    this.cutLast = now;
    const r = this.previewCut();
    if (this.onCutPreview) this.onCutPreview(r);
  }

  // ---------- 工具 ----------
  // 视口里的鼠标左键：拖动旋转（select）或拖动平移（pan）。
  setNav(mode) {
    this.nav = mode;
    this.controls.mouseButtons.LEFT = mode === "pan" ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  }

  // 操作轴：移动 / 旋转 / 缩放。silent 为 true 时先不显示，点一下视口再出现。
  setTool(mode, silent) {
    this.tool = mode;
    if (mode === "translate" || mode === "rotate" || mode === "scale") {
      if (!this.tc) {
        this.tc = new TransformControls(this.camera, this.renderer.domElement);
        this.tc.setSize(0.75);
        this.tc.addEventListener("dragging-changed", (e) => {
          this.controls.enabled = !e.value;
        });
        this.tc.addEventListener("objectChange", () => this.afterChange());
        this.scene.add(this.tc);
        this.renderer.domElement.addEventListener("pointerdown", (e) => this.revealGizmo(e));
      }
      this.tc.attach(this.holder);
      this.tc.setMode(mode);
      this.tc.visible = !silent;
      this.tc.enabled = !silent;
    } else if (this.tc) {
      this.tc.detach();
    }
  }

  // 点中模型才显示操作轴：点空白处只是转视角。
  revealGizmo(e) {
    const t = this.tc;
    if (!t || t.visible) return;
    if (this.tool !== "translate" && this.tool !== "rotate" && this.tool !== "scale") return;
    if (e && !this.hitModel(e)) return;
    t.visible = true;
    t.enabled = true;
  }

  raycast(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    // 大网格用低面数替身检测：两百万三角形直接检测一次要一百多毫秒
    const hits = rc.intersectObjects(
      this.meshes.filter((m) => this.isVisible(m)).map((m) => syncProxy(hitProxy(m) || m)),
      false
    );
    const hit = hits.length ? hits[0] : null;
    if (hit && hit.object.userData.hitProxyOf) hit.object = hit.object.userData.hitProxyOf; // 替身命中等同于原网格命中
    return hit;
  }

  hitModel(e) {
    return !!this.raycast(e);
  }

  place() {
    this.holder.position.set(0, 0, 0);
    this.holder.quaternion.identity();
    this.afterChange();
  }

  // ---------- 视角 ----------
  frameDistance(f, margin) {
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const aspect = this.camera.aspect || 1;
    return Math.max(f.hh / t, Math.max(f.hw, f.hd) / (t * aspect)) * margin;
  }

  // 取景用的范围：底座打开时把底座也算进去，避免底座贴到视口边缘。
  fitFrame() {
    const f = this.frame();
    if (!(this.baseOn && this.baseVisible)) return f;
    const h = this.baseMm / this.mmPerUnit;
    const r = Math.max(f.hw * 2, f.hd * 2) * (this.pedestal ? 0.62 : 0.56);
    const center = f.center.clone();
    center.y -= h / 2;
    return { center, front: f.front, up: f.up, right: f.right, hw: Math.max(f.hw, r), hd: Math.max(f.hd, r), hh: f.hh + h / 2 };
  }

  homePose() {
    const f = this.fitFrame();
    const c = f.center.clone();
    if (this.pedestal) c.y -= f.hh * 0.16;
    const dir = f.front.clone().addScaledVector(f.up, 0.2).normalize();
    return { target: c, position: c.clone().addScaledVector(dir, this.frameDistance(f, this.fitMargin)) };
  }

  flyTo(position, target, ms) {
    this.controls.enabled = false;
    this.anim = {
      t0: performance.now(),
      ms,
      c0: this.camera.position.clone(),
      t0v: this.controls.target.clone(),
      c1: position.clone(),
      t1: target.clone(),
    };
  }

  resetView(animate) {
    const p = this.homePose();
    this.focused = false;
    if (animate) {
      this.flyTo(p.position, p.target, 700);
    } else {
      this.camera.position.copy(p.position);
      this.controls.target.copy(p.target);
      this.controls.update();
    }
  }

  fit() {
    const f = this.fitFrame();
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.focused = false;
    this.flyTo(f.center.clone().addScaledVector(dir, this.frameDistance(f, 1.45)), f.center.clone(), 600);
  }

  zoomBy(f) {
    const off = this.camera.position.clone().sub(this.controls.target);
    const len = THREE.MathUtils.clamp(off.length() / f, this.controls.minDistance, this.controls.maxDistance);
    off.setLength(len);
    this.camera.position.copy(this.controls.target).add(off);
  }

  setAutoRotate(on) {
    this.autoRotate = on;
  }

  // ---------- 叠加层 ----------
  project(v) {
    const p = v.clone().project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h, visible: p.z > -1 && p.z < 1 };
  }

  placeEl(el, v) {
    const p = this.project(v);
    if (!p.visible) {
      el.style.display = "none";
      return;
    }
    el.style.display = "";
    el.style.left = p.x.toFixed(1) + "px";
    el.style.top = p.y.toFixed(1) + "px";
  }

  updateOverlays() {
    if (this.boxLines && this.boxLines.visible) {
      const f = this.frame();
      const at = (a, b, c) => f.center.clone().addScaledVector(f.right, a).addScaledVector(f.front, b).addScaledVector(f.up, c);
      this.placeEl(this.dimEls.x, at(0, f.hd, -f.hh));
      this.placeEl(this.dimEls.z, at(-f.hw, f.hd, 0));
      this.placeEl(this.dimEls.y, at(f.hw, 0, -f.hh));
    }
    if (this.axes) this.drawAxes();
  }

  drawAxes() {
    const inv = this.camera.quaternion.clone().invert();
    const front = this.frontDir;
    const right = new THREE.Vector3().crossVectors(UP, front);
    const items = [
      { label: "X", color: "#f87171", v: right },
      { label: "Y", color: "#4ade80", v: front.clone().negate() },
      { label: "Z", color: "#60a5fa", v: UP },
    ].map((it) => {
      const p = it.v.clone().applyQuaternion(inv);
      return { label: it.label, color: it.color, x: p.x, y: -p.y, z: p.z };
    });
    const key = items.map((it) => it.x.toFixed(2) + "," + it.y.toFixed(2)).join("|");
    if (key === this.axesKey) return;
    this.axesKey = key;
    items.sort((a, b) => a.z - b.z);
    let html = "";
    for (const it of items) {
      html +=
        '<line x1="0" y1="0" x2="' + (it.x * 30).toFixed(1) + '" y2="' + (it.y * 30).toFixed(1) +
        '" stroke="' + it.color + '" stroke-width="2.4" stroke-linecap="round"/>';
      html +=
        '<text x="' + (it.x * 40).toFixed(1) + '" y="' + (it.y * 40 + 4).toFixed(1) +
        '" fill="' + it.color + '" font-size="11" font-weight="700" text-anchor="middle">' + it.label + "</text>";
    }
    this.axes.innerHTML = html;
  }

  // ---------- 检查与导出 ----------
  check() {
    const s = statsOf(this.meshes.filter((m) => this.isVisible(m)));
    const mm = this.sizeMm();
    return { ...s, sizeMm: { x: Math.round(mm.x), y: Math.round(mm.y), z: Math.round(mm.z) } };
  }

  checkPart(id) {
    const p = this.parts.find((x) => x.id === id);
    if (!p) return null;
    const s = meshStats(p.mesh.geometry);
    const mm = this.partSizeMm(id);
    return { ...s, sizeMm: { x: Math.round(mm.x * 10) / 10, y: Math.round(mm.y * 10) / 10, z: Math.round(mm.z * 10) / 10 } };
  }

  // ---------- 打印导出 ----------
  // 打印姿态下的底座：尺寸按不含爆炸偏移的范围算，避免爆炸把底座撑大后带进导出。
  printBaseMesh() {
    const f = this.frame(true);
    const fp = Math.max(f.hw * 2, f.hd * 2);
    const h = this.baseMm / this.mmPerUnit;
    const r = fp * (this.pedestal ? 0.62 : 0.56);
    const m = new THREE.Mesh(this.base.geometry, this.base.material);
    m.position.set(f.center.x, h / 2, f.center.z);
    m.scale.set(r, h, r);
    return m;
  }

  // opts: { ids, rule: "assembly" | "single", base: false 可关掉底座 }
  // 返回 { group, info }；info 里有规则、单位、坐标轴、三角形数和包围盒。
  // 爆炸间距只影响展示：导出矩阵一律用部件的原始装配位置。
  buildExport(opts) {
    const o = opts || {};
    const items = this.meshes.map((m) => ({ id: m.userData.partId || null, mesh: m }));
    return bakePrintGroup(items, {
      scale: o.unit === "m" ? this.mmPerUnit / 1000 : this.mmPerUnit,
      unit: o.unit || "mm",
      rule: o.rule || "assembly",
      ids: o.ids || null,
      isVisible: (m) => this.isVisible(m),
      homeOf: (obj) => this.homeByObj.get(obj) || null,
      base: o.base === false ? null : { mesh: this.printBaseMesh(), include: this.base.visible && !o.ids },
    });
  }

  async exportGLB(opts) {
    const { group, info } = this.buildExport({ ...(opts || {}), unit: "m" });
    const buf = await new GLTFExporter().parseAsync(group, { binary: true });
    return { blob: new Blob([buf], { type: "model/gltf-binary" }), info };
  }

  exportSTL(opts) {
    const { group, info } = this.buildExport({ ...(opts || {}), unit: "mm" });
    const dv = new STLExporter().parse(group, { binary: true });
    return {
      blob: new Blob([dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength)], { type: "model/stl" }),
      info,
    };
  }
}
