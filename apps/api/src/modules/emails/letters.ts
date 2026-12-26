import type { Family, FeedEntry, Language, Reminder } from '@family-wishlist/shared';

import type { Letter } from '../../outbound/mailer.js';

// Тексты писем (specs/012-emails/spec.md, FR-003, FR-007…FR-009). Чистые функции. Источники —
// напоминания F15 и лента F14: данных о бронях в них нет (R-MAIL-06, C13).

// FR-007.
export const UPDATES_MAX = 20;

type Link = { label: string; url: string };
type Item = { text: string; links: Link[] };
type Section = { title: string; items: Item[] };
type Content = { subject: string; sections: Section[]; paragraphs: string[]; links: Link[] };

const TEXTS = {
  ru: {
    confirm: {
      subject: 'Подтвердите получение писем',
      paragraphs: [
        'Кто-то включил письма Family Wishlist на этот адрес: напоминания о событиях и новое в открытых вишлистах, не чаще раза в день.',
        'Чтобы получать письма, откройте ссылку и нажмите «Подтвердить». Ссылка действует 24 часа. Если это были не вы, ничего не делайте.',
      ],
      link: 'Подтвердить адрес',
    },
    reset: {
      subject: 'Сброс пароля',
      paragraphs: [
        'Запрошен сброс пароля Family Wishlist для аккаунта с этим адресом.',
        'Чтобы задать новый пароль, откройте ссылку. Она действует 24 часа. Если это были не вы, ничего не делайте: пароль не изменится.',
      ],
      link: 'Задать новый пароль',
    },
    digest: {
      reminderSubject: 'Скоро событие',
      updateSubject: 'Новое в открытых вам вишлистах',
      reminders: 'Скоро события',
      updates: 'Новое в вишлистах',
      family: 'Семья',
      feed: 'Все обновления',
      settings: 'Выключить письма можно в настройках',
    },
  },
  en: {
    confirm: {
      subject: 'Confirm your email updates',
      paragraphs: [
        'Someone turned on Family Wishlist emails for this address: event reminders and news from shared wishlists, at most once a day.',
        'To receive them, open the link and press “Confirm”. The link works for 24 hours. If this wasn’t you, do nothing.',
      ],
      link: 'Confirm address',
    },
    reset: {
      subject: 'Reset your password',
      paragraphs: [
        'A password reset was requested for the Family Wishlist account with this address.',
        'To set a new password, open the link. It works for 24 hours. If this wasn’t you, do nothing: your password stays the same.',
      ],
      link: 'Set a new password',
    },
    digest: {
      reminderSubject: 'An event is coming up',
      updateSubject: 'News from wishlists shared with you',
      reminders: 'Coming up',
      updates: 'New in wishlists',
      family: 'Family',
      feed: 'All updates',
      settings: 'You can turn these emails off in settings',
    },
  },
} as const;

// Значение с письмом справа налево не должно переставлять соседний текст: U+2068…U+2069.
function isolate(value: string): string {
  return /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(value) ? `\u2068${value}\u2069` : value;
}

function quote(language: Language, value: string): string {
  const text = isolate(value);
  return language === 'ru' ? `«${text}»` : `“${text}”`;
}

function reminderText(language: Language, reminder: Reminder): string {
  const { daysLeft } = reminder;
  const when = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(daysLeft, 'day');
  const day = new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${reminder.occurrenceDate}T00:00:00Z`));

  return `${isolate(reminder.ownerDisplayName)}: ${quote(language, reminder.eventTitle)}, ${day} (${when})`;
}

function updateText(language: Language, entry: FeedEntry): string {
  const ru = language === 'ru';
  const owner = isolate(entry.ownerDisplayName);

  switch (entry.type) {
    case 'wishlist_opened':
      return `${owner}: ${ru ? 'вам открыт вишлист' : 'a wishlist was shared with you'}`;
    case 'wish_added': {
      const titles = entry.wishTitles.map((title) => quote(language, title)).join(', ');
      const rest = entry.wishCount - entry.wishTitles.length;
      const more = rest > 0 ? (ru ? ` и ещё ${rest}` : ` and ${rest} more`) : '';
      return `${owner}: ${ru ? 'добавлено' : 'added'} ${titles}${more}`;
    }
    case 'wish_updated':
      return `${owner}: ${ru ? 'изменено' : 'changed'} ${quote(language, entry.wishTitle)}`;
    case 'wish_removed':
      return `${owner}: ${ru ? 'убрано' : 'removed'} ${quote(language, entry.wishTitle)}`;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function render(language: Language, content: Content): Letter {
  const anchor = ({ label, url }: Link) => `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
  const text = [
    ...content.paragraphs,
    ...content.sections.map(({ title, items }) =>
      [
        title,
        ...items.map((item) =>
          [`- ${item.text}`, ...item.links.map(({ label, url }) => `  ${label}: ${url}`)].join(
            '\n',
          ),
        ),
      ].join('\n'),
    ),
    ...content.links.map(({ label, url }) => `${label}: ${url}`),
  ].join('\n\n');
  const html = [
    `<!DOCTYPE html><html lang="${language}"><head><meta charset="utf-8"><title>${escapeHtml(content.subject)}</title></head>`,
    '<body style="font-family:sans-serif;line-height:1.5">',
    ...content.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`),
    ...content.sections.map(
      ({ title, items }) =>
        `<h2 style="font-size:1.1em">${escapeHtml(title)}</h2><ul>${items
          .map(
            (item) => `<li>${escapeHtml(item.text)}<br>${item.links.map(anchor).join(', ')}</li>`,
          )
          .join('')}</ul>`,
    ),
    ...content.links.map((link) => `<p>${anchor(link)}</p>`),
    '</body></html>',
  ].join('\n');

  return { subject: content.subject, text, html };
}

// FR-003: имён и названий, заданных пользователем, в этих двух письмах нет.
export function confirmLetter(language: Language, url: string): Letter {
  const { subject, paragraphs, link } = TEXTS[language].confirm;
  return render(language, {
    subject,
    paragraphs: [...paragraphs],
    sections: [],
    links: [{ label: link, url }],
  });
}

export function resetLetter(language: Language, url: string): Letter {
  const { subject, paragraphs, link } = TEXTS[language].reset;
  return render(language, {
    subject,
    paragraphs: [...paragraphs],
    sections: [],
    links: [{ label: link, url }],
  });
}

export type DigestContent = {
  reminders: readonly Reminder[];
  updates: readonly FeedEntry[];
  // F12 (specs/015-multiple-families/plan.md, R-9): задана, если у получателя несколько семей.
  family?: Family | null;
};

export function digestLetter(
  language: Language,
  appUrl: string,
  { reminders, updates, family }: DigestContent,
): Letter {
  const texts = TEXTS[language].digest;
  // Страница откроет семью письма, даже если в приложении открыта другая.
  const page = (path: string) => `${appUrl}${path}${family ? `?family=${family.id}` : ''}`;
  const wishlistLinks = (wishlists: readonly { id: string; title: string }[]): Link[] =>
    wishlists.map(({ id, title }) => ({ label: isolate(title), url: page(`/shared/${id}`) }));
  const sections: Section[] = [
    {
      title: texts.reminders,
      items: reminders.map((reminder) => ({
        text: reminderText(language, reminder),
        links: wishlistLinks(reminder.wishlists),
      })),
    },
    {
      title: texts.updates,
      items: updates.slice(0, UPDATES_MAX).map((entry) => ({
        text: updateText(language, entry),
        links: wishlistLinks(entry.wishlists),
      })),
    },
  ];

  return render(language, {
    subject: reminders.length > 0 ? texts.reminderSubject : texts.updateSubject,
    paragraphs: family ? [`${texts.family}: ${quote(language, family.name)}`] : [],
    sections: sections.filter(({ items }) => items.length > 0),
    links: [
      ...(updates.length > 0 ? [{ label: texts.feed, url: page('/feed') }] : []),
      { label: texts.settings, url: page('/settings') },
    ],
  });
}
