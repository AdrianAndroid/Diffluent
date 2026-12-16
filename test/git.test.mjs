import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './fixture.mjs';
import {repository,snapshot,contents,save,blame} from '../src/git.mjs';
import {compare,restoreGroup} from '../src/compare.mjs';
const main='refs/heads/main';
const get=(snap,path)=>snap.files.find(f=>f.path===path);

test('tip → working tree reads staged + unstaged, renames and NUL-delimited names',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const root=await repository(f.repo), s=await snapshot(root,{base:main});
  assert.equal(s.current,'refs/heads/feature');assert.equal(s.target,'');assert.equal(get(s,'after.txt').from,'before.txt');
  assert.equal(get(s,'del.txt').status,'D');assert.equal(get(s,'odd\tline\n.txt').status,'?');assert.ok(!get(s,'ignored.txt'));
  const data=await contents(s,get(s,'edit.ets'));assert.equal(data.before,'const base = 1;\r\n');assert.equal(data.after,'const base = 3;\r\n');assert.equal(data.editable,true);
  for(const path of ['binary.bin','huge.txt','link'])assert.ok((await contents(s,get(s,path))).issue);
  const subject=await snapshot(root,{base:main,target:'refs/heads/other'});
  assert.deepEqual(subject.files.map(x=>x.path),['other.txt']);
  const other=get(subject,'other.txt');assert.equal((await contents(subject,other)).editable,false);
  assert.deepEqual((await blame(subject,other)).map(x=>x.name),['Diff Author']);
  await assert.rejects(save(subject,other,'fake','test'),/不允许/);
});
test('working tree saves without altering index and refuses stale text or symlink',async t=>{
  const f=await fixture();t.after(f.cleanup);const root=await repository(f.repo);
  let s=await snapshot(root);let file=get(s,'edit.ets');let data=await contents(s,file);
  const beforeIndex=await f.cmd('show',':edit.ets');await save(s,file,data.token,'edited\r\n');
  assert.equal(await readFile(join(root,'edit.ets'),'utf8'),'edited\r\n');assert.deepEqual(await f.cmd('show',':edit.ets'),beforeIndex);
  await assert.rejects(save(s,file,data.token,'stale'),/外部修改/);assert.match((await contents(s,file)).issue,/变化/);
  s=await snapshot(root);file=get(s,'edit.ets');data=await contents(s,file);
  await rm(join(root,'edit.ets'));await symlink('after.txt',join(root,'edit.ets'));
  await assert.rejects(save(s,file,data.token,'stale'),/外部修改/);
  assert.equal(await readFile(join(root,'after.txt'),'utf8'),'rename only\n');
});
test('line diffs preserve CRLF and missing final newline on hunk restoration',()=>{
  const a='a\r\nold\r\nb\r\nlast',b='a\r\nnew\r\nb\r\nlast';const parsed=compare(a,b);
  assert.equal(parsed.added,1);assert.equal(parsed.removed,1);assert.equal(restoreGroup(b,parsed.groups.find(g=>g.changed)),a);
  assert.equal(compare('a b\n','a  b\n',true).added,0);
  assert.equal(compare('a\n','a',false).removed,1);
});
