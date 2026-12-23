// The two pages outside the app that belong to it. They stand below the conversations and in the settings, and say the same in both places.
import { projectPage, supportPage } from '../core/brand.ts';
import { linkButton, type ButtonOptions } from '../parts/button.ts';
import { t } from '../texts/index.ts';

type Look = Pick<ButtonOptions, 'kind' | 'small'>;
export const gitHubLink = (look: Look = {}) =>
  linkButton({ label: t('app.gitHub'), href: projectPage, icon: 'code', tip: t('app.gitHubHint'), ...look });
export const donateLink = (look: Look = {}) =>
  linkButton({ label: t('app.donate'), href: supportPage, icon: 'heart', tip: t('app.donateHint'), class: 'donate', ...look });
