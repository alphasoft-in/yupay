import crypto from 'crypto';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

let cachedClient: S3Client | null = null;

export function isS3Configured(): boolean {
  return Boolean(
    process.env.AWS_ENDPOINT_URL_S3 &&
      process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY
  );
}

export function getS3Bucket(): string {
  return (process.env.S3_BUCKET_NAME || 'assets').trim();
}

function getS3Client(): S3Client {
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: process.env.AWS_REGION || 'us-east-2',
      endpoint: process.env.AWS_ENDPOINT_URL_S3,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
      },
    });
  }
  return cachedClient;
}

/**
 * Sube una imagen data:image/...;base64,... a Neon Object Storage (S3)
 * y devuelve la URI interna "s3://<bucket>/<key>".
 * Si S3 no está configurado o falla, devuelve null para permitir respaldo seguro.
 */
export async function uploadDataUrlToS3(
  keyPrefix: string,
  dataUrl: string
): Promise<string | null> {
  if (!isS3Configured()) return null;
  const trimmed = String(dataUrl || '').trim();
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/.exec(trimmed);
  if (!match) return null;

  const contentType = match[1].toLowerCase();
  const ext = contentType.includes('png')
    ? 'png'
    : contentType.includes('webp')
      ? 'webp'
      : 'jpg';
  const cleanBase64 = match[2].replace(/\s+/g, '');
  const body = Buffer.from(cleanBase64, 'base64');
  if (body.length === 0) return null;

  const bucket = getS3Bucket();
  const uid = crypto.randomBytes(6).toString('hex');
  const key = `${keyPrefix.replace(/^\/+|\/+$/g, '')}/${Date.now()}-${uid}.${ext}`;

  try {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    return `s3://${bucket}/${key}`;
  } catch (err) {
    console.error('[S3] Error subiendo imagen a Neon Object Storage:', err);
    return null;
  }
}

/**
 * Convierte una referencia "s3://<bucket>/<key>" en una URL firmada HTTPS (SigV4 local, <1ms).
 * Si el valor ya es una URL https:// o data:image/... heredado, lo devuelve intacto.
 */
export async function resolveStoredPhotoUrl(
  stored: string | null | undefined,
  expiresInSeconds = 3600
): Promise<string | undefined> {
  if (!stored) return undefined;
  const trimmed = stored.trim();
  if (!trimmed.startsWith('s3://')) {
    return trimmed;
  }
  if (!isS3Configured()) {
    return undefined;
  }
  const withoutScheme = trimmed.slice('s3://'.length);
  const slashIdx = withoutScheme.indexOf('/');
  if (slashIdx <= 0) return undefined;

  const bucket = withoutScheme.slice(0, slashIdx);
  const key = withoutScheme.slice(slashIdx + 1);
  if (!bucket || !key) return undefined;

  try {
    return await getSignedUrl(
      getS3Client(),
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: expiresInSeconds }
    );
  } catch (err) {
    console.error('[S3] Error firmando URL de imagen:', err);
    return undefined;
  }
}

/**
 * Descarga una referencia "s3://<bucket>/<key>" desde Neon Object Storage en el servidor
 * y la devuelve como data:image/...;base64,... para que face-api.js en el Kiosko
 * pueda leer los píxeles del canvas sin bloqueos CORS y con soporte offline.
 */
export async function resolveStoredPhotoAsDataUrl(
  stored: string | null | undefined
): Promise<string | undefined> {
  if (!stored) return undefined;
  const trimmed = stored.trim();
  if (!trimmed.startsWith('s3://')) {
    return trimmed;
  }
  if (!isS3Configured()) {
    return undefined;
  }
  const withoutScheme = trimmed.slice('s3://'.length);
  const slashIdx = withoutScheme.indexOf('/');
  if (slashIdx <= 0) return undefined;

  const bucket = withoutScheme.slice(0, slashIdx);
  const key = withoutScheme.slice(slashIdx + 1);
  if (!bucket || !key) return undefined;

  try {
    const resp = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!resp.Body) return undefined;
    const bytes = await resp.Body.transformToByteArray();
    const contentType = resp.ContentType || 'image/jpeg';
    return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;
  } catch (err) {
    console.error('[S3] Error descargando foto para Kiosko:', err);
    return undefined;
  }
}

export async function uploadBufferToS3(
  key: string,
  body: Buffer,
  contentType = 'application/octet-stream'
): Promise<string | null> {
  if (!isS3Configured()) return null;
  const bucket = getS3Bucket();
  const cleanKey = key.replace(/^\/+|\/+$/g, '');
  try {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: cleanKey,
        Body: body,
        ContentType: contentType,
      })
    );
    return `s3://${bucket}/${cleanKey}`;
  } catch (err) {
    console.error('[S3] Error subiendo buffer:', err);
    return null;
  }
}

export async function downloadBufferFromS3(stored: string | null | undefined): Promise<Buffer | null> {
  if (!stored || !stored.trim().startsWith('s3://') || !isS3Configured()) return null;
  const withoutScheme = stored.trim().slice('s3://'.length);
  const slashIdx = withoutScheme.indexOf('/');
  if (slashIdx <= 0) return null;
  const bucket = withoutScheme.slice(0, slashIdx);
  const key = withoutScheme.slice(slashIdx + 1);
  if (!bucket || !key) return null;

  try {
    const resp = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!resp.Body) return null;
    const bytes = await resp.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch (err) {
    console.error('[S3] Error descargando buffer:', err);
    return null;
  }
}
