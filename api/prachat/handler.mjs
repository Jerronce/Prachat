import accounts from './google.cjs';import database from './store.cjs';import core from './core.cjs';import errors from './errors.cjs';import upstream from './providers.cjs';import {createHash} from 'node:crypto';
function scoped(store,prefix){const table=name=>{if(!/^[a-z][a-z0-9_]{0,74}$/.test(name))throw Error('Invalid collection');return prefix+name;};return {get:(t,id)=>store.get(table(t),id),query:(t,f,v,l)=>store.query(table(t),f,v,l),run:fn=>store.run(tx=>fn({get:(t,id)=>tx.get(table(t),id),set:(t,id,value)=>tx.set(table(t),id,value)}))};}
export function createHandler(input,{testOnly=false,makeService}={}){
 const origins=['https://prachat.praetechnologies.online','https://prachat.web.app','https://prachat.firebaseapp.com'];let runtime;
 return async request=>{const origin=request.headers.get('Origin'),headers={'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(origins.includes(origin)?{'Access-Control-Allow-Origin':origin,Vary:'Origin'}:{})},json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
  try{
   if(origin&&!origins.includes(origin))throw new errors.Fault(403,'ORIGIN_NOT_ALLOWED','This website is not allowed.');
   if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Authorization'}});
   const route=new URL(request.url).pathname.replace(/^\/(?:functions\/v1\/)?prachat(?:-staging)?(?=\/|$)/,'').replace(/^\/api\/prachat/,'')||'/';
   if(route==='/health'&&request.method==='GET')return json({service:'prachat',testOnly,purchasesEnabled:testOnly||input.PRACHAT_PAYMENTS_VERIFIED==='true',livePaymentsEnabled:!testOnly&&input.PRACHAT_PAYMENTS_VERIFIED==='true',healthDataStoredByApi:false});
   const bearer=request.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];if(!bearer)throw new errors.Fault(401,'AUTH_REQUIRED','Please sign in first.');
   if(!runtime){if(makeService)runtime=makeService();else{const google=accounts.googleAccess({credentials:input.FARAD_PRODUCTION_PRAEHIRE_SERVICE_ACCOUNT_JSON}),foreign=accounts.googleAccess({credentials:input.FARAD_PRODUCTION_FIREBASE_SERVICE_ACCOUNT_JSON});if(google.project()!=='praehire-ai'||foreign.project()!=='farad-5bc61')throw new errors.Fault(503,'SETUP_PENDING','Secure account setup is not ready.');const raw=database.firestoreRest({project:'praehire-ai',google}),farad=database.firestoreRest({project:'farad-5bc61',google:foreign}),store=testOnly?scoped(raw,'stage_prachat_20261210_'):raw,faradStore=testOnly?scoped(farad,'stage_prachat_20261210_'):farad;
    runtime={verify:accounts.firebaseVerifier({project:'praehire-ai',google}),service:core.createService({store,faradStore,faradLookup:async email=>{const u=await foreign.lookup('farad-5bc61',{email:[email]});return u?{uid:u.localId,emailVerified:u.emailVerified===true,disabled:u.disabled===true}:null;},...upstream.providers(input,{testOnly}),testOnly,purchasesEnabled:testOnly||input.PRACHAT_PAYMENTS_VERIFIED==='true'})};}
   }
   let decoded;try{decoded=await runtime.verify(bearer,true);}catch{throw new errors.Fault(401,'AUTH_REQUIRED','Your sign-in has expired. Please sign in again.');}
   const ownerMatches=input.PRACHAT_STAGE_OWNER_UID?decoded.uid===input.PRACHAT_STAGE_OWNER_UID:createHash('sha256').update(decoded.uid).digest('hex')===input.PRACHAT_STAGE_OWNER_UID_SHA256;
   if(testOnly&&(!ownerMatches||decoded.email_verified!==true))throw new errors.Fault(403,'OWNER_TEST_ONLY','This payment test is only for the authorized owner.');
   const actor={uid:testOnly?decoded.uid+'__prachat_test':decoded.uid,email:decoded.email||'',emailVerified:decoded.email_verified===true,accountCreatedAt:decoded.accountCreatedAt??null};
   let body={};if(request.method==='POST'){if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw new errors.Fault(400,'INVALID_BODY','Use a small JSON request.');const reader=request.body?.getReader(),chunks=[];let size=0;if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>24000){await reader.cancel();throw new errors.Fault(413,'INVALID_BODY','That request is too long. Please use a shorter message.');}chunks.push(value);}try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new errors.Fault(400,'INVALID_BODY','That request could not be read.');}if(!body||typeof body!=='object'||Array.isArray(body))throw new errors.Fault(400,'INVALID_BODY','Use a JSON object.');}
   await runtime.service.rate(actor);let result;
   if(route==='/account'&&['GET','POST'].includes(request.method))result=await runtime.service.account(actor,body.legacyUsage||{});
   else if(route==='/chat'&&request.method==='POST')result=await runtime.service.chat(actor,body);
   else if(route==='/payments/intents'&&request.method==='POST')result=await runtime.service.intent(actor,body);
   else if(route==='/payments/verify'&&request.method==='POST')result=await runtime.service.verify(actor,body);
   else throw new errors.Fault(404,'NOT_FOUND','This action is not available.');
   return json({ok:true,...result});
  }catch(e){return json({ok:false,error:{code:e instanceof errors.Fault?e.code:'SERVICE_UNAVAILABLE',message:e instanceof errors.Fault?e.message:'That action could not finish. Your existing notes and account have not been removed.'}},e instanceof errors.Fault?e.status:503);}
 };
}
