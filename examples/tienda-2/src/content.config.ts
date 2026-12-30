import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'
import { productFields } from 'sansolea/shop'

const months = z.array(z.number().int().min(1).max(12)).default([])

const products = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/products' }),
  schema: z.object({
    ...productFields(z),
    latin: z.string(),
    drawing: z.enum(['pea', 'borage', 'bean', 'tin']),
    // Months of the strip at the foot of the packet.
    sow: months,
    pick: months,
    order: z.number()
  })
})

export const collections = { products }
