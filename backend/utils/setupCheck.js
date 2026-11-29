'use strict';
// A plain-language check of backend/.env and the Firebase key, printed when the server starts, so a
// new person who has just cloned the project can see exactly what is missing instead of a stack trace.
const fs = require('fs');
const path = require('path');

function runSetupCheck(env = process.env) {
  const problems = [];
  const notes = [];

  const secret = env.JWT_SECRET || '';
  if (!secret) problems.push('JWT_SECRET is not set. Create backend/.env (copy backend/.env.example) and add a long random JWT_SECRET (32+ characters).');
  else if (/replace|your[-_ ]?secret|change[-_ ]?(me|this)|secret[-_ ]?key[-_ ]?here|example|^secret$|^password$/i.test(secret)) {
    const fix = 'JWT_SECRET is still a placeholder, so anyone could forge login tokens. Generate a real one: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"';
    if (env.NODE_ENV === 'production') problems.push(fix); else notes.push('\u26a0 ' + fix);
  } else if (secret.length < 32) notes.push('JWT_SECRET is shorter than 32 characters. Use a longer random value.');

  const keyFile = env.FIREBASE_SERVICE_ACCOUNT_PATH || path.join(__dirname, '..', 'serviceAccountKey.json');
  const hasCredentials = fs.existsSync(keyFile)
    || !!env.FIREBASE_SERVICE_ACCOUNT_JSON
    || !!(env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY)
    || !!env.FIRESTORE_EMULATOR_HOST || !!env.GOOGLE_APPLICATION_CREDENTIALS || !!env.K_SERVICE || !!env.GAE_ENV;
  if (!hasCredentials) {
    problems.push('No Firebase credentials were found. The key file is NOT part of the GitHub repository. In the Firebase console open Project settings → Service accounts → Generate new private key, save it as backend/serviceAccountKey.json (or put its contents in FIREBASE_SERVICE_ACCOUNT_JSON), and make sure Firestore Database has been created for that project.');
  }

  if (env.NODE_ENV === 'production' && env.DEMO_LOGIN_MODE === 'true') notes.push('DEMO_LOGIN_MODE is ignored because NODE_ENV=production.');
  if (env.DEMO_LOGIN_MODE === 'true' && env.NODE_ENV !== 'production') notes.push('Demo / onboarding login is ON (testing only).');
  notes.push(env.GEMINI_API_KEY ? 'AI tutor: GEMINI_API_KEY is set.' : 'AI tutor: GEMINI_API_KEY is not set, so the chatbot will say it is not switched on (optional).');
  return { problems, notes };
}

function printSetupCheck(result, log = console) {
  if (result.problems.length) {
    log.error('\n✖ LearnPool backend cannot start yet. Please fix:');
    result.problems.forEach((p, i) => log.error(`  ${i + 1}. ${p}`));
    log.error('\nFull setup steps: see README.md → "Installation and setup".\n');
  }
  result.notes.forEach(n => log.log(`ℹ ${n}`));
}

module.exports = { runSetupCheck, printSetupCheck };
