import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import handler from '../lib/routes/preview-profit-audit.js';

const html=readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const summary=Function(html.slice(html.indexOf('function marginReviewSummary'),html.indexOf('async function run(onlyPending'))+';return marginReviewSummary')();
const row={ok:true,title:'バッグ',freightReferenceZip:'1000001',supplierQuoteVerified:true,cjFreightVerified:true,assumptionsReady:true,estimatedMarginTier:25,cjStockVerified:true,stockCandidateEligible:true,reviewHolds:[],marginBuffer25Jpy:0};
test('rank additional costs including zero while separating held drafts',()=>{
 const s=summary([{...row,title:'マグ',marginBuffer25Jpy:5},row,{...row,title:'知育',reviewHolds:['大型送料要確認','要安全確認']},{...row,title:'電動',voltageHold:true},{...row,title:'未照合',reviewHolds:undefined}]);
 assert.match(s,/通過 2件 ／ 保留 3件/);
 assert.match(s,/バッグ　0円\nマグ　5円/);
 assert.match(s,/知育（大型送料要確認・要安全確認）/);
 assert.match(s,/電動（日本100V適合未確認）/);
 assert.match(s,/未照合（審査タグ未確認）/);
});
test('unknown costs, inventory and lower margins never inflate the 25% shortlist',()=>{
 for(const patch of [{freightReferenceZip:null},{supplierQuoteVerified:false},{cjFreightVerified:false},{assumptionsReady:false},{estimatedMarginTier:20}])assert.equal(summary([{...row,...patch}]),'');
 for(const patch of [{cjStockVerified:false},{stockCandidateEligible:false},{marginBuffer25Jpy:null}])assert.match(summary([{...row,...patch}]),/通過 0件/);
});
test('single item retry catches a conflicting secondary SKU before CJ or FX requests',async t=>{
 const before={...process.env};
 Object.assign(process.env,{VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'safety-gate-20261024',AI_BUYER_ADMIN_KEY:'fixture',SHOPIFY_ALLOWED_SHOP_DOMAIN:'test.myshopify.com',SHOPIFY_ADMIN_ACCESS_TOKEN:'token'});
 t.after(()=>{process.env=before});
 const vid='1637037130838978560';
 const nodes=[[vid],['1234567890123456',vid]].map((skus,i)=>({id:'gid://shopify/Product/'+(i+1),variants:{pageInfo:{hasNextPage:false},nodes:skus.map(sku=>({sku}))}}));
 let calls=0;
 t.mock.method(globalThis,'fetch',async url=>{
  assert.match(url,/test\.myshopify\.com/);
  const data=++calls===1?{shop:{myshopifyDomain:'test.myshopify.com',currencyCode:'JPY'}}:{products:{nodes,pageInfo:{hasNextPage:false}}};
  return {ok:true,json:async()=>({data})};
 });
 const res={setHeader(){},status(code){this.code=code;return this},json(body){this.body=body}};
 await handler({method:'GET',headers:{authorization:'Bearer fixture'},query:{vid}},res);
 assert.equal(res.code,409);assert.equal(res.body.rows[0].reason,'duplicate-cj-variant-id');assert.equal(calls,2);
});
