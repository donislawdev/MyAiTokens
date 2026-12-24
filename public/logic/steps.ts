// What one step of the model did, in one line: an icon, a sentence, and the thing it is about.
import type { IconName } from '../core/dom.ts';
import type { ToolInput } from '../../src/types.ts';
import type { TextKey } from '../texts/index.ts';

type StepKey = Extract<TextKey, `step.${string}`>;
interface StepText {
  icon: IconName;
  key: StepKey;
  what: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const texts = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
const short = (value: string, longest = 90) => {
  const line = value.trim().replace(/\s+/g, ' ');
  return line.length > longest ? `${line.slice(0, longest - 1)}…` : line;
};
const command = (input: ToolInput) => [text(input.executable), ...texts(input.args)].join(' ');
const listed = (paths: string[]) => (paths.length > 2 ? `${paths.slice(0, 2).join(', ')} +${paths.length - 2}` : paths.join(', '));

const steps: Record<string, (input: ToolInput) => [IconName, StepKey, string?]> = {
  list_files: () => ['folder', 'step.list_files'],
  read_file: input => ['file', 'step.read', text(input.path)],
  read_files: input => ['file', 'step.read', listed(texts(input.paths))],
  read_symbol: input => ['file', 'step.read', [text(input.name), text(input.path)].filter(Boolean).join(' - ')],
  search_files: input => ['search', 'step.search', text(input.query)],
  file_outline: input => ['file', 'step.outline', text(input.path)],
  edit_file: input => ['pencil', 'step.edit', text(input.path)],
  replace_in_files: input => ['pencil', 'step.replace', `${text(input.old_text)} > ${text(input.new_text)}`],
  create_file: input => ['plus', 'step.create', text(input.path)],
  create_directory: input => ['folder-plus', 'step.createFolder', text(input.path)],
  delete_file: input => ['trash', 'step.delete', text(input.path)],
  rename_file: input => ['file', 'step.move', `${text(input.path)} > ${text(input.new_path)}`],
  copy_file: input => ['copy', 'step.copy', `${text(input.path)} > ${text(input.new_path)}`],
  run_command: input => ['terminal', 'step.command', command(input)],
  start_process: input => ['terminal', 'step.process', command(input)],
  read_process_output: () => ['terminal', 'step.processOutput'],
  stop_process: () => ['stop', 'step.processStop'],
  read_command_output: () => ['terminal', 'step.commandOutput'],
  git_diff: () => ['git', 'step.git'],
  read_batch_report: () => ['notes', 'step.report'],
  screenshot: input => ['camera', 'step.screenshot', text(input.path)],
  remember: () => ['notes', 'step.remember'],
  explore: input => ['search', 'step.explore', text(input.question)],
  ask_user: input => ['question', 'step.ask', text(input.question)],
  request_folder_access: input => ['folder', 'step.folderAccess', text(input.path)],
  request_web_access: () => ['web', 'step.webAccess'],
  web_search: input => ['search', 'step.webSearch', text(input.query)],
  web_fetch: input => ['web', 'step.webOpen', text(input.url)]
};
// The tools of MCP servers are named server__tool.
const separator = '__';
export function stepText(tool: string, input: ToolInput): StepText {
  const at = Object.hasOwn(steps, tool) ? -1 : tool.indexOf(separator);
  if (at > 0) return { icon: 'plug', key: 'step.server', what: short(`${tool.slice(at + separator.length)} (${tool.slice(0, at)})`) };
  // A tool that this version does not know, for example in an imported conversation, is shown by its name.
  const [icon, key, what = ''] = Object.hasOwn(steps, tool) ? steps[tool](input) : (['settings', 'step.other', tool] as const);
  return { icon, key, what: short(what) || short(tool.replaceAll('_', ' ')) };
}
