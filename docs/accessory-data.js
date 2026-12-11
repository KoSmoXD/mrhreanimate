export const MAX_ACCESSORIES = 8;
export function cleanCatalogId(value) {
  const id = String(value ?? '').trim();
  return /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id)) ? id : '';
}
export function cleanThumbnail(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && /^(tr|t[0-7])\.rbxcdn\.com$/.test(url.hostname) &&
        !url.port && !url.username && !url.password && !url.search && !url.hash &&
        /^\/[a-z\d_./%-]+$/i.test(url.pathname)) return url.href;
  } catch {}
  return '';
}
