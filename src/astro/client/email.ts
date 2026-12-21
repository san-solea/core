// Protected email addresses (no DOM: tested in Node; `Email.astro` reveals
// them): the HTML carries the address reversed and in base64 (`data-email`),
// never in clear, `mailto:` or JSON-LD. Without JavaScript the reversed text is
// painted the right way round with CSS; with JavaScript it is written the right
// way round and the link gets its `mailto:` (opens the mail app; analytics
// counts it as `email_send`).

const reverse = (value: string) => [...value].reverse().join('')

// Works in Node (build) and the browser; UTF-8 for international addresses.
export function encodeEmail (address: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(reverse(address))))
}

export function decodeEmail (encoded: string): string {
  return reverse(new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))))
}

export const reversedEmail = reverse

// `mailto:` with the reserved characters of the address encoded (RFC 6068).
export function mailtoHref (address: string): string {
  return 'mailto:' + encodeURIComponent(address).replace(/%40/g, '@')
}
