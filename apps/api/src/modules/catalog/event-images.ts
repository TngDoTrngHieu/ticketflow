import { FileTypeValidator } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

export const eventImageLimit = 5;
export const eventImageMaxBytes = 2 * 1024 * 1024;

type Upload = { buffer: Buffer; mimetype: string; size: number };
export type EventImageUpload = { buffer: Buffer; mimeType: string; digest: string };
export type EventImage = { id: string };

export async function eventImageUploads(files: Upload[] | undefined) {
  if (!files?.length || files.length > eventImageLimit) {
    throw new ApiProblem(400, 'INVALID_EVENT_IMAGES', 'Select between one and five images');
  }
  const validator = new FileTypeValidator({ fileType: /^image\/(jpeg|png|webp)$/, overrideMimeType: true });
  const entries = await Promise.all(files.map(async file => {
    if (!await validator.isValid(file)) {
      throw new ApiProblem(400, 'INVALID_EVENT_IMAGE_TYPE', 'Only JPEG, PNG and WebP images are accepted');
    }
    const digest = createHash('sha256').update(file.buffer).digest('hex');
    return { buffer: file.buffer, mimeType: file.mimetype, digest };
  }));
  return [...new Map(entries.map(entry => [entry.digest, entry])).values()];
}
