// A command as one line of text, the way people know it from a terminal, and back.
//
// The rules are the ones that Windows programs follow, because they leave the backslashes of a path alone: a part with spaces stands in double
// quotes, and \" is a quote itself. A part may also stand in single quotes. A line that ends with \, ` or ^ goes on in the next one.
class Reader {
  readonly words: string[] = [];
  // The quote that is open now.
  quote = '';
  private word: string | null = null;
  read(part: string, slashes: string) {
    if (this.quote === "'") this.inSingle(part);
    else if (part.endsWith('"')) this.atQuote(slashes.length);
    else if (this.quote) this.add(part);
    else if (part === "'" && this.word === null) this.open(part);
    else if (/\s$/.test(part)) this.end();
    else this.add(part);
  }
  end() {
    if (this.word !== null) this.words.push(this.word);
    this.word = null;
  }
  private add(part: string) {
    this.word = (this.word ?? '') + part;
  }
  // Even without anything inside, it makes a word.
  private open(quote: string) {
    this.quote = quote;
    this.add('');
  }
  private inSingle(part: string) {
    if (part === "'") this.quote = '';
    else this.add(part);
  }
  // Two backslashes in front of a quote are one, and one that is left over belongs to the quote.
  private atQuote(slashes: number) {
    this.add('\\'.repeat(slashes >> 1));
    if (slashes % 2) this.add('"');
    else this.open(this.quote ? '' : '"');
  }
}
// Null when a quote never ends: what comes after it cannot be told apart.
export function readCommandLine(text: string): string[] | null {
  const reader = new Reader();
  for (const [part, slashes = ''] of text.matchAll(/(\\+)(?:"|\r?\n)?|"|[`^]\r?\n|[^]/g)) reader.read(part, slashes);
  reader.end();
  return reader.quote ? null : reader.words;
}
const plain = /^[^\s"'`^]+$/;
// Backslashes are doubled only in front of a quote, also the one that closes the word.
function beforeQuote(part: string): string {
  let end = part.length;
  while (part[end - 1] === '\\') end--;
  return part + part.slice(end);
}
const quoted = (word: string) => {
  const inside = word
    .split('"')
    .map(beforeQuote)
    .join(String.raw`\"`);
  return `"${inside}"`;
};
export const writeCommandLine = (words: string[]): string => words.map(word => (plain.test(word) ? word : quoted(word))).join(' ');
