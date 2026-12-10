import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SharpTranscoder } from '../src/catalog/transcode.js';
import { PayloadTooLargeError, UnsupportedMediaError } from '../src/errors.js';
import { makeGif, makePng } from './helpers.js';

const transcoder = new SharpTranscoder({ maxWidth: 100, thumbWidth: 30, quality: 70 });
let dir: string;
const file = async (name: string, data: Buffer | string) => {
  const p = join(dir, name);
  await writeFile(p, data);
  return p;
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gifgooder-transcode-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('SharpTranscoder', () => {
  it('turns an animated GIF into an animated WebP with the same frames and timing', async () => {
    const out = await transcoder.transcode(await file('a.gif', await makeGif({ frames: 4, delay: 80 })));
    const meta = await sharp(out.media, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(4);
    expect(meta.delay).toEqual([80, 80, 80, 80]);
    expect(out).toMatchObject({ frames: 4, durationMs: 320, width: 64, height: 48 });
  });

  it('caps width at the configured maximum and keeps aspect ratio', async () => {
    const out = await transcoder.transcode(await file('big.gif', await makeGif({ width: 400, height: 200, frames: 2 })));
    expect(out.width).toBe(100);
    expect(out.height).toBe(50);
    expect(out.frames).toBe(2);
  });

  it('never enlarges small images', async () => {
    const out = await transcoder.transcode(await file('small.png', await makePng(40, 30)));
    expect(out).toMatchObject({ width: 40, height: 30, frames: 1, durationMs: 0 });
  });

  it('produces a small static first-frame thumbnail', async () => {
    const out = await transcoder.transcode(await file('t.gif', await makeGif({ width: 200, height: 100, frames: 3 })));
    const meta = await sharp(out.thumb, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages ?? 1).toBe(1);
    expect(out.thumbWidth).toBe(30);
    expect(out.thumbHeight).toBe(15);
  });

  it('rejects things that are not images, judging by content not extension', async () => {
    await expect(transcoder.transcode(await file('fake.gif', 'definitely not an image'))).rejects.toBeInstanceOf(
      UnsupportedMediaError,
    );
  });

  it('counts every frame towards the pixel limit, so a long animation cannot sneak past', async () => {
    // 64x48 is only 3,072 px per frame, but 4 frames is 12,288 > 10,000.
    const strict = new SharpTranscoder({ maxWidth: 100, thumbWidth: 30, quality: 70, maxInputPixels: 10_000 });
    const gif = await file('long.gif', await makeGif({ frames: 4 }));
    await expect(strict.transcode(gif)).rejects.toBeInstanceOf(PayloadTooLargeError);
    await expect(transcoder.transcode(gif)).resolves.toMatchObject({ frames: 4 });
  });

  it('rejects SVG', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    await expect(transcoder.transcode(await file('x.svg', svg))).rejects.toBeInstanceOf(UnsupportedMediaError);
  });
});
