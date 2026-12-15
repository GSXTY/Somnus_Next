/** Trusted native DSH bridge for the built-in respiratory detection MCP. */
import { Readable } from 'node:stream';

export const name = 'somnus-respiratory-detection';
export const inject = ['tools', 'attachments', 'systemPrompt'];
export const PREFIX = 'mcp__respiratory_detection__';
export const MAX_CSV_BYTES = 256 * 1024 * 1024;
const RAW_NAMES = ['start_detection', 'get_detection_status', 'get_detection_result', 'get_event_evidence'];
const ID = /^sha256:[a-f0-9]{64}$/;
const SESSION = /^[A-Za-z0-9_.:-]{1,200}$/;

/** Only explicit user uploads from this session; inherited/tool/assistant events grant nothing. */
export function explicitCsvAttachments(session) {
  const inherited = Math.max(0, session?.inheritedEventCount || 0);
  const refs = new Map();
  for (const event of session?.snapshotEvents(inherited) ?? []) {
    if (typeof event.seq === 'number' && event.seq < inherited) continue;
    if (event.type !== 'user/message' || event.data?.source?.kind !== 'user' || !Array.isArray(event.data.content)) continue;
    for (const part of event.data.content) {
      const ref = part?.type === 'file' ? part.attachment : null;
      if (!ref || !ID.test(ref.attachmentId) || typeof ref.name !== 'string' || !/\.csv$/i.test(ref.name) ||
          /[/\\\x00]/.test(ref.name) || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1024 || ref.bytes > MAX_CSV_BYTES) continue;
      refs.set(ref.attachmentId, { attachmentId: ref.attachmentId, name: ref.name, bytes: ref.bytes });
    }
  }
  return [...refs.values()];
}

class SafeDetectionError extends Error {}
const failure = text => { throw new SafeDetectionError(text); };

export function createDetectionBridge(ctx, { endpoint, token, fetcher = fetch }) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password ||
      url.search || url.hash || !/^[a-f0-9]{64}$/.test(token || '') || !url.pathname.endsWith('/detection')) {
    failure('检测服务连接配置无效。');
  }
  const uploaded = new Set();
  let sequence = 0;
  const headers = (scope, approved) => ({ authorization: 'Bearer ' + token,
    ...(scope ? { 'X-Somnus-Detection-Scope': scope } : {}),
    ...(approved ? { 'X-Somnus-Detection-Approved': 'allowed-once' } : {}),
  });
  async function rpc(method, params, scope, signal, approved = false) {
    const response = await fetcher(endpoint + '/mcp', { method: 'POST', redirect: 'error', signal,
      headers: { ...headers(scope, approved), 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, ...(params ? { params } : {}) }),
    });
    if (!response.ok) failure('检测会话连接不可用，请重新连接。');
    const packet = await response.json();
    if (packet.error || !packet.result || typeof packet.result !== 'object') failure('检测服务返回格式无效。');
    return packet.result;
  }
  const ensureActive = signal => { if (signal?.aborted) failure('本次检测调用已取消。'); };
  return {
    async tools(signal) {
      try {
        await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name, version: '1.0.0' } }, null, signal);
        const result = await rpc('tools/list', null, null, signal);
        if (!Array.isArray(result.tools) || result.tools.length !== RAW_NAMES.length ||
            new Set(result.tools.map(tool => tool.name)).size !== RAW_NAMES.length || result.tools.some(tool => !RAW_NAMES.includes(tool.name))) {
          failure('检测 MCP 工具目录无效。');
        }
        return result.tools;
      } catch { failure('检测 MCP 初始化失败，请检查本机服务连接。'); }
    },
    async execute(rawName, args, exec) {
      try {
        ensureActive(exec.signal);
        const session = exec.agent?.session;
        if (!session || !SESSION.test(session.id || '') || !RAW_NAMES.includes(rawName) || !args || typeof args !== 'object' || Array.isArray(args)) failure('缺少可信会话或检测参数。');
        let approved = false;
        if (rawName === 'start_detection') {
          if (Object.keys(args).some(key => !['resource_id', 'mode'].includes(key)) || !['light', 'fast', 'deep'].includes(args.mode ?? 'light')) failure('检测参数无效，不接受本地路径或会话身份。');
          const ref = explicitCsvAttachments(session).find(file => file.attachmentId === args.resource_id);
          if (!ref) failure('该 CSV 未在本会话明确作为文件附件上传；请重新添加 CSV 附件。');
          const approval = ctx.get('approval');
          if (!approval) failure('当前会话没有可用的权限审核，未启动检测。');
          const outcome = await approval.request({ agent: exec.agent, toolName: PREFIX + rawName, callId: exec.callId,
            reason: '检测已上传 CSV：' + ref.name + '；模式 ' + (args.mode ?? 'light') + '。将执行本机检测；按配置可能调用外部模型、传出片段并产生费用。',
            signal: exec.signal });
          ensureActive(exec.signal);
          if (outcome !== 'allowed-once') failure('检测未获批准，未上传或启动任务。');
          approved = true;
          const key = session.id + ':' + ref.attachmentId + ':' + ref.bytes;
          if (!uploaded.has(key)) {
            const stream = ctx.attachments.readFileStream(ref, exec.signal);
            const response = await fetcher(endpoint + '/resources', { method: 'POST', redirect: 'error', signal: exec.signal,
              headers: { ...headers(session.id), 'content-type': 'text/csv', 'X-Somnus-Resource-Id': ref.attachmentId,
                'X-Somnus-File-Name': encodeURIComponent(ref.name), 'X-Somnus-File-Bytes': String(ref.bytes), 'content-length': String(ref.bytes) },
              body: Readable.from(stream), duplex: 'half' });
            if (!response.ok) failure('CSV 授权上传失败，请检查文件大小和本机服务连接。');
            const resource = await response.json();
            if (resource.resource_id !== ref.attachmentId || resource.bytes !== ref.bytes || resource.authorized !== true) failure('CSV 授权摘要校验失败。');
            uploaded.add(key);
          }
        }
        ensureActive(exec.signal);
        const result = await rpc('tools/call', { name: rawName, arguments: args }, session.id, exec.signal, approved);
        if (result.isError) failure(result.content?.[0]?.text || '检测调用未完成。');
        if (!Array.isArray(result.content) || result.content.some(part => part.type !== 'text' || typeof part.text !== 'string')) failure('检测结果格式无效。');
        return { text: result.content.map(part => part.text).join('\n') };
      } catch (error) {
        if (error instanceof SafeDetectionError) throw error;
        failure('检测调用未完成或已取消；未返回内部路径或凭据。');
      }
    },
    dispose() { uploaded.clear(); },
  };
}

export async function apply(ctx, config = {}) {
  const bridge = createDetectionBridge(ctx, {
    endpoint: config.endpoint ?? process.env.DSH_SOMNUS_DETECTION_ENDPOINT,
    token: config.token ?? process.env.DSH_SOMNUS_DETECTION_TOKEN,
  });
  const controller = new AbortController();
  ctx.effect(() => () => { controller.abort(); bridge.dispose(); });
  const tools = await bridge.tools(controller.signal);
  for (const tool of tools) ctx.tools.register({
    name: PREFIX + tool.name, description: tool.description, parameters: tool.inputSchema,
    output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      render(_args, result) { return [{ type: 'text', text: result.text }]; } },
    async execute(args, exec) { return bridge.execute(tool.name, args, exec); },
  });
  ctx.systemPrompt.context({
    name: 'somnus:respiratory-detection', order: 3350, required: true, interpolate: false,
    text(context) {
      const files = explicitCsvAttachments(context.agent?.session).slice(-16);
      return '本机呼吸检测请使用 mcp__respiratory_detection__ 四工具，不要用路径、shell 读取整夜 CSV 或将其内容塞给模型。' +
        '只有本会话用户明确上传的 CSV 可使用，resource_id 是附件标识；任务状态/结果/证据使用工具返回的 job_token。' +
        '未完成时按 poll_after_seconds 间隔查询，不要高频无限轮询；可先告知用户后台运行，后续再查。本阶段不提供会话外自动完成通知。' +
        '\n当前授权 CSV 元数据：' + JSON.stringify(files.map(ref => ({ resource_id: ref.attachmentId, name: ref.name, bytes: ref.bytes })));
    },
  });
}
