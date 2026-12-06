import { describe, expect, it } from 'vitest';

import { checkAddresses, checkUrl, isAllowedAddress } from './address-policy.js';

// F3 T018: проверка адреса ссылки до DNS и адресов назначения (specs/004-link-parsing/
// research.md, R-6, R-7, R-12; spec.md FR-028, FR-029, FR-031; находка L-3).
//
// Интерфейс модуля (реализует T024):
//   checkUrl(url: string | URL, { allowLoopback }) →
//     { ok: true; url: URL } | { ok: false; reason: PolicyFailure }
//     — синхронно, без DNS: схема и порт, учётные данные, имя хоста (`isAllowedHostName`),
//       адрес IP в ссылке по R-7. Имя на порту вне 80/443 при обходе — `ok`: порт
//       проверяет `checkAddresses` после разрешения имени (R-12).
//   isAllowedAddress(address: string, { allowLoopback }) → boolean — адрес без скобок (R-7, R-12).
//   checkAddresses(url: URL, addresses: readonly string[], { allowLoopback }) → PolicyResult
//     — все адреса назначения после DNS; порт вне 80/443 при обходе — только если все
//       адреса `127.0.0.1` (R-12).
//   PolicyFailure: 'invalid_url' | 'blocked_scheme_port' | 'credentials' | 'blocked_host'
//     | 'blocked_address' (причины R-20).

const STRICT = { allowLoopback: false } as const;
const LOOPBACK = { allowLoopback: true } as const;

const fail = (reason: string) => ({ ok: false, reason });

describe('F3 T018 R-6 FR-028: схема и порт', () => {
  it.each([
    'http://shop.test/item',
    'http://shop.test:80/item',
    'https://shop.test/item',
    'https://shop.test:443/item',
  ])('T018 FR-028: %s разрешён (http + 80, https + 443)', (url) => {
    expect(checkUrl(url, STRICT)).toMatchObject({ ok: true });
  });

  it.each([
    'http://shop.test:443/item',
    'https://shop.test:80/item',
    'http://shop.test:8080/item',
    'https://shop.test:8443/item',
    'ftp://shop.test/item',
    'ws://shop.test/item',
    'file:///etc/passwd',
  ])('T018 FR-028: %s → blocked_scheme_port', (url) => {
    expect(checkUrl(url, STRICT)).toEqual(fail('blocked_scheme_port'));
  });

  it('T018 R-6: ссылка, которую new URL() не разбирает, → invalid_url', () => {
    expect(checkUrl('not a url', STRICT)).toEqual(fail('invalid_url'));
    // Зона IPv6 WHATWG URL отклоняет (R-6).
    expect(checkUrl('http://[fe80::1%25eth0]/', STRICT)).toEqual(fail('invalid_url'));
  });

  it('T018 R-6: принимает и строку, и URL; результат ok содержит разобранный URL', () => {
    const fromString = checkUrl('https://shop.test/item?x=1', STRICT);
    const fromUrl = checkUrl(new URL('https://shop.test/item?x=1'), STRICT);

    expect(fromString).toMatchObject({ ok: true });
    expect(fromUrl).toMatchObject({ ok: true });
    if (fromString.ok) expect(fromString.url.href).toBe('https://shop.test/item?x=1');
  });

  it('T018 R-6: проверка синхронна и без DNS — результат не Promise', () => {
    const result: unknown = checkUrl('https://shop.test/', STRICT);

    expect(result).not.toBeInstanceOf(Promise);
  });
});

describe('F3 T018 R-6 FR-029: учётные данные', () => {
  it.each(['https://user:pass@shop.test/', 'https://user@shop.test/', 'https://:pass@shop.test/'])(
    'T018 FR-029: %s → credentials',
    (url) => {
      expect(checkUrl(url, STRICT)).toEqual(fail('credentials'));
    },
  );
});

describe('F3 T018 R-6 FR-031: имя хоста', () => {
  it.each([
    'localhost',
    'localhost.',
    'router.local.',
    'shop.test.',
    'foo.localhost',
    'printer.local',
    'api.internal',
    'postgres.railway.internal',
    'postgres',
    'LOCALHOST',
    'Printer.LOCAL',
  ])('T018 FR-031: http://%s/ → blocked_host', (host) => {
    expect(checkUrl(`http://${host}/`, STRICT)).toEqual(fail('blocked_host'));
  });

  it.each(['shop.test', 'www.shop.test', 'xn--80aswg.xn--p1ai', 'сайт.рф', 'localhost.shop.test'])(
    'T018 R-6: http://%s/ — имя разрешено',
    (host) => {
      expect(checkUrl(`http://${host}/`, STRICT)).toMatchObject({ ok: true });
    },
  );
});

describe('F3 T018 R-6, R-7 FR-031: адрес в ссылке — после приведения WHATWG, без DNS', () => {
  it.each([
    '0x7f.1',
    '2130706433',
    '127.1',
    '[::ffff:127.0.0.1]',
    '[::ffff:10.0.0.1]',
    '0177.0.0.1',
  ])('T018 R-6: http://%s/ → blocked_address', (host) => {
    expect(checkUrl(`http://${host}/`, STRICT)).toEqual(fail('blocked_address'));
  });

  it('T018 L-3: скобки IPv6 снимаются до net.isIP — [2001:4860::8888] разрешён', () => {
    expect(checkUrl('http://[2001:4860::8888]/', STRICT)).toMatchObject({ ok: true });
    expect(checkUrl('https://[2001:4860:4860::8888]/', STRICT)).toMatchObject({ ok: true });
  });

  it.each([
    '[::1]',
    '[::]',
    '[fd00::1]',
    '[fe80::1]',
    '[64:ff9b::a00:1]',
    '[2002:7f00:1::]',
    '[2001:db8::1]',
  ])('T018 L-3: http://%s/ → blocked_address', (host) => {
    expect(checkUrl(`http://${host}/`, STRICT)).toEqual(fail('blocked_address'));
  });

  it.each(['8.8.8.8', '93.184.215.14', '1.1.1.1'])(
    'T018 R-7: http://%s/ — публичный адрес разрешён',
    (host) => {
      expect(checkUrl(`http://${host}/`, STRICT)).toMatchObject({ ok: true });
    },
  );
});

// Таблица R-7: на каждый блок — первый, последний и соседний разрешённый адрес.
type BlockCase = { block: string; first: string; last: string; allowedNeighbours: string[] };

const IPV4_BLOCKS: BlockCase[] = [
  { block: '0.0.0.0/8', first: '0.0.0.0', last: '0.255.255.255', allowedNeighbours: ['1.0.0.0'] },
  {
    block: '10.0.0.0/8',
    first: '10.0.0.0',
    last: '10.255.255.255',
    allowedNeighbours: ['9.255.255.255', '11.0.0.0'],
  },
  {
    block: '100.64.0.0/10',
    first: '100.64.0.0',
    last: '100.127.255.255',
    allowedNeighbours: ['100.63.255.255', '100.128.0.0'],
  },
  {
    block: '127.0.0.0/8',
    first: '127.0.0.0',
    last: '127.255.255.255',
    allowedNeighbours: ['126.255.255.255', '128.0.0.0'],
  },
  {
    block: '169.254.0.0/16',
    first: '169.254.0.0',
    last: '169.254.255.255',
    allowedNeighbours: ['169.253.255.255', '169.255.0.0'],
  },
  {
    block: '172.16.0.0/12',
    first: '172.16.0.0',
    last: '172.31.255.255',
    allowedNeighbours: ['172.15.255.255', '172.32.0.0'],
  },
  {
    block: '192.0.0.0/24',
    first: '192.0.0.0',
    last: '192.0.0.255',
    allowedNeighbours: ['191.255.255.255', '192.0.1.0'],
  },
  {
    block: '192.0.2.0/24',
    first: '192.0.2.0',
    last: '192.0.2.255',
    allowedNeighbours: ['192.0.1.255', '192.0.3.0'],
  },
  {
    block: '192.88.99.0/24',
    first: '192.88.99.0',
    last: '192.88.99.255',
    allowedNeighbours: ['192.88.98.255', '192.88.100.0'],
  },
  {
    block: '192.168.0.0/16',
    first: '192.168.0.0',
    last: '192.168.255.255',
    allowedNeighbours: ['192.167.255.255', '192.169.0.0'],
  },
  {
    block: '198.18.0.0/15',
    first: '198.18.0.0',
    last: '198.19.255.255',
    allowedNeighbours: ['198.17.255.255', '198.20.0.0'],
  },
  {
    block: '198.51.100.0/24',
    first: '198.51.100.0',
    last: '198.51.100.255',
    allowedNeighbours: ['198.51.99.255', '198.51.101.0'],
  },
  {
    block: '203.0.113.0/24',
    first: '203.0.113.0',
    last: '203.0.113.255',
    allowedNeighbours: ['203.0.112.255', '203.0.114.0'],
  },
  // 224.0.0.0/4 и 240.0.0.0/4 смежны: сверху соседа нет.
  {
    block: '224.0.0.0/4',
    first: '224.0.0.0',
    last: '239.255.255.255',
    allowedNeighbours: ['223.255.255.255'],
  },
  { block: '240.0.0.0/4', first: '240.0.0.0', last: '255.255.255.255', allowedNeighbours: [] },
  {
    block: '168.63.129.16/32',
    first: '168.63.129.16',
    last: '168.63.129.16',
    allowedNeighbours: ['168.63.129.15', '168.63.129.17'],
  },
];

const IPV6_BLOCKS: BlockCase[] = [
  // Всё вне 2000::/3: соседи 2000::/3 снизу и сверху — запрещены, первый и последний внутри — разрешены.
  {
    block: 'вне 2000::/3 (снизу)',
    first: '::',
    last: '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['2000::'],
  },
  {
    block: 'вне 2000::/3 (сверху)',
    first: '4000::',
    last: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  },
  {
    block: '2001::/23',
    first: '2001::',
    last: '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '2001:200::'],
  },
  {
    block: '2001:db8::/32',
    first: '2001:db8::',
    last: '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['2001:db7:ffff:ffff:ffff:ffff:ffff:ffff', '2001:db9::'],
  },
  {
    block: '2002::/16',
    first: '2002::',
    last: '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '2003::'],
  },
  {
    block: '3fff::/20',
    first: '3fff::',
    last: '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    allowedNeighbours: ['3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '3fff:1000::'],
  },
];

// Префиксы вне 2000::/3 из таблицы R-7 — по одному адресу.
const IPV6_OUTSIDE_GLOBAL = [
  '::',
  '::1',
  '::ffff:7f00:1',
  '::ffff:a00:1',
  // Публичный IPv4 внутри IPv6 — тоже вне 2000::/3.
  '::ffff:808:808',
  '64:ff9b::a00:1',
  '64:ff9b::808:808',
  '64:ff9b:1::1',
  '100::1',
  'fc00::',
  'fd12:3456::1',
  'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fe80::1',
  'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fec0::1',
  'ff02::1',
];

describe('F3 T018 R-7 FR-031: таблица запрещённых адресов', () => {
  describe.each(IPV4_BLOCKS)('IPv4 $block', ({ first, last, allowedNeighbours }) => {
    it(`T018 R-7: первый ${first} и последний ${last} запрещены`, () => {
      expect(isAllowedAddress(first, STRICT)).toBe(false);
      expect(isAllowedAddress(last, STRICT)).toBe(false);
    });

    it.runIf(allowedNeighbours.length > 0)(
      `T018 R-7: соседи ${allowedNeighbours.join(', ')} разрешены`,
      () => {
        for (const neighbour of allowedNeighbours) {
          expect(isAllowedAddress(neighbour, STRICT), neighbour).toBe(true);
        }
      },
    );

    it(`T018 R-7: первый ${first} — запрещён и в ссылке без DNS`, () => {
      expect(checkUrl(`http://${first}/`, STRICT)).toEqual(fail('blocked_address'));
    });
  });

  describe.each(IPV6_BLOCKS)('IPv6 $block', ({ first, last, allowedNeighbours }) => {
    it(`T018 R-7: первый ${first} и последний ${last} запрещены`, () => {
      expect(isAllowedAddress(first, STRICT)).toBe(false);
      expect(isAllowedAddress(last, STRICT)).toBe(false);
    });

    it(`T018 R-7: соседи ${allowedNeighbours.join(', ')} разрешены`, () => {
      for (const neighbour of allowedNeighbours) {
        expect(isAllowedAddress(neighbour, STRICT), neighbour).toBe(true);
      }
    });

    it(`T018 R-7, L-3: первый ${first} — запрещён и в ссылке без DNS`, () => {
      expect(checkUrl(`http://[${first}]/`, STRICT)).toEqual(fail('blocked_address'));
    });
  });

  it.each(IPV6_OUTSIDE_GLOBAL)('T018 R-7: %s вне 2000::/3 запрещён', (address) => {
    expect(isAllowedAddress(address, STRICT)).toBe(false);
  });

  it.each(['2001:4860::8888', '2606:4700::1111', '2a00:1450:4010:c0e::8b'])(
    'T018 R-7: глобальный unicast %s разрешён',
    (address) => {
      expect(isAllowedAddress(address, STRICT)).toBe(true);
    },
  );

  it.each(['', 'shop.test', '999.1.1.1', '127.0.0.1:80'])(
    'T018 R-7: не адрес IP (%j) — запрещён',
    (value) => {
      expect(isAllowedAddress(value, STRICT)).toBe(false);
    },
  );
});

describe('F3 T018 R-12: обход loopback — только 127.0.0.1', () => {
  it('T018 R-12: без обхода 127.0.0.1 запрещён', () => {
    expect(isAllowedAddress('127.0.0.1', STRICT)).toBe(false);
    expect(checkUrl('http://127.0.0.1/', STRICT)).toEqual(fail('blocked_address'));
  });

  it('T018 R-12: при обходе 127.0.0.1 разрешён на любом порту', () => {
    expect(isAllowedAddress('127.0.0.1', LOOPBACK)).toBe(true);
    expect(checkUrl('http://127.0.0.1/', LOOPBACK)).toMatchObject({ ok: true });
    expect(checkUrl('http://127.0.0.1:43123/full', LOOPBACK)).toMatchObject({ ok: true });
    expect(checkUrl('https://127.0.0.1:8443/full', LOOPBACK)).toMatchObject({ ok: true });
  });

  it.each([
    '127.0.0.2',
    '127.255.255.255',
    '127.0.0.0',
    '::1',
    '::ffff:7f00:1',
    '10.0.0.1',
    '169.254.169.254',
    'fd00::1',
    '0.0.0.0',
  ])('T018 R-12: при обходе %s по-прежнему запрещён', (address) => {
    expect(isAllowedAddress(address, LOOPBACK)).toBe(false);
  });

  it.each([
    'http://127.0.0.2/',
    'http://[::1]/',
    'http://10.0.0.1/',
    'http://127.0.0.2:43123/',
    'http://[::1]:3000/',
  ])('T018 R-12: при обходе ссылка %s → blocked_address', (url) => {
    expect(checkUrl(url, LOOPBACK)).toEqual(fail('blocked_address'));
  });

  it('T018 R-12: при обходе публичный адрес в ссылке на порту вне 80/443 → blocked_scheme_port', () => {
    expect(checkUrl('http://8.8.8.8:8080/', LOOPBACK)).toEqual(fail('blocked_scheme_port'));
  });

  it('T018 R-12: схема вне http/https и неверная пара схемы и порта при обходе тоже запрещены', () => {
    expect(checkUrl('ftp://127.0.0.1/', LOOPBACK)).toEqual(fail('blocked_scheme_port'));
    expect(checkUrl('https://shop.test:80/', LOOPBACK)).toEqual(fail('blocked_scheme_port'));
    expect(checkUrl('http://shop.test:443/', LOOPBACK)).toEqual(fail('blocked_scheme_port'));
  });

  it('T018 R-12: имя на порту вне 80/443 — без обхода сбой до DNS, при обходе проверка порта после разрешения', () => {
    expect(checkUrl('http://www.shop.test:43123/', STRICT)).toEqual(fail('blocked_scheme_port'));
    expect(checkUrl('http://www.shop.test:43123/', LOOPBACK)).toMatchObject({ ok: true });
  });

  it('T018 R-12: правила имени и учётных данных действуют и при обходе', () => {
    expect(checkUrl('http://localhost:43123/', LOOPBACK)).toEqual(fail('blocked_host'));
    expect(checkUrl('http://user:pass@127.0.0.1:43123/', LOOPBACK)).toEqual(fail('credentials'));
  });
});

describe('F3 T018 R-7, R-12 FR-030: адреса назначения после DNS — checkAddresses', () => {
  const standard = new URL('http://www.shop.test/item');
  const custom = new URL('http://www.shop.test:43123/item');

  it('T018 R-7: все адреса разрешены → ok', () => {
    expect(checkAddresses(standard, ['8.8.8.8', '2001:4860::8888'], STRICT)).toMatchObject({
      ok: true,
    });
  });

  it('T018 Edge Cases: хотя бы один адрес запрещён → blocked_address', () => {
    expect(checkAddresses(standard, ['8.8.8.8', '10.0.0.1'], STRICT)).toEqual(
      fail('blocked_address'),
    );
    expect(checkAddresses(standard, ['fd12::1', '2001:4860::8888'], STRICT)).toEqual(
      fail('blocked_address'),
    );
  });

  it('T018 R-12: без обхода 127.0.0.1 после DNS → blocked_address', () => {
    expect(checkAddresses(standard, ['127.0.0.1'], STRICT)).toEqual(fail('blocked_address'));
  });

  it('T018 R-12: при обходе 127.0.0.1 разрешён, 127.0.0.2 и ::1 — нет', () => {
    expect(checkAddresses(standard, ['127.0.0.1'], LOOPBACK)).toMatchObject({ ok: true });
    expect(checkAddresses(standard, ['127.0.0.1', '127.0.0.2'], LOOPBACK)).toEqual(
      fail('blocked_address'),
    );
    expect(checkAddresses(standard, ['::1'], LOOPBACK)).toEqual(fail('blocked_address'));
  });

  it('T018 R-12: порт вне 80/443 при обходе — только если все адреса 127.0.0.1', () => {
    expect(checkAddresses(custom, ['127.0.0.1'], LOOPBACK)).toMatchObject({ ok: true });
    expect(checkAddresses(custom, ['127.0.0.1', '127.0.0.1'], LOOPBACK)).toMatchObject({
      ok: true,
    });
    expect(checkAddresses(custom, ['127.0.0.1', '8.8.8.8'], LOOPBACK)).toEqual(
      fail('blocked_scheme_port'),
    );
    expect(checkAddresses(custom, ['8.8.8.8'], LOOPBACK)).toEqual(fail('blocked_scheme_port'));
  });

  it('T018 R-12: порт вне 80/443 без обхода → blocked_scheme_port для любых адресов', () => {
    expect(checkAddresses(custom, ['8.8.8.8'], STRICT)).toEqual(fail('blocked_scheme_port'));
  });
});
