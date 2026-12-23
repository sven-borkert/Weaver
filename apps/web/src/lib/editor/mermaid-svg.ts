/** Mermaid's output as valid XML with a size of its own, as an SVG image needs both. */
export function standaloneSvg(svg: string): string {
  // HTML parsing accepts the <br> and &nbsp; that Mermaid writes into labels.
  const element = new DOMParser()
    .parseFromString(svg, "text/html")
    .querySelector("svg");
  if (!element) return svg;
  const [, , width = 0, height = 0] = (element.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (width > 0 && height > 0) {
    element.setAttribute("width", String(width));
    element.setAttribute("height", String(height));
    element.style.removeProperty("max-width");
  }
  return new XMLSerializer().serializeToString(element);
}
