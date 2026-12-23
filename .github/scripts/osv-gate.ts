// Decides from the reports of OSV-Scanner. A change is stopped only for what it brings in itself: a new advisory about something that is on main
// already would otherwise stop every change until somebody fixes something else. The weekly run stops for everything.
//   node .github/scripts/osv-gate.ts plant <folder>                       writes a lock file that has to be stopped
//   node .github/scripts/osv-gate.ts has-to-stop <report>                 fails when the report of that file stops nothing
//   node .github/scripts/osv-gate.ts decide <report> [report of main]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

interface Advisory {
  id: string;
  aliases?: string[];
  summary?: string;
}
interface Listed {
  package: { name: string; version: string; ecosystem: string };
  vulnerabilities?: Advisory[];
}
export interface Report {
  results?: { source: { path: string }; packages?: Listed[] }[] | null;
}
interface Finding {
  names: string[];
  of: string;
  text: string;
}

// Every file here that names packages of others. A clean scan and a scan that did not find the files look the same.
export const lockFiles = ['package-lock.json', 'scripts/lint/requirements.txt'];
export function unread(report: Report): string[] {
  const read = (report.results ?? []).filter(({ packages }) => packages?.length).map(({ source }) => source.path.replaceAll('\\', '/'));
  return lockFiles.filter(file => !read.some(name => name === file || name.endsWith(`/${file}`)));
}
function findings(report: Report): Finding[] {
  if (!Array.isArray(report.results)) throw new Error('This is not a report of OSV-Scanner.');
  return report.results.flatMap(({ source, packages = [] }) =>
    packages.flatMap(({ package: { name, version, ecosystem }, vulnerabilities = [] }) =>
      vulnerabilities.map(({ id, aliases = [], summary = 'no summary' }) => ({
        names: [id, ...aliases],
        of: `${ecosystem} ${name}`,
        text: `${ecosystem} ${name} ${version} in ${source.path}: ${id}: ${summary.replace(/\s+/g, ' ').trim().slice(0, 200)}`
      }))
    )
  );
}
// The same vulnerability can have another name on each side, for example the one of GitHub and a CVE. A newer version that still has it
// brings nothing.
export function decide(report: Report, main?: Report): { stops: string[]; notes: string[] } {
  const before = main ? findings(main) : [];
  const isOld = ({ of, names }: Finding) => before.some(other => other.of === of && other.names.some(name => names.includes(name)));
  const now = findings(report);
  const text = (list: Finding[]) => list.map(finding => finding.text);
  return { stops: text(now.filter(finding => !isOld(finding))), notes: text(now.filter(isOld)) };
}

// minimist 0.0.8 lets its input change every object of a program (CVE-2020-7598), which is known since 2020.
const planted = {
  name: 'planted',
  version: '1.0.0',
  lockfileVersion: 3,
  packages: {
    '': { name: 'planted', version: '1.0.0', dependencies: { minimist: '0.0.8' } },
    'node_modules/minimist': { version: '0.0.8', resolved: 'https://registry.npmjs.org/minimist/-/minimist-0.0.8.tgz' }
  }
};
if (import.meta.main) {
  const [step, place = '', other] = process.argv.slice(2);
  const read = (file: string): Report => JSON.parse(readFileSync(file, 'utf8'));
  if (step === 'plant') {
    mkdirSync(place, { recursive: true });
    writeFileSync(path.join(place, 'package-lock.json'), JSON.stringify(planted, null, 2));
  } else if (step === 'has-to-stop') {
    const { stops } = decide(read(place));
    if (!stops.some(text => text.includes('minimist'))) {
      console.log('The planted package was not stopped, so this scan cannot be trusted.');
      process.exitCode = 1;
    }
  } else if (step === 'decide') {
    const report = read(place);
    const { stops, notes } = decide(report, other ? read(other) : undefined);
    const missing = unread(report);
    for (const file of missing) console.log(`STOPS: nothing was read from ${file}, so nothing is known about its packages.`);
    for (const note of notes) console.log(`on main already, and the weekly run stops for it: ${note}`);
    for (const stop of stops) console.log(`STOPS: ${stop}`);
    console.log(
      `${(report.results ?? []).flatMap(({ packages }) => packages ?? []).length} packages read, ${stops.length} vulnerabilities that stop, ${notes.length} that do not.`
    );
    process.exitCode = stops.length || missing.length ? 1 : 0;
  } else {
    console.error('Say "plant", "has-to-stop" or "decide", and a place.');
    process.exitCode = 2;
  }
}
