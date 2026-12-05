// A documented variant price defaults to USD only when the response omits currency.
export function supplierPriceCurrency(variant, product){
  const declarations=[variant?.currency,variant?.currencyCode,variant?.priceCurrency,
    product?.currency,product?.currencyCode,product?.priceCurrency]
    .filter(value=>value!==undefined&&value!==null&&value!=='');
  if(declarations.length){
    const codes=declarations.map(value=>typeof value==='string'?value.trim().toUpperCase():'');
    return codes.every(code=>code===codes[0])?codes[0]:'';
  }
  return variant?.variantSellPrice!=null&&String(variant.variantSellPrice).trim()!==''?'USD':'';
}
