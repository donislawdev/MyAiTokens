// Makes what people download, for the system it runs on:
//   npm run package        into dist/
// Windows: a ZIP and an installer. macOS: an app. Linux: a folder to extract. Nothing is signed here, that is packaging/sign.ts.
import { errorMessage } from '../src/values.ts';
import { packageFile, type Kind } from './files.ts';
import { makeLinux } from './linux.ts';
import { makeMacos } from './macos.ts';
import { makeWindows } from './windows.ts';

const systems: Record<string, { make: () => Promise<void>; kinds: Kind[] }> = {
  'win32-x64': { make: makeWindows, kinds: ['windows-x64.zip', 'windows-x64.msi'] },
  'darwin-arm64': { make: makeMacos, kinds: ['macos-arm64.tar.gz'] },
  'linux-x64': { make: makeLinux, kinds: ['linux-x64.tar.gz'] }
};
try {
  const system = systems[`${process.platform}-${process.arch}`];
  if (!system) {
    throw new Error(
      `There is no package for this kind of computer (${process.platform}, ${process.arch}). The app still runs from its source, with npm start.`
    );
  }
  await system.make();
  console.log(`\n${system.kinds.map(packageFile).join('\n')}`);
} catch (error) {
  console.error(`\n${errorMessage(error)}\n`);
  process.exitCode = 1;
}
