// 液态光标引擎：一团有惯性的液体追着指针走，身后拖一条会甩动的液带。
// 开场幕布和主页光标共用这一份。
//   - scene 给一个 2D 画布：液体把画布内容当贴图折射（放大、色散），画在 WebGL 画布上；
//   - scene 为空：只画液体自己的边缘光、高光和光晕，透过液体看到的是页面本身。

export const LIQUID_MAX_NODES = 26; // 节点上限；主页光标的遮罩按这个数备圆
export const LIQUID_SURFACE = 0.454; // 单个节点的液面半径 ÷ 节点半径
const CHAIN = 18; // 液带节数：第 1 节是头
const DROPS_MAX = LIQUID_MAX_NODES - CHAIN; // 甩出去的水珠上限
const NODE_R = 54; // 头部节点半径（像素）
const NODE_TAIL = 20; // 尾部节点半径
const SEG_MAX = 0.85; // 相邻两节的最大间距（相对节点半径），超过就拉回；再大就断成一串散珠
const CHAIN_K = 80; // 头追指针的弹簧刚度
const IDLE = 0.4; // 指针停下后头部留下的液滴大小（相对 NODE_R）
const LIQUID_UP = 9; // 液量上涨速度（1/秒）
const LIQUID_DOWN = 1.5; // 液量回落速度（1/秒）
const JUMP = 150; // 指针跳变超过这个距离，液团直接跳过去，不拉出一条长带

// 着色器。每个节点贡献一个紧支撑的核，叠加后 f = 0.5 处就是液面；
// 场的梯度指向液团中心，按它挪动采样位置，液团就像一滴水：中心倒像、外圈放大，
// 再加一点色散、边缘光和高光。
const VERTEX = "attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }";
const fragment = (scene) =>
  (scene ? "#define SCENE\n" : "") +
  [
    "#ifdef GL_FRAGMENT_PRECISION_HIGH",
    "precision highp float;",
    "#else",
    "precision mediump float;",
    "#endif",
    "uniform sampler2D uScene;",
    "uniform vec2 uRes;",
    "uniform vec4 uNode[" + LIQUID_MAX_NODES + "];",
    "uniform int uCount;",
    "uniform float uTime;",
    "vec2 toUv(vec2 d) { return vec2(d.x, -d.y) / uRes; }",
    "void main() {",
    "  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);",
    "  float f = 0.0;",
    "  vec2 g = vec2(0.0);",
    "  float ws = 0.0;",
    "  float rs = 0.0;",
    "  for (int i = 0; i < " + LIQUID_MAX_NODES + "; i++) {",
    "    if (i >= uCount) break;",
    "    vec4 nd = uNode[i];",
    "    vec2 d = p - nd.xy;",
    "    float r2 = nd.z * nd.z;",
    "    float u = max(1.0 - dot(d, d) / r2, 0.0);",
    "    float u2 = u * u;",
    "    float c = u2 * u;",
    "    f += c;",
    "    g += -6.0 * u2 * d / r2;",
    "    ws += c;",
    "    rs += c * nd.z;",
    "  }",
    "  float R = rs / max(ws, 1e-5);",
    "#ifdef SCENE",
    "  float body = smoothstep(0.44, 0.56, f); // 开场幕布：液面边界清楚",
    "  const float RIM = 0.55;",
    "  const float SPEC = 0.8;",
    "  const float HAZE = 0.0;",
    "#else",
    "  float body = smoothstep(0.06, 0.78, f); // 主页光标：边界是一圈渐隐，看不出轮廓",
    "  const float RIM = 0.1;",
    "  const float SPEC = 0.2;",
    "  const float HAZE = 0.16;",
    "#endif",
    "  vec2 off = g * (0.2 * R * R);",
    "  off *= min(1.0, 0.6 * R / max(length(off), 1e-4));",
    "  off *= 1.0 + 0.1 * sin(uTime * 3.1 + p.x * 0.021 + p.y * 0.017);",
    "#ifdef SCENE",
    "  vec2 uv = vec2(p.x / uRes.x, 1.0 - p.y / uRes.y);",
    "  vec3 col = vec3(",
    "    texture2D(uScene, uv + toUv(off * 1.08)).r,",
    "    texture2D(uScene, uv + toUv(off)).g,",
    "    texture2D(uScene, uv + toUv(off * 0.92)).b",
    "  );",
    "#else",
    "  vec3 col = vec3(0.0);",
    "#endif",
    "  vec3 n = normalize(vec3(-g * (0.9 * R), 1.0));",
    "  float lit = max(dot(n, normalize(vec3(-0.42, -0.78, 0.46))), 0.0);",
    "  col = col * (1.0 + 0.08 * body) + vec3(0.05 + 0.3 * HAZE, 0.03 + 0.2 * HAZE, 0.11 + 0.55 * HAZE) * body;",
    "  col += vec3(0.72, 0.62, 1.0) * pow(max(1.0 - n.z, 0.0), 1.5) * RIM * body;",
    "  col += vec3(0.95, 0.92, 1.0) * (pow(lit, 42.0) * SPEC + pow(lit, 8.0) * 0.1) * body;",
    "  vec3 glow = vec3(0.5, 0.36, 1.0) * smoothstep(0.02, 0.5, f) * (1.0 - body) * 0.2;",
    "#ifdef SCENE",
    "  // 没有液体的范围不覆盖底图，液团边缘按场强淡出",
    "  float cover = max(body, smoothstep(0.0, 0.08, f));",
    "  gl_FragColor = vec4(col * cover + glow, cover);",
    "#else",
    "  // 没有贴图：液体内部保持通透，只留一点底色",
    "  gl_FragColor = vec4(col + glow, body * 0.14);",
    "#endif",
    "}",
  ].join("\n");

// 建不起来（没有 WebGL 或着色器编译失败）就返回 null，调用方照常工作，只是不带液体动效。
export function createLiquid(options) {
  const scene = options.scene || null;
  const idle = options.idle ?? IDLE; // 指针停下后头部液滴的大小（相对 NODE_R）
  const size = options.size ?? 1; // 整团液体的缩放：液滴和液带一起变小或变大
  const chainLen = options.chain ?? CHAIN; // 液带节数：越少尾巴越短
  const drain = options.drain ?? LIQUID_DOWN; // 指针停下后液量回落的速度：越大尾巴收得越快
  const el = document.createElement("canvas");
  el.className = options.className || "liquid-warp";
  el.setAttribute("aria-hidden", "true");
  if (options.insertAfter) options.insertAfter.insertAdjacentElement("afterend", el);
  const gl = el.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false });
  let program = null;
  if (gl) {
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      return s;
    };
    program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment(scene)));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn("液态折射不可用：", gl.getProgramInfoLog(program));
      program = null;
    }
  }
  if (!program) {
    el.remove();
    return null;
  }
  gl.useProgram(program);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  let tex = null;
  if (scene) {
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // 预乘透明：亮部直接叠加在底图上
  const uniform = (name) => gl.getUniformLocation(program, name);
  const uRes = uniform("uRes");
  const uNode = uniform("uNode");
  const uCount = uniform("uCount");
  const uTime = uniform("uTime");
  const data = new Float32Array(LIQUID_MAX_NODES * 4);

  const chain = []; // 液带：chain[0] 是头，其余是尾
  const drops = []; // 甩出去的水珠
  const target = { x: 0, y: 0 }; // 指针当前位置
  const pool = Array.from({ length: LIQUID_MAX_NODES }, () => ({ x: 0, y: 0, r: 0 }));
  const list = []; // 这一帧参与渲染的节点（CSS 像素），供遮罩等外部图层使用
  let liquid = 0; // 液量：指针动就涨，停下后慢慢收
  let lastMove = 0;
  let dpr = 1;

  // 弹簧跟随：k 是刚度，zeta 是阻尼比（小于 1 会过冲一点）
  function spring(node, tx, ty, k, zeta, dt) {
    const c = 2 * zeta * Math.sqrt(k);
    node.vx += ((tx - node.x) * k - node.vx * c) * dt;
    node.vy += ((ty - node.y) * k - node.vy * c) * dt;
    node.x += node.vx * dt;
    node.y += node.vy * dt;
  }

  // 指针移动：更新目标位置；指针跳变（比如从窗口外回来）时液团直接跳过去
  function pointer(x, y, now) {
    const jump = !chain.length || Math.hypot(x - target.x, y - target.y) > JUMP;
    target.x = x;
    target.y = y;
    lastMove = now;
    if (!chain.length) {
      for (let i = 0; i < chainLen; i++) chain.push({ x, y, vx: 0, vy: 0, r: 0 });
    } else if (jump) {
      for (const c of chain) {
        c.x = x;
        c.y = y;
        c.vx = c.vy = 0;
      }
      liquid = 0;
    }
  }

  // 推进一帧。lifted 为 true 时液量直接收干；headScale 放大或缩小头部液滴。
  // 头用弹簧追指针，后面每一节追前一节、越往后越软，所以指针停下后尾巴
  // 还会顺势滑一段再收拢。液量随移动上涨、停下后回落，液带跟着变细直到消失。
  function step(now, dt, lifted, headScale) {
    if (!chain.length || dt <= 0) return;
    const goal = lifted ? 0 : now - lastMove < 150 ? 1 : 0;
    const rate = goal > liquid ? LIQUID_UP : lifted ? 7 : drain;
    liquid += (goal - liquid) * (1 - Math.exp(-dt * rate));

    const head = chain[0];
    const speed = Math.hypot(head.vx, head.vy); // 像素每秒
    const thin = 1 - 0.32 * Math.min(1, speed / 2000); // 甩得快就细
    for (let i = 0; i < chain.length; i++) {
      const k = i / (chainLen - 1);
      const m = i === 0 ? Math.max(lifted ? 0 : idle, liquid) : liquid;
      chain[i].r =
        (NODE_R + (NODE_TAIL - NODE_R) * Math.pow(k, 0.8)) *
        size *
        thin *
        (1 + 0.05 * Math.sin(now * 0.006 + i * 0.9)) *
        Math.pow(m, 0.8) *
        (i === 0 ? headScale || 1 : 1);
    }

    spring(head, target.x, target.y, CHAIN_K, 0.72, dt);
    for (let i = 1; i < chain.length; i++) {
      const a = chain[i - 1];
      const b = chain[i];
      spring(b, a.x, a.y, CHAIN_K * Math.pow(0.9, i), 0.8, dt);
      // 间距上限：被拉远就拽回来，液带不会被扯成一条细线
      const seg = SEG_MAX * 0.5 * (a.r + b.r);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > seg && d > 1e-4) {
        b.x = a.x + (dx / d) * seg;
        b.y = a.y + (dy / d) * seg;
      }
    }

    // 甩得快时偶尔带出一颗水珠，带着惯性飞出去再缩没
    if (!lifted && speed > 900 && Math.random() < dt * Math.min(14, speed / 150)) {
      const side = Math.random() < 0.5 ? 1 : -1;
      const ux = head.vx / speed;
      const uy = head.vy / speed;
      const off = 6 + Math.random() * 10;
      const kick = 40 + Math.random() * 90;
      drops.push({
        x: head.x - uy * side * off,
        y: head.y + ux * side * off,
        vx: head.vx * 0.45 - uy * side * kick,
        vy: head.vy * 0.45 + ux * side * kick,
        r: (9 + Math.random() * 12) * size,
        t: now,
        life: 600 + Math.random() * 700,
      });
      if (drops.length > DROPS_MAX) drops.shift();
    }
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i];
      if (now - d.t > d.life) {
        drops.splice(i, 1);
        continue;
      }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      const damp = Math.exp(-3.2 * dt);
      d.vx *= damp;
      d.vy *= damp;
    }

    list.length = 0;
    const add = (x, y, r) => {
      if (r < 1 || list.length >= LIQUID_MAX_NODES) return;
      const p = pool[list.length];
      p.x = x;
      p.y = y;
      p.r = r;
      list.push(p);
    };
    for (const c of chain) add(c.x, c.y, c.r);
    for (const d of drops) add(d.x, d.y, d.r * (0.3 + 0.7 * (1 - (now - d.t) / d.life)));
  }

  function clear() {
    gl.viewport(0, 0, el.width, el.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // 画这一帧的液体。有贴图时先把 scene 画布整张传进去。
  function draw(now) {
    clear();
    const n = list.length;
    if (!n) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const k = i * 4;
      data[k] = p.x * dpr;
      data[k + 1] = p.y * dpr;
      data[k + 2] = p.r * dpr;
      data[k + 3] = 1;
      x0 = Math.min(x0, p.x - p.r);
      y0 = Math.min(y0, p.y - p.r);
      x1 = Math.max(x1, p.x + p.r);
      y1 = Math.max(y1, p.y + p.r);
    }
    const sx0 = Math.max(0, Math.floor(x0 * dpr) - 8);
    const sy0 = Math.max(0, Math.floor(y0 * dpr) - 8);
    const sx1 = Math.min(el.width, Math.ceil(x1 * dpr) + 8);
    const sy1 = Math.min(el.height, Math.ceil(y1 * dpr) + 8);
    if (sx1 <= sx0 || sy1 <= sy0) return;
    gl.uniform2f(uRes, el.width, el.height);
    gl.uniform1f(uTime, now / 1000);
    gl.uniform1i(uCount, n);
    gl.uniform4fv(uNode, data);
    if (tex) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
    }
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(sx0, el.height - sy1, sx1 - sx0, sy1 - sy0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.SCISSOR_TEST);
  }

  function resize(w, h, ratio) {
    dpr = ratio;
    el.width = Math.round(w * ratio);
    el.height = Math.round(h * ratio);
  }

  function reset() {
    chain.length = 0;
    drops.length = 0;
    list.length = 0;
    liquid = 0;
  }

  return { el, list, resize, pointer, step, draw, clear, reset };
}
