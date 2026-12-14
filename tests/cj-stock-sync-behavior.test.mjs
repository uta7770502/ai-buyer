import test from 'node:test';
import assert from 'node:assert/strict';
import handler,{verifyStockReadback,verifyStockWritePlan,executeStockWritePlan} from '../lib/routes/cj-shopify-stock-sync.js';
import {verifyStockEvidence} from '../lib/stock-audit-evidence.js';

async function run(t,{review=false,completeReview=false,untagged=false,collision=false,multiCountry=false,failure=false,throws=false,transient=false,mutation='ok',dry=false,duplicateSku=false,duplicateItem=false,empty=false,tracking='enabled',readbackChanged=false,readbackFailure=false,trial=false,trialLock='OK',trialConfirm='ODDLY_TWO_DRAFT_STOCK_TRIAL',trialWrongTarget=false,trialEnv='preview',matched=false,journal='verified',statusOnly=false}={}){
  const env={AI_BUYER_ADMIN_KEY:'test-key',CJ_SHOPIFY_STOCK_SYNC_ENABLED:'true',CJ_ACCESS_TOKEN:'test-cj',SHOPIFY_ALLOWED_SHOP_DOMAIN:trial||review?'jhw0b5-1k.myshopify.com':'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'test-shopify',VERCEL_ENV:trialEnv,KV_REST_API_URL:'https://stock-test.invalid',KV_REST_API_TOKEN:'test-redis',UPSTASH_REDIS_REST_URL:'https://production-not-used.invalid',UPSTASH_REDIS_REST_TOKEN:'not-used',VERCEL_GIT_COMMIT_REF:'safety-gate-20261024',SHOPIFY_TOKEN_ENCRYPTION_KEY:'ab'.repeat(32)};
  for(const [k,v] of Object.entries(env)){const old=process.env[k];process.env[k]=v;t.after(()=>old===undefined?delete process.env[k]:process.env[k]=old);}
  t.mock.method(globalThis,'setTimeout',fn=>{fn();return 0;});
  const events=[];let input;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(String(url).startsWith('https://stock-test.invalid')){
      const cmd=JSON.parse(opts.body);
      assert.equal(cmd[0],'GET');
      assert.equal(cmd[1],'adps:stock-trial:oddly:20261127:two-drafts');
      events.push('journal');
      return reply({result:journal});
    }
    if(String(url).includes('queryByVid')){
      events.push('cj');
      if(throws&&String(url).includes('1421057421656330242'))throw Error('timeout');
      if(events.filter(x=>x==='cj').length===2){
        if(transient)throw Error('timeout');
        if(failure)return reply({result:false});
      }
      if(multiCountry){
        const vid=new URL(url).searchParams.get('vid');
        return reply({result:true,data:[
          {countryCode:'CN',vid,cjInventoryNum:0,factoryInventoryNum:20,totalInventoryNum:20},
          {countryCode:'US',vid,cjInventoryNum:14,factoryInventoryNum:0,totalInventoryNum:14}
        ]});
      }
      return reply({result:true,data:[{cjInventoryNum:5,factoryInventoryNum:0,totalInventoryNum:5}]});
    }
    const body=JSON.parse(opts.body);
    if(body.query.includes('currentAppInstallation'))return reply({data:{currentAppInstallation:{accessScopes:[{handle:'read_inventory'},{handle:'write_inventory'}]}}});
    if(body.query.includes('mutation')){
      events.push('write');input=body.variables.input;
      if(mutation==='timeout')throw Error('timeout');
      return reply({data:{inventorySetQuantities:mutation==='missing'?{}:mutation==='reject'?{userErrors:[{message:'compare failed'}]}:{userErrors:[],inventoryAdjustmentGroup:{createdAt:'2026-10-25'}}}});
    }
    if(trial&&body.query.includes('StockSyncReadback(')){
      events.push('verify-write');
      return reply({data:{nodes:body.variables.ids.map(id=>({id,inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:'gid://shopify/Location/95718932728'},quantities:[{name:'available',quantity:5}]}]}}))}});
    }
    if(body.query.includes('StockSyncPreviewReadback')){
      events.push('readback');
      if(readbackFailure)throw Error('readback unavailable');
      return reply({data:{nodes:body.variables.ids.map((id,i)=>({id,inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:trial?'gid://shopify/Location/95718932728':'gid://shopify/Location/1'},quantities:[{name:'available',quantity:readbackChanged&&i===0?1:matched?5:0}]}]}}))}});
    }
    events.push('read');
    if(trial){
      const entries=[['15441910399224','1416372414316679168','69763196354808'],['15441910431992','2408310600381614000',trialWrongTarget?'999':'69763196387576']];
      return reply({data:{products:{pageInfo:{hasNextPage:false},nodes:entries.map(([product,sku,item])=>({id:'gid://shopify/Product/'+product,title:'Test draft',status:'DRAFT',vendor:'ODDLY',variants:{pageInfo:{hasNextPage:false},nodes:[{id:'v'+item,sku,inventoryPolicy:'DENY',inventoryItem:{id:'gid://shopify/InventoryItem/'+item,tracked:true,inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:'gid://shopify/Location/95718932728'},quantities:[{name:'available',quantity:matched?5:0}]}]}}}]}}))}}});
    }
    if(review){
      assert.match(body.query,/candidate_supplier_sku/);
      const nodes=Array.from({length:completeReview?8:11},(_,i)=>({
        id:'p'+i,title:'Draft '+i,status:'DRAFT',vendor:'ODDLY',tags:untagged?[]:['販売審査中'],
        candidate:{value:'CJTEST'+i},variants:{pageInfo:{hasNextPage:false},nodes:[{
          id:'v'+i,sku:i<8?'142105742165633024'+i:null,price:i<8?'2000':'0',inventoryPolicy:'DENY',
          inventoryItem:{tracked:true,id:'gid://shopify/InventoryItem/'+(collision&&i===10?1:i+1),inventoryLevels:{
            pageInfo:{hasNextPage:false},nodes:[{location:{id:'gid://shopify/Location/1'},quantities:[{name:'available',quantity:0}]}]}}
        }]}
      }));
      return reply({data:{products:{pageInfo:{hasNextPage:false},nodes}}});
    }
    // ADPS's inventory scope can read location IDs without read_locations.
    assert.doesNotMatch(body.query,/location\s*\{[^}]*\bname\b/);
    return reply({data:{products:{pageInfo:{hasNextPage:false},nodes:[{id:'p1',title:'test',status:'DRAFT',vendor:'ODDLY',variants:{pageInfo:{hasNextPage:false},nodes:(empty?[]:[1,2]).map(n=>({id:'v'+n,sku:'142105742165633024'+(duplicateSku?1:n),inventoryPolicy:'DENY',inventoryItem:{...(n===2&&tracking==='missing'?{}:{tracked:n===2&&tracking==='disabled'?false:true}),id:'gid://shopify/InventoryItem/'+(duplicateItem?1:n),inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:'gid://shopify/Location/1'},quantities:[{name:'available',quantity:0}]}]}}}))}}]}}});
  });
  const res={setHeader(){},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
  await handler({method:trial?(statusOnly?'GET':'POST'):dry?'GET':'POST',query:review?(dry?{reviewMode:'1'}:{reviewMode:'1',apply:'true'}):trial?{trial:'approved-two-drafts'}:{apply:'true'},body:trial?{confirm:trialConfirm}:undefined,headers:{authorization:'Bearer test-key'}},res);
  return {res,events,input};
}
test('apply is fail-closed before Shopify or CJ requests, including supplier failure scenarios',async t=>{
 for(const scenario of [{failure:true},{throws:true},{}]){
  const {res,events}=await run(t,scenario);
  assert.equal(res.code,409);
  assert.equal(res.body.ok,false);
  assert.equal(res.body.readOnly,true);
  assert.equal(res.body.mutationPerformed,false);
  assert.equal(res.body.code,'LOCATION_AVAILABLE_QUANTITY_UNVERIFIED');
  assert.deepEqual(events,['read']);
 }
});
for(const mutation of ['timeout','missing','reject'])test('apply never reaches '+mutation+' mutation while inventory write lock is active',async t=>{
 const {res,events}=await run(t,{mutation});
 assert.equal(res.code,409);
 assert.equal(res.body.code,'LOCATION_AVAILABLE_QUANTITY_UNVERIFIED');
 assert.equal(res.body.mutationPerformed,false);
 assert.deepEqual(events,['read']);
});
test('dry-run verifies all rows without writes',async t=>{const {res,events}=await run(t,{dry:true});assert.equal(res.body.ok,true);assert.equal(res.body.needsSync,2);assert.ok(!events.includes('write'));});
test('read-only audit distinguishes Chinese and aggregate stocks from one response',async t=>{
 const {res,events}=await run(t,{dry:true,multiCountry:true});
 assert.deepEqual(res.body.rows.map(r=>[r.chinaWarehouseStock,r.chinaFactoryStock,r.cjStock]),[[0,20,14],[0,20,14]]);
 assert.equal(events.filter(e=>e==='cj').length,2);
 assert.ok(!events.includes('write'));
});
test('partial dry-run is not successful',async t=>{const {res}=await run(t,{dry:true,failure:true});assert.equal(res.body.ok,false);assert.equal(res.body.partial,true);});

for(const dry of [true,false])for(const kind of ['duplicateSku','duplicateItem','empty'])test(`${dry?'dry-run':'apply'} rejects ${kind} before supplier requests`,async t=>{
 const {res,events}=await run(t,{dry,[kind]:true});
 assert.equal(res.code,409);assert.equal(res.body.ok,false);assert.equal(res.body.readOnly,true);
 assert.equal(res.body.code,'DUPLICATE_OR_EMPTY_STOCK_IDENTIFIERS');
 assert.deepEqual(events,['read']);
});

for(const dry of [true,false])for(const tracking of ['disabled','missing'])test(`${dry?'dry-run':'apply'} rejects ${tracking} tracking before supplier requests or writes`,async t=>{
 const {res,events}=await run(t,{dry,tracking});
 assert.equal(res.code,409);assert.equal(res.body.ok,false);assert.equal(res.body.readOnly,true);
 assert.equal(res.body.code,'INVENTORY_TRACKING_REQUIRED');assert.equal(res.body.blockedVariants,1);
 assert.deepEqual(events,['read']);
});

test('complete dry-run issues reusable signed SKU evidence without an inventory write',async t=>{
 const {res,events}=await run(t,{dry:true});
 assert.equal(res.body.readOnly,true);
 assert.equal(res.body.allVerified,true);
 assert.ok(verifyStockEvidence(res.body.stockEvidence,res.body.rows.map(row=>row.vid)));
 assert.equal(verifyStockEvidence(res.body.stockEvidence,[res.body.rows[0].vid]),false);
 assert.ok(!events.includes('write'));
});
test('incomplete dry-run cannot issue stock evidence',async t=>{
 const {res}=await run(t,{dry:true,failure:true});
 assert.equal(res.body.stockEvidence,null);
});

test('read-only CAS preview uses exact location quantities, never factory stock or writes',async t=>{
 const {res,events}=await run(t,{dry:true});
 assert.equal(res.body.syncPlan.ready,true);
 assert.equal(res.body.syncPlan.mutationPerformed,false);
 assert.equal(res.body.syncPlan.writeLocked,true);
 assert.equal(res.body.syncPlan.factoryStockIncluded,false);
 assert.equal(res.body.syncPlan.changeCount,2);
 assert.deepEqual(res.body.syncPlan.quantities,[1,2].map(n=>({inventoryItemId:'gid://shopify/InventoryItem/'+n,locationId:'gid://shopify/Location/1',quantity:5,changeFromQuantity:0})));
 assert.ok(!events.includes('write'));
});
test('partial supplier audit yields no executable CAS preview',async t=>{
 const {res}=await run(t,{dry:true,failure:true});
 assert.equal(res.body.syncPlan.ready,false);
 assert.deepEqual(res.body.syncPlan.quantities,[]);
 assert.equal(res.body.syncPlan.mutationPerformed,false);
});

test('supplier network failure preserves verified rows but blocks CAS and signed evidence',async t=>{
 const {res,events}=await run(t,{dry:true,throws:true});
 assert.equal(res.code,200);
 assert.equal(res.body.ok,false);
 assert.equal(res.body.partial,true);
 assert.equal(res.body.rows.length,2);
 assert.equal(res.body.rows[0].ok,true);
 assert.equal(res.body.rows[1].reason,'cj-network-error');
 assert.equal(res.body.stockEvidence,null);
 assert.equal(res.body.syncPlan.ready,false);
 assert.deepEqual(res.body.syncPlan.quantities,[]);
 assert.ok(!events.includes('write'));
});

test('stock audit needs only the location ID, not the restricted location name',async t=>{
 const {res,events}=await run(t,{dry:true});
 assert.equal(res.body.ok,true);
 assert.equal(res.body.rows[0].location,'gid://shopify/Location/1');
 assert.equal(res.body.syncPlan.ready,true);
 assert.ok(!events.includes('write'));
});

test('transient CJ network error retries only the failed SKU and restores full evidence',async t=>{
 const {res,events}=await run(t,{dry:true,transient:true});
 assert.equal(res.body.ok,true);
 assert.equal(res.body.allVerified,true);
 assert.equal(events.filter(x=>x==='cj').length,3);
 assert.equal(res.body.syncPlan.ready,true);
 assert.ok(verifyStockEvidence(res.body.stockEvidence,res.body.rows.map(row=>row.vid)));
 assert.ok(!events.includes('write'));
});

test('inventory readback accepts only exact location and quantity for every unique target',()=>{
 const target={inventoryItemId:'gid://shopify/InventoryItem/1',locationId:'gid://shopify/Location/1',quantity:5};
 const node={id:target.inventoryItemId,inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:target.locationId},quantities:[{name:'available',quantity:5}]}]}};
 assert.equal(verifyStockReadback([target],[node]),true);
 for(const bad of [[],[null],[{...node,id:'wrong'}],[{...node,inventoryLevels:{...node.inventoryLevels,pageInfo:{hasNextPage:true}}}],[{...node,inventoryLevels:{...node.inventoryLevels,nodes:[{location:{id:target.locationId},quantities:[{name:'available',quantity:4}]}]}}]])assert.equal(verifyStockReadback([target],bad),false);
 assert.equal(verifyStockReadback([target,target],[node,node]),false);
});

test('stock CAS plan rejects duplicate targets, invalid quantities and unchanged rows',()=>{
 const x={inventoryItemId:'gid://shopify/InventoryItem/1',locationId:'gid://shopify/Location/1',quantity:5,changeFromQuantity:0};
 assert.equal(verifyStockWritePlan([x]),true);
 for(const rows of [[],[x,x],[{...x,quantity:-1}],[{...x,quantity:2147483648}],[{...x,quantity:0}],[{...x,changeFromQuantity:null}],[{...x,locationId:'wrong'}],[null]])assert.equal(verifyStockWritePlan(rows),false);
});

for(const scenario of ['ok','reject','timeout','missing','mismatch','readback-timeout','invalid'])test('mock inventory execution: '+scenario,async()=>{
 const x={inventoryItemId:'gid://shopify/InventoryItem/1',locationId:'gid://shopify/Location/1',quantity:5,changeFromQuantity:0};
 const calls=[];
 const result=await executeStockWritePlan(scenario==='invalid'?[]:[x],async(query,variables)=>{
  if(query==='mutation'){
   calls.push('write');assert.deepEqual(variables.input.quantities,[x]);assert.ok(variables.idempotencyKey);
   if(scenario==='timeout')throw Error('timeout');
   return {inventorySetQuantities:scenario==='missing'?{}:scenario==='reject'?{userErrors:[{message:'rejected'}]}:{userErrors:[],inventoryAdjustmentGroup:{createdAt:'2026-11-25'}}};
  }
  calls.push('read');assert.deepEqual(variables.ids,[x.inventoryItemId]);
  if(scenario==='readback-timeout')throw Error('timeout');
  return {nodes:[{id:x.inventoryItemId,inventoryLevels:{pageInfo:{hasNextPage:false},nodes:[{location:{id:x.locationId},quantities:[{name:'available',quantity:scenario==='mismatch'?4:5}]}]}}]};
 },'mutation');
 assert.equal(result.error===null,scenario==='ok');
 assert.equal(result.unknown,['timeout','missing','mismatch','readback-timeout'].includes(scenario));
 assert.deepEqual(calls,scenario==='invalid'?[]:['ok','mismatch','readback-timeout'].includes(scenario)?['write','read']:['write']);
});

// Order preflight rejects malformed carts and stops on throttling before any subsequent SKU.
test('order preflight rejects malformed and oversized carts without supplier calls',async()=>{
 const {verifyOrderStock}=await import('../lib/cj-order-stock-preflight.js');
 let calls=0;const fetcher=async()=>{calls++;throw Error('unexpected');};
 for(const cart of [null,{},[],Array.from({length:101},()=>({vid:'1234567890',quantity:1}))]){
  const result=await verifyOrderStock(cart,{base:'https://example.invalid',fetcher});
  assert.equal(result.ok,false);assert.equal(result.reason,'invalid-order-stock-input');
 }
 assert.equal(calls,0);
});
test('order preflight stops at CJ rate limit without retrying or reading later SKUs',async()=>{
 const {verifyOrderStock}=await import('../lib/cj-order-stock-preflight.js');
 let calls=0;const result=await verifyOrderStock([{vid:'1234567890',quantity:1},{vid:'1234567891',quantity:1}],{base:'https://example.invalid',fetcher:async()=>{calls++;return {ok:false,status:429};}});
 assert.equal(result.ok,false);assert.equal(result.diagnostic,'cj-rate-limited');assert.equal(calls,1);
});

for(const scenario of ['readbackChanged','readbackFailure'])test('stock preview refuses evidence when '+scenario,async t=>{
 const {res,events}=await run(t,{dry:true,[scenario]:true});
 assert.equal(res.body.syncPlan.ready,false);
 assert.equal(res.body.syncPlan.locationReadbackVerified,false);
 assert.equal(res.body.stockEvidence,null);
 assert.deepEqual(res.body.syncPlan.quantities,[]);
 assert.equal(res.body.syncPlan.reason,'shopify-stock-changed-or-readback-unverified');
 assert.deepEqual(events,['read','cj','cj','readback']);
});

test('closed trial rejects even an originally valid write plan without reserving or writing',async t=>{
 const {res,events}=await run(t,{trial:true});
 assert.equal(res.code,409);assert.equal(res.body.code,'TRIAL_CLOSED_STOCK_NOT_MATCHED');assert.equal(res.body.writeLocked,true);assert.equal(res.body.retrySafe,false);assert.equal(res.body.mutationPerformed,false);
 assert.deepEqual(events,['read','cj','cj','readback']);
});
for(const scenario of [{trialWrongTarget:true},{readbackChanged:true},{trialConfirm:'wrong'},{trialEnv:'production'}])test('closed trial blocks unsafe scenario '+JSON.stringify(scenario),async t=>{
 const {res,events}=await run(t,{trial:true,...scenario});
 assert.equal(res.code,409);assert.equal(res.body.ok,false);assert.ok(!events.includes('write'));assert.ok(!events.includes('journal'));
});
for(const statusOnly of [true,false])for(const journal of ['verified','reserved','unknown','rejected',null])test('matched trial is read-only with journal '+journal+' GET='+statusOnly,async t=>{
 const {res,events}=await run(t,{trial:true,statusOnly,matched:true,journal});
 assert.equal(res.code,200);assert.equal(res.body.writeOutcome,'already-matched');assert.equal(res.body.mutationPerformed,false);assert.equal(res.body.readOnly,true);
 assert.equal(res.body.priorTrialVerified,journal==='verified');assert.equal(res.body.journal,journal??'missing');assert.equal(res.body.targets.length,2);
 assert.deepEqual(events,['read','cj','cj','readback','journal']);
});
test('read-only trial status blocks changed readback',async t=>{
 const {res,events}=await run(t,{trial:true,statusOnly:true,matched:true,readbackChanged:true});
 assert.equal(res.code,409);assert.equal(res.body.mutationPerformed,false);assert.ok(!events.includes('journal'));assert.ok(!events.includes('write'));
});

test('preview separates 3 review drafts from 8 stock lookups without issuing evidence',async t=>{
 const {res,events}=await run(t,{review:true,dry:true});
 assert.equal(res.code,200);
 assert.equal(res.body.held.length,3);
 assert.equal(events.filter(x=>x==='cj').length,8);
 assert.equal(res.body.rows.filter(x=>x.ok).length,8);
 assert.equal(res.body.syncPlan.ready,false);
 assert.equal(res.body.stockEvidence,null);
 assert.equal(res.body.allVerified,false);
 assert.equal(events.includes('write'),false);
});
for(const opts of [{untagged:true},{collision:true},{dry:false},{trialEnv:'production'}]){
 test('reject unsafe review '+JSON.stringify(opts),async t=>{
  const {res,events}=await run(t,{review:true,dry:true,...opts});
  assert.equal(res.code,409);
  assert.ok(!events.includes('cj')&&!events.includes('write'));
 });
}

test('China review does not count stock in other countries as available in Japan',async t=>{
 const {res,events}=await run(t,{review:true,dry:true,multiCountry:true});
 assert.equal(res.body.inSync,8);
 assert.equal(res.body.factoryReplenishment,8);
 assert.ok(res.body.rows.every(r=>r.originTarget===0&&r.replenishmentGap===5&&r.cjStock===14));
 assert.equal(res.body.stockEvidence,null);
 assert.ok(!events.includes('write'));
});
for(const multiCountry of [true,false])test('complete CN plan never falls back to worldwide stock '+multiCountry,async t=>{
 const {res,events}=await run(t,{review:true,completeReview:true,dry:true,multiCountry});
 assert.equal(res.code,200);
 assert.equal(res.body.syncPlan.ready,multiCountry);
 assert.deepEqual(res.body.syncPlan.quantities,[]);
 assert.equal(res.body.syncPlan.changeCount,0);
 assert.equal(res.body.syncPlan.writeLocked,true);
 if(!multiCountry){
  assert.equal(res.body.syncPlan.reason,'china-stock-unverified');
  assert.equal(res.body.stockEvidence,null);
  assert.equal(res.body.allVerified,false);
 }
 assert.ok(!events.includes('write'));
});
