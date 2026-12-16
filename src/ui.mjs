import './ui.css';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import xml from 'highlight.js/lib/languages/xml';
import rust from 'highlight.js/lib/languages/rust';
import cpp from 'highlight.js/lib/languages/cpp';
import {compare, restoreGroup, visibleLine} from './compare.mjs';

const languages={ts:typescript,ets:typescript,js:javascript,java,kt:kotlin,py:python,json,xml,rs:rust,cpp};
for(const [name,plugin] of Object.entries(languages)) hljs.registerLanguage(name,plugin);
const api=window.diffluent;
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const result=document.createElement(tag);if(cls)result.className=cls;if(text!=null)result.textContent=text;return result;};
const button=(text,handler,cls)=>{const b=node('button',cls,text);b.onclick=handler;return b;};
const reader=$('reader'), panel=$('drawer'), editor=$('editor');
let preferences={recent:[],repositories:{},mode:'split',blame:false,space:false}, root=null, snap=null, busy=false, pending=false, interval, meta=new Map(), drafts=new Map();
let selection={}, pinned=false, requestedPath=null, editing=null, scrollTimer, saveTimer, currentPath, selectedPath;
const status=(message='')=>{$('status').textContent=message || (snap ? `${snap.files.length} 个文件 · ${snap.target ? '分支对比，只读' : '工作区'}${$('freeze').checked?' · 快照已冻结':''}` : '选择本地 Git 仓库开始。');};
const errorMessage=error=>String(error?.message??error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
const repoPrefs=()=>preferences.repositories[root]??={targets:{},spots:{},folds:{}};
const viewKey=()=>JSON.stringify([snap?.base??'',snap?.target||snap?.current||'HEAD']);
function persist(delay=120){clearTimeout(saveTimer);if(!delay){api.preferences(preferences).catch(()=>{});return;}saveTimer=setTimeout(()=>api.preferences(preferences).catch(()=>{}),delay);}
function anchor(){
  const top=reader.getBoundingClientRect().top;
  const entries=[...meta.values()];
  let lo=0,hi=entries.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(entries[mid].block.getBoundingClientRect().bottom<=top+1)lo=mid+1;else hi=mid;}
  const m=entries[Math.min(lo,entries.length-1)];
  return m?{path:m.file.path,offset:m.resumeOffset||Math.max(0,top-m.block.getBoundingClientRect().top),index:lo}:null;
}
function restore(spot){
  if(!spot||!meta.size)return;
  const m=meta.get(spot.path)??[...meta.values()][Math.max(0,Math.min(spot.index??0,meta.size-1))];
  if(!m)return;
  if(!m.loaded&&!m.folded&&spot.offset>0){m.resumeOffset=spot.offset;queueLoad(m);}
  const offset=Math.min(spot.offset||0,m.block.offsetHeight-8);
  reader.scrollTop+=m.block.getBoundingClientRect().top-reader.getBoundingClientRect().top+Math.max(0,offset);
}
function saveAnchor(){
  const spot=anchor();
  if(root&&snap&&spot){
    const records=repoPrefs().spots;const key=viewKey();
    records[key]=spot;
    if(Object.keys(records).length>80) delete records[Object.keys(records).find(x=>x!==key)];
    if(currentPath!==spot.path){currentPath=spot.path;$('position').textContent=spot.path;}
    persist();
  }
}
reader.addEventListener('scroll',()=>{clearTimeout(scrollTimer);scrollTimer=setTimeout(saveAnchor,90);}, {passive:true});
window.addEventListener('beforeunload',()=>{saveAnchor();persist(0);});
function updateRecents(){
  const select=$('recent');select.replaceChildren(new Option('最近仓库',''));
  for(const path of preferences.recent) select.add(new Option(path.split('/').at(-1)+' — '+path,path));
}
function setDrawer(open){panel.hidden=!open;$('files').setAttribute('aria-expanded',String(open));if(open)$('filter').focus({preventScroll:true});}
function go(path,{offset=0,focus=true,close=true}={}){
  const m=meta.get(path);if(!m)return false;
  selectedPath=path;
  if(close&&!pinned)setDrawer(false);
  restore({path,offset});queueLoad(m);paintSelection();saveAnchor();
  if(focus)reader.focus({preventScroll:true});return true;
}
function paintSelection(){
  panel.querySelector('[aria-current=true]')?.removeAttribute('aria-current');
  const item=meta.get(selectedPath)?.treeItem;
  if(item?.isConnected)item.setAttribute('aria-current','true');
}
function renderTree(){
  const tree=$('tree'), filter=$('filter').value.toLocaleLowerCase();tree.replaceChildren();
  const dirs=new Map([['',tree]]);
  const directory=(path)=>{
    if(dirs.has(path))return dirs.get(path);
    const i=path.lastIndexOf('/'), parent=directory(i<0?'':path.slice(0,i));
    const detail=node('details','dir'), head=node('summary','',path.slice(i+1));
    detail.open=true; detail.append(head);parent.append(detail);dirs.set(path,detail);return detail;
  };
  for(const m of meta.values()){
    const path=m.file.path;
    if(filter&&!path.toLocaleLowerCase().includes(filter))continue;
    const separator=path.lastIndexOf('/'), grouped=meta.size<=400 && separator>=0;
    const parent=grouped?directory(path.slice(0,separator)):tree;
    const item=button('',()=>go(path),'tree-item');item.title=path;
    item.append(node('span','badge '+m.file.status,m.file.status),node('span','tree-path',grouped?path.slice(separator+1):path),node('small','stats',m.stats??''));
    m.treeItem=item;parent.append(item);
  }
  if(!tree.childElementCount)tree.append(node('div','empty small','没有匹配的文件'));paintSelection();
}
function syncBranches(){
  const base=$('branches'), target=$('targets');
  base.replaceChildren();target.replaceChildren(new Option('工作区','工作区'));
  for(const b of snap.branches){const a=new Option(b.label,b.ref);base.append(a);target.append(a.cloneNode());}
  if(document.activeElement!==$('base'))$('base').value=snap.base;
  if(document.activeElement!==$('target'))$('target').value=snap.target||'工作区';
  $('base').title=snap.base;$('target').title=snap.target||'当前工作区';
}
function submitBranch(which){
  if(!snap)return;
  const el=$(which), value=el.value.trim();
  const direct=snap.branches.find(b=>b.ref===value);
  const matching=snap.branches.filter(b=>b.label===value);
  const resolved=which==='target'&&(!value||value==='工作区') ? '' : direct?.ref ?? (matching.length===1?matching[0].ref:null);
  if(resolved===null){el.value=which==='base'?snap.base:snap.target||'工作区';status('未找到唯一分支，请从建议列表选择完整引用。');return;}
  const ref=which==='target' && resolved===snap.current ? '' : resolved;
  el.value=ref||'工作区';if(ref===selection[which])return;
  selection={...selection,[which]:ref};refresh(true);
}
async function openRoot(path){
  if(!path)return;
  if(snap){saveAnchor();persist(0);}
  root=path;snap=null; selection={base:repoPrefs().base||''};
  preferences.last=path;preferences.recent=[path,...preferences.recent.filter(x=>x!==path)].slice(0,12);
  updateRecents();persist();$('repo').textContent=path.split('/').at(-1);$('repo').title=path;
  setDrawer(false);await refresh(true);
}
async function refresh(force=false,restart=false){
  if(!root||(!force&&$('freeze').checked))return;
  if(busy){if(force)pending=pending|| (restart?'restart':'refresh');return;}
  busy=true; const active=root, old=snap, wanted={...selection};
  if(force)status('正在读取 Git changeset…');
  try {
    let next=await api.snapshot(wanted);
    if(root!==active)return;
    if(wanted.target===undefined || (old && old.current!==next.current && !force)){
      const target=repoPrefs().targets[next.current||'HEAD']||'';
      if(target)next=await api.snapshot({...wanted,target});
    }
    if(root!==active)return;
    const spot=restart?null:(old?anchor():null);
    snap=next;syncBranches();
    if(JSON.stringify(wanted)===JSON.stringify(selection))selection={base:next.base,target:next.target};
    repoPrefs().base=next.base;repoPrefs().targets[next.current||'HEAD']=next.target;
    if(next.id!==old?.id || restart)renderFiles(spot??(!restart?repoPrefs().spots[viewKey()]:null),restart);
    if(requestedPath){go(requestedPath);requestedPath=null;}
    status(next.warning);
  }catch(error){status(errorMessage(error));}
  finally {busy=false;if(pending){const again=pending;pending=false;void refresh(true,again==='restart');} clearTimeout(interval);interval=setTimeout(()=>refresh(),2200);}
}
const watch=new IntersectionObserver(entries=>{
  for(const entry of entries){
    const m=meta.get(entry.target.dataset.path);
    if(m?.block!==entry.target)continue;
    m.near=entry.isIntersecting;
    if(m.near)queueLoad(m);
  }
  trimLoaded();
},{root:reader,rootMargin:'500px 0px'});
function trimLoaded(){
  const loaded=[...meta.values()].filter(m=>m.loaded);
  let excess=loaded.length-20;
  const viewport=reader.getBoundingClientRect();
  for(const m of loaded){
    if(excess<=0)break;
    const bounds=m.block.getBoundingClientRect();
    if((bounds.bottom>viewport.top-500&&bounds.top<viewport.bottom+500)||m===editing?.m||m.data.issue||$('freeze').checked)continue;
    if(!m.folded)m.body.style.minHeight=`${m.body.offsetHeight}px`;
    m.body.className='file-body waiting';m.body.textContent='等待进入视口…';m.actions.replaceChildren();
    m.loaded=false;m.loading=false;m.data=null;m.blames=null;excess--;
  }
}
const queue=[];let inflight=0;
function queueLoad(m){
  if(m.folded||m.loading||m.loaded)return;
  m.loading=true;queue.push(m);pump();
}
function pump(){
  while(inflight<4 && queue.length){
    const m=queue.shift();if(meta.get(m.file.path)!==m||m.loaded||m.folded){m.loading=false;continue;}
    const id=snap.id;inflight++;
    api.contents(id,m.file.path).then(data=>{
      if(meta.get(m.file.path)!==m)return;
      if(id!==snap.id){m.loading=false;queueLoad(m);return;}
      const spot=anchor();
      if(spot?.path===m.file.path && m.resumeOffset)spot.offset=m.resumeOffset;
      m.resumeOffset=0;m.data=data;m.loaded=true;m.body.style.minHeight='';draw(m);restore(spot);trimLoaded();
    }).catch(error=>{
      if(meta.get(m.file.path)!==m)return;
      if(id!==snap.id){m.loading=false;queueLoad(m);return;}
      m.data={issue:errorMessage(error)};m.loaded=true;withAnchor(()=>draw(m));
    }).finally(()=>{inflight--;pump();});
  }
}
function withAnchor(change){const spot=anchor();change();restore(spot);}
function fold(m,folded,redraw=true){
  m.folded=folded;m.toggle.textContent=folded?'▸':'▾';m.toggle.setAttribute('aria-expanded',String(!folded));m.body.hidden=folded;
  if(redraw&&!folded){if(m.loaded)draw(m);else queueLoad(m);}
}
function renderFiles(spot,restart){
  const old=meta; const next=new Map();const fragment=document.createDocumentFragment();
  const remembered=new Set(repoPrefs().folds[viewKey()]??[]);
  const scope=JSON.stringify([root,viewKey()]);
  for(const file of snap.files){
    const prior=old.get(file.path);
    const identity=JSON.stringify([scope,snap.baseOid,snap.targetOid,snap.head,file]);
    let m=prior?.identity===identity ? prior : null;
    if(!m){
      const block=node('article','file'), title=node('div','file-title'), body=node('div','file-body waiting','等待进入视口…');
      block.dataset.path=file.path;
      const flag=node('span','badge '+file.status,file.status);
      m={file,block,body,identity,loaded:false,loading:false,renderToken:0};
      m.toggle=button('',()=>withAnchor(()=>{fold(m,!m.folded);storeFolds();}),'fold');
      m.toggle.setAttribute('aria-label','折叠或展开 '+file.path);
      const path=node('strong','file-path',file.from===file.path?file.path:`${file.from} → ${file.path}`);path.title=path.textContent;
      m.info=node('span','stats');m.actions=node('span','file-actions');
      title.append(m.toggle,flag,path,m.info,m.actions);block.append(title,body);
      fold(m,remembered.has(file.path)||(!restart&&!!prior?.folded),false);
    }
    next.set(file.path,m);fragment.append(m.block);
  }
  old.forEach(m=>watch.unobserve(m.block));meta=next;
  if(!meta.size)fragment.append(node('div','empty','没有差异。试试切换基准或目标分支。'));
  // Reserve a viewport beneath the last file so short last blocks can still be navigated to.
  if(meta.size)fragment.append(node('div','reader-tail'));
  reader.replaceChildren(fragment);
  if(spot)restore(spot);else reader.scrollTop=0;
  meta.forEach(m=>watch.observe(m.block));renderTree();saveAnchor();
}
function storeFolds(){repoPrefs().folds[viewKey()]=[...meta.values()].filter(m=>m.folded).map(m=>m.file.path);persist();}
function codeCell(value,language){
  const n=node('code','code');value=visibleLine(value??'');
  if(language&&value.length<=800&&value) n.innerHTML=hljs.highlight(value,{language,ignoreIllegals:true}).value;
  else n.textContent=value;
  return n;
}
function draw(m){
  if(m.folded||!m.loaded)return;
  const {data,body,file}=m;body.className='file-body';body.replaceChildren();m.actions.replaceChildren();
  if(data.issue){body.append(node('div','notice',data.issue));return;}
  if(data.editable)m.actions.append(button('编辑工作区',()=>editFile(m)));
  const parsed=compare(data.before,data.after,preferences.space);
  if(!parsed){body.append(node('div','notice','差异太复杂，已停止计算；可以在外部编辑器查看原文件。'));return;}
  const lang=file.path.split('.').at(-1).toLowerCase();const language=languages[lang]?lang:undefined;
  m.stats=`+${parsed.added} / −${parsed.removed}`;m.info.textContent=m.stats;
  if(m.treeItem?.isConnected)m.treeItem.querySelector('.stats').textContent=m.stats;
  const unified=preferences.mode==='unified';
  function line(parent,{l,r,a,b},kind=''){
    const row=node('div',`line ${unified?'unified':'split'} ${kind}`);
    const number=(value,side)=>{const n=node('span',`ln ${side}`,value??'');if(r&&side==='right'){n.dataset.line=r;annotate(n,m);}return n;};
    if(unified)row.append(number(l,'left'),number(r,'right'),node('span','mark',kind==='deleted'?'−':kind==='added'?'+':''),codeCell(b??a,language));
    else {
      const left=node('div',`side ${kind==='changed'&&l?'deleted':''}`),right=node('div',`side ${kind==='changed'&&r?'added':''}`);
      left.append(number(l,'left'),codeCell(a,language));right.append(number(r,'right'),codeCell(b,language));row.append(left,right);
    }
    parent.append(row);
  }
  for(const group of parsed.groups){
    if(group.changed){
      const chunk=node('div','hunk'), bar=node('div','hunk-title',`@@ ${group.left[0]?.l??0} → ${group.right[0]?.r??group.start+1} @@`);
      if(data.editable&&!preferences.space)bar.append(button('还原此处…',()=>editFile(m,restoreGroup(data.after,group))));
      chunk.append(bar);body.append(chunk);
      if(unified){group.left.forEach(row=>line(chunk,row,'deleted'));group.right.forEach(row=>line(chunk,row,'added'));}
      else for(let i=0;i<Math.max(group.left.length,group.right.length);i++)line(chunk,{...group.left[i],...group.right[i]},'changed');
    }else {
      const rows=group.rows;
      if(rows.length<=9){rows.forEach(row=>line(body,row));continue;}
      rows.slice(0,3).forEach(row=>line(body,row));
      const skip=button(`展开 ${rows.length-6} 行未修改内容`,()=>withAnchor(()=>{
        const frag=document.createDocumentFragment();rows.slice(3,-3).forEach(row=>line(frag,row));skip.replaceWith(frag);
      }),'context-lines');body.append(skip);
      rows.slice(-3).forEach(row=>line(body,row));
    }
  }
  if(!parsed.added&&!parsed.removed)body.prepend(node('div','notice','无文本差异（可能为重命名、权限变化或仅空白不同）。'));
  if(preferences.blame)loadBlame(m);
}
function annotate(n,m){
  if(!preferences.blame)return;
  const annotation=m.blames?.[Number(n.dataset.line)-1];
  if(!annotation)return;
  n.append(node('span','blame',`${annotation.date} ${annotation.name}`.trim()));
  n.title=`${annotation.date} ${annotation.name}`.trim();
}
let blameSerial=Promise.resolve();
function loadBlame(m){
  if(m.blames||m.blaming||m.data.issue)return;
  m.blaming=true;const id=snap.id;
  blameSerial=blameSerial.then(async()=>{
    if(meta.get(m.file.path)!==m||!preferences.blame||m.folded||id!==snap.id)return;
    m.blames=await api.blame(id,m.file.path);
    if(preferences.blame&&meta.get(m.file.path)===m)m.body.querySelectorAll('[data-line]').forEach(n=>annotate(n,m));
  }).catch(()=>{}).finally(()=>{m.blaming=false;});
}
const draftKey=m=>JSON.stringify([root,m.file.path]);
function editFile(m,restored){
  if(!m.data.editable)return;
  const key=draftKey(m);const prior=drafts.get(key);
  if(prior&&restored!==undefined){status('该文件已有草稿，请先处理草稿，再还原片段。');return;}
  editing={m,id:snap.id,root,key,token:prior?.token??m.data.token,original:m.data.after};
  $('editing').textContent=m.file.path;$('draft').value=prior?.value??restored??m.data.after;$('edit-error').textContent='';editor.showModal();$('draft').focus();
}
function normalizedDraft(){const value=$('draft').value;return editing.original.includes('\r\n')&&!/(?<!\r)\n/.test(editing.original)?value.replace(/\r?\n/g,'\r\n'):value;}
$('draft').oninput=()=>{if(editing)drafts.set(editing.key,{value:normalizedDraft(),token:editing.token});};
editor.addEventListener('close',()=>{editing=null;});
$('save').onclick=async()=>{
  const e=editing;if(!e)return;
  const value=normalizedDraft();drafts.set(e.key,{value,token:e.token});$('save').disabled=true;
  try {
    if(root!==e.root||!snap||snap.targetOid)throw new Error('当前不是原工作区，请切回后再保存。');
    await api.save(snap.id,e.m.file.path,e.token,value);
    drafts.delete(e.key);if(editor.open)editor.close();await refresh(true);
  }catch(error){$('edit-error').textContent=errorMessage(error);}
  finally{$('save').disabled=false;}
};
function redraw(){withAnchor(()=>meta.forEach(m=>{if(m.loaded&&!m.folded)draw(m);}));}
function navigate(direction){
  const y=reader.getBoundingClientRect().top;
  const hunks=[...reader.querySelectorAll('.hunk')].filter(x=>!x.closest('[hidden]'));
  const next=direction>0?hunks.find(x=>x.getBoundingClientRect().top>y+4):hunks.findLast(x=>x.getBoundingClientRect().top<y-4);
  const spot=anchor(), file=spot&&meta.get(spot.path);
  const fallback=file&&(direction>0?file.block.nextElementSibling:file.block.previousElementSibling);
  if(next){const block=next.closest('.file');if(block===file?.block || (fallback?.dataset?.path===block.dataset.path)){
    reader.scrollTop+=next.getBoundingClientRect().top-y;saveAnchor();return;
  }}
  if(fallback?.dataset?.path)go(fallback.dataset.path);
}
$('open').onclick=()=>api.open().then(openRoot).catch(e=>status(errorMessage(e)));
$('recent').onchange=e=>{const path=e.target.value;e.target.value='';if(path)api.recent(path).then(openRoot).catch(err=>status(errorMessage(err)));};
for(const which of ['base','target']){const e=$(which);e.onchange=()=>submitBranch(which);e.onkeydown=event=>{if(event.key==='Enter'){submitBranch(which);e.blur();}};}
$('files').onclick=()=>setDrawer(panel.hidden);
$('filter').oninput=renderTree;
$('pin').onclick=()=>{pinned=!pinned;$('pin').setAttribute('aria-pressed',String(pinned));};
$('locate').onclick=()=>{const spot=anchor();if(!spot)return;$('filter').value='';selectedPath=spot.path;renderTree();const item=meta.get(spot.path)?.treeItem;if(item){let p=item.parentElement;while(p&&p!==panel){if(p.tagName==='DETAILS')p.open=true;p=p.parentElement;}item.scrollIntoView({block:'nearest'});}};
$('prev').onclick=()=>navigate(-1);$('next').onclick=()=>navigate(1);
$('freeze').onchange=()=>{status();clearTimeout(interval);if(!$('freeze').checked)refresh(true);};
$('refresh').onclick=()=>refresh(true);
$('restart').onclick=()=>refresh(true,true);
$('mode').onchange=()=>{preferences.mode=$('mode').value;redraw();persist();};
$('space').onchange=()=>{preferences.space=$('space').checked;redraw();persist();};
const menu=$('context');
reader.oncontextmenu=event=>{if(!snap?.files.length)return;event.preventDefault();$('blame-toggle').textContent=preferences.blame?'隐藏 Git Blame':'显示 Git Blame';menu.hidden=false;$('blame-toggle').focus();};
window.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))menu.hidden=true;});
$('blame-toggle').onclick=()=>{preferences.blame=!preferences.blame;menu.hidden=true;redraw();persist();};
function foldAll(state){menu.hidden=true;withAnchor(()=>{meta.forEach(m=>fold(m,state,false));if(!state)meta.forEach(m=>{watch.unobserve(m.block);watch.observe(m.block);});});storeFolds();}
$('expand-all').onclick=()=>foldAll(false);$('collapse-all').onclick=()=>foldAll(true);
window.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!menu.hidden){menu.hidden=true;return;}
  if(editor.open)return;
  if(event.altKey&&event.code==='KeyB'){event.preventDefault();setDrawer(panel.hidden);return;}
  if(/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName))return;
  if(event.key==='j'||event.key==='k')navigate(event.key==='j'?1:-1);
  if(event.key==='/'){event.preventDefault();setDrawer(true);}
});
api.initialize().then(async result=>{
  preferences={...preferences,...result.preferences};updateRecents();
  $('mode').value=preferences.mode;$('space').checked=!!preferences.space;
  requestedPath=result.file;
  if(result.root)await openRoot(result.root);
  else if(result.warning)status(result.warning);
}).catch(err=>status(errorMessage(err)));
