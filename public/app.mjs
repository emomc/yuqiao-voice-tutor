import {VoiceController} from './voice-controller.mjs';
import {DemoTransport, RealtimeTransport} from './transports.mjs';
const $ = id => document.getElementById(id);
const labels = {L1:'跟着说',L2:'给点提示',L3:'自己说',L4:'练习应变'};
const views = {
  idle: ['您的节奏，您来决定','您好，我是小常伴。','练习时，说“等一下”就暂停，准备好后说“继续”。'],
  connecting: ['准备连接','正在准备语音…','稍等一下，连接后就可以直接开口。'],
  listening: ['正在听您说','您慢慢说，我在听。','可以停顿、改口，也可以说“等一下”。'],
  'user-speaking': ['您的时间，留给您','您慢慢说，我在听。','当前播音已停下，您可以接着说。'],
  thinking: ['正在准备回应','我听到了，稍等一下。','您还可以接着说，开口就能打断。'],
  speaking: ['小常伴正在说','想说话，随时开口。','您一开口，我就先停下来。'],
  paused: ['练习已暂停','好，先歇一会儿。','准备好后说“继续”，我们接着刚才练。'],
  ended: ['本次练习已结束','今天先练到这里。','您辛苦了。想再练时，重新开始就好。'],
  error: ['暂时没有连上','我们稍后再试。','您也可以先体验不采集声音的交互演示。']
};
let status, controller, transport, mode, startedAt, durationTimer, silenceTimer, noticeTimer;
let state = 'idle';
let messages = new Map();
let messageSequence = 0;
let currentAssistantId;
let starting = false;
const selectors = [$('role-select'),$('task-select'),$('level-select')];
function notify(message) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  $('notice').hidden = !message;
  if (message) noticeTimer = setTimeout(() => {$('notice').hidden = true;}, 7000);
}
function renderMessages() {
  $('messages').replaceChildren();
  for (const item of messages.values()) {
    const li = document.createElement('li');
    const who = document.createElement('strong');
    who.textContent = item.role === 'assistant' ? '小常伴' + (item.interrupted ? ' · 已打断' : '') : '您';
    li.append(who, document.createTextNode(item.text));
    if (item.interrupted) li.className = 'interrupted-message';
    $('messages').append(li);
  }
}
function transcript(event) {
  const id = event.id || event.role + '_' + (++messageSequence);
  if (event.role === 'assistant') {
    currentAssistantId = id;
    $('assistant-text').textContent = event.text;
    $('interrupted-label').hidden = true;
  }
  messages.set(id, {role:event.role,text:event.text});
  while (messages.size > 30) messages.delete(messages.keys().next().value);
  renderMessages();
}
function stateChanged(next) {
  state = next.state;
  const active = !['idle','ended','error'].includes(state);
  const view = views[state] || views.listening;
  $('status-zone').dataset.state = state;
  $('state-label').textContent = view[0];
  $('status-title').textContent = view[1];
  $('status-detail').textContent = next.detail || view[2];
  $('call-actions').hidden = !active;
  $('start-actions').hidden = active;
  $('start-live').disabled = starting || !status?.configured;
  $('start-demo').disabled = starting;
  $('pause').disabled = state === 'paused' || state === 'connecting';
  $('resume').disabled = state !== 'paused';
  $('repeat').disabled = state === 'paused' || state === 'connecting';
  $('slower').disabled = state === 'connecting' || next.speed <= .6;
  $('turn-count').textContent = next.turn + ' 次表达';
  selectors.forEach(el => {el.disabled = active;});
  $('demo-input').hidden = mode !== 'demo' || !active;
  $('mic-note').hidden = !active;
  $('mic-note').textContent = mode === 'live'
    ? (state === 'paused' ? '练习已暂停，麦克风仍在聆听“继续”。结束通话后会关闭麦克风。' : '实时模式会把声音传给语音服务。本页面不保存录音，结束后关闭麦克风。')
    : '交互演示不启用麦克风。示例发言由下方按钮或文字输入模拟。';
  clearTimeout(silenceTimer);
  if (state === 'listening') {
    silenceTimer = setTimeout(() => {
      if (state === 'listening') $('status-detail').textContent = '您慢慢想，不着急。准备好了再开口。';
    }, 8000);
  }
  if (state === 'ended' || state === 'error') {
    clearInterval(durationTimer);
    if (state === 'ended') $('assistant-text').textContent = '这次先练到这里，您辛苦了。';
  }
}
function exercise() {return {taskId:$('task-select').value,level:$('level-select').value};}
function showLesson() {
  const task = status.tasks.find(t => t.id === $('task-select').value);
  if (!task) return;
  $('lesson-title').textContent = task.title;
  $('goal').textContent = task.goal;
  $('role-tag').textContent = task.role_name;
  $('level-tag').textContent = labels[$('level-select').value];
}
function roleChanged() {
  $('task-select').replaceChildren();
  const tasks = status.tasks.filter(t => t.role_code === $('role-select').value);
  for (const task of tasks) $('task-select').add(new Option('第' + task.question_no + '题 · ' + task.title, task.id));
  showLesson();
}
async function start(nextMode) {
  if (starting || !['idle','ended','error'].includes(state)) return;
  starting = true;
  mode = nextMode;
  transport?.close();
  messages = new Map();
  currentAssistantId = null;
  $('messages').replaceChildren();
  $('interrupted-label').hidden = true;
  $('assistant-text').textContent = '我们可以从一次简单的生活对话开始。';
  if (mode === 'demo') {
    $('role-select').value = 'D01';
    roleChanged();
    $('task-select').value = 'D01-1';
    $('level-select').value = 'L3';
    showLesson();
  }
  controller = new VoiceController({
    send:event => transport?.send(event),
    mute:value => transport?.mute(value),
    onState:stateChanged,
    onTranscript:transcript,
    onClose:() => transport?.close(),
    onInterruption:() => {
      if (!currentAssistantId) return;
      $('interrupted-label').hidden = state === 'ended';
      if (messages.has(currentAssistantId)) messages.get(currentAssistantId).interrupted = true;
      renderMessages();
    },
    onNotice:notify
  });
  controller.emit('connecting');
  $('mode-badge').textContent = mode === 'demo' ? '交互演示 · 不采集声音' : '实时语音';
  $('mode-badge').classList.toggle('live', mode === 'live');
  $('service-note').hidden = true;
  transport = mode === 'demo'
    ? new DemoTransport({onEvent:e => controller.handle(e),onNotice:notify,voiceEnabled:$('demo-voice').checked})
    : new RealtimeTransport({onEvent:e => controller.handle(e),onError:message => controller.fail(message)});
  try {
    await transport.start(exercise());
    if (controller.state === 'ended') return;
    controller.connected();
    startedAt = performance.now();
    $('duration').textContent = '00:00';
    clearInterval(durationTimer);
    durationTimer = setInterval(() => {
      const seconds = Math.floor((performance.now() - startedAt) / 1000);
      $('duration').textContent = String(Math.floor(seconds / 60)).padStart(2,'0') + ':' + String(seconds % 60).padStart(2,'0');
    }, 1000);
    controller.request('第一次开始当前练习，只给一句短开场。不要改变当前题或难度，尊重称呼“您”。');
  } catch (error) {
    controller.fail(error.message || '连接失败，请稍后重试。');
  } finally {
    starting = false;
    $('start-live').disabled = !status?.configured;
    $('start-demo').disabled = false;
  }
}
$('start-demo').addEventListener('click',() => start('demo'));
$('start-live').addEventListener('click',() => start('live'));
$('pause').addEventListener('click',() => controller?.pause());
$('resume').addEventListener('click',() => controller?.resume());
$('repeat').addEventListener('click',() => controller?.repeat());
$('slower').addEventListener('click',() => controller?.slowDown());
$('end').addEventListener('click',() => controller?.end());
$('barge-in').addEventListener('click',() => controller?.speechStarted());
document.querySelectorAll('[data-say]').forEach(button => button.addEventListener('click',() => transport instanceof DemoTransport && transport.feedUser(button.dataset.say)));
$('text-form').addEventListener('submit',event => {
  event.preventDefault();
  const text = $('text-input').value.trim();
  if (!text || !(transport instanceof DemoTransport)) return;
  $('text-input').value = '';
  transport.feedUser(text);
});
$('demo-voice').addEventListener('change',() => {if (transport instanceof DemoTransport) transport.voiceEnabled = $('demo-voice').checked;});
$('role-select').addEventListener('change',roleChanged);
$('task-select').addEventListener('change',showLesson);
$('level-select').addEventListener('change',showLesson);
window.addEventListener('pagehide',() => {transport?.close(); clearInterval(durationTimer); clearTimeout(silenceTimer);});
async function initialize() {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) throw new Error();
    status = await response.json();
    const roles = new Map(status.tasks.map(t => [t.role_code,t.role_name]));
    for (const [id,name] of roles) $('role-select').add(new Option(name,id));
    $('role-select').value = 'D01';
    roleChanged();
    $('start-live').disabled = !status.configured;
    $('service-note').textContent = status.configured
      ? '点击开始后才会请求麦克风权限。准备好再开始。'
      : '实时语音服务待配置。您可以先体验打断、暂停和继续。';
  } catch {
    $('service-note').textContent = '练习内容暂时无法载入，请刷新页面重试。';
    $('start-demo').disabled = true;
    notify('本地服务暂时不可用。');
  }
}
initialize();
