import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
export const bank = JSON.parse(await readFile(path.join(root, 'data', 'bank.json'), 'utf8'));
const levels = {
  L1: '跟着说。每轮只示范一个12字以内的短句，再请用户跟说；这是有提示练习。',
  L2: '给点提示。一次只给一个关键词，让用户组织表达；这是有提示练习。',
  L3: '自己说。不给完整示范，用户说清本题目标并核对后直接反馈，不追加应变干扰。',
  L4: '练习应变。基本目标完成后只增加一次与当前题相关的轻微干扰，用户回应后收尾。'
};
export function makeSession({taskId = 'D01-1', level = 'L3'} = {}, model = 'gpt-realtime-2.1') {
  const task = bank.find(t => t.id === taskId);
  if (!task || !levels[level]) throw new Error('Invalid exercise');
  return {
    type: 'realtime', model, output_modalities: ['audio'],
    instructions: [
      '您是语桥·常伴，面向60岁以上用户的中文生活表达AI陪练。只称“您”，不猜性别，不冒充真实服务人员。',
      '只用普通话短句，每次只问一件事，不催促。所有题目为虚构模拟，地点、号码、费用不得说成真实业务信息。',
      '角色：' + task.role_name + '。当前题：' + task.title + '。目标：' + task.goal,
      '本轮固定练习方式：' + levels[level] + '不得依据开场或历史指令改回其他难度。',
      '用户停顿时等待，不猜测表达失败，不评分，不自行追问。用户说等一下或暂停时安静等待，直到明确继续。',
      '用户说慢一点时缩短句子并放慢；要求重复只重复当前问题；明确结束时简短告别，不强制复盘。',
      '用户开口会打断您的播音。未播完的内容不算已听到；恢复时接着当前未完成的问题，不跳题。',
      'E类始终以第三人称教练方式讲述模拟，在获得明确同意前不开始风险情境；不生成真实转账、链接或验证码索取。',
      'G类先说明不会实际拨号或派车。现实紧急情况停止模拟，建议联系身边可信的人或当地适当紧急服务。',
      '不诊断开药，不办理真实业务，不索取身份证、银行卡、密码、验证码和真实地址电话。用户误说隐私时不回显。',
      '不根据语音猜测年龄、情绪、认知或健康状况，不把停顿当成能力差。仅就本题表达内容给具体反馈。',
      '仅围绕当前题进行。如果用户要求换题，请其结束本轮后在页面选择下一题。',
      '达到目标后给一句基于用户实际表达的反馈，最多一条复习建议；不得声称记录已保存、与原平台档案已同步或业务已办理。',
      '第一次只给当前角色的一句开场，不重新问用户选择什么场景。'
    ].join('\n'),
    audio: {
      input: {
        transcription: {model: 'gpt-4o-mini-transcribe', language: 'zh', prompt: '中文生活表达练习。控制指令可能为：等一下、暂停、继续、慢一点、再说一遍、结束练习。'},
        turn_detection: {type: 'semantic_vad', eagerness: 'low', create_response: false, interrupt_response: true}
      },
      output: {voice: 'marin', speed: .85}
    }
  };
}
const publicFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.mjs': ['app.mjs', 'text/javascript; charset=utf-8'],
  '/voice-controller.mjs': ['voice-controller.mjs', 'text/javascript; charset=utf-8'],
  '/transports.mjs': ['transports.mjs', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8']
};
const json = (res, status, value) => {res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(value));};
export function makeServer({apiKey = process.env.OPENAI_API_KEY || '', model = process.env.REALTIME_MODEL || 'gpt-realtime-2.1', upstream = 'https://api.openai.com/v1/realtime/calls', fetcher = fetch} = {}) {
  const buckets = new Map();
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    const allowedHost = /^(localhost|127\.0\.0\.1):\d+$/u.test(req.headers.host || '');
    if (!allowedHost) return json(res, 403, {error: '此预览仅允许本机访问。'});
    const origin = req.headers.origin;
    if (origin && !['http://' + req.headers.host].includes(origin)) return json(res, 403, {error: '请求来源不受支持。'});
    const url = new URL(req.url, 'http://' + req.headers.host);
    try {
      if (req.method === 'GET' && url.pathname === '/api/status') {
        return json(res, 200, {configured: Boolean(apiKey), model, count: bank.length, tasks: bank.map(({id,role_code,role_name,question_no,title,goal}) => ({id,role_code,role_name,question_no,title,goal}))});
      }
      if (req.method === 'POST' && url.pathname === '/api/session') {
        if (!origin) return json(res, 403, {error: '请从本机陪练页面发起通话。'});
        if (!apiKey) return json(res, 503, {error: '实时语音服务尚未配置。可以先体验打断演示。', code: 'NOT_CONFIGURED'});
        if (!String(req.headers['content-type']).startsWith('application/json')) return json(res, 415, {error: '需要JSON请求。'});
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 65536) return json(res, 413, {error: '请求过大。'});
        }
        let body;
        try { body = JSON.parse(raw); } catch { return json(res, 400, {error: '请求格式错误。'}); }
        if (typeof body.sdp !== 'string' || !body.sdp.startsWith('v=0') || body.sdp.length < 20) return json(res, 400, {error: '通话协商信息不完整。'});
        let session;
        try { session = makeSession(body, model); } catch { return json(res, 400, {error: '请选择有效的练习题与方式。'}); }
        const address = req.socket.remoteAddress || 'local';
        const now = Date.now();
        const recent = (buckets.get(address) || []).filter(t => now - t < 60000);
        if (recent.length >= 5) return json(res, 429, {error: '开始通话过于频繁，请稍后重试。'});
        buckets.set(address, [...recent, now]);
        const form = new FormData();
        form.set('sdp', body.sdp);
        form.set('session', JSON.stringify(session));
        let response;
        try {
          response = await fetcher(upstream, {
            method: 'POST', headers: {Authorization: 'Bearer ' + apiKey, 'OpenAI-Safety-Identifier': createHash('sha256').update('yuqiao-local-preview').digest('hex')},
            body: form, signal: AbortSignal.timeout(20000), redirect: 'error'
          });
        } catch { return json(res, 502, {error: '语音服务连接失败，请检查本机网络与服务配置。'}); }
        const result = await response.text();
        if (!response.ok || !result.startsWith('v=0')) {
          // Do not return provider bodies; they can contain operational details.
          const status = response.status === 429 ? 429 : 502;
          return json(res, status, {error: response.status === 401 ? '语音服务鉴权失败，请检查本机密钥。' : '语音服务暂时不可用，请检查模型权限或稍后重试。'});
        }
        res.writeHead(200, {'Content-Type': 'application/sdp'});
        return res.end(result);
      }
      if (req.method === 'GET' && publicFiles[url.pathname]) {
        const [file, mime] = publicFiles[url.pathname];
        res.writeHead(200, {'Content-Type': mime});
        return res.end(await readFile(path.join(root, 'public', file)));
      }
      return json(res, 404, {error: '未找到内容。'});
    } catch { if (!res.headersSent) json(res, 500, {error: '请求处理失败。'}); else res.end(); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4207);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PORT');
  makeServer().listen(port, '127.0.0.1', () => console.log('语桥语音陪练 Local: http://127.0.0.1:' + port));
}
