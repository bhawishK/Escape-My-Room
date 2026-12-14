import { expect, test, type Page, type Request } from '@playwright/test';

// Saying a furniture description or a drill on the headset page (#188, #385). The Quest Browser
// has no speech recognition, so the page records the microphone while the button is held and the
// server's Whisper turns the recording into words. Here the microphone is a tone, which the
// browser's own MediaRecorder really records, and the server's transcription is stubbed.
const ORIGIN = 'http://127.0.0.1:8776';

/** A microphone that plays a tone, or one that is refused. */
async function fakeMicrophone(page: Page, options: { refused?: boolean } = {}): Promise<void> {
  await page.addInitScript(({ refused }) => {
    navigator.mediaDevices.getUserMedia = async () => {
      if (refused) throw new DOMException('Permission denied', 'NotAllowedError');
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    };
  }, options);
}

/** The server hears `text` in every recording; returns the recordings it was sent. */
async function serverHears(page: Page, text: string): Promise<Request[]> {
  const sent: Request[] = [];
  await page.route('**/api/transcribe**', async route => {
    sent.push(route.request());
    await route.fulfill({ json: { text } });
  });
  return sent;
}

async function connect(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/quest/`);
  await page.getByRole('button', { name: 'Connect headset', exact: true }).click();
  await expect(page.getByTestId('connection')).toHaveText('Connected · VR headset');
}

test('holding to talk records, and letting go fills in what was said, to edit and make', async ({ page }) => {
  await fakeMicrophone(page);
  const sent = await serverHears(page, 'a tall oak bookshelf');
  await connect(page);
  const talk = page.getByRole('button', { name: 'Hold to say it' });
  await talk.dispatchEvent('pointerdown');
  await expect(page.getByTestId('furniture-status')).toContainText('Listening');
  await page.waitForTimeout(400);
  await talk.dispatchEvent('pointerup');
  await expect(page.getByLabel('Make a new piece')).toHaveValue('a tall oak bookshelf');

  // One recording, with sound in it, in the page's language.
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataBuffer()?.length ?? 0).toBeGreaterThan(100);
  expect(new URL(sent[0].url()).searchParams.get('language')).toMatch(/^[a-z]{2}$/);

  // Edited before it is made.
  await page.getByLabel('Make a new piece').fill('a tall oak bookshelf, 2 m tall');
  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByTestId('furniture-status')).toContainText(/drawing it|making it 3D/);
});

test('saying the drill sends what was heard to be planned', async ({ page }) => {
  await fakeMicrophone(page);
  await serverHears(page, 'put the sofa in front of me on fire');
  const planned: string[] = [];
  await page.route('**/api/drill/plan', async route => {
    planned.push((route.request().postDataJSON() as { prompt: string }).prompt);
    await route.fulfill({ status: 422, json: { detail: 'Stubbed: no plan here.' } });
  });
  await connect(page);
  const talk = page.getByRole('button', { name: 'Hold to say the drill' });
  await talk.dispatchEvent('pointerdown');
  await expect(page.getByTestId('voice-lines')).toContainText('Listening…');
  await page.waitForTimeout(400);
  await talk.dispatchEvent('pointerup');

  await expect(page.getByLabel('Or say what happens')).toHaveValue('put the sofa in front of me on fire');
  await expect.poll(() => planned).toEqual(['put the sofa in front of me on fire']);
});

test('a browser that cannot record says so, and typing still works', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  });
  await connect(page);
  await page.getByLabel('Make a new piece').fill('a small side table');
  await page.getByRole('button', { name: 'Hold to say it' }).dispatchEvent('pointerdown');

  await expect(page.getByTestId('furniture-status')).toContainText('type it instead');
  // What was typed is kept.
  await expect(page.getByLabel('Make a new piece')).toHaveValue('a small side table');
});

test('a refused microphone says so plainly', async ({ page }) => {
  await fakeMicrophone(page, { refused: true });
  await connect(page);
  await page.getByRole('button', { name: 'Hold to say it' }).dispatchEvent('pointerdown');

  await expect(page.getByTestId('furniture-status')).toContainText('microphone was refused');
});

test('while the server works out the words it says so, and a recording with no words says nothing was heard', async ({ page }) => {
  await fakeMicrophone(page);
  let answer: () => void = () => {};
  await page.route('**/api/transcribe**', async route => {
    await new Promise<void>(resolve => { answer = resolve; });
    await route.fulfill({ json: { text: '' } });
  });
  await connect(page);
  const talk = page.getByRole('button', { name: 'Hold to say it' });
  await talk.dispatchEvent('pointerdown');
  await page.waitForTimeout(300);
  await talk.dispatchEvent('pointerup');
  await expect(page.getByTestId('furniture-status')).toHaveText('Working out what you said…');
  answer();
  await expect(page.getByTestId('furniture-status')).toHaveText('Nothing was heard. Hold to speak again, or type it.');
});

test('a server without speech to text gives its reason', async ({ page }) => {
  await fakeMicrophone(page);
  await connect(page);
  // The test server has no Whisper set up, so the real endpoint answers.
  const talk = page.getByRole('button', { name: 'Hold to say it' });
  await talk.dispatchEvent('pointerdown');
  await page.waitForTimeout(300);
  await talk.dispatchEvent('pointerup');
  await expect(page.getByTestId('furniture-status')).toHaveText("Speech to text isn't set up on this server. Type it instead.");
});

test('a server error is not mistaken for silence', async ({ page }) => {
  await fakeMicrophone(page);
  await page.route('**/api/transcribe**', route => route.fulfill({ status: 500, body: 'Internal Server Error' }));
  await connect(page);
  const talk = page.getByRole('button', { name: 'Hold to say it' });
  await talk.dispatchEvent('pointerdown');
  await page.waitForTimeout(300);
  await talk.dispatchEvent('pointerup');
  await expect(page.getByTestId('furniture-status')).toHaveText("The server couldn't hear it. Try again, or type it.");
});
