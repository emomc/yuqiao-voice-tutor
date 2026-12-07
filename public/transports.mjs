export class RealtimeTransport {
  constructor({onEvent, onError}) {
    Object.assign(this, {onEvent, onError});
    this.closed = false;
    this.audio = new Audio();
    this.audio.autoplay = true;
    this.audio.muted = true;
    this.audio.setAttribute('playsinline', '');
  }
  async start(exercise) {
    try {
      if (this.closed) throw new Error('通话已取消。');
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error('这个浏览器暂不支持实时通话，请使用新版浏览器。');
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}, video: false
      });
      if (this.closed) {
        this.stream.getTracks().forEach(t => t.stop());
        throw new Error('通话已取消。');
      }
      const pc = this.pc = new RTCPeerConnection();
      this.stream.getTracks().forEach(t => pc.addTrack(t, this.stream));
      pc.ontrack = e => {
        if (this.closed) return;
        this.audio.srcObject = e.streams[0] || new MediaStream([e.track]);
        this.audio.play().catch(() => this.onError('浏览器没有允许播放声音，请点击开始按钮后重试。'));
      };
      const dc = this.channel = pc.createDataChannel('oai-events');
      let readyResolve, readyReject;
      const ready = new Promise((resolve, reject) => {readyResolve = resolve; readyReject = reject;});
      this.cancelReady = () => readyReject(new Error('通话已取消。'));
      // The ready promise may fail while the SDP request is still in flight.
      ready.catch(() => {});
      const timeout = this.readyTimer = setTimeout(() => readyReject(new Error('语音连接超时，请稍后再试。')), 25000);
      dc.onmessage = e => {
        let event;
        try { event = JSON.parse(e.data); } catch { return; }
        if (event.type === 'session.created') readyResolve();
        if (event.type === 'error') readyReject(new Error('语音服务拒绝了连接配置。'));
        this.onEvent(event);
      };
      dc.onerror = () => {readyReject(new Error('通话数据连接中断。')); if (!this.closed) this.onError('通话数据连接中断，请重新开始。');};
      dc.onclose = () => {if (!this.closed) this.onError('通话已断开，请重新开始。');};
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && !this.closed) this.onError('网络连接中断，已停止通话。');
      };
      this.abort = new AbortController();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (pc.iceGatheringState !== 'complete') {
        await new Promise(resolve => {
          const stop = () => {clearTimeout(timer); pc.removeEventListener('icegatheringstatechange', check); resolve();};
          const check = () => {if (pc.iceGatheringState === 'complete') stop();};
          const timer = setTimeout(stop, 6000);
          pc.addEventListener('icegatheringstatechange', check);
        });
      }
      if (this.closed) throw new Error('通话已取消。');
      const response = await fetch('/api/session', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...exercise, sdp: pc.localDescription.sdp}),
        signal: this.abort.signal
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || '语音服务暂时无法连接。');
      }
      await pc.setRemoteDescription({type: 'answer', sdp: await response.text()});
      if (this.closed) throw new Error('通话已取消。');
      try {await ready;} finally {clearTimeout(timeout);}
    } catch (error) {
      this.close();
      if (error.name === 'NotAllowedError') throw new Error('麦克风未获允许。请允许后再开始，也可以先体验演示。');
      if (error.name === 'NotFoundError') throw new Error('没有找到麦克风。请连接麦克风后再开始。');
      if (error.name === 'AbortError') throw new Error('连接已取消。');
      throw error;
    }
  }
  send(event) {if (!this.closed && this.channel?.readyState === 'open') this.channel.send(JSON.stringify(event));}
  mute(value) {this.audio.muted = value;}
  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancelReady?.();
    clearTimeout(this.readyTimer);
    this.abort?.abort();
    this.stream?.getTracks().forEach(t => t.stop());
    this.audio.pause();
    this.audio.srcObject = null;
    this.channel?.close();
    this.pc?.close();
  }
}

export class DemoTransport {
  constructor({onEvent, onNotice, voiceEnabled = true}) {
    Object.assign(this, {onEvent, onNotice, voiceEnabled});
    this.closed = false;
    this.serial = 0;
    this.lastUser = '';
    this.lastQuestion = '您好，今天想买点什么菜？';
    this.speed = .85;
  }
  async start() {}
  feedUser(text) {
    this.lastUser = text;
    const id = 'demo_user_' + (++this.serial);
    this.onEvent({type: 'input_audio_buffer.speech_started', item_id: id});
    setTimeout(() => {
      if (this.closed) return;
      this.onEvent({type: 'input_audio_buffer.speech_stopped', item_id: id});
      this.onEvent({type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text});
    }, 120);
  }
  cancel() {
    clearTimeout(this.startTimer);
    clearTimeout(this.endTimer);
    clearTimeout(this.fallbackTimer);
    const current = this.current;
    this.current = null;
    if (this.utterance) {
      this.utterance.onend = null;
      this.utterance.onerror = null;
      window.speechSynthesis?.cancel();
      this.utterance = null;
    }
    if (current) {
      this.onEvent({type: 'output_audio_buffer.cleared', response_id: current.id});
      this.onEvent({type: 'response.done', response: {id: current.id, status: 'cancelled'}});
    }
  }
  send(event) {
    if (this.closed) return;
    if (event.type === 'response.cancel' || event.type === 'output_audio_buffer.clear') return this.cancel();
    if (event.type === 'session.update') {
      this.speed = event.session.audio?.output?.speed || this.speed;
      return;
    }
    if (event.type !== 'response.create') return;
    const id = 'demo_response_' + (++this.serial);
    const itemId = 'demo_item_' + this.serial;
    const instructions = event.response?.instructions || '';
    let text;
    if (/第一次|开场/u.test(instructions)) {
      text = '您好，今天想买点什么菜？您可以随时说“等一下”，我会停下来，等您准备好。';
    } else if (/继续|重复|再说/u.test(instructions)) {
      text = this.lastQuestion;
    } else if (/慢一点|更慢/u.test(instructions)) {
      text = '西红柿，五块钱一斤。您想买多少呢？';
    } else if (/十元|十块|一共.*十/u.test(this.lastUser) && /两斤|二斤/u.test(this.lastUser)) {
      text = '您说清了购买数量，也核对了单价和总价。这道题练好了。下次可以练核对计价单位。';
    } else if (/多少钱|几块|单价|价格/u.test(this.lastUser)) {
      text = /两斤|二斤/u.test(this.lastUser) ? '这是模拟报价，西红柿五块钱一斤。您要两斤，对吗？' : '这是模拟报价，西红柿五块钱一斤。您想买多少呢？';
    } else {
      text = '好，我在听。您想买什么菜，想买多少呢？';
    }
    this.lastQuestion = text;
    this.current = {id, itemId, text};
    this.onEvent({type: 'response.created', response: {id, metadata: event.response?.metadata}});
    if (!this.current || this.closed) return;
    this.onEvent({type: 'response.output_item.added', response_id: id, item: {id: itemId}});
    this.startTimer = setTimeout(() => this.play(this.current), 140);
  }
  play(current) {
    if (!current || this.closed || this.current !== current) return;
    const {id, itemId, text} = current;
    let started = false;
    const begin = () => {
      if (started || this.closed || this.current !== current) return;
      started = true;
      clearTimeout(this.fallbackTimer);
      this.onEvent({type: 'output_audio_buffer.started', response_id: id});
      this.onEvent({type: 'response.output_audio_transcript.done', response_id: id, item_id: itemId, transcript: text});
    };
    const finish = () => {
      if (this.closed || this.current !== current) return;
      begin();
      this.current = null;
      this.utterance = null;
      this.onEvent({type: 'output_audio_buffer.stopped', response_id: id});
      this.onEvent({type: 'response.done', response: {id, status: 'completed'}});
    };
    const fallback = () => {
      if (this.current !== current || this.closed) return;
      this.onNotice('当前设备使用字幕演示，打断与暂停控制仍可体验。');
      begin();
      this.endTimer = setTimeout(finish, Math.max(5000, text.length * 160));
    };
    if (this.voiceEnabled && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
      const utterance = this.utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-CN';
      const voice = window.speechSynthesis.getVoices().find(v => /^zh/u.test(v.lang));
      if (voice) utterance.voice = voice;
      utterance.rate = this.speed;
      utterance.onstart = begin;
      utterance.onend = finish;
      utterance.onerror = fallback;
      window.speechSynthesis.speak(utterance);
      this.fallbackTimer = setTimeout(() => {
        if (started || this.current !== current) return;
        utterance.onend = utterance.onerror = null;
        window.speechSynthesis.cancel();
        fallback();
      }, 1800);
    } else fallback();
  }
  mute(value) {if (value && this.utterance) this.cancel();}
  close() {this.cancel(); this.closed = true;}
}
