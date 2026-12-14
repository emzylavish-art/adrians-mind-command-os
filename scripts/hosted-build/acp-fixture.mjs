import { createInterface } from "node:readline";
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...value})+"\n");
let mode,request;
for await(const line of lines){
 const msg=JSON.parse(line);
 if(msg.method==="initialize")send({id:msg.id,result:{protocolVersion:1}});
 else if(msg.method==="session/new")send({id:msg.id,result:{sessionId:"fixture"}});
 else if(msg.method==="session/set_mode"){mode=msg.params.modeId;send({id:msg.id,result:{}});}
 else if(msg.method==="session/prompt"){request=msg;send({id:"write",method:"fs/write_text_file",params:{path:"note.txt",content:"updated"}});}
 else if(msg.id==="write"){
  if(mode==="auto"?msg.error:!msg.error){send({id:request.id,error:{code:-1,message:"unexpected write decision"}});continue;}
  send({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ACP fixture completed"}}}});
  send({id:request.id,result:{stopReason:request.params.prompt[0].text==="incomplete"?"max_tokens":"end_turn"}});
 }
}
