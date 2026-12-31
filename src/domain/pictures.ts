/** Where a stored picture is fetched from. Paths that start with "/" are files of our own. */
export function pictureUrl(source: string, width: number, cloud: string | undefined): string {
  if (source.startsWith('/')) return source;
  // Cloudinary makes each size once, in the best format for the browser, and keeps it.
  return `https://res.cloudinary.com/${cloud}/image/upload/f_auto,q_auto,c_limit,w_${width}/${source}`;
}

// Few sizes, because every new size of every photo uses some of the free allowance.
const widths = [400, 800, 1600];

/** What an <img> needs to fetch the smallest size that is sharp. `shown` is its width on screen. */
export function pictureSizes(source: string, shown: string, cloud: string | undefined) {
  if (source.startsWith('/')) return { src: source };
  return {
    src: pictureUrl(source, 800, cloud),
    srcset: widths.map((width) => `${pictureUrl(source, width, cloud)} ${width}w`).join(', '),
    sizes: shown,
  };
}
