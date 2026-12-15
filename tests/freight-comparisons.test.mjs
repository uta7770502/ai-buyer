import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compareFreightOptions as compare} from '../lib/routes/preview-profit-audit.js';
const input={rate:162,sale:2500,costJpy:647,ads:180,reserve:90,feeRate:3.55,fixedFee:0,platformFee:0};
test('a higher-priced lane cannot inherit the cheap lane profit classification',()=>{
 const rows=compare([{logisticName:'Cheap',logisticPrice:5.20},{logisticName:'Ordinary',logisticPrice:8.17}],input);
 assert.equal(rows[0].tier,'standard');
 assert.equal(rows[1].tier,'excluded');
 assert.equal(rows[1].minimumSale25Jpy,3138);
 assert.equal(rows[1].trackingVerified,false);
});
test('lane details show separate decisions and render supplier text without HTML',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 const source=html.slice(html.indexOf('function appendFreightComparisons'),html.indexOf('function chinaStockReview'));
 const element=()=>({children:[],appendChild(child){this.children.push(child)}});
 const render=Function('document','yen',source+';return appendFreightComparisons')({createElement:element},n=>'¥'+n);
 const cell=element();render(cell,{});assert.equal(cell.children.length,0);
 const rows=compare([{logisticName:'Cheap',logisticPrice:5.20},{logisticName:'Ordinary',logisticPrice:8.17}],input);
 rows[0].method='<b>Supplier name</b>';
 render(cell,{freightComparisons:rows});
 const [details]=cell.children;
 assert.match(details.children[0].textContent,/2便/);
 assert.match(details.children[2].textContent,/<b>Supplier name<\/b>.*利益基準内/);
 assert.equal(details.children[2].innerHTML,undefined);
 assert.match(details.children[3].textContent,/Ordinary.*¥3138.*15%未満・見送り/);
});
test('unverified costs, currency conflicts and ambiguous lane prices are excluded',()=>{
 const options=[{logisticName:'A',logisticPrice:5},{logisticName:'A',logisticPrice:7},{logisticName:'B',logisticPrice:4,currency:'EUR'}];
 assert.deepEqual(compare(options,input),[]);
 for(const patch of [{ads:null},{feeRate:NaN},{sale:0},{rate:-1}])assert.deepEqual(compare([{logisticName:'A',logisticPrice:5}],{...input,...patch}),[]);
});
