import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// The ONE settings file lives in the project root (one level above this folder): LearnPool/.env.
// Vite only hands variables that start with VITE_ to the browser, so the backend secrets in the same file
// (JWT_SECRET, Firebase Admin key, GEMINI_API_KEY ...) are never bundled into the website.
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const FORBIDDEN = /(SECRET|PRIVATE|SERVICE_ACCOUNT|ADMIN|PASSWORD|GEMINI|JWT|EMAIL_PASS)/i;

export default defineConfig(({ mode }) => {
  // Safety net: refuse to build/start if someone accidentally gives a secret a VITE_ name (it would be public).
  const env = loadEnv(mode, rootDir, 'VITE_');
  const leaked = Object.keys(env).filter(name => FORBIDDEN.test(name));
  if (leaked.length) throw new Error(`These variables start with VITE_ so they would be exposed in the browser: ${leaked.join(', ')}. Rename them without the VITE_ prefix and keep them backend-only.`);
  return {
    plugins: [react(), tailwindcss()],
    envDir: rootDir,
    envPrefix: 'VITE_',
    resolve: { preserveSymlinks: true },
    server: { port: 5173, strictPort: true },
  };
});
