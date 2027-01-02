import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { DEFAULT_APP_NAME, DEFAULT_BRAND_COLOR } from './admin.model.js';
import { adminLog, brandingOf, clearPlatformSettingsCache, platformSettings } from './admin.service.js';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const;
const MAX_LOGO_BYTES = 300 * 1024;

/** Mounted at /api/branding: public (login pages, emails and the browser tab need it before sign-in). */
export const publicBrandingRouter = Router();

publicBrandingRouter.get('/', async (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json({ branding: brandingOf(await platformSettings()) });
});

publicBrandingRouter.get('/logo', async (_req, res) => {
  const logo = (await platformSettings()).branding?.logo;
  const match = logo?.match(/^data:([\w/+.-]+);base64,(.+)$/);
  if (!match) throw notFound('No logo uploaded.');
  res.set({
    'Content-Type': match[1],
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened on its own must not run scripts on this origin.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
  });
  res.send(Buffer.from(match[2]!, 'base64'));
});

/** Icons of the installed app. The Zeta ones only under our own name (as isZeta() in the frontend). */
export function appIcons(s: Parameters<typeof brandingOf>[0]) {
  const b = brandingOf(s);
  const zeta = !b.logoUrl && (/^zeta\b/i.test(b.appName) || b.appName === DEFAULT_APP_NAME);
  const own = `/api/branding/icon.svg?v=${createHash('sha256').update(`${b.appName}|${b.brandColor}|${b.logoUrl}`).digest('hex').slice(0, 12)}`;
  return zeta
    ? [
        { src: '/icons/zeta-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/zeta-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icons/zeta-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ]
    : [{ src: own, sizes: 'any', type: 'image/svg+xml' }];
}

/** Who the installed app says it is. */
publicBrandingRouter.get('/manifest.webmanifest', async (_req, res) => {
  const s = await platformSettings();
  const b = brandingOf(s);
  res.set('Cache-Control', 'no-cache').type('application/manifest+json');
  res.send(
    JSON.stringify({
      id: '/',
      name: b.appName,
      short_name: b.appName.length > 12 ? (b.appName.split(' ')[0] ?? b.appName).slice(0, 12) : b.appName,
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#ebedf1',
      theme_color: '#ebedf1',
      icons: appIcons(s),
    }),
  );
});

/** A square icon for platforms with their own look: the logo on white, or the first letter on the brand colour. */
publicBrandingRouter.get('/icon.svg', async (_req, res) => {
  const s = await platformSettings();
  const b = brandingOf(s);
  const logo = s.branding?.logo;
  const letter = (b.appName.trim()[0] ?? 'A').toUpperCase().replace(/[<>&"']/g, '');
  const inside = logo
    ? `<rect width="512" height="512" rx="96" fill="#ffffff"/><image href="${logo.replace(/["<>&]/g, '')}" x="64" y="64" width="384" height="384"/>`
    : `<rect width="512" height="512" rx="96" fill="${b.brandColor}"/><text x="256" y="350" font-family="Arial,sans-serif" font-size="280" font-weight="700" fill="#ffffff" text-anchor="middle">${letter}</text>`;
  res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" });
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${inside}</svg>`);
});

const brandingSchema = z
  .object({
    appName: z.string().trim().min(1, 'Add a name.').max(40),
    brandColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1d4ed8.'),
    surface: z.enum(['soft', 'warm', 'bright']),
    // data: URL, or null to remove the logo.
    logo: z.string().max(MAX_LOGO_BYTES * 1.4 + 100).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

function checkLogo(dataUrl: string) {
  const match = dataUrl.match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/);
  const invalid = (msg: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { logo: [msg] });
  if (!match || !(LOGO_TYPES as readonly string[]).includes(match[1]!)) throw invalid('Upload a PNG, JPG, WebP or SVG image.');
  const bytes = Buffer.from(match[2]!, 'base64');
  if (bytes.length > MAX_LOGO_BYTES) throw invalid('The logo must be 300 KB or smaller.');
  if (match[1] === 'image/svg+xml' && /<script|on\w+\s*=|javascript:/i.test(bytes.toString('utf8'))) throw invalid('This SVG contains scripts. Export it again without them.');
}

/** Mounted inside /api/admin (platform admin only). */
export const adminBrandingRouter = Router();

adminBrandingRouter.patch('/branding', async (req, res) => {
  const input = parse(brandingSchema, req.body);
  if (input.logo) checkLogo(input.logo);
  clearPlatformSettingsCache();
  const s = await platformSettings();
  const before = brandingOf(s);
  if (input.appName !== undefined) s.set('branding.appName', input.appName);
  if (input.brandColor !== undefined) s.set('branding.brandColor', input.brandColor.toLowerCase());
  if (input.surface !== undefined) s.set('branding.surface', input.surface);
  if (input.logo !== undefined) {
    s.set('branding.logo', input.logo);
    s.set('branding.logoVersion', input.logo ? createHash('sha256').update(input.logo).digest('hex').slice(0, 12) : null);
  }
  await s.save();
  clearPlatformSettingsCache();
  const after = brandingOf(s);
  await adminLog(req, { action: 'admin.branding_changed', targetType: 'platform', metadata: { before, after } });
  res.json({ branding: after });
});

adminBrandingRouter.post('/branding/reset', async (req, res) => {
  clearPlatformSettingsCache();
  const s = await platformSettings();
  s.set('branding', { appName: DEFAULT_APP_NAME, brandColor: DEFAULT_BRAND_COLOR, surface: 'bright', logo: null, logoVersion: null });
  await s.save();
  clearPlatformSettingsCache();
  await adminLog(req, { action: 'admin.branding_changed', targetType: 'platform', metadata: { reset: true } });
  res.json({ branding: brandingOf(s) });
});
