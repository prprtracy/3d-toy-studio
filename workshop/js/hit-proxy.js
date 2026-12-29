// 射线命中检测用的低面数替身。
// 模型有两百万三角形，three.js 的射线检测要逐个三角形算，每次一百多毫秒，鼠标一动就卡。
// 这里把顶点按粗网格聚类：落在同一个格子里的顶点合成一个，三角形三个顶点落在不同格子才保留。
// 替身和原模型同形，误差不超过一个格子，检测只要一两毫秒。
import * as THREE from "three";

const PROXY_MATERIAL = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
const MIN_TRIS = 4000; // 三角形不多的网格直接检测，不做替身
const CELLS = 72; // 最长边切成的格数
const cache = new WeakMap(); // 原网格 → 替身（没有替身时是 null）

// 返回替身网格；三角形少或没有几何体时返回 null，调用方直接检测原网格。
export function hitProxy(mesh) {
  if (cache.has(mesh)) return cache.get(mesh);
  const proxy = build(mesh);
  cache.set(mesh, proxy);
  return proxy;
}

// 替身不挂在模型下面（模型被克隆时不该把它带上），查询前把原模型的变换抄给它。
export function syncProxy(target) {
  const source = target.userData.hitProxyOf;
  if (source) target.matrixWorld.copy(source.matrixWorld);
  return target;
}

function build(mesh) {
  const geo = mesh.geometry;
  const pos = geo && geo.attributes && geo.attributes.position;
  if (!pos) return null;
  const index = geo.index;
  const triCount = (index ? index.count : pos.count) / 3;
  if (triCount <= MIN_TRIS) return null;

  if (!geo.boundingBox) geo.computeBoundingBox();
  const box = geo.boundingBox;
  const span = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) || 1;
  const scale = CELLS / span;
  const nx = Math.max(1, Math.ceil((box.max.x - box.min.x) * scale)) + 1;
  const ny = Math.max(1, Math.ceil((box.max.y - box.min.y) * scale)) + 1;
  const nz = Math.max(1, Math.ceil((box.max.z - box.min.z) * scale)) + 1;

  // 每个顶点落在哪个格子里；每个格子记一个中心点
  const count = pos.count;
  const cellOf = new Int32Array(count);
  const ids = new Map();
  const verts = [];
  const direct = !pos.isInterleavedBufferAttribute && !pos.normalized && pos.itemSize === 3;
  const arr = direct ? pos.array : null;
  const minX = box.min.x, minY = box.min.y, minZ = box.min.z;
  for (let i = 0; i < count; i++) {
    const px = direct ? arr[i * 3] : pos.getX(i);
    const py = direct ? arr[i * 3 + 1] : pos.getY(i);
    const pz = direct ? arr[i * 3 + 2] : pos.getZ(i);
    const x = Math.min(nx - 1, Math.max(0, Math.floor((px - minX) * scale)));
    const y = Math.min(ny - 1, Math.max(0, Math.floor((py - minY) * scale)));
    const z = Math.min(nz - 1, Math.max(0, Math.floor((pz - minZ) * scale)));
    const key = x + nx * (y + ny * z);
    let id = ids.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      ids.set(key, id);
      verts.push(minX + (x + 0.5) / scale, minY + (y + 0.5) / scale, minZ + (z + 0.5) / scale);
    }
    cellOf[i] = id;
  }

  // 三个顶点落在不同格子的三角形才保留
  const out = [];
  const total = index ? index.count : count;
  const idx = index ? index.array : null;
  for (let t = 0; t < total; t += 3) {
    const a = cellOf[idx ? idx[t] : t];
    const b = cellOf[idx ? idx[t + 1] : t + 1];
    const c = cellOf[idx ? idx[t + 2] : t + 2];
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
  if (out.length < 3) return null;

  const proxyGeo = new THREE.BufferGeometry();
  proxyGeo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  proxyGeo.setIndex(out);
  const proxy = new THREE.Mesh(proxyGeo, PROXY_MATERIAL);
  proxy.matrixAutoUpdate = false;
  proxy.userData.hitProxyOf = mesh;
  return proxy;
}
