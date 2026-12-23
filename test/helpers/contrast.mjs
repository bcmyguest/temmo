// Text contrast as a browser paints it.

/**
 * measure's result in the page, on the locator's element. The page may replace the element between finding and measuring
 * it, and a detached element has no computed style: measure then returns null, and the element is found again.
 */
export async function onPage(locator, measure) {
  for (;;) {
    const result = await locator.evaluate(measure);
    if (result !== null) return result;
  }
}

/** An element's text contrast against the backgrounds painted behind it, measured on a canvas; null when detached. Runs in the page. */
export function contrast(el) {
  if (!el.isConnected) return null;
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  const luminance = () => {
    const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map(byte => byte / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const fill = color => { paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); };
  const layers = [];
  for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  fill("white");
  layers.forEach(fill);
  const back = luminance();
  fill(getComputedStyle(el).color);
  const text = luminance();
  return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
}
