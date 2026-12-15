/**
 * The file name a browser upload sent in X-File-Name. The frontend URI-encodes it
 * (header values must be ASCII); the result is safe for storage and Meta uploads.
 */
export function uploadFileName(header: unknown, fallback = 'file'): string {
  let name = String(header ?? fallback);
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not encoded: use as-is.
  }
  return name.replace(/[^\w.-]/g, '_').slice(0, 100) || fallback;
}
