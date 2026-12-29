// 双语切换：中文是原文，英文是译文。
//
// 业务代码里的中文原样保留，这里在 DOM 层把文本节点和几个属性换成当前语言，
// 并监听之后插入或改写的节点，所以脚本生成的菜单、提示、状态文字也会跟着切换。
// 译文集中在 i18n-en.js：整段文字按原文精确匹配；带变量的句子用整句模式；
// 用「·」「、」拼起来的列表逐段翻译；夹在句子里的单位和短语用片段模式。
// 翻不出来的原文保持中文，不会被改坏。
import { EN, FULL, FRAG, PUNCT } from "./i18n-en.js";

const STORE_KEY = "workshop.lang";
const ZH = /[\u4e00-\u9fff]/;
const ATTRS = ["placeholder", "aria-label", "title", "alt"];
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TITLE", "TEXTAREA", "CODE", "PRE"]);
const SPLITTERS = [" · ", "、"];
const HERO_TAG = { zh: '"01 / IDEA · 说出想法"', en: '"01 / IDEA · SAY IT"' };

let lang = "zh";
let started = false;
let originalTitle = "";
const textRec = new WeakMap();
const attrRec = new WeakMap();
const listeners = new Set();

const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
const collapse = (text) => text.replace(/\s+/g, " ").trim();

function matchExact(text) {
  if (has(EN, text)) return EN[text];
  const flat = collapse(text);
  if (flat !== text && has(EN, flat)) return EN[flat];
  return null;
}

function matchFull(text, use) {
  const flat = collapse(text);
  for (const entry of FULL) {
    const m = entry[0].exec(flat);
    if (!m) continue;
    const opts = entry[2] || {};
    if (typeof opts.fn === "function") return opts.fn(m, (s) => translateIn(s, use));
    const raw = opts.raw || [];
    return entry[1].replace(/\$(\d+)/g, (all, n) => {
      const i = Number(n);
      if (i < 1 || i >= m.length || m[i] === undefined) return "";
      return raw.includes(i) ? m[i] : translateIn(m[i], use);
    });
  }
  return null;
}

// 用「·」「、」拼起来的列表：逐段精确 / 整句翻译，翻不动的段保持原文。
function matchSplit(text, use) {
  for (const sep of SPLITTERS) {
    if (!text.includes(sep)) continue;
    const parts = text.split(sep);
    if (parts.length < 2) continue;
    const out = parts.map((part) => {
      const hit = matchExact(part);
      return hit === null ? matchFull(part, use) : hit;
    });
    if (out.some((part, i) => part !== null && part !== parts[i])) {
      return out.map((part, i) => (part === null ? parts[i] : part)).join(sep === "、" ? ", " : sep);
    }
  }
  return null;
}

function matchFrag(text) {
  const flat = collapse(text);
  let out = flat;
  let touched = false;
  for (const [re, tpl] of FRAG) {
    const next = out.replace(re, tpl);
    if (next !== out) { out = next; touched = true; }
  }
  if (!touched) return null;
  for (const [re, tpl] of PUNCT) out = out.replace(re, tpl);
  return out.replace(/\s+([.,;:)\]])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

// 翻译一段原文；当前是中文或原文没有中文时原样返回。
// 第二个参数只在核对译文时用：指定按哪种语言翻，不改当前语言。
function translateIn(text, use) {
  if (typeof text !== "string" || !text || use === "zh" || !ZH.test(text)) return text;
  const hit = matchExact(text) ?? matchFull(text, use) ?? matchSplit(text, use) ?? matchFrag(text);
  return hit === null || hit === undefined ? text : hit;
}

export function translate(text, as) {
  return translateIn(text, as === "en" || as === "zh" ? as : lang);
}

export const t = translate;

export function getLang() {
  return lang;
}

function renderSpaced(src) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(src);
  if (!m) return src;
  const core = m[2];
  if (!core || !ZH.test(core)) return src;
  const next = translate(core);
  return next === core ? src : m[1] + next + m[3];
}

function isSkipped(node) {
  let el = node && node.nodeType === 1 ? node : node ? node.parentElement : null;
  while (el) {
    if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-skip") || el.isContentEditable) return true;
    el = el.parentElement;
  }
  return false;
}

function applyText(node) {
  let rec = textRec.get(node);
  const cur = node.nodeValue;
  if (!rec || rec.out !== cur) { rec = { src: cur, out: null }; textRec.set(node, rec); }
  const next = lang === "zh" ? rec.src : renderSpaced(rec.src);
  rec.out = next;
  if (next !== cur) node.nodeValue = next;
}

function applyAttr(el, name) {
  const cur = el.getAttribute(name);
  if (cur === null) return;
  let recs = attrRec.get(el);
  if (!recs) { recs = {}; attrRec.set(el, recs); }
  let rec = recs[name];
  if (!rec || rec.out !== cur) rec = recs[name] = { src: cur, out: null };
  const next = lang === "zh" ? rec.src : translate(rec.src);
  rec.out = next;
  if (next !== cur) el.setAttribute(name, next);
}

function applyTree(root) {
  if (!root) return;
  if (root.nodeType === 3) {
    if (!isSkipped(root)) applyText(root);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) {
    if (isSkipped(root)) return;
    for (const name of ATTRS) if (root.hasAttribute(name)) applyAttr(root, name);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) { return isSkipped(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
  });
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeType === 3) applyText(node);
    else for (const name of ATTRS) if (node.hasAttribute(name)) applyAttr(node, name);
  }
}

function onMutations(records) {
  for (const rec of records) {
    if (rec.type === "characterData") {
      if (!isSkipped(rec.target)) applyText(rec.target);
      continue;
    }
    if (rec.type === "attributes") {
      if (!isSkipped(rec.target)) applyAttr(rec.target, rec.attributeName);
      continue;
    }
    for (const node of rec.addedNodes) applyTree(node);
  }
}

function syncButtons() {
  for (const btn of document.querySelectorAll("[data-lang]")) {
    const on = btn.dataset.lang === lang;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function applyDocument() {
  const root = document.documentElement;
  root.lang = lang === "en" ? "en" : "zh-CN";
  root.dataset.lang = lang;
  if (originalTitle) document.title = lang === "en" ? translate(originalTitle) : originalTitle;
  root.style.setProperty("--hero-tag", HERO_TAG[lang]);
  applyTree(document.body || root);
  syncButtons();
}

function readStored() {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return v === "en" || v === "zh" ? v : null;
  } catch (e) {
    return null;
  }
}

export function setLang(next) {
  if (next !== "en" && next !== "zh") return;
  const changed = next !== lang;
  lang = next;
  try { localStorage.setItem(STORE_KEY, lang); } catch (e) { /* 隐私模式下可能不可用 */ }
  applyDocument();
  if (!changed) return;
  for (const fn of listeners) {
    try { fn(lang); } catch (err) { console.error(err); }
  }
  window.dispatchEvent(new CustomEvent("workshop:langchange", { detail: { lang } }));
}

// 语言切换时回调（画布贴图等不在 DOM 里的文字用）。
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 页面脚本起来之前就把开场幕布和首屏换成记住的语言。
export function initI18n() {
  if (started) return;
  started = true;
  lang = readStored() || "en";
  originalTitle = document.title || "";
  applyDocument();
  const observer = new MutationObserver(onMutations);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
  document.addEventListener("click", (event) => {
    const btn = event.target && event.target.closest ? event.target.closest("[data-lang]") : null;
    if (btn) setLang(btn.dataset.lang);
  });
}

function pathOf(el) {
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 4) {
    const cls = typeof cur.className === "string" && cur.className.trim() ? "." + cur.className.trim().split(/\s+/)[0] : "";
    parts.unshift(cur.tagName.toLowerCase() + (cur.id ? "#" + cur.id : "") + cls);
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}

// 英文界面下还留着中文的文本和属性：改完译文后用它核对漏译。
export function missing() {
  const out = [];
  const walk = (node) => {
    if (node.nodeType === 3) {
      if (ZH.test(node.nodeValue)) out.push({ kind: "text", value: node.nodeValue.trim(), path: pathOf(node.parentElement) });
      return;
    }
    if (node.nodeType !== 1 || isSkipped(node)) return;
    for (const name of ATTRS) {
      const v = node.getAttribute(name);
      if (v && ZH.test(v)) out.push({ kind: name, value: v, path: pathOf(node) });
    }
    for (const child of node.childNodes) walk(child);
  };
  if (document.body) walk(document.body);
  return out;
}
