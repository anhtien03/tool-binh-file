import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {flattenContourToPointsMm} from '../resources/js/engine/clipper2GeometryEngine.js';
import {optimizeStickerCutLayerWithStats} from '../resources/js/engine/stickerCutToolpath.js';
import {packMultiShapeTrueNest} from '../resources/js/engine/multiShapeTrueNestPacker.js';
import {useRust} from '../resources/js/engine/rustCompute.js';
function measure(label,fn,select){
  fn();
  const times=[];
  let value;
  for(let i=0;i<5;i++){
    const start=performance.now();
    value=fn();
    times.push(performance.now()-start);
  }
  const digest=createHash('sha256').update(JSON.stringify(select(value))).digest('hex');
  console.log('BENCH',useRust?'Rust':'JS',label,times.sort((a,b)=>a-b)[2].toFixed(2),digest);
  return value;
}
export function benchmark(placements,cutPaths){
  assert.equal(placements.length,160);
  const paths=cutPaths.map((p,id)=>({id,commands:p.beziersMm||p.commands||p,closed:true,requires:[]}));
  const polys=measure('vector',()=>paths.map(p=>flattenContourToPointsMm({beziersMm:p.commands},0.01)),v=>v);
  const route=measure('route',()=>optimizeStickerCutLayerWithStats(paths,[0,0],{timeBudgetMs:3000}),r=>r.paths);
  assert.equal(new Set(route.paths.map(p=>p.id)).size,160);
  console.log('BENCH rapid',route.travelMm,route.travelSeconds);
  const items=Array.from(new Set(placements.map(p=>p.jobId)),jobId=>{
    const pts=polys[placements.findIndex(p=>p.jobId===jobId)];
    const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]),x=Math.min(...xs),y=Math.min(...ys);
    return {jobId,quantity:1,bleedOutsetMm:2,targetSizeMm:{w:Math.max(...xs)-x,h:Math.max(...ys)-y},contourMm:pts.map(([a,b])=>[a-x,b-y])};
  });
  const nest=measure('nest',()=>packMultiShapeTrueNest({items,sheetWidthMm:330,sheetHeightMm:390,
    marginsMm:{top:10,left:10,right:10,bottom:10},cutGapMm:4.2,allowBleedOverlap:false,
    bleedClearanceMm:0.2,autoFillSheet:false,fillSpareSlots:false,targetSetCount:8,maxEvolutionRounds:1}),r=>r.sheets);
  console.log('BENCH sheets',nest.sheets.map(s=>s.placements.length));
  assert.equal(nest.sheets.flatMap(s=>s.placements).length,160);
}
