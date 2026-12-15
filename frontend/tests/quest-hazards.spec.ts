import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

// Hazards on the headset page (#230): a finished hazard the headset adds plays its frames on the
// server's clock and hides the real object, in the splat room, with Spark.

const ORIGIN = 'http://127.0.0.1:8774';
const ASSET = 'hz_00c0ffee';
const FRAMES = 24;

/** A small SPZ (version 2) frame: an orange block of splats, a little taller each frame. */
function spzFrame(n: number): Buffer {
  const points: [number, number, number][] = [];
  for (let x = -0.1; x <= 0.1; x += 0.04) for (let y = 0; y <= 0.1 + n * 0.005; y += 0.04) for (let z = -0.1; z <= 0.1; z += 0.04) points.push([x, y, z]);
  const count = points.length;
  const header = Buffer.alloc(16);
  header.writeUInt32LE(0x5053474e, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(count, 8);
  header.writeUInt8(0, 12); // no spherical harmonics beyond colour
  header.writeUInt8(12, 13); // fractional bits
  const positions = Buffer.alloc(count * 9);
  points.forEach((point, i) => point.forEach((value, axis) => {
    const fixed = Math.round(value * 4096) & 0xffffff;
    positions.writeUIntLE(fixed, i * 9 + axis * 3, 3);
  }));
  const alphas = Buffer.alloc(count, 240);
  const colours = Buffer.alloc(count * 3);
  for (let i = 0; i < count; i++) colours.set([230, 140, 60], i * 3);
  const scales = Buffer.alloc(count * 3, Math.round((Math.log(0.02) + 10) * 16));
  const rotations = Buffer.alloc(count * 3, 128);
  return gzipSync(Buffer.concat([header, positions, alphas, colours, scales, rotations]));
}

/** A finished hazard kept where the splat room's server keeps them, on its box. */
function keepHazard(room: string | null = null): void {
  const kept = join(process.env.ESCAPE_ROOM_TEST_DATA!, '8774', 'hazards', 'hazards', ASSET);
  rmSync(kept, { recursive: true, force: true });
  mkdirSync(join(kept, 'frames'), { recursive: true });
  for (let n = 0; n < FRAMES; n++) writeFileSync(join(kept, 'frames', `${String(n).padStart(3, '0')}.spz`), spzFrame(n));
  writeFileSync(join(kept, 'hazard.json'), JSON.stringify({
    id: ASSET,
    target: { entity: 'box' },
    hazard: 'catches fire',
    frames: FRAMES,
    frames_per_second: 16,
    frame_url: `/api/hazards/${ASSET}/frames/{n}.spz`,
    check: [0.7, 0.7, 0.7],
    size_bytes: 1000,
    placement: { position: [0, 0, 0], turn: 0.3, scale: 1.5, hide: 'box' },
    seconds: FRAMES / 16,
    loops: false,
    room,
    // Made with today's fire wording (VIDEO_WORDING in backend/hazard_generation.py, #325), so a
    // drill reuses it rather than asking this test server, which can't make fires, for a new one.
    wording: 'catches fire at one end, small flames growing and spreading across it, thick dark smoke rising, glowing embers',
  }));
}

/**
 * The id of the hazard a scene shows once all its frames are loaded and its first frame shows. The
 * server numbers hazards and never reuses a number, so each test reads its own.
 */
async function readyHazard(scene: Locator): Promise<string> {
  await expect(scene).toHaveAttribute('data-hazards', /^hazard_\d+:ready:0$/, { timeout: 30_000 });
  return (await scene.getAttribute('data-hazards'))!.split(':')[0];
}

/** Opens the headset page on the splat room; its socket is passed through, and the test can speak on it. */
async function headset(page: Page): Promise<(message: object) => void> {
  let speak: ((message: object) => void) | null = null;
  await page.routeWebSocket(/\/api\/ws/, socket => {
    const server = socket.connectToServer();
    speak = message => server.send(JSON.stringify(message));
  });
  await page.goto(`${ORIGIN}/quest/`);
  await page.getByRole('button', { name: 'Connect headset', exact: true }).click();
  await expect(page.getByTestId('connection')).toHaveText('Connected · VR headset');
  await expect(page.getByTestId('room-status')).toHaveText(/^Room ready/, { timeout: 30_000 });
  return message => speak!(message);
}

test('a hazard added by the headset loads, hides its object, plays on start and goes when removed', async ({ page }) => {
  test.setTimeout(90_000);
  keepHazard();
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const send = await headset(page);
  const scene = page.getByTestId('quest-scene');

  send({ type: 'add_hazard', room_version: 1, asset: ASSET });
  // Every frame loads before it shows; then its first frame, the object unburnt, takes the box's place.
  const id = await readyHazard(scene);
  await expect(scene).toHaveAttribute('data-hazard-hidden', 'box');
  // Silent until it burns (#329).
  await expect(scene).not.toHaveAttribute('data-hazard-sound', id);

  send({ type: 'start_hazard', room_version: 1, id });
  // It starts 1 s after the asking, on the server's clock, then runs through its frames.
  await expect(scene).toHaveAttribute('data-hazards', new RegExp(`^${id}:ready:([1-9]|1\\d)$`), { timeout: 5_000 });
  // Heard while it burns, from its place in the room (#329), and smoking (#331).
  await expect(scene).toHaveAttribute('data-hazard-sound', id);
  await expect(scene).toHaveAttribute('data-hazard-smoke', id);
  // 24 frames at 16 a second end after 1.5 s; then it keeps burning on its last second (frames 8-23).
  await page.waitForTimeout(3_000);
  const late = Number((await scene.getAttribute('data-hazards'))!.split(':')[2]);
  expect(late).toBeGreaterThanOrEqual(8);

  send({ type: 'stop_hazard', room_version: 1, id });
  await expect(scene).toHaveAttribute('data-hazards', `${id}:ready:0`);
  await expect(scene).toHaveAttribute('data-hazard-sound', '');
  await expect(scene).toHaveAttribute('data-hazard-smoke', '');

  send({ type: 'remove_hazard', room_version: 1, id });
  await expect(scene).toHaveAttribute('data-hazards', '');
  await expect(scene).toHaveAttribute('data-hazard-hidden', '');
  expect(errors.filter(text => text.includes('THREE') || text.includes('hazard'))).toEqual([]);
});

test('the fire sound is served to both pages (#329)', async ({ request }) => {
  const sound = await request.get(`${ORIGIN}/sounds/fire.mp3`);
  expect(sound.ok()).toBe(true);
  expect((await sound.body()).length).toBeGreaterThan(100_000);
});

/** The loaded frame a page shows for its hazard, from its scene's `data-hazards`. */
async function shownFrame(page: Page, scene: string): Promise<number> {
  const label = (await page.locator(scene).getAttribute('data-hazards')) ?? '';
  return Number(label.split(':')[2]);
}

test('the phone plays the headset\'s hazard in step, every other frame on a low-end phone, under a DRILL badge', async ({ browser, page }) => {
  test.setTimeout(120_000);
  keepHazard();
  const send = await headset(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${ORIGIN}/?low-end`);
  await phone.getByRole('button', { name: 'Connect phone', exact: true }).click();
  await expect(phone.getByTestId('connection')).toHaveText('Connected · Phone');
  await expect(phone.locator('#scene')).toHaveAttribute('data-splat', 'shown', { timeout: 30_000 });
  await expect(phone.getByTestId('drill-badge')).toBeHidden();

  send({ type: 'add_hazard', room_version: 1, asset: ASSET });
  const id = await readyHazard(phone.locator('#scene'));
  // Loaded, but until it plays the phone keeps the real box and shows no fire (#234): the occupant
  // only knows a drill is coming.
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-hidden', '');
  await expect(phone.locator('#scene')).not.toHaveAttribute('data-hazard-sound', id);
  await expect(phone.getByTestId('drill-badge')).toBeVisible();
  await expect(phone.getByTestId('drill-badge')).toHaveText(/DRILL/);
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-hazards', `${id}:ready:0`, { timeout: 30_000 });

  send({ type: 'start_hazard', room_version: 1, id });
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazards', new RegExp(`^${id}:ready:[1-9]\\d?$`), { timeout: 5_000 });
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-hidden', 'box');
  // The phone hears it too (#329), and its smoke fills the room (#331); not yet down to the
  // phone, so no haze.
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-sound', id);
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-smoke', id);
  await expect(phone.getByTestId('smoke-warning')).toBeHidden();
  // The same moment on both: the phone holds every other frame, so it shows half the headset's.
  for (let check = 0; check < 5; check++) {
    const [questFrame, phoneFrame] = await Promise.all([shownFrame(page, '[data-testid="quest-scene"]'), shownFrame(phone, '#scene')]);
    expect(Math.abs(phoneFrame - Math.floor(questFrame / 2))).toBeLessThanOrEqual(1);
    await phone.waitForTimeout(150);
  }

  send({ type: 'remove_hazard', room_version: 1, id });
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazards', '');
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-hidden', '');
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-sound', '');
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-smoke', '');
  await expect(phone.getByTestId('drill-badge')).toBeHidden();
  await phone.close();
});

test('the headset page hides and shows the smoke on both devices, and Clear smoke puts every fire out (#401)', async ({ browser, page }) => {
  test.setTimeout(120_000);
  keepHazard();
  const send = await headset(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${ORIGIN}/?low-end`);
  await phone.getByRole('button', { name: 'Connect phone', exact: true }).click();
  await expect(phone.locator('#scene')).toHaveAttribute('data-splat', 'shown', { timeout: 30_000 });
  const quest = page.getByTestId('quest-scene');
  const phoneScene = phone.locator('#scene');
  // The status says what the smoke is now (#403).
  const status = page.getByTestId('smoke-status');
  await expect(status).toHaveText('Smoke: shown · no fire burning');

  send({ type: 'add_hazard', room_version: 1, asset: ASSET });
  const id = await readyHazard(phoneScene);
  send({ type: 'start_hazard', room_version: 1, id });
  await expect(phoneScene).toHaveAttribute('data-hazard-smoke', id, { timeout: 10_000 });
  await expect(quest).toHaveAttribute('data-hazard-smoke', id, { timeout: 10_000 });
  await expect(status).toHaveText('Smoke: shown · 1 fire burning');

  // Hidden on both; the fire burns on.
  await page.getByRole('button', { name: 'Hide smoke' }).click();
  await expect(phoneScene).toHaveAttribute('data-hazard-smoke', '');
  await expect(quest).toHaveAttribute('data-hazard-smoke', '');
  await expect(phoneScene).toHaveAttribute('data-hazard-sound', id);
  await expect(status).toHaveText('Smoke: hidden on both devices · 1 fire burning');
  // Shown again.
  await page.getByRole('button', { name: 'Show smoke' }).click();
  await expect(phoneScene).toHaveAttribute('data-hazard-smoke', id);
  await expect(quest).toHaveAttribute('data-hazard-smoke', id);
  await expect(status).toHaveText('Smoke: shown · 1 fire burning');

  // Clear smoke puts the fire out, so its smoke and its sound stop on both.
  await page.getByRole('button', { name: 'Clear smoke' }).click();
  await expect(phoneScene).toHaveAttribute('data-hazard-smoke', '');
  await expect(quest).toHaveAttribute('data-hazard-smoke', '');
  await expect(phoneScene).toHaveAttribute('data-hazard-sound', '');
  await expect(status).toHaveText('Smoke: shown · no fire burning');
  // The put-out fire stays, burnt, until taken away: taken away here for the tests after.
  send({ type: 'remove_hazard', room_version: 1, id });
  await expect(phoneScene).toHaveAttribute('data-hazards', '');
  await expect(quest).toHaveAttribute('data-hazards', '');
  await phone.close();
});

test('the Drill panel prepares a fire on the chosen object, starts and stops it, and the phone sees it only once it runs', async ({ browser, page }) => {
  test.setTimeout(120_000);
  // A fire already made for the box in this room (#234): preparing finds it at once.
  keepHazard('splat-room');
  await headset(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${ORIGIN}/`);
  await phone.getByRole('button', { name: 'Connect phone', exact: true }).click();
  await expect(phone.locator('#scene')).toHaveAttribute('data-splat', 'shown', { timeout: 30_000 });

  const status = page.getByTestId('drill-status');
  await expect(status).toHaveText('Choose an object, then press Prepare');
  await page.getByTestId('drill-object').selectOption('box');
  await page.getByRole('button', { name: 'Prepare', exact: true }).click();
  await expect(status).toHaveText(/^Box catches fire · ready, press Start$/i);
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-hazard-hidden', 'box', { timeout: 30_000 });
  // The phone knows a drill is coming, not what: its box is still there.
  await expect(phone.getByTestId('drill-badge')).toBeVisible();
  await expect(phone.locator('#scene')).not.toHaveAttribute('data-hazard-hidden', 'box');

  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(status).toHaveText(/running, Stop to end$/);
  await expect(phone.locator('#scene')).toHaveAttribute('data-hazard-hidden', 'box', { timeout: 30_000 });
  await expect(phone.getByTestId('drill-badge')).toHaveText('DRILL · practice only, not a real fire');

  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(status).toHaveText(/ready, press Start$/i);
  await page.getByRole('button', { name: 'Call off', exact: true }).click();
  await expect(status).toHaveText('Choose an object, then press Prepare');
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-hazards', '');
  await expect(phone.getByTestId('drill-badge')).toBeHidden();
  await phone.close();
});

test('the Drill card lists the room\'s fires already made, and says when the server can\'t make more', async ({ page }) => {
  // A fire kept for the splat room's box (#235); this server has no generator.
  keepHazard('splat-room');
  await headset(page);
  await expect(page.getByTestId('drill-library')).toHaveText('Fires ready: Box', { timeout: 10_000 });
  // In VR a flame marks a drawn object with a fire ready (#339); the headset does not draw this
  // room's prop box (#366), so there is nothing to mark.
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-splat', 'shown', { timeout: 30_000 });
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-fire-marks', '');
  await page.getByRole('button', { name: 'Make fires in advance', exact: true }).click();
  await expect(page.getByTestId('drill-library')).toHaveText("This server can't make fires.");
});

test('a drill typed on the Drill card is worked out by the server, which says when it cannot', async ({ page }) => {
  // This test server has no OpenRouter key (#232): the card says so rather than failing quietly.
  await headset(page);
  await page.getByLabel('Or say what happens').fill('the box catches fire');
  await page.getByRole('button', { name: 'Plan it', exact: true }).click();
  await expect(page.getByTestId('drill-status')).toHaveText("Understanding spoken drills isn't set up on this server.");
});

test('the headset builds the room\'s walls from its layout, with the door\'s wall in two', async ({ page }) => {
  // The splat room's layout (#269): four walls, the door's split round it.
  await headset(page);
  await expect(page.getByTestId('quest-scene')).toHaveAttribute('data-walls', '5');
});
