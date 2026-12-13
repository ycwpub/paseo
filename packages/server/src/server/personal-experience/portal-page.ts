// Independent portal: only review endpoints, no owner session or live chat capability.
export function portalPage(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shared review</title><style nonce="${nonce}">
body{font:16px system-ui;background:#f5f4f0;color:#232b36;margin:0}main{max-width:760px;margin:40px auto;padding:24px}section{background:white;padding:24px;margin:18px 0;border:1px solid #d8ddd7;border-radius:16px}button,input,textarea,select{font:inherit;padding:10px;margin:6px 0}button{cursor:pointer}textarea{display:block;width:90%}iframe{width:100%;height:280px;border:0}small{color:#475569}#error{color:#a31919}.comment{margin:10px 0;padding:10px;border-left:4px solid #d8ddd7;background:#fafbfa}.selectable{white-space:pre-wrap;background:#f5f4f0;padding:10px;border:1px solid #d8ddd7;border-radius:8px}
</style></head><body><main><h1>Shared review</h1><p>Immutable snapshot. Comments do not change the original conversation.</p><form id="unlock"><label>Invite token <input id="token" required autocomplete="off"></label><br><label>Password <input id="password" type="password" autocomplete="off"></label><br><button>Open review</button></form><p id="error" role="alert"></p><div id="review"></div></main><script nonce="${nonce}">
const root=document.getElementById('review'),error=document.getElementById('error'),form=document.getElementById('unlock');let session='',pending=new Map(),acknowledged=new Set(),replyTarget='',quoteDraft=null;
const fragment=new URLSearchParams(location.hash.slice(1));document.getElementById('token').value=fragment.get('token')||'';history.replaceState(null,'',location.pathname);
function el(tag,text){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
async function request(path,body){const response=await fetch('/persona-review/'+path,{method:body?'POST':'GET',credentials:'omit',cache:'no-store',headers:{...(body?{'content-type':'application/json'}:{}),...(session?{authorization:'Bearer '+session}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok){const failure=Error(result.error||'Request failed');failure.status=response.status;throw failure;}return result;}
function safeHtml(html){const doc=new DOMParser().parseFromString(html,'text/html');const allowed=new Set(['P','DIV','SPAN','H1','H2','H3','H4','UL','OL','LI','TABLE','TBODY','THEAD','TR','TD','TH','STRONG','EM','B','I','BR','HR','PRE','CODE','BLOCKQUOTE']);for(const node of [...doc.body.querySelectorAll('*')]){if(!allowed.has(node.tagName)){node.remove();continue;}for(const attr of [...node.attributes])node.removeAttribute(attr.name);}return '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;none&#39;; form-action &#39;none&#39;">'+doc.body.innerHTML;}
function canonicalText(values){return Object.values(values||{}).map(String).join('\\n');}
function draftKey(sectionId){return sectionId+'|'+(replyTarget||'')+'|'+(quoteDraft?quoteDraft.text:'');}
function currentDraft(sectionId){const key=draftKey(sectionId);const previous=pending.get(key);return previous&&!acknowledged.has(key)?previous:null;}
async function refresh(){
  const review=await request('snapshot');root.replaceChildren();
  for(const id of acknowledged)pending.delete(id);acknowledged.clear();replyTarget='';quoteDraft=null;
  root.append(el('h2',review.title),el('small','Expires '+new Date(review.expiresAt).toLocaleString()));
  const byParent=new Map();
  for(const comment of review.comments){const key=comment.parentId||'';const rows=byParent.get(key)||[];rows.push(comment);byParent.set(key,rows);}
  for(const section of review.sections){
    const box=el('section');box.append(el('h3',section.title));
    if(section.kind==='html'){
      box.append(el('small','Static sandbox preview. Interactive actions are disabled.'));
      const frame=el('iframe');frame.title=section.title;frame.setAttribute('sandbox','');frame.srcdoc=safeHtml(section.html||'');box.append(frame);
    }else{
      const pre=el('pre');pre.className='selectable';pre.id='section-'+section.id;pre.textContent=canonicalText(section.values);box.append(pre);
      if(review.permission==='comment'){
        const quote=el('button','Quote selection');
        quote.onclick=function(){
          const node=document.getElementById('section-'+section.id);const sel=window.getSelection();
          if(!sel||sel.rangeCount===0||!node.contains(sel.anchorNode)){error.textContent='Select text in the section first.';return;}
          const range=sel.getRangeAt(0);const full=document.createRange();full.selectNodeContents(node);
          const start=full.compareBoundaryPoints(Range.START_TO_START,range);const end=full.compareBoundaryPoints(Range.END_TO_START,range);
          const text=node.textContent.slice(start,end);
          if(!text){error.textContent='Select a non-empty quote.';return;}
          quoteDraft={text:text,start:start,end:end};error.textContent='';
          const input=document.getElementById('comment-'+section.id);if(input)input.focus();
        };
        box.append(quote);
      }
    }
    function renderComment(comment,depth){
      const card=el('div');card.className='comment';card.style.marginLeft=(depth*16)+'px';
      const head=el('p');head.append(el('strong',comment.author+(comment.authorRole==='owner'?' (owner)':'')),' ',el('span',comment.body));card.append(head);
      if(comment.quote)card.append(el('small','Quoted: '+comment.quote.text));
      card.append(el('small','Status: '+comment.status));
      if(comment.resolutionNote)card.append(el('small','Resolution: '+comment.resolutionNote));
      if(comment.resolvedAt)card.append(el('small','Resolved '+new Date(comment.resolvedAt).toLocaleString()));
      if(review.permission==='comment'){
        const reply=el('button','Reply');
        reply.onclick=function(){replyTarget=comment.id;const input=document.getElementById('comment-'+section.id);if(input)input.focus();error.textContent='';};
        card.append(reply);
      }
      box.append(card);
      for(const child of byParent.get(comment.id)||[])renderComment(child,depth+1);
    }
    for(const comment of byParent.get('')||[])renderComment(comment,0);
    if(review.permission==='comment'){
      if(replyTarget){const row=el('p');row.append(el('small','Replying to comment '+replyTarget+' '),el('button','Cancel reply'));row.querySelector('button').onclick=function(){replyTarget='';};box.append(row);}
      if(quoteDraft&&quoteDraft.text){box.append(el('small','Quoted: '+quoteDraft.text));const clear=el('button','Clear quote');clear.onclick=function(){quoteDraft=null;};box.append(clear);}
      const input=el('textarea');input.id='comment-'+section.id;input.setAttribute('aria-label','Comment on '+section.title);
      const previous=currentDraft(section.id);if(previous)input.value=previous.body;
      input.disabled=!!previous;
      const button=el('button','Add comment');
      button.onclick=async()=>{
        button.disabled=true;input.disabled=true;error.textContent='';
        try{
          const key=draftKey(section.id);
          let attempt=pending.get(key);
          if(!attempt){
            attempt={sectionId:section.id,clientSubmitId:crypto.randomUUID(),body:input.value};
            if(replyTarget)attempt.parentId=replyTarget;
            if(quoteDraft)attempt.quote=quoteDraft;
            pending.set(key,attempt);
          }
          input.value=attempt.body;
          if(!acknowledged.has(key)){await request('comment',attempt);acknowledged.add(key);}
          await refresh();pending.delete(key);acknowledged.delete(key);
        }catch(e){
          if(e.status===400){pending.delete(draftKey(section.id));acknowledged.delete(draftKey(section.id));input.disabled=false;error.textContent=e.message+'; correct the comment and try again.';}
          else error.textContent=e.message+'; retry sends the same comment.';
        }finally{button.disabled=false;}
      };
      box.append(input,button);
    }
    root.append(box);
  }
}
form.onsubmit=async event=>{event.preventDefault();error.textContent='';const button=form.querySelector('button');button.disabled=true;try{const unlocked=await request('unlock',{token:document.getElementById('token').value,password:document.getElementById('password').value||undefined});session=unlocked.token;document.getElementById('token').value='';document.getElementById('password').value='';await refresh();form.hidden=true;const reload=el('button','Refresh review');reload.onclick=()=>refresh().catch(e=>{root.replaceChildren();error.textContent=e.message;});document.querySelector('main').append(reload);}catch(e){root.replaceChildren();error.textContent=e.message;}finally{button.disabled=false;}};
</script></body></html>`;
}
