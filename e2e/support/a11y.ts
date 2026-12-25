import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

// Доступность (N-UX-02): общие проверки F15 и F6.

const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// 0 нарушений любого уровня. В отчёт — правило, уровень и селекторы узлов; фрагмент адреса с
// токеном — нет (C14).
export async function expectNoViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(
    violations.map(({ id, impact, nodes }) => ({
      rule: id,
      impact,
      targets: nodes.map((node) => node.target.join(' ')),
    })),
    `нарушения WCAG 2.1 AA на ${new URL(page.url()).pathname}`,
  ).toEqual([]);
}

// `Tab` с текущего места, пока фокус не окажется на `target`.
export async function tabTo(page: Page, target: Locator, name: string) {
  let reached = false;
  for (let step = 0; step < 40 && !reached; step += 1) {
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => {
      const scope = globalThis as unknown as { document: { activeElement: unknown } };
      return scope.document.activeElement === element;
    });
  }
  expect(reached, `${name}: достижимо \`Tab\``).toBe(true);
}
