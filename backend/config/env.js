'use strict';
/**
 * One place that loads the project's configuration.
 *
 *   LearnPool/.env   <- the ONLY settings file (backend secrets + the public VITE_ values the website uses)
 *
 * Rules:
 *  - The file is found from this file's own location, so it works no matter which folder you start Node from.
 *  - Values in .env REPLACE older ones left in your terminal / Windows environment variables. (dotenv normally
 *    keeps the old value, which is why a "new" API key can seem to be ignored.)
 *  - An old backend/.env from earlier versions is still read if the root .env does not exist yet, with a warning.
 *
 * Require this file FIRST in every backend entry point (server.js and the scripts).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.resolve(__dirname, '..');
const rootEnv = path.join(ROOT, '.env');
const legacyEnv = path.join(BACKEND, '.env');

const result = { root: ROOT, file: null, warnings: [] };

function load(dotenv) {
  // Tests set their own environment and must never read a developer's real .env.
  if (process.env.LEARNPOOL_SKIP_ENV === '1') return result;
  if (!dotenv) {
    try { dotenv = require('dotenv'); }
    catch { result.warnings.push('The "dotenv" package is not installed, so the .env file cannot be read. Run "npm install" in the backend folder.'); return result; }
  }
  const hasRoot = fs.existsSync(rootEnv), hasLegacy = fs.existsSync(legacyEnv);
  if (hasRoot) {
    dotenv.config({ path: rootEnv, override: true, quiet: true });
    result.file = rootEnv;
    if (hasLegacy) result.warnings.push('backend/.env is no longer used and is being ignored. LearnPool now reads only the root .env. Delete backend/.env once everything is moved.');
  } else if (hasLegacy) {
    dotenv.config({ path: legacyEnv, override: true, quiet: true });
    result.file = legacyEnv;
    result.warnings.push('Using the old backend/.env. Move its contents into a single .env in the project root (copy .env.example), then delete backend/.env.');
  } else {
    result.warnings.push('No .env file found. Copy .env.example to .env in the project root and fill it in (see README.md).');
  }
  return result;
}

// Turn a path from .env into an absolute one (relative paths count from the project root).
const fromRoot = p => (p ? (path.isAbsolute(p) ? p : path.resolve(ROOT, p)) : '');

// Where the Firebase service-account key file is, if there is one: the path in .env, else serviceAccountKey.json
// in the project root, else the old location backend/serviceAccountKey.json.
function serviceAccountFile(env = process.env) {
  const candidates = [fromRoot(env.FIREBASE_SERVICE_ACCOUNT_PATH), path.join(ROOT, 'serviceAccountKey.json'), path.join(BACKEND, 'serviceAccountKey.json')].filter(Boolean);
  return candidates.find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || '';
}

load();
module.exports = { ROOT, BACKEND, rootEnv, load, fromRoot, serviceAccountFile, info: result };
