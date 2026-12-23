// What is in the packages, in the format that scanners for vulnerabilities read (SPDX 2.3). It is short, because there are two things: the app,
// and Node.js as nodejs.org publishes it.
import manifest from '../package.json' with { type: 'json' };
import runtime from './runtime.json' with { type: 'json' };

const archive = `https://nodejs.org/dist/v${runtime.version}/node-v${runtime.version}-win-x64.zip`;
const sha256 = (checksumValue: string) => ({ algorithm: 'SHA256', checksumValue });
export function describeContents(digests: Record<string, string>, created = new Date()) {
  const page = `${manifest.homepage}/releases/tag/v${manifest.version}`;
  const app = {
    SPDXID: 'SPDXRef-app', name: 'My AI Tokens', versionInfo: manifest.version, downloadLocation: page, filesAnalyzed: false, licenseConcluded: manifest.license, licenseDeclared: manifest.license, copyrightText: 'NOASSERTION',
    comment: `The same files are in every package: ${Object.keys(digests).join(', ')}.`
  };
  const node = {
    SPDXID: 'SPDXRef-node', name: 'Node.js', versionInfo: runtime.version, downloadLocation: archive, filesAnalyzed: false, checksums: [sha256(runtime.sha256)], licenseConcluded: 'NOASSERTION', licenseDeclared: 'MIT', copyrightText: 'NOASSERTION',
    comment: 'node.exe and LICENSE of this archive, unchanged. LICENSE also has the terms of the libraries that are a part of Node.js.',
    externalRefs: [
      { referenceCategory: 'SECURITY', referenceType: 'cpe23Type', referenceLocator: `cpe:2.3:a:nodejs:node.js:${runtime.version}:*:*:*:*:*:*:*` },
      { referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: `pkg:github/nodejs/node@v${runtime.version}` }
    ]
  };
  const packages = Object.entries(digests).map(([name, digest], index) => ({ SPDXID: `SPDXRef-package-${index + 1}`, name, versionInfo: manifest.version, downloadLocation: `${manifest.homepage}/releases/download/v${manifest.version}/${name}`, filesAnalyzed: false, checksums: [sha256(digest)], licenseConcluded: 'NOASSERTION', licenseDeclared: 'NOASSERTION', copyrightText: 'NOASSERTION' }));
  return {
    spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0', SPDXID: 'SPDXRef-DOCUMENT', name: `My AI Tokens ${manifest.version}`, documentNamespace: `${page}/${Object.values(digests).join('-')}`,
    creationInfo: { created: created.toISOString().replace(/\.\d+Z$/, 'Z'), creators: ['Tool: packaging/contents.ts'] },
    packages: [...packages, app, node],
    relationships: packages.flatMap(({ SPDXID }) => [
      { spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: SPDXID },
      ...[app, node].map(part => ({ spdxElementId: SPDXID, relationshipType: 'CONTAINS', relatedSpdxElement: part.SPDXID }))
    ])
  };
}
