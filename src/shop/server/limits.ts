// Shapes and limits shared by the catalog, the totals and the build.
export const PRODUCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const SKU = /^[A-Z0-9][A-Z0-9_-]{2,63}$/
export const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const MAX_ITEMS = 10
export const MAX_QUANTITY = 10
export const MAX_ORDER_MINOR = 9000000000000
export const MAX_WEIGHT_GRAMS = 1000000
