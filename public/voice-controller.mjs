const clean = (text) => String(text || '').trim().replace(/[\s，。！？、,.!?；;：:]/gu, '');
export function classifyCommand(text) {
  const t = clean(text);
  if (/^(?:请)?(?:等一下|等一等|稍等一下|暂停一下|先停一下)(?:让我|我)(?:想想|想一想|想一下|思考一下)(?:好吗|可以吗)?$/u.test(t)) return 'pause';
  if (/^(?:请)?(?:等一下|等一等|稍等一下|暂停|暂停一下|先停一下|先暂停|让我想想|让我想一想|等我想一想|我想一下|先歇一会儿)(?:好吗|可以吗)?$/u.test(t)) return 'pause';
  if (/^(?:好|好了|可以了)?(?:继续|继续练|继续练习|继续吧|接着练|恢复练习)(?:吧)?$/u.test(t)) return 'resume';
  if (/^(?:请)?(?:慢一点|慢点说|说慢一点|再慢一点|说慢点)(?:吧)?$/u.test(t)) return 'slower';
  if (/^(?:请)?(?:再说一遍|重复一下|再讲一遍)(?:吧)?$/u.test(t)) return 'repeat';
  if (/^(?:结束|结束练习|结束通话|不练了|今天不练了|挂了|挂断|先到这里)(?:吧)?$/u.test(t)) return 'end';
  return null;
}

export class VoiceController {
  constructor({send, mute, onState = () => {}, onTranscript = () => {}, onClose = () => {}, onNotice = () => {}, onInterruption = () => {}}) {
    Object.assign(this, {send, mute, onState, onTranscript, onClose, onNotice, onInterruption});
    this.state = 'idle';
    this.paused = false;
    this.activeResponse = null;
    this.awaitingResponse = false;
    this.playing = false;
    this.allowOutput = false;
    this.turn = 0;
    this.speed = .85;
    this.pendingSpeed = null;
    this.pendingRequest = null;
    this.cancelled = new Set();
    this.seenItems = new Set();
    this.currentSpeechItem = null;
    this.transcriptText = new Map();
    this.responseItems = new Map();
    this.generation = 0;
    this.requestSequence = 0;
    this.expectedToken = null;
    this.allowedResponse = null;
    this.playingResponse = null;
  }
  emit(state, detail = '') {
    this.state = state;
    this.onState({state, paused: this.paused, speed: this.speed, turn: this.turn, detail});
  }
  connected() {
    if (this.state === 'ended') return;
    this.emit('listening');
  }
  request(instructions = '') {
    if (this.paused || ['idle', 'ended', 'error'].includes(this.state)) return false;
    if (this.activeResponse || this.awaitingResponse) {
      this.pendingRequest = instructions;
      return false;
    }
    this.allowOutput = true;
    this.awaitingResponse = true;
    this.allowedResponse = null;
    this.expectedToken = String(++this.requestSequence);
    this.emit('thinking');
    this.send({type: 'response.create', response: {output_modalities: ['audio'], metadata: {client_request: this.expectedToken}, ...(instructions ? {instructions} : {})}});
    return true;
  }
  interrupt() {
    this.generation += 1;
    this.allowOutput = false;
    this.pendingRequest = null;
    const bufferedResponse = this.allowedResponse;
    if (this.playing || bufferedResponse || this.activeResponse || this.awaitingResponse) this.onInterruption();
    if (bufferedResponse) this.cancelled.add(bufferedResponse);
    this.allowedResponse = null;
    this.mute(true); // Stop locally before waiting for any network acknowledgement.
    if (this.activeResponse) {
      this.cancelled.add(this.activeResponse);
      this.send({type: 'response.cancel', response_id: this.activeResponse});
    } else if (this.awaitingResponse) {
      this.send({type: 'response.cancel'});
    }
    if (this.playing || bufferedResponse) this.send({type: 'output_audio_buffer.clear'});
    this.playing = false;
    this.playingResponse = null;
  }
  pause() {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    this.paused = true; // Set the gate before callbacks can deliver late events.
    this.interrupt();
    this.emit('paused', '好，先歇一会儿。说“继续”后再练。');
  }
  resume() {
    if (!this.paused || ['ended', 'error'].includes(this.state)) return false;
    this.paused = false;
    this.emit('listening');
    return this.request('用户明确请求继续。只围绕当前题、当前难度和最后一个未完成的问题继续，不切题，不把未播放的内容当成用户已经听到。');
  }
  slowDown() {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    this.speed = Math.max(.6, Math.round((this.speed - .1) * 100) / 100);
    this.pendingSpeed = this.speed;
    this.interrupt();
    this.flushSpeed();
    if (this.paused) return this.emit('paused', '语速已调慢，练习仍暂停。');
    this.emit('listening', '接下来会说得慢一些。');
    this.request('用户要求慢一点。使用更慢语速和更短句子，只重复当前未完成的问题，不前进到新题，不额外增加问题。');
  }
  flushSpeed() {
    if (this.pendingSpeed === null || this.activeResponse || this.awaitingResponse) return;
    this.send({type: 'session.update', session: {type: 'realtime', audio: {output: {speed: this.pendingSpeed}}}});
    this.pendingSpeed = null;
  }
  repeat() {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    if (this.paused) return this.onNotice('练习已暂停，说“继续”后可以重听。');
    this.interrupt();
    this.request('用户只要求再说一遍。重复刚才已播放的最后一个问题或说明，不切题，不增加难度，不把重复当成新的完成证据。');
  }
  end() {
    if (['ended','error'].includes(this.state)) return;
    this.paused = true;
    this.emit('ended', '这次先练到这里，您辛苦了。');
    this.interrupt();
    this.activeResponse = null;
    this.awaitingResponse = false;
    this.onClose();
  }
  fail(message) {
    if (this.state === 'ended') return;
    this.interrupt();
    this.emit('error', message || '连接中断，请重新开始。');
    this.onClose();
  }
  speechStarted(itemId) {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    this.currentSpeechItem = itemId || null;
    this.interrupt();
    this.emit(this.paused ? 'paused' : 'user-speaking');
  }
  speechStopped() {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    this.emit(this.paused ? 'paused' : 'thinking', '您慢慢想，不着急。');
    // Silence never calls response.create and never advances the exercise.
  }
  transcript(text, itemId) {
    if (['idle', 'ended', 'error'].includes(this.state)) return;
    if (this.currentSpeechItem && itemId && itemId !== this.currentSpeechItem) return;
    if (itemId && this.seenItems.has(itemId)) return;
    if (itemId) this.seenItems.add(itemId);
    if (!clean(text)) return this.emit(this.paused ? 'paused' : 'listening');
    const command = classifyCommand(text);
    this.onTranscript({role: 'user', text, command});
    if (command === 'end') return this.end();
    if (command === 'pause') return this.pause();
    if (command === 'resume') {
      if (this.paused) return this.resume();
      return this.request('用户请求继续，只继续当前未完成的题目。');
    }
    if (command === 'slower') return this.slowDown();
    if (command === 'repeat') return this.repeat();
    if (this.paused) {
      if (itemId) this.send({type: 'conversation.item.delete', item_id: itemId});
      return this.emit('paused', '练习仍暂停。准备好后说“继续”。');
    }
    this.turn += 1;
    this.request();
  }
  handle(event) {
    if (!event || ['ended', 'error'].includes(this.state)) return;
    const type = event.type;
    if (type === 'input_audio_buffer.speech_started') return this.speechStarted(event.item_id);
    if (type === 'input_audio_buffer.speech_stopped') return this.speechStopped();
    if (type === 'conversation.item.input_audio_transcription.completed') return this.transcript(event.transcript, event.item_id);
    if (type === 'conversation.item.input_audio_transcription.failed') {
      this.onNotice('这句没有听清，您可以再说一遍。');
      return this.emit(this.paused ? 'paused' : 'listening');
    }
    if (type === 'response.created') {
      const id = event.response?.id;
      const token = event.response?.metadata?.client_request;
      if (token && token !== this.expectedToken) {
        this.cancelled.add(id);
        this.send({type: 'response.cancel', response_id: id});
        return;
      }
      const expected = this.awaitingResponse;
      this.awaitingResponse = false;
      if (!expected || !this.allowOutput || this.paused) {
        if (id) {
          this.cancelled.add(id);
          if (!this.activeResponse && expected) this.activeResponse = id;
          this.send({type: 'response.cancel', response_id: id});
        }
        this.mute(true);
      } else {
        this.activeResponse = id || null;
        this.allowedResponse = id || null;
      }
      return;
    }
    if (type === 'response.output_item.added' && event.item?.id) {
      this.responseItems.set(event.item.id, event.response_id);
      return;
    }
    if (type === 'output_audio_buffer.started') {
      if (!this.allowOutput || this.paused || this.cancelled.has(event.response_id) || event.response_id !== this.allowedResponse) {
        this.mute(true);
        this.send({type: 'output_audio_buffer.clear'});
        return;
      }
      this.playing = true;
      this.playingResponse = event.response_id;
      this.mute(false);
      this.emit('speaking');
      return;
    }
    if (type === 'output_audio_buffer.stopped' || type === 'output_audio_buffer.cleared') {
      if (event.response_id && event.response_id !== this.playingResponse) return;
      this.playing = false;
      this.playingResponse = null;
      if (event.response_id === this.allowedResponse) this.allowedResponse = null;
      if (this.state === 'speaking') this.emit(this.paused ? 'paused' : 'listening');
      return;
    }
    if (type === 'response.output_audio_transcript.delta' || type === 'response.output_audio_transcript.done') {
      const responseId = event.response_id || this.responseItems.get(event.item_id);
      if (!this.allowOutput || this.paused || this.cancelled.has(responseId) || responseId !== this.allowedResponse) return;
      const id = event.item_id || responseId || 'current';
      const text = type.endsWith('.done') ? event.transcript : (this.transcriptText.get(id) || '') + (event.delta || '');
      this.transcriptText.set(id, text || '');
      this.onTranscript({role: 'assistant', text: text || '', id, final: type.endsWith('.done')});
      return;
    }
    if (type === 'response.done') {
      const id = event.response?.id;
      if (id && this.activeResponse && id !== this.activeResponse) return;
      if (event.response?.status === 'failed') return this.fail('这次回应没有生成成功，请重新开始。');
      if (id && this.cancelled.has(id)) {
        this.activeResponse = null;
        this.awaitingResponse = false;
        this.flushSpeed();
        if (this.pendingRequest !== null && !this.paused) {
          const next = this.pendingRequest;
          this.pendingRequest = null;
          this.request(next);
        }
        return;
      }
      this.activeResponse = null;
      this.awaitingResponse = false;
      this.flushSpeed();
      if (this.pendingRequest !== null && !this.paused) {
        const next = this.pendingRequest;
        this.pendingRequest = null;
        this.request(next);
      } else if (!this.playing) this.emit(this.paused ? 'paused' : 'listening');
      return;
    }
    if (type === 'error') {
      // A VAD interruption can cancel the response before our cancel reaches the server.
      if (/cancel|no_active_response|audio_buffer_empty/u.test(event.error?.code || '')) return;
      return this.fail('语音服务暂时不可用，请结束后重试。');
    }
  }
}
