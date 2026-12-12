import { Injectable } from '@angular/core';

export interface FaceValidationResult {
  isValid: boolean;
  reason?: 'OK' | 'LIGHTING' | 'OBSTRUCTION_HAND' | 'NO_FACE' | 'NO_FACIAL_FEATURES' | 'ASYMMETRY';
  message?: string;
  metrics?: {
    skinRatio: number;
    avgLuminance: number;
    stdDev: number;
    ocularContrast: number;
    symmetryError: number;
  };
}

export interface BiometricComparisonResult {
  match: boolean;
  score: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'FAILED';
  message: string;
}

type FaceApiModule = typeof import('@vladmandic/face-api');

@Injectable({
  providedIn: 'root'
})
export class BiometricVisionService {
  private faceApi: FaceApiModule | null = null;
  private modelsLoadPromise: Promise<boolean> | null = null;
  private modelsReady = false;
  private descriptorCache = new Map<string, Float32Array[]>();

  /**
   * Precarga bajo demanda la librería neural (@vladmandic/face-api) y los pesos locales en /models.
   */
  preloadModels(): Promise<boolean> {
    if (this.modelsReady && this.faceApi) {
      return Promise.resolve(true);
    }
    if (this.modelsLoadPromise) {
      return this.modelsLoadPromise;
    }

    this.modelsLoadPromise = (async () => {
      try {
        if (typeof window === 'undefined') return false;
        const api = await import('@vladmandic/face-api');
        const modelUri = '/models';
        await Promise.all([
          api.nets.tinyFaceDetector.loadFromUri(modelUri),
          api.nets.faceLandmark68TinyNet.loadFromUri(modelUri),
          api.nets.faceRecognitionNet.loadFromUri(modelUri),
        ]);
        this.faceApi = api;
        this.modelsReady = true;
        return true;
      } catch (err) {
        console.warn('No se pudieron cargar los modelos biométricos neurales, se usará respaldo óptico:', err);
        this.modelsLoadPromise = null;
        return false;
      }
    })();

    return this.modelsLoadPromise;
  }

  private async waitForModels(timeoutMs = 5000): Promise<boolean> {
    if (this.modelsReady && this.faceApi) return true;
    const loader = this.preloadModels();
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs));
    return Promise.race([loader, timeout]);
  }

  private drawCenteredSquare(source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement, size: number, flipX = false): HTMLCanvasElement | null {
    const srcW = source instanceof HTMLVideoElement
      ? source.videoWidth
      : (source instanceof HTMLImageElement ? (source.naturalWidth || source.width) : source.width);
    const srcH = source instanceof HTMLVideoElement
      ? source.videoHeight
      : (source instanceof HTMLImageElement ? (source.naturalHeight || source.height) : source.height);

    if (!srcW || !srcH) return null;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const minDim = Math.min(srcW, srcH);
    const sx = (srcW - minDim) / 2;
    const sy = (srcH - minDim) / 2;

    if (flipX) {
      ctx.save();
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(source, sx, sy, minDim, minDim, 0, 0, size, size);
      ctx.restore();
    } else {
      ctx.drawImage(source, sx, sy, minDim, minDim, 0, 0, size, size);
    }

    return canvas;
  }

  private drawContainedSquare(source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement, size: number, flipX = false): HTMLCanvasElement | null {
    const srcW = source instanceof HTMLVideoElement
      ? source.videoWidth
      : (source instanceof HTMLImageElement ? (source.naturalWidth || source.width) : source.width);
    const srcH = source instanceof HTMLVideoElement
      ? source.videoHeight
      : (source instanceof HTMLImageElement ? (source.naturalHeight || source.height) : source.height);

    if (!srcW || !srcH) return null;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, size, size);

    const scale = Math.min(size / srcW, size / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    const dx = (size - dw) / 2;
    const dy = (size - dh) / 2;

    if (flipX) {
      ctx.save();
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(source, 0, 0, srcW, srcH, dx, dy, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(source, 0, 0, srcW, srcH, dx, dy, dw, dh);
    }

    return canvas;
  }

  private getOpticalMetrics(canvasOrVideo: HTMLCanvasElement | HTMLVideoElement): {
    avgLuminance: number;
    stdDev: number;
    skinRatio: number;
    symmetryError: number;
    ocularContrast: number;
  } | null {
    const sample = this.drawCenteredSquare(canvasOrVideo, 64, false);
    if (!sample) return null;
    const ctx = sample.getContext('2d');
    if (!ctx) return null;

    const dim = 64;
    const data = ctx.getImageData(0, 0, dim, dim).data;
    const gray = new Float32Array(dim * dim);
    let totalLum = 0;
    let skinPixels = 0;

    for (let i = 0; i < dim * dim; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = y;
      totalLum += y;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (cb >= 65 && cb <= 140 && cr >= 122 && cr <= 185) {
        skinPixels++;
      }
    }

    const avgLuminance = totalLum / (dim * dim);
    const skinRatio = skinPixels / (dim * dim);
    let varSum = 0;
    for (let i = 0; i < dim * dim; i++) {
      const d = gray[i] - avgLuminance;
      varSum += d * d;
    }
    const stdDev = Math.sqrt(varSum / (dim * dim));

    let symDiff = 0;
    for (let y = 12; y < 52; y++) {
      for (let x = 0; x < 32; x++) {
        symDiff += Math.abs(gray[y * dim + x] - gray[y * dim + (dim - 1 - x)]);
      }
    }
    const symmetryError = symDiff / (40 * 32 * 255);

    return { avgLuminance, stdDev, skinRatio, symmetryError, ocularContrast: 0.05 };
  }

  /**
   * Verifica si existe un rostro humano real en la captura en vivo, usando detector neural
   * TinyFaceDetector y descartando lente tapado, pantallas oscuras u obstrucción por mano.
   */
  async validateLiveFace(sourceCanvasOrVideo: HTMLCanvasElement | HTMLVideoElement): Promise<FaceValidationResult> {
    try {
      if (sourceCanvasOrVideo instanceof HTMLVideoElement) {
        if (sourceCanvasOrVideo.readyState < 2 || sourceCanvasOrVideo.videoWidth === 0) {
          return {
            isValid: false,
            reason: 'NO_FACE',
            message: 'La cámara aún se está estabilizando. Intente marcar nuevamente en 1 segundo.'
          };
        }
      }

      const metrics = this.getOpticalMetrics(sourceCanvasOrVideo);
      if (!metrics) {
        return { isValid: false, reason: 'NO_FACE', message: 'No se pudo capturar imagen válida desde la cámara.' };
      }

      if (metrics.avgLuminance < 12 || (metrics.avgLuminance < 22 && metrics.stdDev < 8)) {
        return {
          isValid: false,
          reason: 'LIGHTING',
          message: 'Lente cubierto o iluminación muy oscura. Por favor encuadre su rostro con luz frontal.',
          metrics
        };
      }

      if (metrics.avgLuminance > 250 && metrics.stdDev < 12) {
        return {
          isValid: false,
          reason: 'LIGHTING',
          message: 'Iluminación excesiva o destello directo sobre la cámara. Evite el contraluz.',
          metrics
        };
      }

      if (metrics.skinRatio > 0.90 && metrics.stdDev < 20) {
        return {
          isValid: false,
          reason: 'OBSTRUCTION_HAND',
          message: 'Se detectó una mano u objeto cubriendo la cámara. Retire la mano y encuadre su rostro.',
          metrics
        };
      }

      const workCanvas = this.drawCenteredSquare(sourceCanvasOrVideo, 360, false);
      const containedCanvas = this.drawContainedSquare(sourceCanvasOrVideo, 360, false);
      const hasNeural = await this.waitForModels(4500);

      if (hasNeural && this.faceApi && workCanvas) {
        let detection = await this.faceApi
          .detectSingleFace(workCanvas, new this.faceApi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.25 }));

        if (!detection) {
          detection = await this.faceApi
            .detectSingleFace(workCanvas, new this.faceApi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.16 }));
        }

        if (!detection && containedCanvas) {
          detection = await this.faceApi
            .detectSingleFace(containedCanvas, new this.faceApi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.16 }));
        }

        if (!detection || detection.box.width < 28 || detection.box.height < 28) {
          return {
            isValid: false,
            reason: 'NO_FACE',
            message: 'No se detecta un rostro claro frente al visor. Colóquese mirando al centro de la cámara.',
            metrics
          };
        }

        return { isValid: true, reason: 'OK', metrics };
      }

      // Respaldo óptico tolerante solo si modelos aún no terminan de cargar en modo offline
      if (metrics.skinRatio < 0.04) {
        return {
          isValid: false,
          reason: 'NO_FACE',
          message: 'No se detecta un rostro en el visor. Colóquese centrado frente a la cámara.',
          metrics
        };
      }

      if (metrics.stdDev < 10) {
        return {
          isValid: false,
          reason: 'NO_FACIAL_FEATURES',
          message: 'Imagen sin definición facial suficiente. Acerque su rostro a la cámara.',
          metrics
        };
      }

      return { isValid: true, reason: 'OK', metrics };
    } catch (e) {
      console.warn('Error en validación óptica facial:', e);
      return { isValid: false, reason: 'NO_FACE', message: 'Error procesando video biométrico.' };
    }
  }

  private getCacheKey(dataUrl: string): string {
    return `${dataUrl.length}_${dataUrl.slice(0, 64)}_${dataUrl.slice(-48)}`;
  }

  private async extractNeuralDescriptors(
    input: HTMLImageElement | HTMLCanvasElement,
    includeMirrored: boolean
  ): Promise<Float32Array[]> {
    if (!this.faceApi) return [];
    const results: Float32Array[] = [];

    const detectFromCanvas = async (canvas: HTMLCanvasElement): Promise<Float32Array | null> => {
      if (!this.faceApi) return null;
      const attempt1 = await this.faceApi
        .detectSingleFace(canvas, new this.faceApi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.25 }))
        .withFaceLandmarks(true)
        .withFaceDescriptor();
      if (attempt1?.descriptor) return attempt1.descriptor;

      const attempt2 = await this.faceApi
        .detectSingleFace(canvas, new this.faceApi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.14 }))
        .withFaceLandmarks(true)
        .withFaceDescriptor();
      return attempt2?.descriptor || null;
    };

    const tryVariants = async (flipX: boolean) => {
      const squareCanvas = this.drawCenteredSquare(input, 360, flipX);
      if (squareCanvas) {
        const dSquare = await detectFromCanvas(squareCanvas);
        if (dSquare) results.push(dSquare);
      }
      const srcW = input instanceof HTMLImageElement ? (input.naturalWidth || input.width) : input.width;
      const srcH = input instanceof HTMLImageElement ? (input.naturalHeight || input.height) : input.height;
      if (!results.length || Math.abs(srcW - srcH) > 10) {
        const containedCanvas = this.drawContainedSquare(input, 360, flipX);
        if (containedCanvas) {
          const dContained = await detectFromCanvas(containedCanvas);
          if (dContained) results.push(dContained);
        }
      }
    };

    await tryVariants(false);

    if (includeMirrored) {
      await tryVariants(true);
    }

    return results;
  }

  /**
   * Compara biométricamente la foto de referencia contra la captura en vivo usando
   * embeddings faciales neurales de 128 dimensiones (invariante a distancia, escala,
   * iluminación y orientación espejo), con respaldo multi-escala ZNCC.
   */
  async compareBiometricFaces(
    referenceDataUrl: string,
    liveCanvasOrDataUrl: HTMLCanvasElement | string
  ): Promise<BiometricComparisonResult> {
    try {
      const refImg = await this.loadImage(referenceDataUrl);
      const liveSource: HTMLImageElement | HTMLCanvasElement =
        typeof liveCanvasOrDataUrl === 'string'
          ? await this.loadImage(liveCanvasOrDataUrl)
          : liveCanvasOrDataUrl;

      const hasNeural = await this.waitForModels(15000);

      if (!hasNeural || !this.faceApi) {
        return {
          match: false,
          score: 0,
          confidence: 'FAILED',
          message: 'El motor biométrico facial aún está cargando. Espere unos segundos y vuelva a intentarlo.'
        };
      }

      const refCacheKey = this.getCacheKey(referenceDataUrl);
      let refDescriptors = this.descriptorCache.get(refCacheKey);
      if (!refDescriptors) {
        refDescriptors = await this.extractNeuralDescriptors(refImg, true);
        if (refDescriptors.length > 0) {
          if (this.descriptorCache.size > 150) {
            const firstKey = this.descriptorCache.keys().next().value;
            if (firstKey) this.descriptorCache.delete(firstKey);
          }
          this.descriptorCache.set(refCacheKey, refDescriptors);
        }
      }

      const liveDescriptors = await this.extractNeuralDescriptors(liveSource, false);

      if (liveDescriptors.length === 0) {
        return {
          match: false,
          score: 0,
          confidence: 'FAILED',
          message: 'No se detectó un rostro claro en la captura en vivo. Mire de frente a la cámara.'
        };
      }

      if (refDescriptors.length > 0) {
        let bestDist = Infinity;
        for (const rDesc of refDescriptors) {
          for (const lDesc of liveDescriptors) {
            const d = this.faceApi.euclideanDistance(rDesc, lDesc);
            if (d < bestDist) bestDist = d;
          }
        }

        // Calibración ResNet-34 optimizada para cámaras tablet/móvil en iluminación real (umbral operativo d <= 0.69):
        // d <= 0.69 -> 60%..99.6% (Aprobado); d > 0.69 -> <58% (Rechazado)
        const thresholdDist = 0.69;
        let calibratedScore = 0;
        if (bestDist <= thresholdDist) {
          calibratedScore = 60 + ((thresholdDist - bestDist) / 0.51) * 39.6;
        } else {
          calibratedScore = Math.max(0, 58 - ((bestDist - thresholdDist) / 0.35) * 58);
        }

        const finalScore = Math.round(Math.max(0, Math.min(99.6, calibratedScore)) * 10) / 10;
        const match = bestDist <= thresholdDist;

        return {
          match,
          score: finalScore,
          confidence: finalScore >= 82 ? 'HIGH' : (match ? 'MEDIUM' : 'LOW'),
          message: match
            ? `Coincidencia biométrica verificada (${finalScore}%).`
            : `Rostro no coincide con el perfil oficial (Coincidencia: ${finalScore}% - Mínimo requerido: 60%).`
        };
      }

      // Respaldo estricto solo cuando el rostro en vivo sí fue validado neuralmente pero la foto histórica de referencia no extrajo embedding
      return this.fallbackPixelCompare(refImg, liveSource);
    } catch (e) {
      console.warn('Error comparando fotos biométricas:', e);
      return {
        match: false,
        score: 0,
        confidence: 'FAILED',
        message: 'No se pudo procesar la comparación biométrica.'
      };
    }
  }

  private fallbackPixelCompare(
    refImg: HTMLImageElement,
    liveSource: HTMLImageElement | HTMLCanvasElement
  ): BiometricComparisonResult {
    const dim = 64;
    const liveCanvas = this.drawCenteredSquare(liveSource, dim, false);
    if (!liveCanvas) {
      return { match: false, score: 0, confidence: 'FAILED', message: 'No se pudo procesar la imagen en vivo.' };
    }
    const ctxLive = liveCanvas.getContext('2d');
    if (!ctxLive) {
      return { match: false, score: 0, confidence: 'FAILED', message: 'Contexto de imagen no disponible.' };
    }

    const extractGrayAndGrad = (canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!;
      const d = ctx.getImageData(0, 0, dim, dim).data;
      const g = new Float32Array(dim * dim);
      for (let i = 0; i < dim * dim; i++) {
        g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      }
      return { gray: g, grad: this.computeGradients(g, dim, dim) };
    };

    const liveMaps = extractGrayAndGrad(liveCanvas);
    let bestCombined = 0;

    for (const flip of [false, true]) {
      const refCanvas = this.drawCenteredSquare(refImg, dim, flip);
      if (!refCanvas) continue;
      const refMaps = extractGrayAndGrad(refCanvas);

      const shifts = [-6, -3, 0, 3, 6];
      for (const dy of shifts) {
        for (const dx of shifts) {
          let numLum = 0, daLum = 0, dbLum = 0;
          let numGrad = 0, daGrad = 0, dbGrad = 0;
          let maLum = 0, mbLum = 0, maGrad = 0, mbGrad = 0, count = 0;

          for (let y = 10; y <= 54; y++) {
            const ny = y + dy;
            if (ny < 0 || ny >= dim) continue;
            for (let x = 12; x <= 52; x++) {
              const nx = x + dx;
              if (nx < 0 || nx >= dim) continue;
              const ex = (x - 32) / 20;
              const ey = (y - 32) / 22;
              if (ex * ex + ey * ey <= 1.0) {
                const iA = y * dim + x;
                const iB = ny * dim + nx;
                maLum += refMaps.gray[iA];
                mbLum += liveMaps.gray[iB];
                maGrad += refMaps.grad[iA];
                mbGrad += liveMaps.grad[iB];
                count++;
              }
            }
          }

          if (count > 0) {
            maLum /= count; mbLum /= count;
            maGrad /= count; mbGrad /= count;
            for (let y = 10; y <= 54; y++) {
              const ny = y + dy;
              if (ny < 0 || ny >= dim) continue;
              for (let x = 12; x <= 52; x++) {
                const nx = x + dx;
                if (nx < 0 || nx >= dim) continue;
                const ex = (x - 32) / 20;
                const ey = (y - 32) / 22;
                if (ex * ex + ey * ey <= 1.0) {
                  const iA = y * dim + x;
                  const iB = ny * dim + nx;
                  const vLA = refMaps.gray[iA] - maLum;
                  const vLB = liveMaps.gray[iB] - mbLum;
                  numLum += vLA * vLB; daLum += vLA * vLA; dbLum += vLB * vLB;
                  const vGA = refMaps.grad[iA] - maGrad;
                  const vGB = liveMaps.grad[iB] - mbGrad;
                  numGrad += vGA * vGB; daGrad += vGA * vGA; dbGrad += vGB * vGB;
                }
              }
            }
            const cLum = daLum > 0 && dbLum > 0 ? Math.max(0, numLum / Math.sqrt(daLum * dbLum)) : 0;
            const cGrad = daGrad > 0 && dbGrad > 0 ? Math.max(0, numGrad / Math.sqrt(daGrad * dbGrad)) : 0;
            const combined = cGrad * 0.55 + cLum * 0.45;
            if (combined > bestCombined) bestCombined = combined;
          }
        }
      }
    }

    let calibratedScore = 0;
    if (bestCombined >= 0.48) {
      calibratedScore = 65 + ((bestCombined - 0.48) / 0.42) * 34;
    } else if (bestCombined >= 0.30) {
      calibratedScore = 40 + ((bestCombined - 0.30) / 0.18) * 18;
    } else {
      calibratedScore = (bestCombined / 0.30) * 40;
    }
    const finalScore = Math.round(Math.max(0, Math.min(99.2, calibratedScore)) * 10) / 10;
    const match = finalScore >= 60.0;
    return {
      match,
      score: finalScore,
      confidence: finalScore >= 82 ? 'HIGH' : (match ? 'MEDIUM' : 'LOW'),
      message: match
        ? `Coincidencia biométrica verificada (${finalScore}%).`
        : `Rostro no coincide con el perfil oficial (Coincidencia: ${finalScore}% - Mínimo requerido: 60%).`
    };
  }

  private computeGradients(gray: Float32Array, w: number, h: number): Float32Array {
    const grad = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const gx = gray[y * w + (x + 1)] - gray[y * w + (x - 1)];
        const gy = gray[(y + 1) * w + x] - gray[(y - 1) * w + x];
        grad[y * w + x] = Math.sqrt(gx * gx + gy * gy);
      }
    }
    return grad;
  }

  private loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (!src.startsWith('data:') && !src.startsWith('blob:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = async (err) => {
        if (!src.startsWith('data:') && !src.startsWith('blob:')) {
          try {
            const resp = await fetch(src, { mode: 'cors' });
            if (resp.ok) {
              const blob = await resp.blob();
              const objUrl = URL.createObjectURL(blob);
              const fallbackImg = new Image();
              fallbackImg.onload = () => {
                URL.revokeObjectURL(objUrl);
                resolve(fallbackImg);
              };
              fallbackImg.onerror = (e2) => {
                URL.revokeObjectURL(objUrl);
                reject(e2);
              };
              fallbackImg.src = objUrl;
              return;
            }
          } catch (_) { }
        }
        reject(err);
      };
      img.src = src;
    });
  }
}
