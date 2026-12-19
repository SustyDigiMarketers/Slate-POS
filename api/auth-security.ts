export interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[]>;
  body?: any;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  send: (body: any) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import { applyCorsHeaders } from '../src/lib/cors.js';
import { executeAuthSecurityPost } from '../src/lib/authSecurityServer.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const authHeader = (req.headers['authorization'] || req.headers['Authorization']) as string | undefined;
  const originHeader = (req.headers['origin'] || req.headers['Origin']) as string | undefined;

  const result = await executeAuthSecurityPost({
    authHeader,
    body: req.body,
    requestOrigin: originHeader,
  });

  return res.status(result.status).json(result.body);
}
