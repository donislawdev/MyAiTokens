// What an MCP server answered to a call, as text and pictures for the model.
import { isCutOff, mediaLimits, sniffMedia } from '../media.ts';
import { asObject, asObjects, asText, counted, isText, type JsonObject } from '../values.ts';

export interface ServerAnswer {
  text: string;
  images: { type: string; bytes: Uint8Array }[];
  failed: boolean;
}
type Image = ServerAnswer['images'][number];

const mostImages = 5;
const kilobytes = (base64: string) => `${Math.ceil((base64.length * 0.75) / 1000).toLocaleString('en-US')} kB`;
// Only what really is a picture, whatever the server calls it.
function imageOf(base64: string): Image | null {
  if (base64.length * 0.75 > mediaLimits.image) return null;
  const bytes = Buffer.from(base64, 'base64');
  const type = sniffMedia(bytes);
  return type?.startsWith('image/') && !isCutOff(bytes, type) ? { type, bytes } : null;
}
// A part becomes text, a picture, or a line that says what was left out.
function partOf(part: JsonObject): string | Image {
  const data = asText(part.data);
  switch (part.type) {
    case 'text':
      return asText(part.text);
    case 'image':
      return imageOf(data) ?? `[A picture of ${kilobytes(data)} was left out: it is too large, damaged, or of an unknown kind.]`;
    case 'audio':
      return `[Sound of ${kilobytes(data)} was left out: this app cannot pass it on.]`;
    case 'resource_link':
      return `[Link: ${asText(part.name)} ${asText(part.uri)}]`;
    case 'resource': {
      const { uri, text, blob } = asObject(part.resource);
      if (isText(text)) return `[${asText(uri)}]\n${text}`;
      return imageOf(asText(blob)) ?? `[${asText(uri)}: ${kilobytes(asText(blob))} that are not text were left out.]`;
    }
    default:
      return `[A part of an unknown kind was left out: ${asText(part.type).slice(0, 50) || 'without a name'}.]`;
  }
}
export function readAnswer(result: JsonObject): ServerAnswer {
  const parts = asObjects(result.content).map(partOf);
  const images = parts.flatMap(part => (isText(part) ? [] : [part]));
  const texts = parts.filter(isText);
  // Meant for programs. Most servers write the same into a text as well.
  if (!texts.some(text => text.trim()) && result.structuredContent !== undefined)
    texts.push(JSON.stringify(result.structuredContent, null, 1));
  if (images.length > mostImages) texts.push(`[${counted(images.length - mostImages, 'more picture')} left out.]`);
  const text = texts.join('\n').trim();
  return {
    text: text || (images.length ? '' : '(The server returned nothing.)'),
    images: images.slice(0, mostImages),
    failed: result.isError === true
  };
}
