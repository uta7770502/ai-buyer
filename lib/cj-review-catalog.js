// Only explicitly tagged, unpriced drafts may be held aside in the preview.
// Missing operational SKUs and ambiguous identities still stop the batch.
export function partitionDrafts(products) {
  const pending = [], ready = [];
  for (const p of products) {
    const variants=p.variants?.nodes;
    if (p.status!=='DRAFT'||!['ODDLY','AI BUYER'].includes(p.vendor)||
        p.variants?.pageInfo?.hasNextPage!==false||!Array.isArray(variants)||variants.length!==1||!variants[0]) return null;
    const v=variants[0];
    if (v.sku==null || v.sku==='') {
      const sku=p.candidate?.value;
      if (!Array.isArray(p.tags)||!p.tags.includes('販売審査中')||
          !/^0(?:\.0+)?$/.test(String(v.price))||typeof sku!=='string'||
          !/^CJ[A-Za-z0-9_-]{4,98}$/.test(sku)) return null;
      const item={id:p.id,title:p.title,supplierSku:sku};
      const review=p.metafields?.nodes?.find(m=>m.key==='adps_candidate_review');
      if(review){
        let record;
        try{record=JSON.parse(review.value);}catch{return null;}
        if(record?.pid!==undefined){
          if(record.supplierSku!==sku||typeof record.pid!=='string'||!/^\d{10,25}$/.test(record.pid))return null;
          item.pid=record.pid;
        }
      }
      pending.push(item);
    } else {
      if(typeof v.sku!=='string'||!/^\d{10,25}$/.test(v.sku)) return null;
      ready.push(p);
    }
  }
  if(new Set(pending.map(x=>x.supplierSku)).size!==pending.length||
     new Set(ready.map(x=>x.variants.nodes[0].sku)).size!==ready.length) return null;
  return {ready,pending};
}

export async function candidateIdentity(candidate,ready,{base,headers,fetcher=fetch}) {
  const url=new URL(base+'/product/variant/query');
  // A product ID narrows the search. Only the exact variant SKU can select a VID.
  if(candidate.pid)url.searchParams.set('pid',candidate.pid);
  else url.searchParams.set('variantSku',candidate.supplierSku);
  const response=await fetcher(url,{headers,signal:AbortSignal.timeout(10000)});
  if(!response.ok) return null;
  const result=await response.json();
  if(result?.result!==true||!Array.isArray(result.data)) return null;
  if(candidate.pid&&result.data.some(row=>row?.pid!==candidate.pid))return null;
  const matches=result.data.filter(v=>v?.variantSku===candidate.supplierSku);
  if(matches.length!==1) return null;
  const {vid,variantKey}=matches[0];
  if(typeof vid!=='string'||!/^\d{10,25}$/.test(vid)||
      result.data.some(row=>row!==matches[0]&&row?.vid===vid)||
      ready.some(p=>p.variants.nodes[0].sku===vid))return null;
  return {vid,option:typeof variantKey==='string'?variantKey.slice(0,160):''};
}
