// Sample the zero-offset artwork, never the expanded bleed or a neighboring sticker.
const linear = Array.from({length:256}, (_,i) => {
  const c=i/255;
  return c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
});
function lab([r,g,b]){
  const [x,y,z]=[linear[r],linear[g],linear[b]];
  const f=t=>t>216/24389?Math.cbrt(t):(841/108)*t+4/29;
  const l=f(.212673*x+.715152*y+.072175*z);
  return [116*l-16,500*(f((.412456*x+.357576*y+.180438*z)/.95047)-l),
    200*(l-f((.019334*x+.119192*y+.950304*z)/1.08883))];
}
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const median=colors=>[0,1,2].map(k=>colors.map(c=>c[k]).sort((a,b)=>a-b)[colors.length>>1]);
const hex=rgb=>'#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));

function describe(canvas,cut,size,original,resample,normals){
  const p=cut.baseLoopsMm?.[0]?.length>=3?cut.baseLoopsMm[0]:cut;
  if(!p?.length||!/^#[0-9a-f]{6}$/i.test(original))return null;
  const ring=resample(p,192);
  const {nx,ny}=normals(ring);
  const sx=canvas.width/size.w,sy=canvas.height/size.h;
  const xs=ring.map(v=>v[0]*sx),ys=ring.map(v=>v[1]*sy);
  const left=Math.max(0,Math.floor(Math.min(...xs))),top=Math.max(0,Math.floor(Math.min(...ys)));
  const w=Math.min(canvas.width,Math.ceil(Math.max(...xs)))-left;
  const h=Math.min(canvas.height,Math.ceil(Math.max(...ys)))-top;
  if(!(w>0&&h>0)||w*h>16000000)return null;
  const data=canvas.getContext('2d',{willReadFrequently:true}).getImageData(left,top,w,h).data;
  function pixel(x,y){
    x=Math.floor(x);y=Math.floor(y);
    if(x<0||y<0||x>=w||y>=h)return null;
    const k=(y*w+x)*4;
    return data[k+3]>=235?[data[k],data[k+1],data[k+2]]:null;
  }
  // Compare thumbnails as well as outline and background so similar dies with
  // different designs don't inherit one another's color.
  const signature=[];
  for(let y=0;y<12;y++)for(let x=0;x<12;x++)
  {
    const sum=[0,0,0];
    let count=0;
    for(let j=0;j<5;j++)for(let i=0;i<5;i++){
      const c=pixel((x+(i+.5)/5)*w/12,(y+(j+.5)/5)*h/12);
      if(!c)continue;
      count++;
      for(let k=0;k<3;k++)sum[k]+=c[k];
    }
    signature.push(count>=10?sum.map(v=>v/count):null);
  }
  const base=rgb(original),edge=lab(base);
  let chosen=base;
  if(Math.min(w/sx,h/sy)>5&&Math.hypot(edge[1],edge[2])>24){
    const inner=[];
    let separators=0;
    for(let i=0;i<ring.length;i++){
      const sample=d=>pixel(xs[i]-left+nx[i]*sx*d,ys[i]-top+ny[i]*sy*d);
      const bands=[.22,.36,.5,.59].map(sample).filter(Boolean);
      if(bands.some(c=>Math.min(...c)>95&&Math.max(...c)>223&&lab(c)[0]>edge[0]+6))separators++;
      const deep=[1.05,1.3,1.55,1.85].map(sample).filter(Boolean);
      if(deep.length>=3)inner.push(median(deep));
    }
    // Require a light separator and a widespread, stable same-hue interior.
    // A simple colored rim, white paper or black ink keeps the legacy choice.
    if(separators>ring.length*.38&&inner.length>ring.length*.7){
      const center=lab(median(inner));
      const family=inner.filter(c=>distance(lab(c),center)<10);
      const dot=edge[1]*center[1]+edge[2]*center[2];
      const agreement=dot/(Math.hypot(edge[1],edge[2])*Math.hypot(center[1],center[2]));
      if(family.length>ring.length*.54&&agreement>.78&&Math.hypot(center[1],center[2])>16&&center[0]>edge[0]+4)
        chosen=median(family);
    }
  }
  return {w,h,signature,chosen,color:lab(chosen)};
}
function same(a,b){
  if(!a||!b||Math.abs(a.w/b.w-1)>.06||Math.abs(a.h/b.h-1)>.06||distance(a.color,b.color)>5)return false;
  let error=0,used=0;
  for(let i=0;i<a.signature.length;i++){
    const p=a.signature[i],q=b.signature[i];
    if(!p&&!q)continue;
    used++;
    error+=p&&q?distance(p,q):180;
  }
  return used>=25&&error/used<27;
}
export function smartPalette(canvas,contours,size,legacy,resample,normals){
  const groups=[],result=[];
  contours.forEach((cut,i)=>{
    const original=legacy(cut);
    result[i]=original;
    if(!cut||cut.invalid||cut.length<3)return;
    const item=describe(canvas,cut,size,original,resample,normals);
    if(!item)return;
    let group=groups.find(g=>same(g[0],item));
    if(!group){group=[];groups.push(group)}
    group.push({...item,i});
  });
  for(const group of groups){
    const color=hex(median(group.map(item=>item.chosen)));
    for(const item of group)result[item.i]=color;
  }
  return result;
}
