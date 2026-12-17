'use strict';
/**
 * A small client for the Gemini API (generateContent over HTTPS).
 *
 * Why not the Google SDK? LearnPool used the old "@google/generative-ai" package, which Google has
 * retired, and Google now issues new-style "AQ." API keys. Calling the HTTPS API directly, with the key
 * in the x-goog-api-key header, works for both key styles and needs no extra package.
 */
// Google retires old models regularly (gemini-2.5-flash and older now answer 404), so this list only holds
// CURRENT models. "gemini-flash-latest" is an alias that always points at the newest Flash model.
// If none of them works for a key, generate() asks Google which models the key may use (see listModels).
const DEFAULT_MODELS = 'gemini-flash-latest,gemini-3.8-flash,gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash';
const apiBase = () => (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
// The key exactly as Google needs it: no spaces, no quotes (a common copy/paste slip in .env files).
const cleanKey = raw => String(raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
const getApiKey = () => cleanKey(process.env.GEMINI_API_KEY);
// Safe way to show WHICH key the server is using (first 4 + last 4 characters only).
const keyHint = key => (key && key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key ? '(very short)' : '(none)');
const splitList = v => String(v || '').split(',').map(x => x.trim().replace(/^models\//, '')).filter(Boolean);
// Models you list in GEMINI_MODEL are tried FIRST; the current defaults always follow, so one retired name can never break the chatbot.
const modelList = () => [...new Set([...splitList(process.env.GEMINI_MODEL), ...splitList(DEFAULT_MODELS)])];
let lastWorkingModel = '';   // remembered for this server run, so the next question goes straight to it
const forgetWorkingModel = () => { lastWorkingModel = ''; };

class GeminiError extends Error {
  constructor(message, { status = 0, apiStatus = '', kind = '' } = {}) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;        // HTTP status (0 = no answer)
    this.apiStatus = apiStatus;  // e.g. UNAUTHENTICATED, RESOURCE_EXHAUSTED
    this.kind = kind;            // network | blocked | empty
  }
}

// One request to one model. Resolves to the reply text.
async function callModel({ apiKey, model, systemInstruction, contents, fetchImpl = globalThis.fetch }) {
  const url = `${apiBase()}/models/${encodeURIComponent(model)}:generateContent`;
  let res;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    res = await fetchImpl(url, {
      signal: controller.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
        contents,
      }),
    });
  } catch (error) {
    clearTimeout(timer);
    if (error && error.name === 'AbortError') throw new GeminiError('Google did not answer within 25 seconds', { status: 504 });
    throw new GeminiError(`network error: ${error && error.message}`, { kind: 'network' });
  }
  clearTimeout(timer);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (data && data.error) || {};
    const reason = (Array.isArray(e.details) && (e.details.find(d => d && d.reason) || {}).reason) || '';
    const err = new GeminiError(e.message || `HTTP ${res.status}`, { status: res.status, apiStatus: e.status || '' });
    err.reason = reason;
    throw err;
  }
  const candidate = data.candidates && data.candidates[0];
  const text = ((candidate && candidate.content && candidate.content.parts) || []).map(p => p.text || '').join('').trim();
  if (!text) {
    const why = (data.promptFeedback && data.promptFeedback.blockReason) || (candidate && candidate.finishReason) || 'empty';
    throw new GeminiError(`no text returned (${why})`, { kind: /SAFETY|BLOCK|PROHIBITED|RECITATION/i.test(why) ? 'blocked' : 'empty' });
  }
  return text;
}

const isModelMissing = e => e.status === 404 || /models?\/.*(not found|is not supported)|is not found for api version|no longer available|deprecated/i.test(e.message || '');
// An "AQ." key refused with ACCESS_TOKEN_TYPE_UNSUPPORTED can mean "this model is not open to your project" rather than
// "bad key", so it is worth trying the other models before blaming the key.
const isTokenTypeError = e => e instanceof GeminiError && (e.status === 401 || e.apiStatus === 'UNAUTHENTICATED') && /access_token_type_unsupported|api key not valid/i.test(`${e.message} ${e.reason || ''}`);

// Overloaded (503), server error (5xx), timeout or per-model quota (429): worth a retry / another model.
const isRetryable = e => e instanceof GeminiError && (e.status === 429 || e.status >= 500 || e.apiStatus === 'UNAVAILABLE' || e.apiStatus === 'RESOURCE_EXHAUSTED');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Ask Google which models this key can call, best first (current Flash models, newest version first).
// Never throws: on any problem it returns an empty list.
async function listModels({ apiKey, fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(`${apiBase()}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !Array.isArray(data.models)) return [];
    return rankModels(data.models);
  } catch { return []; }
}
function rankModels(models) {
  const usable = models.filter(m => /^models\/gemini/.test(m.name || '')
    && (m.supportedGenerationMethods || []).includes('generateContent')
    && !/tts|image|embed|live|audio|robotics|computer-use|learnlm|vision|exp|customtools/i.test(m.name));
  const version = n => { const m = /gemini-(\d+(?:\.\d+)?)/.exec(n); return m ? parseFloat(m[1]) : 0; };
  const tier = n => /flash-lite/.test(n) ? 1 : /flash/.test(n) ? 3 : /pro/.test(n) ? 2 : 0;
  const stable = n => /preview|latest/.test(n) ? 0 : 1;
  return usable.map(m => m.name.replace(/^models\//, ''))
    .sort((x, y) => (tier(y) - tier(x)) || (version(y) - version(x)) || (stable(y) - stable(x)) || x.localeCompare(y));
}

// Try the configured models in order. A retired model name, or a model that is overloaded right now, moves on to the
// next one (an overloaded model is retried once first). If every name is refused, ask Google which models the key can use.
async function generate({ apiKey, systemInstruction, history = [], message, fetchImpl, models = modelList(), retryDelayMs = 1200, discover = true }) {
  const contents = [...history, { role: 'user', parts: [{ text: message }] }];
  const tried = new Set(), missing = [];
  let lastTransient = null, lastAuth = null;

  async function attempt(model) {
    tried.add(model);
    for (let n = 0; n < 2; n++) {
      try {
        const text = await callModel({ apiKey, model, systemInstruction, contents, fetchImpl });
        lastWorkingModel = model;
        return { text, model };
      } catch (error) {
        if (error instanceof GeminiError && isModelMissing(error)) { missing.push(model); return null; }
        if (isTokenTypeError(error)) { lastAuth = error; return null; }
        if (isRetryable(error)) {
          lastTransient = error;
          if (n === 0 && error.status !== 429) { await sleep(retryDelayMs); continue; }
          return null;
        }
        throw error;
      }
    }
    return null;
  }

  const ordered = lastWorkingModel && models.includes(lastWorkingModel) ? [lastWorkingModel, ...models.filter(m => m !== lastWorkingModel)] : models;
  for (const model of ordered) { const ok = await attempt(model); if (ok) return ok; }

  if (discover) {
    for (const model of (await listModels({ apiKey, fetchImpl })).filter(m => !tried.has(m)).slice(0, 4)) { const ok = await attempt(model); if (ok) return ok; }
  }
  if (lastTransient) throw lastTransient;
  if (lastAuth) throw lastAuth;
  const e = new GeminiError(`none of the models is available: ${[...tried].join(', ')}`, { status: 404 });
  e.kind = 'no_model';
  throw e;
}

// Turn a failure into { code, status, message } that a person can act on.
function classify(error) {
  const text = String((error && error.message) || error || '').toLowerCase();
  const status = error && error.status;
  const apiStatus = String((error && error.apiStatus) || '').toUpperCase();
  const base = { status: 503 };
  if (error && error.kind === 'blocked') return { code: 'BLOCKED', status: 200, message: 'I can\u2019t help with that one. Try asking about the lesson in different words.' };
  if (error && error.kind === 'network') return { code: 'NETWORK', ...base, message: 'The server could not reach Google\u2019s Gemini service. Check the internet connection of the computer running the backend.' };
  if (error && error.kind === 'no_model') return { code: 'NO_MODEL', ...base, message: 'Google says none of the Gemini models LearnPool tried is available to this key (older names such as gemini-2.5-flash have been retired). Remove GEMINI_MODEL from the root .env or set it to a current model from ai.google.dev/gemini-api/docs/models, then restart the backend. Run "npm run check-ai" in the backend folder to see which models your key can use.' };
  if (/access_token_type_unsupported/.test(text) || (error && error.reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED')) {
    return { code: 'BAD_KEY', ...base, message: 'Google refused this key for every Gemini model tried. Create a NEW key at aistudio.google.com/app/apikey (choose "Create API key in new project"), paste it as GEMINI_API_KEY in the root .env with no spaces or quotes, then restart the backend.' };
  }
  if (status === 401 || apiStatus === 'UNAUTHENTICATED' || /access_token_type_unsupported|invalid authentication credentials|api key not valid|api_key_invalid|api key expired|invalid api key/.test(text)) {
    return { code: 'BAD_KEY', ...base, message: 'Google rejected the AI key. Create a fresh key at aistudio.google.com/app/apikey, paste it into GEMINI_API_KEY in the root .env exactly as shown (no spaces or quotes), then restart the backend. Run "npm run check-ai" in the backend folder to see Google\u2019s exact reply.' };
  }
  if (status === 403 || apiStatus === 'PERMISSION_DENIED') {
    // 403 has several different causes, so say which one Google reported instead of one generic line.
    const googleSaid = String((error && error.message) || '').trim();
    let why;
    if (/leaked/.test(text)) why = 'Google has switched this key off because it was reported as leaked (usually after it was shared or committed to GitHub). Create a brand-new key and keep it only in the root .env.';
    else if (/referer|referrer|ip address|ip restriction|requests from this/.test(text) && !/api_key_service_blocked/.test(text)) why = 'The key has an "Application restriction" (website or IP address) in Google Cloud, which blocks server calls. Set it to None, or create a fresh key at aistudio.google.com/app/apikey.';
    else if (/api_key_service_blocked|are blocked/.test(text)) why = 'The key has an "API restriction" that does not include the Generative Language API. In Google Cloud > APIs & Services > Credentials, allow that API on the key (or choose "Don\u2019t restrict key").';
    else if (/has not been used in project|is disabled|service_disabled|enable it/.test(text)) why = 'The Generative Language API is switched off for this key\u2019s Google Cloud project. Enable "Generative Language API" for that project, or create the key from aistudio.google.com/app/apikey so it is set up automatically.';
    else if (/location|country|region|not supported/.test(text)) why = 'Gemini is not available for this key\u2019s project in your region. Try a key from a different Google account or project.';
    else why = 'Google says this key is not allowed to use the Gemini API.';
    return { code: 'FORBIDDEN', ...base, message: googleSaid ? `${why} Google said: \u201c${googleSaid}\u201d` : why };
  }
  if (status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') return { code: 'QUOTA', status: 429, message: 'The AI teacher is busy or its free quota is used up. Please try again in a minute.' };
  if (status === 400 && /location is not supported|user location/.test(text)) return { code: 'REGION', ...base, message: 'Gemini is not available for this key in the current country or project. Try a key from another Google account or project.' };
  if (status >= 500) return { code: 'GOOGLE_DOWN', ...base, message: `Google\u2019s AI service is overloaded or having a problem right now (all configured models were tried). Please try again in a moment.${error.message ? ` Google said: \u201c${error.message}\u201d` : ''}` };
  return null;
}

module.exports = { cleanKey, getApiKey, keyHint, GeminiError, callModel, generate, classify, modelList, forgetWorkingModel, listModels, rankModels, DEFAULT_MODELS, isModelMissing };
