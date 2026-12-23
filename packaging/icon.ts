// Draws the icon of the program for Windows, app.ico, from the icon of the page. Run it after a change of public/favicon.svg:
//   node --disable-warning=ExperimentalWarning packaging/icon.ts
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openBrowser } from '../scripts/browser.ts';

const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
const drawing = readFileSync(path.join(import.meta.dirname, '..', 'public', 'favicon.svg'), 'utf8');
const browser = await openBrowser();
const pictures = await (await browser.page(600, 400)).run(async (svg, wanted) => {
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await image.decode();
  return wanted.map(size => {
    const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
    canvas.getContext('2d')!.drawImage(image, 0, 0, size, size);
    return canvas.toDataURL('image/png').split(',')[1];
  });
}, drawing, sizes).then(list => list.map(text => Buffer.from(text, 'base64')));
await browser.close();

// The format: a header, 16 bytes about each picture, then the pictures. A size of 256 is written as 0.
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
for (const [index, size] of sizes.entries()) {
  const entry = 6 + 16 * index;
  head.writeUInt8(size % 256, entry); head.writeUInt8(size % 256, entry + 1); head.writeUInt16LE(1, entry + 4); head.writeUInt16LE(32, entry + 6);
  head.writeUInt32LE(pictures[index].length, entry + 8); head.writeUInt32LE(at, entry + 12);
  at += pictures[index].length;
}
writeFileSync(path.join(import.meta.dirname, 'app.ico'), Buffer.concat([head, ...pictures]));
