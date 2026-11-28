// Перечень зарегистрированных роутов приложения для теста покрытия изоляции (T046, N-SEC-02).
// Источник — хук `onRoute`. `app.printRoutes()` не годится: дерево склеивает роуты-подстановки
// (`/api/files/*` и `/api/auth/*` печатаются одной строкой `*`) и теряет их пути.
// `buildApp` создаёт экземпляр сам, поэтому тест подменяет фабрику `fastify` через `vi.mock`
// и включает запись до регистрации роутов (`modules/route-coverage.test.ts`).

export type RouteMethod = string;

export type ListedRoute = { method: RouteMethod; url: string };

// Минимум интерфейса Fastify: подходит и `buildApp`, и голый `Fastify()`.
export type RouteSource = {
  ready(): PromiseLike<unknown>;
  addHook(
    name: 'onRoute',
    hook: (route: { method: string | string[]; url: string }) => void,
  ): unknown;
};

const recorded = new WeakMap<object, ListedRoute[]>();

// Включает запись роутов экземпляра. Вызывается до регистрации роутов: хук `onRoute` корневого
// экземпляра наследуют вложенные плагины, прошлые регистрации он не видит.
export function recordRoutes<App extends RouteSource>(app: App): App {
  const routes: ListedRoute[] = [];

  recorded.set(app, routes);
  app.addHook('onRoute', ({ method, url }) => {
    for (const item of Array.isArray(method) ? method : [method]) {
      routes.push({ method: item, url });
    }
  });

  return app;
}

// Роуты экземпляра с записью: метод и путь так, как роут зарегистрирован (`/api/x/:id`).
export async function listRoutes(app: RouteSource): Promise<ListedRoute[]> {
  const routes = recorded.get(app);

  if (!routes) {
    throw new Error('listRoutes: запись роутов не включена — нужен recordRoutes() до роутов');
  }

  // Вложенные плагины регистрируются лениво: до `ready()` их роутов в записи нет.
  await app.ready();

  return [...routes];
}

export function routeKey({ method, url }: ListedRoute): string {
  return `${method} ${url}`;
}

// Параметр пути: именованный (`:id`, в том числе с регулярным выражением) или подстановка `*`.
export function hasPathParam(url: string): boolean {
  return url.includes(':') || url.includes('*');
}

// Вне проверки (tasks.md, T046): `/api/health` и роуты Better Auth `/api/auth`, `/api/auth/*`.
export function isIsolationExempt(url: string): boolean {
  return url === '/api/health' || url === '/api/auth' || url.startsWith('/api/auth/');
}

// Роуты с параметром пути, которых нет в списке покрытых тестом изоляции.
// `HEAD`, выставленный Fastify вместе с `GET` того же пути, покрывается записью `GET`.
export function uncoveredParamRoutes(routes: ListedRoute[], covered: Iterable<string>): string[] {
  const coveredKeys = new Set(covered);
  const registered = new Set(routes.map(routeKey));

  return routes
    .filter(({ url }) => hasPathParam(url) && !isIsolationExempt(url))
    .filter(({ method, url }) => !(method === 'HEAD' && registered.has(`GET ${url}`)))
    .map(routeKey)
    .filter((key) => !coveredKeys.has(key))
    .sort();
}
