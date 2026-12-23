// The labels a person gives to conversations.
const tagPattern = /^[\p{L}\p{N}][\p{L}\p{N} _.#+/-]{0,23}$/u;
// Normalizes conversation tags: lowercase, trimmed, unique, at most eight. Strict mode reports bad input instead of skipping it.
export function cleanTags(value: unknown, strict = false): string[] {
  if (!Array.isArray(value)) {
    if (strict) throw new Error('Tags must be a list.');
    return [];
  }
  if (strict && value.length > 8) throw new Error('Use at most eight tags.');
  const tags: string[] = [];
  for (const item of value) {
    const tag = typeof item === 'string' ? item.trim().toLowerCase().replace(/\s+/g, ' ') : '';
    if (!tagPattern.test(tag)) {
      if (strict && item !== '') {
        throw new Error(`Invalid tag "${String(item).slice(0, 30)}". Use up to 24 letters, digits, spaces, or - _ . # + /.`);
      }
      continue;
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags.slice(0, 8);
}
