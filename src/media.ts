// Image and PDF attachments. File types are detected from the bytes, never from the
// name or the type the browser reports.
import { inflateSync } from 'node:zlib';
import type { ModelInfo } from './types.ts';

export const mediaLimits = {
  count: 8,
  image: 5e6, // The API accepts images up to 5 MB.
  pdf: 10e6, // The API request limit is 32 MB for everything; stay well below it.
  total: 15e6, // Raw bytes of binary files in one message.
  request: 28e6 // Base64 characters of all binary content in one API request.
};

const ascii = (bytes: Uint8Array, start: number, text: string) =>
  [...text].every((character, index) => bytes[start + index] === character.codePointAt(0));

// Whether the end of the file is missing, as after a download that stopped. The API refuses such a file, and because it stays in the
// conversation, every later message would be refused with it. Damage inside the file is not noticed here.
const endMarks: Record<string, string> = { 'image/jpeg': '\xff\xd9', 'application/pdf': '%%EOF' };
export function isCutOff(bytes: Uint8Array, type: string): boolean {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'image/webp') return data.length < data.readUInt32LE(4) + 8;
  if (type === 'image/png') {
    // Parts of a known length one after another, up to the one called IEND.
    for (let at = 8; at + 12 <= data.length; at += data.readUInt32BE(at) + 12) if (ascii(data, at + 4, 'IEND')) return false;
    return true;
  }
  return endMarks[type] ? !data.includes(endMarks[type], 0, 'latin1') : false;
}
// How many pages a PDF has. Its page objects are plain text or packed into compressed parts, which are opened here. Where neither shows any
// (an encrypted file, for example), the size gives a number that is rather too high.
export function pdfPages(bytes: Uint8Array): number {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = data.toString('latin1');
  const pagesIn = (part: string) => part.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  let pages = pagesIn(text);
  for (const packed of text.matchAll(/\/ObjStm\b[^]{0,500}?stream\r?\n/g)) {
    try {
      pages += pagesIn(inflateSync(data.subarray(packed.index + packed[0].length), { maxOutputLength: 5e6 }).toString('latin1'));
    } catch {
      /* Packed in another way, or damaged. */
    }
  }
  return Math.min(pages || Math.ceil(data.length / 5000), 1000);
}

export const cutOffMessage = (name: string) => `${name} is damaged: its end is missing. Download or export the file again.`;

// Why a model cannot be shown a file of this type; empty when it can.
export function mediaProblem(model: Pick<ModelInfo, 'images' | 'imageTypes' | 'pdf'>, type: string): string {
  const pdf = type === 'application/pdf';
  if (model[pdf ? 'pdf' : 'images'] === false) return `The selected model does not accept ${pdf ? 'PDF files' : 'images'}.`;
  if (!pdf && model.imageTypes && !model.imageTypes.includes(type)) {
    return `The selected model does not accept ${type.replace('image/', '').toUpperCase()} images. Save the image as PNG or JPEG and attach it again.`;
  }
  return '';
}

export function sniffMedia(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n')) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf';
  return null;
}
