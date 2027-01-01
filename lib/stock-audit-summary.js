const quantityValid=value=>Number.isSafeInteger(value)&&value>=0;
export function summarizeStockAudit(rows,{chinaOnly=false}={}){
  if(chinaOnly)rows=rows.map(row=>({...row,cjStock:row?.chinaWarehouseStock}));
  const verified=row=>row?.ok===true&&quantityValid(row.cjStock)&&quantityValid(row.effectiveShopifyStock);
  const blocked=rows.filter(row=>!verified(row)).length;
  return {
    variants:rows.length,
    partial:blocked>0,
    noAuditableVariants:rows.length===0,
    allVerified:rows.length>0&&blocked===0,
    inSync:rows.filter(row=>verified(row)&&row.cjStock===row.effectiveShopifyStock).length,
    needsSync:rows.filter(row=>verified(row)&&row.cjStock!==row.effectiveShopifyStock).length,
    changed:rows.filter(row=>verified(row)&&row.changed===true).length,
    blocked,
    factoryReplenishment:rows.filter(row=>verified(row)&&row.factoryReplenishmentRequired===true).length,
    recommendationEligible:rows.filter(row=>verified(row)&&row.recommendationEligible===true).length,
    cjStockUnknown:rows.filter(row=>!quantityValid(row?.cjStock)).length
  };
}
