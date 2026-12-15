import handler from './license.mjs';
export default function activate(req,res){
 const {key,nonce,device}=req.body||{};
 return handler({method:req.method,headers:{},body:{action:'activate',key,nonce,device}},res);
}