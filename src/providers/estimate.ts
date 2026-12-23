// About how many tokens a request has, for providers that cannot count them before it is sent. It rather says too many than too few,
// because money is set aside by it.
import { pdfPages } from '../media.ts';
import { isObject, isText } from '../values.ts';

// English has about 3.5 to 4 bytes per token, code about 3. In other alphabets a character is 2 to 4 bytes long and rarely more than one token.
const bytesPerToken = 3;
// Encrypted reasoning is much longer than the tokens in it.
const encryptedBytesPerToken = 6;
const encrypted = new Set(['encrypted_content', 'signature']);
// Images and pages are billed by what is seen, not by the size of the file. The most any of these providers bills is lower than this.
const tokensPerImage = 2000;
const tokensPerPage = 700;
const mediaTokens = (type: string, data: string) =>
  type === 'application/pdf' ? pdfPages(Buffer.from(data, 'base64')) * tokensPerPage : tokensPerImage;

export function estimateTokens(body: unknown): number {
  let extra = 0;
  const text = JSON.stringify(body, (key, value: unknown) => {
    if (isObject(value) && isText(value.data) && isText(value.mime_type)) {
      extra += mediaTokens(value.mime_type, value.data);
      return {};
    }
    if (!isText(value)) return value;
    const [, type, data] = /^data:([\w/+.-]+);base64,([^]*)$/.exec(value) ?? [];
    if (type) {
      extra += mediaTokens(type, data);
      return '';
    }
    if (encrypted.has(key)) {
      extra += value.length / encryptedBytesPerToken;
      return '';
    }
    return value;
  });
  return Math.ceil(Buffer.byteLength(text) / bytesPerToken + extra);
}
