// 部件对齐（读时）：把补齐结果的部件条目按节点名对齐到原始拆件。
//
// 旧清单里的补面条目按位置编号：同一个零件在拆件里叫「部件 0」，在补齐结果里可能叫「部件 7」。
// 只有节点名（tripo_part_N）是两边对应的。这里只在内存里改，不重写清单文件；重复调用结果不变。
// 对齐之后同一个零件在两边用同一个 id、序号和名称：切换「补齐结果 / 原始拆件」时选中的是同一个零件，分色也一致。

export function alignCompleteItems(partItems, completeItems) {
  const byNode = new Map((partItems || []).map((it) => [String(it.node), it]));
  const used = new Set();
  let extra = 0;
  return (completeItems || []).map((row, i) => {
    const src = byNode.get(String(row.node));
    if (src && !used.has(src.id)) {
      used.add(src.id);
      return { ...row, id: src.id, index: src.index, name: src.name };
    }
    extra++;
    return { ...row, id: "part-c" + i, index: 1000 + i, name: "新增部件 " + extra };
  });
}

// 就地把清单里的补面条目对齐；没有补面结果时原样返回。
export function alignManifest(manifest) {
  if (!manifest || !manifest.complete || !Array.isArray(manifest.complete.items)) return manifest;
  manifest.complete.items = alignCompleteItems(manifest.parts ? manifest.parts.items : [], manifest.complete.items);
  return manifest;
}
