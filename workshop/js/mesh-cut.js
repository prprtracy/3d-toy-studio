// 平面切割：真实三角形切分 + 封口尝试。只用 three 的数学部分，不碰 DOM / WebGL。
//
// 约定：
//   · 平面用 THREE.Plane（n·p + constant = 0（three.js 的原始定义））。a 侧 = n·p + constant > 0（记录里的 d 就是 constant），b 侧 = 负侧。
//   · 切分是几何层面的：两侧各得到一份独立的三角形集合，不是视觉裁剪。
//   · 封口只有在校验通过后才报 "capped"：切口边界必须构成闭合环、三角化成功、
//     并且封口后边界边数确实减少、没有新增非流形边。任何一步不成立都如实报原因，
//     并且不把封口三角形放进结果里——绝不伪造封闭或可打印状态。
import * as THREE from "../vendor/three.module.js";

const makeSoup = () => ({ p: [], n: [], t: [] });

// 统一成单位法线平面：距离比较、封口三角化和记录里的数值都用同一套定义。
function unitPlane(plane) {
  const n = plane.normal.clone();
  const len = n.length();
  if (!(len > 0)) throw new Error("切割平面法线不能为零");
  return new THREE.Plane(n.divideScalar(len), plane.constant / len);
}

// 记录里的平面（与 edit-model.js 的 opCut 取整方式一致），保证保存后重放逐位一致。
const r6 = (v) => Math.round(v * 1e6) / 1e6;
export function roundPlane(plane) {
  const p = unitPlane(plane);
  return { n: [r6(p.normal.x), r6(p.normal.y), r6(p.normal.z)], d: r6(p.constant) };
}

export function planeFromRecord(rec) {
  if (!rec || !Array.isArray(rec.n) || rec.n.length !== 3 || !rec.n.every(Number.isFinite) || !Number.isFinite(rec.d)) {
    throw new Error("切割平面不合法");
  }
  return unitPlane(new THREE.Plane(new THREE.Vector3(rec.n[0], rec.n[1], rec.n[2]), rec.d));
}

// 把封口三角形整体翻面：顶点顺序反过来、法线取反（STL 按绕序算面法线）。
function flipSoup(s) {
  const out = makeSoup();
  for (let i = 0; i + 8 < s.p.length; i += 9) {
    for (const k of [0, 2, 1]) {
      out.p.push(s.p[i + k * 3], s.p[i + k * 3 + 1], s.p[i + k * 3 + 2]);
      out.n.push(-s.n[i + k * 3], -s.n[i + k * 3 + 1], -s.n[i + k * 3 + 2]);
      out.t.push(s.t[i + k * 2], s.t[i + k * 2 + 1]);
    }
  }
  return out;
}

function soupToGeometry(s) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(s.p, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(s.n, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(s.t, 2));
  return g;
}

function vertexFrom(geo, i) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uv = geo.attributes.uv;
  return {
    p: new THREE.Vector3().fromBufferAttribute(pos, i),
    n: nor ? new THREE.Vector3().fromBufferAttribute(nor, i).clone() : new THREE.Vector3(0, 1, 0),
    t: uv ? new THREE.Vector2().fromBufferAttribute(uv, i).clone() : new THREE.Vector2(0, 0),
    d: 0,
  };
}

function lerpVertex(a, b, k) {
  const n = a.n.clone().lerp(b.n, k);
  if (n.lengthSq() < 1e-12) n.copy(a.n);
  return { p: a.p.clone().lerp(b.p, k), n: n.normalize(), t: a.t.clone().lerp(b.t, k), d: 0 };
}

function pushVertex(s, v) {
  s.p.push(v.p.x, v.p.y, v.p.z);
  s.n.push(v.n.x, v.n.y, v.n.z);
  s.t.push(v.t.x, v.t.y);
}

// 扇形三角化；退化三角形（面积接近 0）直接丢掉，不留碎片。
function pushPoly(s, poly, areaEps) {
  for (let i = 1; i + 1 < poly.length; i++) {
    const a = poly[0].p;
    const b = poly[i].p;
    const c = poly[i + 1].p;
    const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() * 0.5;
    if (area <= areaEps) continue;
    pushVertex(s, poly[0]);
    pushVertex(s, poly[i]);
    pushVertex(s, poly[i + 1]);
  }
}

function diagOf(geo) {
  if (!geo.boundingBox) geo.computeBoundingBox();
  return geo.boundingBox.getSize(new THREE.Vector3()).length();
}

// 把若干部件烘焙到同一坐标系（装配坐标）并合并成一份非索引几何。
// parts: [{ geometry, matrix }]，matrix 是「部件局部 → 装配坐标」的变换。
export function bakeToRoot(parts) {
  const soup = makeSoup();
  for (const part of parts) {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const uv = g.attributes.uv;
    const nm = new THREE.Matrix3().getNormalMatrix(part.matrix);
    for (let i = 0; i < pos.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(part.matrix);
      const n = nor ? new THREE.Vector3().fromBufferAttribute(nor, i).applyMatrix3(nm) : new THREE.Vector3(0, 1, 0);
      if (n.lengthSq() < 1e-12) n.set(0, 1, 0);
      n.normalize();
      soup.p.push(p.x, p.y, p.z);
      soup.n.push(n.x, n.y, n.z);
      soup.t.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
    }
  }
  return soupToGeometry(soup);
}

// 按位置焊接后数边：边界边（只被一个三角形用）和非流形边（被三个以上用）。
export function edgeStatsOfPositions(p) {
  const count = p.length / 3;
  const ids = new Int32Array(count);
  const map = new Map();
  for (let i = 0; i < count; i++) {
    const k = Math.round(p[i * 3] * 1e4) + "," + Math.round(p[i * 3 + 1] * 1e4) + "," + Math.round(p[i * 3 + 2] * 1e4);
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
  for (let i = 0; i + 2 < count; i += 3) {
    add(ids[i], ids[i + 1]);
    add(ids[i + 1], ids[i + 2]);
    add(ids[i + 2], ids[i]);
  }
  let boundary = 0;
  let nonManifold = 0;
  edges.forEach((n) => {
    if (n === 1) boundary++;
    else if (n > 2) nonManifold++;
  });
  return { triangles: count / 3, boundary, nonManifold, edges: edges.size };
}

export function edgeStats(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  return edgeStatsOfPositions(Array.from(g.attributes.position.array));
}

// 切分：返回两侧的三角形汤、切口线段和是否真的穿过。
export function splitSoups(geo, plane, tol) {
  const pl = unitPlane(plane);
  const src = geo.index ? geo.toNonIndexed() : geo;
  const diag = diagOf(src);
  const eps = tol != null ? tol : Math.max(1e-9, diag * 1e-7);
  const areaEps = Math.max(1e-18, diag * diag * 1e-12);
  const pos = src.attributes.position;
  const triCount = pos.count / 3;
  const a = makeSoup();
  const b = makeSoup();
  const segments = [];
  let splitTris = 0;
  let coplanar = 0;
  for (let t = 0; t < triCount; t++) {
    const v = [vertexFrom(src, t * 3), vertexFrom(src, t * 3 + 1), vertexFrom(src, t * 3 + 2)];
    for (const x of v) x.d = pl.distanceToPoint(x.p);
    const hasPos = v.some((x) => x.d > eps);
    const hasNeg = v.some((x) => x.d < -eps);
    if (!hasPos && !hasNeg) {
      // 整片贴在平面上：归到 a 侧，不产生切口
      coplanar++;
      pushPoly(a, v, areaEps);
      continue;
    }
    if (!hasNeg) {
      pushPoly(a, v, areaEps);
      continue;
    }
    if (!hasPos) {
      pushPoly(b, v, areaEps);
      continue;
    }
    splitTris++;
    const pa = [];
    const pb = [];
    for (let i = 0; i < 3; i++) {
      const cur = v[i];
      const nxt = v[(i + 1) % 3];
      if (cur.d > eps) pa.push(cur);
      else if (cur.d < -eps) pb.push(cur);
      else {
        pa.push(cur);
        pb.push(cur);
      }
      if ((cur.d > eps && nxt.d < -eps) || (cur.d < -eps && nxt.d > eps)) {
        const k = cur.d / (cur.d - nxt.d);
        const m = lerpVertex(cur, nxt, k);
        pa.push(m);
        pb.push(m);
      }
    }
    pushPoly(a, pa, areaEps);
    pushPoly(b, pb, areaEps);
    const onPlane = pa.filter((x) => Math.abs(x.d) <= eps);
    if (onPlane.length === 2) segments.push([onPlane[0].p.clone(), onPlane[1].p.clone()]);
  }
  return { a, b, segments, splitTris, coplanar, diag, eps };
}

function basisOf(normal) {
  const n = normal.clone().normalize();
  const ref = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { n, u, v };
}

const signedArea = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};

function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// 用切口线段拼闭合环并三角化成封口面。返回 { status, soup, loops, reason }。
export function buildCap(segments, plane, diag) {
  const pl = unitPlane(plane);
  const q = Math.max(1e-9, diag * 1e-6);
  const key = (p) => Math.round(p.x / q) + "," + Math.round(p.y / q) + "," + Math.round(p.z / q);
  const nodes = new Map();
  const edges = [];
  const node = (k, p) => {
    let n = nodes.get(k);
    if (!n) {
      n = { p, edges: [] };
      nodes.set(k, n);
    }
    return n;
  };
  for (const [p1, p2] of segments) {
    const k1 = key(p1);
    const k2 = key(p2);
    if (k1 === k2) continue;
    const e = { a: k1, b: k2, used: false };
    edges.push(e);
    node(k1, p1).edges.push(e);
    node(k2, p2).edges.push(e);
  }
  if (!edges.length) return { status: "no_cut_edges", soup: null, loops: 0, reason: "切口没有产生边界线段" };
  for (const [k, n] of nodes) {
    if (n.edges.length !== 2) {
      return {
        status: "open_loops",
        soup: null,
        loops: 0,
        reason: "切口边界不是闭合环（有一处接了 " + n.edges.length + " 条线），无法可靠封口",
      };
    }
  }
  const loops = [];
  for (const e0 of edges) {
    if (e0.used) continue;
    const pts = [];
    let cur = e0;
    let at = e0.a;
    let closed = false;
    while (cur && !cur.used) {
      cur.used = true;
      pts.push(nodes.get(cur.a).p);
      at = cur.b;
      const next = nodes.get(at).edges.find((x) => !x.used);
      if (!next) {
        closed = at === e0.a;
        break;
      }
      cur = next;
    }
    if (!closed) return { status: "open_loops", soup: null, loops: 0, reason: "切口边界没有闭合成环，无法可靠封口" };
    if (pts.length >= 3) loops.push(pts);
  }
  if (!loops.length) return { status: "open_loops", soup: null, loops: 0, reason: "切口没有形成可封口的面" };

  const { n, u, v } = basisOf(pl.normal);
  const polys = loops.map((pts) => {
    const flat = pts.map((p) => new THREE.Vector2(p.dot(u), p.dot(v)));
    return { pts, flat, area: Math.abs(signedArea(flat)) };
  });
  const outers = [];
  const holes = [];
  for (const poly of polys) {
    let depth = 0;
    let host = null;
    for (const other of polys) {
      if (other === poly || other.area <= poly.area) continue;
      if (pointInPoly(poly.flat[0], other.flat)) {
        depth++;
        if (!host || other.area < host.area) host = other;
      }
    }
    if (depth % 2 === 0) outers.push({ poly, holes: [] });
    else {
      if (!host) return { status: "triangulate_failed", soup: null, loops: loops.length, reason: "切口环的嵌套关系无法判定" };
      holes.push({ poly, host });
    }
  }
  for (const h of holes) {
    const target = outers.find((o) => o.poly === h.host) || outers.find((o) => pointInPoly(h.poly.flat[0], o.poly.flat));
    if (!target) return { status: "triangulate_failed", soup: null, loops: loops.length, reason: "切口孔洞找不到外环" };
    target.holes.push(h.poly.flat);
  }

  const soup = makeSoup();
  let tris = 0;
  for (const o of outers) {
    let faces;
    try {
      faces = THREE.ShapeUtils.triangulateShape(o.poly.flat.map((p) => p.clone()), o.holes.map((h) => h.map((p) => p.clone())));
    } catch (e) {
      return { status: "triangulate_failed", soup: null, loops: loops.length, reason: "切口三角化失败：" + e.message };
    }
    const all = o.poly.flat.concat(...o.holes);
    for (const f of faces) {
      if (f.length !== 3) continue;
      const pa = all[f[0]];
      const pb = all[f[1]];
      const pc = all[f[2]];
      const area = Math.abs((pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x)) / 2;
      if (area <= Math.max(1e-18, diag * diag * 1e-12)) continue;
      // 封口面朝外：a 侧朝 -n，b 侧朝 +n；用朝向参数决定是否翻转
      const cross = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
      const faceNormal = cross > 0 ? n.clone() : n.clone().negate();
      const order = cross > 0 ? [pa, pb, pc] : [pa, pc, pb];
      for (const p of order) {
        // 平面上的点：n·p = -constant，所以 p = u·x + v·y - n·constant（漏掉这一项封口面会落到过原点的平行平面上）
        const world = new THREE.Vector3().addScaledVector(u, p.x).addScaledVector(v, p.y).addScaledVector(n, -pl.constant);
        soup.p.push(world.x, world.y, world.z);
        soup.n.push(faceNormal.x, faceNormal.y, faceNormal.z);
        soup.t.push(0, 0);
      }
      tris++;
    }
  }
  if (!tris) return { status: "triangulate_failed", soup: null, loops: loops.length, reason: "切口三角化没有得到有效三角形" };
  return { status: "ok", soup, loops: loops.length, triangles: tris, edges: edges.length };
}

function appendSoup(dst, src) {
  for (const key of ["p", "n", "t"]) {
    for (const x of src[key]) dst[key].push(x);
  }
}

// 完整切割：切分 + 尝试封口 + 校验。返回 { crossed, a, b, report }。
// opts.cap === false 时只切不封；opts.cap === "flip" 时封口面朝向反一次（调试用）。
export function cutGeometry(geo, plane, opts) {
  const o = opts || {};
  const split = splitSoups(geo, plane, o.tol);
  const report = {
    crossed: split.splitTris > 0 && split.a.p.length > 0 && split.b.p.length > 0,
    aTriangles: split.a.p.length / 9,
    bTriangles: split.b.p.length / 9,
    cutSegments: split.segments.length,
    coplanarTriangles: split.coplanar,
    capA: "not_attempted",
    capB: "not_attempted",
    capLoops: 0,
    reason: null,
    capped: false,
  };
  if (!report.crossed) {
    report.reason = split.a.p.length && split.b.p.length ? "平面没有产生切口" : "平面没有穿过选中部件";
    return { crossed: false, a: soupToGeometry(split.a), b: soupToGeometry(split.b), report };
  }
  if (o.cap !== false) {
    const cap = buildCap(split.segments, plane, split.diag);
    report.capLoops = cap.loops || 0;
    if (cap.status === "ok") {
      const beforeA = edgeStatsOfPositions(split.a.p);
      const beforeB = edgeStatsOfPositions(split.b.p);
      // a 侧在平面正方向，封口面朝 -n；b 侧在负方向，封口面朝 +n
      const capA = flipSoup(cap.soup);
      const capB = { p: cap.soup.p.slice(), n: cap.soup.n.slice(), t: cap.soup.t.slice() };
      const tryA = { p: split.a.p.slice(), n: split.a.n.slice(), t: split.a.t.slice() };
      const tryB = { p: split.b.p.slice(), n: split.b.n.slice(), t: split.b.t.slice() };
      appendSoup(tryA, capA);
      appendSoup(tryB, capB);
      const afterA = edgeStatsOfPositions(tryA.p);
      const afterB = edgeStatsOfPositions(tryB.p);
      const okA = afterA.boundary === beforeA.boundary - cap.edges && afterA.nonManifold <= beforeA.nonManifold;
      const okB = afterB.boundary === beforeB.boundary - cap.edges && afterB.nonManifold <= beforeB.nonManifold;
      if (okA && okB) {
        split.a = tryA;
        split.b = tryB;
        report.capA = "capped";
        report.capB = "capped";
        report.capped = true;
        report.capTriangles = cap.triangles;
      } else {
        report.capA = report.capB = "verify_failed";
        report.reason = "封口后边界边数没有按预期减少（a 侧 " + beforeA.boundary + "→" + afterA.boundary + "，b 侧 " + beforeB.boundary + "→" + afterB.boundary + "），不采用封口结果";
      }
    } else {
      report.capA = report.capB = cap.status;
      report.reason = cap.reason;
    }
  } else {
    report.capA = report.capB = "not_attempted";
    report.reason = "按设置不尝试封口";
  }
  report.aTriangles = split.a.p.length / 9;
  report.bTriangles = split.b.p.length / 9;
  return { crossed: true, a: soupToGeometry(split.a), b: soupToGeometry(split.b), report };
}

// 按切割记录重放，得到最终的部件几何。纯计算，不碰场景，Node 里也能跑。
//   baseParts: [{ id, geometry, matrix }]，matrix = 部件局部 → 装配坐标
//   cuts:      编辑记录里的 cuts（顺序重放；新部件几何直接落在装配坐标里，matrix 为单位阵）
// 返回 { parts, steps }；任何一步重放不出来就抛错，绝不返回缺件的结果。
export function replayCuts(baseParts, cuts, opts) {
  const o = opts || {};
  const live = new Map();
  const order = [];
  for (const p of baseParts) {
    live.set(p.id, { id: p.id, geometry: p.geometry, matrix: p.matrix, origin: "original", cutId: null, side: null });
    order.push(p.id);
  }
  const steps = [];
  for (const cut of cuts || []) {
    const sources = Array.isArray(cut.sourceIds) ? cut.sourceIds : [];
    if (!sources.length) throw new Error("切割记录缺少来源部件：" + cut.id);
    const picked = sources.map((id) => {
      const p = live.get(id);
      if (!p) throw new Error("切割来源部件不存在：" + id);
      return p;
    });
    const plane = planeFromRecord(cut.plane);
    const res = cutGeometry(bakeToRoot(picked), plane, { cap: o.cap !== false });
    if (!res.crossed) throw new Error("切割记录无法重放：平面没有穿过来源部件（" + cut.id + "）");
    const created = (cut.parts || []).map((cp) => ({
      id: cp.id,
      geometry: cp.side === "b" ? res.b : res.a,
      matrix: new THREE.Matrix4(),
      origin: "cut",
      cutId: cut.id,
      side: cp.side === "b" ? "b" : "a",
    }));
    for (const id of sources) {
      live.delete(id);
      order.splice(order.indexOf(id), 1);
    }
    for (const c of created) {
      live.set(c.id, c);
      order.push(c.id);
    }
    steps.push({ cut, report: res.report });
  }
  return { parts: order.map((id) => live.get(id)), steps };
}

// 供页面显示的封口状态文案：只有 capped 才说已封口。
export function capLabel(status) {
  switch (status) {
    case "capped":
      return "已封口（切口闭合，且校验通过）";
    case "not_attempted":
      return "未尝试封口";
    case "open_loops":
      return "未封口：切口边界不是闭合环";
    case "no_cut_edges":
      return "未封口：切口没有边界线段";
    case "triangulate_failed":
      return "未封口：切口三角化失败";
    case "verify_failed":
      return "未封口：封口结果没通过校验";
    default:
      return "未封口：" + String(status);
  }
}
