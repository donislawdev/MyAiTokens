// The choices next to the message box. They act at once.
import { post } from '../core/api.ts';
import { changed } from '../core/changes.ts';
import { openId, page } from '../core/page.ts';
import { askConfirm } from '../parts/dialog.ts';
import { t } from '../texts/index.ts';
import type { ApprovalMode, Settings, ThinkingLevel, WebAccess } from '../../src/types.ts';
import { change } from './conversations.ts';
import { refreshApp } from './tasks.ts';

export async function saveSettings(values: Partial<Settings> & { sessionId?: string }) {
  await post('/api/settings', values);
  await refreshApp();
  changed('open', 'composer');
}
// In an open conversation the model belongs to that conversation. Otherwise it is the one that new conversations start with.
export async function chooseModel(model: string) {
  const id = openId();
  if (id) await change(id, { model });
  else await saveSettings({ model });
  changed('composer');
}
export const chooseThinking = (thinkingLevel: ThinkingLevel) => saveSettings({ thinkingLevel, sessionId: openId() ?? undefined });
export const chooseWeb = (webAccess: WebAccess) => saveSettings({ webAccess });
export async function chooseApprovals(autoApprove: ApprovalMode) {
  if (
    autoApprove === 'all' &&
    !(await askConfirm({ title: t('approvals.allTitle'), text: t('approvals.allText'), yes: t('approvals.allYes'), danger: true }))
  ) {
    return;
  }
  await saveSettings({ autoApprove });
}
export const savedPrompts = () => page.app.settings.templates;
