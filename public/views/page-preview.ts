// A page of the project, as a browser shows it. The frame has no access to the app and to the internet (see src/project/preview.ts).
import { drawOn } from '../core/changes.ts';
import { h } from '../core/dom.ts';
import { openId, page } from '../core/page.ts';
import { button } from '../parts/button.ts';
import { openDialog } from '../parts/dialog.ts';
import { segments } from '../parts/field.ts';
import { t } from '../texts/index.ts';

export const isPage = (path: string) => /\.(html?|svg)$/i.test(path);
export const isPicture = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);

let frame: HTMLIFrameElement | null = null;
const reload = () => {
  if (frame) frame.src = String(frame.src);
};
export function openPage(path: string) {
  const address = `/preview/${page.app.previewToken}/${openId()}/${path.split(/[\\/]/).map(encodeURIComponent).join('/')}`;
  const view = h('iframe', { class: 'page-frame', title: path });
  view.setAttribute('sandbox', 'allow-scripts');
  view.src = address;
  frame = view;
  const size = segments(
    t('page.size'),
    [
      { value: 'desktop', label: t('page.desktop') },
      { value: 'tablet', label: t('page.tablet') },
      { value: 'phone', label: t('page.phone') }
    ],
    'desktop',
    value => {
      view.className = `page-frame ${value}`;
    }
  );
  const link = h('a', { class: 'button', href: address, target: '_blank', rel: 'noopener' }, t('page.open'));
  openDialog({
    title: path,
    size: 'wide tall',
    onclose: () => {
      if (frame === view) frame = null;
    },
    body: h(
      'div',
      { class: 'page-preview' },
      h(
        'div',
        { class: 'row wrap' },
        size,
        button({ label: t('page.reload'), icon: 'retry', onclick: reload }),
        link,
        h('p', { class: 'fine grow' }, t('page.note'))
      ),
      view
    )
  });
}
export const watchPage = () =>
  drawOn(['files'], () => {
    if (!page.files) reload();
  });
