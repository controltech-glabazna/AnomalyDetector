// Marks of algorithm switches: a vertical line in the detector charts, optionally with the name of the new algorithm.
import { cssVar } from './helpers.js';
import { ALGORITHM_LABELS } from './quantities.js';

/** Draws the marks directly onto the chart canvas (uPlot "draw" hook). */
export function drawSwitchMarks(u, switches, withLabel = false) {
  const { ctx } = u;
  const { left, top, width, height } = u.bbox;
  const ratio = devicePixelRatio;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = cssVar('--chart-switch');
  ctx.lineWidth = 2 * ratio;
  ctx.setLineDash([]); // a dashed series leaves its pattern set
  ctx.font = `${12 * ratio}px system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  // from the newest: when switches are close together, only the newer name is written
  let freeUntil = Infinity;
  for (const s of [...switches].reverse()) {
    const x = u.valToPos(s.t / 1000, 'x', true);
    if (x < left || x > left + width) continue;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + height);
    ctx.stroke();
    if (withLabel) {
      // near the right edge the text goes to the left of the line, so that it is not cut off
      const text = ALGORITHM_LABELS[s.algorithm] ?? s.algorithm;
      const textWidth = ctx.measureText(text).width + 6 * ratio;
      const fits = x + textWidth <= left + width;
      const [from, to] = fits ? [x, x + textWidth] : [x - textWidth, x];
      if (to > freeUntil) continue;
      freeUntil = from;
      ctx.textAlign = fits ? 'left' : 'right';
      ctx.fillText(text, x + (fits ? 6 : -6) * ratio, top + 4 * ratio);
    }
  }
  ctx.restore();
}
