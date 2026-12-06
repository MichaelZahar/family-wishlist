import { BlockList, isIP, isIPv4, isIPv6 } from 'node:net';

import { isAllowedHostName } from '@family-wishlist/shared';

// F3: проверка ссылки до DNS-запроса и адресов назначения после него
// (specs/004-link-parsing/research.md, R-6, R-7, R-12; FR-028…FR-031; находка L-3).
// Синхронно, без сети: модуль только классифицирует адреса.

export type PolicyFailure =
  'invalid_url' | 'blocked_scheme_port' | 'credentials' | 'blocked_host' | 'blocked_address';

export type PolicyResult = { ok: true; url: URL } | { ok: false; reason: PolicyFailure };

export interface AddressPolicyOptions {
  // Обход R-12: разрешён ровно `127.0.0.1` на любом порту.
  allowLoopback: boolean;
}

// Единственный адрес, который открывает обход R-12.
const LOOPBACK_ADDRESS = '127.0.0.1';

// Таблица R-7, IPv4: реестр IANA Special-Purpose Address и metadata Azure.
const IPV4_BLOCKED: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['168.63.129.16', 32],
];

// Таблица R-7, IPv6: исключения внутри глобального unicast `2000::/3`. Всё вне `2000::/3`
// (`::1`, `::ffff:0:0/96`, NAT64, ULA, link-local, multicast…) запрещено правилом `GLOBAL_UNICAST`.
const IPV6_BLOCKED: readonly (readonly [string, number])[] = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

const BLOCKED = new BlockList();
for (const [address, prefix] of IPV4_BLOCKED) BLOCKED.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of IPV6_BLOCKED) BLOCKED.addSubnet(address, prefix, 'ipv6');

const GLOBAL_UNICAST = new BlockList();
GLOBAL_UNICAST.addSubnet('2000::', 3, 'ipv6');

// Пары схемы и порта N-SEC-08. `URL.port` — пустая строка для порта по умолчанию.
const SCHEMES = new Set(['http:', 'https:']);
const WRONG_DEFAULT_PORT: Record<string, string> = { 'http:': '443', 'https:': '80' };

const fail = (reason: PolicyFailure): PolicyResult => ({ ok: false, reason });

/** `URL.hostname` IPv6 — в квадратных скобках; `net.isIP` их не принимает (L-3). */
export function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/** Адрес IP без скобок разрешён по R-7; при обходе R-12 — ещё и ровно `127.0.0.1`. */
export function isAllowedAddress(address: string, options: AddressPolicyOptions): boolean {
  if (isIPv4(address)) {
    if (options.allowLoopback && address === LOOPBACK_ADDRESS) return true;
    return !BLOCKED.check(address, 'ipv4');
  }
  if (isIPv6(address)) {
    return GLOBAL_UNICAST.check(address, 'ipv6') && !BLOCKED.check(address, 'ipv6');
  }
  return false;
}

function parse(url: string | URL): URL | undefined {
  if (url instanceof URL) return new URL(url.href);
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/**
 * Проверка ссылки до DNS (R-6): схема и порт, учётные данные, имя хоста, адрес IP в ссылке (R-7).
 * Порт вне 80/443 допустим только при обходе R-12: для адреса в ссылке — ровно `127.0.0.1`,
 * для имени — решает `checkAddresses` после разрешения.
 */
export function checkUrl(url: string | URL, options: AddressPolicyOptions): PolicyResult {
  const parsed = parse(url);
  if (parsed === undefined) return fail('invalid_url');

  if (!SCHEMES.has(parsed.protocol)) return fail('blocked_scheme_port');
  const customPort = parsed.port !== '';
  if (
    customPort &&
    (!options.allowLoopback || WRONG_DEFAULT_PORT[parsed.protocol] === parsed.port)
  ) {
    return fail('blocked_scheme_port');
  }

  if (parsed.username !== '' || parsed.password !== '') return fail('credentials');

  const host = stripBrackets(parsed.hostname);
  if (isIP(host) === 0) {
    return isAllowedHostName(parsed.hostname) ? { ok: true, url: parsed } : fail('blocked_host');
  }

  if (!isAllowedAddress(host, options)) return fail('blocked_address');
  if (customPort && host !== LOOPBACK_ADDRESS) return fail('blocked_scheme_port');
  return { ok: true, url: parsed };
}

/**
 * Адреса назначения после DNS (R-7, R-12): хоть один запрещён — `blocked_address`; порт вне
 * 80/443 — только при обходе и только если все адреса `127.0.0.1`.
 */
export function checkAddresses(
  url: URL,
  addresses: readonly string[],
  options: AddressPolicyOptions,
): PolicyResult {
  if (addresses.length === 0) return fail('blocked_address');
  if (!addresses.every((address) => isAllowedAddress(address, options))) {
    return fail('blocked_address');
  }

  if (url.port !== '') {
    const loopbackOnly =
      options.allowLoopback &&
      WRONG_DEFAULT_PORT[url.protocol] !== url.port &&
      addresses.every((address) => address === LOOPBACK_ADDRESS);
    if (!loopbackOnly) return fail('blocked_scheme_port');
  }
  return { ok: true, url };
}
