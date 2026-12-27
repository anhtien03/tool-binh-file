import {readFileSync} from 'node:fs';
globalThis.__PRINTKIT_COMPUTE__=readFileSync(new URL('../src-tauri/target/compute.wasm',import.meta.url)).toString('base64');
