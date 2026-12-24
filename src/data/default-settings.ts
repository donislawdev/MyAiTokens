// What a new installation starts with. Saved settings are laid over these, so a setting added later has a value for everyone.
import { modelName, providers } from '../providers/registry.ts';
import type { Settings } from '../types.ts';

export const defaults: Settings = {
  // Little enough that a mistake does not hurt, and enough for one long answer of the most expensive model that is known: before a request,
  // the price of the longest answer is set aside, and all of these limits have to allow it.
  budget: 20,
  externalSpend: 0,
  turnLimit: 8,
  maxTokens: 64000,
  // The money for a turn is the real limit. This one only ends a turn that goes round in circles with a cheap model.
  maxRounds: 50,
  model: modelName(providers[0], providers[0].defaultModel),
  thinkingLevel: 'auto',
  priceOverrides: {},
  // manual | edits (auto-accept file changes) | all (also auto-run commands that are not on the review list)
  autoApprove: 'manual',
  // off | ask (the model must request permission for each turn) | on
  webAccess: 'off',
  webMaxUses: 5,
  // Warn when this percentage of the budget is used (0 = never) and optionally cap spending per calendar day and month (0 = no cap).
  budgetAlert: 80,
  dailyLimit: 0,
  monthlyLimit: 0,
  // Cap on what one conversation may spend, including the request being sent (0 = none).
  sessionLimit: 0,
  // Minutes the app waits for a decision on a file change, command, or web access request before treating it as rejected.
  // An hour: whoever comes back from lunch should still find the question, not a model that went on without the change.
  approvalTimeout: 60,
  // Prompt caching: off | 5m | 1h cache lifetime.
  cacheMode: '5m',
  // Summarize older messages once the last request used more than compactAt input tokens (0 = never automatically). Below the size from
  // which long requests cost more (200,000 for several models), and small enough that a message after a break, when nothing is cached,
  // stays cheap.
  // compactKeep recent turns always stay verbatim.
  compactAt: 150000,
  compactKeep: 2,
  // Model used for summaries. Empty means the conversation's model.
  summaryModel: '',
  // Seconds an approved command may run before it is stopped. Building or testing a large project takes minutes.
  commandTimeout: 600,
  // Load AGENTS.md (or CLAUDE.md) into the instructions when a Code conversation starts.
  projectInstructions: true,
  // Replace large tool results of finished turns by a short note in the requests (the stored conversation is untouched).
  pruneResults: true,
  // Commands the user chose to always allow, per project folder: { [folder]: [{ executable, args }] }.
  commandRules: {},
  // Saved prompts the composer can insert: [{ name, text }].
  templates: [],
  // Notes the model (or the user) saved about a project, given to every new conversation there: { [folder]: text }.
  projectNotes: {},
  // A command run automatically when the model ends a turn with file changes, per project: { [folder]: { executable, args } }.
  checkCommands: {},
  // Model for explore (a read-only helper that searches the code). Empty means the cheapest Haiku model available.
  exploreModel: '',
  // Shorten large tool results inside a long turn once a request is above this many input tokens (0 = never). Work on a large project needs
  // many files in view at once, and above 100,000 the first of the known models becomes more expensive.
  trimTurnAt: 100000,
  // Start each new Code conversation with a short map of the project's folders.
  projectMap: true,
  // Run package installs with their install scripts turned off (--ignore-scripts).
  blockInstallScripts: true,
  // Give commands that run without a person reading them proxy settings that point nowhere.
  offlineAuto: true,
  // After web search results in a turn: 'commands' (commands, notes, and checks wait for the rest of the turn),
  // 'all' (file changes wait too), or 'off'. Hidden characters and wording aimed at an AI always make everything wait.
  webCareful: 'commands',
  // Show the page in the usual browser when the app starts.
  openAtStart: true,
  // The programs on this computer whose models the user connected, with the port where each one answers: { [provider]: port }.
  localPorts: {},
  // How many tokens a model on this computer keeps in view: instructions, conversation, and answer together. The app's own instructions and
  // tools take about 8,000 of them. More needs more memory: with a model of 5 GB, this much usually fits a graphics card of 12 GB.
  localRoom: 32768,
  systemPrompt: 'You are a helpful assistant. Answer in the language the user writes in. Be concise and practical.'
};
