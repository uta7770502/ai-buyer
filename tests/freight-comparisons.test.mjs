import test from 'node:test';
import assert from 'node:assert/strict';
import {compareFreightOptions as compare} from '../lib/routes/preview-profit-audit.js';
const input={rate:162,sale:2500,costJpy:647,ads:180,reserve:90,feeRate:3.55,fixedFee:0,platformFee:0};
test('a higher-priced lane cannot inherit the cheap lane profit classification',()=>{
 const rows=compare([{logisticName:'Cheap',logisticPrice:5.20},{logisticName:'Ordinary',logisticPrice:8.17}],input);
 assert.equal(rows[0].tier,'standard');
 assert.equal(rows[1].tier,'excluded');
 assert.equal(rows[1].minimumSale25Jpy,3138);
 assert.equal(rows[1].trackingVerified,false);
});
test('unverified costs, currency conflicts and ambiguous lane prices are excluded',()=>{
 const options=[{logisticName:'A',logisticPrice:5},{logisticName:'A',logisticPrice:7},{logisticName:'B',logisticPrice:4,currency:'EUR'}];
 assert.deepEqual(compare(options,input),[]);
 for(const patch of [{ads:null},{feeRate:NaN},{sale:0},{rate:-1}])assert.deepEqual(compare([{logisticName:'A',logisticPrice:5}],{...input,...patch}),[]);
});
