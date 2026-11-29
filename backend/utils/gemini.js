'use strict';
/**
 * A small client for the Gemini API (generateContent over HTTPS).
 *
 * Why not the Google SDK? LearnPool used the old "@google/generative-ai" package, which Google has
 * retired, and Google now issues new-style "AQ." API keys. Calling the HTTPS API directly, with the key
 * in the x-goog-api-key header, works for both key styles and needs no extra package.
 */
const DEFAULT_MODELS = 'gemini-flash-latest,gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-2.5-flash';
const apiBase = () => (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
// The key exactly as Google needs it: no spaces, no quotes (a common copy/paste slip in .env files).
const cleanKey = raw => String(raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
const getApiKey = () => cleanKey(process.env.GEMINI_API_KEY);
// Safe way to show WHICH key the server is using (first 4 + last 4 characters only).
const keyHint = key => (key && key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key ? '(very short)' : '(none)');
const modelList = () => String(process.env.GEMINI_MODEL || DEFAULT_MODELS).split(',').map(x => x.trim()).filter(Boolean);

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
    throw new GeminiError(e.message || `HTTP ${res.status}`, { status: res.status, apiStatus: e.status || '' });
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

// Overloaded (503), server error (5xx), timeout or per-model quota (429): worth a retry / another model.
const isRetryable = e => e instanceof GeminiError && (e.status === 429 || e.status >= 500 || e.apiStatus === 'UNAVAILABLE' || e.apiStatus === 'RESOURCE_EXHAUSTED');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Try the configured models in order. A retired model name, or a model that is overloaded right now,
// moves on to the next one (an overloaded model is retried once first).
async function generate({ apiKey, systemInstruction, history = [], message, fetchImpl, models = modelList(), retryDelayMs = 1200 }) {
  const contents = [...history, { role: 'user', parts: [{ text: message }] }];
  const missing = [];
  let lastTransient = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return { text: await callModel({ apiKey, model, systemInstruction, contents, fetchImpl }), model }; }
      catch (error) {
        if (error instanceof GeminiError && isModelMissing(error)) { missing.push(model); break; }
        if (isRetryable(error)) {
          lastTransient = error;
          if (attempt === 0 && error.status !== 429) { await sleep(retryDelayMs); continue; }
          break; // go to the next model
        }
        throw error;
      }
    }
  }
  if (lastTransient) throw lastTransient;
  const e = new GeminiError(`none of the models is available: ${missing.join(', ')}`, { status: 404 });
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
  if (error && error.kind === 'no_model') return { code: 'NO_MODEL', ...base, message: 'None of the configured Gemini models is available. Set GEMINI_MODEL in backend/.env to a current model name (see ai.google.dev/gemini-api/docs/models).' };
  if (status === 401 || apiStatus === 'UNAUTHENTICATED' || /access_token_type_unsupported|invalid authentication credentials|api key not valid|api_key_invalid|api key expired|invalid api key/.test(text)) {
    return { code: 'BAD_KEY', ...base, message: 'Google rejected the AI key. Create a fresh key at aistudio.google.com/app/apikey, paste it into GEMINI_API_KEY in backend/.env exactly as shown (no spaces or quotes), then restart the backend. Run "npm run check-ai" in the backend folder to see Google\u2019s exact reply.' };
  }
  if (status === 403 || apiStatus === 'PERMISSION_DENIED') {
    // 403 has several different causes, so say which one Google reported instead of one generic line.
    const googleSaid = String((error && error.message) || '').trim();
    let why;
    if (/leaked/.test(text)) why = 'Google has switched this key off because it was reported as leaked (usually after it was shared or committed to GitHub). Create a brand-new key and keep it only in backend/.env.';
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

module.exports = { cleanKey, getApiKey, keyHint, GeminiError, callModel, generate, classify, modelList, DEFAULT_MODELS, isModelMissing };
