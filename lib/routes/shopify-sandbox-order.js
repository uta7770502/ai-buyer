import {orderReviewHold} from '../order-product-review.js';
import {orderPostcode,orderFreightOptions,standardJapanShipping,shippingReview} from '../cj-order-freight.js';
import { redisConnection } from '../redis-connection.js';
import { getShopifyAuthContext } from '../shopify-auth-context.js';
import crypto from 'node:crypto';
import {verifyOrderStock} from '../cj-order-stock-preflight.js';
const VERSION='2026-10';
const BASE='https://developers.cjdropshipping.com/api2.0/v1';
let tokenCache={token:'',expiresAt:0};

function cookies(req){return Object.fromEntries(String(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(Boolean).map(v=>{const i=v.indexOf('=');return [decodeURIComponent(v.slice(0,i)),decodeURIComponent(v.slice(i+1))]}))}
async function gql(shop,token,query,variables={}){
  const r=await fetch('https://'+shop+'/admin/api/'+VERSION+'/graphql.json',{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(10000)});
  const j=await r.json();if(!r.ok||j.errors?.length)throw Error(j.errors?.[0]?.message||'Shopify API request failed');return j.data;
}
async function cjToken(){
  if(process.env.CJ_ACCESS_TOKEN)return process.env.CJ_ACCESS_TOKEN;
  if(tokenCache.token&&Date.now()<tokenCache.expiresAt-60000)return tokenCache.token;
  const r=await fetch(BASE+'/authentication/getAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apiKey:process.env.CJ_API_KEY}),signal:AbortSignal.timeout(8000)});
  const j=await r.json();if(!r.ok||j.result!==true||!j.data?.accessToken)throw Error('CJ authentication failed');
  tokenCache={token:j.data.accessToken,expiresAt:Date.now()+12*3600000};return tokenCache.token;
}
async function redis(command){
  const url=redisConnection().url,token=redisConnection().token;
  if(!url||!token)throw Error('Order database is not configured');
  const r=await fetch(url.replace(/\/$/,'')+'/',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(command),signal:AbortSignal.timeout(5000)});
  const j=await r.json();if(!r.ok||j.error||!Object.hasOwn(j,'result'))throw Error('Order database unavailable');return j.result;
}
function orderKey(shop,id){return 'ai-buyer:cj-sandbox:'+crypto.createHash('sha256').update(shop+':'+id).digest('hex')}
function str(v,n=200){return String(v||'').trim().slice(0,n)}

export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST')return res.status(405).json({ok:false,error:'Method not allowed'});
  const admin=String(process.env.AI_BUYER_ADMIN_KEY||'');
  if(!admin||req.headers.authorization!=='Bearer '+admin)return res.status(401).json({ok:false,error:'Unauthorized'});
  const previewSafeDefaults=process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_GIT_COMMIT_REF==='safety-gate-20261024';
  const sandboxEnabled=process.env.CJ_SANDBOX_ORDER_ENABLED==='true'||previewSafeDefaults;
  if(!sandboxEnabled)return res.status(503).json({ok:false,error:'CJ sandbox order automation is disabled'});
  const dryRun=req.body?.dryRun===true;
  try{
    const auth=await getShopifyAuthContext(req);
    if(!auth.ok)return res.status(auth.status).json({ok:false,authRequired:Boolean(auth.authRequired),error:auth.error});
    const {token,shop}=auth;
    const orderId=String(req.body?.orderId||'').trim();
    if(!/^\d{1,30}$/.test(orderId))return res.status(400).json({ok:false,error:'Shopify orderId is invalid'});
    const data=await gql(shop,token,`query($id:ID!){order(id:$id){id name test cancelledAt displayFinancialStatus currencyCode currentTotalPriceSet{shopMoney{amount currencyCode}} email phone shippingLines(first:2){pageInfo{hasNextPage} nodes{title code isRemoved}} shippingAddress{name address1 address2 city province zip country countryCodeV2 phone} lineItems(first:20){pageInfo{hasNextPage} nodes{id sku quantity unfulfilledQuantity product{id} variant{id sku product{id vendor tags}}}}}}`,{id:'gid://shopify/Order/'+orderId});
    const order=data?.order;if(!order)return res.status(404).json({ok:false,error:'Shopify注文が見つかりません'});
    if(order.id!=='gid://shopify/Order/'+orderId)return res.status(422).json({ok:false,needsReview:true,orderCreated:false,error:'Shopifyの注文IDが一致しません'});
    if(order.test!==true||order.cancelledAt!==null)return res.status(422).json({ok:false,error:'有効なShopifyテスト注文のみ処理できます'});
    if(order.lineItems?.pageInfo?.hasNextPage!==false)return res.status(422).json({ok:false,error:'注文全明細を確認できません。処理を保留します'});
    if(order.displayFinancialStatus!=='PAID')return res.status(422).json({ok:false,error:'支払い済み注文のみサンドボックス検証できます'});
    const addr=order.shippingAddress||{},lines=order.lineItems?.nodes||[];
    if(!addr.name||!addr.address1||!addr.city||!addr.countryCodeV2)return res.status(422).json({ok:false,error:'配送先住所が不足しています'});
    const allowedDestination=String(process.env.CJ_ALLOWED_DESTINATION_COUNTRY||'JP').trim().toUpperCase();
    if(!/^[A-Z]{2}$/.test(allowedDestination))return res.status(503).json({ok:false,error:'配送対象国の設定が不正です'});
    if(addr.countryCodeV2!==allowedDestination)return res.status(422).json({ok:false,error:'配送対象国外の注文です'});
    const zip=orderPostcode(addr.countryCodeV2,addr.zip);
    if(!zip)return res.status(422).json({ok:false,needsReview:true,orderCreated:false,error:'配送先の郵便番号を確認してください'});
    if(addr.countryCodeV2==='JP'&&(order.shippingLines?.pageInfo?.hasNextPage!==false||
        !standardJapanShipping(order.shippingLines?.nodes)))return res.status(422).json(shippingReview());
    if(!lines.length||lines.some(x=>!x.sku||!/^[A-Za-z0-9_-]{6,100}$/.test(String(x.sku))))return res.status(422).json({ok:false,error:'CJ商品バリエーションID(SKU)が未設定です。商品同期を確認してください'});
    if(lines.some(line=>!line.variant?.id || !line.product?.id || line.variant.product?.id!==line.product.id ||
        line.variant.sku!==line.sku || !['ODDLY','AI BUYER'].includes(line.variant.product.vendor) ||
        line.unfulfilledQuantity!==line.quantity))
      return res.status(422).json({ok:false,needsReview:true,orderCreated:false,error:'注文時と現在の商品情報または未発送数量が一致しません'});
    for(const line of lines){
      const hold=orderReviewHold(line.variant.product.tags);
      if(hold)return res.status(422).json({ok:false,needsReview:true,eligible:false,orderCreated:false,error:hold});
    }
    const maxItems=Number(process.env.CJ_MAX_ITEMS_PER_ORDER||(previewSafeDefaults?'1':'')),
      maxOrderValue=Number(process.env.CJ_MAX_ORDER_VALUE||(previewSafeDefaults?'5000':'')),
      maxFreightUsd=Number(process.env.CJ_MAX_FREIGHT_USD||(previewSafeDefaults?'25':''));
    if(!Number.isSafeInteger(maxItems)||maxItems<=0||!Number.isFinite(maxOrderValue)||maxOrderValue<=0||!Number.isFinite(maxFreightUsd)||maxFreightUsd<=0)return res.status(503).json({ok:false,error:'注文安全上限が未設定または不正です'});
    if(lines.some(x=>!Number.isSafeInteger(x.quantity)||x.quantity<=0))return res.status(422).json({ok:false,error:'注文数量が不正です'});
    const totalItems=lines.reduce((n,x)=>n+Number(x.quantity||0),0),orderValue=Number(order.currentTotalPriceSet?.shopMoney?.amount);
    const limitCurrency=String(process.env.CJ_ORDER_LIMIT_CURRENCY||(previewSafeDefaults?'JPY':'')).toUpperCase();
    if(order.currencyCode!==limitCurrency||order.currentTotalPriceSet?.shopMoney?.currencyCode!==limitCurrency||!Number.isFinite(orderValue)||orderValue<=0||orderValue>maxOrderValue||totalItems>maxItems)return res.status(422).json({ok:false,error:'注文が安全上限または通貨条件を満たしていません'});
    const key=orderKey(shop,orderId),existing=await redis(['GET',key]);
    if(typeof existing==='string'&&/^created:[A-Za-z0-9_-]{3,200}$/.test(existing))return res.status(200).json({ok:true,sandbox:true,existing:true,dryRun,orderCreated:false,cjOrderId:existing.slice(8)});
    if(existing!==null)return res.status(409).json({ok:false,needsReview:true,error:'既存の未確定処理があります。自動再実行しません'});

    const access=await cjToken(),headers={'CJ-Access-Token':access,'Content-Type':'application/json'};
    const products=lines.map(x=>({vid:str(x.sku,100),quantity:Number(x.quantity),storeLineItemId:str(String(x.id).split('/').pop(),125)}));
    const stock=await verifyOrderStock(products,{base:BASE,headers});
    if(!stock.ok)return res.status(stock.reason==='stock-unverified'?503:422).json({ok:false,needsReview:true,stockReason:stock.reason,orderCreated:false,error:'CJ在庫が未確認または不足しています'});
    if(!stock.immediateEligible)return res.status(dryRun?200:409).json({ok:dryRun,dryRun,sandbox:true,readOnly:true,eligible:false,needsReview:true,requiresFactoryReplenishment:true,dispatchPlanningWindow:{minBusinessDays:3,maxBusinessDays:7,guaranteed:false},stockRows:stock.rows,orderCreated:false,realPayment:false,realShipment:false,error:'工場取り寄せ候補：即納在庫が不足しています。発注は保留します'});
    const freight=await fetch(BASE+'/logistic/freightCalculate',{method:'POST',headers,body:JSON.stringify({startCountryCode:'CN',endCountryCode:String(addr.countryCodeV2),zip,products:products.map(x=>({quantity:x.quantity,vid:x.vid}))}),signal:AbortSignal.timeout(10000)});
    const fq=await freight.json();if(!freight.ok||fq.result!==true)throw Error(fq.message||'CJ freight quote failed');
    const opts=orderFreightOptions(fq.data);
    if(!opts.length||!Number.isFinite(maxFreightUsd)||opts[0].usd>maxFreightUsd)return res.status(422).json({ok:false,error:'CJ配送条件が安全上限を満たしていません'});
    const chosen=opts[0];
    if(dryRun)return res.status(200).json({ok:true,dryRun:true,sandbox:true,readOnly:true,eligible:true,stockVerified:true,stockRows:stock.rows,logisticName:chosen.name,freightUsd:chosen.usd,logisticAging:chosen.days,totalItems,orderCreated:false,realPayment:false,realShipment:false});
    const set=await redis(['SET',key,'reserved','NX']);if(set!=='OK')return res.status(409).json({ok:false,error:'注文を予約できませんでした'});
    const body={orderNumber:'SHOP-'+orderId,shippingZip:zip,shippingCountry:str(addr.country,50)||String(addr.countryCodeV2),shippingCountryCode:String(addr.countryCodeV2),shippingProvince:str(addr.province,50)||'-',shippingCity:str(addr.city,50),shippingPhone:str(addr.phone||order.phone,20),shippingCustomerName:str(addr.name,50),shippingAddress:str(addr.address1,200),shippingAddress2:str(addr.address2,200),email:str(order.email,50),remark:'AI BUYER manual sandbox validation '+str(order.name,50),payType:3,isSandbox:1,logisticName:chosen.name,fromCountryCode:'CN',platform:'shopify',orderFlow:1,products};
    let cr,cj;
    try{cr=await fetch(BASE+'/shopping/order/createOrderV2',{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});cj=await cr.json()}catch{await redis(['SET',key,'needs_review:unknown_cj_result']);return res.status(202).json({ok:false,needsReview:true,error:'CJ結果が未確定です。自動再実行しません'})}
    if(!cr.ok||cj.result!==true){await redis(['SET',key,'needs_review:cj_rejected']);return res.status(202).json({ok:false,needsReview:true,error:cj.message||'CJサンドボックス注文が拒否されました'})}
    const cjId=str(cj.data?.orderId||cj.data?.orderNumber,100);if(!/^[A-Za-z0-9_-]{3,100}$/.test(cjId)){await redis(['SET',key,'needs_review:missing_cj_order_id']);return res.status(202).json({ok:false,needsReview:true,error:'CJ注文IDを確認できません'})}
    if(await redis(['SET',key,'created:'+cjId])!=='OK')return res.status(202).json({ok:false,needsReview:true,automaticRetry:false,error:'CJ注文結果の保存を確認できません。再注文せず照合してください'});
    return res.status(200).json({ok:true,sandbox:true,cjOrderId:cjId,logisticName:chosen.name,manualSandboxValidation:true});
  }catch(e){return res.status(500).json({ok:false,error:e.message||'サンドボックス注文検証に失敗しました'})}
}
