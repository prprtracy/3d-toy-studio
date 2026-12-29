import * as THREE from 'three';
import { buildContent } from './viewer.js';

// Only transfer copies: the original GLB buffers are shared across viewers.
function readMesh(mesh, matrix) {
  const g = mesh.geometry, pos = g.attributes.position, p = new THREE.Vector3();
  const xyz = new Float64Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(matrix).toArray(xyz, i * 3);
  }
  const idx = g.index ? g.index.array.slice() : Uint32Array.from({length: pos.count}, (_, i) => i);
  return { xyz, idx };
}

function extendGeometry(g, add, matrix) {
  if (!add.index.length && !add.edits.length) return g;
  const out = new THREE.BufferGeometry(), p = new THREE.Vector3();
  const {position, normal} = g.attributes;
  const xyz = new Float32Array(position.count * 3 + add.xyz.length);
  for (let i = 0; i < position.count; i++) p.fromBufferAttribute(position, i).toArray(xyz, i * 3);
  const inverse = matrix.clone().invert();
  for (let j=0;j<add.edits.length;j+=4) {
    p.fromArray(add.edits,j+1).applyMatrix4(inverse).toArray(xyz,add.edits[j]*3);
  }
  for (let i = 0; i < add.xyz.length; i += 3) {
    p.fromArray(add.xyz, i).applyMatrix4(inverse).toArray(xyz, position.count * 3 + i);
  }
  const n = g.index?.count ?? position.count;
  const removed=new Set(add.removed),idx=new Uint32Array(n-3*removed.size+add.index.length);
  let offset=0;
  for(let i=0;i<n;i+=3)if(!removed.has(i/3)){
    for(let j=i;j<i+3;j++)idx[offset++]=g.index?g.index.array[j]:j;
  }
  idx.set(add.index,offset);
  out.userData.jointCaps=add.caps?.map(c=>({...c,first:c.first+offset}));
  out.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeVertexNormals();
  if (normal) for (let i = 0; i < normal.count; i++) {
    p.fromBufferAttribute(normal, i).toArray(out.attributes.normal.array, i * 3);
  }
  return out;
}

export function initJoints({state, viewers, download, toast, applyPrintSource}) {
  const $ = id => document.getElementById('joint-' + id);
  const source = state.task.parts, viewer = viewers.fill, scale = viewers.workbench.holder.scale;
  const form = $('form'), run = $('run'), clear = $('clear'), explode = $('explode');
  const options = () => Object.fromEntries([...new FormData(form)].map(([k,v]) => [k, Number(v)]));
  let worker = null;
  function size() {
    const {diameter, length, gap} = options();
    $('size').textContent = form.matches(':valid') ? `孔径 ${(diameter+gap).toFixed(2)} mm · 孔深 ${(length+.35).toFixed(2)} mm` : '请检查参数范围';
  }
  size();
  if (!source || source.meshes.length < 2 || source.parts.length !== source.meshes.length ||
      source.parts.some((p,i) => p.mesh !== source.meshes[i] || p.mesh.isSkinnedMesh)) {
    $('status').textContent = '需要至少两个独立的原始拆件';
    explode.disabled = true;
    form.oninput = size;
    form.onsubmit = e => e.preventDefault();
    return {};
  }
  viewer.setColorMode('parts');
  const canvas = viewer.renderer.domElement, only = $('only'), cut = $('cut');
  const layer = new THREE.Group(), hidden = new THREE.MeshBasicMaterial({visible:false});
  viewer.scene.add(layer);
  let matrices, guides = [], pins = [], labels = [], targets = [];
  let busy = false, focused = null, editing = null, nextFocus = null, startManual = false;
  const names=source.parts.map(p=>p.item.name);
  const name = n => names.indexOf(names[n])===names.lastIndexOf(names[n]) ? names[n] : `${names[n]} (#${n+1})`;
  const layout = () => pins.map(({key,pin,center,manual,direct,a,b,axis,platform}) => ({key,pin,center,manual,direct,a,b,axis,platform}));
  const selectors=[$('a'),$('b')];
  let proposal=null, markers=[], searching=false;
  selectors.forEach((select,side)=>{
    select.replaceChildren(...source.parts.map((_,n)=>new Option(name(n),String(n))));
    select.selectedIndex=side;
    select.onchange=()=>{ if(proposal) all(); else clearPreview(); controls(); };
  });
  function clearPreview(){
    for(const m of markers){m.removeFromParent();m.geometry.dispose();m.material.dispose();}
    markers=[]; proposal=null; $('decision').hidden=true;
    $('advice').textContent=selectors[0].value===selectors[1].value?'请选择两个不同的部件':'选择相邻部件，自动试算销孔方向和位置。';
  }
  let plan=null;
  const method=rec=>rec.complete?'三方切口补面与承力座':rec.local?'局部销孔（保留开口）':rec.platforms?'承力平面':rec.thickened?'内壁加厚':rec.seat?'曲面补面':rec.item.capKey!=null?'共用切口':'相向表面';
  function clearPlan(){
    plan=null; $('plan').hidden=true; $('smart').hidden=false;
    $('choices').replaceChildren(); $('reasons').replaceChildren();
    $('skipped').hidden=true; $('skipped').open=false;
  }
  function selected(){return plan.choices.filter(c=>c.box.checked).map(c=>c.rec.item);}
  function updatePlan(){
    const count=selected().length,blocked=plan.choices.filter(c=>c.rec.warning).length;
    $('apply').disabled=busy||!count;
    $('hint').hidden=searching;
    $('hint').textContent=plan.choices.length?'预览中绿色为承力平面，橙色为销，蓝色为孔。仅添加勾选的接口。':'没有可新增的推荐接口。';
    $('close').disabled=busy&&!searching||plan.stopping;
    $('close').textContent=searching?'停止扫描':'取消方案';
    $('progress').textContent=plan.stopping?'正在完成当前检查…':searching?
      (plan.total==null?'正在筛选相邻部件…':`正在检查候选部件 ${plan.checked}/${plan.total}`):
      `推荐 ${plan.choices.length-blocked} 对 · 仅预览 ${blocked} 对 · 已选 ${count} 对 · 已有 ${plan.existing} 对 · 未通过 ${plan.rejected} 对`;
    for(const c of plan.choices){
      c.view.disabled=busy; c.box.disabled=busy||!!c.rec.warning;
      c.view.setAttribute('aria-pressed',String(c.rec===proposal));
    }
  }
  function scanStep({total,pair,rec,done}){
    if(plan.stopping){
      worker.postMessage({scanAction:'stop'}); busy=searching=false; clearPlan(); all(); return;
    }
    if(done){busy=searching=false; controls(); return;}
    if(total!=null)plan.total=total;
    if(pair){
      plan.checked++;
      if(rec?.item){
        const {a,b}=rec.item,row=document.createElement('div'),label=document.createElement('label');
        const box=document.createElement('input'),text=document.createElement('span'),tag=document.createElement('small');
        box.type='checkbox'; box.checked=!rec.warning; box.onchange=updatePlan;
        text.textContent=`${name(a)} 销 → ${name(b)} 孔`; tag.textContent=rec.warning||method(rec);
        text.append(document.createElement('br'),tag); label.append(box,text); row.append(label);
        const view=button(row,'预览',()=>{ clearPreview(); preview(rec); });
        plan.choices.push({rec,box,view}); $('choices').append(row);
      }else{
        if(pair.existing)plan.existing++; else plan.rejected++;
        const line=document.createElement('p'),reason=document.createElement('span');
        line.className='note'; reason.textContent=pair.existing?'已有接口':rec.reason;
        line.append(`${name(pair.a)} ↔ ${name(pair.b)}`,document.createElement('br'),reason);
        $('skipped').hidden=false; $('reasons').append(line);
      }
    }
    updatePlan(); worker.postMessage({scanAction:'next'});
  }
  function controls() {
    if(plan)updatePlan();
    $('scan').disabled=busy||!!plan||!!editing||!!proposal;
    selectors.forEach(s=>s.disabled=busy||!!editing);
    $('find').disabled=busy||!!editing||!!proposal||selectors[0].value===selectors[1].value;
    $('dismiss').disabled=busy||!proposal; $('confirm').disabled=busy||!proposal||!!proposal.warning;
    run.disabled = busy || !!plan;
    clear.disabled = !worker && !state.task.joints;
    $('add').disabled = busy || !!editing || !!plan;
    only.disabled = !!proposal || busy || !!editing || !pins.length;
    $('all').disabled = busy || !worker;
    cut.disabled = busy || editing?.move != null;
    $('mode').disabled=busy;
    $('cancel').disabled = busy;
    $('pairs').querySelectorAll('button').forEach(b => b.disabled = busy);
    labels.forEach(l => l.button.disabled = busy);
  }
  function release(old) {
    old?.meshes.forEach((m,i) => {
      if (m.geometry !== source.meshes[i].geometry) m.geometry.dispose();
    });
  }
  function clearLayer() {
    for (const m of layer.children) { m.geometry.dispose(); m.material.dispose();
      for (const child of m.children) { if(child.geometry!==m.geometry) child.geometry.dispose(); child.material.dispose(); } }
    layer.clear(); targets = [];
    for (const {line,button} of labels) { line.remove(); button.remove(); }
    labels = [];
  }
  function reset() {
    clearPlan(); clearPreview(); searching=false;
    worker?.terminate(); worker = null; busy = startManual = false;
    focused = editing = nextFocus = null; pins = []; guides = []; clearLayer();
    only.checked = false; $('edit').hidden = true; canvas.style.cursor = '';
    viewer.anim = null; viewer.controls.enabled = true;
    const old = state.task.joints;
    viewer.holder.scale.copy(scale); viewer.setContent(source); viewer.setSelected([]);
    viewer.setExplode(0); explode.value = 0; viewer.resetView(false);
    if (old) {
      delete state.task.joints;
      applyPrintSource(state.printSource === 'joints' ? 'model' : state.printSource);
      release(old);
    }
    $('status').textContent = '原始拆件';
    $('summary').textContent = '生成后点编号看特写，或手动选择切口。';
    $('pairs').replaceChildren(); $('files').replaceChildren(); controls();
  }
  function button(parent, text, action, cls='btn btn-outline sm') {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = text;
    b.onclick = action; parent.append(b); return b;
  }
  // Helpers live outside the export root. Guide coordinates are assembled mm;
  // highlighted triangles use the actual patched mesh's local coordinates.
  function overlay(geometry,n,color,guide=false) {
    if (!guide) geometry.computeVertexNormals();
    const material = guide ? new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,
      transparent:true,opacity:.62,depthTest:false,depthWrite:false}) :
      new THREE.MeshStandardMaterial({color,roughness:.82,vertexColors:true,emissive:color,emissiveIntensity:.035,
        polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});
    const m = new THREE.Mesh(geometry,material);
    m.matrixAutoUpdate = false; m.renderOrder = guide ? 5 : 6;
    m.userData = {n,guide}; layer.add(m); return m;
  }
  function positionHelpers() {
    viewer.scene.updateMatrixWorld(true);
    for (const m of layer.children) {
      const {n,guide} = m.userData;
      m.matrix.copy(viewer.meshes[n].matrixWorld);
      if (guide) m.matrix.multiply(matrices[n].clone().invert());
      m.matrixWorldNeedsUpdate = true;
    }
    layer.updateMatrixWorld(true);
  }
  function makeLayer(additions) {
    clearLayer();
    guides.forEach(({a,b,xyz,index},key) => [a,b].forEach((n,side) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3)); g.setIndex(index);
      const m = overlay(g,n,0x00e6a4,true);
      Object.assign(m.userData,{key,side}); targets.push(m);
    }));
    pins.forEach(({a,b,pin,ranges,center,axis},i) => {
      const ends = [a,b].map((n,side) => {
        const {first,count} = ranges[side], xyz = new Float32Array(count*3);
        const pos = viewer.meshes[n].geometry.attributes.position, v = new THREE.Vector3();
        for (let j=0;j<count;j++) v.fromBufferAttribute(pos,additions[n].index[first+j]).toArray(xyz,j*3);
        const g = new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(xyz,3));
        // Shade by actual depth in assembled mm, independent of triangle order.
        const colors = new Float32Array(xyz.length), origin = new THREE.Vector3().fromArray(center);
        const direction = new THREE.Vector3().fromArray(axis), length = options().length;
        for (let j=0;j<count;j++) {
          const depth = v.fromArray(xyz,j*3).applyMatrix4(matrices[n]).sub(origin).dot(direction);
          const t = THREE.MathUtils.clamp(depth/length,0,1);
          colors.fill(side===pin ? .64+.36*t : 1-.96*t,j*3,j*3+3);
        }
        g.setAttribute('color',new THREE.BufferAttribute(colors,3));
        const m = overlay(g,n,side===pin ? 0xff7900 : 0x007aff);
        for(const [range,color] of [[ranges[side].seat,0x00d598],[ranges[side].pad,0xb85aff]]){
          if(!range)continue;
          const coords=new Float32Array(range.count*3),surface=new THREE.BufferGeometry();
          for(let j=0;j<range.count;j++)v.fromBufferAttribute(pos,additions[n].index[range.first+j]).toArray(coords,j*3);
          surface.setAttribute('position',new THREE.BufferAttribute(coords,3));
          const helper=new THREE.Mesh(surface,new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,
            transparent:true,opacity:.35,depthTest:false,depthWrite:false}));
          helper.renderOrder=5;m.add(helper);
        }
        // Occluded profile only: a visual aid outside the STL export root.
        const ghost = new THREE.Mesh(g,new THREE.MeshBasicMaterial({
          color:side===pin ? 0xff7900 : 0x007aff,vertexColors:true,transparent:true,
          opacity:.56,depthFunc:THREE.GreaterDepth,depthWrite:false}));
        ghost.renderOrder=6; m.add(ghost);
        const profile = new THREE.LineSegments(new THREE.EdgesGeometry(g, 25),
          new THREE.LineBasicMaterial({color:side===pin ? 0xff7000 : 0x005bff,
            transparent:true,opacity:.92,depthFunc:THREE.GreaterDepth,depthWrite:false}));
        profile.renderOrder=7; m.add(profile);
        m.userData.point = v.fromArray(center).applyMatrix4(matrices[n].clone().invert());
        return m;
      });
      if (pin) ends.reverse();
      const line = document.createElement('div'); line.className = 'joint-link'; canvas.parentElement.append(line);
      const badge = button(canvas.parentElement,`#${i+1}`,()=>focus(i),'joint-number');
      labels.push({line,button:badge,ends});
    });
    positionHelpers();
  }
  const endpoints = l => l.ends.map(m=>m.userData.point.clone().applyMatrix4(m.matrixWorld));
  viewer.scene.onBeforeRender = () => {
    if (!labels.length) return;
    const w=canvas.clientWidth,h=canvas.clientHeight, placed=[];
    for (const l of labels) {
      const [a,b]=endpoints(l).map(v=>v.project(viewer.camera));
      l.line.hidden = l.button.hidden = !l.ends[0].visible || [a,b].some(v=>Math.abs(v.z)>1);
      if (l.line.hidden) continue;
      const x=(1+a.x)*w/2,y=(1-a.y)*h/2,dx=(b.x-a.x)*w/2,dy=(a.y-b.y)*h/2;
      l.line.style.width=`${Math.hypot(dx,dy)}px`;
      l.line.style.transform=`translate(${x}px,${y}px) rotate(${Math.atan2(dy,dx)}rad)`;
      const left=x+dx/2; let top=y+dy/2-22;
      while(placed.some(([u,v])=>Math.abs(u-left)<36 && Math.abs(v-top)<27)) top-=28;
      placed.push([left,top]); l.button.style.left=`${left}px`; l.button.style.top=`${top}px`;
    }
  };
  function display() {
    const pair = proposal?.item ?? (editing ? guides[cut.value] : pins[focused]);
    // Material-only hiding preserves object visibility for independent STL exports.
    $('status').textContent=proposal ? '推荐位置 · 尚未添加' : editing ? (editing.direct ? (editing.first?'选择凹孔部件':'选择凸销位置') : '选择切面') : pair ? `#${focused+1} · Ø${options().diameter} × ${options().length} mm${only.checked ? "" : " · 透视轮廓"}` : pins.length ? '拼接预览' : state.task.joints ? '未生成定位销' : '原始拆件';
    viewer.applyMaterials();
    viewer.meshes.forEach((m,n) => {
      if (only.checked || editing?.first?.a===n || (pair && n!==pair.a && n!==pair.b)) m.material=hidden;
    });
    labels.forEach(({ends},i)=>ends.forEach(m=>{m.visible=!proposal && !editing && (focused===null || focused===i); for (const helper of m.children) helper.visible=!only.checked && focused===i;}));
    targets.forEach(m=>m.visible=!!editing && !editing.direct && (!pair || m.userData.key===Number(cut.value)));
    canvas.style.cursor = editing ? 'crosshair' : '';
    $('edit').hidden = !editing; controls();
  }
  function spread(value) {
    explode.value=value;
    const joint=proposal ? {...proposal.item,pin:0} : !editing && pins[focused];
    viewer.setExplode(joint ? 0 : value/100);
    if (joint && value) {
      // Separate along the insertion axis, not the part centroids. Keep home poses for export.
      viewer.scene.updateMatrixWorld(true);
      const {a,b,pin,axis}=joint;
      const world=viewer.meshes[a].matrixWorld.clone().multiply(matrices[a].clone().invert());
      const delta=new THREE.Vector3().fromArray(axis).transformDirection(world)
        .multiplyScalar(value/70*Math.max(3*options().length,3*options().diameter)/viewer.mmPerUnit);
      [a,b].forEach((n,side)=>{
        const {obj,home}=viewer.parts[n];
        const inverse=new THREE.Matrix3().setFromMatrix4(obj.parent.matrixWorld.clone().invert());
        obj.position.copy(home).addScaledVector(delta.clone().applyMatrix3(inverse),side===pin ? -1 : 1);
      });
    }
    positionHelpers();
  }
  function zoom(a,b,radius,normal) {
    const mid=a.clone().lerp(b,.5), axis=b.clone().sub(a).normalize();
    let dir=normal || viewer.camera.position.clone().sub(viewer.controls.target).normalize();
    if (dir.y<0) dir.negate();
    const side=dir.clone().addScaledVector(axis,-dir.dot(axis));
    if (side.lengthSq()<.01) side.crossVectors(axis,Math.abs(axis.y)<.9 ? new THREE.Vector3(0,1,0) : new THREE.Vector3(1,0,0));
    if (axis.lengthSq()) dir=side.normalize().addScaledVector(normal ? dir : axis,normal ? 1.35 : -.85).normalize();
    const distance=(a.distanceTo(b)/2+radius)*4.8/Math.min(1,viewer.camera.aspect);
    viewer.focused=true; viewer.flyTo(mid.clone().addScaledVector(dir,Math.max(distance,viewer.controls.minDistance)),mid,500);
  }
  function focus(i) {
    clearPreview(); editing=null; focused=i; spread(35); display();
    zoom(...endpoints(labels[i]),Math.max(options().length,options().diameter)/viewer.mmPerUnit);
  }
  function all() {
    clearPreview(); editing=focused=null; only.checked=false; spread(35); display(); viewer.resetView(true);
  }
  function locate() {
    spread(35); display();
    if (!cut.value) return viewer.resetView(true);
    const [a,b]=targets.filter(m=>m.visible), g=a.geometry;
    g.computeBoundingSphere(); const {center,radius}=g.boundingSphere;
    const normal=new THREE.Vector3().fromArray(guides[cut.value].normal);
    zoom(a.localToWorld(center.clone()),b.localToWorld(center.clone()),radius/viewer.mmPerUnit,normal.transformDirection(a.matrixWorld));
  }
  function edit(move=null,direct=!guides.length || !!pins[move]?.direct) {
    clearPlan(); clearPreview(); editing={move,direct}; focused=null; only.checked=false;
    cut.value=direct || move===null ? '' : String(pins[move].key);
    cut.hidden=direct;
    $('mode').hidden=move!==null&&!direct;
    $('mode').textContent=direct ? (guides.length&&move===null?'选择已有切口':'重新选点') : '直接点表面';
    $('help').textContent=direct ? '① 点凸销所在的原始接触面，再点另一件。请选相向且紧邻的接触面。曲面或薄壁会自动尝试补面、向封闭内腔加厚。' : move===null ? '点绿色切面放销；点部件定位切口。没有切口可直接点表面。' : `移动 #${move+1}：点击绿色切面指定新位置，销孔方向不变。`;
    locate();
  }
  $('mode').onclick=()=>edit(editing.move,!editing.direct||!!editing.first||!guides.length||editing.move!==null);
  let down;
  canvas.addEventListener('pointerdown',e=>{down=e.button===0 ? e : null;});
  canvas.addEventListener('pointerup',e=>{
    if (!editing || busy || !down || down.pointerId!==e.pointerId || Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY)>5) return;
    const rect=canvas.getBoundingClientRect(), ray=new THREE.Raycaster();
    ray.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},viewer.camera);
    const list=layout(),i=editing.move??list.length;
    const body=ray.intersectObjects(viewer.meshes.filter(m=>m.material.visible),false)[0];
    const hit=ray.intersectObjects(targets.filter(m=>m.visible),false)[0];
    if(editing.direct || !hit || (!cut.value && body && body.distance+0.01/viewer.mmPerUnit<hit.distance)){
      if(!body)return toast('请点击可见部件');
      const n=viewer.meshes.indexOf(body.object);
      const center=body.object.worldToLocal(body.point.clone()).applyMatrix4(matrices[n]);
      if(!editing.direct){
        if(editing.move!==null)return toast('请点击绿色切面');
        const choices=targets.filter(m=>m.userData.n===n);
        if(choices.length){
          const distance=m=>{m.geometry.computeBoundingSphere();return m.geometry.boundingSphere.center.distanceToSquared(center);};
          cut.value=String(choices.sort((a,b)=>distance(a)-distance(b))[0].userData.key);
          $('help').textContent='已定位到此部件的切口，点绿色面放销。也可从列表切换切口。';
          return locate();
        }
        edit(null,true);
      }
      if(!editing.first){
        const axis=body.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(matrices[n]));
        const capKey=body.object.geometry.userData.jointCaps?.find(c=>3*body.faceIndex>=c.first&&3*body.faceIndex<c.first+c.count)?.key;
        editing.first={a:n,capKey,center:center.toArray(),axis:axis.toArray(),direct:true,manual:true,pin:0};
        $('mode').textContent='重新选点';
        $('help').textContent=`② 已暂时隐藏凸销件「${name(n)}」。点击接收凹孔的部件，孔位将沿销轴自动对齐。`;
        return display();
      }
      list[i]={...editing.first,b:n};return rebuild(list,i);
    }
    const {key,side}=hit.object.userData;
    list[i]={key,platform:list[i]?.platform,pin:list[i]?.pin ?? side,center:hit.object.worldToLocal(hit.point).toArray(),manual:true};
    rebuild(list,i);
  });
  function rebuild(list,i) {
    if(proposal){clearPreview(); display();}
    busy=true; nextFocus=i; controls(); $('status').textContent='正在校验销孔…'; worker.postMessage({layout:list});
  }
  function show({additions, results, remaining, audit, guides: initial}) {
    clearPlan();
    const old=state.task.joints;
    const root = source.root.clone(true);
    let i = 0, triangles = 0;
    root.traverse(m => {
      if (!m.isMesh) return;
      m.geometry = extendGeometry(m.geometry, additions[i], matrices[i]);
      triangles += (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3;
      i++;
    });
    const content = buildContent(root, source.parts.map(p => p.item));
    content.triangles = triangles;
    state.task.joints = content;
    viewer.setContent(content);
    if (initial) {
      guides=initial; cut.replaceChildren(new Option('全部可选切口',''));
      guides.forEach(({a,b},i)=>cut.add(new Option(`${i+1} · ${name(a)} ↔ ${name(b)}`,String(i))));
    }
    pins=results.filter(r=>r.pin!=null).sort((a,b)=>a.order-b.order);
    editing=focused=null; busy=false;
    if (!pins.length) only.checked=false;
    $('pairs').replaceChildren(); $('files').replaceChildren();
    $('status').textContent=pins.length ? '拼接预览' : '未生成定位销';
    const refined=additions.some(a=>a.edits.length);
    const total=new Set(results.filter(r=>!r.direct&&!r.local).map(r=>r.key)).size, rebuilt=new Set(results.filter(r=>r.rebuilt).map(r=>r.key)).size;
    const report=options().rebuild?`切口重建 ${rebuilt}/${total} 对${total>rebuilt?'（未满足轮廓或网格要求的沿用原封口）':''} · `:'';
    $('summary').textContent=`${report}${refined?'已局部修边':'保留原边界'} · 销孔 ${pins.length} 对 · 仅封口 ${results.filter(r=>r.pin==null).length} 对 · 剩余开口 ${remaining.reduce((a,b)=>a+b,0)} 个`;
    const seats=pins.filter(p=>p.seat).length;
    if(seats)$('summary').textContent+=` · 智能座 ${seats} 对（特写：绿色补面，紫色内壁加厚）`;
    if(pins.some(p=>p.complete))$('summary').textContent+=' · 三方切口已补齐，仅校验新增结构，打印前请复查整件';
    if(audit?.some(a=>a.duplicates))$('summary').textContent+=' · 原网格存在重复有向边';
    if(pins.some(p=>p.local))$('summary').textContent+=' · 局部销孔未封闭其余开口，打印前需修复';
    pins.forEach(({a,b,pin,seat,thickened,platform,local,complete},i)=>{
      const row=document.createElement('div'); $('pairs').append(row);
      button(row,`#${i+1}　${name(pin?b:a)} 销 → ${name(pin?a:b)} 孔${complete?" · 三方补面":local?" · 局部销孔":platform?" · 承力平面":thickened?" · 内壁加厚":seat?" · 曲面座":""}`,()=>focus(i));
      button(row,'移动',()=>edit(i));
      button(row,'删除',()=>rebuild(layout().filter((_,j)=>j!==i),null));
    });
    if (!pins.length) $('pairs').textContent=guides.length ? '可手动选点，空间不足时请减小销直径或长度。' : '未找到可配对的切口。';
    source.parts.forEach(({id,item}, n) => {
      const row = document.createElement('div'), label = document.createElement('span');
      label.textContent = `${item.name} · 开口 ${remaining[n]}` + (audit?.[n]?.duplicates ? ' · 原网格重复有向边 '+audit[n].duplicates : '') + (item.nonManifoldEdges ? ' · 非流形' : '');
      if (remaining[n] || item.nonManifoldEdges) label.className = 'joint-warn';
      row.append(label); $('files').append(row);
      button(row, 'STL', () => {
        const out = viewer.exportSTL({ids:[id], rule:'single', base:false});
        download(out.blob, state.taskId + '-' + id + '.stl', out.info);
      });
    });
    applyPrintSource(results.length || refined ? 'joints' : state.printSource); release(old);
    makeLayer(additions);
    if (startManual) edit();
    else if (nextFocus!==null) focus(nextFocus);
    else if (initial && pins.length) focus(0);
    else { spread(35); display(); viewer.resetView(false); }
    startManual=false; nextFocus=null;
  }
  function fail(message) {
    reset(); $('status').textContent='生成失败'; $('summary').textContent=message; toast(message);
  }
  function preview(rec){
    busy=searching=false;
    if(!rec.item){
      display(); $('advice').textContent=rec.reason;
      if(!state.task.joints)$('status').textContent='原始拆件';
      return;
    }
    proposal=rec; focused=editing=null; only.checked=false;
    const {a,b,center}=rec.item;
    markers=[a,b].map((n,i)=>{
      const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.BufferAttribute(rec.profiles[i],3));
      return overlay(g,n,i?0x007aff:0xff7900,true);
    });
    if(rec.transitions)[a,b].forEach((n,i)=>{
      const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.BufferAttribute(rec.transitions[i],3));
      const m=overlay(g,n,0x68dcd3,true);
      m.material.opacity=.24; m.renderOrder=4; markers.push(m);
    });
    if(rec.platforms)[a,b].forEach((n,i)=>{
      const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.BufferAttribute(rec.platforms[i],3));
      markers.push(overlay(g,n,0x00d598,true));
    });
    $('decision').hidden=!!plan;
    $('advice').textContent=rec.warning||(rec.local?`橙色销：${name(a)} → 蓝色孔：${name(b)} · 仅添加局部销孔，其余开口需在打印前修复。`:`橙色销：${name(a)} → 蓝色孔：${name(b)} · ${method(rec)}。该位置已通过试算。`);
    spread(35); display();
    zoom(...markers.slice(0,2).map(m=>new THREE.Vector3().fromArray(center).applyMatrix4(m.matrixWorld)),Math.max(options().length,options().diameter)/viewer.mmPerUnit);
  }
  function generate(manual=false,pair=null,scanAction=null) {
    if (busy || !form.reportValidity()) return;
    if(plan)return;
    if(!(pair||scanAction)||!worker)reset();
    busy=true; startManual=manual; searching=!!(pair||scanAction);
    if(scanAction){
      plan={choices:[],checked:0,rejected:0,existing:0,stopping:false};
      $('plan').hidden=false; $('smart').hidden=true; all();
      if(worker)return worker.postMessage({layout:layout(),scanAction});
    }else if(pair){
      $('advice').textContent='正在搜索接触区域并试算销孔…'; controls();
      if(worker)return worker.postMessage({layout:layout(),pair});
    }else{
      $('status').textContent='正在匹配切口…'; $('summary').textContent='正在检查销孔空间…';
    }
    try {
      source.root.updateMatrixWorld(true);
      const mm=scale.clone().multiplyScalar(state.task.mmPerUnit);
      matrices=source.meshes.map(m=>new THREE.Matrix4().makeScale(mm.x,mm.y,mm.z).multiply(m.matrixWorld));
      const parts=source.meshes.map((m,i)=>readMesh(m,matrices[i]));
      const job=worker=new Worker(new URL('./joint-worker.js',import.meta.url),{type:'module'});
      controls();
      job.onerror=e=>{
        if(worker!==job)return;
        const reason=e.message || '无法启动本地计算';
        if(plan)clearPlan();
        if(searching&&state.task.joints)return preview({reason});
        fail(reason);
      };
      job.onmessage=({data})=>{
        if(worker!==job) return;
        if(data.step)return scanStep(data.step);
        if(searching && data.recommendation)return preview(data.recommendation);
        if(data.error) {
          if(plan && searching)clearPlan();
          if(plan){
            busy=false; nextFocus=null; display(); $('progress').textContent=data.error;
            return toast(data.error);
          }
          if(searching && state.task.joints)return preview({reason:data.error});
          if(!state.task.joints) return fail(data.error);
          busy=false; nextFocus=null; controls(); $('status').textContent='未修改 · '+data.error;
          if(editing) $('help').textContent=data.error;
          return toast(data.error);
        }
        try { show(data); } catch(err) { fail(err.message); }
      };
      job.postMessage({parts,options:options(),pair,scanAction,layout:manual||searching ? [] : undefined},parts.flatMap(p=>[p.xyz.buffer,p.idx.buffer]));
    } catch(err) { fail(err.message); }
  }
  form.onsubmit=e=>{e.preventDefault(); generate();};
  clear.onclick=reset;
  form.oninput=e=>{ if(e.target.type==='number'||['smooth','rebuild'].includes(e.target.name)) { if(worker) reset(); size(); } };
  explode.oninput=()=>spread(Number(explode.value));
  $('scan').onclick=()=>generate(false,null,'start');
  $('close').onclick=()=>{
    if(searching){plan.stopping=true; updatePlan(); return;}
    clearPlan(); all();
  };
  $('apply').onclick=()=>{
    if(!plan||busy)return;
    const items=selected();
    if(items.length)rebuild([...layout(),...items],pins.length);
  };
  $('find').onclick=()=>generate(false,selectors.map(s=>Number(s.value)));
  $('confirm').onclick=()=>{ if(proposal&&!proposal.warning&&!busy)rebuild([...layout(),proposal.item],pins.length); };
  $('dismiss').onclick=all;
  $('add').onclick=()=>state.task.joints ? edit() : generate(true);
  $('all').onclick=all; $('cancel').onclick=all; cut.onchange=locate; only.onchange=display;
  document.querySelector('[data-reset="fill"]')?.addEventListener('click',()=>{if(worker && !busy) all();});
  reset();
  return {syncScale() { if (!viewer.holder.scale.equals(scale)) reset(); }};
}
