import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_AUDIO_BYTES = 50 * 1024 * 1024; // 50 MB

const app = express();
app.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES },
});

function getGeminiClient(apiVersion?: string): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Falta configurar GEMINI_API_KEY en los secretos de AI Studio.');
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
    }
  }
  throw lastError;
}

function normalizeAudioMimeType(mimeType: string, originalName: string): string {
  const lower = mimeType.toLowerCase();
  if (lower === 'audio/x-m4a' || lower === 'audio/m4a') {
    return 'audio/mp4';
  }
  if (lower.startsWith('audio/')) {
    return lower;
  }
  const ext = path.extname(originalName).toLowerCase();
  const byExt: Record<string, string> = {
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.mp3': 'audio/mp3',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
    '.aac': 'audio/aac',
    '.flac': 'audio/flac',
  };
  return byExt[ext] ?? 'audio/mp4';
}

interface StructuredSessionResponse {
  title: string;
  subtitle: string;
  focusSummary: string;
  segments: Array<{
    topic: string;
    speaker: string;
    text: string;
    quote?: string;
  }>;
  improvements: Array<{
    category: 'app' | 'presentation' | 'landing';
    title: string;
    situation: string;
    action: string;
    impact: string;
  }>;
  playbookBlocks: Array<{
    title: string;
    subtitle: string;
    points: Array<{
      label: string;
      detail: string;
    }>;
  }>;
}

async function structureTranscriptWithGemini(
  ai: GoogleGenAI,
  rawText: string,
  preferredTitle?: string,
  notesContext?: string,
): Promise<StructuredSessionResponse> {
  const prompt = [
    'Eres un analista de producto, ventas y UX. Analiza fielmente el siguiente contenido en español (transcripción de reunión con cliente o notas) y organízalo con gran nivel de detalle.',
    preferredTitle ? `Título sugerido por el usuario: "${preferredTitle}".` : '',
    notesContext ? `Contexto adicional proporcionado por el usuario: "${notesContext}".` : '',
    'Reglas obligatorias:',
    '1. No inventes ni añadas información que no esté en el contenido base. Conserva términos exactos, ejemplos reales, cifras y matices importantes.',
    '2. En `segments`, desglosa toda la conversación cronológicamente por tema numerado (ej. "1. Pilares de valor", "2. Fórmula problema-solución...") e interviniente (`speaker`, ej. "Asesor / Cliente", "Equipo Técnico", o el rol que corresponda). No resumas demasiado: genera tantos bloques como cambios de tema o respuestas relevantes existan (normalmente entre 5 y 15 bloques en una reunión). Cuando haya frases memorables o textuales clave, inclúyelas en `quote`.',
    '3. En `improvements`, extrae todas las mejoras accionables clasificándolas con precisión en:',
    '   - `app`: mejoras del producto, funcionalidades, métricas, flujos o interfaz de la aplicación.',
    '   - `presentation`: mejoras de pitch, diapositivas, guion comercial, objeciones o discurso de ventas.',
    '   - `landing`: mejoras de página web, UX, copywriting, navegación o estrategia de precios.',
    '   Para cada mejora indica `situation` (situación o dolor actual), `action` (cambio concreto propuesto) e `impact` (beneficio esperado).',
    '4. En `playbookBlocks`, si en el audio o nota se explican métodos, pasos de cierre, criterios de diseño, comparativas o estrategias replicables, extrae 1 a 3 tarjetas resumen con puntos (`label` y `detail`). Si no aplica ningún framework o estrategia, devuelve un arreglo vacío.',
    '5. Longitudes: `title` <= 150 caracteres, `subtitle` <= 220, `focusSummary` <= 550.',
    '',
    'CONTENIDO BASE:',
    rawText.slice(0, 75000),
  ]
    .filter(Boolean)
    .join('\n');

  const requestConfig = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Título claro y descriptivo de la sesión.',
        },
        subtitle: {
          type: Type.STRING,
          description: 'Subtítulo breve con los ejes principales.',
        },
        focusSummary: {
          type: Type.STRING,
          description: 'Resumen ejecutivo de 1 a 3 frases.',
        },
        segments: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              topic: { type: Type.STRING, description: 'Tema numerado del bloque.' },
              speaker: { type: Type.STRING, description: 'Rol o nombre del interviniente.' },
              text: { type: Type.STRING, description: 'Desarrollo completo y fiel del bloque.' },
              quote: { type: Type.STRING, description: 'Cita literal textual relevante, si aplica.' },
            },
            required: ['topic', 'speaker', 'text'],
          },
        },
        improvements: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              category: {
                type: Type.STRING,
                enum: ['app', 'presentation', 'landing'],
                description: 'Área de la mejora.',
              },
              title: { type: Type.STRING, description: 'Título concreto de la acción.' },
              situation: { type: Type.STRING, description: 'Situación o problema detectado.' },
              action: { type: Type.STRING, description: 'Cambio o acción propuesta.' },
              impact: { type: Type.STRING, description: 'Impacto o resultado esperado.' },
            },
            required: ['category', 'title', 'situation', 'action', 'impact'],
          },
        },
        playbookBlocks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: 'Título de la tarjeta de estrategia o criterio.' },
              subtitle: { type: Type.STRING, description: 'Descripción breve del bloque.' },
              points: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING, description: 'Nombre o paso del punto.' },
                    detail: { type: Type.STRING, description: 'Explicación concreta.' },
                  },
                  required: ['label', 'detail'],
                },
              },
            },
            required: ['title', 'subtitle', 'points'],
          },
        },
      },
      required: [
        'title',
        'subtitle',
        'focusSummary',
        'segments',
        'improvements',
        'playbookBlocks',
      ],
    },
  };

  let response;
  try {
    response = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: requestConfig,
      }),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('503') || msg.includes('UNAVAILABLE')) {
      response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents: prompt,
          config: requestConfig,
        }),
      );
    } else {
      throw err;
    }
  }

  const rawJson = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawJson) as StructuredSessionResponse;
  return {
    title: (parsed.title || preferredTitle || 'Nueva sesión').slice(0, 160),
    subtitle: (parsed.subtitle || 'Transcripción y acuerdos procesados').slice(0, 240),
    focusSummary: (parsed.focusSummary || '').slice(0, 600),
    segments: Array.isArray(parsed.segments) ? parsed.segments.slice(0, 60) : [],
    improvements: Array.isArray(parsed.improvements) ? parsed.improvements.slice(0, 40) : [],
    playbookBlocks: Array.isArray(parsed.playbookBlocks)
      ? parsed.playbookBlocks.slice(0, 10)
      : [],
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/process-audio', upload.single('audio'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Debes adjuntar un archivo de audio válido.' });
      return;
    }

    const ai = getGeminiClient();
    const transcribeAi = getGeminiClient('v1beta');
    const mimeType = normalizeAudioMimeType(file.mimetype, file.originalname);
    const base64Audio = file.buffer.toString('base64');

    const transcriptionResponse = await withRetry(() =>
      transcribeAi.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Audio,
              },
            },
            {
              text: 'Transcribe íntegramente este audio en español de principio a fin sin omitir detalles ni ejemplos. Cuando participen varias personas, distingue claramente cada intervención por hablante.',
            },
          ],
        },
      }),
    );

    const rawTranscript = (transcriptionResponse.text ?? '').trim();
    if (!rawTranscript) {
      res.status(502).json({
        error: 'No se pudo obtener texto de la transcripción del audio. Intenta con otro archivo.',
      });
      return;
    }

    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;
    const notesContext =
      typeof req.body?.notesContext === 'string' ? req.body.notesContext.trim() : undefined;

    const structured = await structureTranscriptWithGemini(ai, rawTranscript, title, notesContext);

    res.json({
      rawTranscript: rawTranscript.slice(0, 80000),
      structured,
    });
  } catch (err) {
    console.error('Error en /api/process-audio:', err);
    const message =
      err instanceof Error ? err.message : 'Error inesperado procesando el audio.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/process-notes', async (req, res) => {
  try {
    const notesText = typeof req.body?.notesText === 'string' ? req.body.notesText.trim() : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;

    if (!notesText) {
      res.status(400).json({ error: 'Escribe o pega las notas antes de procesarlas.' });
      return;
    }

    const ai = getGeminiClient();
    const structured = await structureTranscriptWithGemini(ai, notesText, title);

    res.json({
      rawTranscript: notesText.slice(0, 80000),
      structured,
    });
  } catch (err) {
    console.error('Error en /api/process-notes:', err);
    const message =
      err instanceof Error ? err.message : 'Error inesperado procesando las notas.';
    res.status(500).json({ error: message });
  }
});

app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Ruta de API no encontrada.' });
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (!req.path.startsWith('/api/')) {
    next(err);
    return;
  }
  if (err instanceof multer.MulterError) {
    const msg =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'El archivo de audio supera el tamaño máximo permitido (50 MB).'
        : `Error al recibir el archivo de audio: ${err.message}`;
    res.status(400).json({ error: msg });
    return;
  }
  const message = err instanceof Error ? err.message : 'Error interno del servidor.';
  res.status(500).json({ error: message });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Cinco Taps Notes server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
