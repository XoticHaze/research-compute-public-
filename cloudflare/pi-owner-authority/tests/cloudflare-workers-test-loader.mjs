// Public source-only Node test adapter. Production always imports the actual
// Cloudflare WorkerEntrypoint. No provider credentials or network required.
export async function resolve(specifier,context,nextResolve){
  if(specifier==="cloudflare:workers")return {
    url:"data:text/javascript,"+encodeURIComponent("export class WorkerEntrypoint { constructor(ctx,env){this.ctx=ctx;this.env=env;} }"),
    shortCircuit:true
  };
  return nextResolve(specifier,context);
}
