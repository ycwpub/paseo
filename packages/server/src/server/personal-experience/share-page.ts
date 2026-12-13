import { randomBytes } from "node:crypto";
import { ZodError } from "zod";
import type { AssistantShareService } from "./shares.js";
import { renderAssistantShareSvg } from "./share-image.js";

const prefix = "/persona-shares";
const limit = 32768;
function headers(nonce?: string) {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; style-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  };
}
function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: headers() });
}
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new Error("UNSUPPORTED_MEDIA_TYPE");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("INVALID_REQUEST");
  let length = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.length;
    if (length > limit) {
      await reader.cancel();
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(next.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("INVALID_REQUEST");
  }
}
const status: Record<string, number> = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNAUTHORIZED: 401,
  PASSWORD_REQUIRED: 401,
  REVOKED: 410,
  EXPIRED: 410,
  RATE_LIMITED: 429,
  INVALID_REQUEST: 400,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  SOURCE_CHANGED: 410,
  UNTRUSTED_SOURCE: 503,
};
function errorResponse(error: unknown) {
  let code = "INTERNAL_ERROR";
  if (error instanceof ZodError) code = "INVALID_REQUEST";
  else if (error instanceof Error && status[error.message]) code = error.message;
  return json({ error: code }, status[code] ?? 500);
}
function page(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shared assistant snapshot</title><style nonce="${nonce}">
body{font:16px system-ui;background:#f5f4f0;color:#232b36;margin:0}main{max-width:760px;margin:40px auto;padding:24px}section{background:white;padding:24px;margin:18px 0;border:1px solid #d8ddd7;border-radius:16px}button,input,textarea{font:inherit;padding:10px;margin:6px 0}button{cursor:pointer}small{color:#475569}#error{color:#a31919}.reply{margin:12px 0;padding:10px;border-left:4px solid #d8ddd7;background:#fafbfa}.role{font-weight:600}
</style></head><body><main><h1>Shared assistant snapshot</h1><p>Immutable snapshot. It does not change with the live conversation.</p><form id="unlock"><label>Share token <input id="token" required autocomplete="off"></label><br><label>Password <input id="password" type="password" autocomplete="off"></label><br><button>Open snapshot</button></form><p id="error" role="alert"></p><div id="review"></div></main><script nonce="${nonce}">
const root=document.getElementById('review'),error=document.getElementById('error'),form=document.getElementById('unlock');let session='';
const fragment=new URLSearchParams(location.hash.slice(1));document.getElementById('token').value=fragment.get('token')||'';history.replaceState(null,'',location.pathname);
function el(tag,text){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
async function request(path,body){const response=await fetch('/persona-shares/'+path,{method:body?'POST':'GET',credentials:'omit',cache:'no-store',headers:{...(body?{'content-type':'application/json'}:{}),...(session?{authorization:'Bearer '+session}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok){const failure=Error(result.error||'Request failed');failure.status=response.status;throw failure;}return result;}
async function refresh(){
  const view=await request('snapshot');root.replaceChildren();
  root.append(el('h2',view.title),el('small','Expires '+new Date(view.expiresAt).toLocaleString()));
  for(const reply of view.replies){
    const box=el('section');box.className='reply';
    box.append(el('div',reply.role),el('span',reply.text));box.querySelector('div').className='role';
    root.append(box);
  }
  const download=el('button','Export share image');download.onclick=async()=>{
    download.disabled=true;error.textContent='';
    try{
      const image=await fetch('/persona-shares/image',{credentials:'omit',cache:'no-store',headers:session?{authorization:'Bearer '+session}:{}});
      if(!image.ok)throw Error('Image export failed');
      const blob=await image.blob();const url=URL.createObjectURL(blob);
      const a=document.createElement('a');a.href=url;a.download='assistant-share.svg';a.click();URL.revokeObjectURL(url);
    }catch(e){error.textContent=e.message;}
    finally{download.disabled=false;}
  };
  root.append(download);
}
form.onsubmit=async event=>{event.preventDefault();error.textContent='';const button=form.querySelector('button');button.disabled=true;try{const unlocked=await request('unlock',{token:document.getElementById('token').value,password:document.getElementById('password').value||undefined});session=unlocked.token;document.getElementById('token').value='';document.getElementById('password').value='';await refresh();form.hidden=true;const reload=el('button','Refresh snapshot');reload.onclick=()=>refresh().catch(e=>{root.replaceChildren();error.textContent=e.message;});document.querySelector('main').append(reload);}catch(e){root.replaceChildren();error.textContent=e.message;}finally{button.disabled=false;}};
</script></body></html>`;
}
// User-openable public share page. It never mounts the owner app or the bearer JSON view endpoint.
export function createAssistantSharePageHandler(
  service: AssistantShareService,
  options: { origin: string },
) {
  const origin = new URL(options.origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Share page requires a canonical HTTPS origin");
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return undefined;
    if (url.pathname === `${prefix}/view`) return undefined; // bearer JSON endpoint remains separate.
    if (url.origin !== origin.origin) return json({ error: "FORBIDDEN" }, 403);
    if (request.method === "POST" && request.headers.get("origin") !== origin.origin)
      return json({ error: "FORBIDDEN" }, 403);
    if (request.method === "GET" && (url.pathname === prefix || url.pathname === `${prefix}/`)) {
      const nonce = randomBytes(18).toString("base64");
      return new Response(page(nonce), {
        headers: { ...headers(nonce), "content-type": "text/html; charset=utf-8" },
      });
    }
    try {
      if (request.method === "POST" && url.pathname === `${prefix}/unlock`)
        return json(
          await service.unlock((await body(request)) as { token: string; password?: string }),
        );
      const secret =
        request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? "";
      if (request.method === "GET" && url.pathname === `${prefix}/snapshot`)
        return json(service.readSession(secret));
      if (request.method === "GET" && url.pathname === `${prefix}/image`)
        return new Response(renderAssistantShareSvg(service.readSession(secret)), {
          headers: {
            ...headers(),
            "content-type": "image/svg+xml; charset=utf-8",
            "content-disposition": "attachment; filename=assistant-share.svg",
          },
        });
      return json({ error: "NOT_FOUND" }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
export function assistantShareUrl(origin: string, secret: string) {
  const url = new URL(prefix, origin);
  if (url.protocol !== "https:" || !/^[A-Za-z0-9_-]{43}$/.test(secret))
    throw new Error("INVALID_SHARE_URL");
  url.hash = new URLSearchParams({ token: secret }).toString();
  return url.toString();
}
