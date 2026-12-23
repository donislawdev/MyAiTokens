// The tools that talk to the user or change the conversation itself: questions, the plan, notes, and access to other folders.
import { cleanFolders } from '../project/folders.ts';
import { rootPath } from '../project/paths.ts';
import type { ToolInput } from '../types.ts';
import { isObject, isText } from '../values.ts';
import { changeNotes, cleanNotes } from './notes.ts';
import type { CodeContext, ToolHandlers } from './turn-context.ts';

// The answer comes back as the result. No answer is not an error: the model continues on its own judgement.
async function askUser({ actions, signal }: CodeContext, input: ToolInput): Promise<string> {
  if (!isText(input.question) || !input.question.trim() || input.question.length > 2000) {
    throw new Error('Give a question of at most 2,000 characters.');
  }
  const options = (Array.isArray(input.options) ? input.options : [])
    .filter(isText)
    .map(option => option.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 6);
  const action = actions.create('question', { question: input.question.trim(), options });
  const answer = await actions.decide(action);
  signal.throwIfAborted();
  if (!isText(answer)) {
    return 'The user did not answer. Continue with your best judgement and say which assumption you made, or stop and explain what you need.';
  }
  actions.update(action, 'completed', answer);
  return `The user answered: ${answer}`;
}

// The checklist itself is shown from this call's input in the conversation. The result only confirms it.
function updatePlan(input: ToolInput): string {
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 30) throw new Error('Give between 1 and 30 steps.');
  const valid = (step: unknown) =>
    isObject(step) &&
    isText(step.text) &&
    step.text.trim() &&
    step.text.length <= 300 &&
    isText(step.status) &&
    ['pending', 'in_progress', 'done'].includes(step.status);
  if (!input.steps.every(valid)) {
    throw new Error('Each step needs text (at most 300 characters) and a status of pending, in_progress, or done.');
  }
  return `Plan shown to the user: ${input.steps.filter(step => step.status === 'done').length} of ${input.steps.length} steps done.`;
}

// Notes are saved at once (they are only text, visible in Activity and Settings). In careful mode they wait for the user:
// injected text must not be able to plant notes that every later conversation reads.
async function remember({ store, session, actions, careful }: CodeContext, input: ToolInput): Promise<string> {
  const add = cleanNotes(input.add);
  const remove = cleanNotes(input.remove);
  if (!add.length && !remove.length) throw new Error('Give notes to add or remove.');
  if (add.some(note => note.length > 300)) throw new Error('Keep each note to at most 300 characters.');
  const held = careful.holds('memory');
  const waiting = held ? actions.create('memory', { add, remove, careful: held }) : null;
  if (waiting && !(await actions.decide(waiting))) throw new Error('The user did not approve saving these notes.');
  const { total, removed } = changeNotes(store, session.repo, add, remove);
  const missing = remove.length - removed.length;
  const result = `Saved. This project has ${total} note${total === 1 ? '' : 's'}; new conversations here start with them (this one is not updated).${missing > 0 ? ` ${missing} note(s) to remove were not found.` : ''}`;
  actions.update(waiting ?? actions.create('memory', { add, remove: removed }), 'completed', result);
  return result;
}

async function requestFolder({ store, session, folders, actions }: CodeContext, input: ToolInput): Promise<string> {
  if (!isText(input.path) || !input.path.trim()) throw new Error('Give the absolute path of the folder.');
  const root = await rootPath(input.path.trim()).catch(() => {
    throw new Error(`The folder "${input.path}" does not exist or is not a folder. Ask the user for the right path.`);
  });
  const write = input.write === true;
  const current = folders.find(root);
  const access = (allowed: boolean) => (allowed ? 'read and write' : 'read only');
  if (current && (current.write || !write)) return `This folder is already available as @${current.name} (${access(current.write)}).`;
  // Checked before asking, so the user is never asked for something that cannot be granted.
  const next = await cleanFolders(
    current
      ? folders.list().map(folder => (folder.name === current.name ? { ...folder, write } : folder))
      : [...folders.list(), { path: root, write }],
    session.repo
  );
  const action = actions.create('folder', {
    path: root,
    write,
    reason: isText(input.reason) ? input.reason.slice(0, 1000) : '',
    source: 'model'
  });
  if (!(await actions.decide(action))) {
    throw new Error('The user denied access to this folder. Continue without it, or ask the user how to proceed.');
  }
  store.conversations.setFolders(session.id, next);
  for (const folder of next) folders.add(folder);
  const added = folders.find(root);
  if (!added) throw new Error(`The folder "${root}" could not be added.`);
  const result = `Access granted: ${root} is available as @${added.name} (${access(added.write)}) for the rest of this conversation. Address its files as @${added.name}/path.`;
  actions.update(action, 'completed', result);
  return result;
}

export const interactionHandlers = (context: CodeContext): ToolHandlers => ({
  ask_user: input => askUser(context, input),
  update_plan: updatePlan,
  remember: input => remember(context, input),
  request_folder_access: input => requestFolder(context, input)
});
