'use strict';
// A plain-language check of the root .env and the Firebase key, printed when the server starts, so a
// new person who has just cloned the project can see exactly what is missing instead of a stack trace.
const fs = require('fs');
const { serviceAccountFile } = require('../config/env');

const PLACEHOLDER = /replace|your[-_ ]?secret|change[-_ ]?(me|this)|secret[-_ ]?key[-_ ]?here|example|^secret$|^password$/i;

function runSetupCheck(env = process.env) {
  const problems = [];
  const notes = [];

  const secret = env.JWT_SECRET || '';
  const makeOne = 'Generate one: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"  (or run: npm run setup-env  in the project root)';
  if (!secret) problems.push(`JWT_SECRET is not set in the root .env. ${makeOne}`);
  else if (PLACEHOLDER.test(secret)) {
    const fix = `JWT_SECRET is still a placeholder, so anyone could forge login tokens. ${makeOne}`;
    if (env.NODE_ENV === 'production') problems.push(fix); else notes.push('\u26a0 ' + fix);
  } else if (secret.length < 32) notes.push('JWT_SECRET is shorter than 32 characters. Use a longer random value.');

  // --- Firebase Admin credentials ---------------------------------------------------------------------------
  const keyFile = serviceAccountFile(env);
  const viaJson = !!(env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_SERVICE_ACCOUNT_JSON.trim());
  const viaParts = !!(env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY);
  const viaOther = !!env.FIRESTORE_EMULATOR_HOST || !!env.GOOGLE_APPLICATION_CREDENTIALS || !!env.K_SERVICE || !!env.GAE_ENV;
  if (!keyFile && !viaJson && !viaParts && !viaOther) {
    problems.push('No Firebase Admin credentials were found. In the Firebase console open Project settings -> Service accounts -> Generate new private key, then EITHER save the file as serviceAccountKey.json in the project root (next to .env) OR copy its project_id, client_email and private_key into FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY in the root .env. Also make sure Firestore Database has been created for that project (Build -> Firestore Database -> Create database).');
  } else if (keyFile && !viaJson && !viaParts) {
    try {
      const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
      if (!key.private_key || !key.client_email) problems.push(`${keyFile} is not a Firebase service-account key (it has no private_key / client_email). A file with apiKey / authDomain is the WEB config and cannot be used here. Generate the right file: Project settings -> Service accounts -> Generate new private key.`);
      else notes.push(`Firebase Admin: using key file ${keyFile} (project ${key.project_id}).`);
    } catch { problems.push(`${keyFile} is not valid JSON. Download a fresh service-account key from the Firebase console.`); }
  } else if (viaParts && !viaJson) {
    notes.push(`Firebase Admin: using FIREBASE_PROJECT_ID / CLIENT_EMAIL / PRIVATE_KEY from .env (project ${env.FIREBASE_PROJECT_ID}).`);
  }
  if (viaParts && !/BEGIN [A-Z ]*PRIVATE KEY/.test(String(env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, '\n'))) {
    problems.push('FIREBASE_PRIVATE_KEY does not look like a private key. Copy the whole "private_key" value (starting with -----BEGIN PRIVATE KEY-----) from the key file, keeping the \\n sequences, on ONE line inside double quotes.');
  }

  // --- Passwords / login -------------------------------------------------------------------------------------
  const provider = String(env.AUTH_PROVIDER || 'auto').toLowerCase();
  if (provider === 'firebase' && !env.FIREBASE_WEB_API_KEY && !env.FIREBASE_AUTH_EMULATOR_HOST) problems.push('AUTH_PROVIDER=firebase needs FIREBASE_WEB_API_KEY (Firebase console -> Project settings -> General -> Web API Key).');
  else if (provider === 'auto' && !env.FIREBASE_WEB_API_KEY) notes.push('Passwords are stored as bcrypt hashes in Firestore because FIREBASE_WEB_API_KEY is empty. Add it (and enable Email/Password sign-in) to use Firebase Authentication instead.');

  if (env.NODE_ENV === 'production' && env.DEMO_LOGIN_MODE === 'true') notes.push('DEMO_LOGIN_MODE is ignored because NODE_ENV=production.');
  if (env.DEMO_LOGIN_MODE === 'true' && env.NODE_ENV !== 'production') notes.push('Demo / onboarding login is ON (testing only).');
  notes.push(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim() ? 'AI tutor: GEMINI_API_KEY is set (test it with: npm run check-ai in the backend folder).' : 'AI tutor: GEMINI_API_KEY is not set, so the chatbot will say it is not switched on (optional).');
  return { problems, notes };
}

function printSetupCheck(result, log = console) {
  if (result.problems.length) {
    log.error('\n\u2716 LearnPool backend cannot start yet. Please fix:');
    result.problems.forEach((p, i) => log.error(`  ${i + 1}. ${p}`));
    log.error('\nFull setup steps: see README.md -> "Installation and setup".\n');
  }
  result.notes.forEach(n => log.log(`\u2139 ${n}`));
}

module.exports = { runSetupCheck, printSetupCheck };
