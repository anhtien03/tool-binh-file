import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { digitFace, fitSerial, locateSerial } from '../resources/js/engine/vdpAlignment.js';
import { planRanges, summarizeRanges } from '../resources/js/engine/vdpRanges.js';

const blank = new Uint8ClampedArray(400*200*4).fill(255);
function sample(left,top,h) {
  const data = blank.slice();
  for (let y=top;y<top+h;y++) {
    for (const offset of [0,50,100]) {
      for(let x=left+offset;x<left+offset+(offset===100 ? 15 : 40);x++)
        data.fill(0,(y*400+x)*4,(y*400+x)*4+3);
    }
  }
  return data;
}

test('Independent outline samples use the selected font metrics, including non-1000 UPM',()=>{
  const face=digitFace(fs.readFileSync(new URL('../public/fonts/Roboto-Regular.ttf',import.meta.url)));
  const first=locateSerial(blank,sample(120,30,64),400,200,100,50);
  const second=locateSerial(blank,sample(180,80,50),400,200,100,50);
  assert.equal(first.endsInOne,true);
  assert.equal(second.left,45);
  const a=fitSerial(first,face), b=fitSerial(second,face);
  assert.ok(a.fontSizePt>b.fontSizePt && a.xMm<b.xMm);
  for(const [rect,fit] of [[first,a],[second,b]]) {
    const unit=fit.fontSizePt*25.4/72/face.unitsPerEm;
    const zero=face.glyphForCodePoint(48).bbox;
    assert.ok(Math.abs(fit.xMm+zero.minX*unit*fit.stretch-rect.left)<1e-6);
    assert.ok(Math.abs(fit.yMm+(face.ascent-zero.maxY)*unit-rect.top)<1e-6);
  }
  assert.equal(locateSerial(blank,blank,400,200,100,50),null);
});

test('Stack counts use one mixed run and include inserted slip sheets',()=>{
  const plan=planRanges([{page:2,from:'001',to:'304'},{page:3,from:'001',to:'296'}],4);
  const info={pages:Array(4).fill({exactWidth:155,exactHeight:75})};
  const summary=summarizeRanges(plan,info,{width:330,height:480},2,1,50);
  assert.equal(summary.groups.length,1);
  assert.equal(summary.sheets,50);
  assert.equal(summary.total,51);
  assert.equal(summarizeRanges(plan,info,null,2,1,0).total,600);
});
