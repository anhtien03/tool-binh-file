import test from 'node:test';
import assert from 'node:assert/strict';
import {licenseSummary} from '../resources/js/engine/licenseSummary.js';

test('key thresholds and independent offline warning',()=>{
 const now=1800000000;
 const summary=(days,online=true,offlineDays=7)=>licenseSummary({
   expiry:now+days*86400,offlineUntil:now+86400,verifiedAt:now,online,offlineDays
 },now);
 assert.equal(summary(8).warning,'');
 for(const [days,label] of [[7,'7 ngày'],[3,'3 ngày'],[1,'24 giờ'],[0,'đã hết hạn']])
   assert.ok(summary(days).warning.includes(label));
 assert.match(summary(8,false).warning,/Offline/);
 assert.equal(summary(8,true,0).offline,'Yêu cầu Internet');
 assert.equal(summary(8,false,0).warning,'');
});
