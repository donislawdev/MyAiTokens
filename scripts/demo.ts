// Starts a demo of its own for a check, on a free port, and stops it afterwards.
import { fork } from 'node:child_process';
import path from 'node:path';

interface Demo {
  address: string;
  project: string;
  stop: () => Promise<void>;
}
// `first`: the way the app is when somebody starts it for the first time.
export function startDemo({ first = false } = {}): Promise<Demo> {
  const child = fork(path.join(import.meta.dirname, 'demo-server.ts'), first ? ['--new'] : [], {
    env: { ...process.env, PORT: '0' },
    execArgv: ['--disable-warning=ExperimentalWarning'],
    silent: true
  });
  const ended = new Promise<void>(resolve => {
    child.once('exit', () => resolve());
  });
  let said = '';
  child.stderr?.on('data', data => {
    said += data;
  });
  // The demo ends when the connection to it is gone, and deletes its folder.
  const stop = async () => {
    if (child.connected) child.disconnect();
    await ended;
  };
  return new Promise((resolve, reject) => {
    child.once('message', message => {
      resolve({ ...(message as { address: string; project: string }), stop });
    });
    void ended.then(() => {
      reject(new Error(`The demo did not start. ${said}`));
    });
  });
}
