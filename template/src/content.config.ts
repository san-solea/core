import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'

// Colecciones editables desde /admin/ (Sveltia): mantener public/admin/config.yml en sincronía.
const blog = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date({ error: 'escribe la fecha como AAAA-MM-DD, por ejemplo 2026-12-28' }),
    description: z.string(),
    image: z.string().optional()
  })
})

export const collections = { blog }
