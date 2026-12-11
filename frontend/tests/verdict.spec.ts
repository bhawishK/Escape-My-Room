import { expect, test } from '@playwright/test';
import { verdictLine } from '../src/verdict';

// #348: the commander's verdict at a fire the occupant reached with the extinguisher or blanket.

test('the phone says the fire is out, or that it is too big to fight and to get out, and nothing without a verdict', () => {
  expect(verdictLine({ hazard: 'hazard_1', item: 'fire_extinguisher', choice: 'put_out' })).toBe('Fire out');
  expect(verdictLine({ hazard: 'hazard_1', item: 'fire_blanket', choice: 'too_big' })).toBe('Too big to fight · get out');
  expect(verdictLine(null)).toBeNull();
});

test('the phone keeps the verdict on its own line while status messages change, and drops it when it ends', async ({ page }) => {
  // The server's states, with the verdict the test chooses added.
  let verdict: { hazard: string; item: string; choice: string } | null = null;
  await page.routeWebSocket(/\/api\/ws/, socket => {
    const server = socket.connectToServer();
    server.onMessage(message => {
      const event = JSON.parse(String(message));
      if (event.type === 'state') event.state.room.verdict = verdict;
      socket.send(JSON.stringify(event));
    });
  });
  verdict = { hazard: 'hazard_1', item: 'fire_extinguisher', choice: 'put_out' };
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect phone', exact: true }).click();
  const line = page.getByTestId('verdict-line');
  await expect(line).toHaveText('Fire out');
  await expect(page.getByTestId('view-status')).toHaveText('Tap the box to select it');
  await expect(line).toBeVisible();

  verdict = { hazard: 'hazard_1', item: 'fire_extinguisher', choice: 'too_big' };
  await page.getByRole('button', { name: 'Back to start', exact: true }).click();
  await expect(line).toHaveText('Too big to fight · get out');
  await expect(line).toHaveAttribute('data-choice', 'too_big');

  verdict = null;
  await page.getByRole('button', { name: 'Back to start', exact: true }).click();
  await expect(line).toBeHidden();
});
