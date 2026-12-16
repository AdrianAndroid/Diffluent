import {mkdtemp,writeFile,mkdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {git} from '../src/git.mjs';
export async function fixture(many=0){
  const dir=await mkdtemp(join(tmpdir(),'diffluent-'));
  const repo=join(dir,'repo');await mkdir(repo);
  const cmd=(...args)=>git(repo,args);
  const write=(path,value)=>writeFile(join(repo,path),value);
  try {
    await cmd('init','-b','main');await cmd('config','user.name','Diff Author');await cmd('config','user.email','private@example.test');
    await write('.gitignore','ignored.txt\n');await write('edit.ets','const base = 1;\r\n');await write('before.txt','rename only\n');await write('del.txt','to delete\n');
    for(let i=0;i<many;i++)await write(`file-${String(i).padStart(2,'0')}.txt`,Array.from({length:30},(_,j)=>`base ${j}\n`).join(''));
    await cmd('add','-A');await cmd('commit','-m','Initial');
    await cmd('switch','-c','other');await write('other.txt','other branch\n');await cmd('add','other.txt');await cmd('commit','-m','Other');
    await cmd('switch','-c','feature','main');await cmd('mv','before.txt','after.txt');await rm(join(repo,'del.txt'));
    await write('edit.ets','const base = 2;\r\n');await cmd('add','edit.ets');await write('edit.ets','const base = 3;\r\n');
    await write('odd\tline\n.txt','untracked\n');await write('ignored.txt','ignored\n');await write('binary.bin',Buffer.from([0,1]));
    await write('huge.txt',Buffer.alloc(530000,65));await symlink('/etc/hosts',join(repo,'link'));
    for(let i=0;i<many;i++)await write(`file-${String(i).padStart(2,'0')}.txt`,Array.from({length:30},(_,j)=>`changed ${j}\n`).join(''));
    return {dir,repo,cmd,write,cleanup:()=>rm(dir,{recursive:true,force:true})};
  }catch(error){await rm(dir,{recursive:true,force:true});throw error;}
}
