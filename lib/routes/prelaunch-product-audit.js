import { getShopifyAuthContext } from '../shopify-auth-context.js';

const VERSION='2026-10';
const jp=/[\u3040-\u30ff\u3400-\u9fff]/;
function text(v){return String(v??'').trim()}
function priceOk(v){const s=text(v);if(!/^\d+(?:\.\d+)?$/.test(s))return false;const n=Number(s);return Number.isFinite(n)&&n>0}
// Recognize a stated arrival window in the customer-facing copy. Supplier
// quotes and destination eligibility are verified separately.
function hasDeliveryEstimate(description) {
  const clauses = description.normalize('NFKC').split(/[。！？!?\n;]/);
  const arrivalWindow = /(?:お届け(?:までの目安|予定|目安)|到着(?:予定|目安)|配送日数)(?:は|[:：])?\s*(?:通常|約|発送後|ご注文後|注文後)*\s*([1-9]\d{0,2})(?:\s*[-~〜～–]\s*([1-9]\d{0,2}))?\s*(?:営業日|日間?|週間)(?:程度|前後|以内)?(?:です)?\s*$/;
  const daysToArrival = /(?:発送|出荷|ご?注文)(?:から|後)\s*(?:通常|約)?\s*([1-9]\d{0,2})(?:\s*[-~〜～–]\s*([1-9]\d{0,2}))?\s*(?:営業日|日間?|週間)(?:程度|前後|以内)?(?:で|に)(?:お届け|到着)(?:します|いたします)?\s*$/;
  const dispatchToDelivery = /(?:^|[、\s])(?:日本への)?お届けは[、\s]*(?:発送|出荷)後\s*([1-9]\d{0,2})(?:\s*[-~〜～–]\s*([1-9]\d{0,2}))?\s*(?:営業日|日間?|週間)が目安です\s*$/;
  return clauses.some(clause => {
    const match = arrivalWindow.exec(clause) || daysToArrival.exec(clause) || dispatchToDelivery.exec(clause);
    return match && (!match[2] || Number(match[2]) >= Number(match[1]));
  });
}
// Historical quotes can identify mismatches, never grant publication approval.
function candidateIssues(fields,v,description){
  let record;
  try{record=JSON.parse(fields.adps_candidate_review)}catch{return ['CJの審査記録を読み取れません']}
  const quote=record?.latestVariantAudit,profit=record?.latestProfitAudit;
  const issues=[];
  if(!fields.candidate_supplier_sku||record?.supplierSku!==fields.candidate_supplier_sku||
     quote?.supplierSku!==fields.candidate_supplier_sku||!text(v.sku)||quote?.candidateVid!==v.sku||
     profit?.vid!==v.sku||!text(record.option)||quote.option!==record.option)
    issues.push('CJの仕様・商品番号と利益試算の対象を照合してください');
  if(!priceOk(v.price)||profit?.saleJpy!==Number(v.price))issues.push('現在の売価で利益の再試算が必要です');
  if(quote?.origin!=='CN'||quote.destination!=='JP'||quote.quantity!==1||
     !Number.isFinite(quote.shippingUsd)||quote.shippingUsd<=0||!text(quote.method))
    issues.push('中国から日本へ1点の配送方法・送料を確認してください');
  const days=/^([1-9]\d{0,2})-([1-9]\d{0,2})$/.exec(quote?.transitEstimate);
  const windows=[...description.normalize('NFKC').matchAll(/(?:発送|出荷)後\s*([1-9]\d{0,2})\s*[-~〜–]\s*([1-9]\d{0,2})\s*日が目安です/g)];
  if(!days||Number(days[1])>Number(days[2])||windows.length!==1||
     windows[0][1]!==days[1]||windows[0][2]!==days[2])issues.push('商品説明の発送後日数とCJの輸送見積もりを照合してください');
  if(record?.trackingConfirmed!==true)issues.push('日本向けの配送追跡が未確認です');
  if(record?.extraFeesConfirmed!==true)issues.push('追加料金の有無が未確認です');
  if(profit?.stockAndDispatchOnHold!==false)issues.push('工場からの補充日数と発送可否が未確認です');
  return issues;
}
function assess(p){
  const v=p.variants?.nodes?.[0]||{};
  const reasons=[];
  const title=text(p.title),description=text(p.description);
  const media=(p.media?.nodes||[]).filter(x=>text(x?.image?.url));
  const tags=Array.isArray(p.tags)?p.tags.filter(tag=>typeof tag==='string'&&tag.trim()).map(tag=>tag.normalize('NFKC').trim()):[];
  if(!Array.isArray(p.tags)||tags.length!==p.tags.length)reasons.push('商品審査タグを確認できません');
  const metafields=p.metafields?.nodes||[];
  const byKey=Object.fromEntries(metafields.map(x=>[x.key,text(x.value)]));
  if(p.status!=='DRAFT')reasons.push('下書きではありません');
  if(!['ODDLY','AI BUYER'].includes(p.vendor))reasons.push('管理対象外の販売元です');
  if(!jp.test(title))reasons.push('商品名が日本語未確認');
  if(!jp.test(description))reasons.push('商品説明が日本語未確認');
  if(!hasDeliveryEstimate(description))reasons.push('商品説明でお届け日数を確認できません');
  if(tags.includes('販売審査中'))reasons.push('販売審査が完了していません');
  if(tags.includes('販売審査中')||byKey.adps_candidate_review||byKey.candidate_supplier_sku)reasons.push(...candidateIssues(byKey,v,description));
  if(tags.includes('大型送料要確認'))reasons.push('大型商品の追加送料が未確認です');
  if(tags.includes('要日本語確認'))reasons.push('日本語確認タグあり');
  if(tags.includes('日本100V適合未確認'))reasons.push('日本の100V電源への適合が未確認です');
  else if(tags.includes('要安全確認'))reasons.push('商品安全性の確認が必要です');
  if(/(?:犬|猫|ペット).{0,20}(?:使用適性|安全性).{0,12}未確認|販売準備中/.test(description))reasons.push('ペット向けの使用適性が未確認、または販売準備中です');
  if((p.variants?.nodes||[]).length!==1)reasons.push('バリエーションごとの登録内容を個別確認してください');
  if((p.variants?.nodes||[]).some(x=>x.inventoryItem?.tracked!==true))reasons.push('在庫追跡が無効または未確認');
  if((p.variants?.nodes||[]).some(x=>x.inventoryPolicy!=='DENY'))reasons.push('在庫切れ時の販売禁止が未確認');
  if(!text(v.sku))reasons.push('SKU未設定');
  else if(!/^\d{10,25}$/.test(text(v.sku)))reasons.push('CJバリエーションIDの形式が不正です');
  if(!priceOk(v.price))reasons.push('販売価格未設定');
  if(media.length<1)reasons.push('商品画像なし');
  if(!byKey.adps_audience)reasons.push('対象顧客情報なし');
  if(!byKey.adps_summary)reasons.push('AIO商品要約なし');
  if(!byKey.adps_why)reasons.push('選定理由なし');
  if(!/^\d+(?:\.\d+)?$/.test(byKey.shipping_price_jpy||'')||!Number.isSafeInteger(Number(byKey.shipping_price_jpy)))reasons.push('送料未設定または不正');
  if(byKey.shipping_country!=='JP')reasons.push('日本向け配送が未確認');
  if(!/^[1-9]\d*$/.test(byKey.return_days||'')||!Number.isSafeInteger(Number(byKey.return_days))||Number(byKey.return_days)>365)reasons.push('返品受付日数未設定または不正');
  if(!/^\d+$/.test(byKey.ad_cost_per_order_jpy||'')||!Number.isSafeInteger(Number(byKey.ad_cost_per_order_jpy))||Number(byKey.ad_cost_per_order_jpy)>10000000)reasons.push('広告費想定未設定または不正');
  if(!/^\d+$/.test(byKey.return_reserve_per_order_jpy||'')||!Number.isSafeInteger(Number(byKey.return_reserve_per_order_jpy))||Number(byKey.return_reserve_per_order_jpy)>10000000)reasons.push('返品・返金引当未設定または不正');
  return {
    id:text(p.id),title,status:text(p.status),handle:text(p.handle),
    sku:text(v.sku),price:Number(v.price||0),imageCount:media.length,
    ready:reasons.length===0,reasons
  };
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET')return res.status(405).json({ok:false,error:'Method not allowed'});
  const admin=String(process.env.AI_BUYER_ADMIN_KEY||'');
  if(!admin||req.headers?.authorization!=='Bearer '+admin)return res.status(401).json({ok:false,error:'Unauthorized'});
  const auth=await getShopifyAuthContext(req);
  if(!auth.ok)return res.status(auth.status).json({ok:false,error:auth.error});
  const {shop,token}=auth;
  const endpoint='https://'+shop+'/admin/api/'+VERSION+'/graphql.json';
  const query=`query PrelaunchProductAudit($first:Int!,$after:String){
    products(first:$first,after:$after,query:"vendor:ODDLY OR vendor:\\"AI BUYER\\""){
      nodes{
        id title description handle status vendor tags
        variants(first:2){nodes{id sku price inventoryPolicy inventoryItem{tracked}} pageInfo{hasNextPage}}
        media(first:12){nodes{... on MediaImage{image{url}}} pageInfo{hasNextPage}}
        metafields(first:30,namespace:"custom"){nodes{key value} pageInfo{hasNextPage}}
      }
      pageInfo{hasNextPage endCursor}
    }
  }`;
  try{
    let after=null,more=true,pages=0,rows=[];
    const draftSkus=new Map();
    while(more&&pages<10){
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token},body:JSON.stringify({query,variables:{first:100,after}}),signal:AbortSignal.timeout(10000)});
      const j=await r.json().catch(()=>({}));
      if(!r.ok||!j||typeof j!=='object'||Array.isArray(j)||
         (Object.hasOwn(j,'errors')&&(!Array.isArray(j.errors)||j.errors.length>0))||
         !j.data||typeof j.data!=='object'||Array.isArray(j.data)){
        throw Error('Shopify product audit failed');
      }
      const conn=j.data?.products;
      if(!Array.isArray(conn?.nodes)||!conn?.pageInfo||conn.nodes.length>100)throw Error('Invalid Shopify audit response');
      if(typeof conn.pageInfo.hasNextPage!=='boolean')throw Error('Shopify audit pagination unverified');
      for(const p of conn.nodes){
        if(p?.status==='ARCHIVED'&&['ODDLY','AI BUYER'].includes(p.vendor)){
          rows.push({id:text(p.id),title:text(p.title),status:'ARCHIVED',excluded:true,ready:false,reasons:[]});
          continue;
        }
        if(p&&!['ODDLY','AI BUYER'].includes(p.vendor)){
          rows.push({id:text(p.id),title:text(p.title),status:text(p.status),ready:false,reasons:['管理対象外の販売元です']});
          continue;
        }
        // Index every visible variant, including those of drafts already on hold.
        if(p?.status==='DRAFT'&&Array.isArray(p.variants?.nodes)){
          draftSkus.set(text(p.id),new Set(p.variants.nodes.map(v=>text(v?.sku)).filter(Boolean)));
        }
        if(!p||!Array.isArray(p.variants?.nodes)||typeof p.variants?.pageInfo?.hasNextPage!=='boolean'||
           !Array.isArray(p.media?.nodes)||typeof p.media?.pageInfo?.hasNextPage!=='boolean'||
           !Array.isArray(p.metafields?.nodes)||typeof p.metafields?.pageInfo?.hasNextPage!=='boolean'){
          rows.push({id:text(p?.id),title:text(p?.title),status:text(p?.status),ready:false,reasons:['監査データが不足しています']});
          continue;
        }
        if(p.variants.pageInfo.hasNextPage||p.media.pageInfo.hasNextPage||p.metafields.pageInfo.hasNextPage){
          rows.push({id:text(p.id),title:text(p.title),status:text(p.status),ready:false,reasons:['監査対象データが上限を超えています']});
        }else rows.push(assess(p));
      }
      more=conn.pageInfo.hasNextPage===true;after=conn.pageInfo.endCursor||null;pages++;
      if(more&&!after)throw Error('Shopify audit cursor missing');
    }
    const seen=new Set();
    for(const row of rows){
      if(!row.id||seen.has(row.id))throw Error('Shopify audit duplicate or missing product identifiers');
      seen.add(row.id);
    }
    // A CJ variant must not map to multiple managed Shopify products.
    // Duplicate SKUs are unsafe for inventory and fulfillment reconciliation.
    const bySku=new Map();
    for(const row of rows){
      if(row.excluded||row.status!=='DRAFT')continue;
      for(const sku of draftSkus.get(row.id)||[]){
        const group=bySku.get(sku)||[];group.push(row);bySku.set(sku,group);
      }
    }
    for(const group of bySku.values()){
      if(group.length<2)continue;
      for(const row of group){
        row.ready=false;
        row.reasons=[...new Set([...(row.reasons||[]),'CJバリエーションIDが他の商品と重複しています'])];
      }
    }
    const archivedRows=rows.filter(x=>x.excluded===true);
    const auditRows=rows.filter(x=>!x.excluded);
    const draftRows=auditRows.filter(x=>x.status==='DRAFT');
    const notReady=draftRows.filter(x=>!x.ready);
    const nonDraftRows=auditRows.filter(x=>x.status!=='DRAFT');
    const reasonCounts=new Map();
    for(const row of auditRows.filter(x=>!x.ready)){
      for(const reason of new Set(row.reasons||[])){
        reasonCounts.set(reason,(reasonCounts.get(reason)||0)+1);
      }
    }
    return res.status(200).json({
      ok:true,readOnly:true,checkedAt:new Date().toISOString(),
      totalManaged:rows.length,archivedCount:archivedRows.length,auditedCount:auditRows.length,draftCount:draftRows.length,readyDrafts:draftRows.length-notReady.length,
      blockedDrafts:notReady.length,nonDraftCount:nonDraftRows.length,
      // Content readiness is not financial clearance. Real CJ settled costs and
      // Shopify transaction fees are not yet verified for pre-sale decisions.
      allDraftsReady:!more&&draftRows.length>0&&notReady.length===0&&nonDraftRows.length===0,
      contentAuditReady:!more&&draftRows.length>0&&notReady.length===0&&nonDraftRows.length===0,
      financialAuditReady:false,
      recommendationEligible:false,
      publishingEligible:false,
      financialBlockers:['CJ確定仕入原価が未検証','Shopify実決済手数料が未検証','最終利益率が未検証'],
      products:[...auditRows.filter(x=>!x.ready),...auditRows.filter(x=>x.ready)].slice(0,100),
      totalIssues:auditRows.reduce((count,row)=>count+(row.ready?0:Math.max(1,row.reasons?.length||0)),0),
      issueSummary:Array.from(reasonCounts,([reason,productCount])=>({reason,productCount})),
      partial:more
    });
  }catch(e){
    return res.status(503).json({ok:false,error:e.message||'Unable to audit Shopify drafts'});
  }
}
