/**
 * Checks the AI tutor setup and prints Google's exact reply, without starting the whole app.
 *   cd backend
 *   npm run check-ai
 */
const path = require('path');
const fromShell = process.env.GEMINI_API_KEY;
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true, quiet: true });
const { callModel, classify, modelList, cleanKey, keyHint } = require('../utils/gemini');

(async () => {
  const raw = process.env.GEMINI_API_KEY || '';
  const key = cleanKey(raw);
  console.log('AI tutor check\n');
  if (!key) { console.log('✖ GEMINI_API_KEY is empty. Add it to backend/.env (free key: https://aistudio.google.com/app/apikey).'); process.exit(1); }
  const style = key.startsWith('AIza') ? 'classic key (AIza…)' : key.startsWith('AQ.') ? 'new Google AI Studio key (AQ.…)' : 'unrecognised format';
  console.log(`• key found: ${key.length} characters, ${style}`);
  if (raw !== key) console.log('⚠ the key had spaces around it in .env (they are ignored)');
  if (/^["']|["']$/.test(key)) console.log('⚠ the key is wrapped in quotes in .env: remove the quotes');
  console.log(`• key in use: ${keyHint(key)} (compare with the key you just created)`);
  if (fromShell && fromShell !== raw) console.log('⚠ an OLD GEMINI_API_KEY is set in your terminal/system environment; backend/.env now overrides it');
  console.log(`• models to try: ${modelList().join(', ')}\n`);

  let worked = false;
  for (const model of modelList()) {
    try {
      const reply = await callModel({ apiKey: key, model, contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ready' }] }] });
      console.log(`✔ ${model}: works (replied "${reply.slice(0, 40)}")`);
      worked = true;
      break;
    } catch (error) {
      const known = classify(error);
      console.log(`✖ ${model}: ${error.status ? `HTTP ${error.status} ` : ''}${error.apiStatus || ''} ${error.message}`.trim());
      if (known && known.code !== 'NO_MODEL' && error.status !== 404) { console.log(`\n→ ${known.message}`); break; }
    }
  }
  console.log(worked ? '\nThe AI tutor should work. Restart the backend if you just changed .env.' : '\nThe AI tutor is not working yet. Fix the problem shown above, then run this again.');
  process.exit(worked ? 0 : 1);
})();
