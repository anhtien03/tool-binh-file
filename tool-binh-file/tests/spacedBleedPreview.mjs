import {createCanvas} from '@napi-rs/canvas';
import {crc32} from 'node:zlib';
import {writeFileSync} from 'node:fs';
import {buildTransparentBleedExportCanvas} from '../resources/js/engine/contourBleedFill.js';
import assert from 'node:assert/strict';

function png300(canvas){
  const png=canvas.toBuffer('image/png');
  const phys=Buffer.alloc(21);
  phys.writeUInt32BE(9);
  phys.write('pHYs',4);
  phys.writeUInt32BE(11811,8);
  phys.writeUInt32BE(11811,12);
  phys[16]=1;
  phys.writeUInt32BE(crc32(phys.subarray(4,17)),17);
  assert.equal(png.indexOf('pHYs'),-1);
  return Buffer.concat([png.subarray(0,33),phys,png.subarray(33)]);
}

// Render each contour alone to avoid Voronoi clipping when adjacent source
// stickers are closer than twice the requested bleed. Keep 1:1 pixel scale.
export function spacedPreview(src,size,contours,colors,path){
  const widths=contours.length===20?[5,5,5,5]:[2,3,2];
  const rows=[];
  const gap=24;
  let i=0;
  for(const count of widths){
    const row={w:gap,h:0,tiles:[]};
    for(let j=0;j<count;j++,i++){
      const cut=contours[i],bleed=contours.bleedContoursMm[i];
      assert.ok(bleed?.length&&!bleed.invalid);
      const one=[cut];
      one.bleedContoursMm=[bleed];
      const out=buildTransparentBleedExportCanvas(src,src,size,one,{
        mode:'per_sticker',bleedOffsetMm:2,perStickerColors:{[cut.compIdx??0]:colors[i]}
      });
      const xs=bleed.map(p=>p[0]*src.width/size.w+(out.width-src.width)/2);
      const ys=bleed.map(p=>p[1]*src.height/size.h+(out.height-src.height)/2);
      const x=Math.floor(Math.min(...xs))-2,y=Math.floor(Math.min(...ys))-2;
      const w=Math.ceil(Math.max(...xs))-x+2,h=Math.ceil(Math.max(...ys))-y+2;
      const tile=createCanvas(w,h);
      tile.getContext('2d').drawImage(out,-x,-y);
      row.tiles.push(tile);
      row.w+=w+gap;row.h=Math.max(row.h,h);
    }
    rows.push(row);
  }
  const sheet=createCanvas(Math.max(...rows.map(r=>r.w)),rows.reduce((v,r)=>v+r.h+gap,gap));
  let y=gap;
  for(const row of rows){
    let x=gap+Math.round((sheet.width-row.w)/2);
    for(const tile of row.tiles){
      sheet.getContext('2d').drawImage(tile,x,y+Math.round((row.h-tile.height)/2));
      x+=tile.width+gap;
    }
    y+=row.h+gap;
  }
  writeFileSync(path,png300(sheet));
}