import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1360,height:900}});
 page.setDefaultTimeout(3500);
 page.on('pageerror',e=>console.error(e.message));
 const rows=['credit','trial','standard','business'].map((plan,i)=>({id:i+1,suffix:'ab1234',plan,name:['Demo Credit','Demo Trial','Demo Standard','Demo Business'][i],expiry:Date.now()/1000+30*86400,used:1,seats:i===3?3:1,credits:i?0:120}));
 let post;
 await page.route('http://localhost/**',route=>{
 const p=new URL(route.request().url()).pathname;
 if(p==='/api/license'){
  const d=route.request().postDataJSON();
  if(d.action!=='list')post=d;
  if(d.action==='reset'&&d.rotate)return route.fulfill({json:{id:d.id,key:'TEST-ONLY-NEW'}});
  return route.fulfill({json:{rows,events:[]}});
 }
 return route.fulfill({body:readFileSync('public'+(p==='/'?'/index.html':p)),contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'application/javascript':'text/html'});
 });
 await page.goto('http://localhost/');
 await page.fill('#login input','test');
 await page.click('#login button');
 await page.evaluate(()=>{let text='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{text=v},readText:async()=>text}})});
 await page.click('[data-copy="PK-0002"] svg');
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'PK-0002');
 await page.locator('[data-copy="ab1234"]').first().click();
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'ab1234');
 await page.screenshot({path:'../../release/Admin-Key.png'});
 await page.click('[data-reissue="2"]');
 await page.waitForSelector('#secret');
 assert.deepEqual(post,{action:'reset',id:2,rotate:true});
 await page.click('#copy');
 await page.getByText('Đã sao chép',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'TEST-ONLY-NEW');
 await page.click('#cancel');
 await page.waitForSelector('#secret',{state:'detached'});
 console.log('PASS row copy, direct reissue and one-time key');
 await page.click('#new');
 assert.equal(await page.inputValue('[name=days]'),'7');
 await page.fill('[name=name]','Demo');
 await page.click('#save');
 await page.waitForSelector('dialog',{state:'hidden'});
 assert.equal(post.plan,'trial');
 await page.click('[data-id="1"]');
 await page.click('[data-act=topup]');
 await page.selectOption('[name=amount]','120');
 await page.screenshot({path:'../../release/Admin-V5.png'});
 await page.click('#save');
 await page.waitForSelector('dialog',{state:'hidden'});
 assert.equal(post.amount,120);
 console.log('PASS Admin UI trial and topup');
 const app=await browser.newPage();
 app.on('pageerror',err=>console.log(err.message));
 await app.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:async()=>({plan:'trial',left:5})}});
 await app.route('http://localhost/**',route=>{
 const p=new URL(route.request().url()).pathname;
 try{return route.fulfill({path:'../../src-tauri/web'+p})}catch{return route.abort()}
 });
 await app.goto('http://localhost/app.html');
 await app.waitForSelector('#printkit-license-status',{timeout:5500});
 await app.waitForTimeout(800);
 console.log((await app.innerText('body')).slice(0,120));
 await app.screenshot({path:'../../release/App-V5.png'});
}finally{await browser.close()}
