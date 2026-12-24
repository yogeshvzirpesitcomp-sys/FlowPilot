import { z } from 'zod';

export const aiOutputSchema = z.object({
  summary: z.string().min(1).max(1500),
  suggestions: z
    .array(
      z.object({
        title: z.string().min(1).max(200),
        area: z.enum(['seo', 'speed', 'accessibility', 'content']),
        priority: z.enum(['high', 'medium', 'low']),
        whatToUpdate: z.string().min(1).max(1500),
        why: z.string().min(1).max(1000),
      }),
    )
    .min(1)
    .max(12),
});
export type AiOutput = z.infer<typeof aiOutputSchema>;

export interface AiResult extends AiOutput {
  provider: string;
  model: string;
  generatedAt: string;
}
