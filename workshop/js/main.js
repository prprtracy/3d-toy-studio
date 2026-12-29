import { loadTaskIndex, loadTask, fetchJSON, TaskViewer, snapshot, partsExplodeSnapshot, makeBaseMesh, partColor } from "./viewer.js";
import { initCreate } from "./create.js";
import { initJoints } from "./joints.js";

import { alignManifest } from "./part-align.js";

import { OrbitShowcase } from "./orbit-showcase.js";
import { createIntro } from "./intro.js";
import { createLiquidCursor } from "./liquid-cursor.js";
import { initI18n, t, onLangChange } from "./i18n.js";

initI18n();
// 语言切换后重画画布贴图和缩略图里的文字（它们不在 DOM 里，翻译层看不到）
onLangChange(() => {
  if (state.task && state.manifest) buildThumbs();
  orbitShowcase?.relabel();
});

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

const state = {
  view: "home",
  printMode: "whole",
  index: null,
  taskId: null,
  manifest: null,
  task: null,
  partItems: [],
  // 工作台
  lock: true,
  mat: "color",
  box: true,
  tool: "translate",
  nav: "select",
  baseOn: true,
  baseMm: 4,
  modelVisible: true,
  baseVisible: true,
  // 拆件视图
  colorMode: "original",
  explode: 0,
  selected: null,
  isolated: null, // null 或部件 id 数组（单独查看）
  edit: null,
  hidden: new Set(),
  names: {},
  autoRotate: false,
};
const viewers = {};
let orbitShowcase = null;
let toastTimer = 0;
// 创作面板（create.js）的接口：工作台的「需要拆件」入口用它把这个任务读进创作面板
let createApi = null;
let jointApi = null;
let contactsApi = null;
let partsPreviewPromise = null;

function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-on"), 3600);
}

const VIEWS = ["home", "workbench", "parts", "fill", "print"];
const SECTION_SEL = { home: "#view-home", workbench: "#view-workbench", parts: "#view-parts", fill: "#view-fill", print: "#view-print" };

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function topbarHeight() {
  return $(".topbar-global")?.offsetHeight || 0;
}

function syncTopbarHeight() {
  document.documentElement.style.setProperty("--topbar-h", topbarHeight() + "px");
}

// 滚动到某个元素，并让出吸顶导航的高度
function scrollToEl(el, opts) {
  if (!el) return;
  const o = opts || {};
  const offset = o.offset === undefined ? topbarHeight() : o.offset;
  const top = el.getBoundingClientRect().top + window.scrollY - offset;
  window.scrollTo({ top: Math.max(0, top), behavior: o.instant || reduceMotion() ? "auto" : "smooth" });
}

function syncNavActive() {
  $$(".mainnav .nav-item[data-nav]").forEach((b) => b.classList.toggle("is-active", b.dataset.nav === state.view));
}

// 页面是一条长页：切换视图就是滚动到对应区块
function setView(view, opts) {
  const o = opts || {};
  if (!VIEWS.includes(view)) return;
  if ((view === "parts" || view === "fill") && state.printMode !== "split") setPrintMode("split");
  const prev = state.view;
  state.view = view;
  document.body.dataset.view = view;
  syncNavActive();
  if (view === "home") window.scrollTo({ top: 0, behavior: o.instant || reduceMotion() ? "auto" : "smooth" });
  else scrollToEl($(SECTION_SEL[view]), { instant: o.instant });
  if (view === "parts") {
    if (prev !== "parts") defaultPartsView();
    ensurePartsPreview();
  }
  if (view === "print") syncPrint();
  if (!o.fromHash && window.location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
}

// 上一帧滚动判定的区块：用来区分「滚进拆件区」和「导航离开时还没滚完」
let lastScrolledSection = null;

// 只渲染屏幕里的 3D 视口；同时记下当前所在的区块
function syncActiveViews() {
  const vh = window.innerHeight;
  const onScreen = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top < vh && r.bottom > 0;
  };
  let partsOn = false;
  Object.keys(viewers).forEach((k) => {
    const on = onScreen(viewers[k].container);
    if (k === "parts" && on) partsOn = true;
    viewers[k].setActive(on);
  });
  orbitShowcase?.setActive(onScreen($("#journey-space")));
  if (partsOn) ensurePartsPreview();
  const probe = window.scrollY + topbarHeight() + vh * 0.35;
  let current = "home";
  for (const k of VIEWS) {
    const el = $(SECTION_SEL[k]);
    if (el && !el.hidden && el.offsetTop <= probe) current = k;
  }
  // 导航离开时滚动还没走完，区块仍被判为当前，这时不算进入拆件区，不重置手动选的视图
  const enteredParts = current === "parts" && lastScrolledSection !== "parts";
  lastScrolledSection = current;
  if (current !== state.view) {
    state.view = current;
    document.body.dataset.view = current;
    syncNavActive();
  }
  if (enteredParts) defaultPartsView();
}

let viewSyncQueued = false;
function queueViewSync() {
  if (viewSyncQueued) return;
  viewSyncQueued = true;
  requestAnimationFrame(() => {
    viewSyncQueued = false;
    syncActiveViews();
  });
}

// ---------- 打印准备 ----------
// 打印预览跟随工作台里的模型：位置、旋转、缩放、底座和显示开关都从工作台镜像过来。
function syncPrint() {
  const b = viewers.workbench;
  const p = viewers.print;
  if (!b || !p) return;
  p.holder.position.copy(b.holder.position);
  p.holder.quaternion.copy(b.holder.quaternion);
  p.holder.scale.copy(b.holder.scale);
  p.root.visible = b.root.visible;
  p.baseOn = b.baseOn;
  p.baseMm = b.baseMm;
  p.baseVisible = b.baseVisible;
  p.afterChange();
  renderPrintSummary();
}

function renderPrintSummary() {
  const v = viewers.print;
  if (!v || !state.manifest) return;
  const s = v.sizeMm();
  const set = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };
  const baseOn = v.baseOn && v.baseVisible;
  const m = state.manifest;
  const src = state.printSource || "model";
  const stats = src === "joints" ? state.task.joints : src === "parts" ? m.parts : m.model;
  set("#print-task", m.title);
  set("#print-size", Math.round(s.x) + " × " + Math.round(s.y) + " × " + Math.round(s.z));
  set("#print-base", baseOn ? String(v.baseMm) : "关");
  set("#print-base-unit", baseOn ? "mm" : "");
  set("#print-tris", stats.triangles.toLocaleString());
}

function printContentFor(src) {
  const t = state.task;
  if (!t) return null;
  if (src === "joints" && t.joints) return t.joints;
  if (src === "parts" && t.parts) return t.parts;
  return t.model;
}

// 打印方式只控制流程与导出来源，不改变模型或服务端任务。
const modeKey = "workshop.printMode";
function setPrintMode(mode, source) {
  const split = mode === "split";
  const print = $("#view-print");
  const anchor = state.view === "print" ? print.getBoundingClientRect().top : null;
  state.printMode = mode;
  try { sessionStorage.setItem(modeKey, mode); } catch { /* 隐私模式 */ }
  document.body.dataset.printMode = mode;
  $$("[data-mode-choice]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.modeChoice === mode)));
  $$("#view-parts, #view-fill, .mainnav [data-nav='parts'], .mainnav [data-nav='fill'], #bench-split").forEach(el => el.hidden = !split);
  $("#bench-whole").hidden = split;
  if (!split && ["#parts", "#fill"].includes(location.hash)) history.replaceState(null, "", "#" + (anchor === null ? "home" : "print"));
  applyPrintSource(source || defaultPrintSource());
  createApi?.render();
  syncTopbarHeight();
  if (anchor !== null) window.scrollBy({top: print.getBoundingClientRect().top - anchor, behavior: "instant"});
  queueViewSync();
}

function defaultPrintSource() {
  if (state.printMode === "whole") return "model";
  return state.task?.joints ? "joints" : state.task?.parts ? "parts" : "model";
}

function applyPrintSource(src) {
  const m = state.manifest;
  const t = state.task;
  const available = {
    joints: !!t?.joints,
    parts: !!(m && m.parts && t && t.parts),
    model: true,
  };
  const split = state.printMode === "split";
  const want = split && src && src !== "model" ? src : defaultPrintSource();
  const next = available[want] ? want : available.parts ? "parts" : "model";
  state.printSource = next;
  const missing = split && next === "model";
  $("#print-needs-parts").hidden = !missing;
  $("#print-source").hidden = !split || missing;
  $$("#view-print [data-export], #print-export-toggle").forEach(b => b.disabled = missing);
  $$("[data-print-source]").forEach((b) => {
    b.hidden = b.dataset.printSource === "model";
    b.classList.toggle("is-on", b.dataset.printSource === next);
    b.disabled = !available[b.dataset.printSource];
  });
  const note = $("#print-source-note");
  if (note) {
    note.textContent =
      missing ? "尚无拆件，当前仅预览整体。请先拆件，或切换到整体打印。"
      : next === "joints" ? "拼接预览可能仍有开口。请在自动拼接页逐件导出 STL。"
      : next === "parts" ? "现在用原始拆件：切面没有封口。" : "现在用整体模型。";
  }
  if (viewers.print) {
    viewers.print.setContent(printContentFor(next));
    viewers.print.setColorMode("clay");
    syncPrint();
  }
}

function viewFromHash() {
  const h = window.location.hash.replace(/^#/, "");
  return VIEWS.includes(h) ? h : null;
}

function taskIdFromUrl() {
  return new URLSearchParams(window.location.search).get("task");
}

// ---------- 部件 ----------
function editOn() {
  return !!(state.edit && state.edit.isOn());
}

// 当前部件条目：普通模式用清单，手动编辑模式用编辑记录（含切割产生的新部件）。
function currentItems() {
  return editOn() ? state.edit.items() : state.partItems;
}

function partName(id) {
  if (editOn()) return state.edit.partName(id);
  const it = state.partItems.find((x) => x.id === id);
  return state.names[id] || (it ? it.name : id);
}

function visibleMap() {
  const map = {};
  const iso = state.isolated && state.isolated.length ? state.isolated : null;
  for (const it of currentItems()) {
    map[it.id] = !state.hidden.has(it.id) && (!iso || iso.includes(it.id));
  }
  return map;
}

function applyParts() {
  const v = viewers.parts;
  if (!v) return;
  v.setVisibleMap(visibleMap());
  v.setSelected(editOn() ? state.edit.selectionArray() : state.selected ? [state.selected] : []);
  v.setColorMode(state.colorMode);
  v.setExplode(state.explode);
}

function renderPartsList() {
  const ul = $("#parts-list");
  const edit = editOn();
  const items = currentItems();
  // 部件集合没变就不重建 DOM：复选框、滚动位置和焦点都保持原样
  const sig = edit + "|" + items.map((it) => it.id + ":" + (it.groupId || "")).join(",");
  if (ul.dataset.sig === sig) return;
  ul.dataset.sig = sig;
  ul.innerHTML = "";
  for (const it of items) {
    const li = document.createElement("li");
    li.className = "part-item";
    li.dataset.part = it.id;
    li.innerHTML =
      (edit ? '<label class="part-check"><input type="checkbox" data-part-check="' + it.id + '"></label>' : "") +
      '<button class="part-main" type="button" data-part-select="' + it.id + '">' +
      '<i class="swatch" style="background:' + partColor(it.index).getStyle() + '"></i>' +
      '<span class="part-name"></span>' +
      (it.groupId ? '<em class="part-group-tag"></em>' : "") +
      (it.tiny ? '<em class="part-tiny" title="' + (it.tinyReason || "").replace(/"/g, "&quot;") + '">极小</em>' : "") +
      "<small>" + it.triangles + " 面</small></button>" +
      '<button class="icon-btn sm" type="button" data-part-eye="' + it.id + '" aria-label="显示或隐藏部件">' +
      '<svg class="ic"><use href="#i-eye"/></svg></button>';
    $(".part-name", li).textContent = partName(it.id);
    if (edit) {
      $("input", li).setAttribute("aria-label", "选中 " + partName(it.id));
      if (it.groupName) $(".part-group-tag", li).textContent = it.groupName;
    }
    ul.appendChild(li);
  }
}

function syncPartsList() {
  const map = visibleMap();
  const edit = editOn();
  const sel = edit ? new Set(state.edit.selectionArray()) : null;
  const byId = new Map(currentItems().map((it) => [it.id, it]));
  $$("#parts-list .part-item").forEach((li) => {
    const id = li.dataset.part;
    li.classList.toggle("is-selected", edit ? sel.has(id) : state.selected === id);
    li.classList.toggle("is-hidden", !map[id]);
    $(".part-name", li).textContent = partName(id);
    $("use", li.querySelector("[data-part-eye]")).setAttribute("href", map[id] ? "#i-eye" : "#i-eye-off");
    const check = li.querySelector("[data-part-check]");
    if (check) check.checked = sel.has(id);
    const tag = li.querySelector(".part-group-tag");
    if (tag) tag.textContent = (byId.get(id) || {}).groupName || "";
  });
  const items = currentItems();
  const hiddenCount = items.filter((it) => !map[it.id]).length;
  $("#parts-show-all").hidden = hiddenCount === 0;
  $("#parts-count").textContent = "(" + items.length + ")";
}

function syncPartsView() {
  const active = state.explode > 0 ? "explode" : state.colorMode === "parts" ? "color" : "whole";
  $$("[data-partview]").forEach((b) => b.classList.toggle("is-active", b.dataset.partview === active));
  $("#explode-range").value = String(Math.round(state.explode * 100));
  $("#explode-val").textContent = Math.round(state.explode * 100) + "%";
}

function renderSelected() {
  const id = state.selected;
  $("#part-empty").hidden = !!id;
  $("#part-detail").hidden = !id;
  const status = $("#part-check-status");
  const text = $("#part-check-text");
  if (!id) {
    status.className = "status";
    $("span", status).textContent = "未选中";
    text.textContent = "选中部件后显示网格统计。壁厚、装配和切片都没有验证过。";
    return;
  }
  const v = viewers.parts;
  const s = v ? v.checkPart(id) : null;
  const it = currentItems().find((x) => x.id === id);
  const nameInput = $("#part-name");
  if (document.activeElement !== nameInput) nameInput.value = partName(id);
  $("#pk-node").textContent = it ? it.node : id;
  $("#pk-size").textContent = s ? s.sizeMm.x + " × " + s.sizeMm.y + " × " + s.sizeMm.z + " mm" : "—";
  $("#pk-tris").textContent = s ? s.triangles.toLocaleString() : "—";
  $("#pk-verts").textContent = s ? s.vertices.toLocaleString() : "—";
  $("#pk-open").textContent = s ? s.boundaryEdges + " 条" : "—";
  $("#pk-nonmanifold").textContent = s ? s.nonManifoldEdges + " 条" : "—";
  $("#pk-closed").textContent = s ? (s.closed ? "封闭" : "未封闭") : "—";
  if (s) {
    status.className = "status " + (s.closed ? "is-ok" : "is-warn");
    $("span", status).textContent = s.closed ? "网格封闭" : "未封闭";
    text.textContent =
      "三角形 " + s.triangles.toLocaleString() + " · 顶点 " + s.vertices.toLocaleString() +
      " · 开放边 " + s.boundaryEdges + " 条 · 非流形边 " + s.nonManifoldEdges + " 条。" +
      (s.closed ? "没有发现开放边。" : "网格未封闭。") +
      "是否可切片没有在切片软件里验证；壁厚和装配也未验证。";
  }
  const tinyEl = $("#pk-tiny");
  if (tinyEl) {
    const it = currentItems().find((x) => x.id === id);
    tinyEl.hidden = !(it && it.tiny);
    if (it && it.tiny) tinyEl.textContent = "极小碎片：" + it.tinyReason + "。只提示，不会自动删除。";
  }
  $("#part-tool-hide").querySelector("span").textContent = state.hidden.has(id) ? "显示" : "隐藏";
  $("#part-tool-isolate").querySelector("span").textContent = state.isolated && state.isolated.includes(id) ? "退出单独" : "单独查看";
}

function selectPart(id, info) {
  if (editOn()) {
    state.edit.onPick(id || null, info);
    return;
  }
  state.selected = id || null;
  if (state.isolated) state.isolated = id ? [id] : null;
  applyParts();
  syncPartsList();
  renderSelected();
  syncExportButtons();
}

function setPartsView(mode) {
  if (mode === "whole") {
    state.colorMode = "original";
    state.explode = 0;
  } else if (mode === "color") {
    state.colorMode = "parts";
  } else if (mode === "explode") {
    state.explode = 0.6;
  }
  applyParts();
  syncPartsView();
}

// 进入拆件区时默认分色视图（拆件间距归零）；在区内手动切换不受影响，离开再回来才回到分色
function defaultPartsView() {
  if (state.colorMode === "parts" && state.explode === 0) return;
  state.colorMode = "parts";
  state.explode = 0;
  applyParts();
  syncPartsView();
}

function syncExportButtons() {
  $$("[data-part-export]").forEach((b) => {
    if (b.dataset.scope === "selected") b.disabled = !(editOn() ? state.edit.selectionArray().length : state.selected);
  });
}

// ---------- 工作台 ----------
function syncToolButtons() {
  $$("[data-tool]").forEach((b) => b.classList.toggle("is-active", b.dataset.tool === state.tool));
  $$("[data-vt]").forEach((b) => {
    const k = b.dataset.vt;
    if (k === "select" || k === "pan") b.classList.toggle("is-active", k === state.nav);
  });
}

function syncBench() {
  const v = viewers.workbench;
  if (!v) return;
  jointApi?.syncScale?.();
  const s = v.sizeMm();
  ["x", "y", "z"].forEach((axis) => {
    const input = $("#size-" + axis);
    if (document.activeElement !== input) input.value = Math.round(s[axis]);
  });
  $("#base-on").checked = state.baseOn;
  $("#base-thickness").value = String(state.baseMm);
}

function closeMenus() {
  $$(".menu-list").forEach((m) => (m.hidden = true));
  $$("[aria-haspopup]").forEach((b) => b.setAttribute("aria-expanded", "false"));
}

function toggleMenu(btn, menu) {
  const open = menu.hidden;
  closeMenus();
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
}

function download(blob, name, info) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  const extra = info
    ? " · " + info.ruleLabel + " · 单位" + info.unitLabel + " · Z 轴朝上 · " + info.triangles.toLocaleString() + " 三角形"
    : "";
  // 只说明文件已生成并交给浏览器下载；浏览器可能拦截连续多次下载
  state.downloads = (state.downloads || 0) + 1;
  const hint = state.downloads > 1 ? "。浏览器可能拦截连续下载，请在地址栏允许该站点下载多个文件" : "";
  toast("已生成并开始下载 " + name + "（" + Math.round(blob.size / 1024) + " KB" + extra + "）" + hint);
}

const STATUS_LABEL = { ready: "就绪", pending: "待处理", awaiting_confirmation: "待确认", running: "进行中", failed: "失败", canceled: "已取消", uncertain: "结果不明" };

function statusLabel(s) {
  return STATUS_LABEL[s] || s || "未知";
}

function showBanner(msg) {
  const el = $("#task-banner");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

// 页面只加载 .glb；其他格式直接拒绝，不猜。
function checkFormat(file, what) {
  if (!/\.glb$/i.test(file || "")) {
    throw new Error("不支持的" + what + "格式：" + (file || "（空）") + "，页面只加载 .glb");
  }
}

// 验证状态：每项写明状态、证据和未验证的部分。
function renderVerification(rows) {
  const ul = $("#verify-list");
  if (!ul) return;
  ul.innerHTML = "";
  const label = { measured: "本地测量", verified: "已验证", unverified: "未验证", failed: "未通过" };
  for (const r of rows) {
    const li = document.createElement("li");
    li.className = "verify-item is-" + r.status;
    const head = document.createElement("div");
    head.className = "verify-head";
    const name = document.createElement("b");
    name.textContent = r.label;
    const st = document.createElement("span");
    st.className = "verify-status";
    st.textContent = label[r.status] || r.status;
    head.append(name, st);
    li.appendChild(head);
    const line = (prefix, text, cls) => {
      const p = document.createElement("p");
      p.className = "verify-line" + (cls ? " " + cls : "");
      p.textContent = prefix + text;
      li.appendChild(p);
    };
    if (r.evidence) line("证据：", r.evidence);
    if (r.result) line("结果：", r.result);
    if (r.unverified) line("未验证：", r.unverified, "is-unverified");
    ul.appendChild(li);
  }
}



function initSpatialInteractions() {
  const root = document.documentElement;
  // 液态光标建得起来就换掉原来的圆环光标；建不起来（没有 WebGL、触屏、减少动态效果）时保留圆环
  const liquidCursor = createLiquidCursor();
  const cursor = liquidCursor ? null : document.querySelector('.spatial-cursor');
  if (liquidCursor) document.querySelector('.spatial-cursor')?.remove();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = window.matchMedia('(pointer: fine)').matches;
  if (!fine) return;
  let tx = 0, ty = 0, x = innerWidth / 2, y = innerHeight / 2;
  const tick = () => {
    x += (tx - x) * 0.16; y += (ty - y) * 0.16;
    if (cursor) cursor.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
    requestAnimationFrame(tick);
  };
  if (!reduce && cursor) tick();
  document.addEventListener('pointermove', (e) => {
    tx = e.clientX; ty = e.clientY;
    const dx = (e.clientX / innerWidth - .5).toFixed(3);
    const dy = (e.clientY / innerHeight - .5).toFixed(3);
    root.style.setProperty('--pointer-x', `${e.clientX}px`);
    root.style.setProperty('--pointer-y', `${e.clientY}px`);
    root.style.setProperty('--pointer-dx', dx);
    root.style.setProperty('--pointer-dy', dy);
  }, { passive: true });
  document.addEventListener('pointerover', (e) => {
    // 只在大面积的可交互区域出现：小按钮和导航文字上不盖圆环
    const target = e.target.closest('.stage-canvas, [data-tilt]');
    if (!target) return;
    cursor?.classList.add('is-hover');
    if (cursor) cursor.querySelector('b').textContent = target.matches('.stage-canvas') ? 'DRAG / ORBIT' : 'EXPLORE';
  });
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget?.closest?.('.stage-canvas, [data-tilt]')) cursor?.classList.remove('is-hover'); });
  const journey = document.querySelector('#journey-space');
  if (journey && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        journey.classList.toggle('is-active', entry.isIntersecting);
        if (entry.isIntersecting) document.body.dataset.homeSection = 'journey';
        else if (window.scrollY < journey.offsetTop - innerHeight * .35) document.body.dataset.homeSection = 'hero';
      }
    }, { threshold: 0.22 });
    observer.observe(journey);
    let progressQueued = false;
    window.addEventListener('scroll', () => {
      if (progressQueued) return;
      progressQueued = true;
      requestAnimationFrame(() => {
        const rect = journey.getBoundingClientRect();
        const span = Math.max(innerHeight + rect.height, 1);
        const progress = Math.max(0, Math.min(1, (innerHeight - rect.top) / span));
        journey.style.setProperty('--journey-progress', progress.toFixed(3));
        progressQueued = false;
      });
    }, { passive: true });
  }
  const stage = document.querySelector('[data-space-stage]');
  const rig = stage?.querySelector('[data-orbit-rig]');
  if (stage && rig) {
    const cards = [...rig.querySelectorAll('.space-node')];
    const slots = [45,135,225,315];
    let phase = 0, drag = null, velocity = 0, raf = 0;
    const paint = () => {
      cards.forEach((card,i) => {
        const rad=(slots[i]+phase)*Math.PI/180;
        const cos=Math.cos(rad), sin=Math.sin(rad);
        const x=sin*260, y=-cos*90, z=-cos*150;
        const inward=sin > 0 ? -13 : 13;
        card.style.transform=`translate(-50%,-50%) translate3d(${x}px,${y}px,${z}px) rotateY(${inward}deg)`;
        card.style.opacity=String(.76+Math.max(0,cos)*.24);
        card.style.zIndex=String(cos < 0 ? 20 + Math.round(z / 100) : 2 + Math.round((cos + 1) * 2));
      });
      rig.style.setProperty('--phase',`${phase}deg`);
    };
    const norm=(v)=>((v%360)+360)%360;
    const animate=()=>{
      phase+=velocity; velocity*=.93;
      if(Math.abs(velocity)<.08){
        cancelAnimationFrame(raf);
        const target=Math.round(phase/90)*90;
        if(!reduce) cards.forEach(card=>{card.style.transition='transform .55s cubic-bezier(.18,.72,.2,1),opacity .4s';});
        phase=target; paint();
        window.setTimeout(()=>cards.forEach(card=>{card.style.transition='';}),600);
        return;
      }
      paint(); raf=requestAnimationFrame(animate);
    };
    paint();
    stage.addEventListener('pointerdown',(e)=>{
      // 桌面端的卡片由 3D 画布自己处理拖拽和点击；这里不能再抢指针捕获，否则画布收不到松开和点击事件
      if(e.target.closest('.space-node') || e.target.closest('.orbit-canvas') || e.button!==0 || reduce) return;
      cancelAnimationFrame(raf); cards.forEach(card=>{card.style.transition='none';});
      drag={x:e.clientX,last:performance.now()}; velocity=0;
      stage.setPointerCapture(e.pointerId); stage.classList.add('is-dragging');
    });
    stage.addEventListener('pointermove',(e)=>{
      if(!drag) return;
      const now=performance.now(),dx=e.clientX-drag.x,dt=Math.max(8,now-drag.last);
      drag.x=e.clientX; drag.last=now; phase+=dx*.28; velocity=dx*.28*(16/dt); paint();
    });
    const release=()=>{if(!drag)return;drag=null;stage.classList.remove('is-dragging');if(!reduce)raf=requestAnimationFrame(animate);else{phase=Math.round(phase/90)*90;paint();}};
    stage.addEventListener('pointerup',release); stage.addEventListener('pointercancel',release);
    stage.addEventListener('keydown',(e)=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();phase+=e.key==='ArrowRight'?90:-90;paint();}});
  }
  document.querySelectorAll('[data-tilt]').forEach((el) => {
    const node = el.matches('.space-node');
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = el.getBoundingClientRect();
      const u = (e.clientX - r.left) / r.width;
      const v = (e.clientY - r.top) / r.height;
      if (node) {
        el.style.setProperty('--light-x', `${u * 100}%`);
        el.style.setProperty('--light-y', `${v * 100}%`);
        el.style.setProperty('--pitch', `${(.5 - v) * 12}deg`);
        el.style.setProperty('--yaw', `${(u - .5) * 16}deg`);
        el.style.setProperty('--shift-x', `${(u - .5) * 10}px`);
        el.style.setProperty('--shift-y', `${(v - .5) * 8}px`);
        return;
      }
      el.style.transform = `perspective(900px) rotateX(${(.5-v)*5}deg) rotateY(${(u-.5)*7}deg) translateY(-3px)`;
    });
    const reset = () => {
      if (!node) el.style.transform = '';
      else for (const key of ['--light-x','--light-y','--pitch','--yaw','--shift-x','--shift-y']) el.style.removeProperty(key);
    };
    el.addEventListener('pointerleave', reset);
    el.addEventListener('pointercancel', reset);
  });
}

// 章节标题进入视口时再浮现；脚本没跑起来时标题默认可见
function initSectionReveal() {
  const sections = $$(".view");
  if (!("IntersectionObserver" in window)) {
    sections.forEach((s) => s.classList.add("is-inview"));
    return;
  }
  document.documentElement.classList.add("js-reveal");
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) e.target.classList.toggle("is-inview", e.isIntersecting);
    },
    { threshold: 0.1 }
  );
  sections.forEach((s) => io.observe(s));
}

function bind() {
  initSpatialInteractions();
  initSectionReveal();
  // 卡片直接滚动到对应区块：01 说出想法 → 创作输入；02 生成 3D → 模型调整；03 智能拆件 → 拆件；04 准备打印 → 打印准备
  const goCreate = () => {
    // 区块顶部的「01 / IDEA」标签贴在标题上方，滚动时留出来
    scrollToEl($(".hero"), { offset: topbarHeight() - 28 });
    setTimeout(() => $("#gen-input")?.focus({ preventScroll: true }), reduceMotion() ? 0 : 450);
  };
  const CARD_TARGETS = {
    create: goCreate,
    play: () => setView("workbench"),
    connect: () => setView("parts"),
    explore: () => {
      syncPrint();
      setView("print");
    },
  };
  document.querySelector("[data-scroll-create]")?.addEventListener("click", goCreate);
  $$("[data-space-node]").forEach((node) => node.addEventListener("click", () => CARD_TARGETS[node.dataset.spaceNode]?.()));
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".menu")) closeMenus();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenus();
  });

  $$("[data-nav]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.preventDefault();
      setView(el.dataset.nav);
    })
  );

  $$("[data-zoom]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = viewers[b.dataset.zoom];
      if (v) v.zoomBy(Number(b.dataset.factor));
    })
  );
  $$("[data-reset]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = viewers[b.dataset.reset];
      if (v) v.resetView(true);
    })
  );
  $$("[data-autorotate]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = viewers[b.dataset.autorotate];
      if (!v) return;
      const on = !v.autoRotate;
      v.setAutoRotate(on);
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
    })
  );

  bindHome();
  bindBench();
  bindParts();
  bindFill();
  bindSegmentEntry();
}

// 打印准备里的「打印用的模型」：只换打印视图的内容，不发起任何调用
function bindFill() {
  $$('[data-mode-slot]').forEach(slot => {
    const group = $(".journey-heading .print-modes").cloneNode(true);
    group.querySelectorAll("small").forEach(el => el.remove());
    slot.replaceWith(group);
  });
  $$("[data-mode-choice]").forEach(b => b.addEventListener("click", () => {
    if (b.dataset.modeChoice !== state.printMode) setPrintMode(b.dataset.modeChoice);
  }));
  $$("[data-print-source]").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.disabled) return;
      setPrintMode(b.dataset.printSource === "model" ? "whole" : "split", b.dataset.printSource);
    })
  );
}

function bindHome() {

  createApi = initCreate({
    toast,
    isSplit: () => state.printMode === "split",
    openTask: (id) => {
      window.location.href = "?task=" + encodeURIComponent(id) + "&height=" + $("#gen-height").value + (state.printMode === "split" ? "#parts" : "#workbench");
    },
  });
  const worksToggle = $("#works-toggle");
  worksToggle.addEventListener("click", () => toggleMenu(worksToggle, $("#works-menu")));
}
function syncSegmentEntry() {}
function bindSegmentEntry() {}

function bindBench() {
  $$("[data-mat]").forEach((b) =>
    b.addEventListener("click", () => {
      state.mat = b.dataset.mat;
      $$("[data-mat]").forEach((x) => x.classList.toggle("is-active", x === b));
      if (viewers.workbench) viewers.workbench.setColorMode(state.mat === "clay" ? "clay" : "original");
    })
  );

  $$("[data-tool]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = viewers.workbench;
      if (!v) return;
      const tool = b.dataset.tool;
      if (tool === "place") {
        v.place();
        toast("已落回地面并摆正");
        return;
      }
      state.tool = tool;
      v.setTool(tool);
      syncToolButtons();
    })
  );

  $$("[data-vt]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = viewers.workbench;
      if (!v) return;
      const k = b.dataset.vt;
      if (k === "select" || k === "pan") {
        state.nav = k;
        v.setNav(k);
        syncToolButtons();
      } else if (k === "fit") {
        v.fit();
      } else if (k === "box") {
        state.box = !state.box;
        v.setBoxVisible(state.box);
        b.classList.toggle("is-active", state.box);
      }
    })
  );



  // 模型列表（由清单生成）
  $("#model-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toggle]");
    if (!btn) return;
    const v = viewers.workbench;
    if (!v) return;
    const key = btn.dataset.toggle;
    if (key === "model") {
      state.modelVisible = !state.modelVisible;
      v.setModelVisible(state.modelVisible);
    } else {
      state.baseVisible = !state.baseVisible;
      v.setBaseVisible(state.baseVisible);
    }
    const item = btn.closest(".model-item");
    const hidden = key === "model" ? !state.modelVisible : !state.baseVisible;
    item.classList.toggle("is-hidden", hidden);
    $("use", btn).setAttribute("href", hidden ? "#i-eye-off" : "#i-eye");
  });

  ["x", "y", "z"].forEach((axis) => {
    const input = $("#size-" + axis);
    input.addEventListener("change", () => {
      const v = viewers.workbench;
      if (!v) return;
      const val = Number(input.value);
      if (!Number.isFinite(val) || val <= 0) {
        input.blur();
        syncBench();
        return;
      }
      v.setSizeMm(axis, val, state.lock);
      syncBench();
    });
    input.addEventListener("blur", () => syncBench());
  });
  $("#lock-ratio").addEventListener("change", (e) => {
    state.lock = e.target.checked;
  });

  $("#base-on").addEventListener("change", (e) => {
    state.baseOn = e.target.checked;
    if (viewers.workbench) viewers.workbench.setBase(state.baseOn, state.baseMm);
  });
  $("#base-thickness").addEventListener("change", (e) => {
    state.baseMm = Number(e.target.value);
    if (viewers.workbench) viewers.workbench.setBase(state.baseOn, state.baseMm);
  });

  const adv = $("#adv-toggle");
  adv.addEventListener("click", () => {
    const open = adv.getAttribute("aria-expanded") !== "true";
    adv.setAttribute("aria-expanded", String(open));
    $("#adv-body").hidden = !open;
  });

  $("#check-btn").addEventListener("click", () => {
    const v = viewers.print;
    if (!v) return toast("当前没有加载模型，无法检查");
    const r = v.check();
    const st = $("#check-status");
    st.classList.toggle("is-ok", r.closed);
    st.classList.toggle("is-warn", !r.closed);
    $("span", st).textContent = r.closed ? "网格封闭" : "未封闭";
    $("#check-text").textContent =
      "三角形 " + r.triangles.toLocaleString() + " · 顶点 " + r.vertices.toLocaleString() +
      " · " + r.sizeMm.x + " × " + r.sizeMm.y + " × " + r.sizeMm.z + " mm · " +
      (r.closed ? "没有发现开放边" : "开放边 " + r.boundaryEdges + " 条，非流形边 " + r.nonManifoldEdges + " 条") +
      "。这是本地数边的结果；壁厚、装配、切片没有验证。";
  });

  const exportToggle = $("#export-toggle");
  exportToggle.addEventListener("click", () => toggleMenu(exportToggle, $("#export-menu")));
  const printExportToggle = $("#print-export-toggle");
  printExportToggle?.addEventListener("click", () => toggleMenu(printExportToggle, $("#print-export-menu")));
  $$("[data-export]").forEach((b) =>
    b.addEventListener("click", async () => {
      closeMenus();
      // 打印准备里的导出用打印视图（跟随「打印用的模型」）；工作台里的导出始终是整体模型
      const inPrint = !!b.closest("#view-print");
      const v = inPrint ? viewers.print : viewers.workbench;
      if (!v) return toast("当前没有加载模型，无法导出");
      const kind = b.dataset.export;
      const rule = b.dataset.rule || "assembly";
      const src = inPrint ? state.printSource || "model" : "model";
      const suffix = src === "model" ? "" : "-" + src;
      try {
        const out = kind === "stl" ? v.exportSTL({ rule }) : await v.exportGLB({ rule });
        download(out.blob, state.taskId + suffix + "." + kind, out.info);
      } catch (err) {
        console.error(err);
        toast("导出失败：" + err.message);
      }
    })
  );
}

function bindParts() {
  $("#parts-list").addEventListener("click", (e) => {
    if (e.target.closest(".part-check")) return;
    const eye = e.target.closest("[data-part-eye]");
    if (eye) {
      const id = eye.dataset.partEye;
      if (state.hidden.has(id)) state.hidden.delete(id);
      else state.hidden.add(id);
      if (state.isolated && state.isolated.includes(id)) state.isolated = null;
      applyParts();
      syncPartsList();
      renderSelected();
      return;
    }
    const pick = e.target.closest("[data-part-select]");
    if (pick) selectPart(pick.dataset.partSelect, { shift: e.shiftKey });
  });

  // 手动编辑模式下的复选框：与画布点选共用同一份选择
  $("#parts-list").addEventListener("change", (e) => {
    const check = e.target.closest("[data-part-check]");
    if (!check || !editOn()) return;
    state.edit.toggle(check.dataset.partCheck);
  });

  $("#parts-show-all").addEventListener("click", () => {
    state.hidden.clear();
    state.isolated = null;
    applyParts();
    syncPartsList();
    renderSelected();
  });

  $$("[data-partview]").forEach((b) => b.addEventListener("click", () => setPartsView(b.dataset.partview)));

  const range = $("#explode-range");
  range.addEventListener("input", () => {
    state.explode = Number(range.value) / 100;
    applyParts();
    syncPartsView();
  });

  const rotate = $("#parts-rotate");
  rotate.addEventListener("click", () => {
    const v = viewers.parts;
    if (!v) return;
    const on = !v.autoRotate;
    v.setAutoRotate(on);
    rotate.classList.toggle("is-on", on);
    rotate.setAttribute("aria-pressed", String(on));
  });
  $("#parts-reset").addEventListener("click", () => {
    const v = viewers.parts;
    if (!v) return;
    v.resetView(true);
  });

  $("#part-name").addEventListener("change", (e) => {
    const id = state.selected;
    if (!id) return;
    const val = e.target.value.trim();
    if (editOn()) {
      state.edit.renamePart(id, val);
      return;
    }
    if (val) state.names[id] = val;
    else delete state.names[id];
    syncPartsList();
    renderSelected();
    toast("Renamed for this session only.");
  });

  $("#part-tool-rename").addEventListener("click", () => {
    if (!state.selected) return toast("先选中一个部件");
    const input = $("#part-name");
    input.focus();
    input.select();
  });
  $("#part-tool-hide").addEventListener("click", () => {
    const id = state.selected;
    if (!id) return toast("先选中一个部件");
    if (state.hidden.has(id)) state.hidden.delete(id);
    else state.hidden.add(id);
    if (state.isolated && state.isolated.includes(id)) state.isolated = null;
    applyParts();
    syncPartsList();
    renderSelected();
  });
  $("#part-tool-isolate").addEventListener("click", () => {
    const id = state.selected;
    if (!id) return toast("先选中一个部件");
    state.isolated = state.isolated && state.isolated.includes(id) ? null : [id];
    applyParts();
    syncPartsList();
    renderSelected();
    if (state.isolated && viewers.parts) viewers.parts.focusPart(id);
    else if (viewers.parts) viewers.parts.resetView(true);
  });

  const exportToggle = $("#parts-export-toggle");
  exportToggle.addEventListener("click", () => toggleMenu(exportToggle, $("#parts-export-menu")));
  $$("[data-part-export]").forEach((b) =>
    b.addEventListener("click", async () => {
      closeMenus();
      const v = viewers.parts;
      if (!v) return toast("当前没有加载模型，无法导出");
      const scope = b.dataset.scope;
      const kind = b.dataset.format;
      const multi = editOn() && state.edit.selectionArray().length > 1;
      const ids = scope === "selected" ? (editOn() ? state.edit.selectionArray() : [state.selected]) : v.partIds().filter((id) => visibleMap()[id]);
      if (!ids.length) return toast("没有可导出的部件");
      const rule = b.dataset.rule || "assembly";
      const index = state.partItems.findIndex((x) => x.id === state.selected);
      const name =
        scope !== "selected"
          ? state.taskId + "-parts." + kind
          : multi
          ? state.taskId + "-selected-" + ids.length + (rule === "single" ? "-landed" : "") + "." + kind
          : state.taskId + "-part-" + index + (rule === "single" ? "-landed" : "") + "." + kind;
      try {
        const opts = { ids, base: false, rule };
        const out = kind === "stl" ? v.exportSTL(opts) : await v.exportGLB(opts);
        download(out.blob, name, out.info);
      } catch (err) {
        console.error(err);
        toast("导出失败：" + err.message);
      }
    })
  );
}

// ---------- 由清单生成界面 ----------
function buildWorksMenu() {
  const menu = $("#works-menu");
  menu.innerHTML = "";
  for (const t of state.index.tasks) {
    const a = document.createElement("a");
    a.className = "menu-item" + (t.id === state.taskId ? " is-current" : "");
    a.href = "?task=" + encodeURIComponent(t.id) + "#" + state.view;
    a.innerHTML = '<svg class="ic"><use href="#i-box"/></svg><span><b data-i18n-skip></b><small></small></span>';
    $("b", a).textContent = t.title;
    $("small", a).textContent =
      (t.parts ? t.parts + " 个部件 · " : "整体模型 · ") +
      (t.status && t.status !== "ready" ? "状态：" + statusLabel(t.status) : t.id === state.taskId ? "当前任务" : "切换到这个任务");
    menu.appendChild(a);
  }
  const d = document.createElement("a");
  d.className = "menu-item";
  d.href = new URL(state.manifest.model.file, state.task.manifestUrl).href;
  d.download = state.taskId + ".glb";
  d.innerHTML = '<svg class="ic"><use href="#i-download"/></svg><span><b>下载当前任务的原始模型</b><small>GLB · ' +
    state.manifest.model.triangles.toLocaleString() + " 三角形</small></span>";
  menu.appendChild(d);
}

function buildModelList() {
  const ul = $("#model-list");
  ul.innerHTML =
    '<li class="model-item is-selected" data-model="model">' +
    '<img class="model-thumb" id="thumb-model-main" alt=""><span class="model-name" data-i18n-skip></span>' +
    '<button class="icon-btn sm" type="button" data-toggle="model" aria-label="显示或隐藏模型"><svg class="ic"><use href="#i-eye"/></svg></button></li>' +
    '<li class="model-item" data-model="base">' +
    '<img class="model-thumb" id="thumb-model-base" alt=""><span class="model-name">圆形底座</span>' +
    '<button class="icon-btn sm" type="button" data-toggle="base" aria-label="显示或隐藏底座"><svg class="ic"><use href="#i-eye"/></svg></button></li>';
  $(".model-name", $('[data-model="model"]')).textContent = state.manifest.title;
  $("#model-count").textContent = "(2)";
  const link = $("#model-parts-link");
  link.hidden = !state.manifest.parts;
  if (state.manifest.parts) {
    link.querySelector("span").textContent = "拆件部件 " + state.manifest.parts.count + " 个";
  }
}

function fillStaticInfo() {
  const m = state.manifest;
  $("#hero-task").textContent = "当前任务 · " + m.title;
  $("#size-note").textContent = m.scale.note + " X 宽 · Y 深 · Z 高。";
  $("#adv-body").innerHTML =
    '<dl class="kv">' +
    "<div><dt>任务</dt><dd>" + m.id + "</dd></div>" +
    "<div><dt>来源</dt><dd>" + (m.source && m.source.tool ? m.source.tool : "—") + "</dd></div>" +
    "<div><dt>来源任务</dt><dd>" + ((m.source && m.source.taskId) || "—") + "</dd></div>" +
    "<div><dt>单位换算</dt><dd>" + m.scale.mmPerUnit + " mm / 单位</dd></div>" +
    "<div><dt>三角形</dt><dd>" + m.model.triangles.toLocaleString() + "</dd></div>" +
    "</dl>" +
    '<p class="note">' + (m.source && m.source.note ? m.source.note : "") + "</p>";

  const steps = (m.steps || [])
    .map((s) => "<div><dt>" + (s.tool || s.step) + "</dt><dd>" + (s.statusLabel || s.status || "未知") + (s.credits ? " · " + s.credits + " 积分" : "") + "</dd></div>")
    .join("");
  $("#adv-body").innerHTML =
    '<dl class="kv">' +
    "<div><dt>任务</dt><dd>" + m.id + "</dd></div>" +
    "<div><dt>状态</dt><dd>" + statusLabel(m.status) + "</dd></div>" +
    "<div><dt>来源</dt><dd>" + (m.source && m.source.tool ? m.source.tool : "—") + "</dd></div>" +
    "<div><dt>来源任务</dt><dd>" + ((m.source && m.source.taskId) || "—") + "</dd></div>" +
    "<div><dt>单位换算</dt><dd>" + m.scale.mmPerUnit + " mm / 单位</dd></div>" +
    "<div><dt>三角形</dt><dd>" + m.model.triangles.toLocaleString() + "</dd></div>" +
    "<div><dt>开放边</dt><dd>" + (m.model.openEdges || 0) + " 条</dd></div>" +
    "</dl>" +
    (steps ? '<dl class="kv">' + steps + "</dl>" : "") +
    '<p class="note">' + (m.source && m.source.note ? m.source.note : "") + "</p>";

  renderVerification(m.verification || []);

  const p = m.parts;
  const empty = !p;
  $("#parts-empty").hidden = !empty;
  $("#parts-list-wrap").hidden = empty;
  $("#explode-range").disabled = empty;
  $("#parts-pill").textContent = empty ? "暂无拆件数据" : p.count + " 个部件 · 原始拆件";
  if (empty) {
    $("#seg-note").textContent = "这个任务还没有拆件数据。";
    syncSegmentEntry();
    return;
  }
  $("#seg-model").textContent = p.params.model || "—";
  $("#seg-gran").textContent = p.params.segmentation_granularity || "—";
  $("#seg-task").textContent = "Robot";
  $("#seg-credits").textContent = "Free demo";
  $("#seg-note").textContent = "Precomputed parts. Check open edges before printing.";
  const tiny = p.items.filter((it) => it.tiny);
  const tinyNote = $("#parts-tiny-note");
  if (tinyNote) {
    tinyNote.hidden = !tiny.length;
    tinyNote.textContent = tiny.length
      ? "有 " + tiny.length + " 个部件被标为极小碎片（最短边小于 " + p.tinyRule.minSizeMm + " mm 或三角形不超过 " + p.tinyRule.maxTriangles + " 个）：只提示，不会自动删除。"
      : "";
  }
}

function ensurePartsPreview() {}

function buildThumbs() {
  const task = state.task;
  const front = task.frontDir;
  const scene = task.model.root;
  const imageUrl = (name) => new URL("../tasks/" + encodeURIComponent(state.taskId) + "/" + name, location.href).href;
  const idea = $("#thumb-idea");
  const ref = "model-preview.webp";
  if (ref) { idea.src = imageUrl(ref); idea.onerror = () => { idea.onerror = null; idea.src = textThumb(state.manifest.source?.input || $("#gen-input")?.value || t("从一句话开始")); }; }
  else idea.src = textThumb(state.manifest.source?.input || $("#gen-input")?.value || t("从一句话开始"));
  const hero = snapshot(scene, { mode: "color", size: 512, front, fit: 1.08 });
  $("#print-card-img").src = snapshot(scene, { mode: "clay", size: 512, front, right: 0.62, up: 0.3, fit: 1.12 });
  $("#thumb-hero").src = hero;
  $("#thumb-model").src = snapshot(scene, { mode: "color", size: 512, front });
  $("#thumb-print").src = $("#print-card-img").src;
  const parts = $("#thumb-parts");
  parts.src = imageUrl("segment-preview.webp");
  parts.onerror = () => { parts.onerror = null; parts.src = $("#thumb-model").src; };
  const main = $("#thumb-model-main");
  if (main) main.src = snapshot(scene, { mode: "color", size: 128, front, right: 0, up: 0.15, fit: 1.08 });
  $("#thumb-model-base").src = snapshot(makeBaseMesh("cream"), { mode: "color", size: 128, right: 0.4, up: 0.55, fit: 1.05 });
}

function textThumb(text) {
  const canvas = document.createElement("canvas"); canvas.width = 512; canvas.height = 512;
  const ctx = canvas.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 512, 512); g.addColorStop(0, "#182345"); g.addColorStop(1, "#564987"); ctx.fillStyle = g; ctx.fillRect(0, 0, 512, 512);
  const quote = String(text || t("从一句话开始")).replace(/\s+/g, " ").trim();
  ctx.fillStyle = "rgba(255,255,255,.88)"; ctx.font = "500 35px -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif";
  const chars = [...quote]; let line = "", y = 180, lines = 0;
  for (const ch of chars) { if (ctx.measureText(line + ch).width > 410) { ctx.fillText(line, 50, y); line = ""; y += 52; lines++; if (lines >= 4) break; } line += ch; }
  if (lines < 4 && line) ctx.fillText(line, 50, y);
  if (lines >= 4 || chars.join("").length > 80) ctx.fillText("…", 50, Math.min(390, y + 52));
  return canvas.toDataURL("image/png");
}

// 非 ready 状态（待处理 / 进行中 / 失败 / 已取消）：不读清单、不加载模型，只说明当前状态。
function renderNotReady(entry, status) {
  const label = statusLabel(status);
  const waiting = status === "pending" || status === "running" || status === "awaiting_confirmation";
  const why = waiting ? "清单还没有生成" : "这个任务没有可用的清单，已成功的阶段文件保留在任务目录里";
  showBanner(
    "任务「" + entry.title + "」当前状态：" + label + "。" + why +
      "，页面不读取清单，也不加载模型；等状态变成「就绪」后刷新页面。"
  );
  document.body.classList.add("is-notready");
  const hero = $("#hero-task");
  if (hero) hero.textContent = "当前任务 · " + entry.title + "（" + label + "）";
  $$(".stage-loading").forEach((el) => {
    el.textContent = "任务状态：" + label + "，没有加载模型";
  });
  const menu = $("#works-menu");
  menu.innerHTML = "";
  for (const t of state.index.tasks) {
    const a = document.createElement("a");
    a.className = "menu-item" + (t.id === entry.id ? " is-current" : "");
    a.href = "?task=" + encodeURIComponent(t.id) + "#" + state.view;
    a.innerHTML = '<svg class="ic"><use href="#i-box"/></svg><span><b data-i18n-skip></b><small></small></span>';
    $("b", a).textContent = t.title;
    $("small", a).textContent = "状态：" + statusLabel(t.status || "ready");
    menu.appendChild(a);
  }
  window.addEventListener("hashchange", () => {
    const h = viewFromHash();
    if (h && h !== state.view) setView(h, { fromHash: true });
  });
  window.workshop = { state, viewers, get task() { return state.task; } };
}

// 首屏底部提示：默认「SCROLL DOWN ↓」，悬停某张卡片时变成「点击进入 · 卡片标题」
function initSpaceHint() {
  const hint = $(".space-hint");
  const spans = hint ? $$(".space-hint span") : [];
  if (spans.length < 2) return () => {};
  const show = (index) => {
    const titles = $$(".space-node .node-copy strong").map((el) => el.textContent.trim());
    const title = titles[index];
    spans[0].textContent = title ? "点击进入" : "SCROLL DOWN";
    spans[1].textContent = title || "↓";
    spans[1].classList.toggle("is-arrow", !title); // 没有悬停时第二个位置是向下箭头
    hint.classList.toggle("is-active", !!title);
  };
  // 窄屏下卡片是 DOM 按钮、3D 画布不参与悬停，这里补上悬停和键盘聚焦
  $$(".space-node").forEach((card, i) => {
    card.addEventListener("pointerenter", () => show(i));
    card.addEventListener("pointerleave", () => show(-1));
    card.addEventListener("focus", () => show(i));
    card.addEventListener("blur", () => show(-1));
  });
  return show;
}

async function init() {
  const intro = createIntro();
  bind();
  let savedMode;
  try { savedMode = sessionStorage.getItem(modeKey); } catch { /* 隐私模式 */ }
  setPrintMode(savedMode === "split" || ["parts", "fill"].includes(viewFromHash()) ? "split" : "whole");
  setView(viewFromHash() || state.view, { instant: true });
  syncToolButtons();
  window.addEventListener("resize", () => {
    syncTopbarHeight();
    queueViewSync();
  });
  window.addEventListener("scroll", queueViewSync, { passive: true });
  try {
    state.index = await loadTaskIndex("../tasks/index.json");
    const wanted = taskIdFromUrl() || state.index.default || state.index.tasks[0].id;
    const entry = state.index.tasks.find((t) => t.id === wanted) || state.index.tasks[0];
    state.taskId = entry.id;
    const entryStatus = entry.status || "ready";
    if (entryStatus !== "ready") {
      renderNotReady(entry, entryStatus);
      intro.dismiss();
      return;
    }
    const manifestUrl = new URL("../" + entry.manifest, window.location.href).href;
    state.manifest = alignManifest(await fetchJSON(manifestUrl));
    const height = Number(new URLSearchParams(location.search).get('height'));
    if (Number.isInteger(height) && height >= 20 && height <= 500) {
      const {scale,model,parts} = state.manifest;
      const ratio = height / scale.heightMm;
      scale.mmPerUnit *= ratio;
      scale.heightMm = height;
      for (const item of [model,...parts.items]) {
        for (const axis of ['x','y','z']) item.sizeMm[axis] *= ratio;
      }
      $('#gen-height').value = height;
    }
    if (state.manifest.status && state.manifest.status !== "ready") {
      renderNotReady(entry, state.manifest.status);
      intro.dismiss();
      return;
    }
    checkFormat(state.manifest.model && state.manifest.model.file, "模型");
    if (state.manifest.parts && state.manifest.parts.file) checkFormat(state.manifest.parts.file, "部件");
    state.task = await loadTask(state.manifest, manifestUrl);
    state.partItems = state.manifest.parts ? state.manifest.parts.items : [];

    buildWorksMenu();
    buildModelList();
    renderPartsList();
    fillStaticInfo();
    buildThumbs();

    const showSpaceHint = initSpaceHint();
    orbitShowcase = new OrbitShowcase({
      container: $("[data-orbit-canvas]"),
      content: state.task.model,
      front: state.task.frontDir,
      onSelect: (key) => document.querySelector(`[data-space-node="${key}"]`)?.click(),
      onHover: (index) => showSpaceHint(index),
    });
    viewers.home = new TaskViewer({
      container: $("#hero-canvas"),
      task: state.task,
      content: state.task.model,
      view: "home",
      pedestal: true,
      autoRotate: true,
    });
    viewers.workbench = new TaskViewer({
      container: $("#bench-canvas"),
      task: state.task,
      content: state.task.model,
      view: "workbench",
      grid: true,
      dims: $("#bench-dims"),
      axes: $("#bench-axes"),
      onChange: () => {
        syncBench();
        syncPrint();
      },
    });
    viewers.print = new TaskViewer({
      container: $("#print-canvas"),
      task: state.task,
      content: state.task.model,
      view: "print",
      grid: true,
    });
    viewers.print.setColorMode("clay");
    viewers.fill = new TaskViewer({
      container: $("#fill-canvas"),
      task: state.task,
      content: state.task.parts || state.task.model,
      view: "fill",
      grid: true,
      fitMargin: 1.75,
    });
    viewers.parts = new TaskViewer({
      container: $("#parts-canvas"),
      task: state.task,
      content: state.task.parts || state.task.model,
      view: "parts",
      grid: true,
      fitMargin: 1.75,
      pickable: true,
      onPick: (id, info) => selectPart(id, info),
    });
    viewers.workbench.setNav(state.nav);
    viewers.workbench.setTool(state.tool, true);
    viewers.workbench.setBase(state.baseOn, state.baseMm);
    viewers.workbench.resetView(false);
    syncBench();
    syncPrint();
    viewers.print.resetView(false);
    applyPrintSource(defaultPrintSource());
    jointApi = initJoints({ state, viewers, download, toast, applyPrintSource });

    syncToolButtons();

    applyParts();
    syncPartsList();
    syncPartsView();
    renderSelected();
    syncExportButtons();
    setView(viewFromHash() || state.view, { instant: true });
    syncActiveViews();
    window.addEventListener("hashchange", () => {
      const h = viewFromHash();
      if (h && h !== state.view) setView(h, { fromHash: true });
    });
    window.workshop = { state, viewers, get task() { return state.task; }, edit: state.edit, orbit: orbitShowcase, joints: jointApi, contacts: contactsApi };
    intro.markReady();
    // 幕布揭开的那一刻才让模型和四张卡片入场
    await intro.finished;
    if (intro.active) orbitShowcase?.playIntro();
    document.body.classList.add("is-ready");
  } catch (err) {
    console.error(err);
    intro.dismiss();
    showBanner("任务加载失败：" + err.message);
    $$(".stage-loading").forEach((el) => {
      el.textContent = "加载失败：" + err.message;
    });
  }
}

init();
