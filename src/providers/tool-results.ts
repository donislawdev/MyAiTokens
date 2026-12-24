// The result of a tool for an API that takes only text there, or that has no field for a tool that failed.
import type { ContentBlock, DocumentBlock, ImageBlock, ToolResultBlock } from '../types.ts';
import { isText } from '../values.ts';

const failed: ContentBlock = { type: 'text', text: '[The tool reported an error]' };
// `media` are the images and documents, which have to follow in a message of their own where a result can only be text.
export function readResult({ content, is_error }: ToolResultBlock): {
  blocks: ContentBlock[];
  text: string;
  media: (ImageBlock | DocumentBlock)[];
} {
  const blocks: ContentBlock[] = [
    ...(is_error ? [failed] : []),
    ...(isText(content) ? [{ type: 'text' as const, text: content }] : content)
  ];
  return {
    blocks,
    text: blocks.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n'),
    media: blocks.filter(block => block.type === 'image' || block.type === 'document')
  };
}
