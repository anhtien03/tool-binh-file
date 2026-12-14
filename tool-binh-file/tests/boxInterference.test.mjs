import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4 } from 'three';
import { checkFlaps, paperPrisms } from '../resources/js/engine/boxInterference.js';

function panel(x,y,z,angle=0,polygon=[[0,0],[20,0],[20,10],[0,10]]) {
  return {mesh:{matrixWorld:new Matrix4().makeRotationX(angle).setPosition(x,y,z)},prisms:paperPrisms(polygon,.4)};
}
const scan=(a,b)=>checkFlaps(new Map([['top-lid',a],['dust-top-right',b]]));
test('paper thickness, clearance and edge contacts',()=>{
  assert.equal(scan(panel(0,0,0),panel(2,.4,0)).length,0);
  assert.equal(scan(panel(0,0,0),panel(20,0,0)).length,0);
  assert.equal(scan(panel(0,0,0),panel(2,.38,0)).length,0);
  assert.equal(scan(panel(0,0,0),panel(2,.25,0)).length,1);
});
test('a flap passes through the lid at a right angle but excludes shared hinges',()=>{
  const crossing=panel(0,5,4,Math.PI/2);
  assert.deepEqual(scan(panel(0,0,0),crossing),[['top-lid','dust-top-right']]);
  crossing.parent='top-lid';
  assert.deepEqual(scan(panel(0,0,0),crossing),[]);
});
test('bounding boxes alone cannot detect a notch',()=>{
  const notched = panel(0,0,0,0,[[0,0],[20,0],[20,4],[4,4],[4,10],[0,10]]);
  assert.deepEqual(scan(notched,panel(6,0,5)),[]);
  assert.equal(scan(notched,panel(6,0,3)).length,1);
});
