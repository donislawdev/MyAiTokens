// Images, PDFs, and text files attached to messages.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { forkConversation } from '../src/conversation/copy.ts';
import * as contextModule from '../src/conversation/context.ts';
import { isCutOff, pdfPages, sniffMedia } from '../src/media.ts';
import { rootPath } from '../src/project/paths.ts';
import { Workspace } from '../src/project/workspace.ts';
import { appFixture, collectEvents, loosely, textResponse, turn, usage } from './support/app.ts';
import { png } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

const { checkAttachmentLimits } = loosely(contextModule);

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n%%EOF\n');

test('media types are detected from file contents', () => {
  assert.equal(sniffMedia(png), 'image/png');
  assert.equal(sniffMedia(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)])), 'image/jpeg');
  assert.equal(sniffMedia(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(sniffMedia(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffMedia(pdf), 'application/pdf');
  assert.equal(sniffMedia(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffMedia(Buffer.from('just some text, renamed to .png')), null);
});

test('the pages of a PDF are counted, also when they are packed, and a file that hides them gets a generous guess', async () => {
  const page = '<< /Type /Page /Parent 2 0 R >>\n';
  const tree = '<< /Type /Pages /Count 3 >>\n';
  const packed = Buffer.concat([
    Buffer.from('%PDF-1.7\n5 0 obj\n<< /Type /ObjStm /N 4 /Filter /FlateDecode >>\nstream\r\n'),
    deflateSync(`${tree}${page.repeat(3)}`),
    Buffer.from('\nendstream\n%%EOF')
  ]);
  assert.equal(pdfPages(Buffer.from(`%PDF-1.4\n${tree}${page.repeat(3)}%%EOF`)), 3);
  assert.equal(pdfPages(packed), 3);
  assert.equal(pdfPages(Buffer.alloc(50000)), 10);
  assert.equal(pdfPages(Buffer.alloc(9e6)), 1000);
  // Damaged anywhere, it still gets a number.
  await fuzz(random => {
    const damaged = Buffer.from(packed);
    for (let count = random.between(1, 20); count; count--) damaged[random.between(0, damaged.length - 1)] = random.between(0, 255);
    const pages = pdfPages(damaged.subarray(0, random.between(1, damaged.length)));
    assert.ok(pages >= 1 && pages <= 1000);
  });
});

test('images and PDFs are stored separately, expanded for every request, and served back', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return textResponse();
    }
  });
  const session = await app.create();
  const files = [
    { name: 'shot.png', data: png.toString('base64') },
    { name: 'doc.pdf', data: pdf.toString('base64') }
  ];
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Look at these', attachments: files }));
  assert.ok(!events.some(event => event.type === 'error'));
  const content = bodies[0].messages[0].content;
  assert.deepEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } });
  assert.equal(content[1].type, 'document');
  assert.equal(content[1].source.media_type, 'application/pdf');
  assert.equal(content[1].title, 'doc.pdf');
  assert.equal(content[2].text, 'Look at these');
  const detail = await (await app.request(`/api/sessions/${session.id}`)).json();
  const placeholders = detail.messages[0].content.filter(block => block.type === 'attachment');
  assert.deepEqual(
    placeholders.map(block => block.kind),
    ['image', 'pdf']
  );
  assert.ok(!JSON.stringify(detail).includes(png.toString('base64')));
  const served = await app.request(`/api/sessions/${session.id}/attachments/${placeholders[0].blob}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
  const other = await app.create();
  assert.equal((await app.request(`/api/sessions/${other.id}/attachments/${placeholders[0].blob}`)).status, 404);
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'And again' }));
  assert.equal(bodies[1].messages[0].content[0].type, 'image');
  assert.ok(!JSON.stringify(app.store.messages.of(session.id)).includes(png.toString('base64')));
  await app.request(`/api/sessions/${session.id}`, undefined, { method: 'DELETE' });
  assert.equal(app.store.attachments.get(placeholders[0].blob), undefined);
});

test('binary attachments are validated by content, size, and name', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  const attempt = attachments => app.request(`/api/sessions/${session.id}/run`, { text: 'Check', attachments });
  assert.equal((await attempt([{ name: 'fake.png', data: Buffer.from('not an image at all, really').toString('base64') }])).status, 400);
  assert.equal(
    (await attempt([{ name: 'vector.png', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') }]))
      .status,
    400
  );
  assert.equal((await attempt([{ name: 'private.pem', data: png.toString('base64') }])).status, 400);
  const large = Buffer.concat([png, Buffer.alloc(5.1e6)]);
  const response = await attempt([{ name: 'huge.png', data: large.toString('base64') }]);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /limit/);
  assert.equal(app.requests(), 0);
  assert.equal(app.store.messages.of(session.id).length, 0);
});

// A file whose end is missing would be refused by the API with every later message, because it stays in the conversation.
test('a cut off image or PDF is refused with what to do, and nothing is sent', async t => {
  const webp = (size: number) => {
    const file = Buffer.alloc(40);
    file.write('RIFF', 0);
    file.writeUInt32LE(size, 4);
    file.write('WEBPVP8 ', 8);
    return file;
  };
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(30, 7),
    Buffer.from([0xff, 0xd9]),
    Buffer.from('added by a phone')
  ]);
  for (const [type, whole] of [
    ['image/png', png],
    ['image/jpeg', jpeg],
    ['application/pdf', pdf],
    ['image/webp', webp(32)]
  ] as const) {
    assert.equal(isCutOff(whole, type), false, type);
    assert.equal(isCutOff(whole.subarray(0, 20), type), true, `${type}, cut`);
  }
  assert.equal(isCutOff(webp(5000), 'image/webp'), true);
  // Every possible place to cut a PNG, and lengths that make no sense.
  for (let end = 12; end < png.length - 12; end++) assert.equal(isCutOff(png.subarray(0, end), 'image/png'), true, String(end));
  await fuzz(random => {
    const broken = Buffer.from(png);
    for (let count = 0; count < 5; count++) broken[random.between(8, png.length - 1)] = random.between(0, 255);
    isCutOff(broken, 'image/png');
  });
  const app = await appFixture(t);
  const session = await app.create('code');
  const response = await app.request(`/api/sessions/${session.id}/run`, {
    text: 'Look',
    attachments: [{ name: 'shot.png', data: png.subarray(0, 40).toString('base64') }]
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /shot\.png is damaged: its end is missing/);
  assert.equal(app.requests(), 0);
  assert.equal(app.store.messages.of(session.id).length, 0);
  await fs.writeFile(path.join(app.root, 'logo.png'), png.subarray(0, 40));
  await assert.rejects(new Workspace(await rootPath(app.root)).media('logo.png'), /logo\.png is damaged/);
});

test('conversation attachment limits are checked before a request is sent', () => {
  const block = size => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(size) } });
  assert.doesNotThrow(() => checkAttachmentLimits([{ role: 'user', content: [block(1000)] }]));
  assert.throws(() => checkAttachmentLimits([{ role: 'user', content: [block(15e6), block(15e6)] }]), /exceed the API request limits/);
});

test('storage statistics list attachments, and removing them keeps the conversation text', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return textResponse();
    }
  });
  const session = await app.create();
  await collectEvents(
    await app.request(`/api/sessions/${session.id}/run`, {
      text: 'Look',
      attachments: [{ name: 'shot.png', data: png.toString('base64') }]
    })
  );
  let storage = await (await app.request('/api/storage')).json();
  assert.equal(storage.attachments.count, 1);
  assert.equal(storage.attachments.bytes, png.length);
  assert.equal(storage.sessions[0].id, session.id);
  assert.ok(storage.databaseBytes > 0);
  const cleared = await app.request(`/api/sessions/${session.id}/attachments`, undefined, { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).removed.count, 1);
  storage = await (await app.request('/api/storage')).json();
  assert.equal(storage.attachments.count, 0);
  const placeholder = app.store.messages.of(session.id)[0].content.find(block => block.type === 'attachment');
  assert.equal((await app.request(`/api/sessions/${session.id}/attachments/${placeholder.blob}`)).status, 404);
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Again' }));
  const replayed = bodies.at(-1).messages[0].content[0];
  assert.equal(replayed.type, 'text');
  assert.match(replayed.text, /no longer available/);
  assert.equal((await app.request('/api/storage/shrink', {})).status, 200);
});

test('read_file shows a PNG from the project to the model, and keeps the file out of the message text', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  await fs.mkdir(path.join(app.root, 'assets'));
  await fs.writeFile(path.join(app.root, 'assets', 'logo.png'), png);
  await fs.writeFile(path.join(app.root, 'fake.png'), 'this is only text');
  app.queue.push(
    () => ({
      content: [
        { type: 'tool_use', id: 'img-1', name: 'read_file', input: { path: 'assets/logo.png' } },
        { type: 'tool_use', id: 'img-2', name: 'read_file', input: { path: 'fake.png' } }
      ],
      usage,
      stop_reason: 'tool_use'
    }),
    body => {
      const [first, second] = body.messages.at(-1).content;
      const image = first.content.find(block => block.type === 'image');
      assert.equal(image.source.media_type, 'image/png');
      assert.equal(image.source.data, png.toString('base64'));
      // A text file that merely has an image name is read as text, not taken for an image.
      assert.match(second.content, /this is only text/);
      return textResponse('I can see it.');
    }
  );
  const events = await turn(app, session, { text: 'Look at the logo' });
  assert.ok(!events.some(event => event.type === 'error'));
  const stored = app.store.messages.of(session.id).find(message => message.content.some(block => block.type === 'tool_result'));
  const placeholder = stored.content[0].content.find(block => block.type === 'attachment');
  assert.equal(placeholder.kind, 'image');
  assert.ok(!JSON.stringify(stored).includes(png.toString('base64')));
  assert.deepEqual(Buffer.from(app.store.attachments.get(placeholder.blob).data), png);
  // A later request still carries the image, and a fork gets its own copy of the file.
  const fork = forkConversation(app.store as any, session.id, app.store.messages.of(session.id).at(-1).id);
  const copied = app.store.messages
    .of(fork.id)
    .find(message => message.content.some(block => block.type === 'tool_result'))
    .content[0].content.find(block => block.type === 'attachment');
  assert.notEqual(copied.blob, placeholder.blob);
  assert.deepEqual(Buffer.from(app.store.attachments.get(copied.blob).data), png);
});
