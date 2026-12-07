import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeServer, makeSession, bank} from '../server.mjs';
async function run(options, fn) {
  const server=makeServer(options);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  try {await fn(origin);} finally {await new Promise(resolve=>server.close(resolve));}
}
test('250题可用，实时会话只包含当前题，并关闭自动回复',() => {
  assert.equal(bank.length,250);
  const s=makeSession({taskId:'D01-10',level:'L3'});
  assert.match(s.instructions,/礼貌取消一项购买/u);
  assert(!s.instructions.includes('询问老年大学'));
  assert.equal(s.audio.input.turn_detection.eagerness,'low');
  assert.equal(s.audio.input.turn_detection.create_response,false);
  assert.equal(s.audio.input.turn_detection.interrupt_response,true);
  assert.throws(()=>makeSession({taskId:'BAD',level:'L3'}));
});
test('无密钥返回明确未配置状态，网页和接口不输出密钥',async()=> {
  await run({apiKey:''},async origin=>{
    const status=await (await fetch(origin+'/api/status')).json();
    assert.equal(status.configured,false);
    const response=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'});
    assert.equal(response.status,503);
    assert.equal((await response.json()).code,'NOT_CONFIGURED');
    assert.equal((await fetch(origin+'/.env.local')).status,404);
  });
});
test('拒绝跨来源及不合法题目，服务商调用前已校验',async()=>{
  let called=false;
  await run({apiKey:'test-key',fetcher:async()=>{called=true;}},async origin=>{
    const cross=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:'https://other.example','Content-Type':'application/json'},body:'{}'});
    assert.equal(cross.status,403);
    const bad=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({sdp:'v=0\r\n'+'a'.repeat(30),taskId:'BAD'})});
    assert.equal(bad.status,400); assert.equal(called,false);
  });
});
test('SDP代理以服务器密钥发起请求，结果中没有密钥',async()=>{
  const key='server-only-test-secret';
  let request;
  await run({apiKey:key,fetcher:async(url,opts)=>{request={url,opts};return new Response('v=0\r\nanswer',{status:200});}},async origin=>{
    const response=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({sdp:'v=0\r\n'+'a'.repeat(30),taskId:'D01-1',level:'L3'})});
    assert.equal(response.status,200);
    assert.equal(await response.text(),'v=0\r\nanswer');
    assert.equal(request.opts.headers.Authorization,'Bearer '+key);
    assert.equal(request.opts.redirect,'error');
    const session=JSON.parse(request.opts.body.get('session'));
    assert.equal(session.audio.output.speed,.85);
    assert(!JSON.stringify(session).includes(key));
  });
});
test('提供商错误正文不会泄露给浏览器',async()=>{
  await run({apiKey:'secret-value',fetcher:async()=>new Response('secret-value internal trace',{status:401})},async origin=>{
    const response=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({sdp:'v=0\r\n'+'a'.repeat(30)})});
    assert.equal(response.status,502);
    assert(!(await response.text()).includes('secret-value'));
  });
});
