'use strict';

// Public Roblox API contracts: catalog.roblox.com/docs/json/v1 and
// thumbnails.roblox.com/docs/json/v1. Never forward cookies, API keys, or request headers.
const CATALOG_URL = 'https://catalog.roblox.com/v1/catalog/items/details';
const THUMBNAILS_URL = 'https://thumbnails.roblox.com/v1/assets';
const RIGID_ASSET_TYPES = new Set([8, 41, 42, 43, 44, 45, 46, 47]); // Hat, Hair through Waist
const MAX_UPSTREAM_BYTES = 64 * 1024;
const MAX_IN_FLIGHT = 6;
const CACHE_LIMIT = 128;
const CACHE_TTL_MS = 5 * 60 * 1000;

class LookupError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function discardBody(response) {
  if (response.body) void response.body.cancel().catch(() => {});
}

async function readData(response, controller) {
  if (!response.ok) {
    discardBody(response);
    if (response.status === 429) {
      throw new LookupError(503, 'Roblox is rate limiting catalog lookups. Try again shortly.', 15);
    }
    throw new Error('Unexpected Roblox status');
  }
  if (Number(response.headers.get('content-length')) > MAX_UPSTREAM_BYTES) {
    discardBody(response);
    throw new Error('Roblox response exceeds size limit');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_UPSTREAM_BYTES) {
      controller.abort();
      throw new Error('Roblox response exceeds size limit');
    }
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks, length).toString('utf8'))?.data;
  if (!Array.isArray(data)) throw new Error('Invalid Roblox response');
  return data;
}

function validThumbnail(url) {
  return typeof url === 'string' && url.length <= 256 &&
    /^https:\/\/(?:tr|t[0-7])\.rbxcdn\.com(?:\/[A-Za-z0-9._-]+)+$/.test(url) &&
    !/[\s]|\/(?:\.|\.\.)(?:\/|$)/.test(url);
}

async function lookup(id, fetchUpstream, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException('Roblox lookup timed out', 'TimeoutError')), timeoutMs);
  const request = (url, options) => fetchUpstream(url, {
    ...options, signal: controller.signal, redirect: 'error', credentials: 'omit'
  });
  try {
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    const body = JSON.stringify({ items: [{ itemType: 1, id }] });
    let details = await request(CATALOG_URL, { method: 'POST', headers, body });
    const challenge = details.status === 403 && details.headers.get('x-csrf-token');
    if (challenge && /^[A-Za-z0-9+/_=-]{1,256}$/.test(challenge)) {
      // Roblox issues this anonymous CSRF challenge even without an identity.
      // Echo it only once, on this exact catalog endpoint, never to thumbnails.
      discardBody(details);
      details = await request(CATALOG_URL, {
        method: 'POST', headers: { ...headers, 'x-csrf-token': challenge }, body
      });
    }
    const asset = (await readData(details, controller)).find(item => item?.id === id);
    if (!asset) {
      throw new LookupError(404, 'Roblox catalog asset not found. Check the asset ID and make sure the item is public.');
    }
    if ((asset.itemType !== 'Asset' && asset.itemType !== 1) || !RIGID_ASSET_TYPES.has(asset.assetType)) {
      throw new LookupError(422, 'This ID is not a rigid Roblox catalog accessory. Use a hat or other rigid accessory, not layered clothing or a bundle.');
    }
    const name = typeof asset.name === 'string' && asset.name.trim();
    if (!name || name.length > 256) throw new Error('Invalid Roblox accessory name');

    const images = await request(`${THUMBNAILS_URL}?assetIds=${id}&size=150x150&format=Png&isCircular=false`, {
      method: 'GET', headers: { Accept: 'application/json' }
    });
    const thumbnail = (await readData(images, controller)).find(item => item?.targetId === id);
    if (thumbnail?.state === 'Blocked') {
      throw new LookupError(422, 'Roblox has blocked the thumbnail for this accessory. Try a different catalog asset ID.');
    }
    if (thumbnail?.state !== 'Completed') {
      throw new LookupError(503, 'Roblox has not provided a thumbnail for this accessory yet. Retry shortly or try a different asset.', 10);
    }
    if (!validThumbnail(thumbnail.imageUrl)) {
      throw new LookupError(502, 'Roblox returned an unsupported thumbnail. Try a different catalog asset ID.');
    }
    return { id, name, thumbnail: thumbnail.imageUrl };
  } catch (error) {
    if (error instanceof LookupError) throw error;
    if (controller.signal.aborted && controller.signal.reason?.name === 'TimeoutError') {
      throw new LookupError(504, 'Roblox took too long to respond. Try the lookup again.');
    }
    throw new LookupError(502, 'Roblox catalog lookup is unavailable. Try again shortly.');
  } finally {
    clearTimeout(timeout);
  }
}

function registerCatalogAccessory(app, { fetchUpstream = fetch, timeoutMs = 7000 } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  app.get('/api/accessories/:id', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = req.params.id;
    const id = Number(raw);
    if (!/^[1-9][0-9]{0,15}$/.test(raw) || !Number.isSafeInteger(id) || String(id) !== raw) {
      return res.status(400).json({ error: 'Enter a positive numeric Roblox catalog asset ID (not a URL).' });
    }
    const hit = cache.get(id);
    if (hit && hit.expiresAt > Date.now()) {
      cache.delete(id);
      cache.set(id, hit);
      return res.json(hit.value);
    }
    cache.delete(id);

    let pending = inFlight.get(id);
    if (!pending) {
      if (inFlight.size >= MAX_IN_FLIGHT) {
        return res.set('Retry-After', '5').status(503).json({ error: 'Catalog lookup is busy. Try again in a few seconds.' });
      }
      pending = lookup(id, fetchUpstream, timeoutMs).then(value => {
        if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
        cache.set(id, { value, expiresAt: Date.now() + CACHE_TTL_MS });
        return value;
      }).finally(() => inFlight.delete(id));
      inFlight.set(id, pending);
    }
    try {
      return res.json(await pending);
    } catch (error) {
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      return res.status(error.status).json({ error: error.message });
    }
  });
}

module.exports = { registerCatalogAccessory };
