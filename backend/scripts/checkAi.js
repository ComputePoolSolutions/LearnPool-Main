/**
 * Checks the AI tutor setup and prints Google's exact replies, without starting the whole app.
 *   cd backend
 *   npm run check-ai
 */
const fromShell = process.env.GEMINI_API_KEY;
require('../config/env');   // reads the single root .env (and overrides stale terminal values)
const { generate, listModels, classify, modelList, cleanKey, keyHint } = require('../utils/gemini');

(async () => {
  const raw = process.env.GEMINI_API_KEY || '';
  const key = cleanKey(raw);
  console.log('AI tutor check\n');
  if (!key) { console.log('✖ GEMINI_API_KEY is empty. Add it to the root .env (free key: https://aistudio.google.com/app/apikey).'); process.exit(1); }
  const style = key.startsWith('AIza') ? 'classic key (AIza…)' : key.startsWith('AQ.') ? 'new Google AI Studio key (AQ.…)' : 'unrecognised format';
  console.log(`• key found: ${key.length} characters, ${style}, ${keyHint(key)}`);
  if (raw !== key) console.log('⚠ the key had spaces or quotes around it in .env (they are ignored)');
  if (fromShell && cleanKey(fromShell) !== key) console.log('⚠ an OLD GEMINI_API_KEY is set in your terminal/system environment; the root .env overrides it');
  console.log(`• models LearnPool will try: ${modelList().join(', ')}`);

  const available = await listModels({ apiKey: key });
  console.log(available.length ? `• models your key can use (best first): ${available.slice(0, 6).join(', ')}${available.length > 6 ? ', …' : ''}` : '• could not read the list of models your key can use (not fatal)');

  try {
    const { text, model } = await generate({ apiKey: key, message: 'Reply with the single word: ready' });
    console.log(`\n✔ ${model} answered: "${text.slice(0, 40)}"\nThe AI tutor works. Restart the backend if you just changed .env.`);
    process.exit(0);
  } catch (error) {
    const known = classify(error);
    console.log(`\n✖ ${error.status ? `HTTP ${error.status} ` : ''}${error.apiStatus || ''}${error.reason ? ` (${error.reason})` : ''} ${error.message}`.trim());
    if (known) console.log(`→ ${known.message}`);
    console.log('\nThe AI tutor is not working yet. Fix the problem shown above, then run this again.');
    process.exit(1);
  }
})();
