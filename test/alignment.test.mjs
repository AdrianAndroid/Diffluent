import assert from 'node:assert/strict';
import test from 'node:test';
import {alignChangedRows, compare, restoreGroup} from '../src/compare.mjs';

function alignment(before,after){
  const group=compare(before,after).groups.find(group=>group.changed);
  assert.equal(restoreGroup(after,group),before);
  return alignChangedRows(group).map(({old,next})=>[old?.l??null,next?.r??null]);
}

test('an inserted field and blank line do not steal the constructor match',()=>{
  const before='  constructor() {\n    this.manager = manager\n';
  const after='  private readonly growthPlayback?: GrowthPopupPlaybackAdapter\n\n  constructor(feedContext?: KS GRootComponentInitiateContext) {\n    if (feedContext) {\n      this.growthPlayback = createIfEligible(this, feedContext)\n    }\n    this.manager = manager\n';
  assert.deepEqual(alignment(before,after),[[null,1],[null,2],[1,3],[null,4],[null,5],[null,6]]);
});

test('a call moved into an else branch aligns with the old call and log',()=>{
  const before='    this.guideDialogController.open()\n    Logger.i(TAG, `open guide dialog returned`)\n  }\n';
  const after="    const enabled = PopupGovernanceSwitch.isPopupQueueEnabled()\n    if (enabled) {\n      this.submitDialog('CoCreateGuide', this.guideDialogController, this.guidePopup)\n    } else {\n      this.guideDialogController.open()\n      KLog.i(TAG, 'popup', `open guide dialog returned`)\n    }\n  }\n";
  assert.deepEqual(alignment(before,after),[[null,1],[null,2],[null,3],[null,4],[1,5],[2,6],[null,7]]);
});

test('unrelated lines stay separate and exact matches never cross',()=>{
  assert.deepEqual(alignment('return source\n','const enabled = true\n'),[[1,null],[null,1]]);
  assert.deepEqual(alignment('  first()\n  second()\n','    second()\n    first()\n'),[[1,null],[2,1],[null,2]]);
});

test('large change blocks fall back to separate rows without losing any line',()=>{
  const old=Array.from({length:130},(_,i)=>`  old_${i}\n`).join('');
  const next=Array.from({length:130},(_,i)=>`  next_${i}\n`).join('');
  const rows=alignment(old,next);
  assert.equal(rows.length,260);
  assert.deepEqual(rows[129],[130,null]);
  assert.deepEqual(rows[130],[null,1]);
});
