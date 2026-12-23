// The package for macOS: an app to drag into the folder Applications. Its signature and the approval of Apple come later, from
// packaging/sign-macos.sh, and until then macOS starts it only on the computer that has built it.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fill, fresh, pack, packageFile, run, version } from './files.ts';

export const bundle = 'My AI Tokens.app';
export const program = 'Contents/MacOS/MyAiTokens';
export async function makeMacos() {
  const app = fresh(bundle);
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  await fill(resources, 'darwin-arm64.tar.gz');
  cpSync(path.join(import.meta.dirname, 'app.icns'), path.join(resources, 'app.icns'));
  const about = readFileSync(path.join(import.meta.dirname, 'Info.plist'), 'utf8').replaceAll('$(VERSION)', version);
  const oldest = /<key>LSMinimumSystemVersion<\/key><string>([\d.]+)</.exec(about)![1];
  writeFileSync(path.join(contents, 'Info.plist'), about);
  await run('xcrun', [
    'swiftc',
    '-O',
    '-swift-version',
    '5',
    '-target',
    `arm64-apple-macos${oldest}`,
    '-o',
    path.join(app, program),
    path.join(import.meta.dirname, 'launcher-macos.swift')
  ]);
  await pack(app, packageFile('macos-arm64.tar.gz'));
}
