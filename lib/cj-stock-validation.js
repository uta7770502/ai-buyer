/** Validate CJ /product/stock/queryByVid using CJ-managed stock only.
 * Factory-managed stock is not guaranteed to be immediately fulfillable.
 * Reject incomplete, inconsistent, or ambiguous warehouse data.
 */
export function validateCJStockResponse(response) {
  if (!response || response.result !== true || !Array.isArray(response.data) || response.data.length === 0) {
    return { ok: false, reason: 'invalid-cj-response' };
  }
  let total = 0;
  let factoryTotal = 0;
  for (const row of response.data) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return { ok: false, reason: 'invalid-warehouse-row' };
    }
    // queryByVid uses cjInventoryNum; verifiedWarehouse belongs to other endpoints.
    for (const key of ['cjInventoryNum', 'factoryInventoryNum', 'totalInventoryNum']) {
      const raw = row[key];
      if (raw === undefined || raw === null || String(raw).trim() === '') {
        return { ok: false, reason: 'missing-stock' };
      }
      if (!/^(0|[1-9][0-9]*)$/.test(String(raw)) || !Number.isSafeInteger(Number(raw))) {
        return { ok: false, reason: 'invalid-stock' };
      }
    }
    const cj = Number(row.cjInventoryNum);
    const factory = Number(row.factoryInventoryNum);
    const reportedTotal = Number(row.totalInventoryNum);
    if (!Number.isSafeInteger(cj + factory) || reportedTotal !== cj + factory) {
      return { ok: false, reason: 'inconsistent-stock' };
    }
    if (cj > Number.MAX_SAFE_INTEGER - total) return { ok: false, reason: 'stock-overflow' };
    if (factory > Number.MAX_SAFE_INTEGER - factoryTotal) return { ok: false, reason: 'factory-stock-overflow' };
    total += cj;
    factoryTotal += factory;
  }
  return { ok: true, total, factoryTotal, recommendationStockStatus: total > 0 ? 'cj-stock' : factoryTotal > 0 ? 'factory-stock' : 'out-of-stock' };
}

/** Factory-only stock may remain a recommendation candidate, but never counts as
 * immediately available Shopify stock. Unknown CJ responses are never sellable. */
export function classifyCJAvailability(stock, minimumStock=5) {
  if(!Number.isSafeInteger(minimumStock)||minimumStock<1)throw new RangeError('minimumStock must be positive');
  if(!stock||stock.ok!==true||!Number.isSafeInteger(stock.total)||stock.total<0||
     !Number.isSafeInteger(stock.factoryTotal)||stock.factoryTotal<0) {
    return {recommendationEligible:false,shopifyAvailable:null,requiresFactoryReplenishment:false,reason:'unverified-cj-stock'};
  }
  const factoryReplenishment=stock.total<minimumStock&&stock.factoryTotal>=minimumStock-stock.total;
  return {
    recommendationEligible:stock.total>=minimumStock||factoryReplenishment,
    shopifyAvailable:stock.total,
    requiresFactoryReplenishment:factoryReplenishment,
    reason:stock.total>=minimumStock?'cj-warehouse':factoryReplenishment?'factory-replenishment':'insufficient-stock'
  };
}

export function validateChinaVariantStock(response,vid){
 if(response?.result!==true||!Array.isArray(response.data))return {ok:false,reason:'unverified-warehouse-response'};
 const warehouses=[];
 for(const row of response.data){
  if(row?.vid!==vid||typeof row.countryCode!=='string'||!/^[A-Z]{2}$/.test(row.countryCode))return {ok:false,reason:'unverified-warehouse-identity'};
  if(row.countryCode==='CN')warehouses.push(row);
 }
 return validateCJStockResponse({result:true,data:warehouses});
}
