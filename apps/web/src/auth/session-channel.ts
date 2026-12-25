// F6 (specs/010-reservations/research.md, R-13; FR-012, S-1): сигнал соседним вкладкам о смене
// сессии. Сообщение — константа, без личных данных (C14).

const CHANNEL_NAME = 'family-wishlist.session';
const CHANGED = 'changed';

// Один экземпляр на вкладку: канал не получает собственных сообщений, а второй экземпляр той же
// вкладки получил бы их.
let channel: BroadcastChannel | undefined;

// `undefined` — браузер не поддерживает `BroadcastChannel`: сигнала нет, остаётся `RequireAuth`.
function sessionChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  channel ??= new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

// Вызывается только после успешного ответа сервера.
export function notifySessionChanged(): void {
  sessionChannel()?.postMessage(CHANGED);
}

// Сигнал соседней вкладки; возвращает отписку.
export function subscribeSessionChanged(listener: () => void): () => void {
  const source = sessionChannel();
  if (!source) return () => undefined;
  const handleMessage = (event: MessageEvent<unknown>) => {
    if (event.data === CHANGED) listener();
  };
  source.addEventListener('message', handleMessage);
  return () => {
    source.removeEventListener('message', handleMessage);
  };
}
