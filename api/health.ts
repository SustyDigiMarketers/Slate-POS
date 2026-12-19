export interface VercelRequest {
  method?: string;
  url?: string;
  query?: Record<string, string | string[]>;
  headers: Record<string, string | string[] | undefined>;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import { evaluateHealthProbe, resolveHealthProbeMode } from '../src/lib/healthCheck.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const mode = resolveHealthProbeMode({
    url: req.url,
    query: req.query,
  });

  const result = await evaluateHealthProbe({ mode });
  return res.status(result.statusCode).json(result.body);
}
