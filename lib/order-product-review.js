// Evaluate the current Shopify catalog, never tags supplied by the order sender.
const holdTags = new Set(['販売審査中','大型送料要確認','要日本語確認','日本100V適合未確認','要安全確認']);

export function orderReviewHold(tags) {
  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string' || !tag.trim()))
    return 'Shopifyの商品審査タグを確認できないため発注を保留します';
  const hold = tags.map(tag => tag.normalize('NFKC').trim()).find(tag => holdTags.has(tag));
  return hold ? '商品に「' + hold + '」があるため発注を保留します' : null;
}
