// Установочный файл проекта `web` (vitest.config.ts): выполняется до импортов каждого файла тестов.
//
// `createAuthClient` запоминает `fetch` в момент создания клиента — при импорте `auth-client.ts`,
// раньше любого `vi.stubGlobal('fetch', …)`. Без позднего связывания запросы `authClient` шли бы
// мимо заглушки в настоящую сеть: адрес jsdom `http://localhost:3000` совпадает с `API_PORT`.
//
// Обёртка ищет `globalThis.fetch` при каждом вызове: клиент, запомнивший её, попадает в заглушку
// текущего теста. Запрос без заглушки отклоняется — в сеть тесты web не ходят.
const lateBoundFetch: typeof fetch = (input, init) => {
  const current = globalThis.fetch;
  if (current === lateBoundFetch) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return Promise.reject(new Error(`Запрос без заглушки fetch: ${init?.method ?? 'GET'} ${url}`));
  }
  return current(input, init);
};

globalThis.fetch = lateBoundFetch;
