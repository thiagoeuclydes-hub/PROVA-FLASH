import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { AiNotConfiguredError, gradeAnswerSheet, type QuestionInput } from './lib/grader.ts';
import {
  claimFirstAdmin,
  getAuthStatus,
  verifyLogin,
  verifyRequestAuth,
} from './lib/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '10mb' }));

interface GradeRequestBody {
  imageBase64: string;
  mimeType: string;
  questions: QuestionInput[];
}

app.get('/api/auth/status', (_req, res) => {
  res.json(getAuthStatus());
});

app.post('/api/auth/setup', (req, res) => {
  const { username, password } = (req.body || {}) as {
    username?: string;
    password?: string;
  };
  if (typeof username !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'Informe usuário e senha.' });
    return;
  }

  const result = claimFirstAdmin(username, password);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }

  res.json({ token: result.token, username: result.username });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = (req.body || {}) as {
    username?: string;
    password?: string;
  };
  if (typeof username !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'Informe usuário e senha.' });
    return;
  }

  const clientIp = req.ip || 'unknown';
  const result = verifyLogin(username, password, clientIp);
  if (!result.ok) {
    res.status(result.status || 401).json({ error: result.error });
    return;
  }

  res.json({ token: result.token, username: result.username });
});

app.post('/api/grade', async (req, res) => {
  const session = await verifyRequestAuth(req.headers.authorization);
  if (!session.valid) {
    res.status(401).json({ error: 'Sessão expirada ou não autenticada. Faça login para corrigir.' });
    return;
  }

  try {
    const body = req.body as Partial<GradeRequestBody>;
    if (!body?.imageBase64 || typeof body.imageBase64 !== 'string') {
      res.status(400).json({ error: 'Imagem do cartão-resposta não enviada.' });
      return;
    }

    if (!Array.isArray(body.questions) || body.questions.length === 0 || body.questions.length > 30) {
      res.status(400).json({ error: 'Lista de questões inválida (deve ter entre 1 e 30 questões).' });
      return;
    }

    const parsed = await gradeAnswerSheet({
      imageBase64: body.imageBase64,
      mimeType: body.mimeType,
      questions: body.questions,
    });
    res.json(parsed);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      res.status(501).json({ code: err.code, error: err.message });
      return;
    }
    console.error('Erro na rota /api/grade:', err);
    const message = err instanceof Error ? err.message : 'Erro interno ao processar a imagem.';
    res.status(500).json({ error: `Falha na leitura óptica: ${message}` });
  }
});

async function startServer() {
  const PORT = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
