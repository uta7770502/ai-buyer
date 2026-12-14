import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../lib/routes/shopify-sandbox-order.js';
function setup(t,override={},stored=null,freightOptions=[{logisticName:'Test',totalPostageFee:2}],stockResponse={result:true,data:[{vid:'CJ-VID123',countryCode:'CN',cjInventoryNum:5,factoryInventoryNum:0,totalInventoryNum:5}]}){
 const env={VERCEL_ENV:'test',AI_BUYER_ADMIN_KEY:'admin',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token',CJ_ACCESS_TOKEN:'cj',CJ_SANDBOX_ORDER_ENABLED:'true',UPSTASH_REDIS_REST_URL:'https://redis.invalid',UPSTASH_REDIS_REST_TOKEN:'redis',CJ_MAX_ITEMS_PER_ORDER:'10',CJ_MAX_ORDER_VALUE:'100',CJ_MAX_FREIGHT_USD:'10',CJ_ORDER_LIMIT_CURRENCY:'USD',CJ_ALLOWED_DESTINATION_COUNTRY:'JP'};
 const old={...process.env};Object.assign(process.env,env);t.after(()=>{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)});
 const order={id:'gid://shopify/Order/123',shippingLines:{pageInfo:{hasNextPage:false},nodes:[{title:'通常配送',isRemoved:false}]},test:true,cancelledAt:null,displayFinancialStatus:'PAID',currencyCode:'USD',currentTotalPriceSet:{shopMoney:{amount:'20',currencyCode:'USD'}},shippingAddress:{name:'Test',address1:'Test',city:'Test',zip:'100-0001',countryCodeV2:'JP'},lineItems:{pageInfo:{hasNextPage:false},nodes:[{id:'gid://shopify/LineItem/1',sku:'CJ-VID123',quantity:1,unfulfilledQuantity:1,product:{id:'gid://shopify/Product/2'},variant:{id:'gid://shopify/ProductVariant/3',sku:'CJ-VID123',product:{id:'gid://shopify/Product/2',vendor:'ODDLY',tags:[]}}}] },...override};
 let state=stored,creates=0,failSave=false,ambiguous=false;const calls=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  const body=opts.body?JSON.parse(opts.body):[];calls.push({url,body});const response=result=>({ok:true,json:async()=>result});
  if(url.includes('graphql.json'))return response({data:{order}});
  if(url.startsWith('https://redis.invalid')){if(body[0]==='GET')return response({result:state});if(body[0]==='SET'){if(body.includes('NX')&&state!==null)return response({result:null});if(failSave&&body[2].startsWith('created:'))return response({result:null});state=body[2];return response({result:'OK'});}throw Error('Unexpected Redis write');}
  if(url.includes('/product/stock/queryByVid?'))return response(stockResponse);
  if(url.endsWith('/logistic/freightCalculate'))return response({result:true,data:freightOptions});
  if(url.endsWith('/shopping/order/createOrderV2')){creates++;assert.equal(body.isSandbox,1);assert.equal(body.payType,3);if(ambiguous)throw Error('Timeout');return response({result:true,data:{orderId:'CJ-123'}});}
  throw Error('Unexpected API');
 });
 return {calls,get creates(){return creates},set failSave(v){failSave=v},set ambiguous(v){ambiguous=v},async run(dryRun=false){const r={code:200,setHeader(){},status(c){this.code=c;return this},json(b){this.body=b;return this}};await handler({method:'POST',headers:{authorization:'Bearer admin'},body:{orderId:'123',dryRun}},r);return r;}};
}
for(const override of [{test:false},{test:undefined},{cancelledAt:'2026-11-13'},{cancelledAt:undefined},{lineItems:{pageInfo:{hasNextPage:true},nodes:[]}},{lineItems:{nodes:[]}}])test('ineligible or incomplete order fails before Redis and CJ '+JSON.stringify(override),async t=>{const f=setup(t,override);assert.equal((await f.run()).code,422);assert.equal(f.calls.length,1)});
for(const value of ['reserved','created:','unknown','needs_review:unknown_cj_result','',42])test('existing unconfirmed reservation never creates another order '+JSON.stringify(value),async t=>{const f=setup(t,{},value);assert.equal((await f.run()).code,409);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'));});
for(const [key,value] of [['CJ_MAX_ITEMS_PER_ORDER',''],['CJ_MAX_ITEMS_PER_ORDER','1.5'],['CJ_MAX_ORDER_VALUE','NaN'],['CJ_MAX_FREIGHT_USD','0']])test('invalid limit fails before Redis '+key+value,async t=>{const f=setup(t);process.env[key]=value;assert.equal((await f.run()).code,503);assert.equal(f.calls.length,1)});
for(const quantity of [0,-1,1.5,'1'])test('invalid line quantity fails closed '+JSON.stringify(quantity),async t=>{const f=setup(t,{lineItems:{pageInfo:{hasNextPage:false},nodes:[{sku:'CJ-VID123',quantity}]}});assert.equal((await f.run()).code,422);assert.equal(f.creates,0)});
test('confirmed sandbox order is created once across duplicate requests',async t=>{const f=setup(t);assert.equal((await f.run()).body.ok,true);assert.equal((await f.run()).body.existing,true);assert.equal(f.creates,1)});
test('concurrent requests create at most one sandbox order',async t=>{const f=setup(t);await Promise.all([f.run(),f.run()]);assert.equal(f.creates,1)});
test('ambiguous creation is not retried',async t=>{const f=setup(t);f.ambiguous=true;assert.equal((await f.run()).body.needsReview,true);assert.equal((await f.run()).code,409);assert.equal(f.creates,1)});
test('failed result persistence does not claim success or retry',async t=>{const f=setup(t);f.failSave=true;assert.equal((await f.run()).body.needsReview,true);assert.equal((await f.run()).code,409);assert.equal(f.creates,1)});

test('read-only sandbox preflight obtains a shipping quote without reservation or order creation',async t=>{
 const f=setup(t);const r=await f.run(true);
 assert.equal(r.body.dryRun,true);assert.equal(r.body.readOnly,true);assert.equal(r.body.freightUsd,2);
 assert.equal(r.body.orderCreated,false);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'));
});
for(const quote of [{totalPostageFee:''},{totalPostageFee:null},{totalPostageFee:true},{totalPostageFee:1,currency:'JPY'}])test('invalid or non-USD freight does not reserve or create an order '+JSON.stringify(quote),async t=>{
 const f=setup(t,{},null,[{logisticName:'Test',...quote}]);const r=await f.run();
 assert.equal(r.code,422);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'));
});

test('factory stock is retained as a planning candidate, not an executable sandbox order',async t=>{
 const f=setup(t,{},null,undefined,{result:true,data:[{vid:'CJ-VID123',countryCode:'CN',cjInventoryNum:0,factoryInventoryNum:10,totalInventoryNum:10}]});
 const preview=await f.run(true);assert.equal(preview.code,200);assert.equal(preview.body.eligible,false);assert.equal(preview.body.requiresFactoryReplenishment,true);assert.equal(preview.body.dispatchPlanningWindow.guaranteed,false);
 assert.equal((await f.run()).code,409);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'));
});
test('invalid stock never proceeds to freight or reservation',async t=>{
 const f=setup(t,{},null,undefined,{result:false});
 assert.equal((await f.run()).code,503);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'||c.url.endsWith('/logistic/freightCalculate')));
});
test('duplicate SKU quantities are aggregated before inventory check',async t=>{
 const line={id:'gid://shopify/LineItem/1',sku:'CJ-VID123',quantity:3};
 const f=setup(t,{lineItems:{pageInfo:{hasNextPage:false},nodes:[line,{...line,id:'gid://shopify/LineItem/2'}]}});
 assert.equal((await f.run()).code,422);assert.equal(f.creates,0);assert.ok(!f.calls.some(c=>c.body[0]==='SET'));
});

for(const override of [
 {shippingAddress:{name:'Test',address1:'Test',city:'Test',countryCodeV2:'US'}},
 {currentTotalPriceSet:{shopMoney:{amount:'20',currencyCode:'JPY'}}},
 {currentTotalPriceSet:{shopMoney:{amount:'20'}}}
])test('destination and amount currency must match before supplier contact '+JSON.stringify(override),async t=>{
 const fixture=setup(t,override);
 for(const dryRun of [true,false])assert.equal((await fixture.run(dryRun)).code,422);
 assert.equal(fixture.calls.length,2);
 assert.ok(fixture.calls.every(call=>call.url.includes('graphql.json')));
});

test('Chinese origin orders cannot use foreign warehouse stock, or stock from another variant',async t=>{
 const row={vid:'CJ-VID123',countryCode:'CN',cjInventoryNum:0,factoryInventoryNum:0,totalInventoryNum:0};
 const us={...row,countryCode:'US',cjInventoryNum:8,totalInventoryNum:8};
 for(const rows of [[row,us],[us],[{...us,countryCode:undefined}],[{...us,countryCode:'CN',vid:'OTHER123'}]]){
  await t.test(JSON.stringify(rows),async sub=>{
   const f=setup(sub,{},null,undefined,{result:true,data:rows});
   assert.equal((await f.run()).body.ok,false);
   assert.equal(f.creates,0);
   assert.ok(!f.calls.some(c=>c.url.includes('freightCalculate')||c.body[0]==='SET'));
  });
 }
});

test('Tokyo quote and sandbox request use identical normalized postcode and VID',async t=>{
 const f=setup(t);
 assert.equal((await f.run()).body.ok,true);
 const body=path=>f.calls.find(c=>c.url.includes(path)).body;
 const quote=body('freightCalculate'),order=body('createOrderV2');
 assert.equal(quote.zip,'1000001');
 assert.equal(order.shippingZip,quote.zip);
 assert.equal(order.isSandbox,1);
 assert.equal(quote.products[0].vid,order.products[0].vid);
});
for(const zip of [undefined,'100-000','1000001 extra',1000001]){
 test('invalid JP address held before supplier calls '+zip,async t=>{
  const f=setup(t,{shippingAddress:{name:'Test',city:'Tokyo',address1:'Test',countryCodeV2:'JP',zip}});
  assert.equal((await f.run(true)).code,422);
  assert.equal(f.calls.length,1);
 });
}
for(const [reason,edit] of Object.entries({
 missing:line=>line.variant=null,
 changed:line=>line.variant.sku='OTHER123',
 review:line=>line.variant.product.tags=['販売審査中'],
 safety:line=>line.variant.product.tags=['要安全確認'],
 missingTags:line=>delete line.variant.product.tags,
 mismatch:line=>line.variant.product.id='gid://shopify/Product/99',
 vendor:line=>line.variant.product.vendor='Other',
 fulfilled:line=>line.unfulfilledQuantity=0
})){
 test('manual sandbox holds catalog or fulfillment mismatch: '+reason,async t=>{
  const line={id:'gid://shopify/LineItem/1',sku:'CJ-VID123',quantity:1,unfulfilledQuantity:1,
   product:{id:'gid://shopify/Product/2'},variant:{id:'gid://shopify/ProductVariant/3',sku:'CJ-VID123',product:{id:'gid://shopify/Product/2',vendor:'ODDLY',tags:[]}}};
  edit(line);
  const f=setup(t,{lineItems:{pageInfo:{hasNextPage:false},nodes:[line]}});
  for(const dry of [true,false]) assert.equal((await f.run(dry)).code,422);
  assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(c=>c.url.includes('graphql.json')));
 });
}
for(const bad of [{totalPostageFee:0},{totalPostageFee:[1]},{totalPostageFee:'0x10'},
 {totalPostageFee:1,currency:'USD',currencyCode:'JPY'},{logisticPrice:1,taxesFee:2},
 {logisticPrice:1,clearanceOperationFee:0.25},{logisticPrice:1,totalPostageFee:null}]){
 test('no order with ambiguous freight '+JSON.stringify(bad),async t=>{
  const f=setup(t,{},null,[{logisticName:'Test',...bad}]);
  assert.equal((await f.run()).code,422);
  assert.equal(f.creates,0);
  assert.ok(!f.calls.some(c=>c.body[0]==='SET'));
 });
}

for(const [name,shippingLines] of Object.entries({
 missing:null,
 express:{nodes:[{title:'速達',isRemoved:false}],pageInfo:{hasNextPage:false}},
 hidden:{nodes:[{title:'通常配送',isRemoved:false}],pageInfo:{hasNextPage:true}},
 removed:{nodes:[{title:'通常配送',isRemoved:true}],pageInfo:{hasNextPage:false}},
 multiple:{nodes:[{title:'通常配送',isRemoved:false},{title:'速達',isRemoved:false}],pageInfo:{hasNextPage:false}}
})){
 test('manual JP order holds '+name+' service before Redis and CJ',async t=>{
  const f=setup(t,{shippingLines});
  for(const dry of [true,false]){
   const r=await f.run(dry);
   assert.equal(r.code,422);
   assert.equal(r.body.reason,'shipping-service-unverified');
   assert.equal(r.body.orderCreated,false);
  }
  assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(c=>c.url.includes('graphql.json')&&c.body.query.includes('shippingLines(first:2)')));
 });
}
test('never reserve a different order than the one returned by Shopify',async t=>{
 const f=setup(t,{id:'gid://shopify/Order/456'});
 const r=await f.run();
 assert.equal(r.code,422);
 assert.match(r.body.error,/注文ID/);
 assert.equal(f.calls.length,1);
});
