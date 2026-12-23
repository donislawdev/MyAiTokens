// What is in the packages, in the format that scanners for vulnerabilities read (SPDX 2.3). It is short, because there are two things: the app,
// and Node.js as nodejs.org publishes it for each system.
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { nodeAddress, type Build } from './files.ts';
import runtime from './runtime.json' with { type: 'json' };

const sha256 = (checksumValue: string) => ({ algorithm: 'SHA256', checksumValue });
const unknown = { licenseConcluded: 'NOASSERTION', copyrightText: 'NOASSERTION', filesAnalyzed: false };
// The author, and in the words that the programs for Windows and macOS have in their properties.
const ours = {
  supplier: `Organization: ${manifest.author.name}`,
  copyrightText: 'Copyright (C) 2026 DonislawDev. Licensed under the GNU General Public License version 3.'
};
// Which Node.js is in a package, by the name of the package.
const buildIn = (name: string): Build =>
  /windows/.test(name) ? 'win-x64.zip' : /macos/.test(name) ? 'darwin-arm64.tar.gz' : 'linux-x64.tar.gz';
const nodeId = (build: Build) => `SPDXRef-node-${build.split('.')[0]}`;

export function describeContents(digests: Record<string, string>, created = new Date()) {
  const page = `${manifest.homepage}/releases/tag/v${manifest.version}`;
  const names = Object.keys(digests);
  const builds = [...new Set(names.map(buildIn))];
  const app = {
    ...unknown,
    SPDXID: 'SPDXRef-app',
    name: 'My AI Tokens',
    versionInfo: manifest.version,
    downloadLocation: page,
    licenseConcluded: manifest.license,
    licenseDeclared: manifest.license,
    ...ours,
    summary: manifest.description,
    homepage: manifest.homepage,
    comment: 'The same files are in every package.'
  };
  const nodes = builds.map(build => ({
    ...unknown,
    SPDXID: nodeId(build),
    name: 'Node.js',
    versionInfo: runtime.version,
    downloadLocation: nodeAddress(build),
    checksums: [sha256(runtime.sha256[build])],
    licenseDeclared: 'MIT',
    comment: `The program and LICENSE of ${path.basename(nodeAddress(build))}, unchanged. LICENSE also has the terms of the libraries that are a part of Node.js.`,
    externalRefs: [
      {
        referenceCategory: 'SECURITY',
        referenceType: 'cpe23Type',
        referenceLocator: `cpe:2.3:a:nodejs:node.js:${runtime.version}:*:*:*:*:*:*:*`
      },
      { referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: `pkg:github/nodejs/node@v${runtime.version}` }
    ]
  }));
  const packages = names.map((name, index) => ({
    ...unknown,
    SPDXID: `SPDXRef-package-${index + 1}`,
    name,
    versionInfo: manifest.version,
    downloadLocation: `${manifest.homepage}/releases/download/v${manifest.version}/${name}`,
    checksums: [sha256(digests[name])],
    licenseDeclared: 'NOASSERTION',
    ...ours
  }));
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: `My AI Tokens ${manifest.version}`,
    documentNamespace: `${page}/${Object.values(digests).join('-')}`,
    creationInfo: {
      created: created.toISOString().replace(/\.\d+Z$/, 'Z'),
      creators: [`Organization: ${manifest.author.name}`, 'Tool: packaging/contents.ts']
    },
    packages: [...packages, app, ...nodes],
    relationships: packages.flatMap(({ SPDXID, name }) => [
      { spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: SPDXID },
      ...[app.SPDXID, nodeId(buildIn(name))].map(part => ({
        spdxElementId: SPDXID,
        relationshipType: 'CONTAINS',
        relatedSpdxElement: part
      }))
    ])
  };
}
