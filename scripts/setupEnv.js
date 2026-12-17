'use strict';
/**
 * Creates the root .env from .env.example (if it does not exist) and generates a strong JWT_SECRET
 * (if it is empty or still the placeholder). Safe to run again: it never overwrites real values and never prints secrets.
 *     npm run setup-env
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env'), example = path.join(root, '.env.example');
if (!fs.existsSync(envFile)) {
  fs.copyFileSync(example, envFile);
  console.log('Created .env from .env.example');
} else console.log('.env already exists, keeping your values');

let text = fs.readFileSync(envFile, 'utf8');
const m = /^JWT_SECRET=(.*)$/m.exec(text);
if (!m || !m[1].trim() || /replace|change[-_ ]?me|your[-_ ]?secret|example/i.test(m[1])) {
  const secret = crypto.randomBytes(48).toString('hex');
  text = m ? text.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`) : `${text.trimEnd()}\nJWT_SECRET=${secret}\n`;
  fs.writeFileSync(envFile, text);
  console.log('Generated a new JWT_SECRET');
} else console.log('JWT_SECRET is already set');

const missing = ['GEMINI_API_KEY'].filter(k => !new RegExp(`^${k}=\\S+`, 'm').test(text));
const hasKeyFile = ['serviceAccountKey.json', 'backend/serviceAccountKey.json'].some(f => fs.existsSync(path.join(root, f)));
const hasFirebaseVars = /^FIREBASE_SERVICE_ACCOUNT_JSON=\S+/m.test(text) || (/^FIREBASE_PROJECT_ID=\S+/m.test(text) && /^FIREBASE_CLIENT_EMAIL=\S+/m.test(text) && /^FIREBASE_PRIVATE_KEY=\S+/m.test(text));
console.log('\nStill to do by hand:');
if (!hasKeyFile && !hasFirebaseVars) console.log('  - Firebase Admin key: save serviceAccountKey.json in this folder (or fill the FIREBASE_* values in .env)');
if (missing.length) console.log(`  - ${missing.join(', ')}: paste your key into .env`);
if (hasKeyFile || hasFirebaseVars) if (!missing.length) console.log('  - nothing required. Run the backend and the frontend.');
