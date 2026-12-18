import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './fixture.mjs';
import {repository,snapshot,contents,save,blame} from '../src/git.mjs';
import {compare,inlineChanges,replaceLine,restoreGroup,restoreLineEndings} from '../src/compare.mjs';
const main='refs/heads/main';
const get=(snap,path)=>snap.files.find(f=>f.path===path);

test('tip → working tree reads staged + unstaged, renames and NUL-delimited names',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const root=await repository(f.repo), s=await snapshot(root,{base:main,target:''});
  assert.equal(s.current,'refs/heads/feature');assert.equal(s.target,'');assert.equal(get(s,'after.txt').from,'before.txt');
  assert.equal(get(s,'del.txt').status,'D');assert.equal(get(s,'odd\tline\n.txt').status,'?');assert.ok(!get(s,'ignored.txt'));
  const data=await contents(s,get(s,'edit.ets'));assert.equal(data.before,'const base = 1;\r\n');assert.equal(data.after,'const base = 3;\r\n');assert.equal(data.editable,true);
  for(const path of ['binary.bin','huge.txt','link'])assert.ok((await contents(s,get(s,path))).issue);
  const subject=await snapshot(root,{base:main,target:'refs/heads/other'});
  assert.deepEqual(subject.files.map(x=>x.path),['other.txt']);
  const other=get(subject,'other.txt');assert.equal((await contents(subject,other)).editable,false);
  const attributed=await blame(subject,other);
  assert.deepEqual(attributed.left,[]);assert.deepEqual(attributed.right.map(x=>x.name),['Diff Author']);
  const edited=await blame(s,get(s,'edit.ets'));
  assert.deepEqual(edited.left.map(x=>x.name),['Diff Author']);
  assert.deepEqual(edited.right,[{name:'未提交',date:''}]);
  assert.deepEqual((await blame(s,get(s,'after.txt'))).left.map(x=>x.name),['Diff Author']);
  await assert.rejects(save(subject,other,'fake','test'),/不允许/);
});
test('only the checked-out branch can edit the working tree; stale checkouts cannot save',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const current='refs/heads/feature', other='refs/heads/other';
  const s=await snapshot(f.repo,{base:other});
  assert.equal((await snapshot(f.repo,{base:other,target:current})).id,s.id);
  assert.equal(s.target,current);assert.equal(s.targetOid,null);
  const file=get(s,'edit.ets'), data=await contents(s,file);
  assert.equal(data.after,'const base = 3;\r\n');assert.equal(data.editable,true);
  const deleted=get(s,'other.txt');assert.equal((await contents(s,deleted)).editable,false);
  const working=await snapshot(f.repo,{base:current,target:''});
  assert.equal(working.target,'');assert.equal((await contents(working,get(working,'edit.ets'))).editable,true);
  await f.cmd('switch','-c','another');
  await assert.rejects(save(s,file,data.token,'must not write'),/分支已切换/);
  assert.equal(await readFile(join(f.repo,'edit.ets'),'utf8'),data.after);
  const old=await snapshot(f.repo,{base:other,target:current});
  assert.equal(old.targetOid,old.head);assert.ok(!get(old,'edit.ets'));
  await f.cmd('switch','--detach');
  const detached=await snapshot(f.repo,{base:main,target:''});
  assert.equal((await contents(detached,get(detached,'edit.ets'))).editable,false);
  await assert.rejects(save(detached,get(detached,'edit.ets'),data.token,'must not write'),/不允许/);
});
test('working tree saves without altering index and refuses stale text or symlink',async t=>{
  const f=await fixture();t.after(f.cleanup);const root=await repository(f.repo);
  let s=await snapshot(root,{target:''});let file=get(s,'edit.ets');let data=await contents(s,file);
  const beforeIndex=await f.cmd('show',':edit.ets');await save(s,file,data.token,'edited\r\n');
  assert.equal(await readFile(join(root,'edit.ets'),'utf8'),'edited\r\n');assert.deepEqual(await f.cmd('show',':edit.ets'),beforeIndex);
  await assert.rejects(save(s,file,data.token,'stale'),/外部修改/);assert.match((await contents(s,file)).issue,/变化/);
  s=await snapshot(root,{target:''});file=get(s,'edit.ets');data=await contents(s,file);
  await rm(join(root,'edit.ets'));await symlink('after.txt',join(root,'edit.ets'));
  await assert.rejects(save(s,file,data.token,'stale'),/外部修改/);
  assert.equal(await readFile(join(root,'after.txt'),'utf8'),'rename only\n');
});
test('inline diff keeps unchanged text and handles UTF-16 offsets',()=>{
  assert.deepEqual(inlineChanges('x😀 = 1;\r\n','x😃 = 2;\n'),{
    left:[{from:1,to:3},{from:6,to:7}],right:[{from:1,to:3},{from:6,to:7}]
  });
  assert.deepEqual(inlineChanges('a b','a   bc',true),{left:[],right:[{from:5,to:6}]});
});
test('inline edits replace one target line without rewriting surrounding line endings',()=>{
  assert.equal(replaceLine('first\r\nsecond\r\nlast',2,'new\nnext'),'first\r\nnew\r\nnext\r\nlast');
  assert.equal(replaceLine('first\r\nsecond\nlast',3,'changed'),'first\r\nsecond\nchanged');
  assert.throws(()=>replaceLine('first\n',2,'missing'),/不存在/);
});
test('multi-line edits preserve mixed endings on untouched lines',()=>{
  assert.equal(restoreLineEndings('a\r\nb\nc','a\nchanged\nc'),'a\r\nchanged\nc');
  assert.equal(restoreLineEndings('a\r\nb\r\n','a\nnew\nb\n'),'a\r\nnew\r\nb\r\n');
});
test('line diffs preserve CRLF and missing final newline on hunk restoration',()=>{
  const a='a\r\nold\r\nb\r\nlast',b='a\r\nnew\r\nb\r\nlast';const parsed=compare(a,b);
  assert.equal(parsed.added,1);assert.equal(parsed.removed,1);assert.equal(restoreGroup(b,parsed.groups.find(g=>g.changed)),a);
  assert.equal(compare('a b\n','a  b\n',true).added,0);
  assert.equal(compare('a\n','a',false).removed,1);
});
