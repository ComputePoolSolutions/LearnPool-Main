# LearnPool: fix report (built on LearnPool-MERN-realtime__3_.zip)

## Root causes

| # | Symptom | Root cause | Fix |
|---|---|---|---|
| 1 | AI assistant never answers | `routes/ai.js` hard-coded **`gemini-2.5-flash`** (retired by Google, now 404) and `routes/analytics.js` used **`gemini-1.5-flash`** (retired). Every error was shown as one generic sentence, so the real reason was invisible | New `utils/gemini.js`: current models (`gemini-flash-latest`, 3.8, 3.7, 3.6, 3.5) tried in order; retired/overloaded models are skipped (503 retried once); if all are refused the server asks Google which models the key can use; `AQ.` keys are supported; Google's real reason (leaked key, restriction, API disabled, quota) is shown to the user; the key is never sent to the browser |
| 2 | Red banner on the Certificates page ("Certificates are issued through the certificate approval process.") | `App.jsx` loaded `GET /api/workspace/certificates` for the Certificates page, and `routes/workspace.js` answered **every GET** for certificates with that 403 (it belongs to *creating* one) | `workspace.js`: the block now applies only to POST/PATCH/DELETE, so the list endpoint works for students, instructors and admins. `App.jsx`: the Certificates page no longer calls the generic loader and the shared banner is hidden on self-managed pages |
| 3 | Certificate PDF seal text broken | "VERIFIED" wrapped to "VERIFI / ED" and "LEARNPOOL" was clipped (`utils/certificatePdf.js`) | Seal text is sized to fit the ring; the rest of the design is unchanged |
| 4 | Settings spread over `backend/.env`, `backend/.env.example`, `frontend/.env.example`; ~25 hard-coded `http://localhost:5000` URLs | n/a | One root `.env` (+ `.env.example`). The backend reads it from any folder, and it **overrides stale terminal values** (why a "new" key seemed ignored). Vite reads the same file but exposes only `VITE_*`, and refuses to build if a secret is given a `VITE_` name. Your old `backend/.env` still works (with a warning) until you move it |
| 5 | Vague start-up failures | n/a | `utils/setupCheck.js` explains missing/placeholder `JWT_SECRET`, missing or wrong Firebase key (e.g. a *web* config used instead of a service-account key); port-in-use and Firestore-timeout messages; uploads folder always `backend/uploads`; CORS accepts `127.0.0.1` in development |

## Files modified or added
Backend: `routes/ai.js`, `routes/analytics.js`, `routes/workspace.js`, `server.js`, `db/firestoreStore.js`, `utils/certificatePdf.js`, `package.json` (removed the unused deprecated `@google/generative-ai`; added `check-ai`), `scripts/*` (read the root `.env`); **new** `config/env.js`, `utils/gemini.js`, `utils/describeError.js`, `utils/setupCheck.js`, `scripts/checkAi.js`, `test/gemini.js`, `test/certificates.js`, `test/e2e.js`.
Frontend: `App.jsx`, `api.js`, `vite.config.js`, `components/AIChatbot.jsx` (real error text; the existing typing indicator is kept), `AccountPages.jsx`, `CertificatePages.jsx`, and 17 more files whose hard-coded URLs now use `API_BASE`.
Root: `.env.example`, `package.json`, `scripts/setupEnv.js`, `README.md`. Removed: `backend/.env.example`, `frontend/.env.example` (merged). Nothing else was deleted; `uploads/`, `.git`, `client/`, `Login.jsx`, `Register.jsx` are untouched.

## Environment variables (root `.env`, see `.env.example`)
Public (browser): `VITE_API_URL`, `VITE_SOCKET_URL`. Backend-only: `PORT`, `NODE_ENV`, `CLIENT_ORIGIN`, `PUBLIC_APP_URL`, **`JWT_SECRET`**, Firebase Admin (`serviceAccountKey.json` in the root or `backend/`, or `FIREBASE_*`), `AUTH_PROVIDER`, `FIREBASE_WEB_API_KEY` (optional), **`GEMINI_API_KEY`**, `GEMINI_MODEL` (optional; leave unset), `ALLOWED_EMAIL_DOMAINS`, `DEMO_*`, `EMAIL_*`.

## Commands
```
npm run install:all          # once, from the project root
npm run setup-env            # creates .env and a strong JWT_SECRET (or copy backend/.env to .env)
cd backend && npm run check-ai   # tests the Gemini key and shows which models it can use
npm run dev:backend          # terminal 1, wait for "Firestore connected"
npm run dev:frontend         # terminal 2 -> http://localhost:5173
npm test                     # in backend/: all offline tests
```

## What was verified
* `npm test` (backend): data layer 21 checks, credentials 13, certificate flow, Gemini client 9, and **end-to-end 12/12** on the real Express app: sign-in, course/lessons, progress, certificate request → instructor approval → real PDF → download → public verification → revoke, plus the AI route against a mock Google API (retired model, overloaded model, leaked key, missing key). The regression test fails on your original `workspace.js` and passes on the fix.
* Real browser (headless Chromium) against the real backend: instructor and student sign-in, AI assistant answers, Certificates page has **no banner and lists the request**, approve, student sees the certificate, **Download returns a valid PDF**, View opens it, public verify page shows "Certificate verified". **Zero console errors, page errors or failed requests.** (Run before the seal-text fix, which only changed PDF drawing; styling in that run lacked Tailwind, which cannot run here.)
* Every frontend file bundles with all imports resolved.

## Not verified (needs your machine or accounts)
Live Firestore (no internet here: start-up reached the Firestore connection step and your key file passed the checks), the live Gemini API and your key's quota, `vite build` (your `node_modules` contain Windows binaries), real e-mail sending.

## Security: please act on these
* Your upload contained the **real Firebase private key and Gemini key**. Treat both as exposed: Firebase console → Service accounts → Generate new private key (and delete the old one); create a new Gemini key at aistudio.google.com/app/apikey.
* `backend/serviceAccountKey.json.json` is a duplicate copy of the key. Delete it.
* `JWT_SECRET` is still the placeholder: run `npm run setup-env` (everyone will be asked to sign in again).
* `DEMO_LOGIN_MODE=true` lets any email/password in. Set it to `false` before real use.
