const {pg,api,base,chromium,fs,crypto}=require('./run.cjs');
const {deriveVerifier}=require('../campus-tokenhub-assign/src/lib/auth/scram-client.ts');
const {applyUserDefaultsToUsers}=require('../campus-tokenhub-assign/src/lib/gateway/user-defaults.ts');
const db=s=>pg('set search_path to octafuse_gateway;'+s), name='qa'+Date.now(),password=crypto.randomUUID()+'Az8!';
async function bootstrap(){
const b=await chromium.launch({executablePath:fs.globSync(process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell')[0]});
const v=await deriveVerifier({password});
const fields='local_admin_mode,local_admin_username,local_admin_salt,local_admin_iterations,local_admin_stored_key,local_admin_server_key';
const restore=pg(`select ${fields.split(',').map(f=>`quote_nullable(${f})`).join("||','||")} from portal.login_config`);
try{
pg(`update portal.login_config set (${fields})=('on','${name}','${v.salt}',${v.iterations},'${v.storedKey}','${v.serverKey}')`);
const p=await b.newPage();await p.goto(base+'/tokenhub/portal/login');await p.waitForTimeout(1200);await p.locator('input:visible').first().fill(name);const input=p.locator('input[type=password]:visible').first();await input.fill(password);await input.press('Enter');await p.waitForTimeout(3500);
console.log('bootstrap',p.url().split('?')[0],db(`select count(distinct u.id),count(k.id) from users u left join api_keys k on u.id=k.user_id where u.external_user_id='local:${name}'`),(await p.innerText('body')).includes('账号正在开通中'));
}finally{pg(`update portal.login_config set (${fields})=(${restore}) where local_admin_username='${name}'`);await b.close();for(const id of db(`select id from users where external_user_id='local:${name}'`).split('\n').filter(Boolean))await api('DELETE','/'+id)}
}
async function quota(){const ids=[];try{
for(const source of ['campus-tokenhub','other'])ids.push((await api('POST','',{email:name+source+'@school.local',external_system:source,external_user_id:name,budget_max:12,budget_base:12,budget_period:'monthly'})).id);
const filter=ids.map(x=>`'${x}'`).join(',');db(`update users set budget_spent=3 where id in (${filter})`);
const cfg=require('../campus-tokenhub-assign/src/lib/config.ts').getConfig();Object.assign(cfg.defaults,{budgetMax:83,budgetPeriod:'monthly',rateLimitRpm:17,rateLimitTpm:16000});
const result=await applyUserDefaultsToUsers({overwrite:true},{admin:async(path,opt)=>{
if(opt.query){const q=new URLSearchParams({...opt.query,search:name});const res=await fetch(base+'/tokenhub/admin'+path+'?'+q,{headers:{authorization:'Bearer '+process.env.OCTAFUSE_ADMIN_API_KEY}});const j=await res.json();const data=j.data.filter(u=>ids.includes(u.id));return {data,total:data.length}}
const id=path.split('/').pop();if(!ids.includes(id))throw Error('unexpected target');return api('PATCH','/'+id,opt.body)}});
console.log(result,db(`select external_system,budget_max,budget_spent,rate_limit from users where id in (${filter})`));
}finally{for(const id of ids)await api('DELETE','/'+id)}}
bootstrap().then(quota).catch(e=>{console.log(e.name,e.message.split('\n')[0].slice(0,70));process.exitCode=1});
