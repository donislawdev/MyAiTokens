// Runs before the app. An old Node.js cannot read the code of the app and would only say "bad option" or "unknown file extension",
// so this file is written for any version. It takes a version as an argument, for the test.
var needed = require('../package.json').engines.node.replace('>=', '');
var here = process.argv[2] || process.versions.node;
var parts = function (version) {
  return version.split('.').map(Number);
};
var a = parts(here);
var b = parts(needed);
if ((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0) {
  console.error(
    '\nThis app needs Node.js ' +
      needed +
      ' or newer. This computer has ' +
      here +
      '.\nGet the newest version from https://nodejs.org and start the app again.\n'
  );
  process.exit(1);
}
