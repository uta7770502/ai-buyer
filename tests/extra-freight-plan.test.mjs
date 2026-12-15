import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const src=html.slice(html.indexOf('function extraFreightPlan'),html.indexOf('function savedMethodLabel'));
const calc=Function(src+';return extraFreightPlan')();
const row={salePriceJpy:2600,finalProfitJpy:650,paymentFeeRatePercent:3.55,freightReferenceZip:'1000001',supplierQuoteVerified:true,cjFreightVerified:true,assumptionsReady:true};
test('keep exact thresholds and isolate surcharge simulations',()=>{
 assert.deepEqual(calc(row,0),{net:650,tier:'通常候補',price:2600});
 assert.deepEqual(calc(row,100),{net:550,tier:'商品別の承認が必要',price:2800});
 assert.equal(calc(row,260).tier,'商品別の承認が必要');
 assert.equal(calc(row,261).tier,'強制見送り');
 assert.equal(row.finalProfitJpy,650);
 assert.doesNotMatch(src,/fetch\(|localStorage|sessionStorage|innerHTML/);
});
test('skip invalid inputs and incomplete quotes',()=>{
 for(const input of [NaN,null,-1,1.2,'100',10000001])assert.equal(calc(row,input),null);
 for(const key of Object.keys(row))assert.equal(calc({...row,[key]:null},0),null);
});
test('price is the first sufficient 100 yen increment or unchanged',()=>{
 for(const rate of [0,3.55,4.1,69.99])for(const extra of [0,1,70,100,200,700]){
  const {price}=calc({...row,paymentFeeRatePercent:rate},extra);
  const ok=p=>650-extra+p-2600-Math.ceil(p*rate/100)+Math.ceil(2600*rate/100)>=Math.ceil(p/4);
  assert.ok(ok(price));assert.ok(price===2600||!ok(price-100));
 }
});
test('per-item controls handle Japanese numerals and clear stale estimates',()=>{
 const make=()=>({children:[],append(...items){this.children.push(...items)},appendChild(el){this.append(el)},setAttribute(){},addEventListener(name,fn){this[name]=fn}});
 const render=Function('document','yen',src+';return appendExtraFreight')({createElement:make},n=>'¥'+n);
 const cell=make();
 render(cell,{...row,cjFreightVerified:false});
 assert.equal(cell.children.length,0);
 render(cell,row);
 const [,label,result]=cell.children[0].children;
 const [field]=label.children;
 field.value='１００';field.input();
 assert.match(result.textContent,/¥550.*商品別の承認.*¥2800/);
 field.value='-1';field.input();assert.doesNotMatch(result.textContent,/¥/);
 field.value='';field.input();assert.equal(result.textContent,'');
 assert.match(html,/if\(i===6\)\s*\{?\s*appendExtraFreight\(td,x\)/);
});
