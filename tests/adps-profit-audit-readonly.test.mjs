import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {issueStockEvidence,verifyStockEvidence} from '../lib/stock-audit-evidence.js';
const source=fs.readFileSync(new URL('../lib/routes/preview-profit-audit.js',import.meta.url),'utf8');

test('profit audit is preview-only and read-only',()=>{
 assert.match(source,/req\.method!=='GET'/);
 assert.match(source,/process\.env\.VERCEL_ENV==='preview'/);
 assert.match(source,/readOnly:true/);
});
test('audit refuses unverified store currency and merchant fee assumptions',()=>{
 assert.match(source,/currencyCode!=='JPY'/);
 assert.match(source,/shopifyPaymentFeesVerified:false/);
 assert.match(source,/recommendationEligible:false/);
 assert.match(source,/contributionMarginVerified=false,finalProfitVerified=false/);
});
test('margin exceptions do not bypass verified-profit publication gates',()=>{
 assert.match(source,/loadMarginException\(vid\)/);
 assert.match(source,/never the verified-profit or publication gates/);
});
test('CJ stock and freight are verified independently',()=>{
 assert.match(source,/product\/stock\/queryByVid/);
 assert.match(source,/logistic\/freightCalculate/);
 assert.match(source,/cjStockAvailable=stock\.total>=5/);
});

test('read-only margin audit accepts the current complete set, not a fixed nine products',()=>{
 const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const block=html.slice(html.indexOf('async function runDraftMarginAudit(){'),html.indexOf('async function saveDraftCostScenario(){'));
 const guard=block.split('\n').find(line=>line.includes('j.catalogComplete!==true'));
 assert.ok(guard);
 const check=Function('r','j',guard+';return true;');
 for(const count of [8,9,10]){
   const rows=Array.from({length:count},(_,i)=>({sku:String(1000000000+i)}));
   const result={ok:true,readOnly:true,catalogComplete:true,targetCount:count,total:count,rows};
   assert.equal(check({ok:true},result),true);
   assert.throws(()=>check({ok:true},{...result,rows:rows.slice(1)}));
   assert.throws(()=>check({ok:true},{...result,catalogComplete:false}));
   assert.throws(()=>check({ok:true},{...result,rows:[...rows.slice(1),rows[1]]}));
 }
 assert.match(source,/catalogComplete:!requestedSku&&rows.length===products.length,targetCount:products.length/);
 assert.match(source,/data.products.pageInfo\?\.hasNextPage!==false/);
});

test('factory hold still displays independent margin tier and target prices without writing',async()=>{
 const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const block=html.slice(html.indexOf('async function runDraftMarginAudit(){'),html.indexOf('async function saveDraftCostScenario(){'));
 const out={textContent:''};
 const row={sku:'1234567890123456',title:'Fixture',ok:true,estimatedAuditStatus:'hold',estimatedMarginTier:20,assumptionsReady:true,salePriceJpy:2000,finalProfitJpy:416,supplierQuoteVerified:true,cjFreightVerified:true,requiredSalePriceByMargin:{25:2200,20:1980},finalMarginPercent:20.8,requiresFactoryReplenishment:true};
 const run=Function('document','getTestAdminKey','fetch','yen',fs.readFileSync(new URL('../draft-margin-label.js',import.meta.url),'utf8')+';let currentStockEvidence=null;'+block+';return runDraftMarginAudit;')({getElementById:()=>out},()=> 'fixture',async(url,options)=>{assert.equal(options.method,undefined);return {ok:true,json:async()=>({ok:true,readOnly:true,catalogComplete:true,targetCount:1,total:1,rows:[row]})}},n=>'¥'+n);
 await run();
 assert.match(out.textContent,/登録のたびに商品別承認が必要/);
 assert.match(out.textContent,/25%に必要な価格 ¥2200/);
 assert.match(out.textContent,/20%に必要な価格 ¥1980/);
 assert.match(out.textContent,/補充日数未確認/);
 assert.match(out.textContent,/公開・価格・候補状態は変更しません/);
});

test('server-issued evidence is bound to the current complete SKU set, branch, shop and time',()=>{
 const env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'safety-gate-20261024',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_TOKEN_ENCRYPTION_KEY:'ab'.repeat(32)};
 const now=1700000000000;
 const skus=['1234567890123456','1234567890123457'];
 const rows=skus.map(sku=>({sku,ok:true,cjStockVerified:true,cjStockQuantity:0,factoryStockQuantity:5}));
 const receipt=issueStockEvidence(rows,{env,now});
 assert.ok(receipt);
 assert.equal(verifyStockEvidence(receipt,[...skus].reverse(),{env,now}),true);
 assert.equal(verifyStockEvidence(receipt,skus.slice(1),{env,now}),false);
 assert.equal(verifyStockEvidence(receipt,skus,{env,now:now+900001}),false);
 assert.equal(verifyStockEvidence(receipt,skus,{env:{...env,SHOPIFY_ALLOWED_SHOP_DOMAIN:'other.myshopify.com'},now}),false);
 assert.equal(verifyStockEvidence(receipt,skus,{env:{...env,VERCEL_ENV:'production'},now}),false);
 assert.equal(verifyStockEvidence(receipt.slice(0,-1)+(receipt.endsWith('a')?'b':'a'),skus,{env,now}),false);
 assert.equal(issueStockEvidence([{...rows[0],cjStockVerified:false}],{env,now}),null);
 assert.equal(issueStockEvidence([rows[0],rows[0]],{env,now}),null);
 const route=fs.readFileSync(new URL('../lib/routes/prelaunch-one-action.js',import.meta.url),'utf8');
 assert.match(route,/verifyStockEvidence\(req.body\?\.stockEvidence,currentDrafts.map\(p=>p.sku\)\)/);
 assert.match(route,/variantLevelInventoryVerified&&item==='CJの販売バリエーション別実在庫dry-run'/);
 assert.doesNotMatch(route,/item==='CJ在庫→Shopify在庫同期のPreview実行'/);
});

test('batch audit loads the authenticated current draft catalog and uses saved cost assumptions',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 assert.match(source,/req\.query\?\.catalogOnly==='1'/);
 assert.match(source,/new Set\(rows\.map\(r=>r\.sku\)\)\.size!==products\.length/);
 assert.ok(source.indexOf('crypto.timingSafeEqual')<source.indexOf("req.query?.catalogOnly==='1'"));
 assert.match(html,/catalogOnly=1/);
 assert.match(html,/vids=j\.rows\.map\(x=>x\.sku\)/);
 assert.match(html,/Authorization:'Bearer '\+key/);
 assert.doesNotMatch(html,/const vids=\[\s*['"]\d{10,25}/);
 assert.doesNotMatch(html,/scenario:'1'|adCostJpy:'0'|returnReserveJpy:'0'/);
 assert.match(html,/利益率15%未満：候補除外/);
});

test('price guidance retains current price or proposes a review at 25 percent unless the exact lower tier is approved',async()=>{
 const a=source.indexOf('export function makeDraftPriceGuidance('),b=source.indexOf('export default async function handler',a);
 const make=Function(source.slice(a,b).replace('export function','function')+';return makeDraftPriceGuidance')();
 const input={salePriceJpy:2000,shippingJpy:600,paymentFeeJpy:71,adCostJpy:200,returnReserveJpy:100,targetPrices:{25:2300,20:2100,15:1950},estimatedMarginTier:15};
 const mug=make({...input,salePriceJpy:2100,shippingJpy:732,paymentFeeJpy:75,adCostJpy:170,returnReserveJpy:85});
 assert.deepEqual([30,25,20].map(t=>mug.maximumSupplierCostByMargin[t]),[408,513,618]);
 assert.equal(make({...input,shippingJpy:2000}).maximumSupplierCostByMargin[30],0);
 const p=make(input);assert.equal(p.proposedPriceJpy,2300);assert.equal(p.maximumSupplierCostByMargin[30],429);assert.equal(p.maximumSupplierCostByMargin[25],529);assert.equal(p.maximumSupplierCostByMargin[15],729);assert.equal(p.priceChangeAuthorized,false);assert.equal(p.publicationApproved,false);
 assert.equal(make({...input,approvedExceptionTier:20}).preferredTier,25);
 assert.equal(make({...input,approvedExceptionTier:15}).proposedPriceJpy,2000);
 assert.equal(make({...input,shippingJpy:null}),null);
});

test('batch page accepts a masked administrator key directly, verifies it before session storage and handles rejection',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 assert.match(html,/id="batchAdminKey" type="password"/);
 assert.match(html,/const key=keyInput\.value\.trim\(\)/);
 assert.match(html,/r\.status===401\|\|r\.status===403/);
 assert.match(html,/sessionStorage\.removeItem\('aiBuyerAdminKey'\)/);
 assert.ok(html.indexOf('vids=j.rows.map(x=>x.sku)')<html.indexOf("sessionStorage.setItem('aiBuyerAdminKey',key)"));
 assert.doesNotMatch(html,/localStorage\./);
 assert.match(html,/setBusy\(false\)/);
});

test('profit batch counts margin tiers independently from factory replenishment hold',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 assert.match(html,/costReady&&tier===20/);
 assert.match(html,/costReady&&tier===15/);
 assert.match(html,/if\(!stockOk\)stockHold\+\+/);
 assert.match(html,/別集計：在庫・納期保留/);
 assert.match(html,/td\.textContent=values\[i\]/);
});

test('factory inquiry includes only cost-checked eligible replenishment variants and is not an order',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 const a=html.indexOf('function buildFactoryInquiry('),b=html.indexOf('const inquiryCard=',a);
 const make=Function(html.slice(a,b)+';return buildFactoryInquiry')();
 const base={ok:true,cjStockVerified:true,stockCandidateEligible:true,requiresFactoryReplenishment:true,supplierQuoteVerified:true,cjFreightVerified:true,assumptionsReady:true,estimatedMarginTier:15,sku:'1234567890123'};
 const tokyo={...base,freightReferenceZip:'1000001',cjShippingOption:{method:'CJPacket Eub',usd:7.76}};
 assert.equal(make([{...tokyo,voltageHold:true}]),'');
 assert.match(make([tokyo]),/1234567890123 .*CJPacket Eub .*USD 7\.76/);
 assert.match(make([tokyo]),/oversize/);
 assert.doesNotMatch(make([{...tokyo,freightReferenceZip:null}]),/7\.76/);
 assert.doesNotMatch(make([{...tokyo,cjShippingOption:{method:'X\nBad',usd:7.76}}]),/Bad/);
 assert.match(make([base]),/1234567890123/);assert.match(make([base]),/not an order/);
 assert.equal(make([{...base,estimatedMarginTier:null}]),'');assert.equal(make([{...base,cjStockVerified:false}]),'');assert.equal(make([{...base,sku:'invalid'}]),'');assert.equal(make([{...base,requiresFactoryReplenishment:false}]),'');
 assert.equal(make([base,base]).match(/1234567890123/g).length,1);
});

test('factory dispatch planning is explicitly a merchant estimate and does not certify inventory or profit',()=>{
 assert.match(source,/dispatchPlanningWindow:requiresFactoryReplenishment\?\{minBusinessDays:3,maxBusinessDays:7,source:'merchant-policy-estimate',guaranteed:false\}/);
 assert.match(source,/factoryLeadTimeVerified:false/);
 assert.match(source,/launchEconomicsEligible:false/);
 const endpoint=fs.readFileSync(new URL('../lib/routes/cj-variant-stock.js',import.meta.url),'utf8');
 assert.match(endpoint,/launchEligible:checked\.total>=MIN_LAUNCH_INVENTORY/);
 assert.match(endpoint,/source:'merchant-policy-estimate',guaranteed:false/);
});

test('sales targets use exact profit and never treat an internal approval as sales approval',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 assert.ok(html.includes('src="/draft-margin-label.js"'));
 const label=Function(fs.readFileSync(new URL('../draft-margin-label.js',import.meta.url),'utf8')+';return salesTargetLabel')();
 const row={salePriceJpy:10000,supplierQuoteVerified:true,cjFreightVerified:true,assumptionsReady:true,marginExceptionApproved:true};
 for(const [profit,expected] of [[3000,'利益条件OK・商品条件を満たせば個別確認不要'],[2500,'利益条件OK・商品条件を満たせば個別確認不要'],[2499,'15%以上25%未満・登録のたびに商品別承認が必要'],[2001,'15%以上25%未満・登録のたびに商品別承認が必要'],[2000,'15%以上25%未満・登録のたびに商品別承認が必要'],[1999,'15%以上25%未満・登録のたびに商品別承認が必要'],[1500,'15%以上25%未満・登録のたびに商品別承認が必要'],[1499,'15%未満・強制見送り'],[null,'未確認']]){
  assert.equal(label({...row,finalProfitJpy:profit}),expected);
 }
 assert.equal(label({...row,finalProfitJpy:3000,cjFreightVerified:false}),'未確認');
 assert.match(html,/salesTargetLabel\(x\),yen/);
});

test('both audit screens distinguish missing rates from countries outside an active market',()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 const start=html.indexOf('function marketDeliveryLines('),end=html.indexOf('async function runStockAndReady()',start);
 const format=Function(html.slice(start,end)+';return marketDeliveryLines')();
 const audit={verified:true,activeWithoutConfiguredRate:[],configuredRateOutsideActiveMarket:['US','GB']};
 assert.deepEqual(format(audit),['販売中の市場で配送料の設定がない国：なし','配送料の設定があり、有効な販売市場に含まれない国・地域：US、GB']);
 assert.match(format({...audit,activeWithoutConfiguredRate:['JP']})[0],/JP$/);
 for(const invalid of [undefined,{...audit,verified:false},{...audit,activeWithoutConfiguredRate:null}])assert.match(format(invalid)[0],/未確認$/);
 assert.match(html,/marketDeliveryLines\(stages.marketDeliveryConfiguration\)/);
 assert.match(html,/marketDeliveryLines\(j.marketDeliveryCoverage\)/);
});

import {partitionDrafts,candidateIdentity} from '../lib/cj-review-catalog.js';
const sample=(id,sku,price)=>({id,title:'Draft',status:'DRAFT',vendor:'ODDLY',tags:[],
 variants:{pageInfo:{hasNextPage:false},nodes:[{sku,price}]}});
const listed=sample('a','1234567890123456789','1900');
const held={...sample('b',null,'0'),tags:['販売審査中'],candidate:{value:'CJGY123456'}};
test('separate only explicit review drafts and never treat a missing SKU as a complete catalog',()=>{
 const {pending,ready}=partitionDrafts([listed,held]);
 assert.deepEqual(ready,[listed]);
 assert.deepEqual(pending,[{id:'b',title:'Draft',supplierSku:'CJGY123456'}]);
 for(const bad of [{...held,tags:[]},{...held,candidate:null},{...held,status:'ACTIVE'},
     {...held,variants:sample('c',null,'100').variants},{...held,variants:{nodes:[]}},
     {...held,candidate:{value:'../bad'}}])assert.equal(partitionDrafts([listed,bad]),null);
 assert.equal(partitionDrafts([listed,listed]),null);
 assert.equal(partitionDrafts([held,held]),null);
 assert.match(source,/catalogComplete:false,partialAudit:true/);
});
test('preview resolves a unique exact supplier SKU, preserving large string IDs and rejecting duplicates',async()=>{
 const {ready,pending}=partitionDrafts([listed,held]);
 const entry={variantSku:'CJGY123456',variantKey:'Blue',vid:'1234567890123456790'};
 const lookup=data=>candidateIdentity(pending[0],ready,{base:'https://mock.invalid',headers:{},fetcher:async(url,opts)=>{
  assert.equal(url.pathname,'/product/variant/query');
  assert.equal(url.searchParams.get('variantSku'),entry.variantSku);
  assert.equal(opts.method,undefined);
  return {ok:true,json:async()=>({result:true,data})};
 }});
 assert.deepEqual(await lookup([entry]),{vid:entry.vid,option:'Blue'});
 for(const rows of [[],null,[entry,entry],[{...entry,variantSku:'CJGY123457'}],[{...entry,vid:Number(entry.vid)}],
    [{...entry,vid:listed.variants.nodes[0].sku}],[entry,{...entry,variantSku:'CJGY123457'}]])assert.equal(await lookup(rows),null);
});

test('review PID selects the CJ product but never substitutes for a verified variant ID',async()=>{
 const pid='1777181071063396352',supplierSku=held.candidate.value;
 const split=record=>partitionDrafts([listed,{...held,metafields:{nodes:[
   {key:'adps_candidate_review',value:JSON.stringify(record)}]}}]);
 for(const invalid of [{pid,supplierSku:'OTHER'},{pid:Number(pid),supplierSku},{pid:'',supplierSku}])
   assert.equal(split(invalid),null);
 const {pending,ready}=split({pid,supplierSku});
 const entry={pid,variantSku:supplierSku,vid:'9876543210123456789',variantKey:'Set'};
 const other={...entry,variantSku:'OTHER',vid:'9876543210123456790'};
 const lookup=data=>candidateIdentity(pending[0],ready,{base:'https://mock.invalid',headers:{},fetcher:async url=>{
   assert.deepEqual([...url.searchParams],[['pid',pid]]);
   return {ok:true,json:async()=>({result:true,data})};
 }});
 assert.deepEqual(await lookup([other,entry]),{vid:entry.vid,option:'Set'});
 for(const rows of [[other],[{...entry,pid:'1111111111111111111'}],[entry,entry],[{...entry,vid:listed.variants.nodes[0].sku}]])
   assert.equal(await lookup(rows),null);
});

import {reviewJapanQuote} from '../lib/routes/preview-profit-audit.js';
const variant={pid:'1234567890123456789',variantSku:'CJEXAMPLE',variantKey:'Set',vid:'1234567890123456791',variantSellPrice:'5.80'};
const item={pid:variant.pid,supplierSku:variant.variantSku};
const identity={vid:variant.vid,option:'Set'};
const rates=[{logisticName:'JP',logisticPrice:6.85},{logisticPrice:1},{logisticName:'Other',currency:'EUR',logisticPrice:1}];
async function reviewFixture({d=variant,options=rates,status=200}={}){
 const calls=[];
 const fetcher=async (url,opts)=>{
  calls.push({url,opts});
  const data=url.includes('/logistic/')?options:url.includes('/stock/')?
    [{countryCode:'CN',vid:variant.vid,cjInventoryNum:0,factoryInventoryNum:8,totalInventoryNum:8}]:d;
  return {ok:true,status:url.includes('/logistic/')?status:200,json:async()=>({result:true,data})};
 };
 const result=await reviewJapanQuote(item,identity,{}, {fetcher,pause:async()=>{}});
 return {result,calls};
}
test('review rechecks the exact ID then requests one Tokyo quote and distinct warehouse/factory stock',async()=>{
 const {result,calls}=await reviewFixture();
 assert.equal(calls.length,3);
 assert.deepEqual(JSON.parse(calls[1].opts.body),{startCountryCode:'CN',endCountryCode:'JP',zip:'1000001',products:[{quantity:1,vid:variant.vid}]});
 assert.equal(result.freight.usd,6.85);
 assert.equal(result.unitUsd,5.8);
 assert.deepEqual(result.stock,{warehouse:0,factory:8});
 for(const key of ['vid','variantSku','variantKey','pid']){
  const invalid=await reviewFixture({d:{...variant,[key]:'wrong'}});
  assert.equal(invalid.calls.length,1);
  assert.equal(invalid.result.freight,null);
 }
});
test('empty quotes, non-USD costs and rate limits do not imply free shipping or confirmed cost',async()=>{
 const {result}=await reviewFixture({options:[],d:{...variant,currency:'CNY'}});
 assert.equal(result.unitUsd,null);
 assert.equal(result.freight,null);
 const limited=await reviewFixture({status:429});
 assert.equal(limited.calls.length,2);
 assert.equal(limited.result.reason,'rate-limit');
});
test('review-only control skips priced drafts and shows independent results for held products',async()=>{
 const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
 const nodes={};
 const document={getElementById:id=>nodes[id]??={style:{},addEventListener(type,fn){this[type]=fn;}}};
 const pending=[1,2,3].map(i=>({title:'Draft '+i,id:'gid://shopify/Product/'+i,supplierSku:'CJTEST'+i}));
 const calls=[];
 const fetch=async url=>{
  calls.push(url);
  const selected=pending[calls.length-2];
  return {ok:true,json:async()=>({ok:true,readOnly:true,publicationApproved:false,...(selected?
    {...selected,identity,estimate:{unitUsd:5.8,freight:{method:'JP',usd:6.85},stock:{warehouse:0,factory:8}}}:
    {pending,catalogComplete:false,partialAudit:true,draftCount:11,targetCount:8,rows:Array.from({length:8},(_,i)=>({sku:'123456789012345678'+i}))})})};
 };
 Function('document','location','fetch','setTimeout','sessionStorage',html.split('<script>')[1].split('</script>')[0])(document,{search:''},fetch,fn=>fn(),{});
 nodes.batchAdminKey.value='mock';
 await nodes.reviews.click();
 assert.equal(calls.length,4);
 assert.ok(calls.slice(1).every(x=>x.includes('quote=tokyo')&&!x.includes('vid=')));
 assert.equal(nodes.reviewResults.textContent.match(/12\.65/g)?.length,3);
 assert.match(nodes.summary.textContent,/未判定/);
 assert.equal(nodes.run.disabled,false);
});

import {reviewedPhoto} from '../lib/routes/preview-profit-audit.js';
test('review photos require matching parent, SKU, variant ID and selected option',()=>{
 const vid='1380458561456443392',sku='CJGY103503904DW',pid='1368888013161107456';
 const review={pid,option:'Blue',supplierSku:sku,latestVariantAudit:{candidateVid:vid,supplierSku:sku,option:'Blue'}};
 const url='https://oss-cf.cjdropshipping.com/product/blue.jpg';
 const check=(patch={},record=review)=>reviewedPhoto(JSON.stringify(record),sku,vid,
   {vid,pid,variantSku:sku,variantKey:'Blue',variantImage:url,...patch});
 assert.equal(check(),url);
 for(const key of ['pid','vid','variantSku','variantKey'])assert.equal(check({[key]:'wrong'}),null);
 for(const variantImage of [undefined,'https://cf.cjdropshipping.com.evil.invalid/x.png',url+'?token=x',
   'http://oss-cf.cjdropshipping.com/x.jpg','https://cf.cjdropshipping.com/x.svg'])
   assert.equal(check({variantImage}),null);
 assert.equal(check({},{}),null);
 assert.equal(check({},{...review,option:'White'}),null);
});
