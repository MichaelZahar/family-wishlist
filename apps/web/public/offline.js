// Страница без связи (specs/013-pwa/plan.md, R-5, R-6): остаётся блок на языке браузера. Повтор —
// перезагрузка: адрес с фрагментом (токен ссылки) сохраняется.
const language = navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
document.documentElement.lang = language;

for (const block of document.querySelectorAll('main')) {
  if (block.lang !== language) block.remove();
}

const retry = () => {
  window.location.reload();
};
document.querySelector('button').addEventListener('click', retry);
window.addEventListener('online', retry);

// Событие `online` не приходит, если недоступен сервер или в Wi-Fi нет интернета: страница сама
// проверяет сервер, реже с каждым разом.
let delay = 2_000;
const check = async () => {
  try {
    if ((await fetch('/api/health', { cache: 'no-store' })).ok) {
      retry();
      return;
    }
  } catch {
    // Связи ещё нет.
  }
  delay = Math.min(delay * 2, 60_000);
  setTimeout(check, delay);
};
setTimeout(check, delay);
