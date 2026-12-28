import {generateKeyPairSync,sign,createHash,createPrivateKey,createPublicKey} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
if(!process.env.PRINTKIT_PUBLIC || !process.env.PRINTKIT_API?.startsWith('https://')) throw Error('Missing license configuration');
const privateKey=process.env.PRINTKIT_RELEASE_PEM_PATH
  ? createPrivateKey(readFileSync(process.env.PRINTKIT_RELEASE_PEM_PATH))
  : createPrivateKey({type:'pkcs8',format:'der',key:Buffer.from(execFileSync('powershell.exe',
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','release-key.ps1'],
    {windowsHide:true,input:generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'der'}).toString('base64')+'\n'}).toString().trim(),'base64')});
const publicKey=createPublicKey(privateKey);
if(publicKey.asymmetricKeyType!=='ed25519') throw Error('Ed25519 required');
const pin=publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex');
const pinned=readFileSync('release-public.txt','utf8').trim();
if(pin!==pinned)throw Error('Signing key mismatch. Restore the original release key.');
execFileSync(process.execPath,['build-web.mjs'],{stdio:'inherit'});
execFileSync('cargo',['build','--release','--offline','--locked','--quiet'],{stdio:'inherit',env:{...process.env,PRINTKIT_RELEASE_PUBLIC:pin}});
const version=JSON.parse(readFileSync('tauri.conf.json')).version;
const bytes=Buffer.concat([readFileSync('target/release/printkit-desktop.exe'),Buffer.from('PrintKit-Desktop/'+version+'\n')]);
const signed=Buffer.concat([bytes,sign(null,bytes,privateKey)]);
mkdirSync('../release',{recursive:true});
const file='../release/PrintKit-Desktop-V'+version+'.exe';
writeFileSync(file,signed);
execFileSync(file,['--verify-release'],{windowsHide:true});
writeFileSync(file+'.sha256',createHash('sha256').update(signed).digest('hex')+'  PrintKit-Desktop-V'+version+'.exe\n');
console.log('Verified',file, pin);
