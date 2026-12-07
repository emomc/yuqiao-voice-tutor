import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VoiceController, classifyCommand} from '../public/voice-controller.mjs';
function fixture() {
  const events = [], log = [], states = [], transcript = [];
  let closed = 0;
  const c = new VoiceController({
    send:e => {events.push(e); log.push(e.type);},
    mute:value => log.push('mute:' + value),
    onState:s => states.push(s),
    onTranscript:t => transcript.push(t),
    onClose:() => closed++
  });
  c.connected();
  return {c,events,log,states,transcript,get closed(){return closed;}};
}
function respond(f, id='r1') {
  f.c.request();
  f.c.handle({type:'response.created',response:{id,metadata:{client_request:f.c.expectedToken}}});
  f.c.handle({type:'output_audio_buffer.started',response_id:id});
}
test('明确暂停命令识别，引用和否定语句不误暂停',() => {
  for(const t of ['等一下。','请等一下','让我想一想','暂停一下','等一下，让我想想','请等一下，我思考一下']) assert.equal(classifyCommand(t),'pause');
  for(const t of ['摊主说等一下是什么意思','不要暂停','别等一下，继续','这家菜叫等一下']) assert.equal(classifyCommand(t),null);
  assert.equal(classifyCommand('好了，继续吧'),'resume');
  assert.equal(classifyCommand('再说一遍'),'repeat');
});
test('开口先本机静音，再取消和清空未播放音频',() => {
  const f=fixture(); respond(f); f.log.length=0;
  f.c.speechStarted('u1');
  assert.deepEqual(f.log,['mute:true','response.cancel','output_audio_buffer.clear']);
  assert.equal(f.c.state,'user-speaking');
});
test('暂停期间忽略迟到语音和字幕，不自动推进',() => {
  const f=fixture(); respond(f); f.c.pause();
  const requests=f.events.filter(e=>e.type==='response.create').length;
  f.c.handle({type:'output_audio_buffer.started',response_id:'r1'});
  f.c.handle({type:'response.output_audio_transcript.done',response_id:'r1',transcript:'迟到回应'});
  f.c.handle({type:'input_audio_buffer.timeout_triggered'});
  f.c.speechStopped();
  assert.equal(f.c.state,'paused');
  assert.equal(f.transcript.length,0);
  assert.equal(f.events.filter(e=>e.type==='response.create').length,requests);
});
test('暂停后的普通回答从上下文移除，不能算作完成证据',() => {
  const f=fixture(); f.c.pause(); f.c.transcript('我要两斤','u2');
  assert.equal(f.c.turn,0);
  assert.equal(f.c.state,'paused');
  assert(f.events.some(e=>e.type==='conversation.item.delete'&&e.item_id==='u2'));
});
test('恢复等待取消确认，之后只产生一次新回应',() => {
  const f=fixture(); respond(f); f.c.pause(); f.c.resume();
  assert.equal(f.events.filter(e=>e.type==='response.create').length,1);
  f.c.handle({type:'response.done',response:{id:'r1',status:'cancelled'}});
  assert.equal(f.events.filter(e=>e.type==='response.create').length,2);
  assert.match(f.events.at(-1).response.instructions,/当前题/u);
});
test('普通插话等待原回应取消后再生成，不并行抢答',() => {
  const f=fixture(); respond(f); f.c.speechStarted('u1'); f.c.speechStopped();
  f.c.transcript('西红柿多少钱一斤','u1');
  assert.equal(f.events.filter(e=>e.type==='response.create').length,1);
  f.c.handle({type:'response.done',response:{id:'r1',status:'cancelled'}});
  assert.equal(f.events.filter(e=>e.type==='response.create').length,2);
  assert.equal(f.c.turn,1);
});
test('调慢语速只在取消完成后更新，并使用实际音频速度字段',() => {
  const f=fixture(); respond(f); f.c.slowDown();
  assert.equal(f.events.filter(e=>e.type==='session.update').length,0);
  f.c.handle({type:'response.done',response:{id:'r1',status:'cancelled'}});
  const update=f.events.find(e=>e.type==='session.update');
  assert.equal(update.session.audio.output.speed,.75);
  assert.equal(f.events.filter(e=>e.type==='response.create').length,2);
});
test('过期转写和重复转写不重复生成',() => {
  const f=fixture(); f.c.speechStarted('new');
  f.c.transcript('等一下','old');
  assert.equal(f.c.paused,false);
  f.c.transcript('我要两斤','new'); f.c.transcript('我要两斤','new');
  assert.equal(f.c.turn,1);
  assert.equal(f.events.filter(e=>e.type==='response.create').length,1);
});
test('已生成但尚未播放的回应也必须清空，恢复不能放出旧音频',() => {
  const f=fixture(); f.c.request();
  f.c.handle({type:'response.created',response:{id:'old',metadata:{client_request:f.c.expectedToken}}});
  f.c.handle({type:'response.done',response:{id:'old',status:'completed'}});
  f.c.pause(); assert(f.events.some(e=>e.type==='output_audio_buffer.clear'));
  f.c.resume(); f.c.handle({type:'output_audio_buffer.started',response_id:'old'});
  assert.notEqual(f.c.state,'speaking');
  assert.equal(f.log.at(-1),'output_audio_buffer.clear');
});
test('迟到的旧response.created不能覆盖新请求',() => {
  const f=fixture(); f.c.request();
  const token=f.c.expectedToken;
  f.c.handle({type:'response.created',response:{id:'old',metadata:{client_request:'older'}}});
  assert.equal(f.c.awaitingResponse,true);
  f.c.handle({type:'response.created',response:{id:'valid',metadata:{client_request:token}}});
  assert.equal(f.c.activeResponse,'valid');
});
test('停顿本身不产生回复、不计分、不增加轮次',() => {
  const f=fixture(); f.c.speechStopped();
  assert.equal(f.events.length,0);
  assert.equal(f.c.turn,0);
});
test('旧播放停止事件不能把正在播放的新回应切回等待',() => {
  const f=fixture(); respond(f,'new');
  f.c.handle({type:'output_audio_buffer.stopped',response_id:'old'});
  assert.equal(f.c.state,'speaking');
  assert.equal(f.c.playing,true);
});
test('已经完整播放的上一句不标记成打断',() => {
  let interrupted=0;
  const c=new VoiceController({send:()=>{},mute:()=>{},onInterruption:()=>interrupted++});
  c.connected(); c.request(); c.handle({type:'response.created',response:{id:'r'}});
  c.handle({type:'output_audio_buffer.started',response_id:'r'});
  c.handle({type:'response.done',response:{id:'r',status:'completed'}});
  c.handle({type:'output_audio_buffer.stopped',response_id:'r'});
  c.speechStarted('u');
  assert.equal(interrupted,0);
});
test('结束后关闭传输且忽略所有迟到事件',() => {
  const f=fixture(); respond(f); f.c.end();
  const size=f.events.length;
  f.c.handle({type:'response.created',response:{id:'late'}});
  f.c.handle({type:'output_audio_buffer.started',response_id:'late'});
  f.c.transcript('继续','u2');
  assert.equal(f.c.state,'ended');
  assert.equal(f.closed,1);
  assert.equal(f.events.length,size);
});
