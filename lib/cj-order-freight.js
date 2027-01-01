// Keep the destination of a sandbox quote identical to the order destination.
export function orderPostcode(country, value) {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  if (country === 'JP') return /^\d{3}-?\d{4}$/.test(code) ? code.replace('-', '') : null;
  return code && code.length <= 20 ? code : null;
}

export function orderFreightOptions(rows) {
  const valid = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = typeof row?.logisticName === 'string' ? row.logisticName.trim() : '';
    if (!name || name.length > 50) continue;
    const currencies = [row.currency, row.currencyCode, row.priceCurrency];
    if (currencies.some(c => c != null && c !== '' &&
        (typeof c !== 'string' || c.trim().toUpperCase() !== 'USD'))) continue;
    // Without a total, do not silently drop tax or clearance charges.
    const total = row.totalPostageFee;
    if (total === undefined && [row.taxesFee, row.clearanceOperationFee].some(
      fee => fee != null && !((typeof fee === 'number' || typeof fee === 'string') && /^0+(\.0+)?$/.test(String(fee)))
    )) continue;
    const raw = total === undefined ? row.logisticPrice : total;
    if (!['string','number'].includes(typeof raw) || !/^\d+(\.\d+)?$/.test(String(raw).trim())) continue;
    const usd = Number(raw);
    if (!Number.isFinite(usd) || usd <= 0) continue;
    valid.push({name, usd, days: typeof row.logisticAging === 'string' ? row.logisticAging.trim().slice(0,50) : ''});
  }
  return valid.sort((a,b) => a.usd - b.usd);
}

// The current Japanese profile has two standard rates (paid and free).
// Neither an unknown service nor a customer's express choice can be
// fulfilled by silently picking the cheapest CJ quote.
export function standardJapanShipping(lines) {
  if (!Array.isArray(lines) || lines.length !== 1) return false;
  const line = lines[0];
  if (typeof line?.title !== 'string' || line.title.trim() !== '通常配送') return false;
  if (line.isRemoved !== false) return false;
  const code = line.code;
  return code == null || (typeof code === 'string' &&
    !/速達|特急|お急ぎ|エクスプレス|express|expedited|priority|overnight/i.test(code.normalize('NFKC')));
}
export function shippingReview() {
  return {ok:false,eligible:false,needsReview:true,orderCreated:false,
    reason:'shipping-service-unverified',
    error:'通常配送を1件に特定できません。速達・複数配送などは配送方法と追加費用を確認するまで発注を保留します。'};
}
