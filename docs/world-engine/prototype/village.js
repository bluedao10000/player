import * as T from 'three';

// An original miniature, not a reconstruction. Only kit-backed nodes carry story IDs.
// Look: long-lens layers; a pale horizon, blue-green shadows, warm clay in sunlight.
// Tile courses and river marks are geometry: no font, image, network or post-processing pass.
const LOOK = {
  sun: { sky: 0xd8e4dc, light: 0xffeccc, key: 2.12, fill: 1.79, near: 115, far: 230 },
  mist: { sky: 0xd5e2df, light: 0xffe8ca, key: 1.26, fill: 1.92, near: 88, far: 187 },
  tile: ['#536771', '#48666b', '#835449', '#756953', '#60657a'],
  wall: ['#e7cf9f', '#d7baa0', '#e8d8b7', '#d5ae86'],
  timber: '#644a3e', beam: '#986d50', paper: '#efd9ae', deep: '#3f4c4e', red: '#ad503e',
  pine: ['#385a51', '#476957', '#54775d', '#69845d'],
  leaf: ['#64834e', '#798e53', '#8c9e60', '#9daa69'],
  rock: ['#9a8473', '#ac927b', '#bf9e7e', '#cfad8b'],
};
const TAU = Math.PI * 2, rad = Math.PI / 180;
const clamp = T.MathUtils.clamp, lerp = T.MathUtils.lerp;
const V = (x, y, z) => new T.Vector3(x, y, z);
function random(seed) {
  let n = 2166136261;
  for (const ch of seed) n = Math.imul(n ^ ch.charCodeAt(0), 16777619);
  return () => { n = (n + 0x6d2b79f5) | 0; let t = Math.imul(n ^ n >>> 15, 1 | n); t ^= t + Math.imul(t ^ t >>> 7, 61 | t); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const choose = (r, a) => a[Math.floor(r() * a.length)];
const tint = (c, k) => new T.Color(c).multiplyScalar(k);
const mat4 = (p, rot, size) => new T.Matrix4().compose(V(...p), new T.Quaternion().setFromEuler(new T.Euler(...rot, 'YXZ')), V(...size));

// One instance batch per shared primitive, one vertex-coloured mesh for non-repeating strokes.
function atelier(low) {
  const geo = { box: new T.BoxGeometry(), cylinder: new T.CylinderGeometry(.5,.5,1,low?7:12), pole: new T.CylinderGeometry(.5,.5,1,low?4:7,1,true), cone: new T.ConeGeometry(.5,1,8), sphere: new T.SphereGeometry(.5,low?7:10,low?5:7), stone: new T.IcosahedronGeometry(.5,0), crown: new T.IcosahedronGeometry(.5,low?0:1), slab: new T.CylinderGeometry(.5,.5,1,low?12:24) };
  if(low)geo.pebble=new T.OctahedronGeometry(.5);
  // Small, irregular sprays rather than perfectly round lollipops or stacked traffic cones.
  for(const key of ['crown','stone']){
    const pos=geo[key].attributes.position, cols=[], p=V(0,0,0);
    for(let i=0;i<pos.count;i++){
      p.fromBufferAttribute(pos,i);const f=1+.12*Math.sin(11*p.x+5*p.z)*Math.cos(8*p.y-3*p.z);
      p.multiplyScalar(f);pos.setXYZ(i,p.x,p.y,p.z);
      const light=.76+.36*(p.y+.5)+.13*Math.sin(p.x*7+p.z*6);cols.push(light*.98,light,light*.965);
    }
    geo[key].setAttribute('color',new T.Float32BufferAttribute(cols,3));if(key==='stone')geo[key].computeVertexNormals();
  }
  {const pts=[],cols=[];for(let j=0;j<12;j++){
    const edge=i=>{const t=i*TAU/12,w=i%2?.34:.50;return [w*Math.cos(t),i%2?-.28:-.5,w*Math.sin(t)];};
    for(const p of [[0,.50,0],edge(j+1),edge(j),[0,-.24,0],edge(j),edge(j+1)]){pts.push(...p);const k=p[1]>0?1.12:.84;cols.push(k,k,k);}}
    geo.spruce=new T.BufferGeometry();geo.spruce.setAttribute('position',new T.Float32BufferAttribute(pts,3));geo.spruce.setAttribute('color',new T.Float32BufferAttribute(cols,3));geo.spruce.computeVertexNormals();}
  const paint = new T.MeshLambertMaterial(), leafy=new T.MeshLambertMaterial({vertexColors:true}),wash = new T.MeshLambertMaterial({vertexColors:true, side:T.DoubleSide});
  const resources = new Set([...Object.values(geo), paint, leafy, wash]);
  function batch(root) {
    const buckets = new Map(), strokes = [{pos:[],colors:[]},{pos:[],colors:[]}]; let basis = new T.Matrix4();
    function frame(x,y,z, yaw, s, fn) {
      const old = basis; basis = old.clone().multiply(mat4([x,y,z],[0,yaw,0],[s,s,s]));
      try { fn(); } finally { basis = old; }
    }
    function shape(key,c,x,y,z,w,h,d, rx=0,ry=0,rz=0) {
      if(low&&key==='stone'&&Math.max(w,h,d)<1.4)key='pebble';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push([basis.clone().multiply(mat4([x,y,z],[rx,ry,rz],[w,h,d])),new T.Color(c)]);
    }
    function beam(a,b,r,c,square=false) {
      const v=V(...a), axis=V(...b).sub(v), len=axis.length(); if (len < .001) return;
      const p=v.addScaledVector(axis,.5), q=new T.Quaternion().setFromUnitVectors(V(0,1,0),axis.normalize());
      const key=square?'box':'pole'; if(!buckets.has(key)) buckets.set(key,[]);
      buckets.get(key).push([basis.clone().multiply(new T.Matrix4().compose(p,q,V(r,len,r))),new T.Color(c)]);
    }
    function tri(a,b,c,color) {
      const col=new T.Color(color),points=[a,b,c].map(p=>V(...p).applyMatrix4(basis));
      // A road or water wash receives the eaves' shadows, but doesn't shadow the wash 1 cm below it.
      const {pos,colors}=strokes[points.every(p=>p.y<.15)?0:1];
      for(const p of points){pos.push(p.x,p.y,p.z);colors.push(col.r,col.g,col.b);}
    }
    function quad(a,b,c,d,color){tri(a,b,d,color);tri(b,c,d,color);}
    function finish() {
      for(const [key,rows] of buckets){
        const mesh=new T.InstancedMesh(geo[key],geo[key].attributes.color?leafy:paint,rows.length);
        rows.forEach(([m,c],i)=>{mesh.setMatrixAt(i,m);mesh.setColorAt(i,c);});
        mesh.castShadow=mesh.receiveShadow=true; mesh.computeBoundingSphere();root.add(mesh);resources.add(mesh);
      }
      for(const [layer,{pos,colors}] of strokes.entries())if(pos.length){
        const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('color',new T.Float32BufferAttribute(colors,3));g.computeVertexNormals();g.computeBoundingSphere();
        const mesh=new T.Mesh(g,wash);mesh.castShadow=layer===1;mesh.receiveShadow=true;root.add(mesh);resources.add(g);
      }
    }
    return {shape,frame,beam,tri,quad,finish,low};
  }
  return {geo,batch,dispose(){for(const item of resources)item.dispose();resources.clear();}};
}

// Sweep a hipped roof from a short ridge to a flared eave. The hip ends are closed;
// the alternating tile washes, capstones and exposed rafter tails follow the same profile.
function roof(a, y, w, d, h, tile, detail=true) {
  const ridge=.63, ink=tint(tile,.68), light=tint(tile,1.21);
  function point(u,v,side){return [u*w*.5*lerp(ridge,1,v),y+h*(1-v)**1.48 + h*.17*Math.abs(u)**3*v*v,side*d*.5*v];}
  for(const side of [-1,1]){
    const cols=a.low?(detail?6:4):(detail?12:7), rows=a.low?3:4;
    for(let i=0;i<cols;i++)for(let j=0;j<rows;j++){
      const u=i/cols*2-1, U=(i+1)/cols*2-1, v=j/rows, W=(j+1)/rows;
      a.quad(point(u,v,side),point(u,W,side),point(U,W,side),point(U,v,side),tint(tile,1+.045*Math.sin(i*13+j*2)));
      // Painted overlapping courses stay legible without one cylinder per tile.
      const edge=(q,k)=>{const p=point(q,k,side);p[1]+=.014;return p;};
      a.quad(edge(u,W-.032),edge(u,W),edge(U,W),edge(U,W-.032),ink);
      if(detail)a.quad(edge(u,v),edge(u,W),edge(u+.018,W),edge(u+.018,v),light);
    }
    const tails=a.low?4:8;
    for(let i=0;i<tails;i++){
      const p=point(i*2/tails-1,1,side), q=point((i+1)*2/tails-1,1,side);
      a.quad(p,q,[q[0],q[1]-.17,q[2]],[p[0],p[1]-.17,p[2]],ink);
      if(detail)a.beam([p[0],p[1]-.21,p[2]-side*.34],[p[0],p[1]-.17,p[2]+side*.035],.10,LOOK.beam,true);
    }
  }
  for(const edge of [-1,1]){
    for(let j=0;j<4;j++){
      const v=j/4, e=(j+1)/4;
      a.quad(point(edge,v,-1),point(edge,e,-1),point(edge,e,1),point(edge,v,1),tint(tile,.88));
      for(const s of [-1,1])a.beam(point(edge,v,s),point(edge,e,s),detail?.14:.09,light,true);
    }
  }
  a.shape('box',ink,0,y+h+.065,0,w*ridge+.27,.19,.24);
  for(const s of [-1,1])a.shape('stone',light,s*(w*ridge*.5+.07),y+h+.19,0,.26,.31,.29,0,.45);
}
function screen(a,x,y,z,w,h){
  a.shape('box',LOOK.deep,x,y,z,w,h,.09);a.shape('box','#b3c4b5',x,y,z+.055,w*.87,h*.78,.035);
  for(const dx of [-.29,0,.29])a.shape('box',LOOK.beam,x+w*dx,y,z+.085,.065,h,.07);
  a.shape('box',LOOK.timber,x,y-.06,z+.09,w,.075,.075);
}
function storey(a,w,d,h,wall, upper=false){
  a.shape('box',wall,0,h/2,0,w,h,d);
  for(const z of [-d*.5,d*.5]){
    for(const x of [-w*.48,0,w*.48])a.shape('box',LOOK.timber,x,h*.53,z,.16,h,.19);
    for(const y of [.22,h-.16])a.shape('box',LOOK.beam,0,y,z,w+.17,.17,.21);
  }
  for(const x of [-w*.5,w*.5]){
    a.shape('box',LOOK.beam,x,h*.45,0,.14,.13,d);a.shape('box',LOOK.deep,x,h*.59,0,.09,h*.43,d*.52);
    for(let i=-2;i<=2;i++)a.shape('box',LOOK.beam,x*1.012,h*.59,i*d*.12,.13,h*.50,.08);
  }
  for(const x of [-w*.25,w*.25])screen(a,x,h*.59,d*.5+.02,w*.36,h*.52);
  a.shape('box',LOOK.timber,0,h-.08,0,w+.42,.22,d+.39);
  if(!upper){a.shape('box','#847d6b',0,.14,0,w+.26,.28,d+.22);a.shape('box','#b29a79',0,.15,d*.57,w*.55,.3,d*.21);}
}
function dwelling(a,r,w,d,h,tile, kind=0){
  const wall=choose(r,LOOK.wall);storey(a,w,d,h,wall);
  roof(a,h+.16,w+1.26,d+1.12,Math.min(w,d)*.36,tile);
  if(kind===1){ // shop curtain in a recessed timber arcade
    for(let j=0;j<4;j++)a.shape('box',j%2?'#637f83':'#78918a',(j-1.5)*w*.195,h*.70,d*.60,w*.18,.58,.065,0,0,.025*(j-2));
    a.shape('box',LOOK.timber,0,h*.84,d*.60,w*.91,.11,.17);
    a.shape('sphere','#c76e4b',w*.46,h*.63,d*.64,.40,.55,.40);
  } else if(kind===2){ // Clerestory under its own little cap; a stepped roofline across the block.
    const cap=h+Math.min(w,d)*.31;
    a.shape('box',wall,-w*.09,cap+.16,0,w*.57,.94,d*.53);screen(a,-w*.09,cap+.28,d*.275,w*.43,.39);
    a.frame(-w*.09,0,0,0,1,()=>roof(a,cap+.66,w*.75,d*.73,.67,tile,false));
    a.shape('box',LOOK.beam,w*.34,h*1.07,-d*.12,.39,1.39,.44);
  }else{
    // Shingled veranda, side rain barrel and a dry stone parcel edge.
    a.shape('box',tint(tile,.92),0,h*.70,d*.64,w*.92,.16,d*.37,.15);
    for(const s of [-1,1])a.shape('box',LOOK.beam,s*w*.40,h*.34,d*.76,.11,h*.70,.11);
    a.shape('cylinder','#94836b',w*.58,.44,-d*.24,.72,.88,.72);
  }
  const side=r()<.5?-1:1;
  for(let j=0;j<4;j++){const z=(j-1.5)*d*.27;
    a.shape('box',j%2?'#a59c89':'#b7aa92',side*(w*.59+.25),.31,z,.43,.61,d*.26,0,(r()-.5)*.08);
    if(kind===1)a.shape('stone','#7e915f',side*(w*.59+.27),.77,z,.65,.62,d*.46,0,r());}
}
function tower(a,r){
  const tile='#984f43';a.shape('slab','#afa08b',0,.43,0,9.5,.86,8.1);
  for(let i=0;i<5;i++)a.shape('box','#bba786',0,.10+i*.08,4.7-i*.28,3.05,.20+i*.16,.41);
  for(let i=0;i<3;i++){
    const y=[.84,4.23,6.91][i], w=[6.75,4.9,3.35][i], d=w*.85,h=[2.67,2.09,1.8][i];
    a.frame(0,y,0,0,1,()=>{storey(a,w,d,h,i===0?'#cb7860':'#eed5a7',true);
      for(const x of [-w*.51,w*.51])for(const z of [-d*.53,d*.53])a.shape('cylinder',LOOK.red,x,h*.49,z,.31,h,.31);
      roof(a,h,w+1.65,d+1.64,i===2?1.85:1.17,tile);});
  }
  a.shape('cylinder',LOOK.timber,0,11.49,0,.14,2,.14);
  for(let i=0;i<4;i++)a.shape('slab','#bd985c',0,10.81+i*.31,0,.74-i*.12,.12,.74-i*.12);
  a.shape('stone','#e5b96d',0,12.55,0,.37,.47,.37);
}
function tree(a,r,x,y,z,s,type){
  a.frame(x,y,z,r()*TAU,s,()=>{
    const bark=type===3?'#846653':'#755e49';
    if(type===0){ // tiered cedars
      a.shape('cylinder',bark,0,1.62,0,.37,3.25,.37);
      for(let i=0;i<4;i++)a.shape('spruce',LOOK.pine[i],.1*Math.sin(i+2),2+i*.84,.06*i,3.20-i*.54,2.6-i*.34,2.8-i*.49,.035,r());
    }else{ // spreading deciduous trees, cloud-pruned pine and a few flowering plums
      const flat=type===2, cols=type===3?['#bd8581','#d5a098','#e1b8a9','#e7c3b4']:flat?LOOK.pine:LOOK.leaf;
      a.beam([0,.03,0],[.19,2.33,-.03],.40,bark);
      for(let i=0;i<4;i++){
        const t=i*2.4+.55, radius=i===3?.15:1.09, cx=Math.cos(t)*radius, cz=Math.sin(t)*radius, cy=2.43+i*.43;
        a.beam([.13,1.17+i*.29,0],[cx,cy,cz],.19,bark);
        a.shape('crown',cols[i],cx,cy,cz,flat?2.72:2.16,flat?1.02:1.78,flat?2.29:1.97,.08,t,.05);
      }
    }
  });
}
const riverX = z => z<25?-8-z*.65-1.5*Math.sin(z*.20):-22.81-3.6*Math.sin((z-25)*.19)+.27*(z-25);
const riverW = z => 1.48+.32*Math.sin(z*.15+1)+.25*Math.cos(z*.095);
function river(a,r){
  for(let z=-48;z<58;z+=1){
    const bank=(n,s,k,h)=>[riverX(n)+s*(riverW(n)+k),h,n];
    for(const s of [-1,1]){
      a.quad(bank(z,s,0,.064),bank(z+1,s,0,.064),bank(z+1,s,.50,.057),bank(z,s,.50,.057),'#c4b48d');
      a.quad(bank(z,s,-.30,.077),bank(z+1,s,-.30,.077),bank(z+1,s,0,.077),bank(z,s,0,.077),'#99c9bb');
    }
    a.quad(bank(z,-1,0,.065),bank(z,1,0,.065),bank(z+1,1,0,.065),bank(z+1,-1,0,.065),'#68a69f');
    if(r()<.76){const x=riverX(z)+(r()-.5)*riverW(z)*1.6, l=.22+r()*.90;
      a.quad([x,.095,z],[x+.14,.095,z],[x-l*.65,.095,z+l],[x-l*.73,.095,z+l],'#c1ddd0');}
    if(r()<.28){const s=r()<.5?-1:1;a.shape('stone','#999e84',riverX(z)+s*(riverW(z)+.23),.24,z,.7+r(),.64,.62+r()*.7,0,r());}
  }
}
function bridge(a,len,w){
  const arch=t=>.22+.86*Math.sin(Math.PI*t), Z=t=>(t-.5)*len, n=Math.max(12,Math.ceil(len/.46));
  for(let i=0;i<n;i++){
    const t=(i+.5)/n, ang=-Math.atan((arch((i+1)/n)-arch(i/n))/(len/n));
    a.shape('box',i%3?'#ac7b52':'#be8d60',0,arch(t),Z(t),w,.23,len/n+.035,ang);
  }
  for(const s of [-1,1])for(let i=0;i<=6;i++){
    const t=i/6, x=s*(w*.5-.11), y=arch(t), z=Z(t);
    a.shape('box',LOOK.red,x,y+.47,z,.15,1.16,.16);a.shape('stone',LOOK.paper,x,y+1.10,z,.25,.2,.25);
    if(i<6){const q=(i+1)/6;for(const d of [.47,.93])a.beam([x,y+d,z],[x,arch(q)+d,Z(q)],.14,LOOK.red,true);}
  }
}
function distSeg(x,z,p,q){const dx=q[0]-p[0], dz=q[1]-p[1], t=clamp(((x-p[0])*dx+(z-p[1])*dz)/(dx*dx+dz*dz||1),0,1);return Math.hypot(x-p[0]-t*dx,z-p[1]-t*dz);}
function roads(a,r,b,locations){
  const segments=[], bridges=[];
  for(const [idx,route] of b.routes.entries()){
    if(route.mode!=='walk')continue;
    const A=locations.get(route.from).position,B=locations.get(route.to).position;
    const dx=B[0]-A[0], dz=B[2]-A[2],len=Math.hypot(dx,dz)||1, nx=-dz/len,nz=dx/len,bend=idx%2?-1.3:1.7;
    const p=t=>[lerp(A[0],B[0],t)+nx*Math.sin(t*Math.PI)*bend,lerp(A[2],B[2],t)+nz*Math.sin(t*Math.PI)*bend];
    const w=idx%3===0?1.31:1.06;
    for(let i=0;i<30;i++){
      const P=p(i/30),Q=p((i+1)/30);segments.push([P,Q]);
      const bank=P[0]-riverX(P[1]),next=Q[0]-riverX(Q[1]);
      if(bank*next<0){const ang=Math.atan2(Q[0]-P[0],Q[1]-P[1]);const incidence=Math.abs(Math.sin(ang)+(.65+.3*Math.cos(P[1]*.2))*Math.cos(ang));
        bridges.push([P[0],P[1],ang,clamp((riverW(P[1])*2+2)/Math.max(.36,incidence),4.8,12),w*2+.65]);}
      if(Math.abs(bank)<riverW(P[1])+.05)continue;
      for(const [width,y,col] of [[w+.17,.030,'#b3a47f'],[w,.042,'#d6c198']]){
        const v=(pt,k)=>[pt[0]+nx*k,y,pt[1]+nz*k];a.quad(v(P,-width),v(Q,-width),v(Q,width),v(P,width),col);
      }
      if(i%3===1){const n=(r()-.5)*w*1.5;a.shape('stone','#bdad8a',Q[0]+nx*n,.055,Q[1]+nz*n,.24,.035,.11,0,r());}
    }
  }
  for(const [x,z,ang,len,w] of bridges)a.frame(x,0,z,ang,1,()=>bridge(a,len,w));
  return segments;
}

// A carved guardian is cut from planes of the same stone as its surrounding escarpment.
// Unequal jaw, nose, brow and crown silhouettes; no likeness, crest or copied portrait.
function carving(a, variant){
  const pale=['#d6b499','#d3af91','#dcba99','#cba78c'][variant], mid=tint(pale,.82), dark=tint(pale,.54);
  const outline=[[-1.92,1.65],[-1.35,2.46],[.74,2.57],[1.78,1.77],[1.79,.22],[1.30,-1.38],[.41,-2.18],[-.54,-2.19],[-1.49,-1.20],[-1.86,.23]];
  const front=outline.map(([x,y])=>[x,y,1.05+.26*Math.cos(x)]), edge=outline.map(([x,y])=>[x*1.15,y*1.06,-.8]);
  for(let i=0;i<outline.length;i++){const j=(i+1)%outline.length;a.quad(edge[i],front[i],front[j],edge[j],mid);a.tri(front[i],front[j],[0,.18,1.54],pale);}
  a.shape('stone',mid,-.13,-2.57,-.04,5.35,2.56,3.0,0,.18);
  for(const s of [-1,1]){
    a.tri([s*.17,.77,1.49],[s*1.55,.97,1.20],[s*1.25,.55,1.62],pale);
    a.tri([s*.17,.77,1.49],[s*1.25,.55,1.62],[s*.36,.48,1.60],dark);
    a.tri([s*.41,.31,1.50],[s*1.42,.50,1.34],[s*1.06,-.45,1.48],mid);
  }
  a.tri([-.21,.78,1.53],[-.50,-.39,1.50],[.15,-.45,2.18],mid);
  a.tri([-.21,.78,1.53],[.15,-.45,2.18],[.52,-.36,1.5],pale);
  a.tri([-.50,-.39,1.50],[.52,-.36,1.5],[.15,-.45,2.18],dark);
  a.beam([-.60,-1.00,1.48],[.53,-1.04,1.48],.10,mid,true);
  if(variant===1||variant===3){ // swept stone diadem
    for(let i=-2;i<=2;i++)a.shape('stone',i%2?mid:pale,i*.68,2.23-Math.abs(i)*.13,.37,1.05,1.8-Math.abs(i)*.12,1.75,0,.23,-i*.20);
  }else{
    if(variant===2)for(const s of [-1,1])a.shape('stone',mid,s*1.69,.36,.08,1.52,3.06,1.56,0,s*.41,s*.14);
    a.shape('stone',mid,.03,2.18,.1,4.31,1.28,2.39,0,.18,variant?.16:-.12);
    for(let i=0;i<3;i++)a.beam([-1.65,1.78+i*.18,1.12],[1.52,2.04+i*.15,1.15],.12,mid,true);
  }
}
const cliffZ=x=>-33.9+1.4*Math.sin(x*.135)+.97*Math.cos(x*.33);
const cliffH=x=>11+5.5*Math.exp(-((x+7)**2)/1070)+1.65*Math.cos(x*.26)+1.25*Math.sin(x*.13);
function mountains(a,r){
  // Two ranks of distant blue hills, seen only through atmospheric perspective.
  for(let band=0;band<2;band++)for(let j=-4;j<=4;j++){
    const x=j*24+band*8, z=-62-band*32+r()*6, h=17+band*8+r()*14;
    const col=band?'#a0b5ad':'#839d92';a.shape('stone',col,x,1,z,45+r()*22,h*2,29+r()*17,0,r()*TAU,.08*(r()-.5));
  }
  const cols=[];
  for(let i=0;i<=48;i++){
    const x=-72+i*3, z=cliffZ(x),h=cliffH(x), row=[];
    for(const [j,t] of [0,.22,.43,.67,.84,1].entries())row.push([x+(j===0?0:.64*Math.sin(i*4+j)),h*t+(j===0?0:.38*Math.sin(i*3.8+j*.71)),z+(1-t)**2*6+(j%2?.65:-.2)+.42*Math.sin(i*3+j)]);
    cols.push(row);
  }
  const layers=['#aa8a70','#bb977a','#cba585','#c5a082','#d3ae8b'];
  for(let i=0;i<cols.length-1;i++){
    const left=cols[i],right=cols[i+1];
    for(let j=0;j<5;j++){
      const c=tint(layers[j],.91+r()*.16);a.quad(left[j],right[j],right[j+1],left[j+1],c);
      if(j>0&&r()<.47){const p=left[j],q=right[j];a.quad([p[0],p[1],p[2]+.035],[q[0],q[1],q[2]+.035],[q[0]-.28,q[1]+.11,q[2]+.04],[p[0]+.19,p[1]+.16,p[2]+.04],tint(c,.82));}
    }
    const p=left[5],q=right[5];a.quad(p,q,[q[0],q[1]+.8,q[2]-8],[p[0],p[1]+.8,p[2]-8],'#96a072');
    if(i%2===0||r()<.36)tree(a,r,p[0]+r()*1.8,p[1]+.15,p[2]-2.8-r()*2,.58+r()*.49,0);
    a.shape('stone',choose(r,LOOK.rock),p[0],1.08,cliffZ(p[0])+6.2+r()*.9,5.3+r()*4,3.7+r()*3,4+r()*3,0,r());
    if(i%2===0)tree(a,r,p[0],.28,cliffZ(p[0])+8.2,.68+r()*.56,r()<.65?0:2);
    if(i%3!==1&&(p[0]<-24||p[0]>8)){ // Keep the relief faces clear of foreground talus.
      const xx=p[0]+r()*1.12,zz=cliffZ(xx),hh=cliffH(xx),t=.26+r()*.19;
      a.shape('stone',choose(r,LOOK.rock),xx,hh*t,zz+3.2,1.5+r()*2.7,hh*.75,3.4,0,r()*.53,.04);
      a.shape('stone','#889268',xx,hh*.20,zz+5.45,2.8,.78,2.11,0,r());
      a.beam([xx,hh*.81,zz+.85],[xx-.40,hh*.73,zz+1.20],.12,'#ad8c76',true);
    }
  }
  for(const [i,x] of [-20,-12,-3.6,4.1].entries()){
    const s=[1.27,1.51,1.36,1.15][i];a.frame(x,cliffH(x)*.63,cliffZ(x)+2.0,-.09+i*.04,s,()=>carving(a,i));
  }
  // These distant wooded foothills continue the composition when the reader turns the camera.
  for(const s of [-1,1])for(let j=0;j<9;j++){
    const z=-30+j*10,x=s*(55+r()*12);a.shape('stone','#83986d',x,-1,z,18+r()*10,9+r()*8,18+r()*12,0,r()*TAU);
  }
}
function stoneLantern(a,x,z,s=1){
  a.frame(x,0,z,0,s,()=>{
    a.shape('box','#929584',0,.16,0,.85,.32,.85);a.shape('cylinder','#858875',0,.78,0,.38,1.05,.38);
    a.shape('box','#888a78',0,1.44,0,.75,.56,.75);a.shape('box','#e9cf9a',0,1.43,0,.44,.30,.76);
    a.shape('cone','#68766e',0,1.91,0,1.16,.51,1.16,0,Math.PI/8);a.shape('sphere','#aaa893',0,2.22,0,.25,.31,.25);
  });
}
function gate(a,w){
  for(const x of [-w*.43,w*.43]){
    a.shape('cylinder',LOOK.red,x,1.91,0,.42,3.82,.42);a.shape('cylinder',LOOK.deep,x,.34,0,.55,.68,.55);
  }
  a.shape('box',LOOK.red,0,2.88,0,w+.45,.27,.33);a.shape('box',LOOK.red,0,3.72,0,w+.79,.37,.41);
  for(let i=-4;i<4;i++){
    const x=i*(w+1.6)/8,X=(i+1)*(w+1.6)/8,h=t=>3.98+.27*(Math.abs(t)/((w+1.6)/2))**3;
    a.beam([x,h(x),0],[X,h(X),0],.32,LOOK.deep,true);
  }
}
function meadow(low,group,material){
  // Watercolour pools share vertices; no seams, tiled texture or expensive fragment noise.
  const side=low?32:80,g=new T.PlaneGeometry(305,305,side,side);g.rotateX(-Math.PI/2);const pos=g.attributes.position,colors=[],p=V(0,0,0);
  const cool=new T.Color('#789d80'),warm=new T.Color(material),ochre=new T.Color('#bdaf89');
  for(let i=0;i<pos.count;i++){p.fromBufferAttribute(pos,i);const x=p.x,z=p.z,field=(Math.sin(x*.187+Math.cos(z*.16))*Math.cos(z*.17)+.66*Math.sin(z*.33+x*.21)+.53*Math.cos(x*.34-z*.31));
    const bank=1-clamp((Math.abs(x-riverX(z))-2)/8,0,1),w=clamp(.54+.21*field-.56*bank,0,1);
    const c=cool.clone().lerp(warm,w).lerp(ochre,clamp(field*.16+.14,0,.43));colors.push(c.r,c.g,c.b);}
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));const mat=new T.MeshLambertMaterial({vertexColors:true});const mesh=new T.Mesh(g,mat);mesh.position.y=-.026;mesh.receiveShadow=true;group.add(mesh);
  return ()=>{g.dispose();mat.dispose();};
}
function garden(a,r,x,z,w,d,angle){
  // Low retaining stones, ridges of turned earth and tea shrubs in offset rows.
  a.frame(x,0,z,angle,1,()=>{
    a.shape('box','#9a9e78',0,.12,0,w+.68,.26,d+.68);a.shape('box','#998970',0,.25,0,w,.16,d);
    for(const s of [-1,1])for(let j=0;j<7;j++){const X=((j+.5)/7-.5)*w;a.shape('box',j%2?'#b0aa95':'#929681',X,.24,s*(d*.5+.11),w/7-.045,.43+r()*.14,.31,0,(r()-.5)*.075);}
    for(let i=0;i<4;i++)for(let j=0;j<9;j++)a.shape('stone',i%2?'#718858':'#879460',((j+.5)/9-.5)*w,.53,((i+.5)/4-.5)*d,w*.132,.66+r()*.22,d*.205,0,r()*.33);
  });
}
function landscape(a,b,locations){
  const r=random(b.generation.seed+'/landscape-ink-v1');
  // A broad meadow rather than a pedestal: no floating cut-off at the mobile frame edge.
  garden(a,r,-8,28,7.9,4,-.22);garden(a,r,-8.5,34.2,9.1,5.35,-.22);garden(a,r,14.7,30.2,6.4,3.75,.27);
  for(let i=0;i<86;i++){
    const x=(r()-.5)*120,z=33+r()*35;if(Math.abs(x-riverX(z))<3||Math.abs(x+9)<7&&z<39)continue;
    const s=.68+r()*1.16;a.shape('stone','#89976e',x,-.06,z,s*6,s*2.35,s*5.2,0,r());
    if(i%3!==0)tree(a,r,x,s*.87,z,s,i%4===0?0:i%3===0?2:1);
  }
  // Keep the cultivated centre open. Dark ferns and reed beds stitch the bank to its meadow.
  for(let i=0;i<164;i++){
    const z=-23+r()*67,s=r()<.5?-1:1,x=riverX(z)+s*(riverW(z)+.52+r()*1.48), h=.21+r()*.55;
    for(let j=-1;j<=1;j++){
      const xx=x+j*.17; a.tri([xx-.12,.01,z],[xx+.14,.01,z+.05],[xx+j*.15,h*(1-.15*Math.abs(j)),z+.05],choose(r,['#799373','#8a9e6e','#9fa679']));
    }
  }
  mountains(a,r);river(a,r);const paths=roads(a,r,b,locations);
  const blocked=(x,z,radius)=>Math.abs(x-riverX(z))<riverW(z)+radius||paths.some(([p,q])=>distSeg(x,z,p,q)<1.35+radius)||[...locations.values()].some(l=>Math.hypot(x-l.position[0],z-l.position[2])<(l.kitKey==='field'?6.8:l.kitKey==='academy'?4.8:2.7)+radius);
  // The red archive tower is an unlabelled piece of scenic design behind the central square.
  const houses=[[-4.2,-13.8,4.5]];a.frame(-4.2,0,-13.8,-.06,1,()=>tower(a,r));
  for(const [x,z,yaw] of [[-15.8,-10,-.25],[7.0,-11,.05],[-25.4,5,-.1]]){
    if(!blocked(x,z,1.75)){a.frame(x,0,z,yaw,1,()=>dwelling(a,r,4.1,3.1,3.7,LOOK.tile[0],1));houses.push([x,z,2.6]);}
  }
  for(let i=0;i<1300&&houses.length<45;i++){
    const x=-39+r()*76,z=-20+r()*40;
    if((x/41)**2+((z+3)/26)**2>1.05||x>11&&z>-11||x>1&&z>12||x< -27&&z>9)continue;
    const w=3.1+r()*2.1,d=2.55+r()*1.20, rr=Math.hypot(w,d)*.45+.28;
    if(blocked(x,z,rr)||houses.some(([u,v,s])=>Math.hypot(x-u,z-v)<s+rr+.36))continue;
    houses.push([x,z,rr]);const ang=(x<0?-.14:.2)+(r()-.5)*.41;
    a.frame(x,0,z,ang,1,()=>dwelling(a,r,w,d,2.15+r()*1.5,choose(r,LOOK.tile),Math.floor(r()*3)));
  }
  const trees=[];
  for(let i=0;i<1500&&trees.length<142;i++){
    const x=(r()-.5)*112,z=-26+r()*63;
    if(blocked(x,z,1.05)||houses.some(([u,v,s])=>Math.hypot(x-u,z-v)<s+1.25)||trees.some(([u,v])=>Math.hypot(x-u,z-v)<2.25))continue;
    const open=x>10&&x<36&&z>-14&&z<12, near=Math.abs(x)<32&&z>-18&&z<22;
    if(open||near&&r()<.64||z>23&&Math.abs(x)<20&&r()<.82)continue;
    const s=(near?.53:.74)+r()*.68, n=r(), type=n<.31?0:n<.60?2:n<.93?1:3;
    tree(a,r,x,0,z,s,type);trees.push([x,z]);
  }
  for(const [x,z] of [[-12.1,15.8],[2.8,22.9],[-22,-10.5],[5,-10.6]])stoneLantern(a,x,z,.73);
  for(const [x,z] of [[26,-9],[27,-11],[27.8,-9.8],[-28.4,-18.7]]){
    for(let i=0;i<5;i++){const X=x+r()*2,Z=z+r()*2,h=2.4+r()*2.5;
      a.shape('cylinder','#86935a',X,h*.5,Z,.14,h,.14,.03,0,.04);
      for(let j=1;j<=3;j++){a.shape('cylinder','#536e51',X,h*j/4,Z,.16,.07,.16);a.shape('stone','#6b864e',X+.24,h*j/4+.24,Z,.89,.33,.36,0,r(),.51);}}
  }
  for(let i=0;i<118;i++){
    const x=(r()-.5)*80,z=-22+r()*53;if(Math.abs(x-riverX(z))<riverW(z)||houses.some(([u,v,s])=>Math.hypot(x-u,z-v)<s))continue;
    const color=choose(r,['#ebd59a','#e3bfa5','#f0dfba','#a7b576']);
    for(let j=0;j<3;j++){const X=x+r()*.95,Z=z+r()*.75;a.shape('stone','#85955f',X,.20,Z,.21,.44,.17,0,r(),r()-.5);a.shape('stone',color,X,.39,Z,.24,.19,.22,0,r());}
  }
}
function kitModel(a,kit,key){
  const model=kit.models[key];if(!model)throw Error(`Missing village kit model: ${key}`);
  for(const p of model.lod0)a.shape(p.shape,kit.materials[p.material].color,...p.center.map(n=>n*.01),...p.size.map(n=>n*.01));
}
function dressLocation(a,key){
  // Add joinery around the authored kit rather than substituting a procedurally guessed model.
  switch(key){
    case 'academy':
      roof(a,3.34,7.33,4.75,1.66,'#596e79');
      for(const s of [-1,1]){
        a.shape('box',LOOK.timber,s*2.79,1.47,1.62,.17,2.94,.17);screen(a,s*1.88,1.68,1.72,1.38,.98);
        a.shape('cylinder',LOOK.red,s*2.89,1.35,2.26,.22,2.70,.22);
      }
      a.shape('box',LOOK.beam,0,2.61,2.17,6.31,.21,.22);
      for(let j=0;j<3;j++)a.shape('box','#b2a38a',0,.1+j*.078,3.15-j*.34,4.3,.20+j*.15,.40);
      break;
    case 'village':
      roof(a,2.50,4.0,3.35,1.22,'#9c5b4e');
      for(const s of [-1,1]){a.shape('cylinder',LOOK.red,s*1.34,1.33,1.04,.22,2.39,.22);a.shape('sphere','#dba473',s*1.17,2.06,1.22,.38,.53,.38);}
      screen(a,0,1.42,.94,1.45,1.04);break;
    case 'lane':a.frame(2.0,0,0,-.45,.82,()=>gate(a,3.4));break;
    case 'field':
      for(let i=0;i<5;i++){const x=-3.9+i*1.95;a.shape('cylinder','#947655',x,.59,-4.65,.18,1.18,.18);if(i<4)a.beam([x,.70,-4.65],[x+1.95,.70,-4.65],.12,'#a9926e',true);}
      break;
    case 'post':for(const y of [.65,.81,1.44])a.shape('cylinder','#c7af7b',0,y,0,.71,.086,.71);break;
    case 'lookout':
      for(const s of [-1,1])for(const t of [-1,1])a.shape('cylinder',LOOK.timber,s*1.59,1.53,t*1.34,.19,3.06,.19);
      roof(a,3.08,4.69,3.94,1.36,'#527775');
      for(let i=0;i<3;i++)a.shape('box','#af9c81',0,.095+.075*i,2.21-.3*i,1.61,.19+i*.15,.33);break;
  }
}

// sha256-grid-v1 is part of the blueprint, unlike the separate painterly scatter stream.
// Web Crypto fills this small decorative layer after mount without making the public API async.
async function contractGrove(b,kit){
  const encode=new TextEncoder();
  const rows=await Promise.all([...b.generation.rules].sort((a,c)=>a.id<c.id?-1:a.id>c.id?1:0).flatMap(rule=>Array.from({length:rule.count},async(_,i)=>{
    const digest=await crypto.subtle.digest('SHA-256',encode.encode(`${b.generation.seed}/${rule.id}/${i}`));
    const u=new DataView(digest);const coord=(k,n)=>rule.minXZ[k]+u.getUint32(n)%(rule.maxXZ[k]-rule.minXZ[k]+1);
    return [rule.kitKey,coord(0,0),b.space.terrain.height,coord(1,4),u.getUint32(8)%360,(80+u.getUint32(12)%41)/100];
  })));
  return a=>{for(const [key,x,y,z,yaw,s] of rows)a.frame(x,y,z,yaw*rad,s,()=>kitModel(a,kit,key));};
}

export function createVillage(host,b,kit,{onProject,onPick,onLost}={}){
  const gl=new T.WebGLRenderer({alpha:false,antialias:true,powerPreference:'low-power'});
  const canvas=gl.domElement;canvas.setAttribute('aria-hidden','true');canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none;cursor:grab;user-select:none';
  const low=(navigator.deviceMemory??8)<=4||(navigator.hardwareConcurrency??8)<=4;
  const scene=new T.Scene(), camera=new T.OrthographicCamera(-50,50,30,-30,1,350), art=atelier(low);
  const horizon=new T.Color();scene.background=horizon;scene.fog=new T.Fog(horizon,125,259);
  gl.outputColorSpace=T.SRGBColorSpace;gl.toneMapping=T.ACESFilmicToneMapping;gl.toneMappingExposure=1.04;
  gl.shadowMap.enabled=true;gl.shadowMap.type=T.PCFShadowMap;gl.shadowMap.autoUpdate=false;gl.shadowMap.needsUpdate=true;
  const fill=new T.HemisphereLight(0xfff3d9,0x8baba0,1.55),sun=new T.DirectionalLight();
  sun.position.set(-38,58,32);sun.castShadow=true;sun.shadow.mapSize.setScalar(low?768:1536);
  Object.assign(sun.shadow.camera,{left:-57,right:57,top:49,bottom:-46,near:1,far:159});sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias=-.00035;sun.shadow.normalBias=.034;sun.shadow.radius=2.3;scene.add(fill,sun,sun.target);
  const locs=new Map(b.locations.map(l=>[l.id,l])), places=new Map(), cast=new Map(), picks=[];
  const scenic=new T.Group();scenic.position.y=b.space.terrain.height;scene.add(scenic);
  const clearMeadow=meadow(low,scenic,kit.materials[b.space.terrain.material].color);
  const atlas=art.batch(scenic);landscape(atlas,b,locs);atlas.finish();
  function semantic(data,kind){
    const root=new T.Group(), a=art.batch(root);kitModel(a,kit,data.kitKey);
    if(kind==='location')dressLocation(a,data.kitKey);
    else { // Original, neutral game pieces. Small painted collars distinguish otherwise identical kit pawns.
      const colors=['#cc8055','#758598','#c68d8b','#93a681'];
      a.shape('slab',colors[cast.size%4],0,1.065,0,.57,.19,.57);
      a.shape('slab','#eee0be',0,.16,0,.59,.11,.59);
    }
    a.finish();scene.add(root);root.userData.semantic={id:data.id,kind};picks.push(...root.children);
    return root;
  }
  for(const l of b.locations){const root=semantic(l,'location');root.position.fromArray(l.position);root.rotation.y=l.rotationY*rad;root.scale.setScalar(l.scale);root.updateMatrixWorld();
    const box=new T.Box3().setFromObject(root,true), anchor=root.position.clone();anchor.y=box.max.y+.42;
    places.set(l.id,{root,anchor,box});}
  for(const c of b.characters){const root=semantic(c,'character');root.visible=false;cast.set(c.id,{root,data:c});}
  let disposed=false,lost=false,frame=0,width=0,height=0,focused=null,episode=0,castState=null;
  const inactive=()=>disposed||lost;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const overview=V(0,5.5,-4.8), aim=overview.clone(), goal=aim.clone(), homeYaw=.31,homePitch=.49;
  let yaw=homeYaw,wantYaw=yaw,pitch=homePitch,wantPitch=pitch,mag=1,wantMag=1,last=0;
  let baseHeight=55,focusHeight=55;
  const ray=new T.Raycaster(),point=new T.Vector2();
  const events=new AbortController(), listen=(el,name,fn,opts={})=>el.addEventListener(name,fn,{...opts,signal:events.signal});
  function invalidate(){if(!inactive()&&!frame)frame=requestAnimationFrame(draw);}
  function resize(){
    if(inactive())return;const rect=canvas.getBoundingClientRect();width=rect.width;height=rect.height;
    if(!width||!height)return;
    const aspect=width/height;
    // A portrait is a closer plate, not the landscape shrunk between two empty strips.
    // The shell's directory reaches places outside this crop using the same focus operation.
    baseHeight=aspect<1?Math.max(57,41/aspect):Math.max(54,78/aspect);
    overview.set(aspect<1?4.5:0,aspect<1?4.3:5.5,-4.8);
    if(!focused){goal.copy(overview);if(!last)aim.copy(goal);}
    focusHeight=Math.max(19,15/aspect);
    if(focused)wantMag=clamp(baseHeight/focusHeight,.85,5.5);
    gl.setPixelRatio(Math.min(devicePixelRatio||1,low?1:width<680?1.65:1.8));gl.setSize(Math.round(width),Math.round(height),false);invalidate();
  }
  function draw(now){
    frame=0;if(inactive()||!width||!height)return;
    const f=reduced.matches?1:1-Math.exp(-Math.min(90,Math.max(16,now-last))/70);last=now;
    const moving=Math.abs(yaw-wantYaw)+Math.abs(pitch-wantPitch)+Math.abs(mag-wantMag)+aim.distanceTo(goal)>.001;
    const ease=moving?f:1;
    yaw=lerp(yaw,wantYaw,ease);pitch=lerp(pitch,wantPitch,ease);mag=lerp(mag,wantMag,ease);aim.lerp(goal,ease);
    const half=baseHeight/(2*mag),aspect=width/height;
    camera.left=-half*aspect;camera.right=half*aspect;camera.top=half;camera.bottom=-half;camera.updateProjectionMatrix();
    camera.position.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(112).add(aim);
    camera.lookAt(aim);camera.updateMatrixWorld();gl.render(scene,camera);
    const result=[];for(const [id,{root,anchor}] of places){const p=anchor.clone().project(camera);
      result.push({id,x:(p.x+1)*.5*width,y:(1-p.y)*.5*height,visible:root.visible&&Math.abs(p.x)<=1&&Math.abs(p.y)<=1&&Math.abs(p.z)<=1});}
    if(!inactive())onProject?.(result);if(moving&&!reduced.matches)invalidate();
  }
  function focus(id){
    if(inactive())return;
    if(id===null){focused=null;goal.copy(overview);wantMag=1;wantYaw=yaw+Math.atan2(Math.sin(homeYaw-yaw),Math.cos(homeYaw-yaw));wantPitch=homePitch;}
    else {const node=places.get(id)||cast.get(id);if(!node?.root.visible)return;
      focused=id;goal.copy(node.root.position);goal.y+=node.data?1:1.9;wantMag=clamp(baseHeight/focusHeight,1,5.5);wantPitch=.57;}
    invalidate();
  }
  function zoom(factor){if(inactive()||!(factor>0)||!Number.isFinite(factor))return;wantMag=clamp(wantMag*factor,.73,7.5);invalidate();}
  function turn(dir){const sign=dir==='left'?-1:dir==='right'?1:Math.sign(Number(dir));if(!inactive()&&sign){wantYaw+=sign*.32;invalidate();}}
  function weather(mode){if(inactive()||!['sun','mist'].includes(mode))return;const l=LOOK[mode];horizon.setHex(l.sky);scene.fog.color.copy(horizon);scene.fog.near=l.near;scene.fog.far=l.far;sun.color.setHex(l.light);sun.intensity=l.key;fill.intensity=l.fill;invalidate();}
  function time(stateId){
    const state=b.timeStates.find(s=>s.id===stateId);if(inactive()||!state||castState===state.id)return;castState=state.id;episode=state.episode;
    for(const [id,{root}] of places)root.visible=locs.get(id).firstEpisode<=episode;
    for(const {root} of cast.values())root.visible=false;
    for(const p of state.placements){const c=cast.get(p.characterId),place=places.get(p.locationId);
      if(!c||!place?.root.visible||c.data.firstEpisode>episode)continue;
      c.root.position.copy(place.root.position).add(V(...p.offset));c.root.visible=true;}
    if(focused){const node=places.get(focused)||cast.get(focused);if(!node?.root.visible)focus(null);else if(cast.has(focused))focus(focused);}
    gl.shadowMap.needsUpdate=true;invalidate();
  }
  function pick(x,y){
    const rect=canvas.getBoundingClientRect();if(inactive()||!rect.width||!rect.height)return;
    point.set((x-rect.left)/rect.width*2-1,1-(y-rect.top)/rect.height*2);ray.setFromCamera(point,camera);
    const nodes=picks.filter(m=>m.parent.visible),hits=ray.intersectObjects(nodes,false);
    if(hits.length){
      // Don't read a school through its neighbour's roof after rotating behind it.
      ray.far=Math.max(.01,hits[0].distance-.07);const blocked=ray.intersectObject(scenic,true).length>0;ray.far=Infinity;
      const s=hits[0].object.parent.userData.semantic;if(!blocked&&!inactive())onPick?.({...s});
    }
  }
  const fingers=new Map();let wasGesture=false,pinched=false,span=0;
  const distance=()=>{const [a,b]=[...fingers.values()];return a&&b?Math.hypot(a.x-b.x,a.y-b.y):0;};
  listen(canvas,'pointerdown',e=>{if(inactive()||e.button!==0)return;if(!fingers.size){wasGesture=false;pinched=false;}
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY});canvas.setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';
    if(fingers.size>1){wasGesture=true;pinched=true;span=distance();}});
  listen(canvas,'pointermove',e=>{const old=fingers.get(e.pointerId);if(inactive()||!old)return;
    const dx=e.clientX-old.x,dy=e.clientY-old.y;old.x=e.clientX;old.y=e.clientY;
    if(fingers.size>=2){const next=distance();if(span>1&&next>1)zoom(next/span);span=next;}
    else if(!pinched&&(wasGesture||Math.hypot(old.x-old.startX,old.y-old.startY)>4)){wasGesture=true;wantYaw-=dx*.007;wantPitch=clamp(wantPitch+dy*.004,.28,1.06);invalidate();}});
  function release(e,allowPick){if(!fingers.has(e.pointerId))return;const p=fingers.get(e.pointerId);fingers.delete(e.pointerId);
    if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);if(!fingers.size)canvas.style.cursor='grab';
    if(allowPick&&!wasGesture&&!inactive()&&Math.hypot(e.clientX-p.startX,e.clientY-p.startY)<=5)pick(e.clientX,e.clientY);}
  listen(canvas,'pointerup',e=>release(e,true));listen(canvas,'pointercancel',e=>release(e,false));listen(canvas,'lostpointercapture',e=>release(e,false));
  listen(canvas,'wheel',e=>{if(!inactive()){e.preventDefault();const unit=e.deltaMode===1?16:e.deltaMode===2?height:1;zoom(Math.exp(-clamp(e.deltaY*unit,-300,300)*.0016));}},{passive:false});
  listen(canvas,'webglcontextlost',e=>{e.preventDefault();if(inactive())return;lost=true;cancelAnimationFrame(frame);frame=0;onLost?.();});
  host.append(canvas);const observer=new ResizeObserver(resize);observer.observe(host);resize();time(b.initialStateId);weather('sun');
  if(globalThis.crypto?.subtle)contractGrove(b,kit).then(build=>{if(inactive())return;const grove=art.batch(scene);build(grove);grove.finish();gl.shadowMap.needsUpdate=true;invalidate();}).catch(()=>{/* Ambient grove still works without a digest provider. */});
  function dispose(){if(disposed)return;disposed=true;cancelAnimationFrame(frame);frame=0;observer.disconnect();events.abort();fingers.clear();
    scene.clear();clearMeadow();art.dispose();sun.shadow.dispose();gl.dispose();gl.forceContextLoss();canvas.remove();}
  return {focus,turn,zoom,weather,time,dispose};
}
