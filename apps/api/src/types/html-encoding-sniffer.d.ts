// Локальная декларация html-encoding-sniffer 7.0.0: встроенных типов нет, а
// @types/html-encoding-sniffer описывает API v3 (решение оркестратора F3, T003).
// Сверено с node_modules/html-encoding-sniffer/lib/html-encoding-sniffer.js.
// Описано только то, что использует разбор кодировки (research.md, R-13).
declare module 'html-encoding-sniffer' {
  interface SniffOptions {
    /** `charset` из заголовка `Content-Type`; BOM важнее его. */
    transportLayerEncodingLabel?: string;
    /** Кодировка без объявления; по умолчанию библиотеки — `windows-1252`. */
    defaultEncoding?: string;
  }

  /** Имя кодировки по алгоритму HTML Standard «encoding sniffing». */
  function htmlEncodingSniffer(bytes: Uint8Array, options?: SniffOptions): string;

  export = htmlEncodingSniffer;
}
