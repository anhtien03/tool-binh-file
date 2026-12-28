import {parseSync} from 'vite';

// Only included by the dedicated monitoring build. Never rewrite files on disk.
const tracked = new Set((
  'syncAll parseSingleFile drawSheetToCanvas renderPlacementsList handleSavePrintKitProject handleOpenPrintKitProject '+
  'packPrintKitProject unpackPrintKitProject downloadPrintKitProject parseStoreZip handleDownload handleExportRaster '+
  'handleExportProductionPackage handleExportSopPair runWorkerTask executeFallbackInProcess processWorkerComputeMessage '+
  'packTrueShapeInterlock packHoneycombV1 packMultiShapeTrueNest analyzePdfColorsAndStrokes '+
  'buildStickerSheetPreflight evaluateProductionBleedSafetyH22 buildSheetCutSvgMm buildSheetCutDxfMm '+
  'convertPdfColorAndImages convertRgbaBufferToCmykAndMask getSheetCutSvgPathsWithStats exportSopPrintAndCutPair'
).split(' '));

export function monitor(){
  return {name:'printkit-timing',enforce:'pre',transform(code,id){
    const file=id.replaceAll('\\','/').split('/resources/js/')[1];
    if(!file || !/\.jsx?$/.test(file)) return;
    if(file==='app.jsx')return "import '/tools/phase10/runtime.mjs';\n"+code;
    if(![...tracked].some(k=>code.includes(k)))return;
    const ast=parseSync(file,code);
    if(ast.errors.length)throw Error(file+': '+ast.errors[0].message);
    const edits=[];
    function wrap(n,start,end){
      edits.push([n.start,start],[n.end,end]);
    }
    function visit(n,outer=null,parent=null){
      if(!n?.type)return;
      let owner=outer;
      if(['ArrowFunctionExpression','FunctionDeclaration','FunctionExpression'].includes(n.type)){
        const name=n.id?.name||parent?.id?.name;
        owner=null; // Never guess the parent of a deferred callback.
        if(tracked.has(name)&&n.body.type==='BlockStatement'){
          owner=name;
          const loc=file+':'+(code.slice(0,n.start).split('\n').length);
          const worker=name==='processWorkerComputeMessage'?',data?.__trace':'';
          edits.push([n.body.start+1,'\nconst __span=__pk.begin('+JSON.stringify(name)+','+JSON.stringify(loc)+worker+');try{\n']);
          edits.push([n.body.end-1,'\n}catch(__err){__pk.fail(__span);throw __err}finally{__pk.end(__span)}\n']);
        }
      }
      if(owner && n.type==='CallExpression' && tracked.has(n.callee.name) && !/\bawait\b/.test(code.slice(n.start,n.end))){
        wrap(n,'__pk.link(__span,()=>(', '))');
      }
      if(owner && n.type==='AwaitExpression'){
        const v=n.argument, text=code.slice(v.start,v.end);
        const label=text.match(/^([\w.]+)\s*\(/)?.[1] ||
          (text==='loadingTask.promise'?'PDF.js · load':text.startsWith('new Promise')?
            (text.includes('setTimeout')?'yield · UI':'image.decode'):null);
        if(label&&!tracked.has(label)&&!/\bawait\b/.test(text)&&owner!=='runWorkerTask'){
          const page = owner==='parseSingleFile' && ['pdf.getPage','page.render'].includes(label);
          wrap(v,'__pk.step(__span,'+JSON.stringify(label)+',()=>(', page?'),i)':'))');
          return;
        }
      }
      if(owner==='parseSingleFile'&&n.type==='CallExpression'&&n.callee.property?.name==='toDataURL'){
        wrap(n,'__pk.sync(__span,"Canvas.toDataURL",()=>(', '))');
      }
      for(const child of Object.values(n)){
        if(Array.isArray(child)){for(const c of child)visit(c,owner,n)}
        else if(child&&typeof child==='object')visit(child,owner,n);
      }
    }
    visit(ast.program);
    if(!edits.length)return;
    for(const [at,s] of edits.sort((a,b)=>b[0]-a[0]))code=code.slice(0,at)+s+code.slice(at);
    if(file.endsWith('workerComputeClient.js')){
      code=code.replace('worker.postMessage({ id: reqId, task, payload });',
        'worker.postMessage({ id: reqId, task, payload, __trace: __pk.dispatch(__span) });');
    }
    if(file.endsWith('printkitCompute.worker.js')){
      code=code.replace('processWorkerComputeMessage({ id, task, payload },','processWorkerComputeMessage({ id, task, payload, __trace:event.data.__trace },');
    }
    return "import * as __pk from '/tools/phase10/runtime.mjs';\n"+code;
  }};
}
