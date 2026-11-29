import * as T from 'three';
import { atmosphere, waterway } from './art-kit.js';

// CREATIVE art kit: only blueprint-backed nodes carry story IDs.
const LOOK = {
  sun: { sky: 0xbacfc5, dome: 0x719caa, light: 0xffe0ad, key: 2.55, fill: 1.25, near: 78, far: 186 },
  mist: { sky: 0xc3d3c8, dome: 0x9bbcc4, light: 0xffe6bd, key: 1.32, fill: 1.56, near: 50, far: 131 },
  tile: ['#374f5e', '#325b60', '#8e5142', '#62604d', '#495568'],
  wall: ['#dabb8f', '#c99f83', '#ebd3a5', '#ca9870'],
  timber: '#4f3a34', beam: '#926045', paper: '#eed5a9', deep: '#263c42', red: '#a44639',
  pine: ['#294845', '#365a4c', '#527352', '#74894e'],
  leaf: ['#3e6452', '#5c7d50', '#7d974f', '#a6a359'],
  rock: ['#837d70', '#997f69', '#ac8d71', '#c7a381'],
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
  const geo = { box: new T.BoxGeometry(), cylinder: new T.CylinderGeometry(.5,.5,1,low?7:12), pole: new T.CylinderGeometry(.5,.5,1,low?4:7,1,true), cone: new T.ConeGeometry(.5,1,8), sphere: new T.SphereGeometry(.5,low?7:10,low?5:7), stone: new T.IcosahedronGeometry(.5,0), crown: new T.IcosahedronGeometry(.5,low?0:1), spray: new T.IcosahedronGeometry(.5,0), slab: new T.CylinderGeometry(.5,.5,1,low?12:24) };
  if(low)geo.pebble=new T.OctahedronGeometry(.5);
  // Small, irregular sprays rather than perfectly round lollipops or stacked traffic cones.
  for(const key of ['crown','spray','stone']){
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
  const ridge=.61, ink=tint(tile,.57), cap=tint(tile,1.22);
  const cols=a.low?(detail?7:5):(detail?14:7), rows=a.low?4:6;
  const point=(u,v,s,lift=0)=>[u*w*.5*lerp(ridge,1,v),y+h*(1-v)**1.72+h*.29*Math.abs(u)**4*v**3+lift,s*d*.5*v];
  for(const s of [-1,1]){
    for(let j=0;j<rows;j++){
      const v=j/rows,q=(j+.83)/rows,e=(j+1)/rows;
      for(let i=0;i<cols;i++){
        const u=i/cols*2-1,b=(i+1)/cols*2-1,m=lerp(u,b,.37);
        const tone=1+.10*Math.sin(i*13+j*1.63),roll=detail?.052:.024;
        a.quad(point(u,v,s),point(u,q,s),point(m,q,s,roll),point(m,v,s,.025),tint(tile,tone*1.13));
        a.quad(point(m,v,s,.025),point(m,q,s,roll),point(b,q,s),point(b,v,s),tint(tile,tone*.91));
        a.quad(point(u,q,s),point(u,e,s),point(m,e,s,.025),point(m,q,s,roll),tint(tile,tone*.73));
        a.quad(point(m,q,s,roll),point(m,e,s,.025),point(b,e,s),point(b,q,s),tint(tile,tone*.82));
      }
    }
    for(let i=0;i<cols;i++){
      const u=i*2/cols-1,v=(i+1)*2/cols-1;
      const p=point(u,1,s), q=point(v,1,s);
      a.quad(p,q,[q[0],q[1]-.23,q[2]],[p[0],p[1]-.23,p[2]],ink);
      a.beam([p[0],p[1]-.06,p[2]+s*.025],[q[0],q[1]-.06,q[2]+s*.025],.12,cap,true);
      if(detail&&i%(a.low?2:1)===0)a.beam([p[0],p[1]-.23,p[2]-s*.48],[p[0],p[1]-.22,p[2]+s*.055],.12,LOOK.beam,true);
    }
  }
  for(const edge of [-1,1]){
    for(let j=0;j<rows;j++){
      const v=j/rows, e=(j+1)/rows;
      a.quad(point(edge,v,-1),point(edge,e,-1),point(edge,e,1),point(edge,v,1),tint(tile,.91));
      for(const s of [-1,1])a.beam(point(edge,v,s,.045),point(edge,e,s,.045),detail?.18:.13,cap,true);
    }
  }
  a.shape('box',ink,0,y+h+.065,0,w*ridge+.28,.22,.28);
  a.shape('cylinder',cap,0,y+h+.20,0,.19,w*ridge+.16,.22,0,0,Math.PI/2);
  for(const s of [-1,1]){
    const x=s*w*ridge*.50;
    a.beam([x-s*.37,y+h+.18,0],[x+s*.25,y+h+.31,0],.23,cap);
    if(detail)a.shape('stone',cap,x+s*.26,y+h+.37,0,.36,.35,.32,0,.45,s*.25);
  }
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
function tree(a,r,x,y,z,s,type,yaw=r()*TAU){
  a.frame(x,y,z,yaw,s,()=>{
    const bloom=type===3,flat=type===2, bark=bloom?'#58433c':'#5c4c3d';
    if(type===0){
      a.beam([0,-.1,0],[.11,4.41,.08],.27,bark);
      for(let i=0;i<5;i++){
        const xx=.19*Math.sin(i*1.7),yy=1.84+i*.64,zz=.18*Math.cos(i*1.9);
        a.shape('spruce',LOOK.pine[Math.min(i,3)],xx,yy,zz,3.52-i*.55,2.42-i*.25,3.14-i*.52,.12,r(),.07);
        if(y>0||i>2)continue;
        a.shape('spruce',LOOK.pine[Math.min(i+1,3)],xx+.42,yy-.15,zz,1.70-i*.16,1.39,1.56,.24,1+i,.28);
      }
      return;
    }
    const colors=bloom?['#9e6467','#bd7b7a','#dca49d','#e5beb0']:flat?LOOK.pine:LOOK.leaf;
    const fork=[.22,1.69,-.04], bend=[.52,2.87,.19];
    a.beam([-.16,-.08,.03],fork,.43,bark);
    a.beam(fork,bend,.30,bark);
    for(let i=0;i<4;i++){
      const t=i*2.4+.34, radius=i===3?.47:1.37, cx=Math.cos(t)*radius+.49, cz=Math.sin(t)*radius, cy=2.47+i*.41;
      const knuckle=[cx*.67,cy-.41,cz*.67];
      a.beam(i%2?fork:bend,knuckle,.19,bark);
      a.beam(knuckle,[cx,cy,cz],.112,bark);
      a.shape('crown',colors[i%2],cx,cy,cz,flat?2.37:bloom?1.55:2.01,flat?.83:bloom?.88:1.38,flat?2.03:1.51,.13,t,.14);
      for(let j=0;j<5;j++){
        const u=t+j*2.39, reach=.59+r()*.40, X=cx+Math.cos(u)*reach, Z=cz+Math.sin(u)*reach,Y=cy+(flat?.22:.24)+r()*(flat?.27:.54);
        const size=.66+r()*(bloom?.63:.89);
        if(bloom&&(!a.low||j<3))a.beam([cx,cy,cz],[X,Y-.08,Z],.046,bark);
        const mesh=bloom&&z>-10?'crown':'spray';
        a.shape(mesh,colors[1+(j+i)%3],X,Y,Z,size,size*(flat?.40:bloom?.63:.76),size*.89,u*.14,u,.32);
      }
    }
  });
}
function planting(a,r,x,z,s,flowers=false){
  for(let i=0;i<4;i++){
    const t=r()*TAU, u=.18+r()*.42, X=x+Math.cos(t)*s*u, Z=z+Math.sin(t)*s*u,h=(.26+r()*.49)*s;
    const dx=Math.cos(t),dz=Math.sin(t),w=h*(.085+i*.024);
    const base=[X,.005,Z],stem=[X+dx*h*.27,h*.66,Z+dz*h*.27];
    const p=[stem[0]+dz*w,stem[1]-.02,stem[2]-dx*w],q=[stem[0]-dz*w,stem[1]-.025,stem[2]+dx*w];
    const end=[X+dx*h*.75,h*(i%2?.68:.87),Z+dz*h*.75];
    const col=choose(r,LOOK.leaf),shade=tint(col,.70);
    a.tri(base,p,stem,shade);a.tri(base,stem,q,col);a.tri(p,end,stem,shade);a.tri(stem,end,q,col);
    if(flowers&&i%2===0){
      const yy=h*1.08,xx=X+dx*h*.23,zz=Z+dz*h*.23;
      a.beam(base,[xx,yy,zz],.034*s,'#647952');
      for(let j=0;j<3;j++)a.shape('stone',i?'#ead7a4':'#e9a9aa',xx+Math.cos(j*TAU/3)*h*.10,yy,zz+Math.sin(j*TAU/3)*h*.10,h*.22,h*.12,h*.18,0,t+j);
    }
  }
}
const riverX = z => z<25?-8-z*.65-1.5*Math.sin(z*.20):-22.81-3.6*Math.sin((z-25)*.19)+.27*(z-25);
const riverW = z => 1.48+.32*Math.sin(z*.15+1)+.25*Math.cos(z*.095);
function river(a,r){
  for(let z=-53;z<68;z++){
    const bank=(n,s,k,h)=>[riverX(n)+s*(riverW(n)+k),h,n];
    for(const s of [-1,1]){
      const edge=t=>.22+.20*Math.sin(t*.77+s)+.11*Math.sin(t*2.12);
      a.quad(bank(z,s,-.15,.048),bank(z+1,s,-.15,.048),bank(z+1,s,edge(z+1),.092),bank(z,s,edge(z),.092),'#49635c');
      a.quad(bank(z,s,edge(z),.092),bank(z+1,s,edge(z+1),.092),bank(z+1,s,.85,.027),bank(z,s,.85,.027),choose(r,['#9e8d6d','#a58e72','#827b61','#9e9b72']));
      if(r()<.61){const x=riverX(z)+s*(riverW(z)+edge(z)+r()*.53),size=.29+r()*.68;
        a.shape('stone',choose(r,['#6c7568','#818273','#978c78']),x,.07,z+r()*.65,size*1.3,size*.47,size,0,r()*TAU);}
    }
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
const lerpPoint=(a,b,t)=>[lerp(a[0],b[0],t),lerp(a[1],b[1],t)];
function distSeg(x,z,p,q){const dx=q[0]-p[0], dz=q[1]-p[1], t=clamp(((x-p[0])*dx+(z-p[1])*dz)/(dx*dx+dz*dz||1),0,1);return Math.hypot(x-p[0]-t*dx,z-p[1]-t*dz);}
function roads(a,r,b,locations){
  const segments=[], bridges=[];
  for(const [idx,route] of b.routes.entries()){
    if(route.mode!=='walk')continue;
    const A=locations.get(route.from).position,B=locations.get(route.to).position;
    const dx=B[0]-A[0], dz=B[2]-A[2],len=Math.hypot(dx,dz)||1, nx=-dz/len,nz=dx/len,bend=idx%2?-1.3:1.7;
    const p=t=>[lerp(A[0],B[0],t)+nx*Math.sin(t*Math.PI)*bend,lerp(A[2],B[2],t)+nz*Math.sin(t*Math.PI)*bend];
    const w=idx%3===0?1.34:1.10, count=Math.ceil(len*1.55);
    const slate=['#a9a18e','#baab94','#b1aa93','#c0ae96','#98998a','#a89d85'];
    const inside=(P,margin)=>Math.abs(P[0]-riverX(P[1]))<riverW(P[1])+margin;
    const lift=idx*.002;
    for(let i=0;i<count;i++){
      const P=p(i/count),Q=p((i+1)/count);segments.push([P,Q]);
      const bank=P[0]-riverX(P[1]),next=Q[0]-riverX(Q[1]);
      if(bank*next<0){const ang=Math.atan2(Q[0]-P[0],Q[1]-P[1]);const incidence=Math.abs(Math.sin(ang)+(.65+.3*Math.cos(P[1]*.2))*Math.cos(ang));
        bridges.push([P[0],P[1],ang,clamp((riverW(P[1])*2+2)/Math.max(.36,incidence),4.8,12),w*2+.65]);}
      if(inside(P,.17)||inside(Q,.17))continue;
      const v=(pt,k,y)=>[pt[0]+nx*k,y+lift,pt[1]+nz*k];
      a.quad(v(P,-w-.15,.023),v(Q,-w-.15,.023),v(Q,w+.15,.023),v(P,w+.15,.023),'#776d59');
      const joins=[-w-.07,-w*.32+(r()-.5)*.28,w*.34+(r()-.5)*.25,w+.07];
      for(let j=0;j<3;j++){
        const l=joins[j]+.027,h=joins[j+1]-.026,col=choose(r,slate);
        const start=lerpPoint(P,Q,.028+r()*.065),end=lerpPoint(P,Q,.915+r()*.055);
        const y=.057+r()*.012,k=.05+r()*.10;
        const edge=[v(lerpPoint(start,end,.16),l,y),v(end,l+k,y),v(end,h-k,y),v(lerpPoint(start,end,.81),h,y),v(start,h-k,y),v(start,l+k,y)];
        for(let n=1;n<edge.length-1;n++)a.tri(edge[0],edge[n],edge[n+1],col);
      }
      if(i%3===1)for(const s of [-1,1])a.shape('stone','#8e8d79',Q[0]+nx*s*(w+.21),.043+lift,Q[1]+nz*s*(w+.21),.30,.13,.23,0,r());
    }
  }
  for(const [x,z,ang,len,w] of bridges)a.frame(x,0,z,ang,1,()=>bridge(a,len,w));
  return segments;
}

// A carved guardian is cut from planes of the same stone as its surrounding escarpment.
// Unequal jaw, nose, brow and crown silhouettes; no likeness, crest or copied portrait.
function carving(a, variant){
  const pale=['#cfa98c','#c5a389','#d1ad8c','#bfa087'][variant], mid=tint(pale,.75), dark=tint(pale,.39);
  const outline=[[-1.92,1.65],[-1.35,2.46],[.74,2.57],[1.78,1.77],[1.79,.22],[1.30,-1.38],[.41,-2.18],[-.54,-2.19],[-1.49,-1.20],[-1.86,.23]].map(([x,y],i)=>{
    const k=variant===1?.86:variant===2?1.12:1;
    return [x*(y<-.7?k:1)+(variant-1.5)*y*.045,y+.22*Math.sin(i*4.3+variant*2.1)];
  });
  const front=outline.map(([x,y])=>[x,y,1.02+.24*Math.cos(x)]), edge=outline.map(([x,y])=>[x*1.22,y*1.06,-.85]);
  for(let i=0;i<outline.length;i++){const j=(i+1)%outline.length;a.quad(edge[i],front[i],front[j],edge[j],i<5?mid:dark);a.tri(front[i],front[j],[0,.16,1.55],tint(pale,.85+.21*Math.sin(i*.72+variant)));}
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
  // Uneven nested ridges keep a readable silhouette without a wall of repeating pyramids.
  for(let band=0;band<3;band++){
    const paint=['#789a8b','#89a9a0','#94b4b2'][band], ridge=[];
    for(let i=0;i<=40;i++){
      const x=(i-20)*7.2,z=-54-band*25+3*Math.sin(i*.67+band*1.2);
      const h=17+band*6+7*Math.sin(i*.35+band*2)+4*Math.sin(i*.78-band*2)+1.8*Math.sin(i*2.44);
      ridge.push([[x,0,z+12],[x-1,h*.50,z+4],[x,h,z]]);
    }
    for(let i=0;i<ridge.length-1;i++)for(let j=0;j<2;j++){
      const p=ridge[i],q=ridge[i+1];
      a.tri(p[j],q[j],p[j+1],tint(paint,.87+.10*Math.sin(i*1.2+j)));
      a.tri(p[j+1],q[j],q[j+1],tint(paint,.92+.087*Math.cos(i*1.7-j)));
    }
  }
  const cols=[];
  for(let i=0;i<=48;i++){
    const x=-72+i*3, z=cliffZ(x),h=cliffH(x), row=[];
    for(const [j,t] of [0,.22,.43,.67,.84,1].entries())row.push([x+(j===0?0:.64*Math.sin(i*4+j)),h*t+(j===0?0:.38*Math.sin(i*3.8+j*.71)),z+(1-t)**2*6+(j%2?.65:-.2)+.42*Math.sin(i*3+j)]);
    cols.push(row);
  }
  const layers=['#7b7361','#9d806c','#b8987d','#a6866d','#bd9a7d'];
  for(let i=0;i<cols.length-1;i++){
    const left=cols[i],right=cols[i+1];
    for(let j=0;j<5;j++){
      const p=left[j],q=right[j],P=left[j+1],Q=right[j+1],c=tint(layers[j],.83+r()*.26);
      const h=.12+r()*.15;
      const midA=[lerp(p[0],P[0],h),lerp(p[1],P[1],h),lerp(p[2],P[2],h)+.25],midB=[lerp(q[0],Q[0],h),lerp(q[1],Q[1],h),lerp(q[2],Q[2],h)+.31];
      a.quad(p,q,midB,midA,tint(c,.67+r()*.18));a.quad(midA,midB,Q,P,c);
      if(j>1&&i%2===0)a.tri(midA,[midA[0]+.16,midA[1]+.09,midA[2]+.02],[P[0]+.11,P[1],P[2]+.02],tint(c,.76));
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
  const cool=new T.Color('#5b8171'),warm=new T.Color(material),ochre=new T.Color('#b8a681'),soil=new T.Color('#9f8d68');
  for(let i=0;i<pos.count;i++){p.fromBufferAttribute(pos,i);const x=p.x,z=p.z,field=(Math.sin(x*.187+Math.cos(z*.16))*Math.cos(z*.17)+.66*Math.sin(z*.33+x*.21)+.53*Math.cos(x*.34-z*.31));
    const bank=1-clamp((Math.abs(x-riverX(z))-2)/8,0,1),w=clamp(.53+.29*field-.64*bank,0,1);
    const clearing=Math.max(0,1-Math.hypot(x-21,(z+1)*.76)/16);
    const c=cool.clone().lerp(warm,w).lerp(ochre,clamp(field*.18+.13,0,.53)).lerp(soil,clearing*.88);colors.push(c.r,c.g,c.b);}
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  const mat=new T.MeshLambertMaterial({vertexColors:true});
  mat.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 vPaperGround;').replace('#include <begin_vertex>','#include <begin_vertex>\nvPaperGround = position.xz;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
      varying vec2 vPaperGround;
      float groundGrain(vec2 p){
        vec2 i=floor(p), f=fract(p);
        f=f*f*(3.-2.*f);
        vec4 h=fract(sin(vec4(dot(i,vec2(127.1,311.7)))+vec4(0.,127.1,311.7,438.8))*4375.13);
        return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y);
      }`).replace('#include <color_fragment>',`#include <color_fragment>
      vec2 p=vPaperGround;
      float px=length(fwidth(p));
      float m=groundGrain(p*.94)-.5;
      float detail=(groundGrain(p*7.8)-.5)*(1.-smoothstep(.033,.32,px));
      diffuseColor.rgb*=1.+m*.23+detail*.27;
      diffuseColor.rgb=mix(diffuseColor.rgb, diffuseColor.rgb*vec3(1.13,1.025,.83),smoothstep(.19,.49,m)*.65);`);
  };
  const mesh=new T.Mesh(g,mat);mesh.position.y=-.026;mesh.receiveShadow=true;group.add(mesh);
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
  for(let i=0;i<144;i++){
    const z=-28+r()*78,s=r()<.5?-1:1,x=riverX(z)+s*(riverW(z)+.45+r()*1.5);
    planting(a,r,x,z,.47+r()*.54,i%6===0);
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
    const cameraLane=Math.hypot(x-35.2,z-12.3)<6.4;
    if(open||cameraLane||near&&r()<.64||z>23&&Math.abs(x)<20&&r()<.82)continue;
    const s=(near?.53:.74)+r()*.68, n=r(), type=n<.31?0:n<.60?2:n<.93?1:3;
    tree(a,r,x,0,z,s,type);trees.push([x,z]);
  }
  for(const [x,z] of [[-12.1,15.8],[2.8,22.9],[-22,-10.5],[5,-10.6]])stoneLantern(a,x,z,.73);
  for(const [x,z] of [[26,-9],[27,-11],[27.8,-9.8],[-28.4,-18.7]]){
    for(let i=0;i<5;i++){const X=x+r()*2,Z=z+r()*2,h=2.4+r()*2.5;
      a.shape('cylinder','#86935a',X,h*.5,Z,.14,h,.14,.03,0,.04);
      for(let j=1;j<=3;j++){a.shape('cylinder','#536e51',X,h*j/4,Z,.16,.07,.16);a.shape('stone','#6b864e',X+.24,h*j/4+.24,Z,.89,.33,.36,0,r(),.51);}}
  }
  for(let i=0;i<142;i++){
    const x=(r()-.5)*83,z=-24+r()*60;if(blocked(x,z,.18)||houses.some(([u,v,s])=>Math.hypot(x-u,z-v)<s))continue;
    planting(a,r,x,z,.43+r()*.66,i%3===0);
  }
  // The banks of the clearing are staged to frame the low story plate, not assigned story IDs.
  tree(a,r,21.1,0,7.1,1.25,3,2.6);
  tree(a,r,26.8,0,-7.9,1.44,2,2.2);
  tree(a,r,26.4,0,-2.8,1.40,3,4.8);
  tree(a,r,34.0,0,4.4,1.20,3,1.5);
  const twig=[[26.6,4.21,-2.75],[25.5,5.38,-2.43],[24.35,6.12,-2.13],[23.35,6.59,-1.72],[22.60,6.76,-1.19]];
  for(let i=1;i<twig.length;i++){
    const p=twig[i-1],q=twig[i];a.beam(p,q,.28-i*.052,'#5a453e');
    if(i===1)continue;
    for(let j=0;j<4;j++){
      const t=i*1.2+j*2.4,s=.62+r()*.37,x=q[0]+.52*Math.sin(t),y=q[1]+.56+Math.cos(t)*.36,z=q[2]+.58*Math.cos(t);
      a.beam(q,[x,y,z],.036,'#6e5146');
      a.shape('spray',choose(r,['#a86e72','#d09b8e','#e2b1a1','#eac7b4']),x,y,z,s,s*.54,s*.90,.28,t,.16);
    }
  }
  for(const [x,z] of [[21.1,7.1],[26.8,-7.9],[26.4,-2.8],[34,4.4]])for(let i=0;i<13;i++){
    const t=i*2.39,dx=Math.cos(t)*(.7+r()*2.4),dz=Math.sin(t)*(.9+r()*1.55);
    if(blocked(x+dx,z+dz,.04))continue;
    a.shape('stone',choose(r,LOOK.rock),x+dx,.11,z+dz,.46+r()*.68,.22+r()*.32,.60,0,t);
    planting(a,r,x+dx,z+dz,.61+r()*.57,i%4===0);
  }
  for(let i=0;i<90;i++){
    const x=11+r()*23,z=-9+r()*16,s=.13+r()*.52;
    if(paths.some(([p,q])=>distSeg(x,z,p,q)<1.05))continue;
    const c=choose(r,['#8f8666','#a69873','#ae9e79','#8e9271']);
    a.tri([x,.007,z],[x-s,.008,z+s*.44],[x+s*.32,.009,z+s*.74],c);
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
      for(let i=0;i<5;i++){const x=-3.9+i*1.95;a.shape('cylinder','#77624e',x,.39,-4.65,.16,.78,.16);if(i<4)a.beam([x,.50,-4.65],[x+1.95,.50,-4.65],.095,'#8b765a',true);}
      for(const [x,h] of [[-1.6,1.4],[1.5,1.3]]){
        a.shape('cylinder','#b29a71',x,h-.014,-.6,.365,.043,.36);
        for(let i=0;i<3;i++)a.shape('cylinder','#9a7b56',x,h+.012+i*.013,-.6,.27-i*.09,.012,.27-i*.09);
      }
      break;
    case 'post':
      for(const y of [.65,.71,.77,1.44])a.shape('cylinder','#ad9268',0,y,0,.704,.042,.704);
      a.shape('box','#b98056',.64,.23,.10,.62,.38,.43);
      a.shape('box','#d9bd8f',.64,.453,.10,.67,.074,.49);
      for(const x of [.45,.84])a.shape('box','#854b3f',x,.23,.10,.058,.47,.51);
      a.shape('box','#a38365',.73,.033,.21,1.18,.052,.81,0,.22);
      break;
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
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(38,1,.20,340), art=atelier(low);
  const horizon=new T.Color();scene.background=horizon;scene.fog=new T.Fog(horizon,78,186);
  const sky=atmosphere(scene);
  const water=waterway(scene,b.space.terrain.height,riverX,riverW,!low&&gl.extensions.has('EXT_color_buffer_float'));
  gl.outputColorSpace=T.SRGBColorSpace;gl.toneMapping=T.ACESFilmicToneMapping;gl.toneMappingExposure=1.05;
  gl.shadowMap.enabled=true;gl.shadowMap.type=T.PCFShadowMap;gl.shadowMap.autoUpdate=false;gl.shadowMap.needsUpdate=true;
  const fill=new T.HemisphereLight(0xc2e0df,0x4f7969,1.25),sun=new T.DirectionalLight();
  sun.position.set(-32,43,24);sun.castShadow=true;sun.shadow.mapSize.setScalar(low?768:1536);
  Object.assign(sun.shadow.camera,{left:-54,right:54,top:47,bottom:-46,near:1,far:128});sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias=-.00023;sun.shadow.normalBias=.043;sun.shadow.radius=2;scene.add(fill,sun,sun.target);
  const locs=new Map(b.locations.map(l=>[l.id,l])), places=new Map(), cast=new Map(), picks=[];
  const scenic=new T.Group();scenic.position.y=b.space.terrain.height;scene.add(scenic);
  const clearMeadow=meadow(low,scenic,kit.materials[b.space.terrain.material].color);
  const atlas=art.batch(scenic);landscape(atlas,b,locs);atlas.finish();
  function semantic(data,kind){
    const root=new T.Group(), a=art.batch(root);kitModel(a,kit,data.kitKey);
    if(kind==='location')dressLocation(a,data.kitKey);
    else { // Original, neutral game pieces. Small painted collars distinguish otherwise identical kit pawns.
      const colors=['#c28452','#6a8492','#c4928f','#8f9c7a'],c=colors[cast.size%4];
      a.shape('slab',c,0,1.105,0,.60,.15,.60);
      a.shape('slab','#ccbe9e',0,.11,0,.60,.085,.60);
      a.shape('stone',c,.137,.956,.327,.16,.22,.054,.23,0,-.21);
      a.shape('slab','#626c62',0,.048,0,.65,.08,.65);
    }
    a.finish();scene.add(root);root.userData.semantic={id:data.id,kind};picks.push(...root.children);
    return root;
  }
  for(const l of b.locations){const root=semantic(l,'location');root.position.fromArray(l.position);root.rotation.y=l.rotationY*rad;root.scale.setScalar(l.scale);root.updateMatrixWorld();
    const box=new T.Box3().setFromObject(root,true), anchor=root.position.clone();anchor.y=box.max.y+.42;
    places.set(l.id,{root,anchor,box});}
  for(const c of b.characters){const root=semantic(c,'character');root.visible=false;cast.set(c.id,{root,data:c});}
  const storyProps=new T.Group();scene.add(storyProps);
  const bellPlace=b.events.find(e=>e.id==='two-bells')?.locationId;
  if(places.has(bellPlace)){
    storyProps.position.copy(places.get(bellPlace).root.position).add(V(0,0,-.76));
    const a=art.batch(storyProps);
    a.shape('cylinder','#75614b',0,.23,0,.55,.46,.48);
    a.shape('box','#8b6f4f',0,.45,0,.74,.12,.40,0,.13);
    for(const x of [-.16,.16]){
      a.shape('sphere','#cb9a54',x,.59,.02,.19,.18,.19);
      a.shape('cylinder','#9d753d',x,.535,.02,.21,.031,.21);
      a.beam([x,.66,.02],[x*.61,.73,-.035],.026,'#9b5541');
    }
    a.finish();
  }
  let disposed=false,lost=false,frame=0,width=0,height=0,episode=0,castState=null;
  const inactive=()=>disposed||lost;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const orbit=(aim,yaw,pitch,distance,fov)=>({aim,yaw,pitch,distance,fov,zoom:1});
  function composed(eye,aim,fov){
    const delta=eye.clone().sub(aim),distance=delta.length();
    return orbit(aim,Math.atan2(delta.x,delta.z),Math.asin(delta.y/distance),distance,fov);
  }
  const selection={id:null,shot:'overview',eventId:null};
  function plate({id,shot,eventId}, currentYaw){
    const aspect=width&&height?width/height:1.5;
    if(shot==='overview')return orbit(V(aspect<1?4:0,3.6,-3.5),.28,.58,Math.max(77,57/aspect),37);
    const node=places.get(id)||cast.get(id);
    if(id!=null&&!node?.root.visible)return null;
    if(shot==='story'&&(!id||eventId==='two-bells')){
      const field=places.get('training-ground')?.root.position || V(18,b.space.terrain.height,-5);
      const portrait=aspect<.95;
      return composed(field.clone().add(V(8.8,4.65,10.25)),field.clone().add(V(portrait?-13.5:-16.5,3.65,-8.8)),portrait?48:40);
    }
    if(!node)return null;
    const pos=node.root.position;
    if(shot==='story'){
      if(locs.get(id)?.kitKey==='post'){
        return composed(pos.clone().add(V(6.2,3.35,6.7)),pos.clone().add(V(-.48,1.12,-.32)),aspect<.95?45:34);
      }
      if(locs.get(id)?.kitKey==='field'){
        return composed(pos.clone().add(V(7.75,3.55,7.45)),pos.clone().add(V(-.75,1.38,-.65)),aspect<.95?45:36);
      }
      return orbit(pos.clone().add(V(0,node.data?1:1.7,0)),.55,.24,aspect<.95?14:11.5,35);
    }
    return orbit(pos.clone().add(V(0,node.data?1:1.9,0)),currentYaw,.49,Math.max(19,17/aspect),34);
  }
  const pose=plate(selection,.28), target={...pose,aim:pose.aim.clone()};
  const angles=['yaw','pitch','distance','fov','zoom'];
  let cut=null,last=0,manual=false,drift=0;
  const ray=new T.Raycaster(),point=new T.Vector2();
  const events=new AbortController(), listen=(el,name,fn,opts={})=>el.addEventListener(name,fn,{...opts,signal:events.signal});
  function invalidate(){if(!inactive()&&!frame)frame=requestAnimationFrame(draw);}
  function resize(){
    if(inactive())return;const rect=canvas.getBoundingClientRect();width=rect.width;height=rect.height;
    if(!width||!height)return;
    const next=plate(selection,target.yaw);
    if(next&&!manual){
      Object.assign(target,{...next,yaw:pose.yaw+Math.atan2(Math.sin(next.yaw-pose.yaw),Math.cos(next.yaw-pose.yaw))});
      if(!last){Object.assign(pose,{...target,aim:target.aim.clone()});}
    }
    gl.setPixelRatio(Math.min(devicePixelRatio||1,low?1:width<680?1.45:1.65));gl.setSize(Math.round(width),Math.round(height),false);invalidate();
  }
  function draw(now){
    frame=0;if(inactive()||!width||!height)return;
    const dt=Math.min(80,Math.max(16,now-last));last=now;
    const t=cut?clamp((now-cut.start)/cut.duration,0,1):0;
    const moving=pose.aim.distanceTo(target.aim)+angles.reduce((sum,k)=>sum+Math.abs(pose[k]-target[k]),0)>.001;
    const ease=reduced.matches||!moving?1:cut?t*t*(3-2*t):1-Math.exp(-dt/70);
    const start=cut?.from||pose;
    for(const k of angles)pose[k]=lerp(start[k],target[k],ease);
    pose.aim.copy(start.aim).lerp(target.aim,ease);
    if(ease===1)cut=null;
    camera.aspect=width/height;camera.fov=pose.fov;camera.zoom=pose.zoom;camera.updateProjectionMatrix();
    camera.position.set(Math.sin(pose.yaw)*Math.cos(pose.pitch),Math.sin(pose.pitch),Math.cos(pose.yaw)*Math.cos(pose.pitch)).multiplyScalar(pose.distance).add(pose.aim);
    if(moving&&!reduced.matches){drift+=dt*.001;sky.drift(drift);water.drift(drift);}
    camera.lookAt(pose.aim);camera.updateMatrixWorld();gl.render(scene,camera);
    const result=[];for(const [id,{root,anchor}] of places){const p=anchor.clone().project(camera);
      result.push({id,x:(p.x+1)*.5*width,y:(1-p.y)*.5*height,visible:root.visible&&Math.abs(p.x)<=1&&Math.abs(p.y)<=1&&Math.abs(p.z)<=1});}
    if(!inactive())onProject?.(result);if(moving&&ease<1)invalidate();
  }
  function focus(id,{shot=id==null?'overview':'place',eventId=null}={}){
    if(inactive()||!['overview','story','place'].includes(shot))return;
    const next=plate({id,shot,eventId},pose.yaw);if(!next)return;
    if(last&&!reduced.matches)cut={start:performance.now(),duration:shot==='story'?1120:shot==='overview'?980:730,from:{...pose,aim:pose.aim.clone()}};
    Object.assign(selection,{id,shot,eventId});manual=false;
    Object.assign(target,{...next,yaw:pose.yaw+Math.atan2(Math.sin(next.yaw-pose.yaw),Math.cos(next.yaw-pose.yaw))});invalidate();
  }
  function interrupt(){
    manual=true;
    if(cut){Object.assign(target,{...pose,aim:pose.aim.clone()});cut=null;}
  }
  function zoom(factor){if(inactive()||!(factor>0)||!Number.isFinite(factor))return;interrupt();target.zoom=clamp(target.zoom*factor,.68,4.4);invalidate();}
  function turn(dir){const sign=dir==='left'?-1:dir==='right'?1:Math.sign(Number(dir));if(!inactive()&&sign){interrupt();target.yaw+=sign*.32;invalidate();}}
  function weather(mode){if(inactive()||!['sun','mist'].includes(mode))return;const l=LOOK[mode];horizon.setHex(l.sky);scene.fog.color.copy(horizon);scene.fog.near=l.near;scene.fog.far=l.far;sun.color.setHex(l.light);sun.intensity=l.key;fill.intensity=l.fill;sky.tune(horizon,l.dome);water.tune(horizon,l.near,l.far);invalidate();}
  function time(stateId){
    const state=b.timeStates.find(s=>s.id===stateId);if(inactive()||!state||castState===state.id)return;castState=state.id;episode=state.episode;
    for(const [id,{root}] of places)root.visible=locs.get(id).firstEpisode<=episode;
    for(const {root} of cast.values())root.visible=false;
    for(const p of state.placements){const c=cast.get(p.characterId),place=places.get(p.locationId);
      if(!c||!place?.root.visible||c.data.firstEpisode>episode)continue;
      c.root.position.copy(place.root.position).add(V(...p.offset));c.root.visible=true;}
    storyProps.visible=state.eventIds.includes('two-bells')&&!!places.get(bellPlace)?.root.visible;
    if(selection.id&&selection.shot!=='overview'){
      const node=places.get(selection.id)||cast.get(selection.id);
      if(!node?.root.visible)focus(null);
      else if(cast.has(selection.id))focus(selection.id,selection);
    }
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
    else if(!pinched&&(wasGesture||Math.hypot(old.x-old.startX,old.y-old.startY)>4)){wasGesture=true;interrupt();target.yaw-=dx*.007;target.pitch=clamp(target.pitch+dy*.004,.028,1.06);invalidate();}});
  function release(e,allowPick){if(!fingers.has(e.pointerId))return;const p=fingers.get(e.pointerId);fingers.delete(e.pointerId);
    if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);if(!fingers.size)canvas.style.cursor='grab';
    if(allowPick&&!wasGesture&&!inactive()&&Math.hypot(e.clientX-p.startX,e.clientY-p.startY)<=5)pick(e.clientX,e.clientY);}
  listen(canvas,'pointerup',e=>release(e,true));listen(canvas,'pointercancel',e=>release(e,false));listen(canvas,'lostpointercapture',e=>release(e,false));
  listen(canvas,'wheel',e=>{if(!inactive()){e.preventDefault();const unit=e.deltaMode===1?16:e.deltaMode===2?height:1;zoom(Math.exp(-clamp(e.deltaY*unit,-300,300)*.0016));}},{passive:false});
  listen(canvas,'webglcontextlost',e=>{e.preventDefault();if(inactive())return;lost=true;cancelAnimationFrame(frame);frame=0;onLost?.();});
  host.append(canvas);const observer=new ResizeObserver(resize);observer.observe(host);resize();time(b.initialStateId);weather('sun');
  if(globalThis.crypto?.subtle)contractGrove(b,kit).then(build=>{if(inactive())return;const grove=art.batch(scene);build(grove);grove.finish();gl.shadowMap.needsUpdate=true;invalidate();}).catch(()=>{/* Ambient grove still works without a digest provider. */});
  function dispose(){if(disposed)return;disposed=true;cancelAnimationFrame(frame);frame=0;observer.disconnect();events.abort();fingers.clear();
    scene.clear();sky.dispose();water.dispose();clearMeadow();art.dispose();sun.shadow.dispose();gl.dispose();gl.forceContextLoss();canvas.remove();}
  return {focus,turn,zoom,weather,time,dispose};
}
