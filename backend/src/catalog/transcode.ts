import sharp, { type Metadata } from 'sharp';
import { PayloadTooLargeError, UnsupportedMediaError, ValidationError } from '../errors.js';

export interface TranscodeResult {
  /** Animated (or still) WebP, capped at the configured max width. */
  media: Buffer;
  /** Small static WebP of the first frame. */
  thumb: Buffer;
  width: number;
  height: number;
  frames: number;
  durationMs: number;
  thumbWidth: number;
  thumbHeight: number;
}

/** Turns an uploaded image into our canonical WebP pair. Swap for ffmpeg-backed video support later. */
export interface Transcoder {
  transcode(inputPath: string): Promise<TranscodeResult>;
}

export interface TranscoderOptions {
  maxWidth: number;
  thumbWidth: number;
  quality: number;
  /** Cap on decoded pixels, counted across all frames of an animation. Default 50 million. */
  maxInputPixels?: number;
}

const ACCEPTED_FORMATS = new Set(['gif', 'webp', 'png', 'jpeg']);
/** Default decompression-bomb guard; sharp counts every frame of an animation towards it. */
const DEFAULT_MAX_INPUT_PIXELS = 50_000_000;

export class SharpTranscoder implements Transcoder {
  constructor(private readonly opts: TranscoderOptions) {}

  async transcode(inputPath: string): Promise<TranscodeResult> {
    const { maxWidth, thumbWidth, quality } = this.opts;
    const limitInputPixels = this.opts.maxInputPixels ?? DEFAULT_MAX_INPUT_PIXELS;
    const open = (animated: boolean) => sharp(inputPath, { animated, limitInputPixels, failOn: 'error' });

    let probe: Metadata;
    try {
      probe = await open(true).metadata();
    } catch (err) {
      const message = (err as Error).message;
      if (/pixel limit/i.test(message)) {
        throw new PayloadTooLargeError('Image is too large to process (too many pixels across all frames)');
      }
      throw new UnsupportedMediaError(`Could not read image: ${message}`);
    }
    if (!probe.format || !ACCEPTED_FORMATS.has(probe.format)) {
      throw new UnsupportedMediaError(
        `Unsupported image format "${probe.format ?? 'unknown'}" (accepted: gif, webp, png, jpeg)`,
      );
    }
    const srcWidth = probe.width;
    if (!srcWidth) throw new ValidationError('Image has no readable dimensions');
    const frames = probe.pages ?? 1;
    const animated = frames > 1;

    try {
      let pipeline = open(animated);
      if (!animated) pipeline = pipeline.rotate(); // honour EXIF orientation on stills
      const media = await pipeline
        .resize({ width: Math.min(srcWidth, maxWidth), withoutEnlargement: true })
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });

      const thumb = await sharp(inputPath, { limitInputPixels, failOn: 'error' })
        .rotate()
        .resize({ width: thumbWidth, withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });

      const outFrames = media.info.pages ?? 1;
      const outHeight = media.info.pageHeight ?? media.info.height;
      return {
        media: media.data,
        thumb: thumb.data,
        width: media.info.width,
        height: outHeight,
        frames: outFrames,
        durationMs: (probe.delay ?? []).reduce((a, b) => a + b, 0),
        thumbWidth: thumb.info.width,
        thumbHeight: thumb.info.height,
      };
    } catch (err) {
      if (err instanceof ValidationError || err instanceof UnsupportedMediaError || err instanceof PayloadTooLargeError) throw err;
      throw new UnsupportedMediaError(`Could not convert image: ${(err as Error).message}`);
    }
  }
}
