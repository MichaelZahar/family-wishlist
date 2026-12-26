import { describe, expect, it } from 'vitest';

import { extract, type PageMetadata } from './extract.js';

// F3 T030: извлечение метаданных (specs/004-link-parsing/research.md, R-14; spec.md FR-021,
// ✅ Q-F3-1).
//
// Интерфейс модуля (реализует T042):
//   extract(chunks: Iterable<string>): PageMetadata
//     — потоковый `Parser` `htmlparser2` (`write` на каждый кусок, затем `end`), без DOM.
//       Значения — сырые, после декодирования сущностей разборщиком; санитизация — sanitize.ts.
//   type PriceCandidate = { price: string | number; currency: string }
//     — пара из одного источника (FR-024); источник без цены или без валюты пары не даёт.
//       `price` — строка или число JSON как есть.
//   interface PageMetadata {
//     titles: string[];          // JSON-LD Product.name → og:title
//     prices: PriceCandidate[];  // JSON-LD Product.offers → product:price:* → og:price:*
//     images: string[];          // og:image:secure_url → og:image → og:image:url → JSON-LD Product.image
//     siteNames: string[];       // og:site_name
//   }
//     — кандидаты каждого поля в порядке приоритета R-14; внутри источника — порядок документа.
//       Первый кандидат, прошедший проверки R-15, выбирает sanitize.ts.
//   Пределы JSON-LD: ≤ 20 блоков, ≤ 512 КБ каждый, глубина обхода ≤ 8, узлов ≤ 10 000.
//
// Данные вымышленные (C14).

const EMPTY: PageMetadata = { titles: [], prices: [], images: [], siteNames: [] };

const meta = (property: string, content: string, attribute = 'property'): string =>
  `<meta ${attribute}="${property}" content="${content}">`;

const ldJson = (value: unknown): string =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

const page = (head: string, body = '<p>Страница</p>'): string =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

function run(html: string): PageMetadata {
  return extract([html]);
}

const PRODUCT = {
  '@context': 'https://schema.org',
  '@type': 'Product',
  name: 'Кофемолка из JSON-LD',
  image: 'https://img.shop.test/jsonld.jpg',
  offers: { '@type': 'Offer', price: '12990', priceCurrency: 'RUB' },
};

describe('F3 T030 R-14: источники полей и порядок', () => {
  it('R-14: название — JSON-LD Product.name раньше og:title, даже если og:title выше в документе', () => {
    const result = run(page(meta('og:title', 'Название OG') + ldJson(PRODUCT)));

    expect(result.titles).toEqual(['Кофемолка из JSON-LD', 'Название OG']);
  });

  it('R-14: цена — Product.offers → product:price:* → og:price:*, пары из одного источника', () => {
    const result = run(
      page(
        meta('og:price:amount', '300') +
          meta('og:price:currency', 'EUR') +
          meta('product:price:amount', '200') +
          meta('product:price:currency', 'USD') +
          ldJson(PRODUCT),
      ),
    );

    expect(result.prices).toEqual([
      { price: '12990', currency: 'RUB' },
      { price: '200', currency: 'USD' },
      { price: '300', currency: 'EUR' },
    ]);
  });

  it('FR-024: цена и валюта из разных источников пару не дают', () => {
    const result = run(
      page(meta('product:price:amount', '200') + meta('og:price:currency', 'EUR')),
    );

    expect(result.prices).toEqual([]);
  });

  it('R-14: Offer без price, с priceSpecification — пара из priceSpecification', () => {
    const result = run(
      page(
        ldJson({
          '@type': 'Product',
          name: 'Товар',
          offers: {
            '@type': 'Offer',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: 99.5,
              priceCurrency: 'USD',
            },
          },
        }),
      ),
    );

    expect(result.prices).toEqual([{ price: 99.5, currency: 'USD' }]);
  });

  it('R-14: offers — массив Offer, цена-число JSON остаётся числом', () => {
    const result = run(
      page(
        ldJson({
          '@type': 'Product',
          name: 'Товар',
          offers: [
            { '@type': 'Offer', price: 1999, priceCurrency: 'RUB' },
            { '@type': 'Offer', price: '2999', priceCurrency: 'RUB' },
          ],
        }),
      ),
    );

    expect(result.prices).toEqual([
      { price: 1999, currency: 'RUB' },
      { price: '2999', currency: 'RUB' },
    ]);
  });

  const range = { '@type': 'AggregateOffer', lowPrice: '100', priceCurrency: 'EUR' };
  const exact = { price: '150', currency: 'EUR' };
  const lowest = { price: '100', currency: 'EUR' };

  it.each([
    ['price в том же предложении', { ...range, price: '150' }],
    [
      'priceSpecification',
      { ...range, priceSpecification: { price: '150', priceCurrency: 'EUR' } },
    ],
    ['соседнее предложение', [range, { '@type': 'Offer', price: '150', priceCurrency: 'EUR' }]],
  ])('FR-056: точная цена раньше нижней: %s', (_, offers) => {
    expect(run(page(ldJson({ '@type': 'Product', offers }))).prices).toEqual([exact, lowest]);
  });

  it('FR-056: точная цена из meta раньше нижней цены диапазона', () => {
    const result = run(
      page(
        ldJson({ '@type': 'Product', offers: range }) +
          meta('product:price:amount', '150') +
          meta('product:price:currency', 'EUR'),
      ),
    );

    expect(result.prices).toEqual([exact, lowest]);
  });

  it('FR-056: lowPrice вне AggregateOffer не читается', () => {
    const offers = { ...range, '@type': 'Offer' };

    expect(run(page(ldJson({ '@type': 'Product', offers }))).prices).toEqual([]);
  });

  it('FR-056: диапазон без валюты цены не даёт', () => {
    const result = run(
      page(ldJson({ '@type': 'Product', offers: { '@type': 'AggregateOffer', lowPrice: 100 } })),
    );

    expect(result.prices).toEqual([]);
  });

  it('FR-056: AggregateOffer без price — нижняя цена диапазона', () => {
    const result = run(
      page(
        ldJson({
          '@type': 'Product',
          name: 'Товар',
          offers: {
            '@type': 'AggregateOffer',
            lowPrice: '100',
            highPrice: '200',
            priceCurrency: 'RUB',
          },
        }),
      ),
    );

    expect(result.titles).toEqual(['Товар']);
    expect(result.prices).toEqual([{ price: '100', currency: 'RUB' }]);
  });

  it('R-14: картинка — og:image:secure_url → og:image → og:image:url → Product.image', () => {
    const result = run(
      page(
        meta('og:image:url', 'https://img.shop.test/3.jpg') +
          meta('og:image', 'https://img.shop.test/2.jpg') +
          ldJson({ '@type': 'Product', name: 'Товар', image: 'https://img.shop.test/4.jpg' }) +
          meta('og:image:secure_url', 'https://img.shop.test/1.jpg'),
      ),
    );

    expect(result.images).toEqual([
      'https://img.shop.test/1.jpg',
      'https://img.shop.test/2.jpg',
      'https://img.shop.test/3.jpg',
      'https://img.shop.test/4.jpg',
    ]);
  });

  it.each([
    ['строка', 'https://img.shop.test/a.jpg', ['https://img.shop.test/a.jpg']],
    [
      'массив строк',
      ['https://img.shop.test/a.jpg', 'https://img.shop.test/b.jpg'],
      ['https://img.shop.test/a.jpg', 'https://img.shop.test/b.jpg'],
    ],
    [
      'ImageObject.url',
      { '@type': 'ImageObject', url: 'https://img.shop.test/a.jpg' },
      ['https://img.shop.test/a.jpg'],
    ],
    [
      'ImageObject.contentUrl',
      { '@type': 'ImageObject', contentUrl: 'https://img.shop.test/a.jpg' },
      ['https://img.shop.test/a.jpg'],
    ],
    [
      'массив ImageObject',
      [
        { '@type': 'ImageObject', url: 'https://img.shop.test/a.jpg' },
        'https://img.shop.test/b.jpg',
      ],
      ['https://img.shop.test/a.jpg', 'https://img.shop.test/b.jpg'],
    ],
  ])('R-14: Product.image — %s', (_title, image, expected) => {
    const result = run(page(ldJson({ '@type': 'Product', name: 'Товар', image })));

    expect(result.images).toEqual(expected);
  });

  it('R-14, FR-013: магазин — og:site_name', () => {
    const result = run(page(meta('og:site_name', 'Магазин')));

    expect(result).toEqual({ ...EMPTY, siteNames: ['Магазин'] });
  });

  it('R-14: ключ meta — в атрибуте property или name', () => {
    const result = run(
      page(meta('og:title', 'Название из name', 'name') + meta('og:site_name', 'Магазин', 'name')),
    );

    expect(result.titles).toEqual(['Название из name']);
    expect(result.siteNames).toEqual(['Магазин']);
  });

  it('R-14: сущности в content декодируются разборщиком один раз', () => {
    const result = run(
      page(meta('og:title', 'Чай &amp; кофе') + meta('og:site_name', '&amp;lt;b&amp;gt;')),
    );

    expect(result.titles).toEqual(['Чай & кофе']);
    expect(result.siteNames).toEqual(['&lt;b&gt;']);
  });
});

describe('F3 T030 FR-021, ✅ Q-F3-1: <title>, twitter:*, itemprop не читаются', () => {
  it('Q-F3-1: страница только с <title> — полей нет', () => {
    expect(run(page('<title>Только тег title</title>'))).toEqual(EMPTY);
  });

  it('Q-F3-1: twitter:title, twitter:image и микроданные itemprop — полей нет', () => {
    const result = run(
      page(
        '<title>Тег title</title>' +
          meta('twitter:title', 'Twitter', 'name') +
          meta('twitter:image', 'https://img.shop.test/t.jpg', 'name') +
          '<meta itemprop="name" content="Микроданные">' +
          '<meta itemprop="price" content="100"><meta itemprop="priceCurrency" content="RUB">',
        '<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Товар</span>' +
          '<img itemprop="image" src="https://img.shop.test/i.jpg"></div>',
      ),
    );

    expect(result).toEqual(EMPTY);
  });

  it('FR-021: страница без метаданных — полей нет', () => {
    expect(run(page('', '<h1>Без метаданных</h1>'))).toEqual(EMPTY);
  });
});

describe('F3 T030 R-14: JSON-LD — @graph, массивы, @type', () => {
  it('R-14: @graph с несколькими узлами — Product найден', () => {
    const result = run(
      page(
        ldJson({
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'WebPage', name: 'Страница' },
            { '@type': 'Organization', name: 'Организация' },
            { '@type': 'Product', name: 'Товар из графа', image: 'https://img.shop.test/g.jpg' },
          ],
        }),
      ),
    );

    expect(result.titles).toEqual(['Товар из графа']);
    expect(result.images).toEqual(['https://img.shop.test/g.jpg']);
  });

  it('R-14: массив узлов на верхнем уровне блока', () => {
    const result = run(
      page(
        ldJson([{ '@type': 'BreadcrumbList' }, { '@type': 'Product', name: 'Товар в массиве' }]),
      ),
    );

    expect(result.titles).toEqual(['Товар в массиве']);
  });

  it('R-14: Product внутри вложенного объекта', () => {
    const result = run(
      page(
        ldJson({
          '@type': 'WebPage',
          mainEntity: {
            '@type': 'ItemPage',
            about: { '@type': 'Product', name: 'Вложенный товар' },
          },
        }),
      ),
    );

    expect(result.titles).toEqual(['Вложенный товар']);
  });

  it.each([
    ['строкой', 'Product'],
    ['элементом массива', ['Thing', 'Product']],
    ['с префиксом schema:', 'schema:Product'],
    ['с префиксом https://schema.org/', 'https://schema.org/Product'],
    ['с префиксом http://schema.org/', 'http://schema.org/Product'],
  ])('R-14: @type %s', (_title, type) => {
    const result = run(page(ldJson({ '@type': type, name: 'Товар' })));

    expect(result.titles).toEqual(['Товар']);
  });

  it.each([
    ['другой тип', 'Organization'],
    ['похожее имя', 'ProductGroupX'],
    ['чужой словарь', 'https://example.test/Product'],
  ])('R-14: @type — %s, Product не найден', (_title, type) => {
    const result = run(page(ldJson({ '@type': type, name: 'Не товар' })));

    expect(result.titles).toEqual([]);
  });

  it('R-14: блок с ошибкой JSON пропускается, следующий блок читается', () => {
    const result = run(
      page(
        '<script type="application/ld+json">{"@type":"Product","name":"Битый",</script>' +
          ldJson({ '@type': 'Product', name: 'Целый' }),
      ),
    );

    expect(result.titles).toEqual(['Целый']);
  });

  it('R-14: текст обычного <script> не разбирается как JSON-LD', () => {
    const result = run(
      page(
        `<script>${JSON.stringify({ '@type': 'Product', name: 'Из скрипта' })}</script>` +
          `<script type="application/json">${JSON.stringify({ '@type': 'Product', name: 'Из JSON' })}</script>`,
      ),
    );

    expect(result).toEqual(EMPTY);
  });
});

describe('F3 T030 R-14: пределы JSON-LD', () => {
  const filler = ldJson({ '@type': 'WebPage', name: 'Заполнитель' });
  const product = ldJson({ '@type': 'Product', name: 'Товар на пределе' });

  it('R-14: 20-й блок читается', () => {
    const result = run(page(filler.repeat(19) + product));

    expect(result.titles).toEqual(['Товар на пределе']);
  });

  it('R-14: 21-й блок и дальше не читаются', () => {
    const result = run(page(filler.repeat(20) + product));

    expect(result.titles).toEqual([]);
  });

  it('R-14: блок ≤ 512 КБ читается', () => {
    const block = ldJson({ '@type': 'Product', name: 'Большой блок', pad: 'x'.repeat(400 * 1024) });

    expect(run(page(block)).titles).toEqual(['Большой блок']);
  });

  it('R-14: блок > 512 КБ пропускается, следующий блок читается', () => {
    const block = ldJson({
      '@type': 'Product',
      name: 'Огромный блок',
      pad: 'x'.repeat(600 * 1024),
    });

    expect(run(page(block + product)).titles).toEqual(['Товар на пределе']);
  });

  it('R-14: глубина обхода ≤ 8 — Product на глубине 20 не найден', () => {
    let value: unknown = { '@type': 'Product', name: 'Глубокий товар' };
    for (let level = 0; level < 20; level += 1) value = { child: value };

    expect(run(page(ldJson(value))).titles).toEqual([]);
  });

  it('R-14: узлов ≤ 10 000 — Product после 20 000 узлов не найден, в начале — найден', () => {
    const nodes = Array.from({ length: 20_000 }, () => ({ '@type': 'Thing' }));
    const late = ldJson([...nodes, { '@type': 'Product', name: 'Поздний товар' }]);
    const early = ldJson([{ '@type': 'Product', name: 'Ранний товар' }, ...nodes]);

    expect(run(page(late)).titles).toEqual([]);
    expect(run(page(early)).titles).toEqual(['Ранний товар']);
  });

  it('R-14: вложенность 600 000 уровней не роняет процесс, прочие метаданные читаются', () => {
    const deep = `<script type="application/ld+json">${'['.repeat(600_000)}${']'.repeat(600_000)}</script>`;
    let titles: string[] = [];

    expect(() => {
      titles = run(page(meta('og:title', 'Название рядом') + deep)).titles;
    }).not.toThrow();
    expect(titles).toEqual(['Название рядом']);
  });

  it('R-14: вложенность 200 000 уровней в пределах 512 КБ не роняет процесс', () => {
    const deep = `<script type="application/ld+json">${'['.repeat(200_000)}{"@type":"Product","name":"Дно"}${']'.repeat(200_000)}</script>`;
    let titles: string[] = [];

    expect(() => {
      titles = run(page(deep + meta('og:title', 'Название рядом'))).titles;
    }).not.toThrow();
    expect(titles).toEqual(['Название рядом']);
  });
});

describe('F3 T030 R-14: разбор кусками', () => {
  it('R-14: тег <meta>, разорванный между кусками текста, разбирается', () => {
    const result = extract([
      '<html><head><meta prop',
      'erty="og:title" con',
      'tent="Разорванный тег"><meta property="og:site_name" content="Мага',
      'зин"></head></html>',
    ]);

    expect(result.titles).toEqual(['Разорванный тег']);
    expect(result.siteNames).toEqual(['Магазин']);
  });

  it('R-14: текст JSON-LD, разорванный между кусками, разбирается целиком', () => {
    const result = extract([
      '<script type="application/ld+json">{"@type":"Pro',
      'duct","name":"Товар кусками"}</scr',
      'ipt>',
    ]);

    expect(result.titles).toEqual(['Товар кусками']);
  });

  it('R-14: сущность, разорванная между кусками, декодируется целой', () => {
    const result = extract(['<meta property="og:title" content="Чай &am', 'p; кофе">']);

    expect(result.titles).toEqual(['Чай & кофе']);
  });

  it('R-14: незакрытые теги не ломают разбор', () => {
    const result = run('<html><head><div><p><span>' + meta('og:title', 'После незакрытых тегов'));

    expect(result.titles).toEqual(['После незакрытых тегов']);
  });
});
