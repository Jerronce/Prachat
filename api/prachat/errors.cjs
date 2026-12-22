'use strict';
class Fault extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code;}}
const fail=(status,code,message)=>{throw new Fault(status,code,message);};module.exports={Fault,fail};
