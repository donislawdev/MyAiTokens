// Which files can be attached to a message. The server checks the same again.
export interface Attachment {
  name: string;
  size: number;
  kind: 'image' | 'pdf' | 'text';
  dataUrl?: string;
  text?: string;
}
export const attachmentLimits = { files: 8, image: 5e6, pdf: 10e6, media: 15e6, text: 400000, texts: 400000 };
// The longest message, in characters.
export const messageLimit = 400000;

type AttachmentProblem = 'tooMany' | 'secret' | 'imageSize' | 'pdfSize' | 'mediaSize' | 'textSize' | 'textsSize';
const privateName = /^\.env(?:\.|$)|\.(pem|key|p12|pfx|db|sqlite)$|^credentials(?:\.|$)/i;

export function attachmentKind({ name, type }: { name: string; type: string }): Attachment['kind'] {
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  return /^image\/(png|jpeg|gif|webp)$/.test(type) || /\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image' : 'text';
}
const total = (list: Attachment[], text: boolean) =>
  list.filter(item => (item.kind === 'text') === text).reduce((sum, item) => sum + (text ? (item.text?.length ?? 0) : item.size), 0);
export function attachmentProblem(file: { name: string; type: string; size: number }, have: Attachment[]): AttachmentProblem | null {
  const kind = attachmentKind(file);
  const { files, image, pdf, media, text, texts } = attachmentLimits;
  if (have.length >= files) return 'tooMany';
  if (privateName.test(file.name)) return 'secret';
  if (kind === 'text') return file.size > text ? 'textSize' : total(have, true) + file.size > texts ? 'textsSize' : null;
  if (file.size > (kind === 'pdf' ? pdf : image)) return kind === 'pdf' ? 'pdfSize' : 'imageSize';
  return total(have, false) + file.size > media ? 'mediaSize' : null;
}
// The text of a file, or null when it is not text in UTF-8.
export function readText(bytes: ArrayBuffer): string | null {
  if (new Uint8Array(bytes).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
