import test from 'node:test';
import assert from 'node:assert/strict';
import {detectBlankPairs, planRanges, stackGrid, templatePage} from '../resources/js/engine/vdpRanges.js';

const ranges = [{page:2,from:'001',to:'304'},{page:3,from:'001',to:'296'}];

test('600 serials use 50 sheets, stack seven changes artwork after four sheets', () => {
  const {rows,offsets} = planRanges(ranges,4);
  assert.equal(rows.length,600);
  assert.deepEqual(offsets,[0,304]);
  const grid = stackGrid(155,75,{width:330,height:480},2);
  assert.deepEqual(grid,{cols:2,rows:6});
  const depth = Math.ceil(rows.length/(grid.cols*grid.rows));
  assert.equal(depth,50);
  assert.deepEqual(rows.slice(6*depth+3,6*depth+5).map(r=>[r[templatePage],r.STT]),[[2,'304'],[3,'001']]);
  assert.equal(rows.at(-1).STT,'296');
});

test('invalid, missing and duplicate serials block the entire output', () => {
  const list = values => ({headers:['STT'],rows:values.map(STT=>({STT}))});
  const request = [{page:0,from:'1',to:'2'}];
  assert.match(planRanges(request,1,list(['001','003'])).error,/thiếu/);
  assert.match(planRanges(request,1,list(['001','1','2'])).error,/trùng/);
  assert.deepEqual(planRanges(request,1,list(['002','001'])).rows.map(r=>r.STT),['001','002']);
  for (const more of [{page:0,from:'2',to:'4'}, {page:1,from:'2',to:'3'}, {page:0,from:'5',to:'4'}]) {
    assert.equal(planRanges([...request,more],1).rows.length,0);
  }
});

test('matching artwork is required and ambiguous pairs are left for review', () => {
  const sample = (art,number) => ({widthMm:155,heightMm:75,ink:new Uint8Array(1000).fill(art,0,300).fill(number,500,600)});
  const pages = [sample(220,230),sample(90,230),sample(220,0),sample(90,0)];
  assert.deepEqual(detectBlankPairs(pages),[[2,0],[3,1]]);
  assert.deepEqual(detectBlankPairs([pages[0],pages[2],pages[2]]),[]);
  assert.deepEqual(detectBlankPairs([sample(0,0),sample(0,230)]),[]);
});
