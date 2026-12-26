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
