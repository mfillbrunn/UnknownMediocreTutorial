// scripts/unstruck-media/flag-colors.js — sorts each flag tile's cells into color
// families (every green is "green", light and dark blue are "blue", red and
// maroon are "red") and writes them into public/unstruck-media/weekly.json.
// Run it after catalog.py: `node scripts/unstruck-media/flag-colors.js` (Playwright).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '../../public/unstruck-media'), FILE = path.join(DIR, 'weekly.json');
(async () => {
  const cat = JSON.parse(fs.readFileSync(FILE, 'utf8')), { cols: C, rows: R, items } = cat.flags;
  const b = await chromium.launch(), p = await b.newPage();
  for (const it of items) {
    const src = 'data:image/png;base64,' + fs.readFileSync(path.join(DIR, it.img)).toString('base64');
    it.cells = await p.evaluate(async ({ src, C, R }) => {
      const img = new Image(); img.src = src; await img.decode();
      const W = 240, H = 180, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const g = cv.getContext('2d'); g.drawImage(img, 0, 0, W, H);
      const px = g.getImageData(0, 0, W, H).data;
      // 0 white, 1 black, 2 red, 4 orange, 5 yellow, 6 green, 7 blue
      const family = (r, gg, bb) => {
        const max = Math.max(r, gg, bb), min = Math.min(r, gg, bb), v = max / 255, s = max ? (max - min) / max : 0;
        if (v < 0.2) return 1;
        if (s < 0.22) return v > 0.6 ? 0 : 1;
        const d = max - min, h = (60 * (max === r ? ((gg - bb) / d + 6) % 6 : max === gg ? (bb - r) / d + 2 : (r - gg) / d + 4)) % 360;
        return h < 14 || h >= 315 ? 2 : h < 39 ? 4 : h < 66 ? 5 : h < 172 ? 6 : h < 268 ? 7 : 2;
      };
      const cells = [];
      for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) {
        const n = {};
        for (let yy = Math.floor(y * H / R); yy < Math.floor((y + 1) * H / R); yy += 2) for (let xx = Math.floor(x * W / C); xx < Math.floor((x + 1) * W / C); xx += 2) {
          const k = (yy * W + xx) * 4, f = family(px[k], px[k + 1], px[k + 2]); n[f] = (n[f] || 0) + 1;
        }
        cells.push(Object.keys(n).sort((a, b) => n[b] - n[a])[0]);
      }
      return cells.join('');
    }, { src, C, R });
  }
  await b.close();
  fs.writeFileSync(FILE, JSON.stringify(cat));
  console.log('flags:', items.length, '| distinct grids:', new Set(items.map(x => x.cells)).size);
})();
