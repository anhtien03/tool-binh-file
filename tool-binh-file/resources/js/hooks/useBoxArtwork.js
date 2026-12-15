import { useEffect, useState } from 'react';

async function decode(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

// Work in net millimetres so the flat proof, folded mesh and single PDF share the placement.
export async function composeArtwork(base, layers, panels, bounds, longEdge) {
  const scale = longEdge / Math.max(bounds.width,bounds.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bounds.width*scale);
  canvas.height = Math.round(bounds.height*scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width/bounds.width,canvas.height/bounds.height);
  if (base) ctx.drawImage(await decode(base),0,0,bounds.width,bounds.height);
  for (const panel of panels) {
    const layer = layers[panel.id];
    if (!layer?.url) continue;
    const image = await decode(layer.url);
    const {w,h,cx,cy,polygon} = panel;
    const quarter = (layer.turn||0)%180!==0;
    const ratio = (layer.fit==='cover'?Math.max:Math.min)(
      (quarter?h:w)/image.width,(quarter?w:h)/image.height)*(layer.scale??100)/100;
    ctx.save();
    ctx.beginPath();
    for (const [x,y] of polygon) ctx.lineTo(x,y);
    ctx.closePath();
    ctx.clip();
    ctx.translate(cx+w*(layer.x||0)/100,cy+h*(layer.y||0)/100);
    ctx.rotate((layer.turn||0)*Math.PI/180);
    ctx.scale(ratio,ratio);
    ctx.drawImage(image,-image.width/2,-image.height/2);
    ctx.restore();
  }
  return canvas;
}

export function useBoxArtwork(base,layers,panels,bounds) {
  const hasLayers = Object.values(layers).some(layer=>layer.url);
  const [result,setResult] = useState(null);
  useEffect(()=>{
    if (!hasLayers) {setResult(null);return;}
    let active=true;
    const timer=setTimeout(async()=>{
      try {
        const canvas=await composeArtwork(base,layers,panels,bounds,2048);
        if (active) setResult({base,layers,panels,url:canvas.toDataURL('image/png')});
      } catch {
        if (active) setResult({base,layers,panels,error:'Không đọc được ảnh riêng. Hãy đổi ảnh hoặc gỡ ảnh.'});
      }
    },110);
    return ()=>{active=false;clearTimeout(timer);};
  },[base,layers,panels,bounds,hasLayers]);
  if (!hasLayers) return {url:base};
  const busy = result?.layers!==layers || result?.panels!==panels || result?.base!==base;
  return {url:result?.url || base,busy,error:busy?null:result?.error};
}
