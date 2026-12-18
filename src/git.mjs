import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { lstat, realpath, open, rename, unlink } from 'node:fs/promises';
import { resolve, dirname, sep, isAbsolute, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const LIMIT = 512 * 1024;
const MAX_OUTPUT = 32 * 1024 * 1024;
const run = promisify(execFile);
const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
const digest = data => createHash('sha256').update(data).digest('hex');
const env = {...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS:'0', LC_ALL:'C'};
export async function git(root, args, maxBuffer = MAX_OUTPUT) {
  const {stdout} = await run('/usr/bin/git', ['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false','-c','core.quotePath=false','-c','color.ui=false','-C',root,...args], {encoding:'buffer',maxBuffer,timeout:18000,env});
  return stdout;
}
const str = buffer => buffer.toString('utf8').replace(/\r?\n$/, '');
const parts = buffer => {
  const values = [];
  for (let from=0, end; (end=buffer.indexOf(0,from)) >= 0; from=end+1) {
    try { values.push(decoder.decode(buffer.subarray(from,end))); } catch { throw new Error('仓库包含非 UTF-8 路径，无法安全比较'); }
  }
  return values;
};
const sha = value => /^[a-f0-9]{40,64}$/.test(value);
export async function repository(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('请选择绝对仓库路径');
  return realpath(str(await git(path,['rev-parse','--show-toplevel'])));
}
const currentBranch = root => git(root,['symbolic-ref','-q','HEAD']).then(str).catch(error=>{if(error.code===1)return null;throw error;});
export async function refs(root) {
  const result = await git(root,['for-each-ref','--format=%(refname)%00%(objectname)%00%(symref)','refs/heads','refs/remotes']);
  const branches = str(result).split('\n').filter(Boolean).map(line=>line.split('\0')).filter(([,oid,sym])=>sha(oid) && !sym)
    .map(([ref,oid])=>({ref,oid,label:ref.replace(/^refs\/(heads|remotes)\//,'')}));
  const current = await currentBranch(root);
  const head = await git(root,['rev-parse','--verify','HEAD']).then(str).catch(()=>null);
  if (!current && head) branches.unshift({ref:'HEAD',oid:head,label:'HEAD（分离状态）'});
  const upstream = await git(root,['rev-parse','--symbolic-full-name','@{upstream}']).then(str).catch(()=>null);
  const base = [upstream,'refs/heads/main','refs/remotes/origin/main','refs/heads/develop','refs/heads/master',current,branches[0]?.ref].find(ref=>branches.some(branch=>branch.ref===ref));
  return {branches,current,base};
}
const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
async function objectFormat(root) { return git(root,['rev-parse','--show-object-format']).then(str); }
async function safeStat(root, path) {
  const full=resolve(root,path);
  if (!full.startsWith(root.endsWith(sep)?root:root+sep) || isAbsolute(path) || path.split('/').some(x=>!x || x==='.' || x==='..' || x.toLowerCase()==='.git')) throw new Error('不安全的文件路径');
  const parent=dirname(full);
  let cursor=root;
  for (const segment of relative(root,parent).split(sep).filter(Boolean)) {
    cursor=resolve(cursor,segment);
    const stat=await lstat(cursor,{bigint:true}).catch(e=>{if(e.code==='ENOENT') return null; throw e;});
    if (!stat) return {full,stat:null};
    if (!stat.isDirectory() || stat.isSymbolicLink()) return {full,stat:null,unsafe:true};
  }
  const stat=await lstat(full,{bigint:true}).catch(e=>{if(e.code==='ENOENT') return null; throw e;});
  return {full,stat};
}
const stamp = stat => stat ? [stat.dev,stat.ino,stat.size,stat.mode,stat.mtimeNs,stat.ctimeNs].join(':') : '-';
export async function snapshot(root, selection={}) {
  const info=await refs(root);
  const base=info.branches.find(x=>x.ref===selection.base) ?? info.branches.find(x=>x.ref===info.base);
  const targetRef=selection.target===undefined ? info.current??'HEAD' : selection.target;
  const target=info.branches.find(x=>x.ref===targetRef) ?? null;
  const targetOid=target&&target.ref!==info.current?target.oid:null;
  // Only other refs use committed blobs; the checked-out ref reads the working tree.
  // An unborn repository has no left-hand tree; the index/working copy still exist.
  const baseOid=base?.oid ?? (await objectFormat(root)==='sha1' ? emptyTree : str(await git(root,['hash-object','-t','tree','/dev/null'])));
  const compare=['diff','--no-ext-diff','--no-textconv','--raw','--no-abbrev','-z','-M',baseOid,...(targetOid?[targetOid]:[]),'--'];
  const [raw,untracked,head]=await Promise.all([
    git(root,compare), targetOid?Promise.resolve(Buffer.alloc(0)):git(root,['ls-files','--others','--exclude-standard','-z']),
    git(root,['rev-parse','--verify','HEAD']).then(str).catch(()=>null)
  ]);
  const chunks=parts(raw), map=new Map();
  for(let i=0;i<chunks.length;) {
    const [oldMode,newMode,oldOid,newOid,kind]=chunks[i++].slice(1).split(' ');
    const from=chunks[i++], status=kind[0], path=(status==='R'||status==='C') ? chunks[i++] : from;
    map.set(path,{path,from,status,oldMode,newMode,oldOid,newOid});
  }
  for(const path of parts(untracked)) if(!map.has(path)) map.set(path,{path,from:path,status:'?',oldMode:'000000',newMode:'100644'});
  const files=[...map.values()].sort((a,b)=>a.path.localeCompare(b.path));
  if(!targetOid) for(let i=0;i<files.length;i+=48) await Promise.all(files.slice(i,i+48).map(async file=>{
    const {stat,unsafe}=await safeStat(root,file.path);
    file.disk=unsafe?'unsafe':stamp(stat);
    if(file.status==='D' && stat) file.status='M';
  }));
  const warning=(selection.base&&!info.branches.some(x=>x.ref===selection.base))||(selection.target&&!info.branches.some(x=>x.ref===selection.target)) ? '原分支已不存在，已切换为可用基准或工作区。' : '';
  const signature=digest(JSON.stringify([info,base?.ref,target?.ref,targetOid,head,files,warning]));
  return {id:signature,root,head,base:base?.ref??'',target:target?.ref??'',baseOid,targetOid,current:info.current,branches:info.branches,warning,files};
}
async function readDisk(root,path) {
  const {full,stat,unsafe}=await safeStat(root,path);
  if(unsafe) return {issue:'父路径不是普通目录',stamp:'unsafe'};
  if(!stat) return {bytes:Buffer.alloc(0),stamp:'-'};
  const fingerprint=stamp(stat);
  if(!stat.isFile()) return {issue:'符号链接或非普通文件',stamp:fingerprint};
  if(stat.size>LIMIT) return {issue:'文件超过 512 KiB',stamp:fingerprint};
  const handle=await open(full,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    if(stamp(await handle.stat({bigint:true}))!==fingerprint) throw new Error('读取期间文件变化，请刷新');
    const buffer=Buffer.alloc(Number(stat.size)+1);
    let size=0;
    while(size<buffer.length) {const {bytesRead}=await handle.read(buffer,size,buffer.length-size,size); if(!bytesRead) break; size+=bytesRead;}
    if(stamp(await handle.stat({bigint:true}))!==fingerprint || size!==Number(stat.size)) throw new Error('读取期间文件变化，请刷新');
    return {bytes:buffer.subarray(0,size),stamp:fingerprint,full,mode:Number(stat.mode)&0o777};
  } finally { await handle.close(); }
}
async function readBlob(root, oid, mode) {
  if(!oid || /^0+$/.test(oid)) return {bytes:Buffer.alloc(0)};
  if(!/^100[67]/.test(mode)) return {issue:'符号链接或子模块'};
  if(!sha(oid)) throw new Error('无效 Git 对象');
  const size=Number(str(await git(root,['cat-file','-s',oid])));
  if(size>LIMIT) return {issue:'文件超过 512 KiB'};
  return {bytes:await git(root,['cat-file','blob',oid],LIMIT+1)};
}
const text = buffer => buffer.includes(0) ? null : (()=>{try{return decoder.decode(buffer);}catch{return null;}})();
export async function contents(snap,file) {
  const [left,right] = await Promise.all([readBlob(snap.root,file.oldOid,file.oldMode),snap.targetOid ? readBlob(snap.root,file.newOid,file.newMode):readDisk(snap.root,file.path)]);
  if(!snap.targetOid && right.stamp!==file.disk) return {issue:'工作区内容已变化，请刷新快照。'};
  const issue=left.issue??right.issue;
  if(issue) return {issue};
  const before=text(left.bytes), after=text(right.bytes);
  if(before===null || after===null) return {issue:'二进制或非 UTF-8 文件'};
  return {before,after,editable:!snap.targetOid && !!snap.current && !!right.full,token:right.full?digest(right.bytes)+':'+right.stamp:null};
}
export async function replayEdit(snap,entry,redo) {
  const disk=await readDisk(snap.root,entry.path);
  const expected=redo?entry.before:entry.after;
  if(!disk.full||text(disk.bytes)!==expected)throw new Error('文件已被外部修改，未执行撤销或重做。');
  return save(snap,{path:entry.path,disk:disk.stamp},digest(disk.bytes)+':'+disk.stamp,redo?entry.after:entry.before);
}
export async function save(snap,file,token,value) {
  if(snap.targetOid || !snap.current || typeof value!=='string' || typeof token!=='string' || Buffer.byteLength(value)>LIMIT || value.includes('\0')) throw new Error('不允许写入该内容');
  const current=await readDisk(snap.root,file.path);
  const matches=data=>data.full && file.disk===data.stamp && token===digest(data.bytes)+':'+data.stamp;
  if(!matches(current)) throw new Error('文件已被外部修改，未覆盖；请复制草稿并刷新后重试。');
  const tmp=resolve(dirname(current.full),'.diffluent-'+randomUUID());
  let created=false;
  try {
    const handle=await open(tmp,'wx',current.mode);
    created=true;
    try { await handle.writeFile(value,'utf8'); await handle.chmod(current.mode); await handle.sync(); } finally { await handle.close(); }
    if(await currentBranch(snap.root)!==snap.current) throw new Error('当前检出的分支已切换，未保存。');
    if(!matches(await readDisk(snap.root,file.path))) throw new Error('保存期间文件变化，未覆盖。');
    await rename(tmp,current.full); created=false;
  } finally { if(created) await unlink(tmp).catch(()=>{}); }
}
export async function blame(snap,file) {
  const data=await contents(snap,file);
  if(data.issue)return {left:[],right:[]};
  const args=['blame','--line-porcelain'];
  const committed=(oid,path)=>git(snap.root,[...args,oid,'--',path]).then(parseBlame);
  const working=async()=>{
    // New paths have no history at HEAD, even when already staged.
    const exists=snap.head&&file.status!=='?'&&await git(snap.root,['cat-file','-e',`${snap.head}:${file.path}`]).then(()=>true,()=>false);
    if(!exists)return Array.from(data.after.match(/[^\n]*\n|[^\n]+$/g)??[],()=>({name:'未提交',date:''}));
    return gitInput(snap.root,[...args,'--contents','-','--',file.path],data.after).then(parseBlame);
  };
  const [left,right]=await Promise.all([
    data.before?committed(snap.baseOid,file.from).catch(()=>[]):[],
    data.after?(snap.targetOid?committed(snap.targetOid,file.path):working()).catch(()=>[]):[]
  ]);
  return {left,right};
}
function parseBlame(raw){
  const rows=[];
  let name='', time='', oid='';
  for(const line of str(raw).split('\n')) {
    if(/^[a-f0-9]{40,64} \d+ \d+/.test(line)) oid=line.split(' ')[0];
    if(line.startsWith('author ')) name=line.slice(7);
    if(line.startsWith('author-time ')) time=line.slice(12);
    if(line.startsWith('\t')) rows.push(/^0+$/.test(oid)?{name:'未提交',date:''}:{name,date:new Date(Number(time)*1000).toISOString().slice(0,10)});
  }
  return rows;
}
function gitInput(root,args,input) {
  return new Promise((accept,reject)=>{
    const child=spawn('/usr/bin/git',['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false','-C',root,...args],{env});
    let size=0;const chunks=[];
    const timer=setTimeout(()=>child.kill('SIGKILL'),18000);
    child.on('error',reject).on('close',code=>{clearTimeout(timer);code===0?accept(Buffer.concat(chunks)):reject(new Error('该文件暂无可用的 Git Blame'));});
    child.stdout.on('data',data=>{size+=data.length;if(size>MAX_OUTPUT) child.kill('SIGKILL'); else chunks.push(data);});
    child.stderr.resume(); child.stdin.on('error',()=>{}); child.stdin.end(input);
  });
}
