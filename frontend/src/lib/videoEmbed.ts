/** The address of a player for a shared YouTube, Google Drive or Vimeo link. Null: open the link itself. */
export function videoEmbed(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m)\./, '');
  const part = u.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = host === 'youtu.be' ? part[0] : part[0] === 'watch' ? u.searchParams.get('v') : ['live', 'embed', 'shorts'].includes(part[0] ?? '') ? part[1] : null;
    return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}?rel=0` : null;
  }
  if (host === 'drive.google.com' && part[0] === 'file' && part[1] === 'd' && /^[\w-]{20,}$/.test(part[2] ?? '')) return `https://drive.google.com/file/d/${part[2]}/preview`;
  if (host === 'vimeo.com' && /^\d+$/.test(part[0] ?? '')) return `https://player.vimeo.com/video/${part[0]}`;
  return null;
}
