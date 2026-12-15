// Peer dependency resolved by the project (Astro with @astrojs/cloudflare 15).
declare module '@astrojs/cloudflare/handler' {
  export function handle (request: Request, env: any, ctx: ExecutionContext): Promise<Response>
}
