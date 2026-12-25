import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {schema} from './store.mjs';
import {meter} from './meter.mjs';
import {catalog,price,checkPlan,contourFeature,imposeFeature,numberingFeature} from '../../resources/js/engine/exportPolicy.mjs';
const expected=JSON.parse(readFileSync(new URL('./v5.fixture.json',import.meta.url)));
assert.equal(expected.length,40);
assert.equal(catalog.length,40);
const db=new PGlite();
for(const sql of schema)await db.query(sql);
const query=async(sql,...args)=>(await db.query(sql,args)).rows;
const [{id}]=await query("INSERT INTO printkit.keys(digest,credits) VALUES ('fixture',650) RETURNING id");
let index=0;
const r={id,modules:[]};
const now=1770000000;
async function verify(feature,cost,allowed){
 const args={feature,device:'test',ref:String(++index).padStart(32,'0')};
 const op=operation=>meter(query,r,{...args,operation},now);
 const before=await op('status');
 assert.equal(before.credits,r.credits);
 const result=await op('reserve');
 assert.equal(!result.error,allowed,r.plan+' '+feature);
 if(!allowed){assert.throws(()=>checkPlan(before,feature));return;}
 assert.equal(checkPlan(before,feature),cost);
 assert.equal(result.credits,before.credits);
 const done=await op('commit');
 assert.equal(done.credits,before.credits-(r.plan==='credit'?cost:0));
 assert.equal((await op('commit')).credits,done.credits);
 if(r.plan==='trial')assert.equal(done.left,before.left-1);
}
for(const plan of ['credit','free','standard','pro','business','trial','modules']){
 r.plan=plan;r.credits=650;
 await query('UPDATE printkit.keys SET credits=650 WHERE id=$1',id);
 for(const [i,[label,code]] of catalog.entries()){
  const [name,cost,standard]=expected[i];
  assert(label.startsWith(name));
  if(!code){assert.equal(cost,0);continue;}
  assert.equal(price(code),cost,label);
  if(plan==='trial')await query('DELETE FROM printkit.usage WHERE license=$1',id);
  const allowed=cost===0||['credit','pro','business','trial'].includes(plan)||(plan==='standard'&&standard==='Có');
  await verify(code,cost,allowed);
 }
 console.log(plan,'40 policies, remaining',r.credits);
}
assert.equal(contourFeature({original:true}),'basic');
assert.equal(numberingFeature(1),'basic');
assert.equal(imposeFeature({sticker:true,duplex:false}),'basic');
assert.equal(price(imposeFeature({role:'package',vector:true,optimized:false})),3);
assert.equal(price(imposeFeature({sources:['contour','vdp'],mixed:true})),3);
assert.equal(price(imposeFeature({sticker:true,role:'svg'})),3);
assert.throws(()=>price('bad'));
await db.close();

const editor=readFileSync(new URL('../../resources/js/components/PdfEditor.jsx',import.meta.url),'utf8');
const sample=editor.slice(editor.indexOf('const handleDownloadSamplePdf'),editor.indexOf('const handleChooseStickerLayout'));
assert.match(sample,/return saveFile\(pdf.name, pdf.bytes, feature\)/);
assert.match(editor,/await saveAnchor\(a,exportFeature\('svg'\)\)/);
assert.match(editor,/if\(desktop\)return saveFile\(lnk.fileName.*\.catch/);
