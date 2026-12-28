import {generateKeyPairSync,sign,createHash,createPrivateKey,createPublicKey} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
if(!process.env.PRINTKIT_PUBLIC || !process.env.PRINTKIT_API?.startsWith('https://')) throw Error('Missing license configuration');
const privateKey=process.env.PRINTKIT_RELEASE_PEM_PATH
  ? createPrivateKey(readFileSync(process.env.PRINTKIT_RELEASE_PEM_PATH))
  : generateKeyPairSync('ed25519').privateKey;
const publicKey=createPublicKey(privateKey);
if(publicKey.asymmetricKeyType!=='ed25519') throw Error('Ed25519 required');
const pin=publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex');
execFileSync(process.execPath,['build-web.mjs'],{stdio:'inherit'});
execFileSync('cargo',['build','--release','--offline','--locked','--quiet'],{stdio:'inherit',env:{...process.env,PRINTKIT_RELEASE_PUBLIC:pin}});
const bytes=readFileSync('target/release/printkit-desktop.exe');
const signed=Buffer.concat([bytes,sign(null,bytes,privateKey)]);
mkdirSync('../release',{recursive:true});
const file='../release/PrintKit-Desktop-V5.5.1.exe';
writeFileSync(file,signed);
execFileSync(file,['--verify-release'],{windowsHide:true});
writeFileSync(file+'.sha256',createHash('sha256').update(signed).digest('hex')+'  PrintKit-Desktop-V5.5.1.exe\n');
console.log('Verified',file, pin);
