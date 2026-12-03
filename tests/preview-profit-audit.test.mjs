import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('preview profit audit stays read-only and fails closed on unverified supplier cost',()=>{
 const source=fs.readFileSync(new URL('../lib/routes/preview-profit-audit.js',import.meta.url),'utf8');
 assert.match(source,/readOnly:true/);
 assert.match(source,/cj-cost-unverified/);
 assert.match(source,/variantSellPrice/);
 assert.match(source,/grossMarginPercent/);
 assert.match(source,/paymentFeeJpy/);
 assert.match(source,/contributionBeforeAdsJpy/);
 assert.match(source,/launchEconomicsEligible/);
 assert.match(source,/minimumContributionMarginPercent=25/);
 assert.match(source,/estimatedAuditStatus/);
 assert.match(source,/ad_cost_per_order_jpy/);
 assert.match(source,/return_reserve_per_order_jpy/);
 assert.match(source,/assumptionsReady/);
 assert.match(source,/finalProfitJpy/);
 assert.match(source,/maxCombinedAdsReturnsForPositiveProfitJpy/);
 assert.match(source,/maxCombinedAdsReturnsForFivePercentNetJpy/);
 assert.match(source,/Math\.ceil\(sale\*0\.05\)/);
 assert.doesNotMatch(source,/mutation\s/i);
});


test('server stock audit enforces the same 5-unit launch floor as the UI gate',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 assert.match(source,/minimumLaunchInventory:5/);
 assert.match(source,/totalInventory>=5/);
 assert.match(source,/launchEligible/);
});


test('preview launch audit summary consolidates stock profit and prelaunch readiness without mutation',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const vercel=fs.readFileSync(new URL('../vercel.json',import.meta.url),'utf8');
 assert.match(source,/async function previewLaunchAuditSummary/);
 assert.match(source,/stockVerified/);
 assert.match(source,/catalogCoverageComplete/);
 assert.match(source,/profitVerified/);
 assert.match(source,/supplierLaunchCandidateReady/);
 assert.match(source,/prelaunchAuditReady/);
 assert.match(source,/readOnly:true/);
 assert.match(vercel,/preview-launch-audit-summary/);
});


test('consolidated launch audit schedules CJ checks sequentially with bounded execution',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.doesNotMatch(block,/Promise\.all\(\[/);
 assert.match(block,/const stages=\[/);
 for(const stage of ["'freight'","'stock'","'profit'"])assert.ok(block.includes(stage),stage);
 assert.match(block,/for\(const \[name,run\] of stages\)/);
 assert.match(block,/await Promise\.race\(/);
 assert.match(block,/AUDIT_TIME_BUDGET_EXCEEDED/);
 assert.match(block,/setTimeout\(r,Math\.min\(1500/);
});

test('consolidated launch audit includes fresh CJ freight verification before stock and profit checks',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 const a=block.indexOf("['freight',()=>previewCjDraftAudit");
 const b=block.indexOf("['stock',()=>previewCjStockAudit");
 const c=block.indexOf("['profit',()=>previewProfitAudit");
 assert.ok(a>=0&&b>a&&c>b);
 assert.match(block,/freightVerified/);
 assert.match(block,/freight:\{total:/);
});

test('consolidated launch audit requires the same CJ SKU to pass freight stock and final-profit gates',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const freightOk=new Set/);
 assert.match(block,/const stockOk=new Set/);
 assert.match(block,/const profitOk=new Set/);
 assert.match(block,/freightOk\.has\(vid\)&&profitOk\.has\(vid\)/);
 assert.match(block,/supplierLaunchCandidateReady:launchCandidateSkus\.length>0/);
 assert.match(block,/supplierLaunchCandidates:\{count:launchCandidateSkus\.length/);
});


test('consolidated launch audit fails closed when any of the managed CJ SKUs is missing from an audit',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const expectedSkus=PREVIEW_MANAGED_CJ_VIDS;/);
 assert.match(block,/const missingSkus=expectedSkus\.filter/);
 assert.match(block,/catalogCoverageComplete:missingSkus\.length===0/);
 assert.match(block,/catalogCoverage:\{expected:expectedSkus\.length,expectedSkus,missingSkus,unexpectedSkus,duplicateSkus\}/);
});


test('consolidated launch audit rejects unexpected CJ SKUs in freight stock or profit results',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const unexpectedSkus=/);
 assert.match(block,/!expectedSkus\.includes\(vid\)/);
 assert.match(block,/unexpectedSkus\.length===0/);
 assert.match(block,/catalogCoverage:\{expected:expectedSkus\.length,expectedSkus,missingSkus,unexpectedSkus,duplicateSkus\}/);
});


test('preview diagnostics use one canonical managed CJ SKU list across freight stock and consolidated audit',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 assert.match(source,/const PREVIEW_MANAGED_CJ_VIDS=\[/);
 assert.equal((source.match(/const vids=requestedVid\?\[requestedVid\]:PREVIEW_MANAGED_CJ_VIDS;/g)||[]).length,2);
 assert.match(source,/if\(requestedVid&&!PREVIEW_MANAGED_CJ_VIDS.includes\(requestedVid\)\)/);
 assert.match(source,/const expectedSkus=PREVIEW_MANAGED_CJ_VIDS;/);
});


test('consolidated launch audit rejects duplicate SKU rows instead of treating set coverage as complete',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const duplicateSkus=\{/);
 assert.match(block,/duplicateSkus\.freight===0/);
 assert.match(block,/duplicateSkus\.stock===0/);
 assert.match(block,/duplicateSkus\.profit===0/);
 assert.match(block,/catalogCoverage:\{expected:expectedSkus\.length,expectedSkus,missingSkus,unexpectedSkus,duplicateSkus\}/);
});


test('manual preview audit workflow remains read-only and cannot perform launch actions',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/workflow_dispatch:/);
 assert.doesNotMatch(wf,/push:/);
 assert.doesNotMatch(wf,/SHOPIFY_LIVE_PUBLISH_ENABLED/);
 assert.doesNotMatch(wf,/ODDLY_CHECKOUT_ENABLED/);
 assert.doesNotMatch(wf,/CJ_ALLOW_REAL_SHOPIFY_ORDERS_IN_SANDBOX/);
 assert.doesNotMatch(wf,/ADS_LIVE_ENABLED/);
 assert.doesNotMatch(wf,/removeStorefrontPassword|disablePasswordProtection/i);
 assert.doesNotMatch(wf,/api\/shopify-publish|api\/shopify-order-webhook|api\/cj-sandbox-simulate/);
 assert.match(wf,/api\/preview-launch-audit-summary/);
});


test('manual preview audit workflow has enough job time for preview verification plus consolidated audit',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/timeout-minutes: 15/);
 assert.match(wf,/for i in \{1\.\.18\}/);
 assert.match(wf,/api\/preview-launch-audit-summary/);
});


test('consolidated launch audit returns a per-SKU freight stock profit matrix for all managed products',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const skuMatrix=expectedSkus\.map/);
 assert.match(block,/freightPass/);
 assert.match(block,/stockPass/);
 assert.match(block,/profitPass/);
 assert.match(block,/launchCandidate:freightPass&&stockPass&&profitPass/);
 assert.match(block,/在庫5未満または未確認/);
 assert.match(block,/skuMatrix,/);
});


test('consolidated launch audit summarizes per-SKU blockers for fast diagnosis',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const skuSummary=\{/);
 assert.match(block,/launchCandidates:skuMatrix\.filter\(x=>x\.launchCandidate\)\.length/);
 assert.match(block,/freightBlocked:skuMatrix\.filter\(x=>!x\.freightPass\)\.length/);
 assert.match(block,/stockBlocked:skuMatrix\.filter\(x=>!x\.stockPass\)\.length/);
 assert.match(block,/profitBlocked:skuMatrix\.filter\(x=>!x\.profitPass\)\.length/);
 assert.match(block,/skuSummary,/);
});


test('consolidated audit distinguishes missing cost assumptions from actual negative economics without exposing per-SKU costs',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('async function previewLaunchAuditSummary'),source.indexOf('function deploymentInfo'));
 assert.match(block,/const profitDiagnosis=\{/);
 assert.match(block,/assumptionsMissing:profitRows\.filter/);
 assert.match(block,/belowContributionFloor:profitRows\.filter/);
 assert.match(block,/finalProfitNonPositive:profitRows\.filter/);
 assert.match(block,/profitDiagnosis,/);
 assert.match(block,/広告費・返品引当の未設定を確認/);
});

test('read-only 30 percent margin scenario preserves the 25 percent active gate',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('async function previewLaunchAuditSummary'),source.indexOf('function deploymentInfo'));
 assert.match(block,/const margin30Scenario=\{/);
 assert.match(block,/minimumContributionMarginPercent:30/);
 assert.match(block,/x\.contributionMarginPercent>=30/);
 assert.match(block,/stockAndMarginPass/);
 assert.match(block,/margin30Scenario,/);
 assert.match(block,/minimumContributionMarginPercent:Number\(p\.minimumContributionMarginPercent\|\|25\)/);
});

test('consolidated audit reports read-only budget ceilings for stock and freight qualified SKUs',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('async function previewLaunchAuditSummary'),source.indexOf('function deploymentInfo'));
 assert.match(block,/const profitBudgetCandidates=profitRows\.filter/);
 assert.match(block,/stockOk\.has/);
 assert.match(block,/freightOk\.has/);
 assert.match(block,/maxCombinedAdsReturnsForPositiveProfitJpy/);
 assert.match(block,/maxCombinedAdsReturnsForFivePercentNetJpy/);
 assert.match(block,/profitBudgetCandidates,/);
 assert.match(block,/candidateTier:/);
 assert.match(block,/hypotheticalCombinedCostScenariosJpy/);
 assert.match(block,/requiredCostMetafieldsMissing/);
 assert.match(block,/readinessBlockers/);
 assert.match(block,/catalogTriage/);
 assert.match(block,/marginChoices/);
 assert.match(block,/requiresManualMarginOverride/);
 assert.match(block,/recommendationExcludedByMargin/);
 assert.match(block,/inventory_hold/);
 assert.match(block,/margin_reprice/);
 assert.match(block,/monitor_inventory_and_find_replacement/);
 assert.match(block,/AD_COST_UNSET/);
 assert.match(block,/RETURN_RESERVE_UNSET/);
 assert.match(block,/CONTRIBUTION_MARGIN_BELOW_25_PERCENT/);
 assert.match(block,/saleReady:/);
 assert.match(block,/\[100,200,300\]/);
 assert.match(block,/fivePercentNetTargetPass/);
 assert.match(block,/'priority'/);
 assert.match(block,/'conditional'/);
 assert.match(block,/'excluded'/);
});

test('consolidated launch audit returns prioritized next actions for blocker resolution',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const nextActions=\[\]/);
 assert.match(block,/監査対象SKUの不整合を解消/);
 assert.match(block,/送料未確認SKUを再取得/);
 assert.match(block,/即納在庫5未満SKUの工場補充可否を確認し、補充不可の商品は代替候補を補充/);
 assert.match(block,/最終利益条件未達SKUを価格調整または候補除外/);
 assert.match(block,/最終手動承認待ち/);
 assert.match(block,/nextActions,/);
});


test('consolidated launch audit never reports manual approval as the only next action when readiness is false',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('async function previewLaunchAuditSummary');
 const end=source.indexOf('function deploymentInfo',start);
 const block=source.slice(start,end);
 assert.match(block,/const inconsistentState=!ready&&nextActions\.length===1&&nextActions\[0\]==='最終手動承認待ち'/);
 assert.match(block,/監査結果の不整合を再確認/);
 assert.match(block,/ready,inconsistentState/);
});


test('manual preview audit workflow persists the consolidated audit JSON as an artifact',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/launch-audit\.json/);
 assert.match(wf,/actions\/upload-artifact@v4/);
 assert.match(wf,/name: oddly-launch-audit/);
 assert.match(wf,/retention-days: 14/);
});


test('saved launch audit artifact is traceable to commit branch run and timestamp',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/auditArtifact/);
 assert.match(wf,/commitSha:process\.env\.GITHUB_SHA/);
 assert.match(wf,/branch:process\.env\.GITHUB_REF_NAME/);
 assert.match(wf,/runId:process\.env\.GITHUB_RUN_ID/);
 assert.match(wf,/recordedAt:new Date\(\)\.toISOString\(\)/);
});


test('manual preview audit writes a human-readable GitHub Actions summary',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/Write launch audit summary/);
 assert.match(wf,/GITHUB_STEP_SUMMARY/);
 assert.match(wf,/公開候補/);
 assert.match(wf,/送料NG/);
 assert.match(wf,/在庫NG/);
 assert.match(wf,/利益NG/);
 assert.match(wf,/次のアクション/);
});


test('manual preview audit writes failure diagnosis even when the workflow stops early',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/Write failure diagnosis/);
 assert.match(wf,/if: failure\(\)/);
 assert.match(wf,/監査失敗診断/);
 assert.match(wf,/統合監査JSON: 生成済み/);
});


test('manual preview audit failure diagnosis reports each guarded step outcome separately',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/id: verify_preview/);
 assert.match(wf,/id: cj_connectivity/);
 assert.match(wf,/id: consolidated_audit/);
 assert.match(wf,/steps\.verify_preview\.outcome/);
 assert.match(wf,/steps\.cj_connectivity\.outcome/);
 assert.match(wf,/steps\.consolidated_audit\.outcome/);
 assert.match(wf,/Preview一致確認/);
 assert.match(wf,/CJ接続確認/);
 assert.match(wf,/統合監査:/);
});


test('consolidated preview audit exposes exactly the managed CJ variant IDs for smoke verification',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 assert.match(source,/const expectedSkus=PREVIEW_MANAGED_CJ_VIDS/);
 assert.match(source,/catalogCoverage:\{expected:expectedSkus\.length,expectedSkus,missingSkus,unexpectedSkus,duplicateSkus\}/);
});

test('manual preview audit validates all managed unique CJ variants and their warehouse/factory stock',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/Verify variant stock endpoint safety/);
 assert.match(wf,/id: variant_stock/);
 assert.match(wf,/catalogCoverage\?\.expectedSkus/);
 assert.match(wf,/skus\.length!==audit\.catalogCoverage\.expected/);
 assert.match(wf,/new Set\(skus\.map\(String\)\)\.size!==skus\.length/);
 assert.match(wf,/for\(const vid of ids\)/);
 assert.match(wf,/api\/cj-variant-stock/);
 assert.match(wf,/stock\.readOnly!==true/);
 assert.match(wf,/stock\.verifiedInventory>=5/);
 assert.match(wf,/stock\.requiresFactoryReplenishment!==factoryNeeded/);
 assert.match(wf,/steps\.variant_stock\.outcome/);
});

test('manual preview audit persists managed per-variant stock results into the launch artifact',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/variantStockSmoke=\{/);
 assert.match(wf,/checked:results\.length/);
 assert.match(wf,/rows:results/);
 assert.match(wf,/verifiedInventory:stock\.verifiedInventory/);
 assert.match(wf,/factoryStockQuantity:stock\.factoryStockQuantity/);
 assert.match(wf,/launchEligible:stock\.launchEligible/);
 assert.match(wf,/verifiedAt:stock\.verifiedAt/);
 assert.match(wf,/variant在庫確認/);
});

test('variant stock smoke evidence is tied to the workflow commit and run',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/variantStockSmoke=\{/);
 assert.match(wf,/commitSha:process\.env\.GITHUB_SHA/);
 assert.match(wf,/runId:process\.env\.GITHUB_RUN_ID/);
});

test('profit audit rejects duplicate CJ variant IDs before CJ lookup',()=>{
 const source=fs.readFileSync(new URL('../lib/routes/preview-profit-audit.js',import.meta.url),'utf8');
 assert.match(source,/const skuCounts=new Map\(\)/);
 assert.match(source,/skuCounts\.get\(vid\)>1/);
 assert.match(source,/reason:'duplicate-cj-variant-id'/);
 assert.ok(source.indexOf("reason:'duplicate-cj-variant-id'")<source.indexOf("BASE+'/product/variant/queryByVid'"));
});

test('manual CJ smoke is restricted to the intended Preview branch',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 assert.match(wf,/Require approved Preview branch/);
 assert.match(wf,/GITHUB_REF_NAME/);
 assert.match(wf,/safety-gate-20261024/);
 assert.ok(wf.indexOf('Require approved Preview branch')<wf.indexOf('Verify Preview is serving this commit'));
});

test('manual Preview workflow embedded Node scripts parse and audit payload is not printed',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/cj-preview-smoke.yml',import.meta.url),'utf8');
 const scripts=[...wf.matchAll(/node - <<'NODE'[^\n]*\n([\s\S]*?)^\s*NODE\s*$/gm)].map(m=>m[1].split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n'));
 assert.ok(scripts.length>=3,'Expected Node heredoc audit scripts');
 for(const [index,script] of scripts.entries()){
   assert.doesNotThrow(()=>new vm.Script(script,{filename:'preview-smoke-script-'+index+'.js'}));
 }
 assert.doesNotMatch(wf,/printf '%s\\n' "\\$BODY"/);
});


test('legacy diagnostics use exact net margin tiers, server exception evidence and retain publication lock',()=>{
 const source=fs.readFileSync(new URL('../api/diagnostics.js',import.meta.url),'utf8');
 const start=source.indexOf('  const catalogTriage=expectedSkus.map');
 const end=source.indexOf('  const skuSummary=',start);
 const run=Function('expectedSkus','stockRows','profitRows','freightRows',source.slice(start,end)+';return catalogTriage[0]');
 const sku='1234567890123456',stock=[{vid:sku,launchEligible:true}],freight=[{vid:sku,ok:true,shippingVerified:true}];
 const row={sku,ok:true,assumptionsReady:true,contributionMarginPercent:40,finalMarginPercent:25,estimatedMarginTier:20};
 const check=p=>run([sku],stock,[p],freight);
 assert.equal(check(row).defaultMinimumMarginPercent,25);
 assert.equal(check(row).recommendedByMargin,false);
 assert.equal(check(row).requiresManualMarginOverride,true);
 assert.equal(check({...row,marginExceptionApproved:true}).recommendedByMargin,false);
 assert.equal(check({...row,marginExceptionApproved:true,marginExceptionApprovalId:'server-id'}).recommendedByMargin,true);
 assert.equal(check({...row,estimatedMarginTier:null,finalMarginPercent:15}).recommendationExcludedByMargin,true);
 assert.equal(check({...row,estimatedMarginTier:15,finalMarginPercent:17}).requiresManualMarginOverride,true);
 assert.equal(check({...row,estimatedMarginTier:15,finalMarginPercent:17,marginExceptionApproved:true,marginExceptionApprovalId:'server-id'}).recommendedByMargin,true);
 assert.equal(check({...row,estimatedMarginTier:25}).publicationApproved,false);
 const factory=run([sku],[{vid:sku,launchEligible:false,recommendationStockEligible:true,requiresFactoryReplenishment:true}],[row],freight);
 assert.equal(factory.factoryCandidate,true);
 assert.equal(factory.nextAction,'verify_factory_replenishment_lead_time');
 assert.match(source,/saleReady:x\.launchEconomicsEligible===true&&x\.finalProfitVerified===true/);
});

test('preview audit checks the caller before dispatch and keeps production closed',async t=>{
 const {default:diagnostics}=await import('../api/diagnostics.js');
 const env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'safety-gate-20261024',AI_BUYER_ADMIN_KEY:'local-fixture'};
 for(const [name,value] of Object.entries(env)){
  const previous=process.env[name];
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
  process.env[name]=value;
 }
 async function readPlan(headers){
  const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await diagnostics({method:'GET',headers,query:{action:'preview-audit-plan'}},res);
  return res;
 }
 assert.equal((await readPlan({})).code,401);
 assert.equal((await readPlan({authorization:'Bearer wrong-fixture'})).code,401);
 const valid={authorization:'Bearer local-fixture'};
 assert.equal((await readPlan(valid)).body.readOnly,true);
 delete process.env.AI_BUYER_ADMIN_KEY;
 assert.equal((await readPlan(valid)).code,503);
 process.env.VERCEL_ENV='production';
 assert.equal((await readPlan(valid)).code,404);
});
