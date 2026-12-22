(function(root){
 'use strict';
 const roles=['survivor','caregiver','learning','unsure'],answers=['yes','no','unsure','private'],goals=['daily','communication','caregiving','information','unsure'];
 function normalize(input){
  if(!input||!roles.includes(input.supportRole))throw Error('Please tell us who you are using PraChat for.');
  if(!goals.includes(input.supportGoal))throw Error('Please choose the kind of help you want.');
  if(input.supportRole==='survivor'&&!answers.includes(input.strokeSelfReport))throw Error('Please answer the stroke question. Not sure and Prefer not to say are valid answers.');
  if(input.consent!==true)throw Error('Please read and accept how these answers will be used.');
  return {version:1,supportRole:input.supportRole,supportGoal:input.supportGoal,strokeSelfReport:input.supportRole==='survivor'?input.strokeSelfReport:'not_applicable',consent:true};
 }
 function valid(profile){try{const answer=normalize(profile);return profile.version===1&&answer.version===1;}catch{return false;}}
 const api=Object.freeze({normalize,valid});if(typeof module==='object'&&module.exports)module.exports=api;else root.PraChatOnboarding=api;
})(typeof globalThis==='undefined'?this:globalThis);
