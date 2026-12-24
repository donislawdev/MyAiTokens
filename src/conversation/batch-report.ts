// The report of a batch review: what is read from the answers, how it is written into the conversation, and how the model reads it again.
import { money } from '../costs/budget.ts';
import type { Store } from '../data/store.ts';
import type { BatchAnswer } from '../providers/contract.ts';
import type { Batch, BatchEntry } from '../types.ts';
import { asText, counted, isInteger, isText } from '../values.ts';
import { readOutcome } from './outcome.ts';

// How the lower price is called on the screen: "half price", "80% of the normal price".
export const rateText = (rate: number) => (rate === 0.5 ? 'half price' : `${Math.round(rate * 100)}% of the normal price`);
// The conversation only gets a digest of the results when there are more than `digestFiles` of them. Every review is kept in full and read on
// demand with read_batch_report.
const limits = { digestFiles: 30, digestChars: 60000, digestLines: 150 };
const severities = ['critical', 'high', 'medium', 'low', 'none'];
const severityRank = (severity: string) => {
  const index = severities.indexOf(severity);
  return index < 0 ? 2.5 : index;
}; // Unrated reviews sort after medium.
// The first line of every review: SEVERITY: critical|high|medium|low|none, then a short summary.
export function parseSeverity(text: string): { severity: string; summary: string } {
  const start = String(text).slice(0, 600);
  const found = /^[^\w\r\n\u2028\u2029]*SEVERITY\W*(critical|high|medium|low|none)\b/im.exec(start);
  if (!found) return { severity: 'unrated', summary: '' };
  const rest = start.slice(found.index + found[0].length).replace(/^[\s:\u2014\u2013-]+/, '');
  return {
    severity: found[1].toLowerCase(),
    summary: rest
      .split(/[\r\n\u2028\u2029]/, 1)[0]
      .trim()
      .slice(0, 300)
  };
}

// A part of a report: a title and its lines, or nothing when there are none. What does not fit is counted, and `where` says where it is.
function listed(title: string, lines: string[], most: number, where = ''): string[] {
  if (!lines.length) return [];
  const rest = lines.length - most;
  return [title, '', ...lines.slice(0, most), ...(rest > 0 ? [`- \u2026 and ${rest} more${where}`] : []), ''];
}

// A report for a large project: the most serious reviews in full (within a size limit), the rest as one line each, and a count of files
// without findings. This is what keeps hundreds of reviews readable in one conversation.
function digestReport(entries: BatchEntry[], batchId: string): string[] {
  const counts: Record<string, number> = {};
  for (const entry of entries) counts[entry.severity] = (counts[entry.severity] || 0) + 1;
  const ranked = entries
    .filter(entry => entry.ok && entry.severity !== 'none')
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.path.localeCompare(b.path));
  const full: BatchEntry[] = [];
  const brief: BatchEntry[] = [];
  let chars = 0;
  for (const entry of ranked) {
    if (severityRank(entry.severity) <= 2.5 && chars + entry.text.length <= limits.digestChars) {
      full.push(entry);
      chars += entry.text.length;
    } else brief.push(entry);
  }
  const out = [
    `Findings: ${[...severities, 'unrated', 'failed']
      .filter(name => counts[name])
      .map(name => `${counts[name]} ${name}`)
      .join(', ')}.`,
    '',
    `The full review of every file is saved. Ask for more with read_batch_report (batch ${batchId}): by path, by lowest severity, or page by page.`,
    ''
  ];
  if (full.length) out.push('## Most serious findings', '', ...full.flatMap(entry => [`### ${entry.path}`, '', entry.text, '']));
  const found = brief.map(entry => `- ${entry.path} - ${entry.severity}: ${entry.summary || 'see the full review'}`);
  const failed = entries.filter(entry => !entry.ok).map(entry => `- ${entry.path}: ${entry.summary}`);
  return [
    ...out,
    ...listed('## Other findings, one line each', found, limits.digestLines, ' (read_batch_report)'),
    '## No findings',
    '',
    `${counted(counts.none || 0, 'file')}.`,
    '',
    ...listed('## No result', failed, 20)
  ];
}

// Reviews from a saved batch report for the read_batch_report tool: filtered by path text and lowest severity, one page at a time.
export function readBatchReport(
  entries: BatchEntry[],
  { path = '', severity, offset = 0, limit = 20000 }: { path?: unknown; severity?: unknown; offset?: unknown; limit?: number } = {}
): string {
  const needle = asText(path).toLowerCase();
  const lowest = isText(severity) && severities.includes(severity) ? severities.indexOf(severity) : severities.length;
  const chosen = entries
    .filter(entry => entry.path.toLowerCase().includes(needle) && severityRank(entry.severity) <= lowest + 0.5)
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.path.localeCompare(b.path));
  if (!chosen.length) return `No reviews match (${entries.length} reviews in this batch).`;
  const start = isInteger(offset) && offset > 0 ? offset : 0;
  const parts: string[] = [];
  let size = 0;
  let next = start;
  for (; next < chosen.length; next++) {
    const entry = chosen[next];
    const part = `## ${entry.path} - ${entry.severity}\n\n${entry.text}\n`;
    if (parts.length && size + part.length > limit) break;
    parts.push(part);
    size += part.length;
  }
  if (!parts.length) return `No reviews at offset ${start}: ${chosen.length} reviews match.`;
  const text = parts.join('\n');
  return next < chosen.length ? `${text}\n[${chosen.length - next} more reviews match. Call again with offset ${next}.]` : text;
}

// The report as an answer in the conversation, behind a message that says what was asked.
export function addReport(
  store: Store,
  batch: Batch,
  entries: BatchEntry[],
  note: string,
  { rate, cost }: { rate: number; cost: number | null }
) {
  const files = counted(batch.files.length, 'file');
  const body =
    entries.length > limits.digestFiles
      ? digestReport(entries, batch.id)
      : entries.flatMap(entry => [`## ${entry.path}`, '', entry.text, '']);
  const paid = cost === null ? '' : `, about ${money(cost)} in total`;
  const report = [`# Batch review \u00b7 ${files}`, '', `Reviewed as a batch, at ${rateText(rate)}${paid}. ${note}.`, '', ...body].join(
    '\n'
  );
  store.messages.add(batch.session_id, 'user', [
    { type: 'text', text: `Batch review of ${files} (${rateText(rate)}): ${batch.instruction}` }
  ]);
  store.messages.add(batch.session_id, 'assistant', [{ type: 'text', text: report }]);
  if (store.conversations.get(batch.session_id)?.title === 'Untitled conversation')
    store.conversations.rename(batch.session_id, `Batch review \u00b7 ${files}`);
}

// The review of one file, or why there is none. `missing` is the reason for a file that the provider says nothing about.
export function reviewOf(answer: BatchAnswer | undefined, assistant: string, missing = 'no result'): Omit<BatchEntry, 'path'> {
  const outcome = answer && 'result' in answer ? readOutcome(answer.result, assistant) : null;
  // A model can use up its room with thinking alone. That is no review.
  if (outcome && outcome.state !== 'discarded' && (outcome.text || !outcome.problem)) {
    const { text, problem } = outcome;
    return {
      ok: true,
      ...parseSeverity(text),
      text: [text || '(The model returned no text.)', ...(problem ? [`_${problem}_`] : [])].join('\n\n')
    };
  }
  const why = outcome?.problem || (answer && 'failure' in answer && answer.failure) || missing;
  return {
    ok: false,
    severity: 'failed',
    summary: `No review: ${why}`.slice(0, 300),
    text: `No review: ${why.replace(/\.$/, '')}.`
  };
}
