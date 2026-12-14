import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const partial={partialAudit:true,mode:'dry-run',code:'REVIEW_DRAFTS_PENDING',readOnly:true,publicationApproved:false,stockEvidence:null,syncPlan:{ready:false,writeLocked:true,mutationPerformed:false},held:[{title:'未設定',supplierSku:'CJTEST'}],rows:[{title:'マグ',ok:true,chinaWarehouseStock:0,shopifyStock:15}]};
async function exercise(stock,productAudit={launchDraftCoverage:{ready:10,minimum:10}}){
 const calls=[],out={};
 const fetch=async(url,opt)=>{
  calls.push([url,opt.body]);
  return {ok:true,status:200,json:async()=>calls.length===1?stock:{ok:true,safetyContract:'prelaunch-read-only-v1',readyToFinalManualStep:true,readiness:{variantLevelInventoryVerified:true},productAudit,verificationStages:{supplierInventoryReadOnly:{verified:true},policyRetrieval:{verified:true}}}};
 };
 const run=Function('fetch','stockReadyResult','stockReadyBtn','keyInput','setBusy',html.slice(html.indexOf('function marketDeliveryLines'),html.indexOf('async function runAuthOnly'))+';return runStockAndReady')(fetch,out,{}, {value:'fixture'},()=>{});
 await run();
 return {calls,text:out.textContent};
}
test('held drafts still allow independent checks but never forward inventory evidence or display READY',async()=>{
 const {calls,text}=await exercise(partial);
 assert.deepEqual(calls[1],['/api/prelaunch-one-action','{}']);
 assert.match(text,/15点上回/);
 assert.match(text,/法務情報取得：確認済み/);
 assert.match(text,/商品情報合格 10件/);
 assert.doesNotMatch(text,/READY|実在庫証跡：確認済み|CJ実在庫取得：確認済み/);
});
test('unexpected partial receipts and unlocked plans halt before further checks',async()=>{
 for(const patch of [{stockEvidence:'unexpected'},{syncPlan:{...partial.syncPlan,writeLocked:false}},{held:[]}]){
  assert.equal((await exercise({...partial,...patch})).calls.length,1);
 }
});
test('safety flags prevent a draft counting towards the launch minimum',()=>{
 const src=fs.readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 const assess=Function(src.slice(src.indexOf('const jp='),src.indexOf('export default'))+';return assess')();
 const p={status:'DRAFT',vendor:'ODDLY',title:'ブラシ',description:'日本へのお届けは、発送後6〜12日が目安です。',variants:{nodes:[{price:'4400',sku:'1657322876615274496',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}]},media:{nodes:[{image:{url:'photo'}}]},metafields:{nodes:Object.entries({adps_audience:'犬',adps_summary:'概要',adps_why:'選定',shipping_country:'JP',shipping_price_jpy:'1229',return_days:'7',ad_cost_per_order_jpy:'440',return_reserve_per_order_jpy:'220'}).map(([key,value])=>({key,value}))}};
 assert.equal(assess({...p,tags:[]}).ready,true);
 for(const tags of [undefined,null,'OK',[null],[' '],[' 日本１００Ｖ適合未確認 ']])assert.equal(assess({...p,tags}).ready,false);
 for(const tag of ['要安全確認','日本100V適合未確認','販売審査中','大型送料要確認'])assert.equal(assess({...p,tags:[tag]}).ready,false);
});

test('minimum product count and all-draft holds are reported separately',async()=>{
 for(const ready of [7,10]){
  const {text}=await exercise(partial,{launchDraftCoverage:{ready,minimum:10,missing:10-ready},blockedDrafts:12-ready});
  assert.ok(text.includes('下書きの保留 '+(12-ready)+'件'));
  assert.equal(text.includes('目標まであと3件'),ready===7);
  assert.doesNotMatch(text,/READY/);
 }
});

test('China replenishment gap uses local warehouse only and keeps zero Shopify stock separate',()=>{
 const render=Function(html.slice(html.indexOf('function chinaStockReview'),html.indexOf('async function runStockAndReady'))+';return chinaStockReview')();
 const row=(cn,shop,factory)=>({ok:true,title:'商品',inventoryPolicy:'DENY',originCountry:'CN',originTarget:cn,chinaWarehouseStock:cn,chinaFactoryStock:factory,shopifyStock:shop,cjStock:30,replenishmentGap:Math.max(0,5-cn)});
 const text=render([row(0,15,20),row(2,2,3),row(3,0,1),row(5,0,0),row(null,0,20),{ok:false}]).join(' ');
 assert.match(text,/中国倉庫5点未満 3件 ／ Shopify在庫ゼロ 2件 ／ 未確認 2件/);
 assert.match(text,/あと5点。工場取り寄せ候補/);
 assert.match(text,/あと3点。工場取り寄せ候補/);
 assert.match(text,/あと2点。工場分を含めても5点未満/);
});

test('China stock covering five is insufficient for higher Shopify quantities',()=>{
 const render=Function(html.slice(html.indexOf('function chinaStockReview'),html.indexOf('async function runStockAndReady'))+';return chinaStockReview')();
 const row={ok:true,title:'マグ',inventoryPolicy:'DENY',originCountry:'CN',originTarget:5,chinaWarehouseStock:5,chinaFactoryStock:4,shopifyStock:15,cjStock:50,replenishmentGap:0};
 const result=render([row,{...row,chinaFactoryStock:10},{...row,shopifyStock:5},{...row,chinaFactoryStock:null}]).join(' ');
 assert.match(result,/中国倉庫5点未満 0件 .*未確認 1件/);
 assert.match(result,/上回る商品 2件（うち工場分を含めても不足 1件）/);
 assert.match(result,/工場分を含めても登録数に6点不足/);
 assert.match(result,/残り10点は取り寄せ可否/);
});
