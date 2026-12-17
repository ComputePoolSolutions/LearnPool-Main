'use strict';
/** Offline tests for the Gemini client (no network, no API key needed).  Run: node test/gemini.js */
const assert = require('assert');
const g = require('../utils/gemini');

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const err = (status, message, apiStatus, reason) => reply(status, { error: { code: status, message, status: apiStatus, details: reason ? [{ reason }] : [] } });
const okText = text => reply(200, { candidates: [{ content: { parts: [{ text }] } }] });
const modelOf = url => decodeURIComponent(url.split('/models/')[1].split(':')[0]);
const run = async (name, fn) => { g.forgetWorkingModel(); try { await fn(); console.log('✔', name); } catch (e) { console.error('✖', name, '\n ', e.message); process.exitCode = 1; } };

(async () => {
  await run('GEMINI_MODEL is tried first, current defaults follow, no duplicates', async () => {
    process.env.GEMINI_MODEL = 'gemini-2.5-flash,gemini-flash-latest';
    const list = g.modelList();
    assert.strictEqual(list[0], 'gemini-2.5-flash');
    assert.strictEqual(list.filter(m => m === 'gemini-flash-latest').length, 1);
    assert(list.includes('gemini-3.8-flash'));
    delete process.env.GEMINI_MODEL;
  });

  await run('a retired model (404) moves on to the next model', async () => {
    const seen = [];
    const fetchImpl = async url => { seen.push(modelOf(url)); return modelOf(url) === 'new-model' ? okText('hello') : err(404, 'models/old is no longer available', 'NOT_FOUND'); };
    const r = await g.generate({ apiKey: 'k', message: 'hi', fetchImpl, models: ['old', 'new-model'], discover: false });
    assert.strictEqual(r.text, 'hello'); assert.deepStrictEqual(seen, ['old', 'new-model']);
  });

  await run('when every named model is refused, the models the key can use are discovered and tried', async () => {
    const fetchImpl = async url => {
      if (url.includes('/models?')) return reply(200, { models: [
        { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.8-flash-image', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] },
      ] });
      return modelOf(url) === 'gemini-3.8-flash' ? okText('found it') : err(404, 'not found', 'NOT_FOUND');
    };
    const r = await g.generate({ apiKey: 'k', message: 'hi', fetchImpl, models: ['gone-1', 'gone-2'] });
    assert.strictEqual(r.model, 'gemini-3.8-flash'); assert.strictEqual(r.text, 'found it');
  });

  await run('AQ. key: ACCESS_TOKEN_TYPE_UNSUPPORTED on one model does not stop the others', async () => {
    const fetchImpl = async url => modelOf(url) === 'a' ? err(401, 'API key not valid.', 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED') : okText('ok');
    const r = await g.generate({ apiKey: 'AQ.x', message: 'hi', fetchImpl, models: ['a', 'b'], discover: false });
    assert.strictEqual(r.model, 'b');
  });

  await run('a truly bad key is reported as BAD_KEY after every model refused it', async () => {
    const fetchImpl = async () => err(401, 'API key not valid.', 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED');
    try { await g.generate({ apiKey: 'AQ.x', message: 'hi', fetchImpl, models: ['a', 'b'], discover: false }); assert.fail('should throw'); }
    catch (e) { assert.strictEqual(g.classify(e).code, 'BAD_KEY'); }
  });

  await run('overloaded model (503) is retried, then the next model answers', async () => {
    let calls = 0;
    const fetchImpl = async url => { calls++; return modelOf(url) === 'a' ? err(503, 'high demand', 'UNAVAILABLE') : okText('ok'); };
    const r = await g.generate({ apiKey: 'k', message: 'hi', fetchImpl, models: ['a', 'b'], discover: false, retryDelayMs: 1 });
    assert.strictEqual(r.model, 'b'); assert.strictEqual(calls, 3);
  });

  await run('403 reasons are told apart and show what Google said', async () => {
    const mk = m => g.classify(new g.GeminiError(m, { status: 403, apiStatus: 'PERMISSION_DENIED' })).message;
    assert.match(mk('Your API key was reported as leaked. Please use another API key.'), /leaked/);
    assert.match(mk('Requests from referer <empty> are blocked.'), /Application restriction/);
    assert.match(mk('API_KEY_SERVICE_BLOCKED: requests are blocked'), /API restriction/);
    assert.match(mk('Generative Language API has not been used in project 1 before or it is disabled.'), /switched off/);
  });

  await run('rankModels prefers current Flash models and skips image/embedding models', () => {
    const ranked = g.rankModels([
      { name: 'models/gemini-2.9-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
    ]);
    assert.deepStrictEqual(ranked, ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-2.9-pro']);
  });

  await run('key cleaning removes quotes and spaces', () => {
    assert.strictEqual(g.cleanKey('  "AQ.abc"  '), 'AQ.abc');
    assert.strictEqual(g.keyHint('AQ.abcdefghijklmnop'), 'AQ.a...mnop');
  });
})();
