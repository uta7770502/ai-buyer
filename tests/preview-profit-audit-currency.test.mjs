import {supplierPriceCurrency} from '../lib/cj-supplier-currency.js';
import {lowestFreightQuote,matchSupplierVariant,quoteForSavedJapanMethod} from '../lib/routes/preview-profit-audit.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const route=readFileSync(new URL('../lib/routes/preview-profit-audit.js',import.meta.url),'utf8');
test('read-only CJ cost audit rejects missing or non-USD supplier currency',()=>{
 assert.ok(route.includes("declaredSupplierCurrency!=='USD'"));
 assert.ok(route.includes('supplierPriceCurrency(d)'));
 assert.equal(supplierPriceCurrency({variantSellPrice:3}),'USD');
 assert.equal(supplierPriceCurrency({sellPrice:3}),'');
 assert.equal(supplierPriceCurrency({variantSellPrice:3,currency:'JPY'}),'JPY');
 assert.equal(supplierPriceCurrency({variantSellPrice:3,currency:'USD',currencyCode:'EUR'}),'');
 assert.equal(supplierPriceCurrency({sellPrice:3},{currency:' usd '}),'USD');
});
test('read-only CJ freight audit accepts documented USD quotes with omitted currency metadata',()=>{
 for (const metadata of [{}, {currency:'USD'}, {currencyCode:' usd '}]) {
   assert.equal(lowestFreightQuote([{...metadata, logisticPrice:'2.50'}]).usd,2.5);
 }
 for (const quote of [{logisticPrice:0},{logisticPrice:-1},{currency:'EUR', logisticPrice:1}, {currency:'USD', currencyCode:'JPY', logisticPrice:1}, {logisticPrice:[1]}]) {
   assert.equal(lowestFreightQuote([quote]),null);
 }
 assert.match(route,/contributionMarginVerified=false,finalProfitVerified=false/);
});

test('audit exposes per-SKU source evidence and never promotes quotes to final profit',()=>{
 for(const fragment of ["settledCostVerified:false","paymentFees:{source:'shopify-metafield-assumptions',verified:false}","recommendationEligible:false","finalProfitEvidenceReady:false","profitEvidence,supplierQuoteVerified:true"])assert.ok(route.includes(fragment),fragment);
});

test('aggregate audit never labels supplier quotes as settled costs',()=>{
 for(const fragment of ['supplierQuoteChecked:','settledSupplierCostVerified:0','shopifyPaymentFeesVerified:0','finalProfitEvidenceReady:false','supplierQuoteVerified:true'])assert.ok(route.includes(fragment),fragment);
});

test('preflight is read-only and does not claim profit evidence readiness',()=>{
 for(const fragment of ["req.query?.preflight==='1'","shopifyDraftQueryVerified:false","cjAuthenticationVerified:false","readyForVerifiedProfit:false"])assert.ok(route.includes(fragment),fragment);
 assert.ok(route.indexOf("req.query?.preflight==='1'")>route.indexOf("Admin authorization required"));
});

test('audit reads approved margin exception from server Redis but never marks final economics verified',()=>{
 for(const fragment of ["import {loadMarginException} from '../server-margin-exception.js'","await loadMarginException(vid)","storedMarginException.threshold===estimatedMarginTier","marginExceptionApproved","launchEconomicsEligible:false","contributionMarginVerified=false,finalProfitVerified=false"])assert.ok(route.includes(fragment),fragment);
});

test('profit audit exposes fee-inclusive 30/25/20 price scenarios without launch approval',()=>{
 for(const fragment of ['requiredSalePriceByMargin','scenarioInputsReady','configuredFeeRate/100-target/100','plannedAds+returnReserve','Math.ceil(price*configuredFeeRate/100+configuredFixedFee+configuredPlatformFee)','launchEconomicsEligible:false'])assert.ok(route.includes(fragment),fragment);
});

test('payment assumptions reject unsafe rates and non-integer fee budgets',()=>{
 for(const fragment of ['configuredFeeRate<70','Number.isSafeInteger(configuredFixedFee)','Number.isSafeInteger(configuredPlatformFee)','Number.isSafeInteger(plannedAds)','Number.isSafeInteger(returnReserve)','Number.isSafeInteger(auditShippingJpy)'])assert.ok(route.includes(fragment),fragment);
 assert.ok(route.includes("paymentFeeSource:'shopify-metafield-assumptions-not-verified'"));
});

test('preflight checks authenticated Shopify shop currency without claiming fee verification',()=>{
 assert.ok(route.includes("shopData?.shop?.currencyCode==='JPY'"));
 assert.ok(route.includes("shopData?.shop?.myshopifyDomain===auth.shop"));
 assert.ok(route.includes('checks.shopifyCurrencyJpyVerified=false'));
 assert.ok(route.includes('shopifyPaymentFeeSourceConfigured:false'));
 assert.ok(route.includes('readyForVerifiedProfit:false'));
});

test('full draft profit audit refuses foreign-currency or mismatched shops before querying products',()=>{
 const guard=route.indexOf("if(shopInfo?.shop?.currencyCode!=='JPY'||shopInfo?.shop?.myshopifyDomain!==auth.shop)");
 const query=route.indexOf('const data=await gql(endpoint,auth.token,query,{first:100})');
 assert.ok(guard>0&&query>guard);
 assert.ok(route.includes("Shopify店舗または通貨が一致しないため利益監査を停止しました"));
});

test('transit estimate belongs only to the priced shipping method',()=>{
 const fast={logisticName:'Fast',logisticAging:'2-3',logisticPrice:5};
 const cheap={logisticName:'Standard',logisticPrice:3};
 assert.deepEqual(lowestFreightQuote([fast,cheap]),{usd:3,method:'Standard',transitEstimate:''});
 assert.equal(lowestFreightQuote([fast,{...cheap,logisticAging:'6-10'}]).transitEstimate,'6-10');
});

test('supplier labels are bound to the exact VID without rounding long identifiers',()=>{
 const vid='1416372414316679168';
 const data={vid,variantSku:' TEST ',variantKey:'Blue',variantNameEn:'Cup'};
 assert.deepEqual(matchSupplierVariant(vid,data),{vid,sku:'TEST',option:'Blue',name:'Cup'});
 assert.equal(matchSupplierVariant(vid,{...data,vid:'1416372414316679169'}),null);
 assert.equal(matchSupplierVariant(String(Number(vid)),{...data,vid:Number(vid)}),null);
 assert.equal(matchSupplierVariant(vid,null),null);
});

test('saved Japan method uses its own current variant quote',()=>{
 const vid='1416372414316679168';
 const saved={shopifySku:vid,origin:'CN',destination:'JP',quantity:1,method:'Special'};
 const options=[{logisticName:'Other',logisticPrice:1,logisticAging:'30-40'},{logisticName:'Special',logisticPrice:5,logisticAging:'6-12'}];
 const compare=(input,rows=options)=>quoteForSavedJapanMethod(JSON.stringify(input),vid,rows);
 assert.deepEqual(compare(saved),{method:'Special',quote:{usd:5,method:'Special',transitEstimate:'6-12'}});
 assert.deepEqual(compare(saved,options.slice(0,1)),{method:'Special',quote:null});
 for(const change of [{destination:'US'},{origin:'US'},{quantity:2},{shopifySku:'other'}])assert.equal(compare({...saved,...change}),null);
 const raw=JSON.stringify({...saved,weightGrams:250,dimensionsCm:[18,8,8]});
 const variant={vid,variantWeight:'250',variantLength:80,variantWidth:180,variantHeight:80};
 assert.equal(quoteForSavedJapanMethod(raw,vid,options,variant).measurementsMatch,true);
 assert.equal(quoteForSavedJapanMethod(raw,vid,options,{...variant,variantWeight:300}).measurementsMatch,false);
 assert.equal(quoteForSavedJapanMethod(raw,vid,options,{...variant,variantHeight:null}).measurementsMatch,undefined);
 assert.equal(quoteForSavedJapanMethod('invalid',vid,options),null);
});

import {japanFreightRequest,marginBufferJpy} from '../lib/routes/preview-profit-audit.js';
test('Tokyo freight scenario only uses the reference postcode and one exact VID',()=>{
 const vid='1641339380621119488';
 const base={startCountryCode:'CN',endCountryCode:'JP',products:[{quantity:1,vid}]};
 assert.deepEqual(japanFreightRequest(vid,true),{...base,zip:'1000001'});
 for(const input of [undefined,false,'1234567'])assert.deepEqual(japanFreightRequest(vid,input),base);
 assert.ok(route.includes('JSON.stringify(japanFreightRequest(vid,tokyoReference))'));
});
test('25% cost buffer uses whole yen, including a shortfall or an unverified result',()=>{
 assert.equal(marginBufferJpy(2100,528),3);
 assert.equal(marginBufferJpy(2100,525),0);
 assert.equal(marginBufferJpy(2101,525),-1);
 assert.equal(marginBufferJpy(2400,573),-27);
 for(const p of [null,undefined,NaN,1.1])assert.equal(marginBufferJpy(2100,p),null);
});
