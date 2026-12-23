// Draws the icons of the programs for Windows and macOS, app.ico and app.icns, from the pictures of the page. Run it after a
// change of public/icon.svg or public/favicon.svg:
//   node --disable-warning=ExperimentalWarning packaging/icon.ts
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openBrowser } from '../scripts/browser.ts';

const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
// Each picture for macOS has a name for its size. An icon there keeps a small margin, so that it does not touch its
// neighbours in the Dock.
const names: [string, number][] = [
  ['icp4', 16],
  ['icp5', 32],
  ['ic07', 128],
  ['ic08', 256],
  ['ic09', 512],
  ['ic10', 1024],
  ['ic11', 32],
  ['ic12', 64],
  ['ic13', 256],
  ['ic14', 512]
];
const margin = 48 / 1024;
const read = (name: string) => readFileSync(path.join(import.meta.dirname, '..', 'public', name), 'utf8');
const drawing = read('icon.svg');
const small = read('favicon.svg');
const browser = await openBrowser();
const page = await browser.page(600, 400);
const draw = (list: number[], edge = 0) =>
  page
    .run(
      async (large, little, wanted, border) => {
        const [big, tiny] = await Promise.all(
          [large, little].map(async svg => {
            const image = new Image();
            image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
            await image.decode();
            return image;
          })
        );
        return wanted.map(size => {
          const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
          canvas
            .getContext('2d')!
            .drawImage(size > 32 ? big : tiny, size * border, size * border, size * (1 - 2 * border), size * (1 - 2 * border));
          return canvas.toDataURL('image/png').split(',')[1];
        });
      },
      drawing,
      small,
      list,
      edge
    )
    .then(list => list.map(text => Buffer.from(text, 'base64')));
const pictures = await draw(sizes);
const forMac = await draw(
  names.map(([, size]) => size),
  margin
);
await browser.close();

// The format: a header, 16 bytes about each picture, then the pictures. A size of 256 is written as 0.
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
for (const [index, size] of sizes.entries()) {
  const entry = 6 + 16 * index;
  head.writeUInt8(size % 256, entry);
  head.writeUInt8(size % 256, entry + 1);
  head.writeUInt16LE(1, entry + 4);
  head.writeUInt16LE(32, entry + 6);
  head.writeUInt32LE(pictures[index].length, entry + 8);
  head.writeUInt32LE(at, entry + 12);
  at += pictures[index].length;
}
writeFileSync(path.join(import.meta.dirname, 'app.ico'), Buffer.concat([head, ...pictures]));

// Here every picture follows its name and its length, and the length counts these eight bytes too.
const part = (name: string, content: Buffer) => {
  const start = Buffer.alloc(8);
  start.write(name, 'latin1');
  start.writeUInt32BE(content.length + 8, 4);
  return Buffer.concat([start, content]);
};
writeFileSync(
  path.join(import.meta.dirname, 'app.icns'),
  part('icns', Buffer.concat(names.map(([name], index) => part(name, forMac[index]))))
);
