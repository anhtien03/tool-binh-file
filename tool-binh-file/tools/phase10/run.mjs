import {execFile} from 'node:child_process';
import {build} from 'vite';
import {monitor} from './instrument.mjs';
import base from '../../vite.vercel.config.js';
import {PDFDocument, StandardFonts, rgb} from 'pdf-lib';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,readFileSync,writeFileSync,cpSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep,extname} from 'node:path';
process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const out=process.env.PRINTKIT_MONITOR_DIR?resolve(process.env.PRINTKIT_MONITOR_DIR):mkdtempSync(join(tmpdir(),'printkit-monitor-'));
if(!process.argv.includes('--serve')){
  await build({...base,configFile:false,publicDir:false,logLevel:'error',
    plugins:[monitor(),...base.plugins],worker:{plugins:()=>[monitor()]},
    build:{...base.build,outDir:out,emptyOutDir:false}});
  for(const name of ['pdf.worker.mjs','fonts','favicon.ico','printkit_logo.png','printkit_icon.png','manifest.webmanifest','icon-192.png','icon-512.png']){
    if(existsSync('public/'+name))cpSync('public/'+name,join(out,name),{recursive:true});
  }
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.HelveticaBold);
  for(let i=1;i<=4;i++){
    const page=doc.addPage([420,595]);
    page.drawRectangle({x:30,y:70,width:360,height:450,color:rgb(.02,.2,.26)});
    page.drawText('PRINTKIT   /   0'+i,{x:52,y:440,size:29,font,color:rgb(.56,.98,.83)});
    for(let j=0;j<96;j++)page.drawCircle({x:62+j%8*42,y:110+Math.floor(j/8)*26,size:4+(i+j)%8,color:rgb(.1+j%6*.09,.64,.72)});
  }
  writeFileSync(join(out,'sample.pdf'),await doc.save());
  console.log('Profile build:',out);
}
if(!process.argv.includes('--build')){
  const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.pdf':'application/pdf','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.wasm':'application/wasm','.webmanifest':'application/manifest+json'};
  const server=createServer((req,res)=>{
    try{
      if(req.headers.host!=='127.0.0.1:'+server.address().port||req.method!=='GET')throw Error();
      const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      const file=resolve(out,'.'+(path==='/'?'/index.html':path));
      if(!file.startsWith(out+sep)||file.includes(':',3))throw Error();
      const data=path==='/graph.html'?readFileSync('tools/phase10/graph.html'):readFileSync(file);
      res.writeHead(200,{'Content-Type':(mime[extname(file)]||'application/octet-stream'),'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin'});
      res.end(data);
    }catch{res.writeHead(404);res.end()}
  });
  server.listen(Number(process.env.PRINTKIT_MONITOR_PORT||0),'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+server.address().port;
    if(process.argv.includes('--open') && process.platform==='win32'){
      execFile('explorer.exe',[url+'/graph.html'],{windowsHide:true},()=>{});
    }
    console.log('PrintKit:',url,'\nGraph:',url+'/graph.html');
  });
}
