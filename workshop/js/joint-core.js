import {Vector3 as V,Vector2,ShapeUtils,Box2,Box3,Triangle,Ray} from '../vendor/three.module.js';
// Cancel opposite directed edges after welding identical positions at UV seams.
export function loops({xyz,idx},border,stats,chords) {
  const map=new Map(), ids=new Uint32Array(xyz.length/3), edges=new Map(), N=ids.length;
  for(let i=0;i<N;i++){
    const k=xyz[3*i]+','+xyz[3*i+1]+','+xyz[3*i+2];
    if(!map.has(k)) map.set(k,i);
    ids[i]=map.get(k);
  }
  map.clear();
  const seen=stats&&new Set();
  for(let i=0;i<idx.length;i++){
    const a=ids[idx[i]], b=ids[idx[i%3===2?i-2:i+1]];
    if(seen){if(a===b||seen.has(a*N+b))stats.duplicates++;seen.add(a*N+b);}
    if(a!==b&&!edges.delete(b*N+a)) edges.set(a*N+b,true);
  }
  const next=new Map(), bad=new Set(), incoming=new Set(), result=[];
  for(const k of edges.keys()){
    const a=Math.floor(k/N),b=k%N;
    border?.push([a,b]);
    if(next.has(a))bad.add(a);if(incoming.has(b))bad.add(b);
    next.set(a,b);incoming.add(b);
  }
  // A diagonal already occupied by two shell triangles cannot be reused by a cap.
  if(chords)for(const edge of seen){
    const a=Math.floor(edge/N),b=edge%N;
    if(next.has(a)&&next.has(b)&&seen.has(b*N+a))chords.add(edge);
  }
  for(const start of next.keys()){
    let i=start, ring=[],ok=true;
    while(next.has(i)){
      if(bad.has(i))ok=false;
      ring.push(i);const n=next.get(i);next.delete(i);i=n;
    }
    if(ok&&i===start&&ring.length>=3)result.push(ring.reverse());
  }
  return result;
}
const point=(p,i)=>new V().fromArray(p.xyz,3*i);
// Match reversed boundary edges, including shared stretches of branched cuts.
// Move both copies (and UV duplicates) together; lock ambiguous junctions.
function refine(parts,borders){
 const nodes=new Map(),edges=new Map(),edits=parts.map(()=>[]);
 const key=(x,i)=>Math.round(x[i]*1e4)+','+Math.round(x[i+1]*1e4)+','+Math.round(x[i+2]*1e4);
 function node(m,i){
  const k=key(parts[m].xyz,3*i);
  if(!nodes.has(k))nodes.set(k,{id:nodes.size,p:point(parts[m],i),links:[],refs:[],faces:[],degree:0});
  return nodes.get(k);
 }
 borders.forEach((list,m)=>{for(const [i,j] of list){
  const a=node(m,i),b=node(m,j);a.degree++;b.degree++;
  const k=a.id+':'+b.id,other=edges.get(b.id+':'+a.id);
  if(other!==undefined&&other!==m){a.links.push(b);b.links.push(a);}
  edges.set(k,m);
 }});
 const active=[...nodes.values()].filter(n=>n.degree===4&&n.links.length===2&&n.links[0]!==n.links[1]&&n.links.every(v=>v.p.distanceTo(n.p)<=1.5));
 if(!active.length)return edits;
 parts.forEach(({xyz,idx},m)=>{
  if(!borders[m].length)return;
  const local=new Set(borders[m].flat().map(i=>nodes.get(key(xyz,3*i))));
  const refs=new Array(xyz.length/3);
  for(let i=0;i<refs.length;i++){
   const n=nodes.get(key(xyz,3*i));if(!local.has(n))continue;
   refs[i]=n;n.refs.push([m,i]);
  }
  for(let i=0;i<idx.length;i+=3){
   if(!refs[idx[i]]&&!refs[idx[i+1]]&&!refs[idx[i+2]])continue;
   const vs=[idx[i],idx[i+1],idx[i+2]].map(j=>refs[j]||{p:point(parts[m],j)});
   const normal=()=>new V().subVectors(vs[1].p,vs[0].p).cross(new V().subVectors(vs[2].p,vs[0].p));
   const orig=normal(),area=orig.lengthSq();
   const safe=()=>{const v=normal(),d=v.dot(orig);return d>.32*area&&d*d>.5*area*v.lengthSq();};
   for(const v of vs)v.faces?.push(safe);
  }
 });
 for(const n of active)n.home=n.p.clone();
 for(let pass=0;pass<5;pass++){
  for(const n of active){
   const [a,b]=n.links, target=a.p.clone().lerp(b.p,.5);
   n.step=target.sub(n.p).multiplyScalar(.55);
  }
  for(const n of active){
   const prev=n.p.clone();
   for(let i=0;i<5;i++){
    n.p.copy(prev).addScaledVector(n.step,2**-i);
    if(n.p.distanceTo(n.home)<=.35&&n.faces.every(test=>test()))break;
    n.p.copy(prev);
   }
  }
 }
 for(const n of active)if(!n.p.equals(n.home))for(const [m,i] of n.refs){
  n.p.toArray(parts[m].xyz,3*i);edits[m].push(i,...n.p.toArray());
 }
 return edits;
}

function match(a,b){
  if(a.mesh===b.mesh||a.ps.length!==b.ps.length)return false;
  const n=a.ps.length,k=b.ps.findIndex(p=>p.distanceTo(a.ps[0])<.001);
  return k>=0&&a.ps.every((p,i)=>p.distanceTo(b.ps[(k+n-i)%n])<.001);
}
// Try oblique projections too: a seam can fold back on its average plane.
function* planes(ps){
 const n=ps.reduce((a,p,i)=>a.add(p.clone().cross(ps[(i+1)%ps.length])),new V()).normalize();
 const u=new V().crossVectors(n,Math.abs(n.x)<.8?new V(1,0,0):new V(0,1,0)).normalize(),v=n.clone().cross(u);
 for(let i=0;i<160;i++){
  const d=Math.sqrt(i/70),t=i*2.4,z=n.clone().addScaledVector(u,d*Math.cos(t)).addScaledVector(v,d*Math.sin(t)).normalize();
  const y=z.clone().cross(u).normalize(),x=y.clone().cross(z),poly=ps.map(p=>new Vector2(p.dot(x),p.dot(y)));
  const faces=ShapeUtils.triangulateShape(poly,[]);
  if(faces.length===ps.length-2&&faces.every(([a,b,c])=>poly[b].clone().sub(poly[a]).cross(poly[c].clone().sub(poly[a]))>1e-10)) yield {x,y,z,poly,faces};
 }
}
export function pairs(parts,remaining=[],unmatched=[],borders=[],audit,chords){
 const rings=parts.flatMap((p,mesh)=>{
   const stats=audit||chords?{duplicates:0}:null;
   if(audit)audit[mesh]=stats;
   const cuts=loops(p,borders[mesh]=[],stats,chords&&(chords[mesh]=new Set()));
   remaining[mesh]=cuts.length;
   return cuts.map(ids=>({mesh,ids,ps:ids.map(i=>point(p,i))}));
 }),out=[];
 for(const a of rings){const bs=rings.filter(b=>match(a,b));if(bs.length===1&&a.mesh<bs[0].mesh&&rings.filter(b=>match(bs[0],b)).length===1)out.push([a,bs[0]]);}
 const used=new Set(out.flat());
 for(const ring of rings)if(!used.has(ring))unmatched.push(ring);
 return out;
}

function candidates(poly,r,limit=12){
 const {min,max}=new Box2().setFromPoints(poly),list=[];
 for(let i=1;i<24;i++)for(let j=1;j<24;j++){
  const x=min.x+(max.x-min.x)*i/24,y=min.y+(max.y-min.y)*j/24;
  let inside=false,d=Infinity;
  for(let k=0;k<poly.length;k++){
   const a=poly[k],b=poly[(k+1)%poly.length],dx=b.x-a.x,dy=b.y-a.y;
   if((a.y>y)!==(b.y>y)&&x<a.x+dx*(y-a.y)/dy)inside=!inside;
   const t=Math.min(1,Math.max(0,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy)));
   d=Math.min(d,(x-a.x-t*dx)**2+(y-a.y-t*dy)**2);
  }
  if(inside&&d>r*r)list.push({x,y,d});
 }
 return list.sort((a,b)=>b.d-a.d).slice(0,limit);
}
// Bound the search to triangles close to this seam, keeping original resolution.
function nearby({xyz,idx},box){
 const out=[],tri=new Triangle();
 for(let i=0;i<idx.length;i+=3){
  tri.a.fromArray(xyz,idx[i]*3);tri.b.fromArray(xyz,idx[i+1]*3);tri.c.fromArray(xyz,idx[i+2]*3);
  if(box.intersectsTriangle(tri))out.push(tri.clone());
 }
 return out;
}
function clear(tris,p,z,len,r){
 const q=new V(),hit=new V(),steps=Math.ceil(len/.5);
 for(let i=0;i<=steps;i++){
  q.copy(p).addScaledVector(z,len*i/steps);
  if(tris.some(t=>t.closestPointToPoint(q,hit).distanceToSquared(q)<r*r+.0625))return false;
 }
 return true;
}
const N=40;
function circle(p,x,y,r){return Array.from({length:N},(_,i)=>{const t=i*2*Math.PI/N;return p.clone().addScaledVector(x,r*Math.cos(t)).addScaledVector(y,r*Math.sin(t));});}
function plan(a,b,parts,{diameter,length,gap}){
 const ps=a.ps,r=(diameter+gap)/2,outer=r+.65,depth=length+.35;
 let cap=null,local;
 for(const plane of planes(ps)){
  const {poly,x,y,z,faces}=plane;
  cap??=plane;
  for(const c of candidates(poly,outer)){
   let h=0,w=0;
   poly.forEach((v,i)=>{const f=1/((v.x-c.x)**2+(v.y-c.y)**2);h+=ps[i].dot(z)*f;w+=f;});
   const p=x.clone().multiplyScalar(c.x).addScaledVector(y,c.y).addScaledVector(z,h/w);
   if(!local){const box=new Box3().setFromPoints(ps).expandByScalar(depth+outer);local=[a,b].map(s=>nearby(parts[s.mesh],box));}
   const rev=z.clone().negate();
   if(!clear(local[0],p,rev,.6,r+.5)||!clear(local[1],p,z,.6,r+.5))continue;
   const pin=clear(local[1],p,z,depth,r+.55)?0:clear(local[0],p,rev,depth,r+.55)?1:null;
   if(pin===null)continue;
   const points=circle(p,x,y,outer),hole=points.map(q=>new Vector2(q.dot(x),q.dot(y))),bridge=ShapeUtils.triangulateShape(poly,[hole]);
   if(bridge.length!==ps.length+N)continue;
   return {...plane,p,pin};
  }
 }
 return cap;
}
// A manually chosen seam can have different tessellation on the two sides.
// Require the same contour in both directions, not just overlapping bounds.
function follows(a,b){
 const q=new V(),edge=new V();
 return a.ps.every(p=>b.ps.some((v,i)=>{
  edge.subVectors(b.ps[(i+1)%b.ps.length],v);
  const t=q.subVectors(p,v).dot(edge)/edge.lengthSq();
  return q.addScaledVector(edge,-Math.max(0,Math.min(1,t))).lengthSq()<.05**2;
 }));
}
// Three parts can share two junctions rather than a complete pair of loops.
// Only close a group if all six paths match and the three chords cancel.
function splitTriples(loose,remaining){
 const nodes=new Map(),groups=new Map(),out=[];
 const key=p=>p.toArray().map(x=>Math.round(x*1e4)).join(',');
 for(const a of loose)for(const p of a.ps){
  const k=key(p);if(!nodes.has(k))nodes.set(k,new Set());nodes.get(k).add(a.mesh);
 }
 for(const a of loose){
  const ends=a.ps.map((p,i)=>nodes.get(key(p)).size===3?i:-1).filter(i=>i>=0);
  if(ends.length!==2)continue;
  const k=ends.map(i=>key(a.ps[i])).sort().join(':');
  if(!groups.has(k))groups.set(k,[]);
  groups.get(k).push({a,ends});
 }
 for(const group of groups.values()){
  if(group.length!==3||new Set(group.map(g=>g.a.mesh)).size!==3)continue;
  const paths=group.flatMap(({a,ends:[i,j]})=>[[i,j],[j,i+a.ids.length]].map(([l,r])=>{
   const slice=arr=>arr.concat(arr).slice(l,r+1);
   return {mesh:a.mesh,ids:slice(a.ids),ps:slice(a.ps),split:true};
  }));
  if(!paths.every(a=>a.ids.length>=3&&paths.filter(b=>match(a,b)).length===1))continue;
  const cuts=paths.map(a=>[a,paths.find(b=>match(a,b))]).filter(([a,b])=>a.mesh<b.mesh);
  for(const [a] of cuts)a.plane=planes(a.ps).next().value;
  if(!cuts.every(([a])=>a.plane))continue;
  for(const {a} of group){remaining[a.mesh]--;loose.splice(loose.indexOf(a),1);}
  out.push(...cuts);
 }
 return out;
}
// Two openings on one part meet the same two neighbors. Close the four
// shared arcs with chords, then reuse those chords on the neighbors' seam.
function branchedCuts(loose){
 const near=(p,q)=>p.distanceToSquared(q)<1e-6;
 const nodes=new Map();
 for(const a of loose)for(const p of a.ps){
  const k=p.toArray().map(x=>Math.round(x*1e4)).join(',');
  if(!nodes.has(k))nodes.set(k,new Set());nodes.get(k).add(a.mesh);
 }
 const rings=loose.map(a=>({a,ends:a.ps.flatMap((p,i)=>nodes.get(p.toArray().map(x=>Math.round(x*1e4)).join(',')).size===3?[i]:[])}));
 const out=[],used=new Set();
 function path(a,ids,ps){return {mesh:a.mesh,ids,ps,split:true};}
 function arcs({a,ends}){
  return ends.map((l,i)=>{
   const r=ends[i+1]??ends[0]+a.ids.length;
   const slice=arr=>arr.concat(arr).slice(l,r+1);
   return path(a,slice(a.ids),slice(a.ps));
  });
 }
 function project(a,b){
  if(!match(a,b))return [];
  a.plane=planes(a.ps).next().value;
  if(a.plane)return [[a,b]];
  // Split a folded contour on a shared diagonal, identically on both sides.
  const n=a.ids.length,k=b.ps.findIndex(p=>near(p,a.ps[0]));
  for(let t=2;t<n-1;t++){
   const indices=a.ids.map((_,i)=>i);
   const cuts=[indices.slice(0,t+1),[0,...indices.slice(t)]].map(ii=>{
    const jj=ii.map(i=>(k+n-i)%n).reverse();
    const sub=(s,j)=>path(s,j.map(i=>s.ids[i]),j.map(i=>s.ps[i]));
    return [sub(a,ii),sub(b,jj)];
   });
   if(cuts.every(([s])=>(s.plane=planes(s.ps).next().value)))return cuts;
  }
  return [];
 }
 for(const first of rings.filter(r=>r.ends.length===2)){
  if(used.has(first))continue;
  const big=rings.filter(r=>r.ends.length===4&&r.a.mesh!==first.a.mesh&&first.ends.every(i=>r.ends.some(j=>near(first.a.ps[i],r.a.ps[j]))));
  if(big.length!==2||big[0].a.mesh===big[1].a.mesh)continue;
  const small=rings.filter(r=>r.ends.length===2&&r.a.mesh===first.a.mesh&&r.ends.every(i=>big.every(b=>b.ends.some(j=>near(r.a.ps[i],b.a.ps[j])))));
  if(small.length!==2||[...big,...small].some(r=>used.has(r)))continue;
  const sides=big.map(arcs),rest=new Set(sides.flat()),pairs=[];
  for(const a of small.flatMap(arcs)){
   const mates=[...rest].filter(b=>near(a.ps[0],b.ps.at(-1))&&match(a,b));
   if(mates.length!==1||a.ids.length<3)break;
   pairs.push([a,mates[0]]);rest.delete(mates[0]);
  }
  if(pairs.length!==4||!sides.every(ss=>ss.every((s,i)=>rest.has(s)!==rest.has(ss[(i+1)%4]))))continue;
  pairs.push(sides.map(ss=>{const keep=ss.filter(s=>rest.has(s));return path(ss[0],keep.flatMap(s=>s.ids),keep.flatMap(s=>s.ps));}));
  const cuts=pairs.map(([a,b])=>project(a,b));
  if(cuts.some(c=>!c.length))continue;
  const group=[...small,...big];group.forEach(r=>used.add(r));
  for(const [a,b] of cuts.flat()){a.group=group;out.push([a,b]);}
 }
 return out;
}
// A closed edge graph alone does not rule out a folded patch piercing a shell.
// Test each shared cap once, skipping its identical reverse on the second part.
function capConflict(parts,additions,seams,localKeys,fullCheck){
 const normal=new V(),hit=new V(),box=new Box3(),tri=new Triangle();
 function crosses(a,b,epsilon){
  b.getNormal(normal);
  const offset=normal.dot(b.a);
  for(const [p,q] of [[a.a,a.b],[a.b,a.c],[a.c,a.a]]){
   // Shared edges are required at the seam. Only count strict plane crossings.
   const d0=normal.dot(p)-offset,d1=normal.dot(q)-offset;
   if(Math.abs(d0)<=epsilon||Math.abs(d1)<=epsilon||d0*d1>=0)continue;
   if(b.containsPoint(hit.lerpVectors(p,q,d0/(d0-d1))))return true;
  }
  return false;
 }
 const caps=[];
 function* ranges(dst){
  yield* dst.caps??[];
  // Direct surface joints are appended after all shared caps.
  const last=dst.caps?.at(-1),first=last?last.first+last.total:0;
  if(localKeys.size&&first<dst.index.length)yield {key:-1,first,total:dst.index.length-first,count:0};
 }
 for(const [n,dst] of additions.entries())for(const {key,first,count,total} of ranges(dst)){
  // Include both profiles and landings; only the common transition is duplicated.
  const skip=key>=0&&seams[key].a.mesh!==n&&!seams[key].manual?count:0;
  const src=parts[n].xyz,read=i=>i<src.length?new V().fromArray(src,i):new V().fromArray(dst.xyz,i-src.length);
  for(let i=first+skip;i<first+total;i+=3){
   const t=new Triangle(...dst.index.slice(i,i+3).map(j=>read(j*3)));
   t.transition=i<first+count;
   if(localKeys.has(key)&&!(t.getArea()>1e-11))throw Error('补面存在退化三角形');
   caps.push({key,t,b:new Box3().setFromPoints([t.a,t.b,t.c])});
  }
 }
 function tree(items){
  const b=new Box3();for(const c of items)b.union(c.b);
  if(items.length<=8)return {b,items};
  const size=b.getSize(new V()),axis=size.x>size.y&&size.x>size.z?'x':size.y>size.z?'y':'z';
  items.sort((a,b)=>a.b.min[axis]-b.b.min[axis]);const m=items.length>>1;
  return {b,left:tree(items.slice(0,m)),right:tree(items.slice(m))};
 }
 function test(node,t,b,key){
  if(!node.b.intersectsBox(b))return false;
  if(!node.items)return test(node.left,t,b,key)||test(node.right,t,b,key);
  return node.items.find(c=>{
   if(c.t===t||!c.b.intersectsBox(b))return false;
   if(c.key===key&&(!localKeys.has(key)||!(t.transition||c.t.transition)))return false;
   const eps=localKeys.has(key)||localKeys.has(c.key)?1e-5:1e-6;
   return crosses(t,c.t,eps)||crosses(c.t,t,eps);
  });
 }
 // BVH construction sorts its input. Report shared junctions before unrelated caps.
 // Local joints leave the original openings intact. Test every new triangle
 // against existing additions, not unchanged caps against one another.
 const root=tree(!fullCheck ? caps.filter(c=>localKeys.has(c.key)) : caps.slice());
 caps.sort((a,b)=>Number(!!seams[b.key]?.a.group)-Number(!!seams[a.key]?.a.group));
 for(const {key,t,b} of caps){
  const other=test(root,t,b,key);
  if(other)return {keys:[key,other.key]};
 }
 for(const [n,{idx,xyz}] of parts.entries()){
  const removed=new Set(additions[n].removed);
  for(let i=0;i<idx.length;i+=3){
   if(removed.has(i/3))continue;
   tri.a.fromArray(xyz,idx[i]*3);tri.b.fromArray(xyz,idx[i+1]*3);tri.c.fromArray(xyz,idx[i+2]*3);
   box.makeEmpty().expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c);
   const cap=test(root,tri,box,null);
   if(cap)return {keys:[cap.key],shell:n};
  }
 }
 return null;
}
function prepare(parts,opts){
 const audit=[],remaining=[],loose=[],borders=[],chords=[],cuts=pairs(parts,remaining,loose,borders,audit,chords),exact=cuts.length;
 const edits=opts.smooth ? refine(parts,borders) : parts.map(()=>[]);
 for(const r of [...cuts.flat(),...loose])r.ps=r.ids.map(i=>point(parts[r.mesh],i));
 cuts.push(...splitTriples(loose,remaining));
 const mates=loose.map(a=>loose.filter(b=>a.mesh!==b.mesh&&follows(a,b)&&follows(b,a)));
 mates.forEach((bs,i)=>{
  if(bs.length===1&&loose[i].mesh<bs[0].mesh&&mates[loose.indexOf(bs[0])].length===1)cuts.push([loose[i],bs[0]]);
 });
 cuts.push(...branchedCuts(loose.filter((a,i)=>mates[i].length!==1||mates[loose.indexOf(mates[i][0])].length!==1)));
 const seams=[],pins=[];
 cuts.forEach(([a,b],i)=>{
  const manual=i>=exact&&!a.split;
  const plane=manual?planes(a.ps).next().value:a.plane??plan(a,b,parts,opts);
  if(!plane)return;
  const {x,y,z,p,pin,poly,faces}=plane;
  const start=b.ps.findIndex(v=>v.distanceTo(a.ps[0])<.001);
  const ids=manual?b.ids.slice().reverse():b.ids.map((_,j)=>b.ids[(start+b.ids.length-j)%b.ids.length]);
  const other=manual?ids.map(j=>point(parts[b.mesh],j)).map(v=>new Vector2(v.dot(x),v.dot(y))):poly;
  if(manual && (ShapeUtils.area(other)<=0||ShapeUtils.triangulateShape(other,[]).length!==ids.length-2))return;
  const key=seams.length;
  const occupied=(m,u,v)=>chords[m].has(u*(parts[m].xyz.length/3)+v);
  const blocked=(i,j)=>i<a.ids.length&&j<a.ids.length&&
    (occupied(a.mesh,a.ids[i],a.ids[j])||occupied(b.mesh,ids[i],ids[j]));
  seams.push({a,b,x,y,z,ids,poly,other,faces,manual,blocked:manual?null:blocked});
  if(p)pins.push({key,pin,center:p.toArray()});
 });
 return {remaining,seams,pins,edits,audit};
}
function inside(poly,c,r){
 let ok=false;
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],d=b.clone().sub(a),q=c.clone().sub(a);
  if(q.clone().addScaledVector(d,-Math.min(1,Math.max(0,q.dot(d)/d.lengthSq()))).lengthSq()<=r*r)return false;
  if((a.y>c.y)!==(b.y>c.y)&&c.x<a.x+d.x*(c.y-a.y)/d.y)ok=!ok;
 }
 return ok;
}
// Keep both contour and socket seats fixed. Insert interior samples in the
// projection and improve diagonals without ever flipping a boundary edge.
function surface({a,x,y,z,poly,blocked},holes,rings,original){
 const uv=poly.concat(...holes),fixed=uv.length;
 if(fixed>1800)return null;
 const faces=original.slice(),box=new Box2().setFromPoints(poly),span=box.getSize(new Vector2());
 const step=Math.max(.12,Math.min(.45,Math.sqrt(ShapeUtils.area(poly))/10),span.length()/65);
 function area(i,j,k){const p=uv[i],q=uv[j],r=uv[k];return (q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);}
 const valid=([i,j,k])=>area(i,j,k)>1e-9;
 if(!faces.every(valid))return null;
 for(let row=0;row*step<span.y;row++)for(let col=0;col*step<span.x;col++){
  const q=new Vector2(box.min.x+(col+(row%2 ? .75 : .25))*step,box.min.y+(row+.5)*step);
  if(!inside(poly,q,step*.55)||holes.some(h=>q.distanceTo(h[0].clone().lerp(h[N/2],.5))<h[0].distanceTo(h[N/2])/2+step*.55))continue;
  const k=uv.length;uv.push(q);
  const f=faces.findIndex(([a,b,c])=>area(a,b,k)>1e-8&&area(b,c,k)>1e-8&&area(c,a,k)>1e-8);
  if(f<0){uv.pop();continue;}
  const [i,j,l]=faces[f];faces[f]=[i,j,k];faces.push([j,l,k],[l,i,k]);
 }
 if(uv.length===fixed)return null;
 // Negative sum of opposite cotangents identifies a non-Delaunay diagonal.
 const dot=(i,j,k)=>uv[i].clone().sub(uv[k]).dot(uv[j].clone().sub(uv[k]));
 for(let pass=0;pass<80;pass++){
  const edges=new Map(),used=new Set();
  faces.forEach((face,f)=>{
   for(let t=0;t<3;t++){
    const i=face[t],j=face[(t+1)%3],k=face[(t+2)%3],mate=edges.get(j*uv.length+i);
    edges.set(i*uv.length+j,[f,k]);
    if(!mate||used.has(mate[0]))continue;
    const [g,l]=mate;
    if(area(k,l,j)<=1e-8||area(l,k,i)<=1e-8)continue;
    if(blocked?.(k,l))continue;
    if(!blocked?.(i,j)&&dot(i,j,k)/area(i,j,k)+dot(j,i,l)/area(j,i,l)>=-1e-7)continue;
    faces[f]=[k,l,j];faces[g]=[l,k,i];used.add(f);used.add(g);break;
   }
  });
  if(!used.size)break;
 }
 const h=a.ps.concat(rings).map(p=>p.dot(z)),mean=h.reduce((s,v)=>s+v,0)/fixed;
 const adj=uv.map(()=>new Set());
 for(const face of faces)for(const i of face)for(const j of face)if(i!==j)adj[i].add(j);
 // Nearly planar cuts get a flat core; deep cuts interpolate a curved seat.
 const flat=Math.max(...h)-Math.min(...h)<.5,level=rings.length?h[poly.length]:mean;
 const weights=uv.slice(fixed).map((q,n)=>{
  h.push(flat?level:mean);
  if(flat&&!holes.length&&inside(poly,q,step*2))return null;
  return [...adj[n+fixed]].map(j=>[j,1/q.distanceTo(uv[j])]);
 });
 for(let pass=0;pass<180;pass++){
  let delta=0;
  weights.forEach((list,n)=>{
   const i=n+fixed;
   if(!list)return;
   let sum=0,w=0;
   for(const [j,v] of list){sum+=h[j]*v;w+=v;}
   delta=Math.max(delta,Math.abs(h[i]-sum/w));h[i]=sum/w;
  });
  if(delta<.0001)break;
 }
 const extra=uv.slice(fixed).map((q,n)=>x.clone().multiplyScalar(q.x).addScaledVector(y,q.y).addScaledVector(z,h[n+fixed]));
 return {faces,extra};
}
// A branched guide includes synthetic chords. Attach the landing only to a
// continuous, outward-facing arc of real boundary edges on BOTH shells.
function localBridge({a,b,ids,poly}, {c,radius}){
 const k=poly.length,step=2*Math.PI/N;
 const edges=mesh=>new Set(a.group.filter(r=>r.a.mesh===mesh).flatMap(({a:{ids}})=>ids.map((v,i)=>v+':'+ids[(i+1)%ids.length])));
 const left=edges(a.mesh),right=edges(b.mesh),uv=poly.map(p=>p.clone().sub(c));
 const angles=uv.map(p=>p.angle()/step);
 // Limit the transition to 108 degrees to avoid wrapping around folds.
 let best;
 for(let i=0;i<k;i++){
  let end=angles[i];
  const arc=[i];
  for(let t=1;t<k;t++){
   const u=arc.at(-1),v=(i+t)%k;
   if(!left.has(a.ids[u]+':'+a.ids[v])||!right.has(ids[v]+':'+ids[u]))break;
   const delta=(angles[v]-angles[u]+N)%N;
   if(delta<1e-5||delta>5||end+delta-angles[i]>N*.3)break;
   arc.push(v);end+=delta;
  }
  const start=Math.ceil(angles[i]),last=Math.floor(end),width=last-start;
  if(width<5||width<=(best?.width??0))continue;
  const rim=Array.from({length:width+1},(_,j)=>k+(last-j)%N);
  const border=arc.concat(rim);
  const outline=border.map(j=>j<k?uv[j]:new Vector2(Math.cos(step*(j-k)),Math.sin(step*(j-k))).multiplyScalar(radius));
  const faces=ShapeUtils.triangulateShape(outline,[]);
  if(faces.length!==border.length-2||faces.some(([i,j,k])=>ShapeUtils.area([outline[i],outline[j],outline[k]])<1e-8))continue;
  best={width,faces:faces.map(face=>face.map(i=>border[i])),arc,rim};
 }
 if(!best)throw Error('没有足够宽的连续切边连接局部座');
 const {arc,rim,faces}=best;
 const boundary=arc.slice();
 for(let j=rim[0];;j=k+(j-k+1)%N){boundary.push(j);if(j===rim.at(-1))break;}
 return {faces,boundary};
}
// Build a single complex: real cut edges stay fixed, synthetic chords and
// diagonals are shared variables of all incident patches, never shell edges.
function relax(group,tiles,parts){
 if(group.reduce((n,r)=>n+r.a.ids.length,0)>3000)throw Error('分支轮廓过大');
 const points=[],fixed=new Set(),rim=new Map();
 function weld(p){for(const q of points)if(p.distanceToSquared(q)<1e-10)return q;points.push(p);return p;}
 const connect=(a,b)=>{if(!rim.has(a))rim.set(a,new Set());rim.get(a).add(b);};
 for(const {a} of group)a.ps.forEach((v,i)=>{const p=weld(v),q=weld(a.ps[(i+1)%a.ps.length]);fixed.add(p);connect(p,q);connect(q,p);});
 const normals=new Map();for(const p of fixed)normals.set(p,new V());
 for(const n of new Set(group.map(r=>r.a.mesh))){
  const {xyz,idx}=parts[n],ids=new Map(),t=new Triangle(),v=new V();
  for(const {a} of group)if(a.mesh===n)a.ids.forEach((j,i)=>ids.set(j,weld(a.ps[i])));
  for(let i=0;i<idx.length;i+=3){
   if(!ids.has(idx[i])&&!ids.has(idx[i+1])&&!ids.has(idx[i+2]))continue;
   t.a.fromArray(xyz,idx[i]*3);t.b.fromArray(xyz,idx[i+1]*3);t.c.fromArray(xyz,idx[i+2]*3);t.getNormal(v);
   for(let j=i;j<i+3;j++)normals.get(ids.get(idx[j]))?.sub(v);
  }
 }
 for(const v of normals.values())v.normalize();
 for(const {seam:s,joints} of tiles){
  const rings=joints.flatMap(j=>circle(j.p,s.x,s.y,j.radius));
  const holes=joints.map((_,i)=>rings.slice(i*N,i*N+N).map(p=>new Vector2(p.dot(s.x),p.dot(s.y))));
  const faces=ShapeUtils.triangulateShape(s.poly,holes);
  if(faces.length!==s.poly.length-2+(N+2)*holes.length)throw Error('切口无法封闭');
  const mesh=surface(s,holes,rings,faces)??{faces,extra:[]};
  const vertices=s.a.ps.map(weld).concat(rings,mesh.extra);
  rings.forEach((p,i)=>{fixed.add(p);const q=rings[i-i%N+(i+1)%N];connect(p,q);connect(q,p);});
  s.net={vertices,boundary:s.a.ps.map(weld),faces:mesh.faces.map(f=>f.map(i=>vertices[i]))};
 }
 const grid=new Map(),cell=1.5,bin=x=>Math.floor(x/cell),hash=(x,y,z)=>(x*4096+y)*4096+z;
 const bounds=new Box3().setFromPoints([...fixed]).expandByScalar(2),box=new Box3();
 for(const n of new Set(group.map(r=>r.a.mesh))){
  const part=parts[n],t=new Triangle();
  for(let i=0;i<part.idx.length;i+=3){
   t.a.fromArray(part.xyz,part.idx[i]*3);t.b.fromArray(part.xyz,part.idx[i+1]*3);t.c.fromArray(part.xyz,part.idx[i+2]*3);
   box.makeEmpty().expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);if(!box.intersectsBox(bounds))continue;
   const {min,max}=box.expandByScalar(.65).intersect(bounds),face=t.clone();face.inward=t.getNormal(new V()).negate();
   if((2+(max.x-min.x)/cell)*(2+(max.y-min.y)/cell)*(2+(max.z-min.z)/cell)>50000||grid.size>250000)throw Error('分支网格过大');
   for(let x=bin(min.x);x<=bin(max.x);x++)for(let y=bin(min.y);y<=bin(max.y);y++)for(let z=bin(min.z);z<=bin(max.z);z++){
    const h=hash(x,y,z);if(!grid.has(h))grid.set(h,[]);grid.get(h).push(face);
   }
  }
 }
 const closest=new V();
 for(let pass=0;pass<14;pass++){
  const mids=new Map(),adj=new Map();
  function mid(a,b){
   if(pass>=5||rim.get(a)?.has(b)||a.distanceTo(b)<.8&&!(pass===0&&fixed.has(a)&&fixed.has(b)))return;
   if(mids.get(a)?.has(b))return mids.get(a).get(b);
   if(mids.get(b)?.has(a))return mids.get(b).get(a);
   if(!mids.has(a))mids.set(a,new Map());const m=a.clone().lerp(b,.5);mids.get(a).set(b,m);return m;
  }
  for(const {seam:{net}} of tiles){
   const out=[];
   for(const f of net.faces){
    const m=f.map((a,i)=>mid(a,f[(i+1)%3])),n=m.filter(Boolean).length;
    if(!n){out.push(f);continue;}
    const i=n===3?0:m.findIndex((v,i)=>v&&!m[(i+2)%3]);
    const a=f[i],b=f[(i+1)%3],c=f[(i+2)%3],u=m[i],v=m[(i+1)%3],w=m[(i+2)%3];
    if(n===1)out.push([a,u,c],[u,b,c]);
    if(n===2)out.push([a,u,c],[u,b,v],[u,v,c]);
    if(n===3)out.push([a,u,w],[u,b,v],[w,v,c],[u,v,w]);
   }
   if(out.length>60000)throw Error('分支网格过大');
   net.faces=out;
   net.boundary=net.boundary.flatMap((p,i,ps)=>{
    const q=ps[(i+1)%ps.length],m=mids.get(p)?.get(q)??mids.get(q)?.get(p);
    return m?[p,m]:[p];
   });
   for(const f of out)for(const p of f)if(!fixed.has(p)){
    if(!adj.has(p))adj.set(p,new Set());for(const q of f)if(q!==p)adj.get(p).add(q);
   }
  }
  // Shorter diagonals prevent long, folded fans along the shared curves.
  for(const {seam:{net}} of tiles){
   const edges=new Map(),used=new Set();
   for(const f of net.faces)for(let i=0;i<3;i++){
    const a=f[i],b=f[(i+1)%3],c=f[(i+2)%3];
    if(!edges.has(a))edges.set(a,new Map());edges.get(a).set(b,[f,c]);
    const pair=edges.get(b)?.get(a);if(!pair)continue;
    const [g,d]=pair;if(used.has(g)||used.has(f)||fixed.has(c)&&fixed.has(d)||adj.get(c)?.has(d)||adj.get(d)?.has(c))continue;
    if(c.distanceToSquared(d)>.85*a.distanceToSquared(b))continue;
    if([a,b].some(p=>adj.get(p)?.size<=4))continue;
    f.splice(0,3,c,d,b);g.splice(0,3,d,c,a);used.add(f);used.add(g);
    adj.get(a)?.delete(b);adj.get(b)?.delete(a);adj.get(c)?.add(d);adj.get(d)?.add(c);break;
   }
  }
  const tmp=new V();
  for(let k=0;k<10;k++)for(const [p,ns] of adj){
   tmp.setScalar(0);for(const q of ns)tmp.add(q);tmp.divideScalar(ns.size);
   for(const q of ns){const v=normals.get(q);if(v)tmp.addScaledVector(v,Math.max(0,.08+q.dot(v)-tmp.dot(v)));}
   p.copy(tmp);
  }
 }
 // Only free interior samples can move away from the shell. The final BVH
 // check below is authoritative, even for faces spanning several grid cells.
 const hit=new V(),normal=new V();
 function crosses([a,b,c],t){
  t.getNormal(normal);const offset=t.a.dot(normal);
  for(const [p,q] of [[a,b],[b,c],[c,a]]){
   const u=p.dot(normal)-offset,v=q.dot(normal)-offset;
   if(u*v<0&&Math.min(Math.abs(u),Math.abs(v))>1e-5&&t.containsPoint(hit.lerpVectors(p,q,u/(u-v))))return true;
  }
 }
 const tri=new Triangle();
 for(let k=0;k<12;k++){
  const moves=new Map();
  for(const {seam:{net}} of tiles)for(const f of net.faces){
   const [a,b,c]=f;tri.set(a,b,c);
   const p=tri.getMidpoint(closest);
   for(const t of grid.get(hash(bin(p.x),bin(p.y),bin(p.z)))??[]){
    if(!crosses(f,t)&&!crosses([t.a,t.b,t.c],tri))continue;
    for(const v of f)if(!fixed.has(v)){
     const n=t.inward,d=.05+t.a.dot(n)-v.dot(n);
     if(d>0&&(!moves.has(v)||moves.get(v).length()<d))moves.set(v,n.clone().multiplyScalar(d));
    }
   }
  }
  if(!moves.size)break;
  for(const [p,v] of moves)p.add(v);
 }
 // The union on each part must have exactly the original directed boundary.
 // Internal chords (including every new midpoint) must cancel in pairs.
 const edges=new Map(),index=new Map();
 function edge(n,p,q){
  if(!index.has(p))index.set(p,index.size);
  if(!index.has(q))index.set(q,index.size);
  const a=index.get(p),b=index.get(q),k=n+':'+Math.min(a,b)+':'+Math.max(a,b);
  const mask=a<b?1:2;
  if(a===b||(edges.get(k)&mask))throw Error('切口边重复');
  edges.set(k,(edges.get(k)??0)|mask);
 }
 for(const {a} of group)a.ps.forEach((p,i,ps)=>edge(a.mesh,weld(ps[(i+1)%ps.length]),weld(p)));
 for(const {seam:s,joints} of tiles){
  const {vertices,faces,boundary}=s.net,ids=new Map(vertices.map((p,i)=>[p,i]));
  const id=p=>{if(!ids.has(p)){ids.set(p,vertices.length);vertices.push(p);}return ids.get(p);};
  boundary.forEach((p,i)=>{
   const q=boundary[(i+1)%boundary.length];edge(s.a.mesh,p,q);edge(s.b.mesh,q,p);
  });
  if(s.ids.some((j,i)=>point(parts[s.b.mesh],j).distanceTo(s.a.ps[i])>1e-5))throw Error('切口不匹配');
  const triangles=faces.map(f=>f.map(id));
  s.surface={faces:triangles,boundary:boundary.map(id),extra:vertices.slice(s.poly.length+N*joints.length)};
  delete s.net;
 }
 for(const mask of edges.values())if(mask!==3)throw Error('切口拓扑校验失败');
}

function patch(side,s,ids,poly,plane,joints,opts,base,bridge){
 const {x,y}=plane,k=ids.length,points=[],outer=(opts.diameter+opts.gap)/2+.65;
 const holes=joints.map(({p,radius})=>{
  const ring=circle(p,x,y,radius??outer);points.push(...ring);
  return ring.map(v=>new Vector2(v.dot(x),v.dot(y)));
 });
 let faces=bridge?bridge.faces.slice():ShapeUtils.triangulateShape(poly,holes);
 if(!bridge&&faces.length!==k-2+(N+2)*holes.length)throw Error('切口无法封闭，请换个位置');
 if(!plane.a?.group&&!bridge&&!side&&opts.rebuild&&!plane.manual)plane.surface=surface(plane,holes,points,faces);
 if(!bridge&&plane.surface){faces=plane.surface.faces.slice();for(const p of plane.surface.extra)points.push(p);}
 const highlights=[];
 joints.forEach((joint,n)=>{
  const pin=side===joint.pin,rad=(opts.diameter+(pin?0:opts.gap))/2;
  const ring=circle(joint.p,x,y,rad),offset=joint.axis.clone().multiplyScalar(opts.length+(pin?0:.35));
  const start=k+points.length,first=faces.length;
  points.push(...ring,...ring.map(v=>v.clone().add(offset)),joint.p.clone().add(offset));
  for(let i=0;i<N;i++){
   const j=(i+1)%N,a=k+n*N+i,b=k+n*N+j,c=start+i,d=start+j;
   faces.push([a,b,d],[a,d,c]);
  }
  const profile=joint.platform?faces.length:first;
  for(let i=0;i<N;i++){
   const c=start+i,d=start+(i+1)%N;
   faces.push([c,d,d+N],[c,d+N,c+N],[c+N,d+N,start+2*N]);
  }
  highlights.push({first:profile*3,count:(faces.length-profile)*3,seat:joint.platform?{first:first*3,count:6*N}:null});
 });
 const index=faces.flatMap(f=>(side?f.slice().reverse():f).map(i=>i<k?ids[i]:base+i-k));
 // Every patch edge must cancel either another patch edge or the original cut.
 const edges=new Set(),seen=new Set();
 function edge(a,b){if(a===b||seen.has(a+':'+b))throw Error('切口边重复');seen.add(a+':'+b);if(!edges.delete(b+':'+a))edges.add(a+':'+b);}
 const outline=bridge?.boundary??plane.surface?.boundary;
 const boundary=outline?outline.map(i=>i<k?ids[i]:base+i-k):s.ids;
 if(outline&&side)boundary.reverse();
 boundary.forEach((i,j)=>edge(boundary[(j+1)%boundary.length],i));
 for(let i=0;i<index.length;i++)edge(index[i],index[i%3===2?i-2:i+1]);
 if(edges.size)throw Error('切口拓扑校验失败');
 return {xyz:points.flatMap(p=>p.toArray()),index,highlights};
}

// Clip a triangle to an axial slab before measuring radial clearance. Unlike
// a capsule this does not charge the entire socket radius against bottom depth.
function footprint(t,p,z,lo,hi){
 let vs=[t.a,t.b,t.c];
 const h=v=>v.dot(z)-p.dot(z);
 for(const [limit,sign] of [[lo,1],[hi,-1]]){
  const out=[];
  vs.forEach((v,i)=>{
   const w=vs[(i+1)%vs.length],a=(h(v)-limit)*sign,b=(h(w)-limit)*sign;
   if(a>=0)out.push(v);
   if((a<0)!==(b<0))out.push(v.clone().lerp(w,a/(a-b)));
  });
  vs=out;
 }
 if(!vs.length)return Infinity;
 const flat=vs.map(v=>v.clone().sub(p).addScaledVector(z,-h(v)));
 let d=Infinity,pos=false,neg=false;
 flat.forEach((v,i)=>{
  const w=flat[(i+1)%flat.length],edge=w.clone().sub(v),cross=v.clone().cross(w).dot(z);
  pos ||= cross>0;neg ||= cross<0;
  const a=edge.lengthSq()?Math.max(0,Math.min(1,-v.dot(edge)/edge.lengthSq())):0;
  d=Math.min(d,v.clone().addScaledVector(edge,a).length());
 });
 return pos!==neg?0:d;
}

// Only a separate, closed, inward-wound shell qualifies as a cavity. A second
// ray hit alone could be the back of a plate in front of another solid.
function cavity(part,seed,ray,minDepth){
 const {xyz,idx}=part,at=new Map(),edges=new Set(),seen=new Set(),queue=[seed];
 const key=i=>xyz[i*3]+','+xyz[i*3+1]+','+xyz[i*3+2];
 for(let i=0;i<idx.length;i++){
  const k=key(idx[i]);if(!at.has(k))at.set(k,[]);at.get(k).push(i-i%3);
 }
 let volume=0,exit=Infinity;const hit=new V();
 for(const i of queue){
  if(seen.has(i))continue;seen.add(i);
  const a=point(part,idx[i]),b=point(part,idx[i+1]),c=point(part,idx[i+2]);
  if(ray.intersectTriangle(a,b,c,true,hit))exit=Math.min(exit,hit.distanceTo(ray.origin));
  volume+=a.dot(b.cross(c));
  for(let j=0;j<3;j++){
   const u=key(idx[i+j]),v=key(idx[i+(j+1)%3]);
   if(at.has(u)){for(const f of at.get(u))queue.push(f);at.delete(u);}
   if(edges.has(u+'|'+v))return false;
   edges.add(u+'|'+v);
  }
 }
 return Number.isFinite(exit)&&exit>minDepth&&volume<0&&[...edges].every(e=>edges.has(e.split('|').reverse().join('|')));
}

// Grow from the clicked triangle, never from all faces in a bounding sphere.
// A positive projection, one simple boundary and a reverse neighbour at every
// edge keep the replacement on one sheet and away from open contours.
function seatDisk(part,near,p,x,y,z,side,r,band){
 const uv=v=>new Vector2(v.dot(x),v.dot(y)),c=uv(p),q=new V(),normal=new V();
 const edges=new Map(),weld=new Map(),faces=new Map(),queue=[];
 const id=i=>{const k=point(part,i).toArray().join();if(!weld.has(k))weld.set(k,i);return weld.get(k);};
 for(const {i,t} of near){
  const ids=[0,1,2].map(j=>id(part.idx[i+j]));
  for(let j=0;j<3;j++){
   const k=ids[j]+':'+ids[(j+1)%3];edges.set(k,edges.has(k)?-1:i);
  }
  if(t.getNormal(normal).dot(z)*(side?-1:1)<.35||footprint(t,p,z,-band,band)>r+.18)continue;
  const corners=[t.a,t.b,t.c],height=Math.max(...corners.map(v=>Math.abs(v.dot(z)-p.dot(z))));
  if(height>band||(height>.00001&&corners.some(v=>uv(v).distanceTo(c)>r+2.5)))continue;
  faces.set(i,ids);if(!queue.length&&t.closestPointToPoint(p,q).distanceTo(p)<.002)queue.push(i);
 }
 const error='安装座边缘空间不足、曲面折叠或靠近开口，请移向接触面中心';
 const used=new Set(),next=new Map();
 for(const i of queue){
  if(used.has(i))continue;used.add(i);
  const ids=faces.get(i);
  ids.forEach((u,j)=>{
   const v=ids[(j+1)%3],other=edges.get(v+':'+u);
   if(edges.get(u+':'+v)!==i||other==null||other<0)throw Error(error);
   if(faces.has(other))queue.push(other);
   else {if(next.has(u))throw Error(error);next.set(u,v);}
  });
 }
 const boundary=[];let u=next.keys().next().value;
 while(next.has(u)){boundary.push(u);const v=next.get(u);next.delete(u);u=v;}
 if(next.size||boundary.length<3||u!==boundary[0])throw Error(error);
 const ids=side?boundary.slice().reverse():boundary,poly=ids.map(i=>uv(point(part,i)));
 if(ShapeUtils.area(poly)<=0||!inside(poly,c,r))throw Error(error);
 // Concave borders are common on irregular tessellations. Reject crossings,
 // not every change in angular direction along an otherwise simple contour.
 const orient=(a,b,c)=>b.clone().sub(a).cross(c.clone().sub(a));
 for(let i=0;i<poly.length;i++)for(let j=i+2;j<poly.length;j++){
  if(!i&&j===poly.length-1)continue;
  const a=poly[i],b=poly[i+1],d=poly[j],e=poly[(j+1)%poly.length];
  if(['x','y'].some(k=>Math.max(a[k],b[k])<Math.min(d[k],e[k])||Math.min(a[k],b[k])>Math.max(d[k],e[k])))continue;
  if(orient(a,b,d)*orient(a,b,e)<=0&&orient(d,e,a)*orient(d,e,b)<=0)throw Error(error);
 }
 return {boundary,ids,poly,used};
}

function smartSeat(part,near,p,x,y,z,side,opts,base,obstacles){
 const inward=z.clone().multiplyScalar(side?1:-1),depth=side?opts.length+.35:0;
 const radius=(opts.diameter+opts.gap)/2,outer=radius+.65,boss=radius+1.25,bottom=depth+1.2;
 const face=seatDisk(part,near,p,x,y,z,side,outer,1.6);
 const make=(disk,s,joint,settings,start)=>patch(s,{ids:disk.boundary},disk.ids,disk.poly,{x,y,manual:true},[joint],settings,start);
 const add=make(face,side,{p,pin:0,axis:z},opts,base),used=face.used;
 const range={first:0,count:add.highlights[0].first};
 const rest=near.filter(f=>!used.has(f.i));
 const span=(disk,dir)=>Math.max(0,...disk.boundary.map(i=>point(part,i).sub(p).dot(dir)));
 const front=span(face,inward.clone().negate()),back=span(face,inward);
 const reach=Math.min(outer+2.5,Math.max(...face.poly.map(v=>v.distanceTo(new Vector2(p.dot(x),p.dot(y))))));
 const blocked=(t,r,lo,hi)=>footprint(t,p,inward,lo,hi)<r;
 if(obstacles.some(t=>blocked(t,reach,-front-.05,back+.05)||blocked(t,boss,-.05,bottom)))throw Error('安装座与封口、已有接口或第三件冲突');
 const thin=rest.some(({t})=>blocked(t,boss,back+.001,bottom-.001)||blocked(t,outer,0,bottom-.001));
 if(thin){
  const ray=new Ray(p,inward),hit=new V();let wall=null,d=Infinity;
  for(const f of rest){const {a,b,c}=f.t;if(ray.intersectTriangle(a,b,c,false,hit)&&hit.distanceTo(p)<d){wall=f;d=hit.distanceTo(p);}}
  if(!wall||d<=back+.05||d>=bottom||!cavity(part,wall.i,ray,bottom+.1))throw Error('壁厚不足，未确认封闭内腔，已阻止穿透外观');
  const root=p.clone().addScaledVector(inward,d),inner=seatDisk(part,rest,root,x,y,z,1-side,boss+.65,Math.min(.6,d-back-.05,bottom-d));
  const extent=Math.min(boss+3.15,Math.max(...inner.poly.map(v=>v.distanceTo(new Vector2(p.dot(x),p.dot(y))))));
  if(obstacles.some(t=>blocked(t,extent,d-.6,bottom+.1)))throw Error('内壁加厚区与其他结构冲突');
  const pad=make(inner,1-side,{p:root,pin:1-side,axis:inward},{diameter:boss*2,gap:0,length:bottom-d},base+add.xyz.length/3);
  add.pad={first:add.index.length,count:pad.index.length};add.xyz.push(...pad.xyz);add.index.push(...pad.index);
  for(const i of inner.used)used.add(i);
 }
 for(const {i,t} of rest)if(!used.has(i)&&(
  blocked(t,outer-.001,side? -front-.01:-opts.length-.01,Math.max(back,bottom)-.001)||
  blocked(t,boss-.001,back+.001,thin?bottom+.1:bottom-.001)))throw Error('安装座净空不足：孔底、侧壁或销轴附近有障碍');
 return {add,removed:[...used].map(i=>i/3),front,range};
}

function directPair(parts,additions,item,opts,order){
 const {a,b,center,axis}=item,z=new V().fromArray(axis).normalize(),origin=new V().fromArray(center);
 const x=new V().crossVectors(z,Math.abs(z.x)<.8?new V(1,0,0):new V(0,1,0)).normalize(),y=z.clone().cross(x);
 const outer=(opts.diameter+opts.gap)/2+.65,ranges=[],pending=[],guards=[];
 if(a===b||!z.lengthSq())throw Error('请选择两个不同的相邻部件');
 const ray=new Ray(origin.clone().addScaledVector(z,-.03),z),hit=new V();
 let distance=Infinity;
 const error='表面过弯、太薄或靠近边缘，请换平坦位置或减小销孔尺寸';
 const box=new Box3().setFromPoints([origin,origin.clone().addScaledVector(z,opts.length+2.6)]).expandByScalar(outer+4);
 // Avoid cutting through an existing cap, another joint or a third part.
 for(const [n,part] of parts.entries()){
  const dst=additions[n],obstacles=n===a||n===b?[]:nearby(part,box);
  if(dst.index.length){
   const xyz=new Float64Array(part.xyz.length+dst.xyz.length);
   xyz.set(part.xyz);xyz.set(dst.xyz,part.xyz.length);
   for(const t of nearby({xyz,idx:dst.index},box))obstacles.push(t);
  }
  for(const t of obstacles)guards.push(t);
  if(!clear(obstacles,origin,z,opts.length+.35,outer-.1))throw Error('与封口、已有接口或其他部件冲突，请改点绿色切面或移远一些');
 }
 for(const [side,n] of [a,b].entries()){
  const part=parts[n],dst=additions[n],{xyz,idx}=part,tri=new Triangle(),normal=new V(),near=[];
  for(let i=0;i<idx.length;i+=3){
   tri.a.fromArray(xyz,idx[i]*3);tri.b.fromArray(xyz,idx[i+1]*3);tri.c.fromArray(xyz,idx[i+2]*3);
   if(!box.intersectsTriangle(tri))continue;
   near.push({i,t:tri.clone()});
   if(side&&ray.intersectTriangle(tri.a,tri.b,tri.c,false,hit))distance=Math.min(distance,hit.sub(origin).dot(z));
  }
  if(side&&(distance<-.001||distance>Math.min(1,opts.length*.25)))throw Error('沿凸销方向未找到足够近的对接面，请重选相邻部件的接触位置');
  const p=origin.clone().addScaledVector(z,side?Math.max(0,distance):0);
  const base=(xyz.length+dst.xyz.length)/3;
  function planar(){
   const removed=[],disk=[],rest=[],q=new V();
   let best=Infinity;
   for(const {i,t} of near){
    const d=t.closestPointToPoint(p,q).distanceTo(p);
    if(d>outer+.45||t.getNormal(normal).dot(z)*(side?-1:1)<.85){rest.push(t);continue;}
    if([t.a,t.b,t.c].some(v=>Math.abs(v.dot(z)-p.dot(z))>.45))throw Error(error);
    best=Math.min(best,d);removed.push(i/3);disk.push(idx[i],idx[i+1],idx[i+2]);
   }
   if(best>.002)throw Error('请选择原始接触面；绿色封口请用切口模式');
   const border=[],rings=loops({xyz,idx:disk},border);
   if(rings.length!==1||rings[0].length!==border.length)throw Error(error);
   const boundary=rings[0].reverse(),ids=side?boundary.slice().reverse():boundary;
   const project=v=>new Vector2(v.dot(x),v.dot(y)),poly=ids.map(i=>project(point(part,i)));
   if(!clear(rest,origin,z,opts.length+.35,outer-.1)||ShapeUtils.area(poly)<=0||!inside(poly,project(p),outer)||!clear(rest,p,side?z:z.clone().negate(),side?opts.length+.35:.6,outer-.1))throw Error(error);
   const add=patch(side,{ids:boundary},ids,poly,{x,y,manual:true},[{p,pin:0,axis:z}],opts,(xyz.length+dst.xyz.length)/3);
   return {add,removed,front:Math.max(0,...ids.map(i=>point(part,i).sub(p).dot(z)*(side?-1:1)))};
  }
  let result;
  try{result=planar();}catch(err){
   if(err.message!==error&&!err.message.startsWith('请选择原始'))throw err;
   result=smartSeat(part,near,p,x,y,z,side,opts,base,guards);
  }
  const {add,removed,range}=result;
  const existing=new Set(dst.removed);
  if(removed.some(i=>existing.has(i)))throw Error('与已有接口重叠，请移远一些');
  const offset=dst.index.length,local=r=>({...r,first:offset+r.first});
  ranges.push({...local(add.highlights[0]),seat:range&&local(range),pad:add.pad&&local(add.pad)});
  pending.push({...result,dst});
 }
 const seat=ranges.some(r=>r.seat);
 if(seat&&pending[0].front+pending[1].front>distance+.001)throw Error('曲面过渡区可能互穿，请改选相向位置');
 for(const {dst,add,removed} of pending){
  dst.removed.push(...removed);for(const v of add.xyz)dst.xyz.push(v);dst.index.push(...add.index);
 }
 return {...item,order,ranges,pin:0,manual:true,seat,thickened:ranges.some(r=>r.pad)};
}

// A short ray against indexed triangles; offsets refer to original index triples.
function contactHit(xyz,idx,ray,offsets=null,max=Infinity,opposed=false){
 const t=new Triangle(),q=new V(),normal=new V();let best=null;
 for(let k=0;k<(offsets?offsets.length:idx.length);k+=offsets?1:3){
  const i=offsets?offsets[k]:k;
  t.a.fromArray(xyz,3*idx[i]);t.b.fromArray(xyz,3*idx[i+1]);t.c.fromArray(xyz,3*idx[i+2]);
  if(!ray.intersectTriangle(t.a,t.b,t.c,false,q))continue;
  const d=q.distanceTo(ray.origin);
  if(d>max)continue;
  max=d;best=opposed&&t.getNormal(normal).dot(ray.direction)>-.8?null:q.clone();
 }
 return best;
}
// Index only the overlapping envelope. Large triangles go in a separate list
// rather than filling arbitrarily many cells. No mesh simplification or edits.
function surfaceContacts(A,B,outer,gap){
 const box=new Box3().setFromArray(A.xyz).expandByScalar(gap).intersect(new Box3().setFromArray(B.xyz).expandByScalar(gap));
 if(box.isEmpty())return [];
 const mid=box.getCenter(new V()),step=Math.max(outer,box.getSize(new V()).length()/100),grid=new Map(),large=[];
 const cell=v=>Math.floor(v/step),key=(i,j,k)=>((i*256)+j)*256+k;
 const t=new Triangle(),bounds=new Box3();
 function scan(part,visit){
  const {idx,xyz}=part;
  for(let i=0;i<idx.length;i+=3){
   t.a.fromArray(xyz,3*idx[i]);t.b.fromArray(xyz,3*idx[i+1]);t.c.fromArray(xyz,3*idx[i+2]);
   bounds.setFromPoints([t.a,t.b,t.c]);if(bounds.intersectsBox(box))visit(i);
  }
 }
 scan(B,i=>{
  const {min:l,max:h}=bounds.intersect(box).expandByScalar(gap+.002);
  if((cell(h.x)-cell(l.x)+1)*(cell(h.y)-cell(l.y)+1)*(cell(h.z)-cell(l.z)+1)>64){large.push(i);return;}
  for(let x=cell(l.x);x<=cell(h.x);x++)for(let y=cell(l.y);y<=cell(h.y);y++)for(let z=cell(l.z);z<=cell(h.z);z++){
   const id=key(x,y,z);if(!grid.has(id))grid.set(id,[]);grid.get(id).push(i);
  }
 });
 const seeds=new Map(),normal=new V(),center=new V(),stride=step/3;
 function seed(p,n){
  if(!box.containsPoint(p))return;
  const id=[p.x,p.y,p.z].map(v=>Math.round(v/stride)).join(',');
  const old=seeds.get(id),d=p.distanceToSquared(mid);
  if(!old||d<old.d)seeds.set(id,{p:p.clone(),z:n.clone(),d});
  else if(old.p.equals(p))old.z.add(n);
 }
 scan(A,()=>{
  t.getNormal(normal);seed(t.getMidpoint(center),normal);
  for(const v of [t.a,t.b,t.c])seed(v,normal);
  seed(t.closestPointToPoint(mid,center),normal);
 });
 const hits=[];
 for(const {p,z,d} of seeds.values()){
  if(!z.lengthSq())continue;
  z.normalize();const ids=grid.get(key(cell(p.x),cell(p.y),cell(p.z)))||[];
  if(!ids.length&&!large.length)continue;
  const ray=new Ray(p.clone().addScaledVector(z,-.001),z);
  const q=contactHit(B.xyz,B.idx,ray,large.length?ids.concat(large):ids,gap+.001,true);
  if(q)hits.push({p,q,z,score:p.distanceTo(q)+Math.sqrt(d)*.01});
 }
 return hits.sort((a,b)=>a.score-b.score);
}

// Keep the expensive boundary search in the worker. Each edit rebuilds only
// the patches from original coordinates, never from a previously edited STL.
export function editor(parts,opts){
 if(opts.smooth)parts=parts.map(p=>({...p,xyz:p.xyz.slice()}));
 const {remaining,seams,pins,edits,audit}=prepare(parts,opts);
 const guides=seams.map(seam=>{
  const {a,b,faces,manual}=seam;
  const guide=opts.rebuild&&!manual?surface(seam,[],[],faces):null;
  return {a:a.mesh,b:b.mesh,normal:seam.z.toArray(),xyz:a.ps.concat(guide?.extra??[]).flatMap(v=>v.toArray()),index:(guide?.faces??faces).flat()};
 });
 const r=(opts.diameter+opts.gap)/2,depth=opts.length+.35;
 // A click on a generated cap must edit its seam, not cut a second disk
 // through the cap. Require the selected pair and the original insertion axis.
 function reuseCap(item){
  if(!item.direct||item.capKey==null)return item;
  const key=item.capKey,g=guides[key],pin=g.a===item.a?0:1;
  if((pin?g.a:g.b)!==item.b)throw Error('此封口属于另一对部件，请选择对应的接收件');
  const axis=new V().fromArray(g.normal).multiplyScalar(pin?-1:1);
  if(axis.dot(new V().fromArray(item.axis).normalize())<.98)throw Error('封口法线偏差较大，请改用绿色切面模式');
  return {key,pin,center:item.center,platform:item.platform,manual:true};
 }
 function build(layout=pins,preview=false){
  layout=layout.map(reuseCap);
  const groups=new Set(layout.map(j=>seams[j.key]?.a.group).filter(Boolean));
  if(opts.rebuild&&groups.size){
   try{return attempt(layout,preview,groups);}
   catch(err){
    if(err.constructor!==Error)throw err;
    // Discard the whole trial, never mix an incomplete group into the output.
    return {...attempt(layout,preview,new Set()),fallback:err.message};
   }
  }
  return attempt(layout,preview,new Set());
 }
 function attempt(layout,preview,groups){
  const additions=parts.map((_,i)=>({xyz:[],index:[],removed:[],edits:edits[i]})),results=[],counts=remaining.slice();
  const localKeys=new Set(layout.map(j=>j.key).filter(key=>seams[key]?.a.group));
  const tiles=[];
  seams.forEach((source,key)=>{
   const seam={...source};
   if(groups.has(seam.a.group))localKeys.add(key);
   if(seam.a.group&&!localKeys.has(key))return;
   const {a,b,x,y,z,poly,other,ids,manual}=seam;
   const joints=[];
   for(const [order,item] of layout.entries()){
    if(item.key!==key)continue;
    const {pin,center}=item,p=new V().fromArray(center),c=new Vector2(p.dot(x),p.dot(y));
    const platform=!!item.platform||!!a.group,radius=r+(platform?1.85:.65);
    if(!inside(poly,c,radius)||!inside(other,c,radius))throw Error('太靠近切口边缘，请点更靠中心的位置');
    if(joints.some(j=>j.c.distanceTo(c)<=radius+j.radius))throw Error('接口间距不足，请移远一些');
    const axis=z.clone().multiplyScalar(pin?-1:1);
    if(platform){
     const box=new Box3().setFromCenterAndSize(p,new V().setScalar(2*(radius+.5)));
     if(parts.some(part=>!clear(nearby(part,box),p,axis,.2,radius+.2)))throw Error('承力平面与原壳干涉');
    }
    if(item.manual||platform){
     const box=new Box3().setFromPoints([p,p.clone().addScaledVector(axis,depth)]).expandByScalar(r+1.3);
     if(parts.some((part,n)=>n!==a.mesh&&n!==b.mesh&&!clear(nearby(part,box),p,axis,depth,r+.55)))throw Error('封口附近与第三件冲突');
     for(const [side,s] of [a,b].entries()){
      const male=side===pin;
      if(!clear(nearby(parts[s.mesh],box),p,male?axis.clone().negate():axis,male ? .6 : depth,r+.55))throw Error('此处净空不足，换位置、换另一侧作销或减小尺寸');
     }
    }
    joints.push({order,p,pin,c,axis,center,radius,platform,manual:item.manual,ranges:[]});
   }
   if(manual&&!joints.length)return;
   if(a.group&&joints.length>1)throw Error('同一局部切面只支持一对接口');
   tiles.push({seam,key,joints});
  });
  for(const group of groups) {
   relax(group,tiles.filter(t=>t.seam.a.group===group),parts);
   for(const {a} of group)counts[a.mesh]--;
  }
  tiles.forEach(({seam,key,joints})=>{
   const {a,b,z,poly,other,ids}=seam,complete=groups.has(a.group);
   const bridge=a.group&&!complete?localBridge(seam,joints[0]):null;
   [a,b].forEach((s,i)=>{
    if(!s.split)counts[s.mesh]--;
    const dst=additions[s.mesh],base=(parts[s.mesh].xyz.length+dst.xyz.length)/3;
    const first=dst.index.length;
    const add=patch(i,s,i?ids:a.ids,i?other:poly,seam,joints,opts,base,bridge);
    (dst.caps??=[]).push({key,first,total:add.index.length,count:add.highlights[0]?.seat?.first??add.highlights[0]?.first??add.index.length});
    add.highlights.forEach(({first,count,seat},j)=>joints[j].ranges.push({first:first+dst.index.length,count,seat:seat&&{...seat,first:seat.first+dst.index.length}}));
    for(const v of add.xyz)dst.xyz.push(v);for(const id of add.index)dst.index.push(id);
   });
   const info={key,a:a.mesh,b:b.mesh,edges:a.ids.length,complete,local:!!bridge,rebuilt:!bridge&&!!seam.surface};
   if(!joints.length)results.push(info);
   for(const {order,pin,center,manual,ranges,platform} of joints)results.push({...info,order,pin,center,manual,platform,seat:platform,ranges,axis:z.clone().multiplyScalar(pin?-1:1).toArray()});
  });
  for(const [order,item] of layout.entries())if(item.direct){
   if(results.some(j=>j.center&&new V().fromArray(j.center).distanceTo(new V().fromArray(item.center))<2*(r+.65)))throw Error('接口间距不足');
   results.push(directPair(parts,additions,item,opts,order));
  }
  const fullCheck=results.some(j=>j.platform&&!j.local&&!j.complete);
  const conflict=(localKeys.size||fullCheck)?capConflict(parts,additions,seams,localKeys,fullCheck):null;
  const pairName=k=>k<0?'表面接口':`${guides[k].a}↔${guides[k].b}`;
  const warning=!conflict?'':conflict.shell!=null?
   `仅预览：${pairName(conflict.keys[0])} 补面与部件 ${conflict.shell} 外壳穿插，无法添加。`:
   `仅预览：${conflict.keys.map(pairName).join(' 与 ')} 补面相互穿插，无法添加。`;
  if(warning&&(!preview||groups.size))throw Error(warning);
  return {additions,results,remaining:counts,warning,conflict,audit};
 }
 function recommend(layout,a,b){
  if(!parts[a]||!parts[b]||a===b)throw Error('请选择两个不同的部件');
  const outer=r+.65, occupied=layout.map(j=>new V().fromArray(j.center));
  const available=p=>occupied.every(q=>q.distanceTo(p)>2*outer);
  let attempts=0,preview;
  const blockedKeys=new Set();
  function trial(item){
   attempts++;
   try{
    const {results,additions,warning,conflict}=build([...layout,item],true);
    const result=results.find(j=>j.order===layout.length);
    if(!result)return;
    // Return only the two tested profiles, in pin/socket order, not a new model.
    const extract=(kind)=>[item.a,item.b].map(n=>{
     const range=result.ranges[n===result.a?0:1],dst=additions[n],src=parts[n].xyz;
     const spans=kind==='transition'?dst.caps.filter(c=>c.key===result.key||
      (result.complete&&seams[c.key].a.group===seams[result.key].a.group)):[kind==='seat'?range.seat:range];
     const count=spans.reduce((sum,c)=>sum+c.count,0);let offset=0;
     const xyz=new Float32Array(count*3);
     for(const span of spans)for(let i=0;i<span.count;i++){
      const j=3*dst.index[span.first+i],buf=j<src.length?src:dst.xyz,k=j<src.length?j:j-src.length;
      for(let d=0;d<3;d++)xyz[offset++]=buf[k+d];
     }
     return xyz;
    });
    // A collision between unchanged caps cannot be fixed by moving this pin.
    // Still try another seam, and keep the first rejected preview as a fallback.
    if(conflict&&!conflict.keys.includes(result.key))blockedKeys.add(result.key);
    if(warning&&preview)return;
    const candidate={item,complete:result.complete,local:result.local,warning,profiles:extract(),platforms:result.platform?extract('seat'):null,transitions:result.platform?extract('transition'):null,seat:!!result.seat,thickened:!!result.thickened};
    if(!warning)return candidate;
    preview=candidate;
   }catch(err){if(err.constructor!==Error)throw err;}
  }
  // Project onto the real cap, not the fitted plane or an interpolated height.
  for(const platform of [true,false])for(const [key,g] of guides.entries()){
   if(!platform&&(preview||seams[key].a.group))continue;
   if(!([a,b].includes(g.a)&&[a,b].includes(g.b)))continue;
   const {poly,other,x,y,z}=seams[key],seen=[];
   const start=seams[key].a.ps.reduce((h,v)=>Math.min(h,v.dot(z)),Infinity)-1;
   const margin=platform?r+1.85:outer;
   for(const c of candidates(poly,margin,529)){
    if(seen.length>=5||blockedKeys.has(key))break;
    if(other!==poly&&!inside(other,new Vector2(c.x,c.y),margin))continue;
    const origin=x.clone().multiplyScalar(c.x).addScaledVector(y,c.y).addScaledVector(z,start);
    const p=contactHit(g.xyz,g.index,new Ray(origin,z));
    if(!p||!available(p)||seen.some(q=>q.distanceTo(p)<outer*.65))continue;
    seen.push(p);
    for(const n of [g.a,g.b]){
     if(blockedKeys.has(key))break;
     const hit=trial({direct:true,platform,capKey:key,a:n,b:n===a?b:a,center:p.toArray(),axis:z.clone().multiplyScalar(n===g.a?1:-1).toArray()});
     if(hit)return hit;
    }
   }
  }
  if(preview)return preview;
  const samples=surfaceContacts(parts[a],parts[b],outer,Math.min(1,opts.length*.25));
  const seen=[];
  for(const {p,q,z} of samples){
   if(seen.length>=6)break;
   if(!available(p)||seen.some(v=>v.distanceTo(p)<outer*.7))continue;
   seen.push(p);
   for(const n of [a,b]){
    const hit=trial({direct:true,a:n,b:n===a?b:a,center:(n===a?p:q).toArray(),axis:z.clone().multiplyScalar(n===a?1:-1).toArray()});
    if(hit)return hit;
   }
  }
  if(preview)return preview;
  return {reason:attempts?'候选位置未通过净空、曲面或干涉校验。可尝试缩短或减小销。':'未找到足够宽且未被占用的接触位置，请换一对部件。'};
 }
 // One suggestion per unordered pair, tested against earlier suggestions.
 function* scan(layout=[]){
  const planned=layout.slice(),pairs=new Map();
  function include(a,b,existing=false){
   if(a===b)return;
   if(a>b)[a,b]=[b,a];
   const key=a+':'+b;
   if(!pairs.has(key))pairs.set(key,{a,b,existing});
  }
  for(const item of layout){
   const {a,b}=item.direct?item:guides[item.key];
   include(a,b,true);
  }
  for(const {a,b} of guides)include(a,b);
  const boxes=parts.map(p=>new Box3().setFromArray(p.xyz));
  for(const [a,box] of boxes.entries()){
   const near=box.clone().expandByScalar(Math.min(1,opts.length*.25));
   for(let b=a+1;b<boxes.length;b++)if(near.intersectsBox(boxes[b]))include(a,b);
  }
  yield {total:pairs.size};
  for(const pair of pairs.values()){
   const rec=pair.existing?null:recommend(planned,pair.a,pair.b);
   if(rec?.item&&!rec.warning)planned.push(rec.item);
   yield {pair,rec};
  }
 }
 return {build,guides,recommend,scan};
}
export function generate(parts,opts){return editor(parts,opts).build();}
