const SVG_NS = 'http://www.w3.org/2000/svg';

export type Wire = { a: HTMLElement; b: HTMLElement; orientation: 'h' | 'v' };

const edgePoint = (node: HTMLElement, edge: 'left' | 'right' | 'top' | 'bottom') => {
  const x = node.offsetLeft;
  const y = node.offsetTop;
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  if (edge === 'right') return { x: x + width, y: y + height / 2 };
  if (edge === 'left') return { x, y: y + height / 2 };
  if (edge === 'bottom') return { x: x + width / 2, y: y + height };
  return { x: x + width / 2, y };
};

export const drawWires = (canvas: HTMLElement, svg: SVGSVGElement, wires: Wire[]) => {
  const width = canvas.offsetWidth;
  const height = canvas.offsetHeight;
  if (width <= 0 || height <= 0) return;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const paths = wires.map(({ a, b, orientation }) => {
    const start = orientation === 'h' ? edgePoint(a, 'right') : edgePoint(a, 'bottom');
    const end = orientation === 'h' ? edgePoint(b, 'left') : edgePoint(b, 'top');
    const path = document.createElementNS(SVG_NS, 'path');
    const bend = orientation === 'h'
      ? `C ${(start.x + end.x) / 2} ${start.y} ${(start.x + end.x) / 2} ${end.y}`
      : `C ${start.x} ${(start.y + end.y) / 2} ${end.x} ${(start.y + end.y) / 2}`;
    path.setAttribute('d', `M ${start.x} ${start.y} ${bend} ${end.x} ${end.y}`);
    return path;
  });
  svg.replaceChildren(...paths);
};

export const wireLayer = (): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'cm-wires');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
};
