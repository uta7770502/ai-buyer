import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeStockAudit} from '../lib/stock-audit-summary.js';

test('empty audit cannot report verified inventory',()=>{
  assert.deepEqual(summarizeStockAudit([]),{
    variants:0,partial:false,noAuditableVariants:true,allVerified:false,
    inSync:0,needsSync:0,changed:0,blocked:0,
    factoryReplenishment:0,recommendationEligible:0,cjStockUnknown:0
  });
});

test('blocked audit is partial and never fully verified',()=>{
  const summary=summarizeStockAudit([
    {ok:true,cjStock:4,effectiveShopifyStock:4,changed:false},
    {ok:false,reason:'shopify-stock-unverified'}
  ]);
  assert.equal(summary.partial,true);
  assert.equal(summary.allVerified,false);
  assert.equal(summary.blocked,1);
  assert.equal(summary.inSync,1);
});

test('confirmed changes count as synchronized, not pending',()=>{
  const summary=summarizeStockAudit([
    {ok:true,cjStock:7,effectiveShopifyStock:7,changed:true},
    {ok:true,cjStock:5,effectiveShopifyStock:2,changed:false}
  ]);
  assert.equal(summary.allVerified,true);
  assert.equal(summary.changed,1);
  assert.equal(summary.inSync,1);
  assert.equal(summary.needsSync,1);
});

test('factory replenishment and unknown CJ stock remain distinct',()=>{
 const summary=summarizeStockAudit([
  {ok:true,cjStock:2,effectiveShopifyStock:0,recommendationEligible:true,factoryReplenishmentRequired:true},
  {ok:true,cjStock:5,effectiveShopifyStock:5,recommendationEligible:true,factoryReplenishmentRequired:false},
  {ok:false,reason:'cj-rate-limited'}
 ]);
 assert.equal(summary.factoryReplenishment,1);
 assert.equal(summary.recommendationEligible,2);
 assert.equal(summary.cjStockUnknown,1);
 assert.equal(summary.needsSync,1);
 assert.equal(summary.blocked,1);
});


test('preview stock audit exposes factory quantities without counting them as launch inventory',async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('async function previewCjStockAudit'),source.indexOf('function previewAuditPlan'));
 assert.match(block,/classifyCJAvailability\(valid,5\)/);
 assert.match(block,/factoryStockQuantity:valid.ok\?valid.factoryTotal:null/);
 assert.match(block,/requiresFactoryReplenishment:candidate.requiresFactoryReplenishment/);
 assert.match(block,/factoryLeadTimeVerified:false/);
 assert.match(block,/row.launchEligible=row.ok&&Number.isSafeInteger\(row.totalInventory\)&&row.totalInventory>=5/);
 assert.match(block,/stockCandidateCount:rows.filter/);
});

test('missing or invalid quantities cannot establish inventory agreement',()=>{
  for(const value of [undefined,null,-1,NaN,Infinity,'15',1.5]){
    const summary=summarizeStockAudit([{ok:true,cjStock:value,effectiveShopifyStock:value,changed:true}]);
    assert.equal(summary.allVerified,false);
    assert.equal(summary.inSync,0);
    assert.equal(summary.changed,0);
    assert.equal(summary.blocked,1);
  }
});
test('zero is valid but a missing Shopify quantity blocks verification',()=>{
  assert.equal(summarizeStockAudit([{ok:true,cjStock:0,effectiveShopifyStock:0}]).inSync,1);
  assert.equal(summarizeStockAudit([{ok:true,cjStock:15}]).allVerified,false);
});
