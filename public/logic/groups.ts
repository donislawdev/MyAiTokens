// The list of conversations, in groups: the pinned ones, then each project and the chats, whichever was used last first.
import type { SessionSummary } from '../../src/types.ts';
import { baseName } from './paths.ts';

export interface Group {
  key: string;
  kind: 'pinned' | 'chat' | 'project';
  name: string;
  folder: string;
  sessions: SessionSummary[];
}
// The server sorts the list by the pin and the latest message, so the groups come out in that order.
export function groupsOf(sessions: SessionSummary[]): Group[] {
  const groups = new Map<string, Group>();
  for (const session of sessions) {
    const kind = session.pinned ? 'pinned' : session.mode === 'code' && session.repo ? 'project' : 'chat';
    const folder = kind === 'project' ? session.repo : '';
    const key = `${kind}:${folder}`;
    const group = groups.get(key) ?? { key, kind, name: baseName(folder), folder, sessions: [] };
    group.sessions.push(session);
    groups.set(key, group);
  }
  return [...groups.values()];
}
export const allTags = (sessions: SessionSummary[]) =>
  [...new Set(sessions.flatMap(session => session.tags))].sort((a, b) => a.localeCompare(b));
export const recentProjects = (sessions: SessionSummary[], hidden: string[], limit = 6) =>
  [...new Set(sessions.filter(session => session.mode === 'code' && session.repo).map(session => session.repo))]
    .filter(folder => !hidden.includes(folder))
    .slice(0, limit);
