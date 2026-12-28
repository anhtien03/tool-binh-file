import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExportFrame } from '../resources/js/engine/exportFrame.js';
import { computeOverlapMetricsMm2 } from '../resources/js/engine/productionBleedSafetyH22.js';
import { runWorkerTask, cancelActiveComputeWorker } from '../resources/js/engine/workerComputeClient.js';

test('Late abort after a worker result does not terminate the next job', async () => {
  let terminated = false;
  const worker = { postMessage({id}) { this.id = id; }, terminate() { terminated = true; } };
  const workerFactory = () => worker;
  const controller = new AbortController();
  try {
    const first = runWorkerTask('test', {}, {workerFactory, signal:controller.signal});
    worker.onmessage({data:{id:worker.id, type:'result', result:1}});
    const second = runWorkerTask('test', {}, {workerFactory});
    controller.abort();
    assert.equal(terminated, false);
    worker.onmessage({data:{id:worker.id, type:'result', result:2}});
    assert.deepEqual(await Promise.all([first, second]), [1,2]);
  } finally { cancelActiveComputeWorker(); }
});

test('Native scan sends the expected header, board and both masks without mutating source data', async () => {
  const frames = [];
  globalThis.__PRINTKIT_NATIVE__ = true;
  globalThis.__PRINTKIT_TEST_NATIVE__ = packet => {
    frames.push(structuredClone(packet, { transfer:[packet.buffer] }));
    return [1,2,3];
  };
  try {
    const {rustScan} = await import('../resources/js/engine/rustCompute.js?frameTest');
    const makeMask = () => ({gw:1, gh:1, padCells:0, byShift:Array.from({length:32}, (_,i)=>({data:Uint32Array.of(1<<i)}))});
    const tpl = {probeCut:makeMask(), probeBleed:makeMask()};
    const board = {occForCut:Uint32Array.of(1,0), occForBleed:Uint32Array.of(0,2)};
    const params = [1,2,0,0,10,1,1,1,1,1,32,0];
    for (let i=0;i<2;i++) {
      const out = [];
      rustScan(board,tpl,params,out);
      assert.deepEqual(out,[{xMm:1,yMm:2,score:3,tpl}]);
    }
    const mask = [1,1,0,...Array.from({length:32},(_,i)=>2**i)];
    assert.deepEqual(frames[0],frames[1]);
    const {buffer} = frames[0];
    assert.deepEqual([...new Uint32Array(buffer,0,2)],[3,12]);
    assert.deepEqual([...new Float64Array(buffer,8,12)],params);
    assert.deepEqual([...new Uint32Array(buffer,104)],[1,0,0,2,...mask,...mask]);
  } finally {
    delete globalThis.__PRINTKIT_NATIVE__;
    delete globalThis.__PRINTKIT_TEST_NATIVE__;
  }
});

test('Concave overlap keeps disjoint scanline spans and winding invariance', () => {
  const u = [[0,0],[6,0],[6,6],[4,6],[4,2],[2,2],[2,6],[0,6]];
  const rect = [[1,3],[5,3],[5,5],[1,5]];
  const bounds = {minX:0,minY:0,maxX:6,maxY:6};
  const region = {minX:1,minY:3,maxX:5,maxY:5};
  for (const p of [u, u.slice().reverse()]) {
    assert.deepEqual(computeOverlapMetricsMm2(p,bounds,rect,region,48),{areaMm2:4,region});
  }
});

test('Export frame matches Blob encoding for subviews, binary and Blob inputs', async () => {
  const meta = new TextEncoder().encode(JSON.stringify({name:'Bình tem.pdf'}));
  const data = Uint8Array.of(99,0,1,255,88);
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0,meta.length,true);
  for (const bytes of [data, data.buffer, data.subarray(1,4), new DataView(data.buffer,1,3), new Blob([data])]) {
    const before = await new Blob([header,meta,bytes]).arrayBuffer();
    assert.deepEqual(await buildExportFrame(meta,bytes),before);
  }
});
