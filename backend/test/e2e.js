'use strict';
/**
 * End-to-end test of the REAL Express app (all routes, auth middleware, CORS, PDF generation) with the in-memory
 * data store instead of Firestore and a local mock of Google's Gemini HTTP API (a retired model, an overloaded
 * model and a working one). Needs no Firebase project and no API key.   Run:  node test/e2e.js
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const jwt = require('jsonwebtoken');

process.env.LEARNPOOL_SKIP_ENV = '1';   // never read a real .env during tests
process.env.JWT_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.NODE_ENV = 'test';
process.env.DEMO_LOGIN_MODE = 'true';
process.env.DEMO_ALLOW_INSTRUCTORS = 'true';
process.env.AUTH_PROVIDER = 'local';
delete process.env.FIREBASE_WEB_API_KEY; delete process.env.CLIENT_ORIGIN;
process.env.PUBLIC_APP_URL = 'http://localhost:5173';
process.env.GEMINI_API_KEY = 'AQ.fake-test-key-1234567890';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';   // the retired name from the broken setup

const db = require('../db');
db.useStore(require('./memoryStore').create());

const gemini = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    const model = decodeURIComponent((req.url.match(/\/models\/([^:?]+)/) || [])[1] || '');
    const reply = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (req.method === 'GET') return reply(200, { models: [] });
    gemini.push({ model, key: req.headers['x-goog-api-key'], body: JSON.parse(body || '{}') });
    if (model === 'gemini-2.5-flash') return reply(404, { error: { code: 404, status: 'NOT_FOUND', message: 'models/gemini-2.5-flash is no longer available to new users.' } });
    if (model === 'gemini-flash-latest' && !mock.overloadedOnce) { mock.overloadedOnce = true; return reply(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand.' } }); }
    if (process.env.MOCK_BAD_KEY) return reply(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Your API key was reported as leaked. Please use another API key.' } });
    return reply(200, { candidates: [{ content: { parts: [{ text: `Mock tutor answer from ${model}` }] } }] });
  });
});

const results = [];
const test = (name, fn) => results.push([name, fn]);

(async () => {
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  process.env.GEMINI_API_BASE = `http://127.0.0.1:${mock.address().port}/v1beta`;
  const { server } = require('../server');
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { token, body, headers } = {}) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  };
  const User = require('../models/User');
  const S = {};

  test('health endpoint answers and shows the database is connected', async () => {
    const r = await call('GET', '/api/health');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.database, 'connected'); assert.strictEqual(r.data.aiTutor, true);
  });
  test('CORS accepts the website on localhost and on 127.0.0.1', async () => {
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173']) {
      const r = await call('GET', '/api/health', { headers: { Origin: origin } });
      assert.strictEqual(r.headers.get('access-control-allow-origin'), origin);
    }
  });
  test('instructor and student sign in (demo onboarding); unauthenticated calls are refused', async () => {
    S.teacher = await User.create({ name: 'Ada Teacher', email: 'ada@example.com', role: 'instructor', isApproved: true, passwordSetupComplete: false });
    let r = await call('POST', '/api/auth/login', { body: { email: 'ada@example.com', password: 'anything' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data)); S.tTok = r.data.token;
    r = await call('POST', '/api/auth/login', { body: { email: 'sam@example.com', password: 'anything' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data)); S.sTok = r.data.token; S.student = await User.findOne({ email: 'sam@example.com' });
    assert.strictEqual(r.data.user.role, 'student');
    assert.strictEqual((await call('GET', '/api/courses')).status, 401);
    const admin = await User.create({ name: 'Root Admin', email: 'root@example.com', role: 'admin', isApproved: true });
    S.aTok = jwt.sign({ id: String(admin._id) }, process.env.JWT_SECRET);
  });
  test('instructor creates a course and lessons; student enrolls', async () => {
    let r = await call('POST', '/api/courses', { token: S.tTok, body: { title: 'Algebra 101', description: 'Numbers and letters' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data)); S.courseId = r.data.data._id;
    r = await call('POST', `/api/modules/${S.courseId}`, { token: S.tTok, body: { title: 'Module 1' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data)); S.modId = r.data.data._id; S.lectures = [];
    for (const title of ['Intro', 'Equations']) {
      r = await call('POST', `/api/modules/${S.modId}/lectures`, { token: S.tTok, body: { title, fileUrl: `https://example.com/${title}` } });
      assert.strictEqual(r.status, 201, JSON.stringify(r.data)); S.lectures.push(r.data.data._id);
    }
    r = await call('POST', `/api/courses/${S.courseId}/enroll`, { token: S.sTok });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.data));
  });
  test('certificate status: not eligible until every lesson is completed', async () => {
    let r = await call('GET', '/api/certificates/my/status', { token: S.sTok });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.data[0].status, 'not_eligible');
    r = await call('POST', '/api/certificates/requests', { token: S.sTok, body: { courseId: S.courseId } });
    assert.strictEqual(r.status, 400, 'a request before completion must be refused');
    for (const id of S.lectures) { r = await call('POST', `/api/progress/lecture/${id}`, { token: S.sTok }); assert.strictEqual(r.status, 200, JSON.stringify(r.data)); }
    r = await call('GET', '/api/certificates/my/status', { token: S.sTok });
    assert.strictEqual(r.data.data[0].status, 'eligible'); assert.strictEqual(r.data.data[0].percentage, 100);
  });
  test('student requests a certificate; the instructor sees it on the Certificates page', async () => {
    let r = await call('POST', '/api/certificates/requests', { token: S.sTok, body: { courseId: S.courseId } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data)); S.reqId = r.data.data._id;
    r = await call('POST', '/api/certificates/requests', { token: S.sTok, body: { courseId: S.courseId } });
    assert.strictEqual(r.status, 409, 'a duplicate request must be refused');
    r = await call('GET', '/api/certificates/requests', { token: S.tTok });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.data.length, 1); assert.strictEqual(r.data.data[0].status, 'pending');
    r = await call('GET', `/api/certificates/requests/${S.reqId}`, { token: S.tTok });
    assert.strictEqual(r.data.data.verification.finished, true);
  });
  test('REGRESSION: GET /api/workspace/certificates no longer answers 403 (that was the red banner)', async () => {
    for (const tok of [S.tTok, S.sTok, S.aTok]) {
      const r = await call('GET', '/api/workspace/certificates', { token: tok });
      assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    }
    assert.strictEqual((await call('POST', '/api/workspace/certificates', { token: S.tTok, body: {} })).status, 403);
  });
  test('instructor approves: certificate number and a real PDF', async () => {
    let r = await call('PATCH', `/api/certificates/requests/${S.reqId}/approve`, { token: S.sTok, body: {} });
    assert.strictEqual(r.status, 403, 'a student cannot approve');
    r = await call('PATCH', `/api/certificates/requests/${S.reqId}/approve`, { token: S.tTok, body: { remarks: 'Well done' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    S.cert = r.data.data.certificate; assert.match(S.cert.certificateNumber, /^LP-\d{4}-001$/);
    S.pdfFile = path.join(__dirname, '..', 'storage', 'certificates', `${S.cert.certificateNumber}.pdf`);
    assert.ok(fs.existsSync(S.pdfFile), 'PDF was written to storage');
  });
  test('student lists, views and downloads the certificate PDF; others cannot', async () => {
    let r = await call('GET', '/api/certificates', { token: S.sTok });
    assert.strictEqual(r.data.data.length, 1); const id = r.data.data[0]._id;
    r = await call('GET', `/api/certificates/${id}/pdf`, { token: S.sTok });
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /application\/pdf/); assert.strictEqual(r.data.slice(0, 5).toString(), '%PDF-');
    r = await call('GET', `/api/certificates/${id}/download`, { token: S.sTok });
    assert.match(r.headers.get('content-disposition'), /attachment; filename="LP-\d{4}-001\.pdf"/); assert.ok(r.data.length > 1500);
    const other = await call('POST', '/api/auth/login', { body: { email: 'eve@example.com', password: 'x' } });
    assert.strictEqual((await call('GET', `/api/certificates/${id}/pdf`, { token: other.data.token })).status, 403);
    fs.unlinkSync(S.pdfFile);   // the PDF is rebuilt if the stored file goes missing
    r = await call('GET', `/api/certificates/${id}/pdf`, { token: S.sTok });
    assert.strictEqual(r.data.slice(0, 5).toString(), '%PDF-'); S.certId = id;
  });
  test('public verification, then admin revokes the certificate', async () => {
    let r = await call('GET', `/api/certificates/verify/${S.cert.certificateNumber}`);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.data.valid, true); assert.strictEqual(r.data.data.courseName, 'Algebra 101');
    assert.strictEqual(r.data.data.recipientEmail, undefined, 'no personal e-mail on the public page');
    assert.strictEqual((await call('GET', '/api/certificates/verify/LP-1999-999')).status, 404);
    assert.strictEqual((await call('PATCH', `/api/certificates/${S.certId}/revoke`, { token: S.aTok, body: { reason: 'Issued in error' } })).status, 200);
    r = await call('GET', `/api/certificates/verify/${S.cert.certificateNumber}`); assert.strictEqual(r.data.data.valid, false);
    assert.strictEqual((await call('GET', `/api/certificates/${S.certId}/pdf`, { token: S.sTok })).status, 410);
  });
  test('AI chat: retired model (404) and an overloaded one (503) are skipped, a current model answers', async () => {
    gemini.length = 0;
    const r = await call('POST', '/api/ai/chat', { token: S.sTok, body: { message: 'What is a variable?', history: [{ text: 'Hello! I am your AI teaching assistant.', isBot: true }, { text: 'hi', isBot: false }, { text: 'Hello', isBot: true }], context: { lectureTitle: 'Equations', courseName: 'Algebra 101' } } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data)); assert.strictEqual(r.data.success, true);
    assert.match(r.data.reply, /^Mock tutor answer from gemini-/);
    const tried = gemini.map(g => g.model);
    assert.strictEqual(tried[0], 'gemini-2.5-flash', 'configured model is tried first'); assert.ok(tried.length >= 3);
    const last = gemini[gemini.length - 1];
    assert.strictEqual(last.key, process.env.GEMINI_API_KEY, 'key sent in the x-goog-api-key header');
    assert.match(last.body.systemInstruction.parts[0].text, /Equations/); assert.match(last.body.systemInstruction.parts[0].text, /Algebra 101/);
    const roles = last.body.contents.map(c => c.role); assert.strictEqual(roles[0], 'user'); assert.strictEqual(roles[roles.length - 1], 'user');
    assert.deepStrictEqual(roles.filter((x, i) => i && x === roles[i - 1]), [], 'turns alternate');
    assert.strictEqual(last.body.contents[last.body.contents.length - 1].parts[0].text, 'What is a variable?');
  });
  test('AI chat: needs sign-in, validates input, explains a missing or blocked key', async () => {
    assert.strictEqual((await call('POST', '/api/ai/chat', { body: { message: 'hi' } })).status, 401);
    assert.strictEqual((await call('POST', '/api/ai/chat', { token: S.sTok, body: { message: '  ' } })).status, 400);
    process.env.MOCK_BAD_KEY = '1';
    let r = await call('POST', '/api/ai/chat', { token: S.sTok, body: { message: 'hello' } });
    assert.strictEqual(r.status, 503); assert.match(r.data.message, /leaked/); assert.ok(!JSON.stringify(r.data).includes('fake-test-key'), 'the key is never sent to the browser');
    delete process.env.MOCK_BAD_KEY;
    const saved = process.env.GEMINI_API_KEY; process.env.GEMINI_API_KEY = '';
    r = await call('POST', '/api/ai/chat', { token: S.sTok, body: { message: 'hello' } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.configured, false); assert.match(r.data.reply, /GEMINI_API_KEY/);
    process.env.GEMINI_API_KEY = saved;
  });

  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log('  ok  ', name); } catch (e) { failed++; console.log('  FAIL', name, '\n      ', e.message.split('\n')[0]); }
  }
  try { if (S.cert) fs.unlinkSync(path.join(__dirname, '..', 'storage', 'certificates', `${S.cert.certificateNumber}.pdf`)); } catch { /* already removed */ }
  try { fs.rmdirSync(path.join(__dirname, '..', 'storage', 'certificates')); fs.rmdirSync(path.join(__dirname, '..', 'storage')); } catch { /* not empty or absent */ }
  console.log(failed ? `\n${failed} of ${results.length} FAILED` : `\n${results.length}/${results.length} passed`);
  server.close(); mock.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
