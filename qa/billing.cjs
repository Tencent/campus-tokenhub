// Run from the repository root. Reuse the native storage smoke's fixtures and transaction path.
const fs = require("node:fs"),
  cp = require("node:child_process"),
  path = require("node:path");
const cwd = path.resolve(
  "campus-tokenhub-assign/local-stack/octafuse-gateway/scripts/smoke"
);
const db = "qa_bill_" + require("node:crypto").randomBytes(6).toString("hex");
function docker(command, input) {
  return cp.execFileSync(
    "docker",
    ["exec", "-i", "campus-tokenhub-both-postgres", "sh", "-c", command],
    { input, maxBuffer: 32 * 1024 * 1024 }
  );
}
const extra = `
 const sql=ctx.client.raw;
 const check=(label,got,want)=>{const ok=JSON.stringify(got)===JSON.stringify(want);console.log(JSON.stringify({label,got,want,ok}));if(!ok)process.exitCode=1};
 const money=roundGatewayMoney;
 async function totals(uid){const [s]=await sql.unsafe('select count(*) n,sum(charged_cost) cost,sum(charged_wallet_cost) wallet,sum(charged_grant_cost) gift from api_key_request_logs where user_id=$1',[uid]);return [+s.n,+s.cost,+s.wallet,+s.gift]}
 const audits=async()=> (await sql.unsafe("select after_user_snapshot::jsonb->>'budget_spent' spent from user_audit_logs where user_id=$1 and event_type='usage_charge'",[user.id])).map(r=>Number(r.spent));
 check('B01 logs',await totals(user.id),[2,0.12,0,0]);check('B01 audit count',(await audits()).length,2);
 check('B02 wallet',grant2.walletGranted,5);check('B03 split',await totals(crossUser.id),[2,0.18,0.08,0]);
 const charge=(id,c,key=k1,props={})=>insertRequestUsageAndChargeTx(repos,{userId:user.id,requestLog:{...buildRequestLog({id,userId:user.id,apiKeyId:key.key_id,charged:c}),...props},shouldChargeBudget:c>0,beforeSpent:0.12,chargedCost:c,audit:buildUsageAudit(u0,0.12,c,key.key_id,id)});
 const spent=async()=>Number((await getUserBudgetSnapshot(repos,user.id)).budgetSpent);
 try{await charge(log1,0.05)}catch(e){if((e.cause?.code??e.code)!=='23505')throw e}
 check('B04 replay: spent, logs, audits',[await spent(),(await totals(user.id))[0],(await audits()).length],[0.12,2,2]);
 await Promise.all(Array.from({length:40},(_,i)=>charge(crypto.randomUUID(),0.000001,i%2?k1:k2)));
 check('B05 concurrent microcharges',[await spent(),...await totals(user.id),(await audits()).length],[0.12004,42,0.12004,0,0,42]);
 check('B05 highest audit snapshot',Math.max(...await audits()),0.12004);
 await charge(crypto.randomUUID(),0,k2,{status:'error',modelId:'other'});
 const {runPortalUsageBackfill,queryPortalUsageSummary}=await import('../../packages/admin/lib/portal-usage/service.ts');
 const now=new Date(Date.now()+5000);
 const backfill=(now)=>runPortalUsageBackfill(repos,{now,batchMinutes:60});
 await Promise.all([backfill(now),backfill(now)]);await backfill(now);
 const summary=async()=>queryPortalUsageSummary(repos,user.id,7,now);
 const s=await summary();const sum=(a,k)=>money(a.reduce((acc,x)=>acc+x[k],0));
 check('S01 portal after 3 backfills',[s.kpis.requests,s.kpis.cost,s.kpis.tokens.input,s.kpis.tokens.output,s.kpis.error_count],[43,0.12004,43,43,1]);
 check('S01 model, day, hourly, key',[sum(s.models,'cost'),sum(s.series,'cost'),sum(s.hourly,'requests'),sum(s.series_by_key.flatMap(k=>k.points),'cost')],[0.12004,0.12004,43,0.12004]);
 await charge(crypto.randomUUID(),0.03,k1,{createdAt:new Date(now.getTime()-2000).toISOString()});
 await backfill(new Date(now.getTime()+60000));const late=await summary();
 check('S01 late arrival: requests, cost',[late.kpis.requests,late.kpis.cost],(await totals(user.id)).slice(0,2));
 check('S01 late arrival: hourly vs KPI',sum(late.hourly,'requests'),late.kpis.requests);
 const {recordUsage}=await import('../../packages/proxy/src/services/usage-tracker.ts');
 const {createAdminModelDailyGrant}=await import('../../packages/admin/lib/services/admin/model-grants-service.ts');
 const call=async(model='qa-a',status='success',overrides={})=>{
 const requestLogId=crypto.randomUUID();
 await recordUsage(repos,{requestLogId,user_id:user.id,user_email:user.email,api_key_id:k1.key_id,model_id:model,provider_id:'smoke-provider',request_protocol:'openai',upstream_protocol:'openai',status,route_group:'default',model_pricing_profile:JSON.stringify({tiers:[{upto:null,input_price:4,output_price:12,cache_read_price:1,cache_write_price:5}]}),usage:{input_tokens:10000,cache_read_tokens:2000,cache_write_tokens:1000,output_tokens:1000,total_tokens:11000,reasoning_tokens:0},...overrides});return requestLogId};
 const start=await spent();const batch=await Promise.all(Array.from({length:12},()=>call()));
 check('B07 12 x (7000*4 + 2000*1 + 1000*5 + 1000*12) / 1M',money(await spent()-start),0.564);
 const snapshots=await sql.unsafe("select after_user_snapshot::jsonb->>'budget_spent' spent from user_audit_logs where request_log_id=any($1::text[])",[batch]);
 check('B05 proxy: distinct after-spent states',new Set(snapshots.map(x=>x.spent)).size,12);
 const beforeError=await spent();const errId=await call('qa-a','error');const [errLog]=await sql.unsafe('select charged_cost from api_key_request_logs where id=$1',[errId]);
 check('B07 error balance delta',money(await spent()-beforeError),0);
 check('S01 error log vs actual debit',+errLog.charged_cost,money(await spent()-beforeError));
 const grant=async(ids,ref)=>createAdminModelDailyGrant(repos,user.id,{model_ids:ids,amount:0.03,external_ref:ref});
 const first=await grant(['qa-a'],'qa-grant');const dup=await grant(['qa-a'],'qa-grant');check('B06 replay',[first.status,dup.status],['applied','duplicate']);
 const pre=await spent();await call('qa-b');check('B06 other model',money(await spent()-pre),0.047);
 const preA=await spent();await call();check('B06 allowed model partial grant',money(await spent()-preA),0.017);
 let invalid='accepted';try{await grant([null,'  ',123],'qa-invalid')}catch(e){invalid=e.name}
 check('B06 invalid list',invalid,'ModelGrantValidationError');const preBad=await spent();await call('qa-z');check('B06 unrelated model after invalid grant',money(await spent()-preBad),0.047);
 const pair=async(model)=>{
   const before=await totals(user.id),prev=await spent();await Promise.all([call(model),call(model)]);
   const after=await totals(user.id);return [money(await spent()-prev),money(after[2]-before[2]),money(after[3]-before[3])];
 };
 await sql.unsafe('update users set budget_max=budget_spent+0.047 where id=$1',[user.id]);
 check('B08 concurrent last period: period/wallet/grant',await pair('qa-last'),[0.047,0.047,0]);
 await sql.unsafe('update users set budget_max=1000 where id=$1',[user.id]);
 await createAdminModelDailyGrant(repos,user.id,{model_ids:['qa-race'],amount:0.047,external_ref:'grant-race'});
 check('B09 concurrent last grant: period/wallet/grant',await pair('qa-race'),[0.047,0,0.047]);
`;
const src = fs.readFileSync(
  path.join(cwd, "test-storage-concurrent-charge.ts"),
  "utf8"
);
const marker = "await repos.users.deleteUserHard(crossUser.id);";
if (!src.includes(marker)) throw Error("storage smoke changed");
const test =
  src
    .slice(0, src.indexOf("const isMainModule"))
    .replace(marker, extra + marker) +
  `\nrunStorageConcurrentChargeSmoke().catch(e=>{console.error(e.name,e.cause?.code??e.code,e.message.split('\\n')[0].slice(0,90));process.exit(2)})`;
docker(`createdb -U "$POSTGRES_USER" ${db}`);
try {
  const schema = docker(
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -n octafuse_gateway -s -O -x'
  );
  docker(`psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d ${db}`, schema);
  docker(`psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d ${db}`, fs.readFileSync(path.join(cwd, '../../packages/core/migrations-postgres/0046_portal_usage_pending.sql')));
  const init = `const {POSTGRES_USER:u,POSTGRES_PASSWORD:p}=process.env;process.env.DATABASE_URL='postgres://'+encodeURIComponent(u||'octafuse')+':'+encodeURIComponent(p)+'@127.0.0.1:5433/${db}';process.env.DATABASE_DRIVER='postgres';`;
  const r = cp.spawnSync(
    process.execPath,
    [
      "--env-file=../../../../.env.dual",
      "../../node_modules/tsx/dist/cli.mjs",
      "-e",
      init + test,
    ],
    { cwd, timeout: 60000, encoding: "utf8" }
  );
  if (r.stderr) console.error(r.stderr.slice(-400));
  console.log(
    r.stdout
      .split("\n")
      .filter((l) => !l.startsWith("[Gateway Usage]"))
      .join("\n")
  );
  if (r.stdout.includes("cleanup deleteUserHard ok"))
    fs.writeFileSync(
      "qa/billing.json",
      JSON.stringify(
        r.stdout
          .split("\n")
          .filter((l) => l.startsWith('{"label"'))
          .map(JSON.parse),
        null,
        2
      )
    );
  process.exitCode = r.status ?? 2;
} finally {
  docker(`dropdb --force -U "$POSTGRES_USER" ${db}`);
}
