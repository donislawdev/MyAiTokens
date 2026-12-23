// Signatures of programs, the way Windows reads them.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import pin from './codesign.json' with { type: 'json' };

const execute = promisify(execFile), windows = process.env.SystemRoot || 'C:\\Windows';
export async function powershell(command: string, values: Record<string, string> = {}): Promise<string> {
  // PowerShell 7 leaves the list of its own modules here, and the PowerShell of Windows cannot load those.
  const { PSModulePath: _, ...env } = process.env;
  const { stdout } = await execute(path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${command}`], { env: { ...env, ...values }, windowsHide: true });
  return stdout.trim();
}
const digest = '-join ([Security.Cryptography.SHA256]::Create().ComputeHash($c.RawData) | ForEach-Object { $_.ToString("x2") })';

export interface Signature { status: string; certificate: string; timestamped: boolean }
export const signatureOf = async (file: string): Promise<Signature> => JSON.parse(await powershell(
  `$s = Get-AuthenticodeSignature -LiteralPath $env:FILE; $c = $s.SignerCertificate; @{ status = "$($s.Status)"; certificate = $(if ($c) { ${digest} } else { "" }); timestamped = [bool]$s.TimeStamperCertificate } | ConvertTo-Json -Compress`, { FILE: file }));
export function signatureProblems(name: string, { status, certificate, timestamped }: Signature, wanted = pin.certificate): string[] {
  if (status !== 'Valid') return [`${name}: Windows says "${status}" about its signature.`];
  return [
    ...(certificate === wanted ? [] : [`${name} is signed with another certificate, ${certificate}. packaging/codesign.json has ${wanted}.`]),
    // Without a timestamp, the signature ends with the certificate, after about a year.
    ...(timestamped ? [] : [`${name} has no timestamp.`])
  ];
}
export const packageProblems = async (names: Record<string, string>) => (await Promise.all(Object.entries(names).map(async ([name, file]) => signatureProblems(name, await signatureOf(file))))).flat();

export interface Certificate { thumbprint: string; certificate: string; ends: string }
// signtool finds a certificate by its SHA-1, and this project knows it by its SHA-256.
export async function findCertificate(): Promise<Certificate | undefined> {
  const found = await powershell(`ConvertTo-Json -Compress -InputObject @(Get-ChildItem Cert:\\CurrentUser\\My, Cert:\\LocalMachine\\My | Where-Object { $_.HasPrivateKey } | ForEach-Object { $c = $_; @{ thumbprint = $c.Thumbprint; certificate = ${digest}; ends = $c.NotAfter.ToUniversalTime().ToString("o") } })`);
  return (JSON.parse(found || '[]') as Certificate[]).find(({ certificate }) => certificate === pin.certificate);
}
export function daysLeft(ends: string, now = Date.now()): number { return Math.floor((Date.parse(ends) - now) / 86400000); }

export function findSigntool(kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'): string | undefined {
  const versions = existsSync(kits) ? readdirSync(kits).filter(name => /^\d+(\.\d+)+$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) : [];
  return versions.map(version => path.join(kits, version, 'x64', 'signtool.exe')).findLast(existsSync);
}
export const sign = (signtool: string, thumbprint: string, name: string, file: string) =>
  execute(signtool, ['sign', '/sha1', thumbprint, '/fd', 'sha256', '/tr', pin.timestamp, '/td', 'sha256', '/d', name, file]);
