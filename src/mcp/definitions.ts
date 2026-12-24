// What an MCP server says about its tools, made fit for a model. The words are somebody else's: they can be endless, be aimed at the model, or
// change after the user has read them. And one description of parameters that a provider refuses would stop every request of a conversation.
import { createHash } from 'node:crypto';
import { hiddenText, injectionSigns, withoutHidden } from '../safety.ts';
import type { McpTool } from '../mcp-types.ts';
import type { JsonSchema } from '../types.ts';
import { asObject, asText, isObject, isText, isTextList, textsIn, type JsonObject } from '../values.ts';

const longestDescription = 2000;
const longestSchema = 20000;
const deepestSchema = 12;
// The most that any provider accepts in the name of a tool.
const longestName = 64;

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
// Not in the order of any language: the same tool has to look the same after the language of the system has changed.
const byCharacter = (a: string, b: string) => (a < b ? -1 : 1);
// The same text for the same content, whatever the order of its parts.
function inOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inOrder);
  if (!isObject(value)) return value;
  return Object.keys(value)
    .toSorted(byCharacter)
    .map(key => [key, inOrder(value[key])]);
}

// The name by which the model calls a tool: letters, digits, _ and -, and the server in front. What had to be changed or cut gets a few
// characters of its own, so that two tools never share a name.
export const separator = '__';
export function offeredName(server: string, tool: string): string {
  const plain = tool.replace(/[^a-zA-Z0-9_-]/g, '_');
  const room = longestName - server.length - separator.length;
  const own = `${plain.slice(0, room - 7)}_${hash(tool).slice(0, 6)}`;
  return server + separator + (plain === tool && plain.length <= room ? plain : own);
}

class Unusable extends Error {}

// Rules that every provider understands, by the kind of their value.
const plainRules: Record<string, (value: unknown) => boolean> = {
  description: isText,
  default: value => ['string', 'number', 'boolean'].includes(typeof value),
  // Other formats are refused by some, and the name of a parameter mostly says the same.
  format: value => value === 'date-time',
  pattern: isText,
  minimum: Number.isFinite,
  maximum: Number.isFinite,
  minItems: Number.isInteger,
  maxItems: Number.isInteger,
  minLength: Number.isInteger,
  maxLength: Number.isInteger
};
const types = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const isType = (value: unknown) => {
  const all = isText(value) ? [value] : value;
  return isTextList(all) && all.length > 0 && all.every(one => types.has(one));
};
const simple = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);

// Writes the parameters again with the rules that every provider understands. The rest is left out: it narrows down what the server accepts, and
// the server checks that itself. A part that is described somewhere else (`$ref`) is put in its place.
class SchemaReader {
  private readonly root: JsonObject;
  private size = 0;
  constructor(root: JsonObject) {
    this.root = root;
  }
  read(schema: unknown, depth = 0, open: string[] = []): JsonObject {
    return onlyDescribed(this.merged(schema, depth, open));
  }
  private merged(schema: unknown, depth: number, open: string[]): JsonObject {
    if (depth > deepestSchema) throw new Unusable('Its parameters are nested too deeply.');
    if (!isObject(schema)) return {};
    this.count(schema);
    const parts: JsonObject[] = [];
    // Neither of these is a level of its own in what comes out.
    if (isText(schema.$ref) && !open.includes(schema.$ref)) parts.push(this.merged(this.find(schema.$ref), depth, [...open, schema.$ref]));
    if (Array.isArray(schema.allOf)) parts.push(...schema.allOf.map(part => this.merged(part, depth, open)));
    const next = (part: unknown) => this.read(part, depth + 1, open);
    return [...parts, this.own(schema, next)].reduce<JsonObject>((all, part) => join(all, part), {});
  }
  // Every part counts with its own words, also when it is put in several places.
  private count(schema: JsonObject) {
    this.size += Object.entries(schema).reduce((sum, [key, value]) => sum + key.length + (isObject(value) ? 0 : String(value).length), 2);
    if (this.size > longestSchema) throw new Unusable('The description of its parameters is too long.');
  }
  private find(reference: string): unknown {
    // Only inside the same description. An address on the internet is never opened.
    if (!reference.startsWith('#/')) return {};
    return reference
      .slice(2)
      .split('/')
      .reduce<unknown>((place, key) => {
        const name = key.replaceAll('~1', '/').replaceAll('~0', '~');
        return isObject(place) && Object.hasOwn(place, name) ? place[name] : undefined;
      }, this.root);
  }
  private own(schema: JsonObject, next: (part: unknown) => JsonObject): JsonObject {
    const result: JsonObject = {};
    const { type, properties, items, enum: choices, additionalProperties: others } = schema;
    if (isType(type)) result.type = type;
    for (const [rule, accepts] of Object.entries(plainRules)) {
      if (accepts(schema[rule])) result[rule] = schema[rule];
    }
    if (isText(result.description)) result.description = withoutHidden(result.description);
    if (Array.isArray(choices) && choices.length && choices.every(simple)) result.enum = choices;
    if (simple(schema.const)) result.enum = [schema.const];
    if (isObject(properties)) {
      result.type ??= 'object';
      result.properties = Object.fromEntries(Object.entries(properties).map(([name, part]) => [checkName(name), next(part)]));
    }
    if (isTextList(schema.required)) result.required = schema.required;
    if (isObject(items)) result.items = next(items);
    if (typeof others === 'boolean') result.additionalProperties = others;
    else if (isObject(others)) result.additionalProperties = next(others);
    const ways = waysOf(schema).map(way => next(way));
    // One of which nothing is left allows everything, and so there is no choice to describe.
    if (ways.length && ways.every(way => Object.keys(way).length)) result.anyOf = ways;
    return result;
  }
}
// The choices between several descriptions of one part.
function waysOf({ anyOf, oneOf }: JsonObject): unknown[] {
  const lists = [anyOf, oneOf].filter(Array.isArray);
  return lists.find(list => list.length) ?? [];
}
function checkName(name: string): string {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) throw new Unusable(`It has a parameter that models cannot name: ${name.slice(0, 80)}`);
  return name;
}
function join(all: JsonObject, part: JsonObject): JsonObject {
  const properties = { ...asObject(all.properties), ...asObject(part.properties) };
  const required = [...new Set([all.required, part.required].flatMap(list => (isTextList(list) ? list : [])))];
  return {
    ...all,
    ...part,
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(required.length ? { required } : {})
  };
}
// Some providers refuse a list of required parameters that names one without a description.
function onlyDescribed({ required, ...schema }: JsonObject): JsonObject {
  const names = isTextList(required) ? required.filter(name => Object.hasOwn(asObject(schema.properties), name)) : [];
  return { ...schema, ...(names.length ? { required: names } : {}) };
}
function cleanSchema(raw: unknown): JsonSchema {
  if (!isObject(raw)) throw new Unusable('The server does not say which parameters it takes.');
  const { type, properties, required, additionalProperties } = new SchemaReader(raw).read(raw);
  if (type !== undefined && type !== 'object') throw new Unusable('Its parameters are not a list of names and values.');
  // Choices between whole sets of parameters are refused at the top by most providers. The server says what is wrong with a call.
  return {
    type: 'object',
    properties: asObject(properties),
    ...(isTextList(required) ? { required } : {}),
    ...(typeof additionalProperties === 'boolean' ? { additionalProperties } : {})
  };
}

function warningOf(text: string): string | undefined {
  const hidden = hiddenText(text);
  if (hidden) return `Its description has characters that people cannot see (${hidden.total}). They can carry instructions for the model.`;
  const signs = injectionSigns(text);
  return signs ? `Its description has words that look like instructions for an AI: "${signs[0].text}"` : undefined;
}
// A tool as this app keeps it, switched off. Null when it has no name, so that nothing could ever call it.
export function readTool(raw: JsonObject): McpTool | null {
  const name = asText(raw.name);
  if (!name || name.length > 128 || hiddenText(name) || /[\p{Cc}\s]/u.test(name)) return null;
  const { title, description, inputSchema } = raw;
  const words = withoutHidden(asText(description) || asText(title)).trim();
  const tool: McpTool = {
    name,
    description: words.length > longestDescription ? `${words.slice(0, longestDescription)}…` : words,
    schema: { type: 'object', properties: {} },
    fingerprint: '',
    on: false
  };
  try {
    tool.fingerprint = hash(JSON.stringify(inOrder([name, title, description, inputSchema])));
    tool.schema = cleanSchema(inputSchema);
    const warning = warningOf(textsIn([title, description, inputSchema]).join('\n'));
    if (warning) tool.warning = warning;
  } catch (error) {
    // Anything else would be a mistake of this app.
    if (!(error instanceof Unusable) && !(error instanceof RangeError)) throw error;
    tool.problem = error instanceof Unusable ? error.message : 'Its parameters are nested too deeply.';
  }
  return tool;
}

export const canBeUsed = (tool: McpTool) => !tool.problem;
// What the server lists now, with the choices that the user made about it before. A tool that is new or not the same any more is off until the
// user has looked at it.
export function withChoices(now: McpTool[], before: McpTool[]): McpTool[] {
  const known = new Map(before.map(tool => [tool.name, tool]));
  return now.map((tool): McpTool => {
    const old = known.get(tool.name);
    if (!old) return { ...tool, news: 'new' };
    if (old.fingerprint !== tool.fingerprint) return { ...tool, news: old.news === 'new' ? 'new' : 'changed' };
    // Read again by this version of the app, with the choices as they were.
    return { ...tool, on: old.on && canBeUsed(tool), ...(old.always ? { always: true } : {}), ...(old.news ? { news: old.news } : {}) };
  });
}
