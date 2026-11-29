'use strict';
// Turns low-level Firebase / network errors into short messages people can act on.
function describeError(err) {
  if (!err) return null;
  const code = err.code;
  const text = String(err.message || '');
  if (code === 8 || /RESOURCE_EXHAUSTED|quota/i.test(text)) return { status: 503, message: 'The database has reached its free daily limit (Firestore quota). Try again later, or upgrade the Firebase plan.' };
  if (code === 7 || /PERMISSION_DENIED/i.test(text)) return { status: 503, message: 'The server\u2019s Firebase credentials are not allowed to use Firestore. Check that Cloud Firestore is enabled and the service-account key belongs to this project.' };
  if (code === 5 || /^5 NOT_FOUND|NOT_FOUND/.test(text)) return { status: 503, message: 'The Firestore database was not found. In the Firebase console open Firestore Database and create it (Native mode, ID "(default)").' };
  if (code === 16 || /UNAUTHENTICATED|invalid_grant|invalid JWT/i.test(text)) return { status: 503, message: 'The Firebase credentials were rejected. Download a fresh service-account key and replace backend/serviceAccountKey.json.' };
  if (code === 14 || /UNAVAILABLE|ENOTFOUND|ECONNRESET|EAI_AGAIN|DEADLINE_EXCEEDED/i.test(text)) return { status: 503, message: 'The server could not reach Firebase. Check the internet connection and try again.' };
  return null;
}
module.exports = { describeError };
