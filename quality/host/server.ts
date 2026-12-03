import {data,spawnWorker} from 'acde:backend';
const encoder=new TextEncoder(), decoder=new TextDecoder();
async function nativeRoundTrip(){
  let output='';
  const worker=spawnWorker(new URL('./workers/linux-x64/host-check',import.meta.url),[],{stdout: bytes=>{output+=decoder.decode(bytes,{stream:true});},stderr: bytes=>{console.error('Worker:',decoder.decode(bytes));}});
  await worker.write(encoder.encode('sample text\n')); await worker.closeStdin();
  const result=await worker.exited;return {output:output.trim(),code:result.code};
}
export default {async fetch(req:Request){
  if(new URL(req.url).pathname!=='/api/check')return new Response('not found',{status:404});
  try {
    const listing=await data.list();const marker='previous-run.txt';
    const previous=listing.includes(marker)?decoder.decode(await data.readFile(marker)):'';
    await data.writeFile(marker,encoder.encode('persisted'));
    return Response.json({previous,native:await nativeRoundTrip()});
  } catch(err){return Response.json({error:String(err)},{status:500});}
}};