import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {decodePngRgba} from './decodeFixturePng.mjs';
import {extractSmoothPngAlphaContours} from '../resources/js/engine/pngAlphaContourEngine.js';
import {resolvePerStickerHex,buildTransparentBleedExportCanvas} from '../resources/js/engine/contourBleedFill.js';
import assert from 'node:assert/strict';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
assert.ok(process.argv.length>2,'Pass at least one PNG path');
for(const path of process.argv.slice(2)){
  const {width,height,data}=decodePngRgba(readFileSync(path));
  const canvas={width,height,getContext:()=>({getImageData(x,y,w,h){
    if(!x&&!y&&w===width&&h===height)return {width,height,data};
    const out=new Uint8ClampedArray(w*h*4);
    for(let i=0;i<h;i++){
      const a=((i+y)*width+x)*4;
      out.set(data.subarray(a,a+w*4),i*w*4);
    }
    return {width:w,height:h,data:out};
  }})};
  const mm=n=>Math.round(n/300*25400)/1000;
  const w=mm(width),h=mm(height);
  const scan=(autoSplitTouching,mergeGapMm,protectMajorStickers)=>extractSmoothPngAlphaContours(canvas,w,h,{
    offsetMm:0,bleedOffsetMm:2,alphaThreshold:116,minAreaMm2:8,mergeGapMm,shapeMode:'auto',detailMode:'standard',
    smoothLevel:1,simplifyMm:0.18,cornerAngleDeg:130,perStickerOverrides:{},clampNeighborBleeds:false,
    autoSplitTouching,protectMajorStickers
  });
  const c=scan(true,0.35,true);
  const colors=c.map((p,i)=>resolvePerStickerHex(canvas,p,i,{w,h},{},'#f2ead3',c));
  if(process.env.BLEED_OUTPUT){
    const {createCanvas,ImageData}=await import('@napi-rs/canvas');
    const src=createCanvas(width,height);
    src.getContext('2d').putImageData(new ImageData(data,width,height),0,0);
    const map=Object.fromEntries(c.map((p,i)=>[p.compIdx??i,colors[i]]));
    globalThis.document={createElement:()=>createCanvas(1,1)};
    try{
      const out=buildTransparentBleedExportCanvas(src,src,{w,h},c,{mode:'per_sticker',bleedOffsetMm:2,perStickerColors:map});
      writeFileSync(process.env.BLEED_OUTPUT+'-'+c.length+'.png',out.toBuffer('image/png'));
      const {spacedPreview}=await import('./spacedBleedPreview.mjs');
      spacedPreview(src,{w,h},c,colors,process.env.BLEED_OUTPUT+'-spaced-'+c.length+'.png');
    }finally{delete globalThis.document}
  }
  const shapes=paths=>digest(paths.map(p=>p.beziersMm||p));
  console.log(JSON.stringify({count:c.length,cut:shapes(c),bleed:shapes(c.bleedContoursMm),colors}));
  assert.equal(c.bleedContoursMm.length,c.length);
  if(path.includes('708bac26'))assert.equal(c.length,7);
  if(path.includes('76a94615')){
    assert.equal(c.length,20);
    assert.equal(scan(false,2.5,false).length,5);
    assert.equal(scan(false,2.5,true).length,20);
    assert.equal(new Set(colors).size,4);
    for(let i=0;i<20;i+=5)assert.equal(new Set(colors.slice(i,i+5)).size,1);
    assert.equal(colors[0],'#fd8402');
    assert.equal(colors[5],'#fef1dc');
    assert.equal(colors[10],'#fdccf5');
    assert.equal(colors[15],'#fede35');
    assert.equal(resolvePerStickerHex(canvas,c[0],0,{w,h},{[c[0].compIdx??0]:'#112233'},'#ffffff',c),'#112233');
  }
}
