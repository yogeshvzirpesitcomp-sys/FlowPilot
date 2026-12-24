import { env } from '../../config/env.js';
import { JobError } from '../../lib/errors.js';
import type { AuditReport, Category } from '../audit/types.js';
import { SYSTEM_PROMPT, buildReportPrompt } from './prompt.js';
import { aiOutputSchema, type AiOutput, type AiResult } from './types.js';

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  suggest(report: AuditReport): Promise<AiOutput>;
}

/** All four speak the same chat-completions protocol, so one client covers them. */
const PRESETS = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-flash-latest',
  },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b' },
  ollama: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.2' },
} as const;

/** Models wrap JSON in prose or code fences now and then; take the outermost object. */
export function parseAiOutput(text: string): AiOutput {
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return aiOutputSchema.parse(JSON.parse(json));
  } catch {
    // Transient: free models usually get the format right on the next try.
    throw new JobError('AI_BAD_OUTPUT', 'The AI model returned an answer we could not read.', true);
  }
}

export function createChatProvider(config: {
  name: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): AiProvider {
  const { name, baseUrl, model, apiKey, fetchImpl = fetch } = config;
  return {
    name,
    model,
    async suggest(report) {
      let response: Response;
      let body: string;
      try {
        response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(90_000),
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            model,
            temperature: 0.3,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: `Audit report:\n${buildReportPrompt(report)}` },
            ],
          }),
        });
        body = await response.text();
      } catch {
        throw new JobError('AI_UNREACHABLE', 'The AI service did not answer in time.', true);
      }
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        throw new JobError('AI_RATE_LIMIT', 'The AI service is rate limiting us.', true, seconds > 0 ? seconds * 1000 : undefined);
      }
      if (!response.ok) {
        const transient = response.status >= 500 || response.status === 408;
        throw new JobError('AI_ERROR', `The AI service returned HTTP ${response.status}.`, transient);
      }
      let content: unknown;
      try {
        content = JSON.parse(body).choices[0].message.content;
      } catch {
        content = '';
      }
      return parseAiOutput(typeof content === 'string' ? content : '');
    },
  };
}

const AREA: Record<Category, AiOutput['suggestions'][number]['area']> = {
  seo: 'seo',
  performance: 'speed',
  accessibility: 'accessibility',
  content: 'content',
  security: 'seo',
};

/** Used when no AI key is configured. Rewrites the report's own findings; the UI labels it. */
export const mockProvider: AiProvider = {
  name: 'mock',
  model: 'rule-based',
  async suggest(report) {
    const top = report.issues.slice(0, 8);
    return {
      summary: top[0]
        ? `The site scores ${report.overallScore} out of 100 with ${report.issues.length} open issue${report.issues.length === 1 ? '' : 's'}. Start with the first one below.`
        : `The site scores ${report.overallScore} out of 100 and passed every check.`,
      suggestions: top.length
        ? top.map((issue) => ({
            title: issue.title,
            area: AREA[issue.category],
            priority: issue.severity,
            whatToUpdate: issue.recommendation,
            why: `${issue.detail}.${issue.affected[0] ? ` Start with ${issue.affected[0]}` : ''}`,
          }))
        : [
            {
              title: 'Keep your content fresh',
              area: 'content',
              priority: 'low',
              whatToUpdate: 'Review your main pages every few months and update facts, prices and dates.',
              why: 'All automated checks pass, so useful content is where the next gains are.',
            },
          ],
    };
  },
};

function selectProvider(): AiProvider {
  if (env.aiProvider === 'mock') return mockProvider;
  const preset = PRESETS[env.aiProvider];
  return createChatProvider({
    name: env.aiProvider,
    baseUrl: (env.AI_BASE_URL ?? preset.baseUrl).replace(/\/$/, ''),
    model: env.AI_MODEL ?? preset.model,
    apiKey: env.AI_API_KEY,
  });
}

export const aiProvider = selectProvider();

export async function generateSuggestions(report: AuditReport, provider = aiProvider): Promise<AiResult> {
  const output = await provider.suggest(report);
  return { ...output, provider: provider.name, model: provider.model, generatedAt: new Date().toISOString() };
}
