const test=require('node:test'),assert=require('node:assert/strict');
const host=process.env.FIRESTORE_EMULATOR_HOST;
if(!host)test('Shared-project Firestore security requires the real local emulator',{skip:'Run through Firebase emulators:exec.'},()=>{});
else{
 if(!/^(127\.0\.0\.1|localhost):\d+$/.test(host))throw Error('Local emulator required');
 const project='demo-prae-shared',base='http://'+host+'/v1/projects/'+project+'/databases/(default)/documents/';
 const value=v=>typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{integerValue:String(v)}:Array.isArray(v)?{arrayValue:{values:v.map(value)}}:v&&typeof v==='object'?{mapValue:{fields:fields(v)}}:{stringValue:String(v)};
 const fields=v=>Object.fromEntries(Object.entries(v).map(([k,x])=>[k,value(x)]));
 const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const token=(uid,extra={})=>{const now=Math.floor(Date.now()/1000);return b64({alg:'none',typ:'JWT'})+'.'+b64({sub:uid,user_id:uid,iss:'https://securetoken.google.com/'+project,aud:project,iat:now,exp:now+300,firebase:{sign_in_provider:'password',identities:{}},...extra})+'.';};
 const call=(method,path,data,who)=>fetch(base+path,{method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'},...(data?{body:JSON.stringify({fields:fields(data)})}:{})});
 test('ordinary accounts can maintain profiles but cannot change billing or promote themselves',async()=>{
  const a=token('fixture-alice',{email:'alice@example.invalid',email_verified:true}),b=token('fixture-bob',{email:'bob@example.invalid',email_verified:true});
  const profile={uid:'fixture-alice',email:'alice@example.invalid',accountType:'free_tier',name:'Fixture member',prachat:{acceptedStrokeUse:true,acceptedMedicalDisclaimer:true}};
  assert.equal((await call('PATCH','users/fixture-alice',profile,a)).status,200);
  assert.equal((await call('GET','users/fixture-alice',null,b)).status,403);
  assert.equal((await call('PATCH','users/fixture-alice',{...profile,name:'New fixture name'},a)).status,200);
  assert.equal((await call('PATCH','users/fixture-alice',{...profile,email:'bob@example.invalid'},a)).status,403);
  for(const patch of [{accountType:'premium'},{subscription_status:'active'},{premium_access:{prachat:true}},{admin:true},{role:'admin'}])assert.equal((await call('PATCH','users/fixture-alice',{...profile,...patch},a)).status,403);
  assert.equal((await call('PATCH','subscriptions/fixture-alice',{status:'active'},a)).status,403);
  assert.equal((await call('PATCH','payment_verifications/fixture-receipt',{userId:'fixture-alice'},a)).status,403);
  assert.equal((await call('PATCH','users/fixture-alice/subscriptions/fake',{status:'active'},a)).status,403);
  assert.equal((await call('PATCH','users/fixture-alice/notes/local',{text:'synthetic note'},a)).status,200);
 });
 test('paid records survive profile edits; unverified admin tokens are denied',async()=>{
  const profile={uid:'fixture-paid',name:'Fixture paid',subscription:{status:'active',productTier:'ecosystem_pass'},premium_access:{prachat:true},prachat:{acceptedStrokeUse:true,acceptedMedicalDisclaimer:true}};
  assert.equal((await call('PATCH','users/fixture-paid',profile,'owner')).status,200);
  const member=token('fixture-paid',{email_verified:true});
  assert.equal((await call('PATCH','users/fixture-paid',{...profile,name:'Updated fixture paid'},member)).status,200);
  const saved=await (await call('GET','users/fixture-paid',null,member)).json();assert.equal(saved.fields.subscription.mapValue.fields.status.stringValue,'active');
  assert.equal((await call('PATCH','users/fixture-paid',{...profile,subscription:{status:'expired'}},member)).status,403);
  assert.equal((await call('GET','users/fixture-paid',null,token('stranger',{email:'owner@example.invalid',email_verified:false,admin:true}))).status,403);
 });
 test('legacy profile binding preserves paid fields and interview history remains private',async()=>{
  const a=token('fixture-legacy',{email:'legacy@example.invalid',email_verified:true}),b=token('fixture-other',{email_verified:true});
  const old={email:'legacy@example.invalid',subscription:{status:'active',productTier:'ecosystem_pass'}};
  assert.equal((await call('PATCH','users/fixture-legacy',old,'owner')).status,200);
  assert.equal((await call('PATCH','users/fixture-legacy',{...old,uid:'fixture-legacy',name:'Updated legacy fixture'},a)).status,200);
  assert.equal((await call('PATCH','users/fixture-legacy',{...old,uid:'fixture-other'},a)).status,403);
  assert.equal((await call('PATCH','chats/owned-legacy',{userId:'fixture-legacy',message:'Synthetic interview text',sender:'user'},'owner')).status,200);
  assert.equal((await call('GET','chats/owned-legacy',null,a)).status,200);
  assert.equal((await call('GET','chats/owned-legacy',null,b)).status,403);
  assert.equal((await call('PATCH','chats/forged',{userId:'fixture-other',message:'Synthetic text',sender:'user'},a)).status,403);
 });
}
