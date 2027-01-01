import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('function saleConfirmationItems'),html.indexOf('function appendFreightComparisons'));
const checks=Function(source+';return saleConfirmationItems')();
const row={supplierQuoteVerified:true,cjFreightVerified:true,assumptionsReady:true,estimatedMarginTier:25,cjStockVerified:true,stockCandidateEligible:true,requiresFactoryReplenishment:true,factoryLeadTimeVerified:false,reviewHolds:[]};
test('25 percent and factory stock do not hide delivery uncertainties',()=>{
 const items=checks(row).join('\n');
 assert.match(items,/補充・発送日数/);
 assert.match(items,/追跡可否/);
 assert.match(items,/追加料金/);
 assert.doesNotMatch(items,/個別承認|見送り/);
});
test('unknown profit is not treated as below threshold and approval stays per item',()=>{
 assert.match(checks({...row,assumptionsReady:false,estimatedMarginTier:null}).join(),/再試算/);
 assert.doesNotMatch(checks({...row,assumptionsReady:false,estimatedMarginTier:null}).join(),/見送り/);
 assert.match(checks({...row,estimatedMarginTier:null}).join(),/見送り/);
 assert.match(checks({...row,estimatedMarginTier:20}).join(),/個別承認/);
 assert.doesNotMatch(checks({...row,estimatedMarginTier:20,marginExceptionApproved:true}).join(),/個別承認/);
 assert.match(checks({...row,estimatedMarginTier:20,marginExceptionApproved:'true'}).join(),/個別承認/);
});
test('review reasons use text nodes and a disclosure, without granting approval',()=>{
 const make=()=>({children:[],appendChild(item){this.children.push(item)}});
 const render=Function('document',source+';return appendSaleChecks')({createElement:make});
 const cell=make();render(cell,{...row,reviewHolds:['<b>要安全確認</b>']});
 const [detail]=cell.children;
 assert.equal(detail.children[0].textContent,'販売確定までの確認事項');
 assert.equal(detail.children[1].children.at(-1).textContent,'商品審査：<b>要安全確認</b>');
 assert.equal(detail.children[1].children.at(-1).innerHTML,undefined);
 assert.match(detail.children[2].textContent,/最終承認は別途必要/);
});
