import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('.',import.meta.url));
mkdirSync(dir+'target',{recursive:true});
execFileSync('rustc',['--edition=2021','--target=wasm32-unknown-unknown','--crate-type=cdylib','-O','-C','panic=abort','-C','strip=symbols','compute/lib.rs','-o','target/compute.wasm'],{cwd:dir,stdio:'inherit'});
export const compute=readFileSync(dir+'target/compute.wasm').toString('base64');
