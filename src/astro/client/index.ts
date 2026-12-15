import { initForms } from './form.ts'

export { initForms }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => initForms())
else initForms()
