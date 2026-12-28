// 走势线：手写 SVG，不依赖外部图表库。支持鼠标、触摸和键盘左右键查看每个点。
import { h } from './util.js';

function ticks(lo, hi, n = 4) {
  const raw = (hi - lo) / n || 1, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(v);
  return [out, step];
}

/** points: [{t, v}]，v 已换算成显示货币。 */
export function lineChart({ points, fmtAxis, fmtValue, label }) {
  const tip = h('div', { className: 'tip', hidden: true });
  const box = h('div', { className: 'plot' }, tip);
  const H = 220, pad = { t: 12, r: 14, b: 26, l: 62 };
  const md = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const full = t => { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  let svg, width = 0;

  function draw(W) {
    const t0 = points[0].t, t1 = points.at(-1).t, vs = points.map(p => p.v);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    const room = Math.max((hi - lo) * 0.12, (Math.abs(hi) * 0.06 - (hi - lo)) / 2) || 1; lo -= room; hi += room; // 至少留 6% 的上下范围，小波动不画成大涨大跌
    const x = t => pad.l + (W - pad.l - pad.r) * (t1 === t0 ? 1 : (t - t0) / (t1 - t0));
    const y = v => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo));
    const el = h('svg:svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', tabindex: '0', 'aria-label': label });
    const [marks, step] = ticks(lo, hi);
    for (const v of marks) el.append(
      h('svg:line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid' }),
      h('svg:text', { x: pad.l - 8, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, fmtAxis(v, step)));
    const n = Math.max(2, Math.min(6, Math.floor(W / 110)));
    let lastLabel = '';
    for (let i = 0; i < n; i++) {
      const t = t0 + (t1 - t0) * i / (n - 1);
      const text = t1 - t0 < 2 * 86400e3 ? full(t).slice(-5) : md(t);
      if (text === lastLabel) continue; lastLabel = text;
      el.append(h('svg:text', { x: x(t), y: H - 6, class: 'tick', 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }, text));
    }
    el.append(h('svg:path', { class: 'line', d: points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join('') }));
    const cross = h('svg:line', { y1: pad.t, y2: H - pad.b, class: 'cross', visibility: 'hidden' });
    const end = points.at(-1), dot = h('svg:circle', { r: 5, cx: x(end.t), cy: y(end.v), class: 'dot' });
    el.append(cross, dot);

    let at = points.length - 1;
    const show = i => {
      at = Math.max(0, Math.min(points.length - 1, i));
      const p = points[at], px = x(p.t);
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', px); dot.setAttribute('cy', y(p.v));
      tip.replaceChildren(h('strong', {}, fmtValue(p.v)), h('span', {}, full(p.t)));
      tip.hidden = false;
      tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, px - tip.offsetWidth / 2)) + 'px';
    };
    const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('cx', x(end.t)); dot.setAttribute('cy', y(end.v)); };
    const move = e => {
      const mx = (e.clientX - el.getBoundingClientRect().left) * W / el.getBoundingClientRect().width;
      let best = 0; points.forEach((p, i) => { if (Math.abs(x(p.t) - mx) < Math.abs(x(points[best].t) - mx)) best = i; });
      show(best);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
    el.addEventListener('pointerleave', hide); el.addEventListener('blur', hide);
    el.addEventListener('focus', () => { if (el.matches(':focus-visible')) show(points.length - 1); });
    el.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(at + d); } });
    return el;
  }
  new ResizeObserver(([e]) => {
    const W = Math.round(e.contentRect.width);
    if (!W || W === width) return;
    width = W; const next = draw(W); svg ? svg.replaceWith(next) : box.prepend(next); svg = next; tip.hidden = true;
  }).observe(box);
  return box;
}
