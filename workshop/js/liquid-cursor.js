// 主页的液态光标：一团有惯性的液体跟着指针走，身后拖一条液带。
// 透过液体看到的是页面本身：头部是一颗把内容放大、扭曲的液滴，液带是磨砂的；
// 边缘光和高光由 WebGL 画布画，和开场幕布用的是同一个引擎。
import { createLiquid, LIQUID_MAX_NODES, LIQUID_SURFACE } from "./liquid.js";

const NS = "http://www.w3.org/2000/svg";

// 液滴的位移贴图：红、绿两个通道各存一个方向的偏移，128 是不动。
// 中心轻微放大、越靠边弯得越厉害，最外沿留一圈细细的镜像，像一滴水。
// LENS_K 是整幅贴图能表示的最大偏移（相对液滴边长），位移的精度由它决定。
const LENS_K = 0.36;
function lensMap() {
  const size = 128;
  const half = size / 2;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const t = Math.min(1, Math.hypot(dx, dy));
      const s = 0.12 * t + 0.2 * t * t * t; // 往中心收的比例
      const i = (y * size + x) * 4;
      img.data[i] = Math.round(255 * (0.5 - (s * dx) / (2 * LENS_K)));
      img.data[i + 1] = Math.round(255 * (0.5 - (s * dy) / (2 * LENS_K)));
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

// 建不起来（触屏、减少动态效果、没有 WebGL）就返回 null，主页保留原来的圆环光标。
export function createLiquidCursor() {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(pointer: fine)").matches;
  if (reduce || !fine) return null;

  // 主页光标要低调：整团缩到 0.55 倍（移动时液滴约 27 像素，停下约 22 像素），
  // 液带从 18 节减到 11 节，指针一停收得更快；开场幕布不传这些参数，保持原样。
  const liquid = createLiquid({ className: "liquid-cursor liquid-shine", idle: 0.8, size: 0.55, chain: 11, drain: 2.4 });
  if (!liquid) return null;

  // 滤镜和遮罩放在一个零尺寸的 SVG 里：
  //   liquid-lens-filter 把液滴背后的内容按贴图挪位；
  //   liquid-mask 用一圈圈带柔边的圆拼出液带的形状，头部留一个洞给液滴。
  const defs = document.createElementNS(NS, "svg");
  defs.setAttribute("class", "liquid-defs");
  defs.setAttribute("aria-hidden", "true");
  defs.setAttribute("width", "0");
  defs.setAttribute("height", "0");
  defs.innerHTML =
    "<defs>" +
    '<radialGradient id="liquid-soft"><stop offset="0" stop-color="#fff"/><stop offset=".45" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>' +
    '<filter id="liquid-lens-filter" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">' +
    '<feImage href="' + lensMap() + '" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map"/>' +
    '<feDisplacementMap in="SourceGraphic" in2="map" scale="40" xChannelSelector="R" yChannelSelector="G"/>' +
    "</filter>" +
    '<mask id="liquid-mask" maskUnits="objectBoundingBox" x="0" y="0" width="1" height="1">' +
    '<g class="liquid-blobs"></g><circle class="liquid-hole" r="0" fill="#000"/>' +
    "</mask>" +
    "</defs>";

  const lens = document.createElement("div");
  lens.className = "liquid-cursor liquid-lens";
  if (window.CSS && CSS.supports("backdrop-filter", "url(#liquid-lens-filter)")) lens.classList.add("is-refract");
  const frost = document.createElement("div");
  frost.className = "liquid-cursor liquid-frost";
  const label = document.createElement("div");
  label.className = "liquid-cursor liquid-label";
  document.body.append(defs, lens, frost, liquid.el, label);

  const blobs = defs.querySelector(".liquid-blobs");
  const circles = [];
  for (let i = 0; i < LIQUID_MAX_NODES; i++) {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("fill", "url(#liquid-soft)");
    c.setAttribute("r", "0");
    blobs.appendChild(c);
    circles.push(c);
  }
  const hole = defs.querySelector(".liquid-hole");
  const shift = defs.querySelector("feDisplacementMap");
  const root = document.documentElement;

  let last = 0;
  let shown = false;
  let scale = 1; // 头部液滴的放大倍数：悬停在大块可交互区域上时变大
  let hover = null;

  function fit() {
    liquid.resize(window.innerWidth, window.innerHeight, Math.min(window.devicePixelRatio || 1, 1.5));
  }
  fit();
  window.addEventListener("resize", fit);

  window.addEventListener(
    "pointermove",
    (event) => {
      liquid.pointer(event.clientX, event.clientY, performance.now());
    },
    { passive: true }
  );

  // 提示文字只在大面积的可交互区域出现：小按钮和导航文字上不显示
  document.addEventListener("pointerover", (event) => {
    hover = event.target.closest?.(".stage-canvas, [data-tilt]") || null;
    if (hover) label.textContent = hover.matches(".stage-canvas") ? "DRAG / ORBIT" : "EXPLORE";
    label.classList.toggle("is-on", !!hover);
  });

  function paint(now) {
    liquid.draw(now);
    const list = liquid.list;
    const n = list.length;
    if (!n) {
      lens.style.width = lens.style.height = "0px";
      frost.style.width = frost.style.height = "0px";
      return;
    }
    const head = list[0];
    const hr = head.r * LIQUID_SURFACE; // 头部液面半径
    // 头部液滴：把背后的内容放大、扭曲
    const size = hr * 2;
    lens.style.transform = "translate3d(" + (head.x - hr).toFixed(1) + "px, " + (head.y - hr).toFixed(1) + "px, 0)";
    lens.style.width = lens.style.height = size.toFixed(1) + "px";
    shift.setAttribute("scale", (size * LENS_K).toFixed(1)); // 贴图里 128 对应不挪动
    label.style.transform = "translate3d(" + (head.x + hr + 10).toFixed(1) + "px, " + head.y.toFixed(1) + "px, 0) translateY(-50%)";
    if (n < 2) {
      frost.style.width = frost.style.height = "0px";
      return;
    }
    // 液带：磨砂。元素只盖住液带的范围，遮罩里的圆相对元素左上角定位
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      x0 = Math.min(x0, p.x - p.r * 0.6);
      y0 = Math.min(y0, p.y - p.r * 0.6);
      x1 = Math.max(x1, p.x + p.r * 0.6);
      y1 = Math.max(y1, p.y + p.r * 0.6);
    }
    x0 = Math.floor(x0) - 2;
    y0 = Math.floor(y0) - 2;
    x1 = Math.ceil(x1) + 2;
    y1 = Math.ceil(y1) + 2;
    frost.style.transform = "translate3d(" + x0 + "px, " + y0 + "px, 0)";
    frost.style.width = x1 - x0 + "px";
    frost.style.height = y1 - y0 + "px";
    for (let i = 0; i < LIQUID_MAX_NODES; i++) {
      const c = circles[i];
      const p = list[i];
      if (!p) {
        c.setAttribute("r", "0");
        continue;
      }
      c.setAttribute("cx", (p.x - x0).toFixed(1));
      c.setAttribute("cy", (p.y - y0).toFixed(1));
      c.setAttribute("r", (p.r * 0.58).toFixed(1)); // 圆更大、柔边更宽：相邻两节融成一条没有分节的带
    }
    hole.setAttribute("cx", (head.x - x0).toFixed(1));
    hole.setAttribute("cy", (head.y - y0).toFixed(1));
    hole.setAttribute("r", Math.max(0, hr - 1).toFixed(1));
  }

  function frame(now) {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    // 开场幕布还在时不显示：幕布上有自己的液体
    const blocked = !!document.getElementById("intro-curtain") || root.classList.contains("intro-fly");
    if (blocked) {
      if (shown) {
        shown = false;
        root.classList.remove("liquid-on");
        liquid.reset();
        liquid.clear();
      }
    } else {
      if (!shown) {
        shown = true;
        root.classList.add("liquid-on");
        liquid.reset();
      }
      scale += ((hover ? 1.12 : 1) - scale) * Math.min(1, dt * 8); // 悬停时只略微变大，不遮住操作区域
      liquid.step(now, dt, false, scale);
      paint(now);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return { el: liquid.el };
}
