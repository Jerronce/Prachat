import {createHandler} from '../api/prachat/handler.mjs';
import owner from './owner-test.json' with {type:'json'};
const keys=['FARAD_PRODUCTION_PRAEHIRE_SERVICE_ACCOUNT_JSON','FARAD_PRODUCTION_FIREBASE_SERVICE_ACCOUNT_JSON','FARAD_PRODUCTION_GROQ_API_KEY','FARAD_PRODUCTION_GROQ_FREE_TIER_CONFIRMED','FLUTTERWAVE_SECRET_KEY','PRACHAT_STAGE_OWNER_UID','PRACHAT_FREE_GRANT_CUTOVER_MS'];
if(typeof Deno!=='undefined')Deno.serve(createHandler({...Object.fromEntries(keys.map(k=>[k,Deno.env.get(k)||''])),PRACHAT_STAGE_OWNER_UID_SHA256:owner.ownerUidSha256},{testOnly:true}));
