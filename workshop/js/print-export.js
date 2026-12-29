// 打印导出：把可见网格烘焙成导出几何。
// 只用 three 的数学部分，不碰 DOM / WebGL，浏览器和 Node 离线测试都能直接跑。
//
// 关键约定：
//   · 爆炸间距只是展示偏移。导出矩阵沿父链累乘时，部件节点一律用「原始装配位置」(home)，
//     所以导出几何与爆炸百分比无关；用户在工作台里做的缩放 / 旋转 / 平移照常保留。
//   · 视口是 Y 朝上，打印文件按 Z 朝上导出：绕 X 轴 +90°，(x, y, z) → (x, -z, y)。
//     导出后 X = 宽（右），Y = 深（模型正面朝 -Y），Z = 高（上）。
//   · 单位由调用方给的 scale 决定：STL 用毫米，GLB 用米。
import * as THREE from "../vendor/three.module.js";

export const EXPORT_RULES = {
  assembly: {
    id: "assembly",
    label: "原始装配位置",
    desc: "部件保持模型里的相对位置（装配坐标），不归零",
  },
  single: {
    id: "single",
    label: "单件归零落地",
    desc: "一次只导出一个部件：底面中心移到原点，最低点落在 Z = 0",
  },
  landed: {
    id: "landed",
    label: "整组归零落地",
    desc: "一组部件作为一个整体：底面中心移到原点，最低点落在 Z = 0，成员相对位置不变",
  },
};

export const EXPORT_AXES = { x: "X 宽（右）", y: "Y 深（正面朝 -Y）", z: "Z 高（上）" };
export const EXPORT_UNIT = { mm: "毫米", m: "米" };

const Y_UP_TO_Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);

function localMatrixOf(o, homeOf) {
  if (o.matrixAutoUpdate === false) return o.matrix.clone();
  const home = homeOf ? homeOf(o) : null;
  return new THREE.Matrix4().compose(home || o.position, o.quaternion, o.scale);
}

// 沿父链累乘出导出用矩阵。homeOf(对象) 返回该对象的原始装配位置时，用它代替当前（含爆炸）位置。
export function printMatrixOf(object, homeOf) {
  const chain = [];
  for (let o = object; o; o = o.parent) chain.push(o);
  const m = new THREE.Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) m.multiply(localMatrixOf(chain[i], homeOf));
  return m;
}

// items: [{ id, mesh }]；opts:
//   scale      数值，单位换算（毫米或米）
//   unit       "mm" | "m"，只用于回传说明
//   rule       "assembly" | "single"
//   ids        只导出这些部件 id（不给则全部）
//   isVisible  (mesh) => boolean
//   homeOf     (object) => Vector3 | null，部件对象的原始装配位置
//   base       { mesh, include }，底座只在装配规则下参与
export function bakePrintGroup(items, opts) {
  const o = opts || {};
  const rule = o.rule === "single" || o.rule === "landed" ? o.rule : "assembly";
  const unit = o.unit === "m" ? "m" : "mm";
  const scale = o.scale;
  if (!(scale > 0)) throw new Error("导出比例无效");
  const ids = o.ids ? new Set(o.ids) : null;
  const picked = items.filter((it) => (!ids || ids.has(it.id)) && (!o.isVisible || o.isVisible(it.mesh)));
  if (!picked.length) throw new Error("没有可导出的部件");
  if (rule === "single" && picked.length !== 1) {
    throw new Error("「单件归零落地」一次只能导出一个部件，当前是 " + picked.length + " 个");
  }

  const toPrint = new THREE.Matrix4().makeScale(scale, scale, scale).multiply(Y_UP_TO_Z_UP);
  const group = new THREE.Group();
  const baked = [];
  const add = (src, id) => {
    const m = new THREE.Matrix4().copy(toPrint).multiply(printMatrixOf(src, o.homeOf));
    const c = new THREE.Mesh(src.geometry, src.material);
    c.applyMatrix4(m); // 变换放在导出对象上，不改共享几何
    c.userData.partId = id;
    group.add(c);
    baked.push(c);
  };
  for (const it of picked) add(it.mesh, it.id);
  let withBase = false;
  // 底座只在「装配规则 + 没有指定部件」时参与，指定部件导出时一律不带
  if (rule === "assembly" && !ids && o.base && o.base.include && o.base.mesh) {
    add(o.base.mesh, null);
    withBase = true;
  }

  group.updateMatrixWorld(true);
  let shifted = null;
  if (rule === "single" || rule === "landed") {
    const box = new THREE.Box3().setFromObject(group);
    shifted = new THREE.Vector3(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z);
    const t = new THREE.Matrix4().makeTranslation(shifted.x, shifted.y, shifted.z);
    for (const c of baked) c.applyMatrix4(t);
    group.updateMatrixWorld(true);
  }

  const box = new THREE.Box3().setFromObject(group);
  let triangles = 0;
  for (const c of baked) {
    const g = c.geometry;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  }
  return {
    group,
    info: {
      rule,
      ruleLabel: EXPORT_RULES[rule].label,
      unit,
      unitLabel: EXPORT_UNIT[unit],
      axes: EXPORT_AXES,
      scale,
      parts: picked.map((it) => it.id),
      withBase,
      triangles,
      bbox: { min: box.min.toArray(), max: box.max.toArray(), size: box.getSize(new THREE.Vector3()).toArray() },
      shifted: shifted ? shifted.toArray() : null,
    },
  };
}

// 把导出组摊平成三角形顶点序列，供离线测试逐顶点比较（不依赖文件大小）。
export function triangleSoup(group) {
  const out = [];
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    const pos = g.attributes.position;
    const idx = g.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i++) {
      const k = idx ? idx.getX(i) : i;
      const v = new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld);
      out.push(Math.round(v.x * 1e4) / 1e4, Math.round(v.y * 1e4) / 1e4, Math.round(v.z * 1e4) / 1e4);
    }
  });
  return out;
}
