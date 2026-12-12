import type { IncomingMessage, ServerResponse } from 'http';
import { claimFirstAdmin } from '../../lib/auth.js';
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

    const result = claimFirstAdmin(username, password);
    if (!result.ok) {
      res.status(result.status || 400).json({ error: result.error });
      return;
    }

    res.status(200).json({ token: result.token, username: result.username });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao configurar acesso.';
    res.status(400).json({ error: message });
  }
}
