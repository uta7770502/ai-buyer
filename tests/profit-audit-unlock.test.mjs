import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../preview-profit-batch.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('async function run('),html.indexOf('function marketDeliveryLines'));
test('unexpected rendering failure releases the input and reports incomplete audit',async()=>{
 const btn={disabled:false},keyInput={value:'fixture'},authStatus={},reviewResults={},statusEl={},summary={};
 const busy=[];
 const run=Function('btn','keyInput','authStatus','reviewResults','statusEl','document','setBusy','inquiryCard',source+';return run')(
  btn,keyInput,authStatus,reviewResults,statusEl,{getElementById:()=>summary},value=>{busy.push(value);btn.disabled=value;keyInput.disabled=value;},
  {set hidden(_){throw new Error('render failed');}}
 );
 await run();
 assert.deepEqual(busy,[true,false]);
 assert.equal(keyInput.disabled,false);
 assert.match(statusEl.textContent,/部分結果/);
 assert.match(summary.textContent,/監査未完了/);
});
test('a second invocation does not unlock an audit already running',async()=>{
 let changed=false;
 const run=Function('btn','setBusy',source+';return run')({disabled:true},()=>{changed=true;});
 await run();assert.equal(changed,false);
});
