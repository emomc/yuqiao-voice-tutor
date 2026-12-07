import test from 'node:test';
import assert from 'node:assert/strict';
import {RealtimeTransport} from '../public/transports.mjs';

// Isolated Node test process: these stand-ins never access a browser or microphone.
function environment(getUserMedia) {
  const saved = new Map(['Audio', 'navigator', 'window', 'RTCPeerConnection', 'fetch'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const track = {stops: 0, stop() {this.stops++;}};
  const stream = {getTracks: () => [track]};
  class FakeAudio {setAttribute() {} pause() {this.paused = true;}}
  class FakePC {
    constructor() {this.iceGatheringState = 'complete'; this.channel = {readyState: 'open', close() {this.closed = true;}};}
    addTrack() {}
    createDataChannel() {return this.channel;}
    async createOffer() {return {type: 'offer', sdp: 'v=0\r\n'};}
    async setLocalDescription(offer) {this.localDescription = offer;}
    async setRemoteDescription() {}
    close() {this.closed = true;}
  }
  for (const [k, value] of Object.entries({Audio: FakeAudio, navigator: {mediaDevices: {getUserMedia: getUserMedia || (async () => stream)}}, window: {RTCPeerConnection: FakePC}, RTCPeerConnection: FakePC, fetch: async () => ({ok: true, text: async () => 'v=0\r\n'})})) {
    Object.defineProperty(globalThis, k, {value, configurable: true, writable: true});
  }
  return {track, stream, restore() {for (const [k, descriptor] of saved) {if (descriptor) Object.defineProperty(globalThis, k, descriptor); else delete globalThis[k];}}};
}

test('permission denied returns clear message and closes audio', async () => {
  const env = environment(async () => {throw Object.assign(new Error(), {name: 'NotAllowedError'});});
  try {
    const transport = new RealtimeTransport({onEvent() {}, onError() {}});
    await assert.rejects(transport.start({}), /麦克风未获允许/u);
    assert.equal(transport.closed, true);
    assert.equal(transport.audio.paused, true);
  } finally {env.restore();}
});

test('ending while permission is pending stops any subsequently acquired track', async () => {
  let allow;
  const env = environment(() => new Promise(resolve => {allow = resolve;}));
  try {
    const transport = new RealtimeTransport({onEvent() {}, onError() {}});
    const start = transport.start({});
    transport.close();
    allow(env.stream);
    await assert.rejects(start, /通话已取消/u);
    assert.equal(env.track.stops, 1);
    assert.equal(transport.pc, undefined);
  } finally {env.restore();}
});

test('ending during session handshake rejects startup and releases all resources', async () => {
  const env = environment();
  try {
    const transport = new RealtimeTransport({onEvent() {}, onError() {}});
    const start = transport.start({});
    await new Promise(resolve => setImmediate(resolve));
    transport.audio.srcObject = env.stream;
    transport.close();
    await assert.rejects(start, /通话已取消/u);
    assert.equal(env.track.stops, 1);
    assert.equal(transport.channel.closed, true);
    assert.equal(transport.pc.closed, true);
    assert.equal(transport.audio.srcObject, null);
    assert.equal(transport.abort.signal.aborted, true);
    transport.close();
    assert.equal(env.track.stops, 1);
  } finally {env.restore();}
});

test('failed session request releases an already acquired microphone', async () => {
  const env = environment();
  try {
    globalThis.fetch = async () => ({ok: false, json: async () => ({error: '实时语音服务待配置。'})});
    const transport = new RealtimeTransport({onEvent() {}, onError() {}});
    await assert.rejects(transport.start({}), /待配置/u);
    assert.equal(env.track.stops, 1);
    assert.equal(transport.pc.closed, true);
  } finally {env.restore();}
});
