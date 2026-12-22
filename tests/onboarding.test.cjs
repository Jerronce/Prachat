const test=require('node:test'),assert=require('node:assert/strict'),onboarding=require('../www/onboarding.js');
test('required self-report accepts uncertainty and privacy without claiming diagnosis',()=>{
 for(const strokeSelfReport of ['yes','no','unsure','private']){const profile=onboarding.normalize({supportRole:'survivor',supportGoal:'daily',strokeSelfReport,consent:true});assert.equal(onboarding.valid(profile),true);assert.equal('verifiedStroke' in profile,false);assert.equal('diagnosis' in profile,false);}
 for(const supportRole of ['caregiver','learning','unsure']){const profile=onboarding.normalize({supportRole,supportGoal:'information',consent:true});assert.equal(profile.strokeSelfReport,'not_applicable');}
});
test('missing answers and consent cannot complete personal onboarding; unrelated data is not retained',()=>{
 const input={supportRole:'survivor',supportGoal:'daily',strokeSelfReport:'yes',consent:true};
 for(const name of ['supportRole','supportGoal','strokeSelfReport','consent']){const copy={...input};delete copy[name];assert.throws(()=>onboarding.normalize(copy));}
 assert.equal(onboarding.valid({...input,version:0}),false);
 assert.equal('privateNote' in onboarding.normalize({...input,privateNote:'not necessary'}),false);
});
