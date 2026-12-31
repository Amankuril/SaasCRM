import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { User } from '../src/modules/auth/user.model.js';
import { api, signup } from './helpers.js';

const manifest = async () => {
  const res = await api().get('/api/branding/manifest.webmanifest').buffer(true).parse((r, done) => {
    let text = '';
    r.on('data', (c) => (text += c));
    r.on('end', () => done(null, text));
  }).expect(200);
  expect(res.headers['content-type']).toMatch(/^application\/manifest\+json/);
  expect(res.headers['cache-control']).toBe('no-cache');
  return JSON.parse(res.body as string) as { name: string; short_name: string; start_url: string; display: string; icons: { src: string; sizes: string; purpose?: string }[] };
};
const icon = async () => {
  const res = await api().get('/api/branding/icon.svg').buffer(true).expect(200);
  expect(res.headers['content-type']).toMatch(/^image\/svg\+xml/);
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['content-security-policy']).toContain('sandbox');
  return (res.body as Buffer).toString('utf8');
};

describe('installed app: manifest and icon', () => {
  it('follows the platform name, colour and logo, without a login', async () => {
    const first = await manifest();
    expect(first).toMatchObject({ start_url: '/', display: 'standalone' });
    expect(first.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    // The files it names are really there.
    for (const i of first.icons) expect(existsSync(new URL(`../../frontend/public${i.src}`, import.meta.url)), i.src).toBe(true);

    const admin = await signup();
    await User.updateOne({ email: admin.email }, { isPlatformAdmin: true });
    const brand = (body: object) => api().patch('/api/admin/branding').set('Authorization', `Bearer ${admin.token}`).send(body).expect(200);

    // Another name: its own letter and colour, never the Zeta icons.
    await brand({ appName: 'Bright <Desk> Platform', brandColor: '#1d4ed8' });
    const own = await manifest();
    expect(own.name).toBe('Bright <Desk> Platform');
    expect(own.short_name.length).toBeLessThanOrEqual(12);
    expect(own.icons).toHaveLength(1);
    expect(own.icons[0]!.src).toMatch(/^\/api\/branding\/icon\.svg\?v=/);
    const letter = await icon();
    expect(letter).toContain('fill="#1d4ed8"');
    expect(letter).toContain('>B</text>');

    // A name that starts with markup does not get into the SVG.
    await brand({ appName: '<script>' });
    expect(await icon()).not.toMatch(/<script|><<\/text>/);

    // An uploaded logo wins, also under the Zeta name, and the address changes so phones fetch it again.
    const logo = `data:image/png;base64,${Buffer.from('not a real picture').toString('base64')}`;
    await brand({ appName: 'Zeta Connect', logo });
    const withLogo = await manifest();
    expect(withLogo.icons[0]!.src).toMatch(/^\/api\/branding\/icon\.svg/);
    expect(withLogo.icons[0]!.src).not.toBe(own.icons[0]!.src);
    expect(await icon()).toContain(`href="${logo}"`);

    await brand({ logo: null });
    expect((await manifest()).icons.every((i) => i.src.startsWith('/icons/zeta-'))).toBe(true);
  });
});
