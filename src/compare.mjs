import { diffArrays } from 'diff';

const split = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
export const visibleLine = line => line.replace(/\r?\n$/,'');
export function compare(before,after,ignoreSpace=false) {
  const a=split(before), b=split(after);
  const changes=diffArrays(a,b,{timeout:250,maxEditLength:12000,comparator:ignoreSpace?(a,b)=>a.replace(/[^\S\n]/g,'')===b.replace(/[^\S\n]/g,''):undefined});
  if(!changes) return null;
  const groups=[];
  let l=0,r=0;
  for (const change of changes) {
    if(!change.added && !change.removed) {
      const rows=[];
      for(let i=0;i<change.count;i++) rows.push({l:l+1,r:r+1,a:a[l++],b:b[r++]});
      groups.push({rows}); continue;
    }
    let group=groups.at(-1);
    if(!group?.changed) {group={changed:true,left:[],right:[],start:r};groups.push(group);}
    for(let i=0;i<change.count;i++) {
      if(change.removed) group.left.push({l:l+1,a:a[l++]});
      else group.right.push({r:r+1,b:b[r++]});
    }
  }
  return {groups,added:groups.reduce((n,g)=>n+(g.right?.length??0),0),removed:groups.reduce((n,g)=>n+(g.left?.length??0),0)};
}
export function restoreGroup(after,group) {
  const rows=split(after);
  rows.splice(group.start,group.right.length,...group.left.map(row=>row.a));
  return rows.join('');
}
