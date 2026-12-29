import * as THREE from "three";
import { hitProxy, syncProxy } from "./hit-proxy.js";
import { t } from "./i18n.js";

const CARD_DATA = [
  { key: "create", n: "01", eyebrow: "IDEA", title: "说出想法", desc: "从一句话或一张图开始", thumb: "thumb-idea" },
  { key: "play", n: "02", eyebrow: "MODEL", title: "生成 3D", desc: "每个角度都能看", thumb: "thumb-model" },
  { key: "connect", n: "03", eyebrow: "PARTS", title: "智能拆件", desc: "自动拆成独立部件", thumb: "thumb-parts" },
  { key: "explore", n: "04", eyebrow: "PRINT", title: "打印准备", desc: "设尺寸，导出 STL", thumb: "thumb-print" },
];

// One symmetric half-arc. Angles run left-to-right behind the character;
// all card transforms are derived from this object for easy art-direction.
export const HALF_RING_CONFIG = {
  radius: 5.9,
  spanDegrees: 112,
  lateralSpread: [0.95, 1.7, 1.7, 0.95],
  cardWidth: 4.5,
  cardHeight: 2.2,
  heights: [0.3, 2.15, 2.15, 0.3],
  scales: [1.08, 1.07, 1.07, 1.08],
  verticalScales: [1, 1.24, 1.24, 1],
  floatAmplitude: 0.025,
  dragLimitDegrees: 30,
  swayDegrees: 5,
  swayPeriodSeconds: 8,
};
// 模型在场景里的高度和中心高度：首屏主角，约占舞台高度的七成
const MODEL_HEIGHT = 4.0;
const MODEL_CENTER_Y = 1.0;
const CARD_W = HALF_RING_CONFIG.cardWidth;
const CARD_H = HALF_RING_CONFIG.cardHeight;
const deg = THREE.MathUtils.degToRad;
const CARD_LAYOUT = CARD_DATA.map((item, index) => {
  const angleDegrees = -HALF_RING_CONFIG.spanDegrees / 2 + index * HALF_RING_CONFIG.spanDegrees / (CARD_DATA.length - 1);
  const angle = deg(angleDegrees);
  return {
    key: item.key,
    angleDegrees,
    position: [
      HALF_RING_CONFIG.radius * Math.sin(angle) + Math.sign(angleDegrees) * HALF_RING_CONFIG.lateralSpread[index],
      HALF_RING_CONFIG.heights[index],
      -HALF_RING_CONFIG.radius * Math.cos(angle),
    ],
    rotationY: -angle,
    scale: HALF_RING_CONFIG.scales[index],
    verticalScale: HALF_RING_CONFIG.verticalScales[index],
    float: HALF_RING_CONFIG.floatAmplitude,
  };
});

// 最外侧卡片的外沿：用来算舞台变宽时卡片要向外摊开多少
const OUTER_CARD = (() => {
  const layout = CARD_LAYOUT[CARD_LAYOUT.length - 1];
  const angle = deg(layout.angleDegrees);
  const half = (HALF_RING_CONFIG.cardWidth * layout.scale) / 2;
  return { centerX: layout.position[0], edgeOffset: half * Math.cos(angle), edgeZ: layout.position[2] + half * Math.sin(angle) };
})();
const TAN_HALF_FOV = Math.tan(deg(33 / 2));

function roundedShape(width = CARD_W, height = CARD_H, radius = 0.12) {
  const shape = new THREE.Shape();
  const w = width / 2, h = height / 2, r = radius;
  shape.moveTo(-w + r, -h); shape.lineTo(w - r, -h); shape.quadraticCurveTo(w, -h, w, -h + r);
  shape.lineTo(w, h - r); shape.quadraticCurveTo(w, h, w - r, h); shape.lineTo(-w + r, h);
  shape.quadraticCurveTo(-w, h, -w, h - r); shape.lineTo(-w, -h + r); shape.quadraticCurveTo(-w, -h, -w + r, -h);
  return new THREE.ShapeGeometry(shape);
}

function makeTexture(item, back = false) {
  const canvas = document.createElement("canvas");
  const textureScale = Math.max(1.5, Math.min(window.devicePixelRatio || 1, 2.5));
  canvas.width = Math.round(1280 * textureScale); canvas.height = Math.round(670 * textureScale);
  const ctx = canvas.getContext("2d");
  ctx.scale(textureScale, textureScale);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (back) {
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(209,228,239,.9)";
    ctx.font = "600 60px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(item.n, 105, 250);
    ctx.fillStyle = "rgba(247,249,255,.96)";
    ctx.font = "700 118px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.fillText(t(item.title), 105, 375, 980);
  } else {
    if (item.thumb) {
      const image = document.getElementById(item.thumb);
      if (image?.complete && image.naturalWidth) {
        ctx.save(); ctx.beginPath(); ctx.roundRect(48, 80, 398, 510, 40); ctx.clip();
        ctx.fillStyle = "rgba(12,18,32,.24)"; ctx.fillRect(48, 80, 398, 510);
        const ratio = Math.min(360 / image.naturalWidth, 470 / image.naturalHeight);
        const width = image.naturalWidth * ratio, height = image.naturalHeight * ratio;
        ctx.drawImage(image, 247 - width / 2, 335 - height / 2, width, height); ctx.restore();
      }
    }
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(204,237,241,.96)";
    ctx.font = "600 54px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(`${item.n} / ${item.eyebrow}`, 520, 186);
    ctx.fillStyle = "#f7f8fc";
    ctx.font = "700 136px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.fillText(t(item.title), 520, 338, 720);
    ctx.fillStyle = "#edf2fa";
    ctx.font = "600 68px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.fillText(t(item.desc), 520, 452, 720);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// 径向渐变贴图：接触阴影、地面光晕和卡片悬停光晕共用
function glowTexture(stops, size = 256) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class OrbitShowcase {
  constructor({ container, content, front, onSelect, onHover }) {
    this.container = container;
    this.onSelect = onSelect;
    this.onHover = onHover;
    this.reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.desktop = matchMedia("(min-width: 901px)");
    this.active = false;
    this.raf = 0;
    this.phase = 0;
    this.velocity = 0;
    this.drag = null;
    this.suppressClickUntil = 0;
    this.lastTime = 0;
    this.hoverIndex = -1;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(33, 1, 0.05, 80);
    this.camera.position.set(0, 2.95, 10.0);
    this.lookTarget = new THREE.Vector3(0, 0.65, 0);
    this.camera.lookAt(this.lookTarget);
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.renderer.domElement.className = "orbit-canvas";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    container.appendChild(this.renderer.domElement);

    // 半球光的地面色不能太黑：褶皱和朝下的面只吃地面色，太黑会让白色模型显得发脏、发黑
    this.scene.add(new THREE.HemisphereLight(0xdbeaff, 0x8a86a8, 1.9));
    const key = new THREE.DirectionalLight(0xfff3e8, 2.1); key.position.set(3.5, 6, 5); this.scene.add(key);
    // 正面左侧的补光：和主光对称，把背光面的暗部托起来
    const fill = new THREE.DirectionalLight(0xe6e0ff, 0.9); fill.position.set(-4, 2.6, 6); this.scene.add(fill);
    // 两盏侧后方的轮廓光：把深色模型的边缘勾出来
    const rimL = new THREE.DirectionalLight(0xbfe0ff, 2.6); rimL.position.set(-4.5, 3.5, -4.5); this.scene.add(rimL);
    const rimR = new THREE.DirectionalLight(0xcdb8ff, 2.2); rimR.position.set(4.5, 3, -4.5); this.scene.add(rimR);

    const model = content.root.clone(true);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    model.position.sub(center);
    const scale = MODEL_HEIGHT / Math.max(size.y, 0.001);
    model.scale.setScalar(scale);
    this.actor = new THREE.Group();
    this.actor.add(model);
    this.actor.position.y = MODEL_CENTER_Y;
    // 任务数据里声明的正面方向（+Z 或 +X）转到镜头所在的 +Z：不然模型永远侧着
    this.baseYaw = front ? -Math.atan2(front.x, front.z) : 0;
    this.actor.rotation.y = this.baseYaw;
    this.scene.add(this.actor);
    // 入场只播一次：从构造那一刻起计时；首屏被延后显示时直接落到终态，不会重播
    this.introStart = performance.now();
    this.introDone = this.reduce;

    // 浅色底座、接触阴影和地面光晕：让模型站在地上，而不是悬在背景里
    const floorY = MODEL_CENTER_Y - MODEL_HEIGHT / 2;
    const foot = Math.max(size.x, size.z) * scale * 0.5;
    const baseRadius = Math.max(1.25, foot * 1.12);
    const baseHeight = 0.26;
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(baseRadius, baseRadius * 1.06, baseHeight, 96),
      new THREE.MeshStandardMaterial({ color: 0xe4defe, roughness: 0.5, metalness: 0.04, emissive: 0x2b1f6b, emissiveIntensity: 0.45 })
    );
    base.position.y = floorY - baseHeight / 2;
    // 底座、阴影和光晕放进一个组：入场时跟着模型一起从下方升起
    this.ground = new THREE.Group();
    this.ground.add(base);
    this.scene.add(this.ground);
    // 阴影和光晕必须在画布下沿之前淡出，否则会在舞台底边被切出一条硬线
    const groundReach = 2.2;
    const fadeStops = (half, stops) => stops.map(([at, color]) => [at * Math.min(1, groundReach / half), color]);
    const shadowHalf = baseRadius * 2.1;
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(shadowHalf * 2, shadowHalf * 2),
      new THREE.MeshBasicMaterial({ map: glowTexture(fadeStops(shadowHalf, [[0, "rgba(0,0,0,.72)"], [0.42, "rgba(0,0,0,.34)"], [1, "rgba(0,0,0,0)"]])), transparent: true, depthWrite: false, toneMapped: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = floorY - baseHeight - 0.01;
    shadow.renderOrder = 1;
    this.ground.add(shadow);
    this.shadowMesh = shadow;
    const poolHalf = baseRadius * 3.75;
    const pool = new THREE.Mesh(
      new THREE.PlaneGeometry(poolHalf * 2, poolHalf * 2),
      new THREE.MeshBasicMaterial({ map: glowTexture(fadeStops(poolHalf, [[0, "rgba(150,112,255,.5)"], [0.5, "rgba(112,76,236,.16)"], [1, "rgba(112,76,236,0)"]])), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = floorY - baseHeight - 0.02;
    pool.renderOrder = 2;
    this.ground.add(pool);
    this.poolMesh = pool;

    // Single parent rotates all four authored placements around the character.
    // No ground orbit/ring is present in this composition.
    this.orbit = new THREE.Group();
    this.scene.add(this.orbit);
    this.cardEntries = [];
    this.frameGeometry = roundedShape();
    const edgeGeometry = new THREE.EdgesGeometry(this.frameGeometry, 16);
    const haloMap = glowTexture([[0, "rgba(150,205,255,.55)"], [0.5, "rgba(140,150,255,.18)"], [1, "rgba(140,150,255,0)"]]);
    CARD_DATA.forEach((item, index) => {
      const layout = CARD_LAYOUT.find((card) => card.key === item.key);
      const group = new THREE.Group();
      group.position.fromArray(layout.position);
      group.rotation.y = layout.rotationY;
      this.orbit.add(group);
      const pane = new THREE.Mesh(this.frameGeometry, new THREE.MeshBasicMaterial({
        color: 0xa8c3d2, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.FrontSide,
      }));
      group.add(pane);
      const backPane = new THREE.Mesh(this.frameGeometry, new THREE.MeshBasicMaterial({
        color: 0x111927, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.BackSide,
      }));
      group.add(backPane);
      const edge = new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({
        color: 0xbce9ef, transparent: true, opacity: 0.72, depthWrite: false,
      }));
      group.add(edge);
      const plane = new THREE.PlaneGeometry(CARD_W * 0.97, CARD_H * 0.97);
      const frontTexture = makeTexture(item, false);
      const frontLabel = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: frontTexture, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false }));
      frontLabel.position.z = 0.022; group.add(frontLabel);
      const backTexture = makeTexture(item, true);
      const backLabel = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: backTexture, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }));
      backLabel.position.z = -0.022; backLabel.rotation.y = Math.PI; group.add(backLabel);
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(CARD_W * 1.45, CARD_H * 1.9),
        new THREE.MeshBasicMaterial({ map: haloMap, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })
      );
      halo.position.z = -0.05; group.add(halo);
      const entry = { item, layout, group, pane, backPane, edge, halo, frontLabel, backLabel, frontTexture, backTexture, index, hoverT: 0, dimT: 1 };
      this.cardEntries.push(entry);
      // Keep the 3D texture in sync when a task reference or lazy parts preview replaces its fallback.
      const thumbImage = item.thumb && document.getElementById(item.thumb);
      if (thumbImage) {
        const refresh = () => {
          if (!thumbImage.complete || !thumbImage.naturalWidth) return;
          const texture = makeTexture(item, false);
          entry.frontTexture.dispose();
          entry.frontTexture = texture;
          entry.frontLabel.material.map = texture;
          entry.frontLabel.material.needsUpdate = true;
        };
        thumbImage.addEventListener("load", refresh);
        new MutationObserver(refresh).observe(thumbImage, { attributes: true, attributeFilter: ["src"] });
      }
    });

    // 命中检测的目标：四张卡片的平面，加上模型的低面数替身（两百万三角形直接检测一次要一百多毫秒）
    this.panes = this.cardEntries.map((entry) => entry.pane);
    this.blockers = [];
    this.actor.traverse((object) => {
      if (object.isMesh) this.blockers.push(hitProxy(object) || object);
    });

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.canvas = this.renderer.domElement;
    this.bindPointer();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  // 语言切换后重画四张卡片的贴图
  relabel() {
    for (const entry of this.cardEntries) {
      const front = makeTexture(entry.item, false);
      const back = makeTexture(entry.item, true);
      entry.frontTexture.dispose();
      entry.backTexture.dispose();
      entry.frontTexture = front;
      entry.backTexture = back;
      entry.frontLabel.material.map = front;
      entry.frontLabel.material.needsUpdate = true;
      entry.backLabel.material.map = back;
      entry.backLabel.material.needsUpdate = true;
    }
  }

  bindPointer() {
    this.canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !this.desktop.matches) return;
      this.drag = { x: event.clientX, startX: event.clientX, startY: event.clientY, moved: false };
      this.velocity = 0;
      this.setHover(-1);
      this.canvas.setPointerCapture(event.pointerId);
      this.container.classList.add("is-orbit-dragging");
    });
    this.canvas.addEventListener("pointermove", (event) => {
      if (this.drag) {
        const dx = event.clientX - this.drag.x;
        this.drag.x = event.clientX;
        if (Math.hypot(event.clientX - this.drag.startX, event.clientY - this.drag.startY) > 5) this.drag.moved = true;
        const limit = deg(HALF_RING_CONFIG.dragLimitDegrees);
        const delta = dx / Math.max(this.canvas.clientWidth, 1) * deg(72);
        const room = Math.max(0.12, 1 - Math.abs(this.phase) / limit);
        this.phase = THREE.MathUtils.clamp(this.phase + delta * room, -limit, limit);
        this.velocity = this.reduce ? 0 : delta * room * 18;
        this.setHover(-1);
      } else if (this.isSettled()) this.updateHover(event);
      else this.setHover(-1);
    });
    const end = () => {
      if (!this.drag) return;
      this.container.classList.remove("is-orbit-dragging");
      if (this.drag.moved) this.suppressClickUntil = performance.now() + 350;
      this.drag = null;
      if (this.reduce) this.velocity = 0;
    };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
    this.canvas.addEventListener("click", (event) => {
      if (performance.now() < this.suppressClickUntil) return;
      const hit = this.hitCard(event);
      if (hit && this.isSettled()) this.onSelect?.(hit.entry.item.key);
    });
    this.canvas.addEventListener("pointerleave", () => { if (!this.drag) this.setHover(-1); });
  }

  hitCard(event) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const panes = this.panes;
    const hits = this.raycaster.intersectObjects([...panes, ...this.blockers.map(syncProxy)], false);
    if (!hits.length || !panes.includes(hits[0].object)) return null;
    const index = this.cardEntries.findIndex((entry) => entry.pane === hits[0].object);
    return { index, entry: this.cardEntries[index] };
  }

  // 幕布揭开后重播入场：首屏被开场盖住时，构造时的计时早就走完了
  playIntro() {
    this.introStart = performance.now();
    this.introDone = this.reduce;
  }

  isSettled() {
    // 入场播放期间不接受悬停和点击，避免动画中途被接管
    return !this.drag && Math.abs(this.velocity) < 0.015 && Math.abs(this.phase) < 0.025 && this.introDone;
  }

  updateHover(event) {
    const hit = this.hitCard(event);
    this.setHover(hit ? hit.index : -1);
  }

  setHover(index) {
    if (this.hoverIndex === index) return;
    this.hoverIndex = index;
    this.canvas.style.cursor = index >= 0 ? "pointer" : (this.drag ? "grabbing" : "grab");
    this.onHover?.(index);
  }

  resize() {
    if (!this.desktop.matches) return;
    const width = this.container.clientWidth, height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    // 舞台偏窄时把镜头拉远，保证两侧卡片不出画
    const k = Math.max(1, 2.15 / this.camera.aspect);
    this.camera.position.set(0, 0.65 + 2.3 * k, 10.0 * k);
    this.camera.lookAt(this.lookTarget);
    this.camera.updateProjectionMatrix();
    // 卡片外沿最多到舞台宽度的九成：舞台越宽，四张卡片越往外摊，而不是挤在中间
    const reach = (0.9 * width * (10.0 * k - OUTER_CARD.edgeZ) * TAN_HALF_FOV) / height;
    const spread = THREE.MathUtils.clamp((reach - OUTER_CARD.edgeOffset) / OUTER_CARD.centerX, 1, 1.25);
    this.spread = spread;
    this.cardEntries.forEach((entry) => { entry.group.position.x = entry.layout.position[0] * spread; });
  }

  setActive(on) {
    this.active = !!on && this.desktop.matches;
    if (this.active && !this.raf) {
      this.lastTime = performance.now();
      this.raf = requestAnimationFrame((time) => this.renderFrame(time));
    } else if (!this.active && this.raf) {
      cancelAnimationFrame(this.raf); this.raf = 0;
    }
  }

  renderFrame(time) {
    if (!this.active) { this.raf = 0; return; }
    const dt = Math.min((time - (this.lastTime || time)) / 1000, 0.04);
    this.lastTime = time;
    if (!this.drag && Math.abs(this.velocity) > 0.0008) {
      this.phase += this.velocity * dt;
      this.velocity *= Math.pow(0.90, dt * 60);
    } else if (!this.drag && this.velocity !== 0) {
      this.velocity = 0;
    }
    if (!this.drag && this.velocity === 0 && Math.abs(this.phase) > 0.0005) {
      this.phase *= Math.exp(-dt * 5.5);
      if (Math.abs(this.phase) < 0.0008) this.phase = 0;
    }
    const sway = this.reduce ? 0 : Math.sin(time * (Math.PI * 2 / (HALF_RING_CONFIG.swayPeriodSeconds * 1000))) * deg(HALF_RING_CONFIG.swayDegrees);
    this.orbit.rotation.y = this.phase + sway;
    this.orbit.updateMatrixWorld(true);

    // 入场：模型连底座从下方升起，四张卡片按 01→04 依次飞入；减少动态效果时直接跳过
    const introTime = (time - this.introStart) / 1000;
    const easeOut = (x) => 1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 3);
    const modelT = this.reduce ? 1 : easeOut(introTime / 1.1);
    const lift = (1 - modelT) * 0.9;
    this.actor.position.y = MODEL_CENTER_Y - lift;
    this.ground.position.y = -lift;
    this.shadowMesh.material.opacity = modelT;
    this.poolMesh.material.opacity = modelT;
    this.introDone = this.reduce || introTime > 2.1;

    const cameraWorldQ = this.camera.getWorldQuaternion(new THREE.Quaternion());
    const distances = this.cardEntries.map((entry) => this.camera.position.distanceTo(entry.group.getWorldPosition(new THREE.Vector3())));
    const nearDistance = Math.min(...distances), farDistance = Math.max(...distances);
    this.cardEntries.forEach((entry, index) => {
      const floatOffset = this.reduce ? 0 : Math.sin(time * 0.00072 + index * 1.63) * entry.layout.float;
      const introT = this.reduce ? 1 : easeOut((introTime - (0.6 + index * 0.18)) / 0.75);
      entry.group.position.y = entry.layout.position[1] + floatOffset - (1 - introT) * 0.5;
      const hovered = index === this.hoverIndex && this.isSettled();
      const distanceT = (distances[index] - nearDistance) / Math.max(farDistance - nearDistance, 0.001);
      const depthScale = THREE.MathUtils.lerp(1, 0.88, distanceT);
      const depthOpacity = THREE.MathUtils.lerp(1, 0.76, distanceT);
      // 悬停和压暗都做缓动：亮起的那张抬起来，其余的才退后
      const ease = this.reduce ? 1 : Math.min(1, dt * 9);
      entry.hoverT += ((hovered ? 1 : 0) - entry.hoverT) * ease;
      entry.dimT += ((this.hoverIndex >= 0 && !hovered ? 0.5 : 1) - entry.dimT) * ease;
      const h = entry.hoverT;
      const otherDim = entry.dimT;
      // 悬停的卡片向镜头转正一半；整条弧的旋转仍只由拖拽和摇摆决定
      const localYaw = entry.layout.rotationY * (1 - 0.5 * h);
      entry.group.rotation.set(0, localYaw, 0);
      entry.group.position.z = entry.layout.position[2] + h * 0.32 - (1 - introT) * 2.2;
      const s = entry.layout.scale * depthScale * (1 + h * 0.05) * (0.82 + 0.18 * introT);
      entry.group.scale.set(s, s * entry.layout.verticalScale, s);
      // 半实心：暗底加实到 0.55，文字对比度稳定；悬停的那张再加实到 0.82，像拿到手里
      entry.pane.material.opacity = (0.12 + h * 0.14) * depthOpacity * otherDim * introT;
      entry.backPane.material.opacity = (0.55 + h * 0.27) * depthOpacity * otherDim * introT;
      entry.edge.material.opacity = (0.6 + h * 0.4) * depthOpacity * otherDim * introT;
      entry.edge.material.color.setRGB(0.56 + h * 0.4, 0.74 + h * 0.24, 0.8 + h * 0.2);
      entry.frontLabel.material.opacity = 0.96 * depthOpacity * otherDim * introT;
      entry.backLabel.material.opacity = 0.72 * depthOpacity * otherDim * introT;
      entry.halo.material.opacity = h * 0.6 * otherDim * introT;
    });
    this.actor.rotation.y = this.baseYaw + (this.reduce ? 0 : Math.sin(time * 0.00012) * 0.045);
    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame((next) => this.renderFrame(next));
  }
}
