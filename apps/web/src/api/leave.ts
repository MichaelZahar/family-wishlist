// Уход со страницы на внешний адрес. Отдельный модуль: jsdom не даёт подменить `location.assign`.
export function leaveTo(url: string): void {
  window.location.assign(url);
}
