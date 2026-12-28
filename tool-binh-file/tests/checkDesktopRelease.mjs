import {readFileSync,writeFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verify,createPublicKey,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const exe=fileURLToPath(new URL('../release/PrintKit-Desktop-V5.6.1.exe',import.meta.url));
const bytes=readFileSync(exe);
const pin=readFileSync(new URL('../src-tauri/release-public.txt',import.meta.url),'utf8').trim();
const key=createPublicKey({key:Buffer.from('302a300506032b6570032100'+pin,'hex'),type:'spki',format:'der'});
assert.ok(verify(null,bytes.subarray(0,-64),key,bytes.subarray(-64)));
assert.ok(bytes.subarray(-100,-64).toString().endsWith('PrintKit-Desktop/5.6.1\n'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),readFileSync(exe+'.sha256','utf8').split(' ')[0]);
function check(path,flag,expected){
 const result=spawnSync(path,[flag],{windowsHide:true,timeout:30000});
 assert.ifError(result.error);
 assert.equal(result.status,expected);
 console.log(flag,result.status);
}
check(exe,'--verify-release',0);
check(exe,'--test-native-bridge',0);
const dir=mkdtempSync(join(tmpdir(),'printkit-verify-'));
const test=join(dir,'modified.exe');
try{
 // Change only the unused DOS stub message. The PE code and signature stay intact.
 const offset=bytes.indexOf('This program cannot be run in DOS mode');
 assert.ok(offset>0&&offset<512);
 bytes[offset]^=1;
 writeFileSync(test,bytes,{flag:'wx'});
 check(test,'--verify-release',53);
}finally{
 try{unlinkSync(test)}catch(e){if(e.code!=='ENOENT')throw e}
 rmdirSync(dir);
}