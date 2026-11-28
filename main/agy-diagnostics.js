// Diagnóstico, classificação de falhas, ring buffer de stderr e filtragem de modelos do Antigravity CLI (`agy`).
// Módulo puro em CommonJS testado em `test/agy-diagnostics.test.mjs`.
const fs = require('node:fs');

const GOOGLE_MODEL_RE = /^(?:google\/)?gemini[-_]/i;
const SDK_FAILURE_RE = /\bAntigravity SDK error processing prompt for session (\S+)/u;
const CRASH_LINE_RE = /^(?:F\d{4} \d\d:\d\d:\d\d|FATAL ERROR:|Fatal Python error:|\*\*\* SIG[A-Z]+ .*received)/u;

const QUOTA_CHUNK_RE = /^\s*(?:⚠ )?Usage Limit Reached\n\n([\s\S]*)$/u;
const RETRY_NOTICE_RE = /^\n?⚠ API error \(attempt (\d+)\): /u;
const STREAM_INTERRUPTED_RE = /^\s*(?:⚠️?\s*)?(?:Error: )?The stream was interrupted\. Please continue the task you were working on\.\s*$/u;
const EXECUTION_ERROR_RE = /^\s*Agent execution error: /u;
const CONNECTION_LOST_RE = /^\s*Agent connection was lost and could not be re-established: /u;
const TERMINATED_ANSWER_RE = /^\s*(?:⚠ )?Agent execution terminated due to error\.?\s*$/u;
const VERIFICATION_ANSWER_RE = /^\s*(?:⚠️?\s*)?Verification Required\b/u;
const VERIFICATION_PROMPT_RE = /Verification required\. Please complete verification in your browser\b|Please verify your account in your browser to continue\b|Verify your account to continue\./u;
const VERIFICATION_ANY_RE = new RegExp(`${VERIFICATION_ANSWER_RE.source}|${VERIFICATION_PROMPT_RE.source}|\\bVALIDATION_REQUIRED\\b`, 'u');
const WARNING_CHUNK_RE = /^\n⚠ /u;

const ACCOUNT_LINK_RE = /https:\/\/accounts\.google\.com\/(?:v\d+\/)?signin\/[^\s<>"'`)\]]*auth_success_gemini[^\s<>"'`)\]]*/u;
const VERIFICATION_LINK_RE = /https:\/\/accounts\.google\.com\/(?:v\d+\/)?signin\/continue\?[^\s<>"'`)\]}\\]*/u;
const LOG_ACCOUNT_LINK_RE = /https:\/\/accounts\.google\.com\/(?:v\d+\/)?signin\/(?:continue\?|[^\s<>"'`)\]}\\]*auth_success_gemini)[^\s<>"'`)\]}\\]*/gu;

const MCP_LOAD_FAILURES = [
  /^\s*(?:⚠ )?The MCP server '([A-Za-z0-9_-]+)' failed to initialize(?:: ([\s\S]*?))?\.? Fix the MCP server\b/u,
  /\bMCP load failed for ([A-Za-z0-9_-]+): ([\s\S]*)$/u,
];

const TEXT_TOOL_CALL_STARTS = ['```tool_code', 'call:default_api:', 'print(default_api.'];
const TEXT_TOOL_CALL_WHOLE_RE = /^\s*(?:```tool_code\s*)?(?:call:default_api:[\w-]+\s*\{[\s\S]*\}|print\(default_api\.[\w-]+\([\s\S]*\)\))\s*(?:```\s*)?$/u;

const FAILURE_CHUNK_RE = new RegExp(
  `${EXECUTION_ERROR_RE.source}|${CONNECTION_LOST_RE.source}|${VERIFICATION_ANSWER_RE.source}|${VERIFICATION_PROMPT_RE.source}|${TERMINATED_ANSWER_RE.source}|${WARNING_CHUNK_RE.source}`,
  'u',
);

const EXECUTOR_ERROR_RE = /\bagent executor error: [^\n]+/gu;
const API_ERROR_RE = /\bError \d{3}, Message: (.+?), Status: /u;
const SILENT_FAILURE_RE = /\bagent executor error: [^\n]+|\bError \d{3}, Message: [^\n]+/gu;
const PROMPT_LOG_MARKER = 'Sending user message to conversation ';

const QUOTA_RESET_DELAY_RE = /\bquotaResetDelay:((?:\d+(?:\.\d+)?[hms])+)(?![\w.])/u;
const RETRY_DELAY_RE = /\bretryDelay:((?:\d+(?:\.\d+)?[hms])+)(?![\w.])/u;
const RESETS_IN_RE = /\bresets? (?:in|after) ([^\n.;]+)/iu;

/**
 * Retorna verdadeiro apenas para IDs de modelos do Google (Gemini).
 */
function isGoogleModel(id) {
  return GOOGLE_MODEL_RE.test(String(id || '').trim());
}

/**
 * Filtra as opções de modelo em `configOptions` para manter apenas modelos Google.
 */
function filterGoogleConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return [];
  return configOptions.map((opt) => {
    if (!opt || opt.id !== 'model' || !Array.isArray(opt.options)) return opt;
    const filtered = opt.options.filter((o) => o && isGoogleModel(o.value));
    if (!filtered.length) return opt;
    const hasCurrent = filtered.some((o) => o.value === opt.currentValue);
    const fallback = filtered.find((o) => /^gemini-3\.8-flash/i.test(o.value)) || filtered[0];
    return {
      ...opt,
      options: filtered,
      currentValue: hasCurrent ? opt.currentValue : fallback.value,
    };
  });
}

function parseVersion(v) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function isMinVersion(version, min) {
  const cmp = compareVersions(version, min);
  return cmp !== null && cmp >= 0;
}

function extractSdkFailedSession(line) {
  return SDK_FAILURE_RE.exec(String(line || ''))?.[1] || null;
}

/**
 * Ring buffer de linhas de stderr para diagnóstico sem crescimento ilimitado de memória.
 */
function createStderrRing({ maxLines = 80, maxLineChars = 500, onLine } = {}) {
  const buf = [];
  let partial = '';
  let crash = null;

  const pushLine = (raw) => {
    const line = String(raw || '').trimEnd();
    if (!line) return;
    const trimmed = line.length > maxLineChars ? `${line.slice(0, maxLineChars)}…` : line;
    buf.push(trimmed);
    if (buf.length > maxLines) buf.shift();
    if (!crash && CRASH_LINE_RE.test(trimmed)) crash = trimmed;
    onLine?.(trimmed);
  };

  return {
    push(chunk) {
      partial += String(chunk || '');
      const parts = partial.split(/\r?\n/);
      partial = parts.pop() || '';
      for (const line of parts) pushLine(line);
    },
    flush() {
      if (partial) {
        pushLine(partial);
        partial = '';
      }
    },
    lines() {
      return buf.slice();
    },
    lastCrash() {
      return crash;
    },
    clear() {
      buf.length = 0;
      partial = '';
      crash = null;
    },
  };
}

/**
 * Identifica explicitamente se um erro do ACP significa que a sessão não existe mais,
 * evitando mascarar erros de autenticação ou rede com fallback de replay.
 */
function isSessionNotFound(error, sessionId) {
  if (!error) return false;
  const code = typeof error.code === 'number' ? error.code : null;
  const msg = String(error.message || error || '');
  const data = error.data && typeof error.data === 'object' ? error.data : null;

  if (/auth|sign.?in|log.?in|credential|unauthenticated|permission|timeout|ECONN|ENOTFOUND/i.test(msg)) {
    return false;
  }
  if (code === -32000) return false;

  if (code === -32002) {
    if (/\bsession not found\b/i.test(msg)) return true;
    if (data && sessionId && (data.sessionId === sessionId || data.uri === `session ${sessionId}`)) return true;
  }
  if (code === -32602 && sessionId && msg === `Session not found: ${sessionId}`) return true;
  if (code === -32603) {
    if (sessionId && msg.startsWith(`Failed to read session ${sessionId};`)) return true;
    if (data && sessionId && data.details === `Session not found: ${sessionId}`) return true;
  }
  if (/\bSession not found\b/i.test(msg)) return true;
  if (sessionId && msg.includes(sessionId) && /\bFailed to read session\b/i.test(msg)) return true;
  return false;
}

/**
 * Lê apenas o trecho final do log do `agy` correspondente ao último prompt da sessão.
 */
function readLastPromptLog(logFile, sessionId, { maxBytes = 256 * 1024 } = {}) {
  if (!logFile) return null;
  let fd;
  try {
    const stat = fs.statSync(logFile);
    if (!stat.isFile() || stat.size === 0) return null;
    const len = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(logFile, 'r');
    const read = fs.readSync(fd, buf, 0, len, stat.size - len);
    const tail = buf.subarray(0, read).toString('utf8');
    if (sessionId) {
      const marker = `${PROMPT_LOG_MARKER}${sessionId}`;
      const at = tail.lastIndexOf(marker);
      if (at >= 0) {
        const next = tail.indexOf(PROMPT_LOG_MARKER, at + marker.length);
        return tail.slice(at, next < 0 ? undefined : next);
      }
    }
    return tail.slice(-32 * 1024);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function unescapeLogText(text) {
  return String(text || '')
    .replace(/\\+u0026/gu, '&')
    .replace(/\\+u003d/gu, '=')
    .replace(/\\+\//gu, '/')
    .replace(/\\+"/gu, '"');
}

function extractAccountLink(text, logText = '') {
  const src = String(text || '');
  const direct = ACCOUNT_LINK_RE.exec(src)?.[0]?.replace(/[.,;:]+$/u, '');
  if (direct) return direct;
  const cont = VERIFICATION_LINK_RE.exec(src)?.[0]?.replace(/[.,;:]+$/u, '');
  if (cont) return cont;
  if (!VERIFICATION_ANY_RE.test(src) && !/VALIDATION_REQUIRED/u.test(String(logText || ''))) return null;
  const unescaped = unescapeLogText(logText);
  const matches = unescaped.match(LOG_ACCOUNT_LINK_RE);
  return matches?.at(-1)?.replace(/[.,;:]+$/u, '') || null;
}

function formatGoogleDuration(raw) {
  if (!raw) return null;
  const h = /(\d+(?:\.\d+)?)h/i.exec(raw)?.[1];
  const m = /(\d+(?:\.\d+)?)m/i.exec(raw)?.[1];
  const s = /(\d+(?:\.\d+)?)s/i.exec(raw)?.[1];
  const parts = [];
  if (h && Number(h) > 0) parts.push(`${Math.round(Number(h))}h`);
  if (m && Number(m) > 0) parts.push(`${Math.round(Number(m))}min`);
  if (!parts.length && s && Number(s) > 0) parts.push(`${Math.round(Number(s))}s`);
  return parts.length ? parts.join(' ') : null;
}

function extractResetDelay(text) {
  const src = String(text || '');
  const quota = QUOTA_RESET_DELAY_RE.exec(src)?.[1];
  if (quota) return formatGoogleDuration(quota);
  const retry = RETRY_DELAY_RE.exec(src)?.[1];
  if (retry) return formatGoogleDuration(retry);
  const named = RESETS_IN_RE.exec(src)?.[1]?.trim();
  return named ? named.slice(0, 40) : null;
}

function parseMcpLoadFailure(text) {
  const src = String(text || '');
  for (const re of MCP_LOAD_FAILURES) {
    const m = re.exec(src);
    if (m?.[1]) {
      return {
        name: m[1],
        reason: (m[2] || m[0]).replace(/\s+/g, ' ').trim(),
      };
    }
  }
  return null;
}

function cleanDetail(text, max = 220) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Classifica uma falha do `agy` (de chunk, log, stderr ou erro RPC) em diagnóstico estruturado em pt-BR.
 * Retorna `null` se nenhum padrão de falha for identificado (exceto quando `rpcError` for passado).
 */
function classifyFailure({ text = '', stderrLines = [], logTail = '', rpcError = null } = {}) {
  const rpcCode = typeof rpcError?.code === 'number' ? rpcError.code : null;
  const rpcMsg = rpcError ? String(rpcError.message || rpcError.data?.details || rpcError || '') : '';
  const combined = [text, rpcMsg, logTail, ...(Array.isArray(stderrLines) ? stderrLines : [])].filter(Boolean).join('\n');
  const primary = [text, rpcMsg].filter(Boolean).join('\n');

  if (!combined.trim()) {
    return rpcError
      ? { code: 'unknown', message: 'O assistente encontrou um erro inesperado.', detail: '', actionUrl: null, recoverable: true, sessionLost: false }
      : null;
  }

  const actionUrl = extractAccountLink(primary || combined, logTail);
  if (actionUrl || VERIFICATION_ANY_RE.test(primary) || /\bVALIDATION_REQUIRED\b/u.test(combined)) {
    return {
      code: 'verification',
      message: 'A sua conta Google pediu uma verificação de segurança para continuar.',
      detail: cleanDetail(primary || combined),
      actionUrl,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (
    rpcCode === -32000 ||
    /\bnot (?:logged|signed) in\b|\bplease (?:log|sign) in\b|\binvalid authentication credentials\b|\bauth(?:entication)? required\b|\bYou are not logged into Antigravity\b|\bunauthenticated\b/i.test(combined)
  ) {
    return {
      code: 'auth',
      message: 'Você não está conectado ao Antigravity CLI (agy). Entre na sua conta para continuar.',
      detail: cleanDetail(rpcMsg || text),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  const mcpFail = parseMcpLoadFailure(primary) || parseMcpLoadFailure(combined);
  if (mcpFail) {
    return {
      code: 'mcp_load',
      message: `As ferramentas do Lumen ("${mcpFail.name}") falharam ao iniciar nesta sessão. Tente enviar novamente para reconectar.`,
      detail: cleanDetail(mcpFail.reason),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (QUOTA_CHUNK_RE.test(primary) || /\busage limit reached\b|\bquota\b.{0,40}\breached\b/i.test(combined)) {
    const reset = extractResetDelay(combined);
    return {
      code: 'quota',
      message: reset
        ? `Você atingiu o limite de uso da sua conta no momento (reinicia em ${reset}).`
        : 'Você atingiu o limite de uso da sua conta no momento.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: false,
      sessionLost: false,
    };
  }

  if (/\bMODEL_CAPACITY_EX(?:HAUSTED|CEEDED)\b|\b[Nn]o capacity available for model\b|\b(?:status|code|HTTP(?:\/[\d.]+)?)\W{0,4}503\b/u.test(combined)) {
    return {
      code: 'capacity',
      message: 'O modelo escolhido está sobrecarregado no momento (503). Tente de novo ou troque para o Gemini 3.8 Flash.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (/\bRESOURCE_EXHAUSTED\b|\b(?:status|code|HTTP(?:\/[\d.]+)?)\W{0,4}429\b|\bresource has been exhausted\b|\btoo many requests\b|\brate[ _-]?limit|\bquota\b.{0,40}\b(?:exceeded|exhausted)\b/i.test(combined)) {
    const reset = extractResetDelay(combined);
    return {
      code: 'rate_limit',
      message: reset
        ? `Muitas requisições em sequência (429). Aguarde ${reset} e tente de novo.`
        : 'Muitas requisições em sequência (429). Aguarde alguns instantes e tente de novo.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (CONNECTION_LOST_RE.test(primary) || /\bconnection reset by peer\b|\bunexpected EOF\b|\bforcibly closed by the remote host\b|\bAgent connection was lost\b/u.test(combined)) {
    return {
      code: 'connection_lost',
      message: 'A conexão com o agente foi perdida durante a resposta. Tente enviar novamente.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: true,
    };
  }

  if (STREAM_INTERRUPTED_RE.test(primary) || /\bThe stream was interrupted\b/u.test(primary)) {
    return {
      code: 'stream_interrupted',
      message: 'A resposta foi interrompida no meio do caminho. Tente enviar novamente.',
      detail: cleanDetail(primary),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (TEXT_TOOL_CALL_WHOLE_RE.test(primary)) {
    return {
      code: 'text_tool_call',
      message: 'O modelo gerou uma chamada de ferramenta em texto em vez da resposta. Tente enviar novamente.',
      detail: cleanDetail(primary),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (/\bmodel\b.{0,60}\b(?:not found|not supported|does not exist|is unavailable|retired|is no longer (?:available|supported))\b|\bunknown model\b|\bmodels\/\S+ is not found\b|\b(?:status|code|HTTP(?:\/[\d.]+)?)\W{0,4}410\b/i.test(combined)) {
    return {
      code: 'model_unavailable',
      message: 'O modelo selecionado não está disponível na sua conta. Escolha outro modelo Google no seletor abaixo.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (/\b(?:UNAVAILABLE|DEADLINE_EXCEEDED)\b|\b(?:status|code|HTTP(?:\/[\d.]+)?)\W{0,4}50[0-4]\b|\bservice unavailable\b|\boverloaded\b|\bdeadline exceeded\b|\binternal server error\b|\bstream idle timeout\b/i.test(combined)) {
    return {
      code: 'service',
      message: 'O serviço do modelo falhou temporariamente ou excedeu o tempo limite. Tente novamente.',
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (TERMINATED_ANSWER_RE.test(primary) || EXECUTION_ERROR_RE.test(primary) || /\bagent executor error:/u.test(combined)) {
    const apiErr = API_ERROR_RE.exec(combined)?.[1];
    const execErr = combined.match(EXECUTOR_ERROR_RE)?.at(-1);
    const detail = cleanDetail(apiErr || execErr || primary || combined);
    return {
      code: 'terminated',
      message: apiErr
        ? `O agente encerrou por erro no servidor: ${cleanDetail(apiErr, 160)}`
        : 'O agente encerrou a execução por um erro interno. Tente enviar novamente.',
      detail,
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  if (/\bRequest contains an invalid argument\b|\bcontains invalid UTF-8\b|\bUser location is not supported\b|\b(?:do(?:es)? not|don't) have a valid license\b/i.test(combined)) {
    return {
      code: 'invalid_request',
      message: `Não foi possível concluir o pedido: ${cleanDetail(primary || combined, 160)}`,
      detail: cleanDetail(primary || combined),
      actionUrl: null,
      recoverable: false,
      sessionLost: false,
    };
  }

  if (rpcError) {
    return {
      code: 'unknown',
      message: cleanDetail(rpcMsg || 'Erro ao comunicar com o assistente.'),
      detail: cleanDetail(combined),
      actionUrl: null,
      recoverable: true,
      sessionLost: false,
    };
  }

  return null;
}

function mayStartTextToolCall(candidate) {
  const s = String(candidate || '').trimStart();
  if (!s) return false;
  return TEXT_TOOL_CALL_STARTS.some((start) => s.startsWith(start) || start.startsWith(s));
}

/**
 * Rastreia chunks de texto durante um turno ACP para reter erros mascarados e tool calls vazadas
 * antes que cheguem à bolha de resposta da UI ou sejam gravados no histórico.
 */
function createTurnTracker() {
  let fullText = '';
  let emittedText = '';
  let heldBuffer = '';
  let sdkFailureAt = null;
  let holdingToolCall = false;
  let retryAttempt = 0;
  let quotaErrorText = null;
  let mcpLoadErrorText = null;
  let streamInterrupted = false;

  return {
    markSdkFailure() {
      if (sdkFailureAt === null) sdkFailureAt = fullText.length;
    },

    ingestChunk(chunkText) {
      const chunk = String(chunkText || '');
      if (!chunk) return { emitText: '', statusNotice: null };

      const retryMatch = RETRY_NOTICE_RE.exec(chunk);
      if (retryMatch) {
        retryAttempt = Number(retryMatch[1]);
        fullText += chunk;
        return {
          emitText: '',
          statusNotice: `Erro temporário na API (tentativa ${retryAttempt})…`,
        };
      }

      if (QUOTA_CHUNK_RE.test(chunk)) {
        quotaErrorText = chunk;
        fullText += chunk;
        if (sdkFailureAt === null) sdkFailureAt = fullText.length - chunk.length;
        return { emitText: '', statusNotice: null };
      }

      if (STREAM_INTERRUPTED_RE.test(chunk)) {
        streamInterrupted = true;
        fullText += chunk;
        return { emitText: '', statusNotice: null };
      }

      if (parseMcpLoadFailure(chunk) && !emittedText.trim()) {
        mcpLoadErrorText = chunk;
        fullText += chunk;
        if (sdkFailureAt === null) sdkFailureAt = fullText.length - chunk.length;
        return { emitText: '', statusNotice: null };
      }

      fullText += chunk;

      if (sdkFailureAt !== null) {
        return { emitText: '', statusNotice: null };
      }

      if (FAILURE_CHUNK_RE.test(chunk)) {
        sdkFailureAt = fullText.length - chunk.length;
        return { emitText: '', statusNotice: null };
      }

      // Retém possível tool call vazada em texto no início da mensagem (ou início de um chunk).
      if (holdingToolCall || (!emittedText && mayStartTextToolCall(heldBuffer + chunk)) || TEXT_TOOL_CALL_STARTS.some((s) => chunk.trimStart().startsWith(s))) {
        heldBuffer += chunk;
        if (holdingToolCall && !mayStartTextToolCall(heldBuffer) && !TEXT_TOOL_CALL_WHOLE_RE.test(heldBuffer)) {
          // Falso positivo (ex.: bloco ```markdown comum).
          const released = heldBuffer;
          heldBuffer = '';
          holdingToolCall = false;
          emittedText += released;
          const statusNotice = retryAttempt > 0 ? '' : null;
          retryAttempt = 0;
          return { emitText: released, statusNotice };
        }
        holdingToolCall = true;
        return { emitText: '', statusNotice: null };
      }

      emittedText += chunk;
      const statusNotice = retryAttempt > 0 ? '' : null;
      retryAttempt = 0;
      return { emitText: chunk, statusNotice };
    },

    finalize({ stopReason = 'end_turn', logTail = '', stderrLines = [] } = {}) {
      if (stopReason === 'cancelled') return null;

      if (quotaErrorText) {
        const diag = classifyFailure({ text: quotaErrorText, stderrLines, logTail });
        return { ...diag, discardPartial: !emittedText.trim() };
      }

      if (mcpLoadErrorText) {
        const diag = classifyFailure({ text: mcpLoadErrorText, stderrLines, logTail });
        return { ...diag, discardPartial: !emittedText.trim() };
      }

      if (holdingToolCall && heldBuffer) {
        if (TEXT_TOOL_CALL_WHOLE_RE.test(heldBuffer)) {
          const diag = classifyFailure({ text: heldBuffer, stderrLines, logTail });
          return { ...diag, discardPartial: !emittedText.trim() };
        }
      }

      const failureSlice = sdkFailureAt !== null ? fullText.slice(sdkFailureAt).trim() : fullText.trim();
      if (sdkFailureAt !== null || FAILURE_CHUNK_RE.test(fullText) || WARNING_CHUNK_RE.test(fullText)) {
        const targetText = failureSlice || fullText.trim();
        let enrichedLog = logTail || '';
        if (TERMINATED_ANSWER_RE.test(targetText) && logTail) {
          const silentHit = logTail.match(SILENT_FAILURE_RE)?.at(-1);
          if (silentHit) enrichedLog = `${silentHit}\n${logTail}`;
        }
        const diag = classifyFailure({ text: targetText, stderrLines, logTail: enrichedLog });
        if (diag) return { ...diag, discardPartial: !emittedText.trim() };
      }

      if (streamInterrupted && !emittedText.trim()) {
        const diag = classifyFailure({ text: 'The stream was interrupted', stderrLines, logTail });
        return { ...diag, discardPartial: true };
      }

      // Verifica falhas conhecidas mesmo que tenham vindo fragmentadas em múltiplos chunks.
      const wholeDiag = classifyFailure({ text: fullText, stderrLines: [], logTail: '' });
      if (wholeDiag && ['verification', 'auth', 'quota', 'rate_limit', 'capacity', 'connection_lost', 'text_tool_call', 'mcp_load'].includes(wholeDiag.code)) {
        return { ...wholeDiag, discardPartial: !emittedText.trim() };
      }

      return null;
    },

    snapshot() {
      return {
        fullText,
        emittedText,
        heldBuffer,
        sdkFailureAt,
        holdingToolCall,
      };
    },
  };
}

module.exports = {
  isGoogleModel,
  filterGoogleConfigOptions,
  compareVersions,
  isMinVersion,
  extractSdkFailedSession,
  createStderrRing,
  isSessionNotFound,
  readLastPromptLog,
  extractAccountLink,
  extractResetDelay,
  parseMcpLoadFailure,
  classifyFailure,
  createTurnTracker,
};
