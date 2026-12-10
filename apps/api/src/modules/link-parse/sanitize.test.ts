import { linkParseResultSchema } from '@family-wishlist/shared';
import { describe, expect, it } from 'vitest';

import type { PageMetadata } from './extract.js';
import { sanitize, toPlainText } from './sanitize.js';

// F3 T031: санитизация и границы полей (specs/004-link-parsing/research.md, R-15, R-16;
// spec.md FR-022…FR-025, AC-7, US2 сценарий 3; находки L-5, M-3).
//
// Интерфейс модуля (реализует T043):
//   toPlainText(value: string, maxLength: number): string | null
//     — шаги R-15: (2) повторный разбор `htmlparser2` с `decodeEntities: false`, только текст,
//       без текста <script>, <style>, <noscript>, <template>; (3) удаление U+0000…U+001F,
//       U+007F…U+009F, затем символов FR-043 F5 (`stripInvisible`) вместо `\p{Cf}` F3;
//       (4) пробелы схлопываются, края обрезаются; (5) обрезка до `maxLength` единиц UTF-16,
//       одиночный суррогат в конце отбрасывается; (6) пусто → null.
//   sanitize(metadata: PageMetadata, pageUrl: URL): ParsedFields
//     — первый кандидат каждого поля, прошедший проверки R-15; `pageUrl` — итоговый адрес
//       страницы после редиректов (относительная картинка, домен магазина).
//   interface ParsedFields {
//     title: string | null;     // ≤ 200, проходит wishTitleSchema
//     price: string | null;     // формат WishPrice без нормализации; null вместе с currency
//     currency: string | null;  // из CURRENCY_CODES; null вместе с price
//     imageUrl: string | null;  // проходит isAllowedImageUrl
//     siteName: string | null;  // og:site_name после toPlainText(…, 100)
//     store: string;            // siteName, иначе домен pageUrl (R-16)
//   }
//
// F5 T060: шаг 3 меняет спека F5 (specs/006-wishlist-access/spec.md FR-046, US6 сценарий 4,
// ✅ Q-63; research.md R-16; contracts/api.md, «Невидимые символы»). Ожидание F3 «U+200C, U+200D
// удаляются» (класс `\p{Cf}`) заменено решением FR-046: U+200C, U+200D, U+00AD сохраняются,
// прочие символы `Cf` вне набора FR-043 разбор больше не удаляет. Проверка не ослаблена (C11,
// C16): каждый символ FR-043 и управляющие C0, C1 по-прежнему удаляются, ожидание сохранения
// проверяется явно.
//
// Данные вымышленные (C14).

// Невидимые и управляющие символы — кодом: в исходнике их не видно.
const ch = (code: number): string => String.fromCodePoint(code);

const PAGE_URL = new URL('https://www.shop.test/catalog/item/1?ref=a');
const EMPTY: PageMetadata = { titles: [], prices: [], images: [], siteNames: [] };

function only(metadata: Partial<PageMetadata>, pageUrl: URL = PAGE_URL) {
  return sanitize({ ...EMPTY, ...metadata }, pageUrl);
}

describe('F3 T031 R-15: toPlainText', () => {
  it('AC-7, FR-022: <b>Наушники</b><script>alert(1)</script> → «Наушники»', () => {
    expect(toPlainText('<b>Наушники</b><script>alert(1)</script>', 200)).toBe('Наушники');
  });

  it.each([
    ['script', '<script>alert(1)</script>'],
    ['style', '<style>body{color:red}</style>'],
    ['noscript', '<noscript>Включите JavaScript</noscript>'],
    ['template', '<template><p>Шаблон</p></template>'],
  ])('R-15: текст <%s> отбрасывается', (_tag, markup) => {
    expect(toPlainText(`Чайник ${markup} белый`, 200)).toBe('Чайник белый');
  });

  it('R-15: атрибуты и теги удаляются, текст остаётся', () => {
    expect(
      toPlainText(
        '<a href="https://evil.test" onclick="x()">Ссылка</a> <img src=x onerror=alert(1)>',
        200,
      ),
    ).toBe('Ссылка');
  });

  it('L-5: второй проход не декодирует сущности — «&lt;b&gt;» не становится тегом', () => {
    // Значение после первого декодирования разборщиком: исходный content — «&amp;lt;b&amp;gt;».
    const result = toPlainText('&lt;b&gt;Жирный&lt;/b&gt;', 200);

    expect(result).not.toContain('<');
    expect(result).not.toContain('>');
    expect(result).toContain('Жирный');
  });

  it('L-5: «&amp;» после первого декодирования остаётся «&»', () => {
    expect(toPlainText('Чай & кофе', 200)).toBe('Чай & кофе');
  });

  it.each([
    ['U+0000', ch(0x0000)],
    ['U+0001', ch(0x0001)],
    ['U+001F', ch(0x001f)],
    ['U+007F', ch(0x007f)],
    ['U+0085', ch(0x0085)],
    ['U+009F', ch(0x009f)],
    ['U+202E RLO', ch(0x202e)],
    ['U+061C ALM', ch(0x061c)],
    ['U+200B', ch(0x200b)],
    ['U+2060', ch(0x2060)],
    ['U+2064', ch(0x2064)],
    ['U+FEFF', ch(0xfeff)],
    ['U+E0001', ch(0xe0001)],
  ])('R-15, L-5: %s удаляется', (_name, char) => {
    expect(toPlainText(`Чай${char}ник`, 200)).toBe('Чайник');
  });

  // F5 T060, FR-046: каждый одиночный символ набора FR-043 и границы каждого диапазона.
  it.each([
    ['U+061C', 0x061c],
    ['U+200B', 0x200b],
    ['U+200E', 0x200e],
    ['U+200F', 0x200f],
    ['U+202A', 0x202a],
    ['U+202E', 0x202e],
    ['U+2060', 0x2060],
    ['U+2064', 0x2064],
    ['U+2066', 0x2066],
    ['U+2069', 0x2069],
    ['U+FEFF', 0xfeff],
    ['U+E0000', 0xe0000],
    ['U+E007F', 0xe007f],
  ])('F5 T060 FR-046, R-16: символ FR-043 %s удаляется', (_name, code) => {
    expect(toPlainText(`Чай${ch(code)}ник`, 200)).toBe('Чайник');
  });

  it.each([
    ['U+200C ZWNJ', 0x200c],
    ['U+200D ZWJ', 0x200d],
    ['U+00AD мягкий перенос', 0x00ad],
  ])(
    'F5 T060 FR-046, FR-044, US6 сценарий 4: %s сохраняется (заменяет ожидание F3 по решению FR-046)',
    (_name, code) => {
      expect(toPlainText(`Чай${ch(code)}ник`, 200)).toBe(`Чай${ch(code)}ник`);
    },
  );

  it.each([
    ['U+0600', 0x0600],
    ['U+180E', 0x180e],
    ['U+FFF9', 0xfff9],
  ])('F5 T060 FR-046, R-16: символ Cf вне набора FR-043 %s больше не удаляется', (_name, code) => {
    expect(toPlainText(`Чай${ch(code)}ник`, 200)).toBe(`Чай${ch(code)}ник`);
  });

  it('F5 T060 FR-046, AC-18: эмодзи «семья» (U+200D внутри) сохраняется без изменений', () => {
    const family = `${ch(0x1f468)}${ch(0x200d)}${ch(0x1f469)}${ch(0x200d)}${ch(0x1f467)}`;

    expect(toPlainText(`Семья ${family}`, 200)).toBe(`Семья ${family}`);
  });

  it('F5 T060 FR-046: управляющие C0 и C1 удаляются, как в F3, вместе с символами FR-043', () => {
    expect(toPlainText(`A${ch(0x01)}${ch(0x202e)}B${ch(0x9f)}${ch(0x200b)}C`, 200)).toBe('ABC');
  });

  it('R-15: последовательности пробельных символов — один пробел, края обрезаются', () => {
    expect(toPlainText(`  Наушники \n\t  Sony ${ch(0xa0)} WH  `, 200)).toBe('Наушники Sony WH');
  });

  it('R-15, FR-023: обрезка до предела по единицам UTF-16', () => {
    expect(toPlainText('а'.repeat(250), 200)).toBe('а'.repeat(200));
    expect(toPlainText('м'.repeat(150), 100)).toBe('м'.repeat(100));
  });

  it('R-15: одиночный суррогат в конце после обрезки отбрасывается', () => {
    // 199 символов + эмодзи из двух единиц UTF-16: обрезка по 200 разрывает пару.
    const result = toPlainText(`${'а'.repeat(199)}😀хвост`, 200);

    expect(result).toBe('а'.repeat(199));
  });

  it('R-15: пара суррогатов целиком в пределе сохраняется', () => {
    expect(toPlainText(`${'а'.repeat(198)}😀хвост`, 200)).toBe(`${'а'.repeat(198)}😀`);
  });

  it.each([
    ['пустая строка', ''],
    ['только пробелы', '   \n\t '],
    ['только теги', '<b></b><i></i>'],
    ['только скрипт', '<script>alert(1)</script>'],
    ['только невидимые символы', `${ch(0x200b)}${ch(0x202e)}${ch(0xfeff)}`],
  ])('R-15, Edge Cases: %s → поле не найдено (null)', (_title, value) => {
    expect(toPlainText(value, 200)).toBeNull();
  });
});

describe('F3 T031 R-15: название', () => {
  it('FR-022: название без тегов и текста скрипта', () => {
    expect(only({ titles: ['<b>Наушники</b><script>alert(1)</script>'] }).title).toBe('Наушники');
  });

  it('FR-023: название обрезается до 200 символов', () => {
    expect(only({ titles: ['н'.repeat(300)] }).title).toBe('н'.repeat(200));
  });

  it('R-14, R-15: пустое после очистки название — следующий источник', () => {
    expect(only({ titles: ['<script>x</script>', '  ', 'Название OG'] }).title).toBe('Название OG');
  });

  it('Edge Cases: нет годного названия — null', () => {
    expect(only({ titles: ['<b></b>'] }).title).toBeNull();
  });
});

describe('F3 T031 R-15, FR-024: цена и валюта', () => {
  it.each([
    ['строка', '34990', '34990'],
    ['строка с пробелами по краям', '  34990  ', '34990'],
    ['строка с двумя знаками', '12990.50', '12990.50'],
    ['строка с одним знаком', '1999.9', '1999.9'],
    ['число JSON', 1999, '1999'],
    ['дробное число JSON', 1999.9, '1999.9'],
    ['ноль', '0', '0'],
  ])('FR-024: цена — %s → %s, без округления', (_title, price, expected) => {
    const result = only({ prices: [{ price, currency: 'RUB' }] });

    expect(result.price).toBe(expected);
    expect(result.currency).toBe('RUB');
  });

  it.each([
    ['«1 999»', '1 999'],
    ['«1,5»', '1,5'],
    ['«1e3»', '1e3'],
    ['«1.005»', '1.005'],
    ['отрицательная', '-1'],
    ['больше 999 999 999', '1000000000'],
    ['пустая', ''],
    ['число JSON с экспонентой', 1e21],
    ['число JSON с тремя знаками', 1.005],
    ['NaN', Number.NaN],
  ])('FR-024: цена %s → цена и валюта пусты', (_title, price) => {
    const result = only({ prices: [{ price, currency: 'RUB' }] });

    expect(result.price).toBeNull();
    expect(result.currency).toBeNull();
  });

  it('R-15: валюта — обрезка пробелов и верхний регистр', () => {
    const result = only({ prices: [{ price: '100', currency: '  usd ' }] });

    expect(result.price).toBe('100');
    expect(result.currency).toBe('USD');
  });

  it.each([
    ['вне списка', 'XYZ'],
    ['символ', '₽'],
    ['пустая', ''],
    ['название', 'рубль'],
  ])('FR-024: валюта %s → цена и валюта пусты', (_title, currency) => {
    const result = only({ prices: [{ price: '100', currency }] });

    expect(result.price).toBeNull();
    expect(result.currency).toBeNull();
  });

  it('FR-024: негодная пара — следующий источник целиком, без смешения', () => {
    const result = only({
      prices: [
        { price: '100', currency: 'XYZ' },
        { price: '1,5', currency: 'EUR' },
        { price: '200', currency: 'USD' },
      ],
    });

    expect(result.price).toBe('200');
    expect(result.currency).toBe('USD');
  });
});

describe('F3 T031 R-15, FR-025, M-3: картинка', () => {
  it('FR-025: абсолютный адрес https — как есть', () => {
    expect(only({ images: ['https://img.shop.test/a.jpg?w=600'] }).imageUrl).toBe(
      'https://img.shop.test/a.jpg?w=600',
    );
  });

  it('FR-025: относительный адрес разрешается от итогового адреса страницы', () => {
    expect(only({ images: ['/img/a.jpg'] }).imageUrl).toBe('https://www.shop.test/img/a.jpg');
    expect(only({ images: ['b.jpg'] }).imageUrl).toBe('https://www.shop.test/catalog/item/b.jpg');
    expect(only({ images: ['//cdn.shop.test/c.jpg'] }).imageUrl).toBe(
      'https://cdn.shop.test/c.jpg',
    );
  });

  it('FR-025: относительный адрес на странице http: — картинки нет', () => {
    expect(only({ images: ['/img/a.jpg'] }, new URL('http://shop.test/p')).imageUrl).toBeNull();
  });

  it.each([
    ['http:', 'http://img.shop.test/a.jpg'],
    ['длиннее 2048', `https://img.shop.test/${'a'.repeat(2048)}.jpg`],
    ['адрес IPv4', 'https://10.0.0.1/a.jpg'],
    ['адрес IPv4 в форме 0x7f000001', 'https://0x7f000001/a.jpg'],
    ['адрес IPv6', 'https://[2001:4860::8888]/a.jpg'],
    ['*.local', 'https://printer.local/a.jpg'],
    ['localhost.', 'https://localhost./a.jpg'],
    ['localhost', 'https://localhost/a.jpg'],
    ['*.internal', 'https://api.internal/a.jpg'],
    ['имя без точки', 'https://postgres/a.jpg'],
    ['учётные данные', 'https://user:pass@img.shop.test/a.jpg'],
    ['явный порт', 'https://img.shop.test:8443/a.jpg'],
    ['data:', 'data:image/png;base64,AAAA'],
    ['javascript:', 'javascript:alert(1)'],
  ])('M-3, FR-025: %s → следующий источник', (_title, bad) => {
    const result = only({ images: [bad, 'https://img.shop.test/ok.jpg'] });

    expect(result.imageUrl).toBe('https://img.shop.test/ok.jpg');
  });

  it('FR-025: ни одного годного адреса — null', () => {
    expect(
      only({ images: ['http://img.shop.test/a.jpg', 'https://10.0.0.1/a.jpg'] }).imageUrl,
    ).toBeNull();
  });
});

describe('F3 T031 R-16, FR-013: магазин', () => {
  it('R-16: магазин — og:site_name после очистки', () => {
    const result = only({ siteNames: [`  <b>Магазин</b>${ch(0x202e)}  `] });

    expect(result.siteName).toBe('Магазин');
    expect(result.store).toBe('Магазин');
  });

  it('FR-023: og:site_name обрезается до 100 символов', () => {
    const result = only({ siteNames: ['м'.repeat(150)] });

    expect(result.store).toBe('м'.repeat(100));
  });

  it('R-16: пустой после очистки og:site_name — домен итогового адреса', () => {
    const result = only({ siteNames: ['<script>x</script>'] });

    expect(result.siteName).toBeNull();
    expect(result.store).toBe('shop.test');
  });

  it.each([
    ['без www.', 'https://www.shop.test/p', 'shop.test'],
    ['без www. в верхнем регистре имени', 'https://WWW.Shop.Test/p', 'shop.test'],
    ['www только в начале', 'https://shop.www.test/p', 'shop.www.test'],
    ['без завершающей точки', 'https://shop.test./p', 'shop.test'],
    ['без порта', 'http://shop.test:8080/p', 'shop.test'],
    ['адрес IPv4', 'http://127.0.0.1:3000/p', '127.0.0.1'],
    ['адрес IPv6 без скобок', 'http://[2001:4860::8888]/p', '2001:4860::8888'],
    ['punycode → Unicode', 'https://xn--80aswg.xn--p1ai/p', 'сайт.рф'],
    ['www. + punycode', 'https://www.xn--80aswg.xn--p1ai/p', 'сайт.рф'],
  ])('R-16: домен %s', (_title, pageUrl, store) => {
    const result = only({}, new URL(pageUrl));

    expect(result.siteName).toBeNull();
    expect(result.store).toBe(store);
  });

  it('R-16: домен длиннее 100 символов обрезается до 100', () => {
    const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.test`;
    const result = only({}, new URL(`https://${host}/p`));

    expect(result.store).toBe(host.slice(0, 100));
  });
});

describe('F5 T060 FR-046: название и магазин разбора (US6 сценарий 4, ✅ Q-63)', () => {
  const KEPT = `${ch(0x200c)}${ch(0x200d)}${ch(0x00ad)}`;

  it('F5 T060 FR-046: символы FR-043 в названии удаляются; U+200C, U+200D, U+00AD сохраняются', () => {
    const result = only({ titles: [`На${ch(0x202e)}уш${ch(0xfeff)}ники${KEPT} Sony`] });

    expect(result.title).toBe(`Наушники${KEPT} Sony`);
  });

  it('F5 T060 FR-046: символы FR-043 в магазине удаляются; U+200C, U+200D, U+00AD сохраняются', () => {
    const result = only({ siteNames: [`Ма${ch(0x2066)}га${ch(0xe0001)}зин${KEPT}`] });

    expect(result.siteName).toBe(`Магазин${KEPT}`);
    expect(result.store).toBe(`Магазин${KEPT}`);
  });

  it('F5 T060 FR-046: результат с сохранёнными символами проходит linkParseResultSchema без изменений', () => {
    const fields = only({
      titles: [`Чай${ch(0x200b)}ник${ch(0x00ad)}`],
      siteNames: [`Shop${ch(0x200c)}`],
    });
    const result = {
      status: 'partial',
      title: fields.title,
      price: null,
      currency: null,
      imageUrl: null,
      store: fields.store,
    };

    expect(fields.title).toBe(`Чайник${ch(0x00ad)}`);
    expect(fields.store).toBe(`Shop${ch(0x200c)}`);
    const parsed = linkParseResultSchema.safeParse(result);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ title: fields.title, store: fields.store });
  });
});

describe('F3 T031 R-15: результат проходит контракт W-6', () => {
  it('FR-022, R-4: поля полного разбора проходят linkParseResultSchema', () => {
    const fields = only({
      titles: [`<i>Наушники</i>${ch(0x200b)} Sony`],
      prices: [{ price: 34990, currency: 'rub' }],
      images: ['/img/a.jpg'],
      siteNames: [`Shop${ch(0x07)}`],
    });

    expect(fields).toEqual({
      title: 'Наушники Sony',
      price: '34990',
      currency: 'RUB',
      imageUrl: 'https://www.shop.test/img/a.jpg',
      siteName: 'Shop',
      store: 'Shop',
    });
    const result = {
      status: 'success',
      title: fields.title,
      price: fields.price,
      currency: fields.currency,
      imageUrl: fields.imageUrl,
      store: fields.store,
    };
    expect(linkParseResultSchema.safeParse(result).success).toBe(true);
  });
});
