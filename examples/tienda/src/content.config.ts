import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'
import { productFields } from 'sansolea/shop'

const products = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/products' }),
  schema: z.object({
    ...productFields(z),
    // Dibujo de src/components/Drawing.astro.
    drawing: z.enum(['ovillo', 'rollo', 'bobina', 'red']),
    note: z.string(),
    order: z.number()
  })
})

export const collections = { products }
