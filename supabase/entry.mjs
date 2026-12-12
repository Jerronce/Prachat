import {createHandler} from '../api/prachat/handler.mjs';
const keys=['FARAD_PRODUCTION_PRAEHIRE_SERVICE_ACCOUNT_JSON','FARAD_PRODUCTION_FIREBASE_SERVICE_ACCOUNT_JSON','FARAD_PRODUCTION_GROQ_API_KEY','FARAD_PRODUCTION_GROQ_FREE_TIER_CONFIRMED','FARAD_PRODUCTION_FLUTTERWAVE_SECRET_KEY','PRACHAT_PAYMENTS_VERIFIED'];
if(typeof Deno!=='undefined')Deno.serve(createHandler(Object.fromEntries(keys.map(k=>[k,Deno.env.get(k)||'']))));
