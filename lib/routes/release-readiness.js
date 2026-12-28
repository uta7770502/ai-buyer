import { redisConnection } from '../redis-connection.js';
import { loadShopifySession } from '../shopify-session-store.js';
import { loadLegalConfig } from '../legal-config-store.js';
// Country-level configuration evidence only; does not prove SKU assignment,
 // province coverage, rate eligibility, CJ freight, or checkout availability.
export function compareMarketDeliveryCountries(markets,delivery){
 const unknown={verified:false,activeWithoutConfiguredRate:[],configuredRateOutsideActiveMarket:[],configuredRateCountries:[],provesProductDelivery:false};
 if(markets?.countryCoverageVerified!==true||!Array.isArray(markets.activeCountryCodes)||delivery?.countryCoverageVerified!==true||!Array.isArray(delivery.configuredRateCountries))return unknown;
 const active=new Set(markets.activeCountryCodes),rated=new Set(delivery.configuredRateCountries);
 return {verified:true,activeWithoutConfiguredRate:[...active].filter(c=>!rated.has(c)).sort(),configuredRateOutsideActiveMarket:[...rated].filter(c=>!active.has(c)).sort(),configuredRateCountries:[...rated].sort(),provesProductDelivery:false};
}
export function summarizeDeliveryCountryConfiguration(profiles){
 const unknown={countryCoverageVerified:false,configuredRateCountries:[]};
 if(profiles?.pageInfo?.hasNextPage!==false||!Array.isArray(profiles.nodes)||!profiles.nodes.length)return unknown;
 const codes=new Set();
 let japanExpress=false;
 for(const p of profiles.nodes){
  if(!Array.isArray(p.profileLocationGroups)||!p.profileLocationGroups.length)return unknown;
  for(const g of p.profileLocationGroups){
   const zones=g?.locationGroupZones;
   if(zones?.pageInfo?.hasNextPage!==false||!Array.isArray(zones.nodes))return unknown;
   for(const z of zones.nodes){
    const methods=z?.methodDefinitions,countries=z?.zone?.countries;
    if(methods?.pageInfo?.hasNextPage!==false||!Array.isArray(methods.nodes)||!methods.nodes.every(m=>typeof m?.active==='boolean')||!Array.isArray(countries)||!countries.every(c=>c?.code?.restOfWorld===false&&/^[A-Z]{2}$/.test(c.code.countryCode)))return unknown;
    if(countries.some(c=>c.code.countryCode==='JP')&&methods.nodes.some(m=>
      m.active&&typeof m.name==='string'&&/速達|お急ぎ|特急|エクスプレス|express|expedited|priority|overnight/i.test(m.name.normalize('NFKC'))))japanExpress=true;
    if(methods.nodes.some(m=>m.active))for(const country of countries)codes.add(country.code.countryCode);
   }
  }
 }
 return {countryCoverageVerified:true,configuredRateCountries:[...codes].sort(),...(japanExpress?{japanExpressDetected:true}:{})};
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET')return res.status(405).json({ok:false,error:'Method not allowed'});
  const admin=process.env.AI_BUYER_ADMIN_KEY;
  if(!admin||req.headers.authorization!=='Bearer '+admin)return res.status(401).json({ok:false,error:'Unauthorized'});
  let legal={},legalReadFailed=false;
  try{legal=await loadLegalConfig()||{}}catch{legalReadFailed=true}
  // A failed read is not evidence that saved policy data is absent.
  const legalValue=(stored,env)=>legalReadFailed?'':String(stored||process.env[env]||'').trim();

  const checks={
    shopifyClientSecret:Boolean(process.env.SHOPIFY_CLIENT_SECRET),
    shopifyServerTokenConfigured:Boolean(String(process.env.SHOPIFY_ADMIN_ACCESS_TOKEN||'').trim()),
    shopifyEncryptedSessionConfigured:Boolean(String(process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY||'').trim()),
    shopifyClientId:Boolean(process.env.SHOPIFY_CLIENT_ID),
    shopifyStorefrontToken:Boolean(process.env.SHOPIFY_STOREFRONT_ACCESS_TOKEN),
    shopifyShopMatchesAllowed:(()=>{
      const shop=String(process.env.SHOPIFY_SHOP||'').trim().replace(/\.myshopify\.com$/i,'').toLowerCase();
      const allowed=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
      return /^[a-z0-9][a-z0-9-]*$/.test(shop)&&shop+'.myshopify.com'===allowed;
    })(),
    shopifyAllowedShop:/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase()),
    webhookBaseUrlConfigured:Boolean(String(process.env.SHOPIFY_WEBHOOK_BASE_URL||'').trim()),
    webhookBaseUrlValid:/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(String(process.env.SHOPIFY_WEBHOOK_BASE_URL||'').replace(/\/$/,'')),
    cjCredentials:Boolean(process.env.CJ_ACCESS_TOKEN||process.env.CJ_API_KEY),
    redisConfigured:Boolean(redisConnection().url&&redisConnection().token),
    cjSandboxEnabled:process.env.CJ_SANDBOX_ORDER_ENABLED==='true'||(process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_GIT_COMMIT_REF==='safety-gate-20261024'),
    fulfillmentSyncEnabled:process.env.SHOPIFY_FULFILLMENT_SYNC_ENABLED==='true',
    stockSyncEnabled:process.env.CJ_SHOPIFY_STOCK_SYNC_ENABLED==='true',
    liveShopifyPublishEnabled:process.env.SHOPIFY_LIVE_PUBLISH_ENABLED==='true',
    realShopifyOrdersAllowedInSandbox:process.env.CJ_ALLOW_REAL_SHOPIFY_ORDERS_IN_SANDBOX==='true',
    adsLiveEnabled:String(process.env.ADS_LIVE_ENABLED||'').toLowerCase()==='true',
    maxItems:/^[1-9]\d*$/.test(String(process.env.CJ_MAX_ITEMS_PER_ORDER||((process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_GIT_COMMIT_REF==='safety-gate-20261024')?'1':'')))&&Number.isSafeInteger(Number(process.env.CJ_MAX_ITEMS_PER_ORDER||((process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_GIT_COMMIT_REF==='safety-gate-20261024')?'1':''))),
    maxOrderValue:Number.isFinite(Number(process.env.CJ_MAX_ORDER_VALUE))&&Number(process.env.CJ_MAX_ORDER_VALUE)>0,
    maxFreightUsd:Number.isFinite(Number(process.env.CJ_MAX_FREIGHT_USD))&&Number(process.env.CJ_MAX_FREIGHT_USD)>0,
    limitCurrency:/^[A-Z]{3}$/.test(String(process.env.CJ_ORDER_LIMIT_CURRENCY||((process.env.VERCEL_ENV==='preview'&&process.env.VERCEL_GIT_COMMIT_REF==='safety-gate-20261024')?'JPY':'')).toUpperCase()),
    legalSellerName:Boolean(legalValue(legal.sellerName,'ODDLY_SELLER_NAME')),
    legalRepresentative:Boolean(legalValue(legal.representative,'ODDLY_REPRESENTATIVE_NAME')),
    legalAddress:Boolean(legalValue(legal.address,'ODDLY_SELLER_ADDRESS')),
    legalPhone:Boolean(legalValue(legal.phone,'ODDLY_SUPPORT_PHONE')),
    legalEmail:/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(legalValue(legal.email,'ODDLY_SUPPORT_EMAIL')),
    legalPaymentTiming:Boolean(legalValue(legal.paymentTiming,'ODDLY_PAYMENT_TIMING')),
    legalShippingWindow:Boolean(legalValue(legal.shippingWindow,'ODDLY_SHIPPING_WINDOW')),
    legalReturnDays:(()=>{const days=legalValue(legal.returnDays,'ODDLY_RETURN_DAYS');return /^[1-9]\d*$/.test(days)&&Number.isSafeInteger(Number(days))&&Number(days)<=365})(),
    legalReturnConditions:Boolean(legalValue(legal.returnConditions,'ODDLY_RETURN_CONDITIONS')),
    legalReturnShipping:Boolean(legalValue(legal.returnShipping,'ODDLY_RETURN_SHIPPING')),
    legalAdditionalFees:Boolean(legalValue(legal.additionalFees,'ODDLY_ADDITIONAL_FEES')),
    legalPrivacyContact:!legalReadFailed&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(legal.privacyContact||process.env.ODDLY_PRIVACY_CONTACT||legal.email||process.env.ODDLY_SUPPORT_EMAIL||'').trim()),
    checkoutEnabled:String(process.env.ODDLY_CHECKOUT_ENABLED||'').toLowerCase()==='true',
    searchIndexEnabled:String(process.env.ODDLY_SEARCH_INDEX_ENABLED||'').toLowerCase()==='true'
  };

  // Diagnostic endpoint is read-only: never contact payment, fulfillment or advertising APIs.
  let shopifyAdminVerified=false,shopifyWebhookVerified=false,shopifyFulfillmentScopeVerified=false,shopifyInventoryScopesVerified=false,cjApiVerified=false,redisReachable=false,shopifyStorefrontVerified=false;
  // Internal legal form completion is distinct from actual Shopify policy registration.
  const requiredShopPolicies=['PRIVACY_POLICY','REFUND_POLICY','SHIPPING_POLICY','TERMS_OF_SERVICE','LEGAL_NOTICE','CONTACT_INFORMATION'];
  const shopifyPolicyAudit={verified:false,registeredTypes:[],missingTypes:[],storeNameMatches:false};
  const shopifyDeliveryAudit={verified:false,profiles:[],locationsWithoutRates:null,countryCoverageVerified:false,configuredRateCountries:[]};
  const shopifyMarketsAudit={verified:false,markets:[],activeCount:null,activeCountryCodes:[],countryCoverageVerified:false,internationalActive:false};
  const auditScopeStatus={verified:false,missing:[],credentialSource:null,alternateSessionStatus:'not-checked'};
  let verifiedServerToken=String(process.env.SHOPIFY_ADMIN_ACCESS_TOKEN||'').trim();
  if(verifiedServerToken)auditScopeStatus.credentialSource='environment-token';
  if(!verifiedServerToken&&checks.shopifyAllowedShop&&checks.shopifyEncryptedSessionConfigured){
    try{verifiedServerToken=String(await loadShopifySession(String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase())||'');}catch{}
  }
  if(verifiedServerToken&&!auditScopeStatus.credentialSource)auditScopeStatus.credentialSource='encrypted-oauth-session';
  checks.shopifyServerTokenConfigured=Boolean(verifiedServerToken);
  if(checks.shopifyAllowedShop&&verifiedServerToken){
    try{
      const shop=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
      const endpoint='https://'+shop+'/admin/api/2026-10/graphql.json';
      const r=await fetch(endpoint,{
        method:'POST',
        headers:{'Content-Type':'application/json','X-Shopify-Access-Token':verifiedServerToken},
        body:JSON.stringify({query:'query ReadinessShop { shop { id name } }'}),
        signal:AbortSignal.timeout(5000)
      });
      const j=await r.json();
      shopifyAdminVerified=Boolean(r.ok&&!j.errors?.length&&j.data?.shop?.id);
      if(shopifyAdminVerified){
        const sr=await fetch(endpoint,{
          method:'POST',
          headers:{'Content-Type':'application/json','X-Shopify-Access-Token':verifiedServerToken},
          body:JSON.stringify({query:'query ReadinessScopes { currentAppInstallation { accessScopes { handle } } }'}),
          signal:AbortSignal.timeout(5000)
        });
        const sj=await sr.json();
        const scopes=(sj.data?.currentAppInstallation?.accessScopes||[]).map(x=>String(x?.handle||''));
        if(sr.ok&&!sj.errors?.length&&Array.isArray(sj.data?.currentAppInstallation?.accessScopes)){
          auditScopeStatus.verified=true;
          auditScopeStatus.missing=['read_legal_policies','read_shipping','read_markets'].filter(scope=>!scopes.includes(scope)&&!scopes.includes(scope.replace(/^read_/,'write_')));
        }
        shopifyFulfillmentScopeVerified=Boolean(
          sr.ok&&!sj.errors?.length&&
          ['write_assigned_fulfillment_orders','write_merchant_managed_fulfillment_orders','write_third_party_fulfillment_orders'].some(x=>scopes.includes(x))
        );
        shopifyInventoryScopesVerified=Boolean(
          sr.ok&&!sj.errors?.length&&scopes.includes('read_inventory')&&scopes.includes('write_inventory')
        );
      }
      if(shopifyAdminVerified&&checks.webhookBaseUrlValid){
        const wr=await fetch(endpoint,{
          method:'POST',
          headers:{'Content-Type':'application/json','X-Shopify-Access-Token':verifiedServerToken},
          body:JSON.stringify({query:'query ReadinessWebhooks { webhookSubscriptions(first:100, topics:[ORDERS_PAID]) { nodes { topic uri } pageInfo { hasNextPage } } }'}),
          signal:AbortSignal.timeout(5000)
        });
        const wj=await wr.json();
        const nodes=wj.data?.webhookSubscriptions?.nodes||[];
        const expected=String(process.env.SHOPIFY_WEBHOOK_BASE_URL||'').replace(/\/$/,'')+'/api/shopify-order-webhook';
        shopifyWebhookVerified=Boolean(
          wr.ok&&!wj.errors?.length&&
          wj.data?.webhookSubscriptions?.pageInfo?.hasNextPage===false&&
          nodes.some(x=>String(x?.topic||'')==='ORDERS_PAID'&&String(x?.uri||'')===expected)
        );
      }
    }catch{}
  }
  // Reconnecting saves an encrypted OAuth session, but a fixed environment token
  // takes precedence in every ADPS route. Diagnose that mismatch without switching
  // credentials or exposing tokens, and require the merchant to select a fix.
  if(shopifyAdminVerified&&auditScopeStatus.verified&&auditScopeStatus.missing.length&&auditScopeStatus.credentialSource==='environment-token'){
    auditScopeStatus.alternateSessionStatus='unavailable';
    if(checks.shopifyEncryptedSessionConfigured){
      try{
        const domain=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
        const alternate=String(await loadShopifySession(domain)||'');
        if(alternate===verifiedServerToken)auditScopeStatus.alternateSessionStatus='same-token';
        else if(alternate){
          const rr=await fetch('https://'+domain+'/admin/api/2026-10/graphql.json',{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':alternate},body:JSON.stringify({query:'query ReadinessAlternateScopes { currentAppInstallation { accessScopes { handle } } }'}),signal:AbortSignal.timeout(5000)});
          const jj=await rr.json();
          if(rr.ok&&!jj.errors?.length&&Array.isArray(jj.data?.currentAppInstallation?.accessScopes)){
            const actual=jj.data.currentAppInstallation.accessScopes.map(x=>String(x?.handle||''));
            const needed=['read_legal_policies','read_shipping','read_markets','read_products','write_products','read_inventory','write_inventory','read_orders','write_orders','write_merchant_managed_fulfillment_orders'];
            auditScopeStatus.alternateSessionStatus=needed.every(scope=>actual.includes(scope)||scope.startsWith('read_')&&actual.includes(scope.replace(/^read_/,'write_')))?'required-scopes-present':'scopes-incomplete';
          }else auditScopeStatus.alternateSessionStatus='unverified';
        }
      }catch{auditScopeStatus.alternateSessionStatus='unverified'}
    }
  }
  if(shopifyAdminVerified){
    try{
      const domain=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
      const pr=await fetch('https://'+domain+'/admin/api/2026-10/graphql.json',{
        method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':verifiedServerToken},
        body:JSON.stringify({query:'query ReadinessShopPolicies { shop { name shopPolicies { type body } } }'}),
        signal:AbortSignal.timeout(5000)
      });
      const pj=await pr.json(),shop=pj.data?.shop;
      if(pr.ok&&!pj.errors?.length&&typeof shop?.name==='string'&&Array.isArray(shop.shopPolicies)&&shop.shopPolicies.every(p=>typeof p?.type==='string'&&typeof p?.body==='string')){
        shopifyPolicyAudit.verified=true;
        shopifyPolicyAudit.storeNameMatches=shop.name.trim()==='ODDLY';
        shopifyPolicyAudit.registeredTypes=[...new Set(shop.shopPolicies.filter(p=>p.body.replace(/<[^>]*>/g,'').replace(/&nbsp;/gi,'').trim()).map(p=>p.type))];
        shopifyPolicyAudit.missingTypes=requiredShopPolicies.filter(type=>!shopifyPolicyAudit.registeredTypes.includes(type));
      }
    }catch{}
  }
  if(shopifyAdminVerified){
    const domain=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
    const readShopify=async query=>{
      const response=await fetch('https://'+domain+'/admin/api/2026-10/graphql.json',{
        method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':verifiedServerToken},
        body:JSON.stringify({query}),signal:AbortSignal.timeout(5000)
      });
      const body=await response.json();
      if(!response.ok||body.errors?.length)throw Error('Shopify audit unavailable');
      return body.data;
    };
    await Promise.allSettled([
      (async()=>{
        const data=await readShopify('query ReadinessDeliveryProfiles { deliveryProfiles(first:50) { pageInfo { hasNextPage } nodes { name coversAllItems locationsWithoutRatesCount activeMethodDefinitionsCount zoneCountryCount } } }');
        const profiles=data?.deliveryProfiles;
        if(profiles?.pageInfo?.hasNextPage!==false||!Array.isArray(profiles.nodes)||!profiles.nodes.every(p=>typeof p.name==='string'&&typeof p.coversAllItems==='boolean'&&[p.locationsWithoutRatesCount,p.activeMethodDefinitionsCount,p.zoneCountryCount].every(n=>Number.isSafeInteger(n)&&n>=0)))return;
        shopifyDeliveryAudit.verified=true;
        shopifyDeliveryAudit.profiles=profiles.nodes.map(p=>({name:p.name,coversAllItems:p.coversAllItems,locationsWithoutRatesCount:p.locationsWithoutRatesCount,activeMethodDefinitionsCount:p.activeMethodDefinitionsCount,zoneCountryCount:p.zoneCountryCount}));
        shopifyDeliveryAudit.locationsWithoutRates=profiles.nodes.reduce((sum,p)=>sum+p.locationsWithoutRatesCount,0);
        const detail=await readShopify('query ReadinessDeliveryCountryConfiguration { deliveryProfiles(first:10){pageInfo{hasNextPage} nodes{id profileLocationGroups{locationGroup{id} locationGroupZones(first:20){pageInfo{hasNextPage} nodes{zone{countries{code{countryCode restOfWorld}}} methodDefinitions(first:20){pageInfo{hasNextPage} nodes{id active name}}}}}}} }');
        Object.assign(shopifyDeliveryAudit,summarizeDeliveryCountryConfiguration(detail?.deliveryProfiles));
      })(),
      (async()=>{
        const data=await readShopify('query ReadinessMarkets { markets(first:50) { pageInfo { hasNextPage } nodes { name status type conditions { regionsCondition { applicationLevel regions(first:50) { pageInfo { hasNextPage } nodes { __typename ... on MarketRegionCountry { code } } } } } } } }');
        const markets=data?.markets;
        if(markets?.pageInfo?.hasNextPage!==false||!Array.isArray(markets.nodes)||!markets.nodes.every(m=>typeof m.name==='string'&&typeof m.status==='string'&&typeof m.type==='string'))return;
        shopifyMarketsAudit.verified=true;
        shopifyMarketsAudit.markets=markets.nodes.map(m=>({name:m.name,status:m.status,type:m.type}));
        shopifyMarketsAudit.activeCount=markets.nodes.filter(m=>m.status==='ACTIVE').length;
        const active=markets.nodes.filter(m=>m.status==='ACTIVE');
        const regions=active.map(m=>m.conditions?.regionsCondition);
        if(active.length>0&&regions.every(r=>r?.applicationLevel==='SPECIFIED'&&r.regions?.pageInfo?.hasNextPage===false&&Array.isArray(r.regions.nodes)&&r.regions.nodes.length>0&&r.regions.nodes.every(n=>n.__typename==='MarketRegionCountry'&&/^[A-Z]{2}$/.test(n.code)))){
          shopifyMarketsAudit.countryCoverageVerified=true;
          shopifyMarketsAudit.activeCountryCodes=[...new Set(regions.flatMap(r=>r.regions.nodes.map(n=>n.code)))].sort();
          shopifyMarketsAudit.internationalActive=shopifyMarketsAudit.activeCountryCodes.some(code=>code!=='JP');
        }
      })()
    ]);
  }
  // Read-only storefront check: do not publish or mutate any product.
  if(checks.shopifyAllowedShop&&checks.shopifyStorefrontToken){
    try{
      const domain=String(process.env.SHOPIFY_ALLOWED_SHOP_DOMAIN||'').trim().toLowerCase();
      const sr=await fetch('https://'+domain+'/api/2026-10/graphql.json',{
        method:'POST',
        headers:{'Content-Type':'application/json','X-Shopify-Storefront-Access-Token':process.env.SHOPIFY_STOREFRONT_ACCESS_TOKEN},
        body:JSON.stringify({query:'query ReadinessStorefront { shop { name } }'}),
        signal:AbortSignal.timeout(5000)
      });
      const sj=await sr.json();
      shopifyStorefrontVerified=Boolean(sr.ok&&!sj.errors?.length&&sj.data?.shop?.name);
    }catch{}
  }
  if(checks.cjCredentials){
    try{
      let token=String(process.env.CJ_ACCESS_TOKEN||'').trim();
      if(!token&&process.env.CJ_API_KEY){
        const ar=await fetch('https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken',{
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({apiKey:process.env.CJ_API_KEY}),
          signal:AbortSignal.timeout(5000)
        });
        const aj=await ar.json();
        if(ar.ok&&aj?.result===true&&aj?.data?.accessToken)token=String(aj.data.accessToken);
      }
      if(token){
        const cr=await fetch('https://developers.cjdropshipping.com/api2.0/v1/product/getCategory',{
          headers:{'CJ-Access-Token':token},
          signal:AbortSignal.timeout(5000)
        });
        const cj=await cr.json();
        cjApiVerified=Boolean(cr.ok&&cj?.result===true);
      }
    }catch{}
  }
  if(checks.redisConfigured){
    try{
      const base=redisConnection().url.replace(/\/$/,'');
      const r=await fetch(base+'/ping',{headers:{Authorization:'Bearer '+redisConnection().token},signal:AbortSignal.timeout(4000)});
      const j=await r.json();
      redisReachable=r.ok&&j.result==='PONG';
    }catch{}
  }

  const storefrontReady=
    checks.shopifyAllowedShop&&
    checks.shopifyStorefrontToken&&
    shopifyStorefrontVerified&&
    checks.webhookBaseUrlConfigured&&
    checks.webhookBaseUrlValid;

  const sandboxOrderReady=
    checks.shopifyClientId&&
    checks.shopifyClientSecret&&
    checks.shopifyShopMatchesAllowed&&
    checks.shopifyAllowedShop&&
    checks.webhookBaseUrlConfigured&&
    checks.webhookBaseUrlValid&&
    checks.cjCredentials&&
    checks.redisConfigured&&
    redisReachable&&
    checks.cjSandboxEnabled&&
    checks.maxItems&&
    checks.maxOrderValue&&
    checks.maxFreightUsd&&
    checks.limitCurrency;

  const blockers=[];
  const warnings=[];
  const advisories=[];
  if(!checks.shopifyClientSecret)blockers.push('SHOPIFY_CLIENT_SECRET');
  if(!checks.shopifyServerTokenConfigured)blockers.push('Shopify server session missing (configure SHOPIFY_ADMIN_ACCESS_TOKEN or encrypted OAuth session and reconnect)');
  if(!checks.shopifyClientId)blockers.push('SHOPIFY_CLIENT_ID');
  if(!checks.shopifyShopMatchesAllowed)blockers.push('SHOPIFY_SHOP');
  if(!checks.shopifyAllowedShop)blockers.push('SHOPIFY_ALLOWED_SHOP_DOMAIN');
  if(!checks.webhookBaseUrlConfigured||!checks.webhookBaseUrlValid)blockers.push('SHOPIFY_WEBHOOK_BASE_URL');
  if(!checks.cjSandboxEnabled)blockers.push('CJ_SANDBOX_ORDER_ENABLED');
  if(!checks.fulfillmentSyncEnabled)blockers.push('SHOPIFY_FULFILLMENT_SYNC_ENABLED');
  if(!checks.cjCredentials)blockers.push('CJ credentials');
  if(!checks.redisConfigured||!redisReachable)blockers.push('Redis');
  if(!checks.maxItems)blockers.push('CJ_MAX_ITEMS_PER_ORDER');
  if(!checks.maxOrderValue)blockers.push('CJ_MAX_ORDER_VALUE');
  if(!checks.maxFreightUsd)blockers.push('CJ_MAX_FREIGHT_USD');
  if(!checks.limitCurrency)blockers.push('CJ_ORDER_LIMIT_CURRENCY');
  // A configured credential is not evidence that the external service works.
  // Surface every failed release dependency to the one-action diagnostic/UI.
  if(!shopifyAdminVerified)blockers.push('Shopify Admin API connection unverified');
  if(!shopifyWebhookVerified)blockers.push('Shopify ORDERS_PAID webhook registration unverified');
  if(!shopifyFulfillmentScopeVerified)blockers.push('Shopify fulfillment write scope unverified');
  if(!shopifyInventoryScopesVerified)blockers.push('Shopify inventory read/write scopes unverified');
  if(!cjApiVerified)blockers.push('CJ API connection unverified');
  if(!storefrontReady)warnings.push('Shopify Storefront API connection unverified; backend sandbox validation can continue');
  const legalChecks=['legalSellerName','legalRepresentative','legalAddress','legalPhone','legalEmail','legalPaymentTiming','legalShippingWindow','legalReturnDays','legalReturnConditions','legalReturnShipping','legalAdditionalFees','legalPrivacyContact'];
  const legalReady=!legalReadFailed&&legalChecks.every(k=>checks[k]);
  const marketDeliveryCoverage=compareMarketDeliveryCountries(shopifyMarketsAudit,shopifyDeliveryAudit);
  if(legalReadFailed)blockers.push('保存済みの法務情報を読み取れませんでした。未入力とは限りません。保存先と暗号化設定を確認してください。');
  else if(!legalReady)blockers.push('ODDLY legal/policy information incomplete');
  if(shopifyDeliveryAudit.japanExpressDetected)warnings.push('日本向けの速達設定があります。CJの通常便見積もりでは速達の納期と追加費用を確認できません。対象商品と配送方法を照合してください。');
  if(checks.realShopifyOrdersAllowedInSandbox)warnings.push('CJ_ALLOW_REAL_SHOPIFY_ORDERS_IN_SANDBOX is enabled');
  if(checks.liveShopifyPublishEnabled)warnings.push('SHOPIFY_LIVE_PUBLISH_ENABLED is enabled');
  if(checks.adsLiveEnabled)warnings.push('ADS_LIVE_ENABLED is enabled');
  if(checks.checkoutEnabled)warnings.push('ODDLY_CHECKOUT_ENABLED is enabled before final launch');
  if(checks.searchIndexEnabled)warnings.push('ODDLY_SEARCH_INDEX_ENABLED is enabled before final launch');
  if(!checks.shopifyStorefrontToken)warnings.push('SHOPIFY_STOREFRONT_ACCESS_TOKEN is not configured');
  if(!checks.fulfillmentSyncEnabled)warnings.push('SHOPIFY_FULFILLMENT_SYNC_ENABLED is disabled');
  if(!checks.stockSyncEnabled)advisories.push('CJ_SHOPIFY_STOCK_SYNC_ENABLED is disabled; stock sync remains dry-run only');
  if(checks.fulfillmentSyncEnabled&&!checks.redisConfigured)warnings.push('Fulfillment sync enabled without Redis');

  return res.status(200).json({
    ok:true,
    checkVersion:6,
    safetyContract:"sandbox-v1",
    checkedAt:new Date().toISOString(),
    verification:"read-only-connectivity",
    mode:"sandbox",
    checks,
    redisReachable,
    externalChecks:{redisPing:redisReachable,shopifyStorefrontVerified,shopifyAdminVerified,shopifyWebhookVerified,shopifyFulfillmentScopeVerified,shopifyInventoryScopesVerified,cjApiVerified,fulfillmentVerified:false},
    storefrontReady,
    shopifyStorefrontVerified,
    shopifyServerAuthReady:checks.shopifyServerTokenConfigured&&shopifyAdminVerified,
    aioGeoAuditRequired:Boolean(checks.shopifyStorefrontToken&&checks.shopifyAllowedShop),
    aioGeoAuditEndpoint:'/api/storefront-products',
    sandboxOrderReady,
    fulfillmentSyncOptIn:checks.fulfillmentSyncEnabled,
    liveCjOrdersEnabled:false,
    legalReady,
    auditScopeStatus,
    shopifyPolicyAudit,
    shopifyDeliveryAudit,
    shopifyMarketsAudit,
    marketDeliveryCoverage,
    legalReadFailed,
    legalSource:legalReadFailed?'unavailable':Object.keys(legal).length?'encrypted-redis':'environment',
    checkoutEnabled:checks.checkoutEnabled,
    // Connectivity and sandbox eligibility do not establish live launch readiness.
    prelaunchReady:false,
    readyForLive:false,
    liveIntegrationVerified:false,
    completionEvidence:{
      variantLevelInventoryVerified:false,
      shopifyDraftCreationEndToEndVerified:false,
      realOrderFulfillmentTrackingReturnsVerified:false,
      ninePetProductsSupplierAndFreightVerified:false,
      tenPetProductsSupplierVerified:false,
      stockSyncSafetyRegressionVerified:true,
      comprehensiveLivePrelaunchAuditPassed:false
    },
    remainingLiveVerification:[...(auditScopeStatus.verified?auditScopeStatus.missing.map(scope=>'Shopify監査権限不足：'+scope):[]),...(auditScopeStatus.verified&&auditScopeStatus.missing.length&&auditScopeStatus.credentialSource==='environment-token'?[auditScopeStatus.alternateSessionStatus==='required-scopes-present'?'固定Shopifyトークンが必要権限のある保存済みOAuthセッションより優先されています。認証設定の切替が必要です。':'固定Shopifyトークンの監査権限を確認してください。OAuth再接続だけでは固定トークンは更新されません。']:[]),...(!shopifyPolicyAudit.verified?['Shopifyポリシーの実環境確認']:[]),...(shopifyPolicyAudit.verified&&!shopifyPolicyAudit.storeNameMatches?['Shopify店舗名ODDLYの確認']:[]),...shopifyPolicyAudit.missingTypes.map(type=>'Shopifyポリシー未登録：'+type),...(!shopifyDeliveryAudit.verified?['Shopify配送設定の実環境確認']:shopifyDeliveryAudit.locationsWithoutRates>0?['Shopify配送料未設定のロケーション確認']:[]),...(!shopifyMarketsAudit.verified?['Shopify販売市場の実環境確認']:shopifyMarketsAudit.activeCount===0?['Shopify有効な販売市場なし']:[]),...(!shopifyMarketsAudit.countryCoverageVerified?['Shopify販売対象国の完全照合']:!shopifyMarketsAudit.internationalActive?['海外販売市場が未有効化']:[]),...(!marketDeliveryCoverage.verified?['販売市場と配送設定の国コード照合']:marketDeliveryCoverage.activeWithoutConfiguredRate.map(code=>'販売市場に対応する配送設定なし：'+code)),'Shopify特商法表記・配送対象市場・返品条件の内容照合','CJの販売バリエーション別実在庫dry-run','承認済み2商品のCJ・Shopify在庫一致と過去の同期実行記録の読み取り専用照合（再書き込み禁止）','Sandbox注文・発送・追跡の実連携','返品フローの実確認','現在の全下書き商品の最新仕入先・送料・利益確認','公開前総合監査'],
    blockers,
    warnings,
    advisories,
    safeToTest:blockers.length===0&&sandboxOrderReady&&shopifyAdminVerified&&shopifyWebhookVerified&&shopifyFulfillmentScopeVerified&&shopifyInventoryScopesVerified&&cjApiVerified&&checks.fulfillmentSyncEnabled&&!checks.realShopifyOrdersAllowedInSandbox&&!checks.liveShopifyPublishEnabled&&!checks.adsLiveEnabled&&!checks.checkoutEnabled&&!checks.searchIndexEnabled,
    note:"SafeToTest covers backend sandbox validation only: Shopify Admin, inventory read/write scopes, fulfillment access scope, ORDERS_PAID webhook registration, CJ API and Redis connectivity. Shopify Storefront API is optional for this backend sandbox phase. Actual webhook delivery and fulfillment still require sandbox evidence. Stock synchronization requires read-only reconciliation and historical execution evidence; do not repeat approved inventory writes. No live order, fulfillment, payment, publication or advertising action was performed."
  });
}
