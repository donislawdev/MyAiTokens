// Links that a model wrote. After reading a web page or a file with hidden instructions, a model can be talked into writing a link that
// carries text of this conversation to a stranger, in its address. So the page says what looks wrong before it opens one.
import type { ContentBlock, StoredMessage } from '../../src/types.ts';
import { sourcesOf } from './turns.ts';

type LinkRisk = 'unreadable' | 'secret' | 'password' | 'ip' | 'alphabet' | 'data' | 'unknown';

export const hostOf = (address: string) => {
  try {
    return new URL(address).host;
  } catch {
    return '';
  }
};
const secret =
  /sk-ant-[A-Za-z0-9_-]{10,}|\b(sk|xai)-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|glpat-|\b(AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}|-----BEGIN/;
const readable = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const writtenLinks = (block: ContentBlock) =>
  block.type === 'text' ? Array.from(block.text.matchAll(/https?:\/\/[^\s)\]>"']+/g), ([url]) => url) : [];

// The sites this conversation got from a web search or from the user's own words. `searched`: whether there was a search at all.
export function knownHosts(messages: StoredMessage[]): { hosts: Set<string>; searched: boolean } {
  const hosts = new Set<string>();
  let searched = false;
  for (const { role, content } of messages) {
    const found = sourcesOf(content).map(({ url }) => url);
    if (found.length) searched = true;
    if (role === 'user') found.push(...content.flatMap(writtenLinks));
    for (const url of found) hosts.add(hostOf(url));
  }
  return { hosts, searched };
}
export function linkRisks(address: string, { hosts, searched }: ReturnType<typeof knownHosts>): LinkRisk[] {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return ['unreadable'];
  }
  const data = readable(url.search + url.hash).replace(/^[?#]/, '');
  const risks: LinkRisk[] = [];
  if (secret.test(address) || secret.test(data)) risks.push('secret');
  if (url.username || url.password) risks.push('password');
  if (/^\[|^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname)) risks.push('ip');
  if (url.hostname.split('.').some(part => part.startsWith('xn--'))) risks.push('alphabet');
  if (data.length > 120 || [...url.searchParams.values()].some(value => value.length >= 40 && /^[A-Za-z0-9+/=_%.-]+$/.test(value))) {
    risks.push('data');
  }
  if (searched && !hosts.has(url.host)) risks.push('unknown');
  return risks;
}
