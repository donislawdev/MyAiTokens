// Decides about a change from the report that Semgrep wrote. The exit code of Semgrep is no help: it is 0 for rules that do not exist, and its
// filter for the severity does not know HIGH and CRITICAL, which newer rules use.
//   node .github/scripts/semgrep-gate.ts plant <folder>          writes a file that has to be stopped
//   node .github/scripts/semgrep-gate.ts has-to-stop <report>    fails when the report of that file stops nothing
//   node .github/scripts/semgrep-gate.ts decide <report>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

interface Finding {
  check_id?: string;
  path?: string;
  start?: { line?: number };
  extra?: { severity?: string; message?: string };
}
export interface Report {
  results?: Finding[];
  errors?: { level?: string; type?: string; message?: string }[];
  paths?: { scanned?: string[] };
}

// Mostly rules that met something they cannot follow to the end. Every other word stops a change, also one that Semgrep invents later.
const passing = new Set(['INFO', 'WARNING', 'LOW', 'MEDIUM', 'EXPERIMENT', 'INVENTORY']);
const line = (text = '') => text.replace(/\s+/g, ' ').trim().slice(0, 300);

export function decide(report: Report): { stops: string[]; notes: string[] } {
  const { results, errors = [], paths } = report;
  if (!Array.isArray(results) || !paths?.scanned?.length) throw new Error('This is not a report of Semgrep, or it has read no file.');
  const describe = ({ check_id: rule, path: file, start, extra }: Finding) =>
    `${file}:${start?.line} [${extra?.severity ?? 'none'}] ${rule}: ${line(extra?.message)}`;
  const isPassing = ({ extra }: Finding) => passing.has((extra?.severity ?? '').toUpperCase());
  // A rule that could not run is not the same as a rule that found nothing.
  const broken = errors
    .filter(error => error.level?.toLowerCase() === 'error')
    .map(error => `a rule could not run: ${error.type}: ${line(error.message)}`);
  return {
    stops: [...broken, ...results.filter(finding => !isPassing(finding)).map(describe)],
    notes: results.filter(isPassing).map(describe)
  };
}

if (import.meta.main) {
  const [step, place = ''] = process.argv.slice(2);
  if (step === 'plant') {
    mkdirSync(place, { recursive: true });
    writeFileSync(path.join(place, 'bad.py'), 'import subprocess\n\n\ndef run(command):\n    subprocess.call(command, shell=True)\n');
  } else if (step === 'decide' || step === 'has-to-stop') {
    const report: Report = JSON.parse(readFileSync(place, 'utf8'));
    const { stops, notes } = decide(report);
    for (const note of notes) console.log(`does not stop the change: ${note}`);
    for (const stop of stops) console.log(`STOPS the change: ${stop}`);
    console.log(`${report.paths!.scanned!.length} files read, ${stops.length} findings that stop the change, ${notes.length} that do not.`);
    if (step === 'decide' && stops.length) console.log('Change the code. If a finding is wrong, add a "nosemgrep" comment that says why.');
    if (step === 'has-to-stop' && !stops.length) console.log('The bad file was not stopped, so this scan cannot be trusted.');
    process.exitCode = stops.length > 0 === (step === 'decide') ? 1 : 0;
  } else {
    console.error('Say "plant", "has-to-stop" or "decide", and a place.');
    process.exitCode = 2;
  }
}
