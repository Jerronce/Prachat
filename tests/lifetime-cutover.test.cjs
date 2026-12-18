const test=require('node:test'),assert=require('node:assert/strict');const {createService}=require('../api/prachat/core.cjs');
class Store{rows=new Map();queue=Promise.resolve();get(t,id){return Promise.resolve(this.rows.get(t+'/'+id));}run(fn){const result=this.queue.then(()=>fn({get:(t,id)=>this.get(t,id),set:(t,id,row)=>this.rows.set(t+'/'+id,row)}));this.queue=result.catch(()=>{});return result;}}
test('new free cohort never gets another allowance at month change, while legacy contracts stay unchanged',async()=>{
 const store=new Store();let clock=Date.UTC(2026,11,18);const cutoff=clock-1000,actor={uid:'synthetic-new',accountCreatedAt:clock,emailVerified:true};
 store.rows.set('users/'+actor.uid,{prachat:{acceptedStrokeUse:true,acceptedMedicalDisclaimer:true,onboarding:{version:1,supportRole:'caregiver',supportGoal:'information',strokeSelfReport:'not_applicable',consent:true}}});
 const service=createService({store,clock:()=>clock,freeGrantCutover:String(cutoff),ai:{reply:async()=> 'A synthetic answer.'}});
 assert.equal((await service.account(actor)).period,'lifetime');await service.chat(actor,{prompt:'General support question',requestId:'fixture-message-1'});assert.equal((await service.account(actor)).used,1);
 clock=Date.UTC(2027,0,18);assert.equal((await service.account(actor)).used,1);assert.equal((await service.account({...actor,accountCreatedAt:cutoff-1})).period,'2027-01');
});
