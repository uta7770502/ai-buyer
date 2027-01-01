import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import audit from '../lib/routes/prelaunch-product-audit.js';

function res(){return {code:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(v){this.body=v;return this}}}

test('prelaunch product audit blocks incomplete ODDLY drafts',async t=>{
  const prev={...process.env};
  Object.assign(process.env,{
    AI_BUYER_ADMIN_KEY:'admin',
    SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',
    SHOPIFY_ADMIN_ACCESS_TOKEN:'token'
  });
  t.after(()=>{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev)});
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({data:{products:{
    nodes:[{
      id:'gid://shopify/Product/1',title:'テスト商品',description:'日本語の商品説明。お届け目安：発送後5〜8営業日。',handle:'test',status:'DRAFT',vendor:'ODDLY',tags:[],
      variants:{nodes:[{id:'gid://shopify/ProductVariant/1',sku:'1234567890123456',price:'2980',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}],pageInfo:{hasNextPage:false}},
      media:{nodes:[{image:{url:'https://example.com/a.jpg'}}],pageInfo:{hasNextPage:false}},
      metafields:{nodes:[
        {key:'adps_audience',value:'一般消費者'},
        {key:'adps_summary',value:'商品要約'},
        {key:'adps_why',value:'選定理由'},
        {key:'shipping_price_jpy',value:'500'},
        {key:'shipping_country',value:'JP'},
        {key:'return_days',value:'7'},{key:'ad_cost_per_order_jpy',value:'800'},{key:'return_reserve_per_order_jpy',value:'200'}
      ],pageInfo:{hasNextPage:false}}
    },{
      id:'gid://shopify/Product/2',title:'English only',description:'3〜7営業日で発送。到着後7日以内は返品可。',handle:'bad',status:'DRAFT',vendor:'ODDLY',tags:['要日本語確認'],
      variants:{nodes:[{id:'gid://shopify/ProductVariant/2',sku:'',price:'0'}],pageInfo:{hasNextPage:false}},
      media:{nodes:[],pageInfo:{hasNextPage:false}},
      metafields:{nodes:[],pageInfo:{hasNextPage:false}}
    }],
    pageInfo:{hasNextPage:false,endCursor:null}
  }}})}));
  const r=res();
  await audit({method:'GET',headers:{authorization:'Bearer admin'},query:{}},r);
  assert.equal(r.code,200);
  assert.equal(r.body.draftCount,2);
  assert.equal(r.body.readyDrafts,1);
  assert.equal(r.body.blockedDrafts,1);
  assert.equal(r.body.allDraftsReady,false);
  assert.equal(r.body.financialAuditReady,false);
  assert.equal(r.body.publishingEligible,false);
  assert.equal(r.body.recommendationEligible,false);
  const blocked=r.body.products.find(p=>p.id==='gid://shopify/Product/2');
  assert.ok(blocked?.reasons.includes('商品説明でお届け日数を確認できません'));
  assert.ok(blocked?.reasons.includes('SKU未設定'));
  assert.ok(blocked?.reasons.includes('商品画像なし'));
  assert.equal(r.body.products[0].id,'gid://shopify/Product/2');
  assert.equal(r.body.totalIssues,blocked.reasons.length);
  assert.ok(r.body.totalIssues>r.body.blockedDrafts);
  assert.deepEqual(r.body.issueSummary,blocked.reasons.map(reason=>({reason,productCount:1})));
  assert.ok(r.body.issueSummary.every(row=>Object.keys(row).sort().join(',')==='productCount,reason'));
});

test('prelaunch product audit is admin protected',async()=>{
  const r=res();
  await audit({method:'GET',headers:{},query:{}},r);
  assert.equal(r.code,401);
});

test('prelaunch audit never approves partial scans or multiple variants without individual checks',()=>{
 const source=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 assert.match(source,/allDraftsReady:!more&&draftRows\.length>0&&notReady\.length===0/);
 assert.match(source,/contentAuditReady:!more&&draftRows\.length>0&&notReady\.length===0/);
 assert.match(source,/financialAuditReady:false/);
 assert.match(source,/p\.variants\?\.nodes\|\|\[\]\)\.length!==1/);
});

test('prelaunch audit refuses malformed Shopify GraphQL errors',async t=>{
 const prev={...process.env};
 Object.assign(process.env,{AI_BUYER_ADMIN_KEY:'admin',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token'});
 t.after(()=>{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev)});
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({errors:{message:'unknown'},data:{products:{nodes:[],pageInfo:{hasNextPage:false}}}})}));
 const r=res();
 await audit({method:'GET',headers:{authorization:'Bearer admin'},query:{}},r);
 assert.equal(r.code,503);
 assert.equal(r.body.ok,false);
});

test('prelaunch audit rejects duplicate product IDs rather than reporting readiness',async t=>{
 const prev={...process.env};
 Object.assign(process.env,{AI_BUYER_ADMIN_KEY:'admin',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token'});
 t.after(()=>{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev)});
 const p={id:'gid://shopify/Product/123',title:'日本語商品',description:'日本語の説明',handle:'a',status:'DRAFT',vendor:'ODDLY',tags:[],
  variants:{nodes:[{id:'gid://shopify/ProductVariant/1',sku:'123456789012',price:'2000',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}],pageInfo:{hasNextPage:false}},
  media:{nodes:[{image:{url:'https://example.com/p.png'}}],pageInfo:{hasNextPage:false}},
  metafields:{nodes:[{key:'adps_audience',value:'飼い主'},{key:'adps_summary',value:'要約'},{key:'adps_why',value:'理由'},
    {key:'shipping_price_jpy',value:'500'},{key:'shipping_country',value:'JP'},{key:'return_days',value:'7'},{key:'ad_cost_per_order_jpy',value:'800'},{key:'return_reserve_per_order_jpy',value:'200'}],pageInfo:{hasNextPage:false}}};
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({data:{products:{nodes:[p,{...p}],pageInfo:{hasNextPage:false,endCursor:null}}}})}));
 const r=res();
 await audit({method:'GET',headers:{authorization:'Bearer admin'},query:{}},r);
 assert.equal(r.code,503);
 assert.match(r.body.error,/duplicate or missing product identifiers/);
});

test('archived managed products are excluded without hiding active or unknown products',async t=>{
 const prev={...process.env};
 Object.assign(process.env,{AI_BUYER_ADMIN_KEY:'admin',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token'});
 t.after(()=>{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev)});
 const draft={id:'gid://shopify/Product/1',title:'日本語商品',description:'日本語説明。配送日数：７～１０日。',status:'DRAFT',vendor:'ODDLY',tags:[],
 variants:{nodes:[{id:'v1',sku:'123456789012',price:'2000',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}],pageInfo:{hasNextPage:false}},
 media:{nodes:[{image:{url:'https://example.com/p.jpg'}}],pageInfo:{hasNextPage:false}},
 metafields:{nodes:[{key:'adps_audience',value:'飼い主'},{key:'adps_summary',value:'要約'},{key:'adps_why',value:'理由'},{key:'shipping_price_jpy',value:'500'},{key:'shipping_country',value:'JP'},{key:'return_days',value:'7'},{key:'ad_cost_per_order_jpy',value:'800'},{key:'return_reserve_per_order_jpy',value:'200'}],pageInfo:{hasNextPage:false}}};
 let nodes=[draft,{id:'gid://shopify/Product/2',status:'ARCHIVED',vendor:'AI BUYER'}];
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({data:{products:{nodes,pageInfo:{hasNextPage:false}}}})}));
 const req={method:'GET',headers:{authorization:'Bearer admin'}};
 const first=res();await audit(req,first);
 assert.equal(first.body.allDraftsReady,true);assert.equal(first.body.archivedCount,1);assert.equal(first.body.totalIssues,0);assert.equal(first.body.products.length,1);assert.deepEqual(first.body.issueSummary,[]);
 nodes.push({...draft,id:'gid://shopify/Product/3',status:'ACTIVE'});
 const second=res();await audit(req,second);
 assert.equal(second.body.allDraftsReady,false);assert.equal(second.body.nonDraftCount,1);assert.equal(second.body.totalIssues,1);
 assert.deepEqual(second.body.issueSummary,[{reason:'下書きではありません',productCount:1}]);
 nodes=[draft,{id:'gid://shopify/Product/4',status:'ARCHIVED',vendor:'Unexpected'}];
 const third=res();await audit(req,third);
 assert.equal(third.body.allDraftsReady,false);assert.equal(third.body.archivedCount,0);
});

test('delivery copy distinguishes arrival from dispatch and returns',async()=>{
  const {default:vm}=await import('node:vm');
  const source=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
  const context=vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('const VERSION'),source.indexOf('export default')),context);
  for(const copy of ['発送後５〜８営業日でお届けします。','到着目安：約2週間です。','こちらの商品は海外から発送します。日本へのお届けは、発送後4〜7日が目安です。ご注文から発送までの準備期間は別途かかります。']){
    assert.equal(context.hasDeliveryEstimate(copy),true,copy);
  }
  for(const copy of ['ご注文後3日以内に発送。','到着後7日以内に返品可能。','お届け目安：未定。','配送日数：8〜5日。','日本へのお届けは、発送後7〜4日が目安です。','発送準備は、注文後4〜7日が目安です。']){
    assert.equal(context.hasDeliveryEstimate(copy),false,copy);
  }
});

test('inventory safety rejects untracked, unknown and overselling variants',async()=>{
  const {default:vm}=await import('node:vm');
  const s=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
  const c=vm.createContext({});
  vm.runInContext(s.slice(s.indexOf('const VERSION'),s.indexOf('export default')),c);
  const product={status:'DRAFT',vendor:'ODDLY',variants:{nodes:[{sku:'123',price:'100',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}]}};
  const safe=c.assess(product).reasons;
  assert.ok(!safe.some(x=>x.includes('在庫')));
  for(const tracked of [false,undefined,null]){
    product.variants.nodes[0].inventoryItem.tracked=tracked;
    assert.ok(c.assess(product).reasons.includes('在庫追跡が無効または未確認'));
  }
  product.variants.nodes[0].inventoryItem.tracked=true;
  for(const policy of ['CONTINUE',undefined]){
    product.variants.nodes[0].inventoryPolicy=policy;
    assert.ok(c.assess(product).reasons.includes('在庫切れ時の販売禁止が未確認'));
  }
});


test('prelaunch audit requires bounded ad-cost and return-reserve assumptions',()=>{
 const source=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 assert.match(source,/広告費想定未設定または不正/);
 assert.match(source,/返品・返金引当未設定または不正/);
 assert.match(source,/ad_cost_per_order_jpy/);
 assert.match(source,/return_reserve_per_order_jpy/);
});


test('prelaunch audit blocks duplicate CJ variant IDs across Shopify drafts',()=>{
 const source=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 assert.match(source,/const bySku=new Map\(\)/);
 assert.match(source,/row\.status!=='DRAFT'/);
 assert.match(source,/group\.length<2/);
 assert.match(source,/row\.ready=false/);
 assert.match(source,/CJバリエーションIDが他の商品と重複しています/);
});


test('duplicate CJ variant IDs block both otherwise-ready drafts',async t=>{
 const prev={...process.env};
 Object.assign(process.env,{AI_BUYER_ADMIN_KEY:'admin',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token'});
 t.after(()=>{for(const k of Object.keys(process.env))if(!(k in prev))delete process.env[k];Object.assign(process.env,prev)});
 const product=id=>({
  id:'gid://shopify/Product/'+id,title:'日本語商品'+id,description:'日本語の商品説明。お届け目安：発送後5〜8営業日。',handle:'product-'+id,status:'DRAFT',vendor:'ODDLY',tags:[],
  variants:{nodes:[{sku:'1234567890123456',price:'2980',inventoryPolicy:'DENY',inventoryItem:{tracked:true}}],pageInfo:{hasNextPage:false}},
  media:{nodes:[{image:{url:'https://example.com/item.jpg'}}],pageInfo:{hasNextPage:false}},
  metafields:{nodes:[{key:'adps_audience',value:'一般消費者'},{key:'adps_summary',value:'商品要約'},{key:'adps_why',value:'選定理由'},{key:'shipping_price_jpy',value:'500'},{key:'shipping_country',value:'JP'},{key:'return_days',value:'7'},{key:'ad_cost_per_order_jpy',value:'800'},{key:'return_reserve_per_order_jpy',value:'200'}],pageInfo:{hasNextPage:false}}
 });
 const nodes=[product(1),product(2)];
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({data:{products:{nodes,pageInfo:{hasNextPage:false,endCursor:null}}}})}));
 const response=res();await audit({method:'GET',headers:{authorization:'Bearer admin'}},response);
 assert.equal(response.code,200);
 assert.equal(response.body.readyDrafts,0);
 assert.equal(response.body.blockedDrafts,2);
 assert.equal(response.body.allDraftsReady,false);
 assert.ok(response.body.products.every(p=>p.reasons.includes('CJバリエーションIDが他の商品と重複しています')));
 assert.deepEqual(response.body.issueSummary,[{reason:'CJバリエーションIDが他の商品と重複しています',productCount:2}]);

 // A second variant on a held product must also block its matching draft.
 nodes[1].variants.nodes.unshift({...nodes[1].variants.nodes[0],sku:'987654321099'});
 for(const more of [false,true]){
  nodes[1].variants.pageInfo.hasNextPage=more;
  const result=res();await audit({method:'GET',headers:{authorization:'Bearer admin'}},result);
  assert.equal(result.body.readyDrafts,0);
  assert.ok(result.body.products.every(p=>p.reasons.includes('CJバリエーションIDが他の商品と重複しています')));
 }
});

test('review diagnostics distinguish variant, sale, Japan freight, transit and dispatch holds',()=>{
 const src=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 const check=Function(src.slice(src.indexOf('const jp='),src.indexOf('export default'))+';return candidateIssues')();
 const sku='2608251152131634500',supplierSku='CJMY200580807GT',option='Set';
 const quote={supplierSku,option,candidateVid:sku,origin:'CN',destination:'JP',quantity:1,shippingUsd:6.69,method:'CJPacket Ordinary',transitEstimate:'4-5'};
 const profit={vid:sku,saleJpy:3800,stockAndDispatchOnHold:true};
 const run=(q={},p={},copy='発送後4〜5日が目安です')=>check({candidate_supplier_sku:supplierSku,adps_candidate_review:JSON.stringify({supplierSku,option,latestVariantAudit:{...quote,...q},latestProfitAudit:{...profit,...p},trackingConfirmed:false})},{sku,price:'3800'},copy);
 assert.deepEqual(run(),['日本向けの配送追跡が未確認です','追加料金の有無が未確認です','工場からの補充日数と発送可否が未確認です']);
 for(const change of [{candidateVid:Number(sku)},{option:'Blue'},{supplierSku:'other'},{destination:'US'},{quantity:2},{shippingUsd:null},{transitEstimate:'5-4'}])assert.equal(run(change).length,4);
 assert.equal(run({},{saleJpy:3900,vid:'other'}).length,5);
 assert.equal(run({},{},'発送後4〜7日が目安です').length,4);
 assert.deepEqual(check({adps_candidate_review:'{'},{},''),['CJの審査記録を読み取れません']);
});

test('missing dispatch confirmation remains on hold even after review tag removal',()=>{
 const src=readFileSync(new URL('../lib/routes/prelaunch-product-audit.js',import.meta.url),'utf8');
 const {candidateIssues,assess}=Function(src.slice(src.indexOf('const jp='),src.indexOf('export default'))+';return {candidateIssues,assess}')();
 const sku='2608251152131634500',supplierSku='CJMY200580807GT',option='Set';
 const record={supplierSku,option,trackingConfirmed:true,extraFeesConfirmed:true,
  latestVariantAudit:{supplierSku,option,candidateVid:sku,origin:'CN',destination:'JP',quantity:1,shippingUsd:6.69,method:'CJPacket Ordinary',transitEstimate:'4-5'},
  latestProfitAudit:{vid:sku,saleJpy:3800}};
 const check=(hold)=>candidateIssues({candidate_supplier_sku:supplierSku,adps_candidate_review:JSON.stringify({...record,latestProfitAudit:{...record.latestProfitAudit,stockAndDispatchOnHold:hold}})},{sku,price:'3800'},'発送後4〜5日が目安です');
 for(const hold of [undefined,null,true,0,'false'])assert.ok(check(hold).includes('工場からの補充日数と発送可否が未確認です'));
 assert.deepEqual(check(false),[]);
 const p={tags:[],variants:{nodes:[{sku,price:'3800'}]},metafields:{nodes:[{key:'candidate_supplier_sku',value:supplierSku},{key:'adps_candidate_review',value:JSON.stringify(record)}]}};
 assert.ok(assess(p).reasons.includes('工場からの補充日数と発送可否が未確認です'));
 p.metafields.nodes=p.metafields.nodes.slice(0,1);
 assert.ok(assess(p).reasons.includes('CJの審査記録を読み取れません'));
 p.tags=['販売審査中'];p.metafields.nodes=[];p.variants.nodes=[{sku:''}];
 assert.ok(assess(p).reasons.includes('CJの審査記録を読み取れません'));
});
