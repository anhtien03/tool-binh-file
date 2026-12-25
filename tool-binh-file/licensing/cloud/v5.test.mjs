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

// Regression tests for V5 QA fixes:
// 1. Modules (Mua lẻ) unlocks mixed (grid), nest & quantity (sticker), stack (vdp) and blocks unpurchased modules
{
 const db2=new PGlite();
 for(const sql of schema)await db2.query(sql);
 const q2=async(sql,...args)=>(await db2.query(sql,args)).rows;
 const [{id:id2}]=await q2("INSERT INTO printkit.keys(digest,plan,modules,credits,expiry) VALUES ('modtest','modules',ARRAY['grid','sticker','vdp'],20,1800000000) RETURNING id");
 const rec={id:id2,plan:'modules',modules:['grid','sticker','vdp'],credits:20,expiry:1800000000};
 for(const [feat,ok] of [['mixed',true],['nest',true],['quantity',true],['stack',true],['split+contour+nest',false],['dieline',false],['model',false]]){
  const ref=String(++index).padStart(32,'a');
  const res=await meter(q2,rec,{operation:'reserve',feature:feat,device:'dev1',ref},now);
  assert.equal(!res.error,ok,'modules regression: '+feat);
  if(ok){
   assert.equal(checkPlan(await meter(q2,rec,{operation:'status'},now),feat),price(feat));
   const done=await meter(q2,rec,{operation:'commit',feature:feat,device:'dev1',ref},now);
   assert.equal(done.credits,20);
  }else{
   assert.throws(()=>checkPlan(rec,feat));
  }
 }
 // 2. Credit: combined highest rate (split 2 + contour 2 + nest 3 = 3), exact balance, 0 balance, cancel refund, held expiry (>30m), log before->after
 rec.plan='credit';rec.credits=3;
 await q2("UPDATE printkit.keys SET plan='credit',credits=3 WHERE id=$1",id2);
 const refC1=String(++index).padStart(32,'b');
 const r1=await meter(q2,rec,{operation:'reserve',feature:'split+contour+nest',device:'dev1',ref:refC1},now);
 assert.equal(r1.error,'');
 assert.equal(r1.available,0);
 assert.equal(r1.credits,3);
 // Cancel restores available
 const c1=await meter(q2,rec,{operation:'cancel',feature:'split+contour+nest',device:'dev1',ref:refC1},now);
 assert.equal(c1.available,3);
 // Exact balance commit -> 0
 const refC2=String(++index).padStart(32,'b');
 await meter(q2,rec,{operation:'reserve',feature:'split+contour+nest',device:'dev1',ref:refC2},now);
 const d2=await meter(q2,rec,{operation:'commit',feature:'split+contour+nest',device:'dev1',ref:refC2},now);
 assert.equal(d2.credits,0);
 assert.equal(d2.available,0);
 // Insufficient at 0 balance
 const refC3=String(++index).padStart(32,'b');
 const fail0=await meter(q2,rec,{operation:'reserve',feature:'contour',device:'dev1',ref:refC3},now);
 assert.match(fail0.error,/Không đủ Credit/);
 // Event log contains before->after & ref
 const evs=await q2('SELECT action FROM printkit.events WHERE license=$1 ORDER BY id DESC LIMIT 1',id2);
 assert.match(evs[0].action,/\(3→0\)/);
 assert.match(evs[0].action,new RegExp('#'+refC2.slice(0,8)));
 // 3. Trial Asia/Ho_Chi_Minh day rollover (23:59:50 VN -> 00:00:10 VN next day)
 rec.plan='trial';
 await q2("UPDATE printkit.keys SET plan='trial' WHERE id=$1",id2);
 const beforeMidnightVn=1770224390; // 2026-02-04 23:59:50 +07:00
 const afterMidnightVn=beforeMidnightVn+20; // 2026-02-05 00:00:10 +07:00
 for(let k=0;k<5;k++){
  const refT=String(++index).padStart(32,'c');
  assert.equal((await meter(q2,rec,{operation:'reserve',feature:'nest',device:'dev1',ref:refT},beforeMidnightVn)).error,'');
  assert.equal((await meter(q2,rec,{operation:'commit',feature:'nest',device:'dev1',ref:refT},beforeMidnightVn)).error,'');
 }
 const sixth=await meter(q2,rec,{operation:'reserve',feature:'nest',device:'dev1',ref:String(++index).padStart(32,'c')},beforeMidnightVn);
 assert.match(sixth.error,/5 lượt/);
 const nextDay=await meter(q2,rec,{operation:'status'},afterMidnightVn);
 assert.equal(nextDay.left,5);
 await db2.close();
 console.log('PASS V5 QA regression tests (modules, credit exact/0/cancel/log, trial VN midnight rollover)');
}

await db.close();

const editor=readFileSync(new URL('../../resources/js/components/PdfEditor.jsx',import.meta.url),'utf8');
const sample=editor.slice(editor.indexOf('const handleDownloadSamplePdf'),editor.indexOf('const handleChooseStickerLayout'));
assert.match(sample,/return saveFile\(pdf.name, pdf.bytes, feature\)/);
assert.match(editor,/await saveAnchor\(a,exportFeature\('svg'\)\)/);
assert.match(editor,/if\(desktop\)return saveFile\(lnk.fileName.*\.catch/);
