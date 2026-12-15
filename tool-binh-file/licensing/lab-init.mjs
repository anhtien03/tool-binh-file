import {generateKeyPairSync,randomBytes,createHash} from 'node:crypto';
import {writeFileSync,readFileSync,mkdirSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const folder='../../storage/printkit-dev/lab/';
if(JSON.parse(readFileSync('.vercel/project.json')).projectName!=='printkit-license-lab')throw Error('Wrong target');
mkdirSync(folder,{recursive:true});
if(!existsSync(folder+'private')){
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 for(const [file,data] of Object.entries({'admin.txt':randomBytes(32).toString('hex'),public:Buffer.from(publicKey.export({format:'jwk'}).x,'base64url').toString('hex'),private:privateKey.export({format:'der',type:'pkcs8'}).toString('base64')}))
 writeFileSync(folder+file,data,{flag:'wx',mode:0o600});
}
const values={ADMIN_HASH:createHash('sha256').update(readFileSync(folder+'admin.txt')).digest('hex'),SIGNING_KEY:readFileSync(folder+'private','utf8')};
for(const [name,input] of Object.entries(values)){
 const result=spawnSync(process.execPath,[process.argv[2],'env','add',name,'production','--sensitive','--scope','anhtien-it','--yes'],{input,stdio:['pipe','ignore','inherit']});
 if(result.status!==0)process.exit(1)
}