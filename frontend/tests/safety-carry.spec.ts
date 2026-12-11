import { expect, test } from '@playwright/test';
import { closeMap, engineFrame, useFakeEngine } from './fixtures/fake-engine';

// Safety equipment (#347): the occupant picks it up on the phone as any object, and the phone says
// what is held. The furniture tests' own server, so the item never reaches other tests' rooms.
const ORIGIN = 'http://127.0.0.1:8776';
const SPOT = { x: 1.0, z: 0.6 };

test('carrying the extinguisher, the phone says it is holding it, and letting go puts it down', async ({ browser }) => {
  const headset = await browser.newPage();
  await headset.goto(`${ORIGIN}/api/health`);
  // The headset places it, as the wrist menu's Safety row does (#346), and takes it away after.
  const placed = await headset.evaluate(async spot => {
    const socket = new WebSocket(`ws://${location.host}/api/ws?role=vr_solver`);
    (window as unknown as { headset: WebSocket }).headset = socket;
    const next = () => new Promise<{ type: string; state: { room: { entities: { id: string; furniture?: string }[] } } }>(
      resolve => socket.addEventListener('message', event => resolve(JSON.parse(event.data as string)), { once: true }));
    await next();
    socket.send(JSON.stringify({
      type: 'add_furniture', room_version: 1, item: 'fire_extinguisher', position: { x: spot.x, y: 0, z: spot.z }, yaw: 0,
    }));
    for (;;) {
      const event = await next();
      const found = event.type === 'state' && event.state.room.entities.find(entity => entity.furniture === 'fire_extinguisher');
      if (found) return found.id;
    }
  }, SPOT);

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await useFakeEngine(phone);
  await phone.goto(`${ORIGIN}/`);
  await phone.getByRole('button', { name: 'Connect phone', exact: true }).click();
  await closeMap(phone);
  await expect(phone.getByTestId('room-status')).toHaveAttribute('data-available', 'true');
  // 1.2 m back and up, tilted 45° down: the screen centre meets the floor at the extinguisher's foot.
  const tilted = { x: Math.sin(-Math.PI / 8), y: 0, z: 0, w: Math.cos(-Math.PI / 8) };
  await engineFrame(phone, { x: SPOT.x, y: 1.2, z: SPOT.z + 1.2 }, tilted);
  await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(async () => {
    await phone.mouse.click(195, 422);
    await expect(phone.getByTestId('view-status')).toHaveText(/^Fire extinguisher selected/, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await phone.mouse.move(195, 422);
  await phone.mouse.down();
  await expect(phone.getByTestId('view-status')).toHaveText('Holding: fire extinguisher · let go to put it down');
  await phone.mouse.up();
  await expect(phone.getByTestId('view-status')).toHaveText('Put down fire extinguisher');

  // Earlier furniture tests on this server may have left pieces, so count from what is there.
  const before = Number(await phone.locator('#scene').getAttribute('data-furniture'));
  await headset.evaluate(id => {
    (window as unknown as { headset: WebSocket }).headset.send(JSON.stringify({ type: 'remove_furniture', room_version: 1, id }));
  }, placed);
  await expect(phone.locator('#scene')).toHaveAttribute('data-furniture', String(before - 1));
  await phone.close();
  await headset.close();
});
