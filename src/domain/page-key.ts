const shopPart = /^(q|sort|page|min|max|stock|from|colour|d\.[a-z0-9_.]+)$/;

/**
 * The name under which a finished page is kept, or null when a page may not be kept.
 * Only pages that are the same for every visitor are listed here. Nothing about a person,
 * a cart or an order may ever be added.
 */
export function pageKey(method: string, address: string, version: string): string | null {
  if (method !== 'GET') return null;
  const url = new URL(address);
  const isProduct = /^\/p\/[^/]+$/.test(url.pathname);
  const isShop = /^\/shop(\/[^/]+)?$/.test(url.pathname);
  if (!isProduct && !isShop && url.pathname !== '/' && url.pathname !== '/api/delivery/zones') return null;

  // Extra parts, such as advertising tags, do not change the page, so they share one copy.
  const key = new URL(url.pathname, url.origin);
  const chosen = url.searchParams.get('v');
  if (isProduct && chosen && /^[A-Z0-9-]{1,40}$/.test(chosen)) key.searchParams.set('v', chosen);
  if (isShop) {
    const asked = [...url.searchParams].filter(([name, value]) => value && shopPart.test(name)).sort();
    for (const [name, value] of asked) key.searchParams.append(name, value);
    if (key.search.length > 400) return null;
  }
  // A new release starts afresh, so an old page never points to files that are gone.
  key.searchParams.set('release', version);
  return key.href;
}
