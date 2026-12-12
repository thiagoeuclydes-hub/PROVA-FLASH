import type { IncomingMessage, ServerResponse } from 'http';
import { verifyLogin } from '../../lib/auth.js';
import { readJsonBody } from '../../lib/api-utils.js';

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => void;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  try {
    const body = await readJsonBody<{ username?: string; password?: string }>(req);
    const { username, password } = body || {};
    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Informe usuário e senha.' });
      return;
    }

    const forwarded = req.headers['x-forwarded-for'];
    const clientIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : 'unknown';

    const result = verifyLogin(username, password, clientIp);
    if (!result.ok) {
      res.status(result.status || 401).json({ error: result.error });
      return;
    }

    res.status(200).json({ token: result.token, username: result.username });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao validar acesso.';
    res.status(400).json({ error: message });
  }
}
