import {partitionDrafts,candidateIdentity} from '../cj-review-catalog.js';
import {supplierPriceCurrency} from '../cj-supplier-currency.js';
import { issueStockEvidence } from '../stock-audit-evidence.js';
import crypto from 'node:crypto';
import {getShopifyAuthContext} from '../shopify-auth-context.js';
import {getUsdJpyRate} from '../server-fx.js';
import {validateChinaVariantStock, classifyCJAvailability} from '../cj-stock-validation.js';
import {loadMarginException} from '../server-margin-exception.js';

const BASE='https://developers.cjdropshipping.com/api2.0/v1';
const VERSION='2026-10';
const TIMEOUT=10000;
const delay=ms=>new Promise(r=>setTimeout(r,ms));

async function token(){
  if(process.env.CJ_ACCESS_TOKEN)return process.env.CJ_ACCESS_TOKEN;
  const apiKey=String(process.env.CJ_API_KEY||'');
  if(!apiKey)throw Error('CJ_API_KEY is not configured');
  const r=await fetch(BASE+'/authentication/getAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apiKey}),signal:AbortSignal.timeout(TIMEOUT)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok||j.result!==true||!j.data?.accessToken)throw Error('CJ auth failed');
  return j.data.accessToken;
}
async function gql(endpoint,access,query,variables={}){
  const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':access},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(TIMEOUT)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok||j?.errors?.length||!j?.data)throw Error('Shopify query failed');
  return j.data;
}
function money(v){
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s=String(v).trim();
  if(!/^\d+(?:\.\d+)?$/.test(s))return null;
  const n=Number(s);return Number.isFinite(n)&&n>=0?n:null;
}
export function matchSupplierVariant(requestedVid, data){
  const returnedVid=data?.vid??data?.id??data?.variantId;
  if(typeof returnedVid!=='string'&&!Number.isSafeInteger(returnedVid))return null;
  if(String(returnedVid)!==requestedVid)return null;
  const label=value=>typeof value==='string'?value.trim().slice(0,160):'';
  return {vid:requestedVid,sku:label(data.variantSku),option:label(data.variantKey),name:label(data.variantNameEn)};
}
// Only display the exact reviewed variant, never a parent product's default photo.
export function reviewedPhoto(raw,sku,vid,variant){
  let review;
  try{review=JSON.parse(raw);}catch{return null;}
  const audit=review?.latestVariantAudit;
  if(!sku||!review?.option||!review.pid||!audit||audit.candidateVid!==vid||
     review.supplierSku!==sku||audit.supplierSku!==sku||audit.option!==review.option||
     variant?.vid!==vid||variant.pid!==review.pid||variant.variantSku!==sku||
     variant.variantKey!==review.option||typeof variant.variantImage!=='string')return null;
  try{
    const url=new URL(variant.variantImage);
    if(!['https://oss-cf.cjdropshipping.com','https://cf.cjdropshipping.com','https://oss.cjdropshipping.com'].includes(url.origin)||
       url.username||url.password||url.search||url.hash||!/[.](png|jpe?g|webp)$/i.test(url.pathname))return null;
    return url.href;
  }catch{return null;}
}
// Only the preview batch requests the fixed Tokyo reference destination.
// Never forward arbitrary/customer postal data or change the country-wide audit.
export function japanFreightRequest(vid,tokyoReference){
  return {startCountryCode:'CN',endCountryCode:'JP',...(tokyoReference===true?{zip:'1000001'}:{}),products:[{quantity:1,vid}]};
}
export function marginBufferJpy(sale,profit){
  if(!Number.isSafeInteger(sale)||sale<=0||!Number.isSafeInteger(profit))return null;
  const buffer=profit-Math.ceil(sale/4);
  return Number.isSafeInteger(buffer)?buffer:null;
}
export function lowestFreightQuote(options){
 let best=null;
 for(const option of options){
  const currencies=[option?.currency,option?.currencyCode,option?.priceCurrency].filter(v=>v!=null&&v!=='');
  if(!currencies.every(v=>typeof v==='string'&&v.trim().toUpperCase()==='USD'))continue;
  const usd=money(option?.totalPostageFee??option?.logisticPrice);
  if(usd===null||usd<=0||(best&&usd>=best.usd))continue;
  const estimate=option.logisticAging;
  best={usd,method:typeof option.logisticName==='string'?option.logisticName.trim().slice(0,100):'',
   transitEstimate:typeof estimate==='string'&&estimate.trim().length<=80?estimate.trim():''};
 }
 return best;
}
// This is a quote for the candidate service, not a fulfillment selection.
export function quoteForSavedJapanMethod(raw, vid, options, variant){
  let saved;
  try { saved=JSON.parse(raw); } catch { return null; }
  if(saved?.shopifySku!==vid || saved.origin!=='CN' || saved.destination!=='JP' ||
     saved.quantity!==1 || typeof saved.method!=='string' || !saved.method.trim())return null;
  const method=saved.method.trim();
  const matches=options.filter(option=>typeof option?.logisticName==='string' && option.logisticName.trim()===method);
  const comparison={method,quote:lowestFreightQuote(matches)};
  if(variant?.vid!==vid)return comparison;
  const dimensions=[variant.variantLength,variant.variantWidth,variant.variantHeight].map(money);
  const weight=money(variant.variantWeight);
  if(weight>0 && dimensions.every(n=>n>0) && saved.weightGrams>0 &&
     Array.isArray(saved.dimensionsCm) && saved.dimensionsCm.length===3 &&
     saved.dimensionsCm.every(n=>Number.isFinite(n)&&n>0)){
    const ordered=values=>values.slice().sort((a,b)=>a-b);
    const expected=ordered(saved.dimensionsCm.map(cm=>Math.round(cm*10)));
    comparison.measurementsMatch=weight===saved.weightGrams && ordered(dimensions).every((mm,i)=>mm===expected[i]);
  }
  return comparison;
}
// Read-only price guidance. Existing ad/return reserves remain fixed yen amounts;
// these scenarios never approve a price, a SKU exception, or publication.
export function makeDraftPriceGuidance({salePriceJpy,shippingJpy,paymentFeeJpy,adCostJpy,returnReserveJpy,targetPrices,estimatedMarginTier,approvedExceptionTier}={}){
 const costs=[shippingJpy,paymentFeeJpy,adCostJpy,returnReserveJpy];
 if(!Number.isSafeInteger(salePriceJpy)||salePriceJpy<=0||!costs.every(x=>Number.isSafeInteger(x)&&x>=0)||!Number.isSafeInteger(costs.reduce((a,b)=>a+b,0)))return null;
 const availableBeforeSupplier=salePriceJpy-costs.reduce((a,b)=>a+b,0);
 const maximumSupplierCostByMargin=Object.fromEntries([30,25,20,15].map(target=>{
  const requiredProfit=Number((BigInt(salePriceJpy)*BigInt(target)+99n)/100n);
  return [String(target),Math.max(0,availableBeforeSupplier-requiredProfit)];
 }));
 const validPrice=n=>Number.isSafeInteger(n)&&n>0;
 const tier=estimatedMarginTier===25?25:[20,15].includes(estimatedMarginTier)&&approvedExceptionTier===estimatedMarginTier?estimatedMarginTier:25;
 const minimumPrice=targetPrices?.[String(tier)];
 return {estimateOnly:true,priceChangeAuthorized:false,publicationApproved:false,reserveModel:'fixed-yen-assumptions',preferredTier:tier,maximumSupplierCostByMargin,
 proposedPriceJpy:validPrice(minimumPrice)?Math.max(salePriceJpy,minimumPrice):null,
 action:!validPrice(minimumPrice)?'review_costs':salePriceJpy>=minimumPrice?'keep_current_price':'review_price_increase'};
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET')return res.status(405).json({ok:false,error:'Method not allowed'});
  const allowed=process.env.VERCEL_ENV==='preview'&&['safety-gate-20261024','fix/prelaunch-audit-timeout-20261123'].includes(process.env.VERCEL_GIT_COMMIT_REF);
  if(!allowed)return res.status(404).json({ok:false});
  const admin=String(process.env.AI_BUYER_ADMIN_KEY||'');
  if(!admin)return res.status(503).json({ok:false,error:'Preview admin key missing'});
  // Require the caller's admin bearer token. Never authenticate using a server-generated header.
  const provided=String(req.headers?.authorization||'');
  const expected='Bearer '+admin;
  const actualBytes=Buffer.from(provided),expectedBytes=Buffer.from(expected);
  if(actualBytes.length!==expectedBytes.length||!crypto.timingSafeEqual(actualBytes,expectedBytes))return res.status(401).json({ok:false,error:'Admin authorization required'});
  const auth=await getShopifyAuthContext(req);
  if(!auth.ok)return res.status(auth.status).json({ok:false,error:auth.error});
  try{
    const endpoint='https://'+auth.shop+'/admin/api/'+VERSION+'/graphql.json';
    const query=`query ProfitAuditProducts($first:Int!){
      products(first:$first,query:"status:draft AND (vendor:ODDLY OR vendor:\\"AI BUYER\\")"){
        pageInfo{hasNextPage}
        nodes{
          id title status vendor tags
          candidate:metafield(namespace:"custom",key:"candidate_supplier_sku"){value}
          variants(first:2){pageInfo{hasNextPage} nodes{id sku price}}
          metafields(first:30,namespace:"custom"){pageInfo{hasNextPage} nodes{key value}}
        }
      }
    }`;
    if(req.query?.preflight==='1'){
      const checks={shopifySessionVerified:true,shopifyDraftQueryVerified:false,cjAuthenticationVerified:false,settledSupplierCostSourceConfigured:false,shopifyPaymentFeeSourceConfigured:false};
      try{
        const shopData=await gql(endpoint,auth.token,'query { shop { currencyCode myshopifyDomain } }');
        checks.shopifyCurrencyJpyVerified=shopData?.shop?.currencyCode==='JPY'&&shopData?.shop?.myshopifyDomain===auth.shop;
      }catch{checks.shopifyCurrencyJpyVerified=false}
      try{await gql(endpoint,auth.token,query,{first:1});checks.shopifyDraftQueryVerified=true;}catch{}
      try{await token();checks.cjAuthenticationVerified=true;}catch{}
      return res.status(200).json({ok:true,readOnly:true,preflight:true,checks,readyForVerifiedProfit:false,reason:'確定仕入原価と実決済手数料の検証済みデータソースが未接続です'});
    }
    // Prices and payment fees are denominated in JPY; refuse to calculate
    // any provisional margin if the connected shop uses another currency.
    const shopInfo=await gql(endpoint,auth.token,'query { shop { currencyCode myshopifyDomain feeRate:metafield(namespace:"custom",key:"payment_fee_rate_percent"){value} fixedFee:metafield(namespace:"custom",key:"payment_fixed_fee_jpy"){value} platformFee:metafield(namespace:"custom",key:"platform_fee_per_order_jpy"){value} } }');
    if(shopInfo?.shop?.currencyCode!=='JPY'||shopInfo?.shop?.myshopifyDomain!==auth.shop)
      return res.status(409).json({ok:false,readOnly:true,error:'Shopify店舗または通貨が一致しないため利益監査を停止しました'});
    const data=await gql(endpoint,auth.token,query,{first:100});
    let products=data?.products?.nodes;
    if(!Array.isArray(products)||data.products.pageInfo?.hasNextPage!==false||products.length===0||products.length>100||products.some(p=>!p||typeof p.id!=='string'||!/^gid:\/\/shopify\/Product\/\d+$/.test(p.id))||new Set(products.map(p=>p.id)).size!==products.length)return res.status(409).json({ok:false,error:'Shopify profit audit incomplete'});
    if(req.query?.catalogOnly==='1'){
      if(req.query?.reviewMode==='1'){
        const part=partitionDrafts(products);
        if(!part)return res.status(409).json({ok:false,readOnly:true,error:'下書きの識別情報が不完全または重複しています'});
        const {ready,pending}=part;
        if(req.query?.candidateId!==undefined){
          const item=pending.find(p=>p.id===req.query.candidateId);
          if(!item)return res.status(404).json({ok:false,readOnly:true});
          const headers={'CJ-Access-Token':await token()};
          const identity=await candidateIdentity(item,ready,{base:BASE,headers});
          const estimate=identity&&req.query?.quote==='tokyo'?await reviewJapanQuote(item,identity,headers):null;
          return res.status(200).json({ok:true,readOnly:true,...item,identity,estimate,publicationApproved:false});
        }
        if(pending.length){
          const rows=ready.map(p=>({sku:p.variants.nodes[0].sku}));
          return res.status(200).json({ok:true,readOnly:true,catalogComplete:false,partialAudit:true,
            draftCount:products.length,targetCount:rows.length,rows,pending,publicationApproved:false});
        }
      }
      const rows=products.map(p=>{
        const v=p.variants?.nodes;
        if(p.status!=='DRAFT'||!['ODDLY','AI BUYER'].includes(p.vendor)||p.variants?.pageInfo?.hasNextPage!==false||!Array.isArray(v)||v.length!==1||!/^\d{10,25}$/.test(String(v[0]?.sku||'').trim()))return null;
        return {sku:String(v[0].sku).trim()};
      });
      if(rows.some(r=>!r)||new Set(rows.map(r=>r.sku)).size!==products.length)return res.status(409).json({ok:false,readOnly:true,error:'下書き商品のSKU一覧が不完全です'});
      return res.status(200).json({ok:true,readOnly:true,catalogComplete:true,targetCount:rows.length,rows});
    }
    // Count the complete draft catalog before narrowing a retry to one VID.
    const skuCounts=new Map();
    for(const product of products){
      const variants=product.variants;
      if(!Array.isArray(variants?.nodes)||variants.pageInfo?.hasNextPage!==false)
        return res.status(409).json({ok:false,readOnly:true,error:'バリエーションの一覧が不完全です'});
      for(const variant of variants.nodes){
        const sku=String(variant?.sku||'').trim();
        if(sku)skuCounts.set(sku,(skuCounts.get(sku)||0)+1);
      }
    }
    const requestedSku=String(req.query?.vid||req.query?.sku||'').trim();
    if(requestedSku){
      if(skuCounts.get(requestedSku)>1)return res.status(409).json({ok:false,readOnly:true,
        rows:[{sku:requestedSku,ok:false,reason:'duplicate-cj-variant-id'}]});
      products=products.filter(p=>String(p?.variants?.nodes?.[0]?.sku||'').trim()===requestedSku);
      if(products.length!==1)return res.status(404).json({ok:false,readOnly:true,error:'Managed draft not found for requested SKU'});
    }
    const fx=await getUsdJpyRate();
    if(fx.verified!==true)return res.status(503).json({ok:false,error:'USD/JPY rate unavailable'});
    const cj=await token(),rows=[];
    for(const p of products){
      const variants=p?.variants?.nodes||[];
      const meta=Object.fromEntries((p?.metafields?.nodes||[]).map(x=>[x.key,String(x.value??'').trim()]));
      if(p.status!=='DRAFT'||!['ODDLY','AI BUYER'].includes(p.vendor)||p.variants?.pageInfo?.hasNextPage||p.metafields?.pageInfo?.hasNextPage||variants.length!==1){
        rows.push({title:p?.title||'',sku:String(variants[0]?.sku||''),ok:false,reason:'shopify-product-unverified'});continue;
      }
      const v=variants[0],vid=String(v.sku||'').trim(),sale=money(v.price),shipping=money(meta.shipping_price_jpy); let plannedAds=money(meta.ad_cost_per_order_jpy),returnReserve=money(meta.return_reserve_per_order_jpy);
      if(vid&&skuCounts.get(vid)>1){
        rows.push({title:p.title,sku:vid,ok:false,reason:'duplicate-cj-variant-id'});continue;
      }
      if(!/^\d{10,25}$/.test(vid)||sale===null||sale<=0){
        rows.push({title:p.title,sku:vid,ok:false,reason:'price-or-variant-unverified'});continue;
      }
      const u=new URL(BASE+'/product/variant/queryByVid');u.searchParams.set('vid',vid);
      const rr=await fetch(u,{headers:{'CJ-Access-Token':cj},signal:AbortSignal.timeout(TIMEOUT)});
      const jj=await rr.json().catch(()=>({})),d=jj?.data;
      const raw=d?.variantSellPrice??d?.sellPrice??d?.price;
      const usd=money(raw);
      const declaredSupplierCurrency=supplierPriceCurrency(d);
      const supplierVariant=rr.ok&&jj.result===true?matchSupplierVariant(vid,d):null;
      if(supplierVariant&&p.candidate?.value){
        supplierVariant.reviewPhoto=reviewedPhoto(meta.adps_candidate_review,p.candidate.value,vid,d);
      }
      if(!supplierVariant||usd===null||usd<=0||declaredSupplierCurrency!=='USD'){
        rows.push({
          title:p.title,sku:vid,ok:false,reason:'cj-cost-unverified',supplierVariant,
          diagnostic:{
            httpStatus:rr.status,
            cjResult:jj.result===true?'true':jj.result===false?'false':'missing',
            returnedVid:String(d?.vid??d?.id??d?.variantId??'').slice(0,40)||null,
            requestedVid:vid,
            rawPricePresent:raw!==undefined&&raw!==null,
            parsedPriceValid:usd!==null&&usd>0,
            declaredSupplierCurrency:declaredSupplierCurrency||null,
            currencyFieldPresent:Boolean(d&&(d.currency!==undefined||d.currencyCode!==undefined||d.priceCurrency!==undefined)),
            dataPresent:Boolean(d)
          }
        });await delay(1200);continue;
      }
      // Independent read-only stock check: distinguish CJ-managed inventory from factory replenishment.
      let cjStockVerified=false,cjStockAvailable=false,cjStockQuantity=null,cjStockReason='cj-stock-unavailable';
      let factoryStockQuantity=null,stockCandidateEligible=false,requiresFactoryReplenishment=false,stockCandidateReason='unverified-cj-stock';
      try{
        await delay(1200);
        const su=new URL(BASE+'/product/stock/queryByVid');su.searchParams.set('vid',vid);
        const sr=await fetch(su,{headers:{'CJ-Access-Token':cj},signal:AbortSignal.timeout(TIMEOUT)});
        const sj=await sr.json().catch(()=>({}));
        const stock=sr.ok?validateChinaVariantStock(sj,vid):{ok:false,reason:sr.status===429?'cj-rate-limited':'cj-stock-http-error'};
        if(stock.ok){const availability=classifyCJAvailability(stock,5);cjStockVerified=true;cjStockQuantity=stock.total;cjStockAvailable=stock.total>=5;cjStockReason=cjStockAvailable?'cj-stock-at-least-five':'cj-stock-below-five';factoryStockQuantity=stock.factoryTotal;stockCandidateEligible=availability.recommendationEligible;requiresFactoryReplenishment=availability.requiresFactoryReplenishment;stockCandidateReason=availability.reason;}
        else cjStockReason=stock.reason;
      }catch{cjStockReason='cj-stock-fetch-failed'}
      // Fetch actual CJ freight quote for the exact variant and JP destination.
      // This is informational only until payment fees and all costs are verified.
      const tokyoReference=req.query?.destination==='tokyo-reference';
      let savedMethodComparison=null,freightOptions=[];
      let cjShippingOption=null,cjFreightJpy=null,cjFreightVerified=false,cjFreightReason='cj-freight-unavailable';
      try{
        await delay(1200);
        const fr=await fetch(BASE+'/logistic/freightCalculate',{
          method:'POST',headers:{'CJ-Access-Token':cj,'Content-Type':'application/json'},
          body:JSON.stringify(japanFreightRequest(vid,tokyoReference)),
          signal:AbortSignal.timeout(TIMEOUT)
        });
        const fj=await fr.json().catch(()=>({}));
        const options=Array.isArray(fj?.data)?fj.data:[];
        // Match the verified CJ freight route: the freight endpoint commonly omits
        // currency fields, while returning documented postage amounts in USD.
        // Reject an explicitly non-USD currency, but do not fail only because the
        // currency field is absent.
        if(fr.ok && fj.result===true && Array.isArray(fj.data)){
          freightOptions=options;
          savedMethodComparison=quoteForSavedJapanMethod(meta.adps_preliminary_jp_freight,vid,options,d);
        }
        const quote=lowestFreightQuote(options);
        if(!fr.ok) cjFreightReason=fr.status===429?'cj-freight-rate-limited':'cj-freight-http-'+fr.status;
        else if(fj.result!==true) cjFreightReason='cj-freight-api-rejected';
        else if(!options.length) cjFreightReason='cj-freight-no-options';
        else if(!quote) cjFreightReason='cj-freight-no-valid-usd-price';
        if(fr.ok&&fj.result===true&&quote&&Number.isFinite(fx.usdJpyRate)&&fx.usdJpyRate>0){
          cjFreightJpy=Math.ceil(quote.usd*fx.usdJpyRate);
          cjShippingOption=quote;
          cjFreightVerified=true;cjFreightReason='cj-jp-quote';
        }
      }catch{cjFreightReason='cj-freight-fetch-failed'}
      const costJpy=Math.ceil(usd*fx.usdJpyRate);
      // Use only the fresh CJ JP quote for estimates; never silently fall back to stored shipping.
      const auditShippingJpy=cjFreightVerified?cjFreightJpy:null;
      const grossProfit=auditShippingJpy===null?null:Math.round(sale-costJpy-auditShippingJpy);
      const margin=grossProfit===null?null:Math.round(grossProfit/sale*1000)/10;
      const scenarioMode=String(req.query?.scenario||'')==='1'&&requestedSku!==''; 
      const scenarioFeeRate=scenarioMode?money(req.query?.feeRatePercent):null;
      const scenarioFixedFee=scenarioMode?money(req.query?.fixedFeeJpy):null;
      const scenarioPlatformFee=scenarioMode?money(req.query?.platformFeeJpy):null;
      const scenarioAdCost=scenarioMode?money(req.query?.adCostJpy):null;
      const scenarioReturnReserve=scenarioMode?money(req.query?.returnReserveJpy):null;
      const configuredFeeRate=scenarioMode&&scenarioFeeRate!==null?scenarioFeeRate:(money(meta.payment_fee_rate_percent)??money(shopInfo?.shop?.feeRate?.value));
      const configuredFixedFee=scenarioMode&&scenarioFixedFee!==null?scenarioFixedFee:(money(meta.payment_fixed_fee_jpy)??money(shopInfo?.shop?.fixedFee?.value));
      const configuredPlatformFee=scenarioMode&&scenarioPlatformFee!==null?scenarioPlatformFee:(money(meta.platform_fee_per_order_jpy)??money(shopInfo?.shop?.platformFee?.value));
      // Merchant metafields are assumptions, not Shopify-verified payment settings.
      // Bound the rate and monetary inputs before any recommendation price scenario.
      const paymentFeeAssumptionsReady=configuredFeeRate!==null&&configuredFeeRate>=0&&configuredFeeRate<70&&configuredFixedFee!==null&&Number.isSafeInteger(configuredFixedFee)&&configuredPlatformFee!==null&&Number.isSafeInteger(configuredPlatformFee);
      const paymentFeeJpy=paymentFeeAssumptionsReady?Math.ceil(sale*configuredFeeRate/100+configuredFixedFee+configuredPlatformFee):null;
      if(scenarioMode){
        if(scenarioAdCost!==null)plannedAds=scenarioAdCost;
        if(scenarioReturnReserve!==null)returnReserve=scenarioReturnReserve;
      }
      const contributionBeforeAdsJpy=auditShippingJpy===null||paymentFeeJpy===null?null:Math.round(sale-costJpy-auditShippingJpy-paymentFeeJpy);
      const contributionMarginPercent=contributionBeforeAdsJpy===null?null:Math.round(contributionBeforeAdsJpy/sale*1000)/10;
      // Informational budget ceilings only; never substitute for verified ad/return assumptions.
      const maxCombinedAdsReturnsForPositiveProfitJpy=contributionBeforeAdsJpy===null?null:Math.max(0,contributionBeforeAdsJpy-1);
      const maxCombinedAdsReturnsForFivePercentNetJpy=contributionBeforeAdsJpy===null?null:Math.max(0,contributionBeforeAdsJpy-Math.ceil(sale*0.05));
      // Quote-based scenario planning only. Include percentage and fixed payment fees,
      // platform fees, advertising and return reserves; never imply final verification.
      const scenarioInputsReady=auditShippingJpy!==null&&paymentFeeAssumptionsReady&&plannedAds!==null&&Number.isSafeInteger(plannedAds)&&returnReserve!==null&&Number.isSafeInteger(returnReserve)&&Number.isSafeInteger(costJpy)&&Number.isSafeInteger(auditShippingJpy);
      const fixedScenarioCosts=scenarioInputsReady?costJpy+auditShippingJpy+configuredFixedFee+configuredPlatformFee+plannedAds+returnReserve:null;
      const requiredSalePriceByMargin=scenarioInputsReady?Object.fromEntries([30,25,20,15].map(target=>{
        const denominator=1-configuredFeeRate/100-target/100;
        // Ceil of the payment percentage can add up to 1 JPY; verify the
        // resulting candidate against the same fee rounding used above.
        if(denominator<=0)return [String(target),null];
        let price=Math.max(1,Math.ceil(fixedScenarioCosts/denominator));
        if(!Number.isSafeInteger(price)||price>100000000)return [String(target),null];
        for(let i=0;i<3;i++){
          const fee=Math.ceil(price*configuredFeeRate/100+configuredFixedFee+configuredPlatformFee);
          const profit=price-costJpy-auditShippingJpy-fee-plannedAds-returnReserve;
          if(profit/price>=target/100)break;
          price++;
        }
        const verifiedFee=Math.ceil(price*configuredFeeRate/100+configuredFixedFee+configuredPlatformFee);
        const verifiedProfit=price-costJpy-auditShippingJpy-verifiedFee-plannedAds-returnReserve;
        return [String(target),price<=100000000&&Number.isSafeInteger(price)&&verifiedProfit/price>=target/100?price:null];
      })):null;
      const minimumContributionMarginPercent=25;
      const assumptionsReady=scenarioInputsReady;
      const finalProfitJpy=assumptionsReady?Math.round(contributionBeforeAdsJpy-plannedAds-returnReserve):null;
      const finalMarginPercent=assumptionsReady?Math.round(finalProfitJpy/sale*1000)/10:null;
      // Read-only recommendation guidance; this never grants launch approval.
      const estimatedMarginTier=!assumptionsReady||finalProfitJpy<=0?null:finalProfitJpy/sale>=0.25?25:finalProfitJpy/sale>=0.20?20:finalProfitJpy/sale>=0.15?15:null;
      const marginReviewRequired=estimatedMarginTier!==null&&estimatedMarginTier<25;
      // Read the exception only from server-side Redis. It affects review labeling,
      // never the verified-profit or publication gates.
      const storedMarginException=marginReviewRequired?await loadMarginException(vid):null;
      const marginExceptionApproved=Boolean(storedMarginException&&storedMarginException.threshold===estimatedMarginTier);
      // The CJ freight quote is checked, but payment fees and reserves remain assumptions.
      // Never promote this audit's estimates to recommendation eligibility.
      const contributionMarginVerified=false,finalProfitVerified=false;
      const profitVerificationReason=!cjFreightVerified?'cj_freight_not_verified':!paymentFeeAssumptionsReady?'payment_fee_assumptions_missing':'actual_payment_fees_not_verified';
      const profitEvidence={supplierQuote:{source:'cj-variant',currency:declaredSupplierCurrency,verified:true,settledCostVerified:false},freight:{source:'cj-freight-quote',currency:'USD',verified:cjFreightVerified},paymentFees:{source:'shopify-metafield-assumptions',verified:false},advertising:{source:'shopify-metafield-assumptions',verified:false},returns:{source:'shopify-metafield-assumptions',verified:false},recommendationEligible:false};
      // Informational triage only. Never grants publication or recommendation eligibility.
      const estimatedAuditStatus=!cjStockVerified||!cjStockAvailable||!cjFreightVerified||!assumptionsReady
        ?'hold'
        :estimatedMarginTier===25?'provisional-pass'
        :[20,15].includes(estimatedMarginTier)?'exception-review'
        :'exclude';
      const estimatedAuditReason=!cjStockVerified?'stock-unverified'
        :!cjStockAvailable?'stock-below-five'
        :!cjFreightVerified?'freight-unverified'
        :!assumptionsReady?'cost-assumptions-incomplete'
        :estimatedMarginTier===25?'estimated-margin-at-least-25'
        :[20,15].includes(estimatedMarginTier)?'requires-explicit-margin-exception'
        :'estimated-margin-below-15-or-nonpositive';
      const priceGuidance=assumptionsReady?makeDraftPriceGuidance({salePriceJpy:sale,shippingJpy:auditShippingJpy,paymentFeeJpy,adCostJpy:plannedAds,returnReserveJpy:returnReserve,targetPrices:requiredSalePriceByMargin,estimatedMarginTier,approvedExceptionTier:marginExceptionApproved?storedMarginException.threshold:null}):null;
      const reviewTags=Array.isArray(p.tags)&&p.tags.every(t=>typeof t==='string'&&t.trim())
        ?p.tags.map(tag=>tag.normalize('NFKC').trim()):[];
      const reviewHolds=Array.isArray(p.tags)&&reviewTags.length===p.tags.length
        ?['日本100V適合未確認','要安全確認','大型送料要確認','要日本語確認','販売審査中'].filter(t=>reviewTags.includes(t))
        :['審査タグ未確認'];
      const voltageHold=reviewTags.includes('日本100V適合未確認');
      const freightComparisons=compareFreightOptions(freightOptions,{rate:fx.usdJpyRate,sale,costJpy,ads:plannedAds,reserve:returnReserve,feeRate:configuredFeeRate,fixedFee:configuredFixedFee,platformFee:configuredPlatformFee});
      rows.push({freightComparisons,title:p.title,sku:vid,ok:true,voltageHold,reviewHolds,supplierVariant,priceGuidance,scenarioMode,freightReferenceZip:tokyoReference?'1000001':null,marginBuffer25Jpy:marginBufferJpy(sale,finalProfitJpy),preSaleEstimatedEconomicsEligible:estimatedAuditStatus==='provisional-pass',postSaleActualFeeVerificationRequired:true,profitEvidence,supplierQuoteVerified:true,settledSupplierCostVerified:false,shopifyPaymentFeesVerified:false,salePriceJpy:sale,productCostUsd:usd,productCostJpy:costJpy,shippingJpy:shipping,estimatedAuditStatus,estimatedAuditReason,cjStockVerified,cjStockAvailable,cjStockQuantity,cjStockReason,factoryStockQuantity,stockCandidateEligible,requiresFactoryReplenishment,stockCandidateReason,factoryLeadTimeVerified:false,dispatchPlanningWindow:requiresFactoryReplenishment?{minBusinessDays:3,maxBusinessDays:7,source:'merchant-policy-estimate',guaranteed:false}:null,savedMethodComparison,cjShippingOption,cjFreightJpy,cjFreightVerified,cjFreightReason,auditShippingJpy,shippingDifferenceJpy:cjFreightVerified&&shipping!==null?cjFreightJpy-shipping:null,grossProfitJpy:grossProfit,grossMarginPercent:margin,paymentFeeJpy,paymentFeeAssumptionsReady,paymentFeeRatePercent:configuredFeeRate,paymentFixedFeeJpy:configuredFixedFee,platformFeeJpy:configuredPlatformFee,contributionBeforeAdsJpy,contributionMarginPercent,maxCombinedAdsReturnsForPositiveProfitJpy,maxCombinedAdsReturnsForFivePercentNetJpy,plannedAdCostPerOrderJpy:plannedAds,returnReservePerOrderJpy:returnReserve,assumptionsReady,finalProfitJpy,finalMarginPercent,estimatedMarginTier,requiredSalePriceByMargin,scenarioInputsReady,marginReviewRequired,marginExceptionApproved,marginExceptionApprovalId:marginExceptionApproved?storedMarginException.approvalId:null,contributionMarginVerified,finalProfitVerified,profitVerificationReason,profitableBeforeFees:grossProfit!==null&&grossProfit>0,minimumContributionMarginPercent,launchEconomicsEligible:false,estimatedEconomicsEligible:estimatedAuditStatus==='provisional-pass',estimatedExceptionReviewEligible:estimatedAuditStatus==='exception-review'});
      await delay(1200);
    }
    return res.status(200).json({ok:true,readOnly:true,checkedAt:new Date().toISOString(),preSaleDecisionModel:'estimated-costs-with-post-sale-fee-reconciliation',postSaleActualFeeVerificationRequired:true,fx:{usdJpyRate:fx.usdJpyRate,verified:true},paymentFeeSource:'shopify-metafield-assumptions-not-verified',supplierCostSource:'cj-selected-variant-quote-not-settled',finalProfitEvidenceReady:false,minimumContributionMarginPercent:25,requiredMetafields:['custom.ad_cost_per_order_jpy','custom.return_reserve_per_order_jpy','custom.payment_fee_rate_percent','custom.payment_fixed_fee_jpy','custom.platform_fee_per_order_jpy'],stockEvidence:!requestedSku&&rows.length===products.length?issueStockEvidence(rows):null,catalogComplete:!requestedSku&&rows.length===products.length,targetCount:products.length,total:rows.length,verified:0,costChecked:rows.filter(x=>x.ok).length,supplierQuoteChecked:rows.filter(x=>x.ok).length,settledSupplierCostVerified:0,shopifyPaymentFeesVerified:0,finalProfitEvidenceReady:false,freightChecked:rows.filter(x=>x.ok&&x.cjFreightVerified).length,stockChecked:rows.filter(x=>x.ok&&x.cjStockVerified).length,stockAvailable:rows.filter(x=>x.ok&&x.cjStockAvailable).length,stockCandidateCount:rows.filter(x=>x.ok&&x.stockCandidateEligible).length,factoryReplenishmentCandidates:rows.filter(x=>x.ok&&x.requiresFactoryReplenishment).length,provisionalPass:rows.filter(x=>x.ok&&x.estimatedAuditStatus==='provisional-pass').length,exceptionReview:rows.filter(x=>x.ok&&x.estimatedAuditStatus==='exception-review').length,held:rows.filter(x=>x.ok&&x.estimatedAuditStatus==='hold').length,excluded:rows.filter(x=>x.ok&&x.estimatedAuditStatus==='exclude').length,profitVerified:0,failed:rows.filter(x=>!x.ok).length,positiveBeforeFees:rows.filter(x=>x.ok&&x.profitableBeforeFees).length,launchEconomicsEligible:0,estimatedEconomicsEligible:rows.filter(x=>x.ok&&x.estimatedEconomicsEligible).length,estimatedExceptionReviewEligible:rows.filter(x=>x.ok&&x.estimatedExceptionReviewEligible).length,rows});
  }catch{return res.status(503).json({ok:false,error:'Profit audit failed'})}
}

// No price, destination, or variant from the browser enters a review quote.
export async function reviewJapanQuote(item,identity,headers,{fetcher=fetch,pause=delay}={}){
  const {vid}=identity;
  const audit={unitUsd:null,freight:null,stock:null,reason:'variant-unverified'};
  const get=async path=>{
    await pause(1200);
    const response=await fetcher(BASE+path+'?vid='+vid,{headers,signal:AbortSignal.timeout(8000)});
    return response.ok?response.json():null;
  };
  try{
    const result=await get('/product/variant/queryByVid');
    const d=result?.data;
    if(result?.result!==true||d?.vid!==vid||d?.variantSku!==item.supplierSku||
       (item.pid&&d.pid!==item.pid)||(identity.option&&d.variantKey!==identity.option))return audit;
    const usd=money(d.variantSellPrice);
    if(usd>0&&supplierPriceCurrency(d)==='USD')audit.unitUsd=usd;
  }catch{return audit;}
  audit.reason='freight-unavailable';
  try{
    await pause(1200);
    const response=await fetcher(BASE+'/logistic/freightCalculate',{
      method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify(japanFreightRequest(vid,true)),signal:AbortSignal.timeout(8000)
    });
    if(response.status===429){audit.reason='rate-limit';return audit;}
    const result=response.ok?await response.json():null;
    if(result?.result===true&&Array.isArray(result.data)){
      audit.freight=lowestFreightQuote(result.data.filter(x=>typeof x?.logisticName==='string'&&x.logisticName.trim()));
      audit.reason=audit.freight?null:'no-valid-quote';
    }
  }catch{/* Preserve independently verified fields. */}
  try{
    const stock=validateChinaVariantStock(await get('/product/stock/queryByVid'),vid);
    if(stock.ok)audit.stock={warehouse:stock.total,factory:stock.factoryTotal};
  }catch{/* Missing stock remains unknown. */}
  return audit;
}

// Compare current quotes without changing the selected service or granting approval.
export function compareFreightOptions(options,{rate,sale,costJpy,ads,reserve,feeRate,fixedFee,platformFee}={}){
 if(!Array.isArray(options)||options.length>200||!Number.isFinite(rate)||rate<=0||
    !Number.isSafeInteger(sale)||sale<=0||![costJpy,ads,reserve,fixedFee,platformFee].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !Number.isFinite(feeRate)||feeRate<0||feeRate>=70)return [];
 const methods=new Map();
 for(const option of options){
  const quote=lowestFreightQuote([option]);
  if(!quote?.method)continue;
  // Conflicting duplicates are not reliable alternatives.
  if(methods.has(quote.method)){methods.set(quote.method,null);continue;}
  methods.set(quote.method,quote);
 }
 return [...methods.values()].filter(Boolean).map(q=>{
  const shippingJpy=Math.ceil(q.usd*rate),base=costJpy+shippingJpy+ads+reserve;
  const fee=p=>Math.ceil(p*feeRate/100+fixedFee+platformFee);
  const profit=sale-base-fee(sale);
  let minimum=Math.ceil((base+fixedFee+platformFee)/(0.75-feeRate/100));
  for(let i=0;i<5&&minimum-base-fee(minimum)<minimum*0.25;i++)minimum++;
  if(![shippingJpy,base,profit,minimum].every(Number.isSafeInteger)||minimum>100000000)return null;
  return {...q,shippingJpy,profitJpy:profit,marginPercent:Math.round(profit/sale*1000)/10,
   minimumSale25Jpy:minimum-base-fee(minimum)>=minimum*0.25?minimum:null,
   tier:profit/sale>=.25?'standard':profit/sale>=.15?'approval-required':'excluded',
   trackingVerified:false,extraChargesVerified:false,publicationApproved:false};
 }).filter(Boolean).sort((a,b)=>a.shippingJpy-b.shippingJpy);
}
