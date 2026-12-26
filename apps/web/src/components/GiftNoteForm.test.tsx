import {
  GIFT_NOTE_RECIPIENTS_MAX,
  type GiftNote,
  type GiftNoteInput,
  type GiftNoteRecipientsResponse,
} from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import i18n from '../i18n';
import { jsonResponse, renderWithProviders, type FetchHandlers } from '../test/render';
import { clear, click, descriptionOf, paste, press, type } from '../test/user';
import { GiftNoteForm } from './GiftNoteForm';

// F16 T005: specs/016-gift-notes/spec.md, US1 и US2.

const MISHA = '00000000-0000-4000-8000-0000000000a1';
const LISA = '00000000-0000-4000-8000-0000000000a2';
const URL = 'https://shop.example.test/ski';
const SUGGESTIONS: GiftNoteRecipientsResponse = {
  members: [
    { profileId: MISHA, displayName: 'Миша' },
    { profileId: LISA, displayName: 'Лиза' },
  ],
  names: [
    { id: '00000000-0000-4000-8000-0000000000b1', name: 'Коллега Оля' },
    { id: '00000000-0000-4000-8000-0000000000b2', name: 'миша' },
  ],
};
const IMAGE = 'https://cdn.example.test/ski.jpg';
const parsedTitle = (title: string | null, imageUrl: string | null = null) => ({
  status: title !== null && imageUrl !== null ? 'success' : 'partial',
  title,
  price: null,
  currency: null,
  imageUrl,
  store: 'shop.example.test',
});

function setup({
  handlers = {},
  initial,
  suggestions = SUGGESTIONS,
  onSubmit = vi.fn<(input: GiftNoteInput) => Promise<unknown>>(() => Promise.resolve()),
}: {
  handlers?: FetchHandlers;
  initial?: GiftNote;
  suggestions?: GiftNoteRecipientsResponse;
  onSubmit?: ReturnType<typeof vi.fn<(input: GiftNoteInput) => Promise<unknown>>>;
} = {}) {
  const { fetchMock } = renderWithProviders(
    <GiftNoteForm {...(initial ? { initial } : {})} onSubmit={onSubmit} />,
    {
      handlers: {
        'GET /api/gift-notes/recipients': () => jsonResponse(200, suggestions),
        ...handlers,
      },
    },
  );
  return { onSubmit, fetchMock };
}

const field = () => screen.getByRole('combobox', { name: 'Кому' });
const options = () => screen.queryAllByRole('option').map((item) => item.textContent);
const chosen = () => {
  const list = screen.queryByRole('list', { name: 'Выбрано' });
  return list
    ? within(list)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('bdi')?.textContent)
    : [];
};
const valueOf = (element: HTMLElement) => (element as HTMLInputElement).value;
const save = () => screen.getByRole('button', { name: 'Сохранить идею' });
const title = () => screen.getByRole('textbox', { name: 'Название' });
async function openSuggestions() {
  click(field());
  await screen.findByRole('option', { name: 'Миша в семье' });
}

describe('F16 форма идеи', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('US1.1, AC-1: вставка ссылки заполняет пустое название', async () => {
    const parse = vi.fn(() => jsonResponse(200, parsedTitle('Лыжи беговые')));
    setup({ handlers: { 'POST /api/wishes/parse': parse } });
    paste(screen.getByRole('textbox', { name: 'Ссылка на товар' }), 'shop.example.test/ski');

    await waitFor(() => {
      expect(valueOf(title())).toBe('Лыжи беговые');
    });
    expect(valueOf(screen.getByRole('textbox', { name: 'Ссылка на товар' }))).toBe(URL);
    fireEvent.blur(screen.getByRole('textbox', { name: 'Ссылка на товар' }));
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('US1.1: введённое название разбор не меняет', async () => {
    let respond: ((response: Response) => void) | undefined;
    setup({
      handlers: {
        'POST /api/wishes/parse': () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      },
    });
    paste(screen.getByRole('textbox', { name: 'Ссылка на товар' }), URL);
    expect(screen.getByText('Заполняем по ссылке…')).toBeTruthy();
    type(title(), 'Моё');
    respond?.(jsonResponse(200, parsedTitle('Лыжи беговые')));

    await waitFor(() => {
      expect(screen.queryByText('Заполняем по ссылке…')).toBeNull();
    });
    expect(valueOf(title())).toBe('Моё');
  });

  it('US1.2: разбор не удался — ссылка остаётся, просьба заполнить вручную', async () => {
    setup({
      handlers: { 'POST /api/wishes/parse': () => jsonResponse(200, { status: 'failed' }) },
    });
    paste(screen.getByRole('textbox', { name: 'Ссылка на товар' }), URL);
    expect(
      await screen.findByText('Не удалось заполнить по ссылке. Заполните поля вручную.'),
    ).toBeTruthy();
    expect(valueOf(screen.getByRole('textbox', { name: 'Ссылка на товар' }))).toBe(URL);
  });

  it('US1.4: пустые название и «Кому» — ошибки под полями, фокус на первое, запроса нет', () => {
    const { onSubmit } = setup();
    click(save());
    expect(descriptionOf(title())).toBe('Введите название.');
    expect(document.activeElement).toBe(title());
    expect(descriptionOf(field())).toMatch(/^Укажите, кому подарить\./);

    type(title(), 'Лыжи');
    click(save());
    expect(document.activeElement).toBe(field());
    // Над полем: под ним ошибку закрыл бы список подсказок.
    expect(screen.getByText('Укажите, кому подарить.').compareDocumentPosition(field())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('US2.1, US2.2: подсказки — семья и прежние имена без повтора; поиск без учёта регистра; выбранного нет', async () => {
    setup();
    await openSuggestions();
    expect(options()).toEqual(['Миша в семье', 'Лиза в семье', 'Коллега Оля']);

    type(field(), 'ОЛ');
    expect(options()).toEqual(['Коллега Оля', 'Добавить «ОЛ»']);
    click(screen.getByRole('option', { name: 'Коллега Оля' }));
    expect(chosen()).toEqual(['Коллега Оля']);
    expect(valueOf(field())).toBe('');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('listbox')).toBeNull();

    click(field());
    expect(options()).toEqual(['Миша в семье', 'Лиза в семье']);
  });

  it('US2.3, US2.4: Enter, запятая и «Добавить»; единственный член семьи с именем — он сам', async () => {
    const { onSubmit } = setup();
    await openSuggestions();
    type(field(), 'Петя');
    press('Enter');
    type(field(), 'Тётя Зоя, миша,Вася');
    click(screen.getByRole('option', { name: 'Добавить «Вася»' }));
    expect(chosen()).toEqual(['Петя', 'Тётя Зоя', 'Миша', 'Вася']);
    expect(onSubmit).not.toHaveBeenCalled();

    type(field(), 'петя');
    press('Enter');
    expect(chosen()).toHaveLength(4);
  });

  it('US2.4: два члена семьи с одним именем — введённое остаётся текстом', async () => {
    const { onSubmit } = setup({
      suggestions: {
        members: [
          { profileId: MISHA, displayName: 'Миша' },
          { profileId: LISA, displayName: 'Миша' },
        ],
        names: [],
      },
    });
    click(field());
    await waitFor(() => {
      expect(options()).toHaveLength(2);
    });
    type(field(), 'Миша');
    press('Enter');
    type(title(), 'Лыжи');
    click(save());
    expect(onSubmit.mock.calls[0]?.[0].recipients).toEqual([{ name: 'Миша' }]);
  });

  it('US2.5, AC-2: отправка с невыбранным текстом — он становится получателем', async () => {
    const { onSubmit } = setup();
    type(title(), 'Лыжи');
    await openSuggestions();
    click(screen.getByRole('option', { name: 'Миша в семье' }));
    type(field(), 'Оля');
    click(save());

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      title: 'Лыжи',
      description: null,
      url: null,
      imageUrl: null,
      recipients: [{ profileId: MISHA }, { name: 'Оля' }],
    });
  });

  it('US2.8: стрелки, Enter, Escape, Backspace', async () => {
    setup();
    await openSuggestions();
    expect(field().hasAttribute('aria-activedescendant')).toBe(false);
    press('ArrowDown');
    press('ArrowDown');
    expect(field().getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Лиза в семье' }).id,
    );
    press('Enter');
    expect(chosen()).toEqual(['Лиза']);

    press('ArrowUp');
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('Коллега Оля');
    press('Escape');
    expect(field().getAttribute('aria-expanded')).toBe('false');

    press('Backspace');
    expect(chosen()).toEqual([]);
    expect(screen.getByText('Убрано: Лиза')).toBeTruthy();
  });

  it('US2.8: Enter в пустом поле без активной подсказки отправляет форму; Enter в IME — нет', () => {
    const { onSubmit } = setup();
    type(title(), 'Лыжи');
    type(field(), 'Оля');
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(chosen()).toEqual([]);
    press('Enter');
    expect(onSubmit).not.toHaveBeenCalled();
    press('Enter');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('«Убрать»: получатель исчезает, фокус — в поле', () => {
    setup();
    type(field(), 'Оля');
    press('Enter');
    type(field(), 'Петя');
    press('Enter');
    click(screen.getByRole('button', { name: 'Убрать: Оля' }));
    expect(chosen()).toEqual(['Петя']);
    expect(document.activeElement).toBe(field());
  });

  it('FR-002: длинное имя и 21-й получатель — ошибка, текст остаётся в поле', () => {
    const { onSubmit } = setup();
    paste(field(), `${'я'.repeat(81)}`);
    press('Enter');
    expect(descriptionOf(field())).toMatch(/^Имя должно быть от 1 до 80 символов\./);
    expect(valueOf(field())).toBe('я'.repeat(81));

    clear(field());
    const many = Array.from({ length: GIFT_NOTE_RECIPIENTS_MAX }, (_, index) => `Имя ${index}`);
    paste(field(), `${many.join(',')},`);
    expect(chosen()).toEqual(many);
    type(title(), 'Лыжи');
    type(field(), 'Лишний');
    click(save());
    expect(descriptionOf(field())).toMatch(/^Можно указать не больше 20 получателей\./);
    expect(valueOf(field())).toBe('Лишний');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('US2.3: ошибка в списке через запятую — добавленное имя в тексте не остаётся', () => {
    setup();
    const long = 'я'.repeat(81);
    paste(field(), `Оля,${long},Пе`);
    expect(chosen()).toEqual(['Оля']);
    expect(valueOf(field())).toBe(`${long}, Пе`);
  });

  it('US2.8: подсказки пришли после выбора стрелкой — Enter выбирает то, что было активно', async () => {
    let respond: ((response: Response) => void) | undefined;
    setup({
      handlers: {
        'GET /api/gift-notes/recipients': () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      },
    });
    type(field(), 'Ми');
    press('ArrowDown');
    respond?.(jsonResponse(200, SUGGESTIONS));
    await screen.findByRole('option', { name: 'Миша в семье' });
    press('Enter');
    expect(chosen()).toEqual(['Ми']);
  });

  it('Edge Cases: отказ API на recipients — ошибка у поля; предел идей — ошибка формы', async () => {
    const onSubmit = vi
      .fn<(input: GiftNoteInput) => Promise<unknown>>()
      .mockRejectedValueOnce(
        new ApiError('VALIDATION_ERROR', 400, [{ path: 'recipients', code: 'custom' }]),
      )
      .mockRejectedValueOnce(new ApiError('GIFT_NOTE_LIMIT_REACHED', 409));
    setup({ onSubmit });
    type(title(), 'Лыжи');
    type(field(), 'Оля');
    click(save());
    expect(await screen.findByText(/^Кого-то из получателей больше нет/)).toBeTruthy();
    expect(document.activeElement).toBe(field());

    click(save());
    expect(await screen.findByText(/^Можно хранить не больше 200 идей/)).toBeTruthy();
  });

  it('US1.5: изменение начинается с данных идеи, ссылка заново не разбирается', () => {
    const { onSubmit } = setup({
      initial: {
        id: '00000000-0000-4000-8000-0000000000c1',
        title: 'Лыжи',
        description: 'Беговые',
        url: URL,
        imageUrl: IMAGE,
        recipients: [
          { profileId: MISHA, name: 'Миша' },
          { profileId: null, name: 'Оля' },
        ],
        createdAt: '2026-12-26T10:00:00.000Z',
      },
    });
    clear(title());
    click(screen.getByRole('textbox', { name: 'Ссылка на товар' }));
    type(title(), 'Санки');
    click(save());
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      title: 'Санки',
      description: 'Беговые',
      url: URL,
      imageUrl: IMAGE,
      recipients: [{ profileId: MISHA }, { name: 'Оля' }],
    });
  });

  const linkField = () => screen.getByRole('textbox', { name: 'Ссылка на товар' });
  const images = () => [...document.querySelectorAll('img')].map((item) => item.src);
  const findImage = () => screen.queryByRole('button', { name: 'Найти картинку' });
  const removeImage = () => screen.getByRole('button', { name: 'Убрать картинку' });
  const withoutImage: GiftNote = {
    id: '00000000-0000-4000-8000-0000000000c1',
    title: 'Лыжи',
    description: null,
    url: URL,
    imageUrl: null,
    recipients: [{ profileId: null, name: 'Оля' }],
    createdAt: '2026-12-26T10:00:00.000Z',
  };

  it('US1.6, AC-9: картинка по ссылке сохраняется, в том числе при введённом названии', async () => {
    const { onSubmit } = setup({
      handlers: {
        'POST /api/wishes/parse': () => jsonResponse(200, parsedTitle('Лыжи беговые', IMAGE)),
      },
    });
    type(title(), 'Моё');
    paste(linkField(), URL);
    expect(findImage()).toBeNull();
    await waitFor(() => {
      expect(images()).toEqual([IMAGE]);
    });
    expect(document.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(valueOf(title())).toBe('Моё');
    type(field(), 'Оля');
    click(save());
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ url: URL, imageUrl: IMAGE });
  });

  it('US1.6: «Убрать картинку» — фокус на названии, картинка не сохраняется, ссылка остаётся', () => {
    const { onSubmit } = setup({ initial: { ...withoutImage, imageUrl: IMAGE } });
    click(removeImage());
    expect(images()).toEqual([]);
    expect(document.activeElement).toBe(title());
    click(save());
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ url: URL, imageUrl: null });
  });

  it('US1.6: ссылка сменилась — картинки прежней нет, в том числе при отправке без ухода из поля', () => {
    const parse = vi.fn(() => jsonResponse(200, { status: 'failed' }));
    const { onSubmit } = setup({
      initial: { ...withoutImage, imageUrl: IMAGE },
      handlers: { 'POST /api/wishes/parse': parse },
    });
    clear(linkField());
    type(linkField(), 'https://shop.example.test/sled');
    press('Enter');
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://shop.example.test/sled',
      imageUrl: null,
    });
    fireEvent.blur(linkField());
    expect(images()).toEqual([]);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('US1.7: «Найти картинку» у прежней идеи: не нашлась — сообщение; нашлась — фокус на «Убрать»', async () => {
    const parse = vi
      .fn<() => Response>()
      .mockReturnValueOnce(jsonResponse(200, parsedTitle('Другое')))
      .mockReturnValueOnce(jsonResponse(200, parsedTitle('Другое', IMAGE)));
    setup({ initial: withoutImage, handlers: { 'POST /api/wishes/parse': parse } });
    expect(parse).not.toHaveBeenCalled();
    click(findImage() as HTMLElement);
    expect(screen.getByText('Ищем картинку…')).toBeTruthy();
    click(findImage() as HTMLElement);
    expect(await screen.findByText('Картинку по ссылке найти не удалось.')).toBeTruthy();
    expect(parse).toHaveBeenCalledTimes(1);

    click(findImage() as HTMLElement);
    await waitFor(() => {
      expect(images()).toEqual([IMAGE]);
    });
    expect(document.activeElement).toBe(removeImage());
    expect(valueOf(title())).toBe('Лыжи');
    expect(findImage()).toBeNull();
  });

  it('US1.7: без ссылки и при вводе ссылки «Найти картинку» нет (ревью R1)', () => {
    setup({ initial: { ...withoutImage, url: null } });
    expect(findImage()).toBeNull();
    type(linkField(), URL);
    expect(findImage()).toBeNull();
  });

  it('US1.7: название не менялось — его ошибка остаётся (ревью R3)', async () => {
    setup({
      initial: withoutImage,
      handlers: {
        'POST /api/wishes/parse': () => jsonResponse(200, parsedTitle('Другое', IMAGE)),
      },
    });
    paste(title(), 'я'.repeat(201));
    click(save());
    const error = descriptionOf(title());
    expect(error).toBeTruthy();
    click(findImage() as HTMLElement);
    await waitFor(() => {
      expect(images()).toEqual([IMAGE]);
    });
    expect(descriptionOf(title())).toBe(error);
  });

  it('US1.6: поздний ответ прежней ссылки картинку не ставит (ревью R4)', async () => {
    const answers: ((response: Response) => void)[] = [];
    const other = 'https://cdn.example.test/sled.jpg';
    setup({
      handlers: {
        'POST /api/wishes/parse': () =>
          new Promise<Response>((resolve) => {
            answers.push(resolve);
          }),
      },
    });
    paste(linkField(), URL);
    clear(linkField());
    paste(linkField(), 'https://shop.example.test/sled');
    expect(answers).toHaveLength(2);
    answers[1]?.(jsonResponse(200, parsedTitle('Санки', other)));
    await waitFor(() => {
      expect(images()).toEqual([other]);
    });
    answers[0]?.(jsonResponse(200, parsedTitle('Лыжи', IMAGE)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(images()).toEqual([other]);
    expect(valueOf(title())).toBe('Санки');
  });
});
