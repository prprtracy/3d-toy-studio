// 开场：电影感的氛围动画 → 「让灵感，进入现实」→ 「点击进入」→ 揭开幕布。
// 每次打开都播。
// 系统开启「减少动态效果」时不播，直接进首页。
import { createLiquid } from "./liquid.js";

const LINE_AT = 1500; // 句子出现
const BUTTON_AT = 2900; // 按钮出现
const LEAVE_MS = 1000; // 幕布揭开时长（加载失败等情况下直接淡出）
const FLY_MS = 3400; // 点击进入后镜头穿过幕布的时长
const FADE_AT = 0.46; // 镜头走到这个进度时幕布开始变透明，页面入场动画同时启动
const PAGE_ZOOM = 1.12; // 幕布后面的页面从略大收到正常，像镜头落定

// 体积光束：从画面上方偏左的光源往下散开。a 是偏离竖直的角度，len 和 wid 按屏幕长边算
const BEAMS = [
  { a: -0.44, len: 1.25, wid: 0.16, alpha: 0.23, sway: 0.05, sp: 0.11, ph: 0.2, tint: 0 },
  { a: -0.21, len: 1.45, wid: 0.24, alpha: 0.3, sway: 0.04, sp: 0.08, ph: 1.7, tint: 0 },
  { a: 0.03, len: 1.35, wid: 0.13, alpha: 0.21, sway: 0.06, sp: 0.13, ph: 3.1, tint: 1 },
  { a: 0.25, len: 1.3, wid: 0.21, alpha: 0.25, sway: 0.05, sp: 0.09, ph: 4.4, tint: 0 },
  { a: 0.47, len: 1.2, wid: 0.15, alpha: 0.17, sway: 0.04, sp: 0.12, ph: 5.6, tint: 1 },
];

// 一道柔边光束：横向是高斯（中间亮、两边柔），纵向靠近光源最亮、越远越淡
function makeBeamSprite(rgb) {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 512;
  const g = c.getContext("2d");
  const across = g.createLinearGradient(0, 0, c.width, 0);
  for (let i = 0; i <= 12; i++) {
    const x = i / 12;
    const v = Math.exp(-Math.pow((x - 0.5) / 0.2, 2));
    across.addColorStop(x, "rgba(" + rgb + ", " + v.toFixed(3) + ")");
  }
  g.fillStyle = across;
  g.fillRect(0, 0, c.width, c.height);
  g.globalCompositeOperation = "destination-in";
  const along = g.createLinearGradient(0, 0, 0, c.height);
  along.addColorStop(0, "rgba(0, 0, 0, 0)");
  along.addColorStop(0.1, "rgba(0, 0, 0, 1)");
  along.addColorStop(0.6, "rgba(0, 0, 0, 0.42)");
  along.addColorStop(1, "rgba(0, 0, 0, 0)");
  g.fillStyle = along;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

// 失焦的散景光斑：中间平、边缘稍亮
function makeBokehSprite(rgb) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(" + rgb + ", 0.5)");
  grad.addColorStop(0.72, "rgba(" + rgb + ", 0.46)");
  grad.addColorStop(0.88, "rgba(" + rgb + ", 0.62)");
  grad.addColorStop(1, "rgba(" + rgb + ", 0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return c;
}

// 胶片颗粒：黑白两种噪点，各带一点透明度
function makeGrainTile() {
  const size = 192;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random();
    const light = v > 0.5;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = light ? 255 : 0;
    img.data[i + 3] = Math.round(Math.abs(v - 0.5) * 2 * (light ? 16 : 26));
  }
  g.putImageData(img, 0, 0);
  return c;
}

// 光里的浮尘：多数又小又远，少数稍近带一圈光
function makeMote() {
  const far = Math.random() < 0.7;
  return {
    x: Math.random(),
    y: Math.random(),
    vx: 0.006 + Math.random() * 0.016,
    vy: -(0.008 + Math.random() * 0.024), // 整体缓缓往上
    r: far ? 0.5 + Math.random() * 0.7 : 1.0 + Math.random() * 1.1,
    a: far ? 0.25 + Math.random() * 0.35 : 0.4 + Math.random() * 0.4,
    tw: 0.5 + Math.random() * 1.4,
    tp: Math.random() * Math.PI * 2,
    depth: far ? 0.3 : 0.7, // 视差强度：越近偏移越多
    rgb: Math.random() < 0.3 ? "184, 208, 255" : "214, 198, 255",
  };
}

// 贴近镜头、完全失焦的大光斑
function makeBokeh() {
  return {
    x: Math.random(),
    y: Math.random(),
    vx: (Math.random() - 0.5) * 0.006,
    vy: -(0.002 + Math.random() * 0.006),
    r: 16 + Math.random() * 44, // 按 720 高的基准，实际会随屏幕高度缩放
    a: 0.04 + Math.random() * 0.07,
    tw: 0.2 + Math.random() * 0.5,
    tp: Math.random() * Math.PI * 2,
    tint: Math.random() < 0.3 ? 1 : 0,
  };
}

export function createIntro() {
  const root = document.querySelector("#intro-curtain");
  const active = !!root && document.documentElement.classList.contains("intro-hold");
  let settle = () => {};
  const finished = new Promise((resolve) => {
    settle = resolve;
  });
  if (!active) {
    settle();
    return { active: false, finished, markReady() {}, dismiss() {} };
  }

  window.__introTaken = true;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const button = root.querySelector(".intro-enter");
  const canvas = root.querySelector(".intro-mist");
  const ctx = canvas.getContext("2d");
  const liquid = reduce ? null : createLiquid({ scene: canvas, insertAfter: canvas, className: "intro-warp" }); // 液态折射层；建不起来就没有鼠标动效
  const timers = [];
  const motes = Array.from({ length: 90 }, makeMote);
  const bokeh = Array.from({ length: 14 }, makeBokeh);
  const beamSprites = [makeBeamSprite("206, 190, 255"), makeBeamSprite("170, 200, 255")];
  const bokehSprites = [makeBokehSprite("196, 176, 255"), makeBokehSprite("150, 208, 236")];
  const grain = ctx.createPattern(makeGrainTile(), "repeat");
  const startedAt = performance.now();
  let raf = 0;
  let last = 0;
  let w = 0;
  let h = 0;
  let dpr = 1;
  let ready = false;
  let showingButton = false;
  let lifted = false;
  let flying = false; // 正在穿过幕布
  let flyStart = 0;
  let pointer = null;
  let camX = 0; // 镜头视差，缓动跟随指针
  let camY = 0;
  let frame = 0;
  let grainX = 0;
  let grainY = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = canvas.clientWidth || window.innerWidth;
    h = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (liquid) liquid.resize(w, h, dpr);
  }

  // 指针移动：记下位置（镜头视差用），并交给液体引擎
  function onPointer(event) {
    if (lifted) return;
    const now = performance.now();
    pointer = { x: event.clientX, y: event.clientY, t: now };
    liquid?.pointer(event.clientX, event.clientY, now);
  }

  function paint(now, dt, full) {
    const t = now / 1000;
    // 画面慢慢亮起来；镜头一直很慢地往前推；指针移动时镜头微微偏一点
    const grow = full ? 1 : 0.3 + 0.7 * Math.min(1, (now - startedAt) / 1400);
    const push = full ? 1.04 : 1 + 0.09 * Math.min(1, (now - startedAt) / 26000);
    // 点击进入后镜头穿过幕布：fly 是进度，fe 是缓入缓出后的进度
    const fly = flying ? Math.min(1, (now - flyStart) / FLY_MS) : 0;
    const fe = fly < 0.5 ? 4 * fly * fly * fly : 1 - Math.pow(-2 * fly + 2, 3) / 2;
    if (flying) {
      // 幕布后半段变透明；页面跟着镜头一起落定，从略大收到正常
      const fade = Math.min(1, Math.max(0, (fly - FADE_AT) / (1 - FADE_AT)));
      root.style.opacity = (1 - fade * fade * (3 - 2 * fade)).toFixed(4);
      const zoom = PAGE_ZOOM - (PAGE_ZOOM - 1) * fe;
      document.documentElement.style.setProperty("--intro-zoom", zoom.toFixed(4));
    }
    const targetX = pointer && w ? (0.5 - pointer.x / w) * 26 : 0;
    const targetY = pointer && h ? (0.5 - pointer.y / h) * 16 : 0;
    camX += (targetX - camX) * Math.min(1, dt * 2.2);
    camY += (targetY - camY) * Math.min(1, dt * 2.2);

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#07060f";
    ctx.fillRect(0, 0, w, h);
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, "rgba(52, 34, 124, " + (0.6 * grow).toFixed(3) + ")");
    base.addColorStop(0.5, "rgba(28, 20, 70, " + (0.5 * grow).toFixed(3) + ")");
    base.addColorStop(1, "rgba(8, 7, 20, 0.95)");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);

    // 光源在画面上方偏左、框外一点：先铺一团光晕
    ctx.globalCompositeOperation = "lighter";
    const sx = w * 0.42;
    const sy = -h * 0.14;
    const bloom = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(w, h) * 0.8);
    bloom.addColorStop(0, "rgba(196, 178, 255, " + (0.55 * grow).toFixed(3) + ")");
    bloom.addColorStop(0.22, "rgba(124, 92, 255, " + (0.24 * grow).toFixed(3) + ")");
    bloom.addColorStop(1, "rgba(90, 60, 220, 0)");
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, w, h);
    // 穿过幕布时迎面亮起来的一团光：飞到一半最亮，落地时散开
    if (fe > 0) {
      const arrive = Math.sin(Math.PI * Math.min(1, fly * 1.15));
      const glow = ctx.createRadialGradient(w / 2, h * 0.48, 0, w / 2, h * 0.48, Math.max(w, h) * (0.22 + 0.5 * fe));
      glow.addColorStop(0, "rgba(226, 214, 255, " + (0.4 * arrive).toFixed(3) + ")");
      glow.addColorStop(0.5, "rgba(150, 112, 255, " + (0.16 * arrive).toFixed(3) + ")");
      glow.addColorStop(1, "rgba(90, 60, 220, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.save();
    ctx.translate(w / 2 + camX, h / 2 + camY);
    ctx.translate(-w / 2, -h / 2);

    // 体积光束：各自缓慢摆动、明暗呼吸；穿过幕布时整体向前放大
    const span = Math.max(w, h);
    const beamZoom = push * (1 + 0.85 * fe);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(beamZoom, beamZoom);
    ctx.translate(-w / 2, -h / 2);
    for (const b of BEAMS) {
      const angle = b.a + Math.sin(t * b.sp + b.ph) * b.sway;
      const breathe = 0.72 + 0.28 * Math.sin(t * b.sp * 1.7 + b.ph * 2);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(angle);
      ctx.globalAlpha = b.alpha * breathe * grow;
      ctx.drawImage(beamSprites[b.tint], (-span * b.wid) / 2, 0, span * b.wid, span * b.len);
      ctx.restore();
    }
    ctx.restore();

    // 光里的浮尘：穿过幕布时越近的放大得越快，从画面中心向外散开
    for (const m of motes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      if (m.x > 1.05) m.x = -0.05;
      if (m.y < -0.05) m.y = 1.05;
      const z = push * (1 + (0.35 + 1.9 * m.depth) * fe);
      const x = (m.x * w + Math.sin(t * 0.5 + m.tp) * 7 + camX * m.depth - w / 2) * z + w / 2;
      const y = (m.y * h + camY * m.depth - h / 2) * z + h / 2;
      const a = m.a * (0.4 + 0.6 * Math.sin(t * m.tw + m.tp)) * grow;
      if (a <= 0.01) continue;
      const r = m.r * (1 + 0.9 * m.depth * fe);
      if (m.r > 1) {
        ctx.fillStyle = "rgba(" + m.rgb + ", " + (a * 0.2).toFixed(3) + ")";
        ctx.beginPath();
        ctx.arc(x, y, r * 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "rgba(" + m.rgb + ", " + a.toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 贴近镜头的散景：最大、偏移最多；穿过幕布时最快被放大，掠过镜头后消失
    const unit = h / 720;
    const nearZoom = push * (1 + 5.5 * fe);
    const nearAlpha = Math.pow(1 - fe, 1.5);
    for (const b of bokeh) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.x > 1.1) b.x = -0.1;
      if (b.x < -0.1) b.x = 1.1;
      if (b.y < -0.15) b.y = 1.15;
      const size = b.r * 2 * unit * nearZoom;
      const x = (b.x * w + camX * 1.6 - w / 2) * nearZoom + w / 2;
      const y = (b.y * h + camY * 1.6 - h / 2) * nearZoom + h / 2;
      ctx.globalAlpha = b.a * (0.6 + 0.4 * Math.sin(t * b.tw + b.tp)) * grow * nearAlpha;
      ctx.drawImage(bokehSprites[b.tint], x - size / 2, y - size / 2, size, size);
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 暗角
    ctx.globalCompositeOperation = "source-over";
    const vig = ctx.createRadialGradient(w / 2, h * 0.46, Math.min(w, h) * 0.22, w / 2, h * 0.5, Math.max(w, h) * 0.76);
    vig.addColorStop(0, "rgba(3, 2, 10, 0)");
    vig.addColorStop(0.62, "rgba(3, 2, 10, " + (0.3 * (1 - fe)).toFixed(3) + ")");
    vig.addColorStop(1, "rgba(3, 2, 10, " + (0.82 * (1 - fe)).toFixed(3) + ")");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // 胶片颗粒：每两帧换一次位置
    ctx.globalCompositeOperation = "source-over";
    if (frame++ % 2 === 0) {
      grainX = Math.floor(Math.random() * 192);
      grainY = Math.floor(Math.random() * 192);
    }
    ctx.save();
    ctx.translate(-grainX, -grainY);
    ctx.fillStyle = grain;
    ctx.fillRect(grainX, grainY, w, h);
    ctx.restore();

    // 液体：颗粒画完之后再算液带，把这一帧完整画面交给折射层
    if (liquid) {
      liquid.step(now, dt, lifted);
      liquid.draw(now);
    }
  }

  function loop(now) {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    paint(now, dt, false);
    raf = requestAnimationFrame(loop);
  }

  function onResize() {
    resize();
    if (reduce) paint(performance.now(), 0, true);
  }

  function showLine() {
    root.classList.add("is-line");
  }

  function showButton() {
    if (showingButton) return;
    showingButton = true;
    root.classList.add("is-button");
    button.disabled = !ready;
    button.focus({ preventScroll: true });
  }

  // 动画阶段按 Esc 或点一下：直接到句子和按钮
  function skip() {
    while (timers.length) clearTimeout(timers.pop());
    showLine();
    showButton();
  }

  function markReady() {
    ready = true;
    root.classList.add("is-ready");
    if (showingButton) button.disabled = false;
  }

  function lift() {
    if (lifted) return;
    lifted = true;
    while (timers.length) clearTimeout(timers.pop());
    window.removeEventListener("keydown", onKey);
    root.classList.add("is-leaving");
    document.documentElement.classList.remove("intro-hold");
    settle();
    setTimeout(() => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointer);
      root.remove();
    }, LEAVE_MS);
  }

  // 点击进入：镜头往前穿过幕布。句子原地淡出，光束和光斑向前放大并从画面边缘掠出，
  // 幕布后半段变透明，页面从略大收到正常。
  function fly() {
    if (lifted) return;
    lifted = true;
    flying = true;
    flyStart = performance.now();
    while (timers.length) clearTimeout(timers.pop());
    window.removeEventListener("keydown", onKey);
    root.classList.add("is-flying");
    document.documentElement.classList.add("intro-fly");
    document.documentElement.style.setProperty("--intro-zoom", String(PAGE_ZOOM));
    // 幕布开始变透明时，页面入场动画和 3D 模型才启动
    timers.push(setTimeout(settle, FLY_MS * FADE_AT));
    // 导航从这时起可见；滚动仍然锁到镜头落定
    timers.push(setTimeout(() => document.documentElement.classList.remove("intro-hold"), FLY_MS * 0.5));
    setTimeout(() => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointer);
      root.remove();
      document.documentElement.classList.remove("intro-fly");
      document.documentElement.style.removeProperty("--intro-zoom");
    }, FLY_MS);
  }

  function onKey(event) {
    if (lifted) return;
    if (event.key === "Escape" && !showingButton) {
      event.preventDefault();
      skip();
    }
  }

  button.addEventListener("click", () => {
    if (!button.disabled) fly();
  });
  root.addEventListener("click", () => {
    if (!lifted && !showingButton) skip();
  });
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", onResize);
  if (!reduce) window.addEventListener("pointermove", onPointer, { passive: true });

  resize();
  if (reduce) {
    // 减少动态效果：只画一帧静态画面，句子和按钮直接出现
    paint(performance.now(), 0, true);
    showLine();
    showButton();
  } else {
    timers.push(setTimeout(showLine, LINE_AT), setTimeout(showButton, BUTTON_AT));
    raf = requestAnimationFrame(loop);
  }

  return { active: true, finished, markReady, dismiss: lift };
}
