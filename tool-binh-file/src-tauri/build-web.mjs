import {writeFileSync} from 'node:fs';
import {build} from 'vite';
import base from '../vite.vercel.config.js';
import {cpSync,renameSync,appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const outDir='src-tauri/web';
await build({...base, define:{...base.define,__PRINTKIT_NATIVE__:"true"}, configFile:false, publicDir:false, logLevel:'warn', build:{...base.build,outDir},plugins:[
  ...base.plugins,{
    name:'printkit-desktop-assets', enforce:'pre',
    transformIndexHtml:{order:'pre',handler:html=>html.replace(/<link\b[^>]*https:\/\/fonts\.[^>]*>/g,'')},
    transform(code,id){
      if(!id.includes('/resources/js/')) return;
      if(id.endsWith('/app.jsx'))return code.replace('if (import.meta.env.PROD &&','if (false &&');
      return code.replace(/window\.location\??\.hostname === 'localhost'/g,'true');
    }
  }
]});
for (const asset of ['fonts','printkit_icon.png','printkit_logo.png','pdf.worker.mjs','icon-192.png','icon-512.png','favicon.ico'])
  cpSync('public/'+asset,outDir+'/'+asset,{recursive:true});
for (const asset of ['cmaps','standard_fonts','wasm'])
  cpSync('node_modules/pdfjs-dist/'+asset,outDir+'/'+asset,{recursive:true});

writeFileSync(outDir+'/compute.bin','PK53');
renameSync(outDir+'/index.html',outDir+'/app.html');
cpSync('src-tauri/activate.html',outDir+'/index.html');
appendFileSync(outDir+'/app.html',`<script>
const invokeLicense=key=>window.__TAURI_INTERNALS__.invoke('activate',{key});
let renewalTimer, pendingRenewal, recovery;
function renew(key=''){
  if(!pendingRenewal) pendingRenewal=syncLicense(key).finally(()=>{pendingRenewal=null});
  return pendingRenewal;
}
async function syncLicense(key){
  clearTimeout(renewalTimer);
  try {
    const {until,account,now}=await invokeLicense(key);
    recovery?.close(); recovery=null;
    window.lastPrintKitAccount=account;
    window.dispatchEvent(new CustomEvent('printkit-license',{detail:account}));
    renewalTimer=setTimeout(renew,Math.max(1000,Math.min(account?.offlineDays===0?120000:300000,(until-now)*1000)));
    return account;
  } catch(error) {
    if(recovery){recovery.querySelector('p').textContent=String(error);return}
    const dialog=recovery=document.createElement('dialog');
    dialog.onclose=()=>dialog.remove();
    dialog.style='border:0;border-radius:16px;padding:32px;max-width:420px';
    dialog.innerHTML='<form><h2>Kích hoạt lại PrintKit</h2><p></p><input type="password" placeholder="PKT-…" aria-label="Key bản quyền"><button>Thử lại</button></form>';
    const note=dialog.querySelector('p');
    note.textContent=String(error);
    dialog.oncancel=e=>e.preventDefault();
    dialog.querySelector('form').onsubmit=async e=>{
      e.preventDefault();
      await renew(dialog.querySelector('input').value.trim());
    };
    document.body.append(dialog);dialog.showModal();
  }
}
window.syncPrintKitLicense=renew;
window.addEventListener('online',()=>renew());
window.addEventListener('load',()=>renew(),{once:true});
</script>`);