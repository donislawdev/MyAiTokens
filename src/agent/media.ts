// Images and PDFs for the model: files of the project, and screenshots of its pages. They are kept like attachments (the bytes
// in their own table, a small placeholder in the message) and go to the model inside the tool result.
import { checkAttachmentLimits } from '../conversation/context.ts';
import { mediaProblem } from '../media.ts';
import { previewable } from '../project/preview.ts';
import { screenshotSize } from '../project/screenshot.ts';
import type { ToolInput, ToolResultPart } from '../types.ts';
import { isText } from '../values.ts';
import type { ShowMedia } from './file-tools.ts';
import type { CodeContext, TurnContext } from './turn-context.ts';

export const mediaViewer =
  ({ store, session, model, history }: TurnContext): ShowMedia =>
  (name, type, bytes, pdf, description) => {
    const problem = mediaProblem(model, type);
    if (problem) throw new Error(problem);
    checkAttachmentLimits([
      ...history,
      {
        role: 'user',
        content: [{ type: 'image', source: { type: 'base64', media_type: type, data: Buffer.from(bytes).toString('base64') } }]
      }
    ]);
    const blob = store.attachments.add(session.id, name, type, bytes);
    return [
      { type: 'text', text: `[${name} · ${description}. It is attached below.]` },
      { type: 'attachment', kind: pdf ? 'pdf' : 'image', name, media_type: type, blob }
    ];
  };

// A picture of an HTML or SVG file from the project, taken by the browser that is installed on this computer.
export async function screenshotFile(
  { workspace, session, screenshot, signal, emit }: CodeContext,
  show: ShowMedia,
  input: ToolInput
): Promise<ToolResultPart[]> {
  if (!screenshot) throw new Error('Screenshots are not available in this app.');
  const path = workspace.relativize(input.path);
  if (!isText(path) || !previewable(path)) throw new Error('Give the path of an HTML, SVG, or image file in the project.');
  await workspace.resolve(path);
  emit('status', { text: 'Taking a screenshot…' });
  const size = screenshotSize(input.width, input.height);
  const bytes = await screenshot({ session, path, ...size, signal });
  return show(
    `screenshot of ${path.slice(0, 150)} (${size.width}x${size.height})`,
    'image/png',
    bytes,
    false,
    `screenshot, ${size.width}x${size.height} pixels`
  );
}
