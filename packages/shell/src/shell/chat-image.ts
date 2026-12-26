/** Images of the chat pane: shrinking one before it is uploaded, and reading one back. */
import { chatRequest } from './directed-chat.ts';

/** What the host keeps of one image (`mcp/chat-images.ts`). */
export const CHAT_IMAGE_MAX_BYTES = 1024 * 1024;
export const CHAT_IMAGES_PER_MESSAGE = 4;
const KEPT = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** The longest side a shrunk picture keeps: enough to read a screenshot. */
const LONGEST = 1600;

export interface ChatImage { id: string; type: string; bytes: number; width: number | null; height: number | null }

/** The size a picture is drawn at so that its longest side is at most `longest`; never larger than it is. */
export function fitWithin(width: number, height: number, longest: number): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/**
 * The picture as the host takes it: as it is when it is already small enough and of a kept format, else redrawn
 * smaller as WebP, with less quality and then fewer pixels until it fits. Throws when it cannot be read as a picture.
 */
export async function shrinkImage(file: Blob): Promise<{ data: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    if (file.size <= CHAT_IMAGE_MAX_BYTES && KEPT.has(file.type)) {
      return { data: base64(new Uint8Array(await file.arrayBuffer())), width: bitmap.width, height: bitmap.height };
    }
    for (let longest = LONGEST; longest >= 320; longest = Math.round(longest * 0.75)) {
      const size = fitWithin(bitmap.width, bitmap.height, longest);
      const canvas = document.createElement('canvas');
      canvas.width = size.width; canvas.height = size.height;
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, size.width, size.height);
      for (const quality of [0.85, 0.7, 0.5]) {
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', quality));
        if (blob && blob.size <= CHAT_IMAGE_MAX_BYTES) return { data: base64(new Uint8Array(await blob.arrayBuffer())), ...size };
      }
    }
    throw new Error('The picture cannot be made small enough.');
  } finally { bitmap.close(); }
}

/** Shrinks and uploads one picture; the host answers with what it kept. */
export async function uploadChatImage(artifactId: string, file: Blob): Promise<ChatImage> {
  const shrunk = await shrinkImage(file);
  return (await chatRequest<{ image: ChatImage }>(artifactId, 'upload_image', shrunk)).image;
}

const loaded = new Map<string, Promise<string>>();
/** One image as an address the page can show; asked for once, and again only after a failure. */
export function chatImageSource(artifactId: string, id: string): Promise<string> {
  const key = artifactId + '/' + id;
  let source = loaded.get(key);
  if (!source) {
    source = chatRequest<{ image: { type: string; data: string } }>(artifactId, 'image', { image_id: id })
      .then(({ image }) => 'data:' + image.type + ';base64,' + image.data);
    source.catch(() => loaded.delete(key));
    loaded.set(key, source);
  }
  return source;
}
