// The tools that only look: listing, searching, and reading files of the project and of the folders added to the conversation.
import { createHash } from 'node:crypto';
import type { FolderSet } from '../project/folders.ts';
import { listFiles } from '../project/file-list.ts';
import { formatListing, formatSearch } from '../project/listing.ts';
import { findSymbol, outlineFile, readSymbol } from '../project/outline.ts';
import { searchFiles } from '../project/search.ts';
import type { ToolInput, ToolResultPart } from '../types.ts';
import { errorMessage, isText } from '../values.ts';

export type ShowMedia = (name: string, type: string, bytes: Uint8Array, pdf: boolean, description: string) => ToolResultPart[];

export class FileReader {
  private readonly folders: FolderSet;
  // Shows an image or PDF to the model. Without it (the explorer), only text files can be read.
  private readonly showMedia: ShowMedia | null;
  // What was read in this turn. An unchanged file is not sent a second time: its first result is still in the conversation.
  private readonly seen = new Map<string, string>();
  constructor(folders: FolderSet, showMedia: ShowMedia | null) {
    this.folders = folders;
    this.showMedia = showMedia;
  }

  // The file a tool call names. Anything but text is refused here, so the workspace only ever sees a path.
  private file(input: ToolInput) {
    if (!isText(input.path)) throw new Error('Give the path of a file.');
    return this.folders.locate(input.path);
  }
  async readFile(input: ToolInput): Promise<string | ToolResultPart[]> {
    const where = this.file(input);
    const shown = where.workspace.prefix + where.path;
    const media = await where.workspace.media(where.path);
    if (media && !this.showMedia) throw new Error('Images and PDFs are not available to the explorer.');
    if (media && this.showMedia) {
      return this.showMedia(
        shown.slice(0, 200),
        media.type,
        media.bytes,
        media.pdf,
        `${media.pdf ? 'PDF document' : 'image'}, ${media.bytes.length.toLocaleString('en-US')} bytes`
      );
    }
    return this.readText(input);
  }
  private async readText(input: ToolInput): Promise<string> {
    const where = this.file(input);
    const shown = where.workspace.prefix + where.path;
    const text = await where.workspace.readLines(where.path, input.start_line, input.end_line);
    const key = JSON.stringify([shown, input.start_line, input.end_line]);
    const hash = createHash('sha256').update(text).digest('hex');
    if (this.seen.get(key) === hash) {
      return `[${shown} has not changed since you read it earlier in this turn (same lines). The earlier result above is still current.]`;
    }
    this.seen.set(key, hash);
    return text;
  }
  // Several files in one step. Each one follows the rules of read_file. The whole result stays bounded.
  async readFiles(input: ToolInput): Promise<string> {
    if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length > 10) throw new Error('Give between 1 and 10 paths.');
    const parts: string[] = [];
    let size = 0;
    for (const [index, file] of input.paths.entries()) {
      if (size > 150000) {
        parts.push(`[Stopped before ${input.paths.slice(index).join(', ')}: the result is already large. Read them in another step.]`);
        break;
      }
      let text: string;
      try {
        if (!isText(file)) throw new Error('A path must be a string.');
        const where = this.folders.locate(file);
        if (await where.workspace.media(where.path)) throw new Error('This is an image or PDF. Use read_file for it.');
        text = await this.readText({ path: file });
      } catch (error) {
        text = `[${isText(file) ? file : 'path'}: ${errorMessage(error)}]`;
      }
      parts.push(text);
      size += text.length;
    }
    return parts.join('\n\n');
  }
  // Listing and search work in the project unless the directory or path starts with @name (or is a full path in an added folder).
  private scope(value: unknown) {
    const text = isText(value) ? value.trim() : '';
    return text ? this.folders.locate(text) : { workspace: this.folders.main, path: '', folder: null };
  }
  async listFiles(input: ToolInput): Promise<string> {
    const { workspace, path, folder } = this.scope(input.directory);
    const { files, capped } = await listFiles(workspace);
    const text = formatListing(
      files.map(file => workspace.prefix + file),
      path ? workspace.prefix + path : '',
      input.contains,
      capped
    );
    return !folder && this.folders.extras.length ? `${text}\n[${this.folders.describe()} List one with directory "@name".]` : text;
  }
  async searchFiles(input: ToolInput): Promise<string> {
    const { workspace, path, folder } = this.scope(input.path);
    const result = await searchFiles(workspace, input.query, {
      path: path || undefined,
      context: input.context,
      mode: input.mode,
      regex: input.regex === true,
      matchCase: input.match_case === true,
      offset: input.offset
    });
    for (const match of [...result.matches, ...(result.files || [])]) match.path = workspace.prefix + match.path;
    const text = formatSearch(result);
    return !folder && this.folders.extras.length
      ? `${text}\n[Only the project was searched. Set path to "@name" to search an added folder.]`
      : text;
  }
  async outline(input: ToolInput): Promise<string> {
    const where = this.file(input);
    return outlineFile(where.workspace, where.path);
  }
  async readSymbol(input: ToolInput): Promise<string> {
    const where = this.scope(input.path);
    return where.path ? readSymbol(where.workspace, where.path, input.name) : findSymbol(where.workspace, input.name);
  }

  handlers() {
    return {
      list_files: (input: ToolInput) => this.listFiles(input),
      search_files: (input: ToolInput) => this.searchFiles(input),
      read_file: (input: ToolInput) => this.readFile(input),
      read_files: (input: ToolInput) => this.readFiles(input),
      file_outline: (input: ToolInput) => this.outline(input),
      read_symbol: (input: ToolInput) => this.readSymbol(input)
    };
  }
}
