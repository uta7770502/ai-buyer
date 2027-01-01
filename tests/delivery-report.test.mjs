import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const report=Function(html.slice(html.indexOf('function yen('),html.indexOf('const report='))+html.slice(html.indexOf('function deliveryReportText'),html.indexOf('function buildFactoryInquiry'))+';return deliveryReportText')();
const vid='2608251152131634500';
const row={freightReferenceZip:'1000001',cjFreightVerified:true,cjFreightJpy:998,shippingDifferenceJpy:3,cjShippingOption:{method:'CJPacket Ordinary',transitEstimate:'4-5'},supplierQuoteVerified:true,assumptionsReady:true,finalProfitJpy:987,finalMarginPercent:26,cjStockVerified:true,cjStockQuantity:0,factoryStockQuantity:7059,adminKey:'secret',title:'private'};
const render=x=>report([vid,'1234567890'],new Map([[vid,{row:x,checkedAt:'2026-12-14T01:00:00Z'}]]),11,1);
test('reports exact SKU, quote, holdings and failed rows without credentials',()=>{
 const s=render(row);
 for(const part of [vid,'今回2件','正式SKU保留1件','CJPacket Ordinary 4-5','¥998 差額¥3','¥987・26%','0／7059','1234567890｜取得失敗'])assert.ok(s.includes(part),part);
 assert.doesNotMatch(s,/private|secret/);
});
test('never labels another destination or unverified freight as Tokyo cost',()=>{
 for(const patch of [{freightReferenceZip:null},{cjFreightVerified:false},{cjFreightJpy:null}]){
  const s=render({...row,...patch});
  assert.match(s,/送料未確認/);
  assert.doesNotMatch(s,/CJPacket|¥998|26%/);
 }
 assert.doesNotMatch(render({...row,cjShippingOption:{method:'x\nsecret',transitEstimate:'secret'}}),/secret/);
});
