import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { crossings, detect, eligible, observations, publishOnce, rankCreators } from './core.mjs';
import { render } from './card.mjs';

const id = 'UCAAAAAAAAAAAAAAAAAAAAAA';
const id2 = 'UCBBBBBBBBBBBBBBBBBBBBBB';
const time = Date.parse('2026-12-15T08:01:00Z');
const creator = (subscribers, fetchedAt, opts = {}) => ({ id:1, channelId:id, name:'A & B Creator', subscribers, fetchedAt, ...opts });
const snapshot = (stamp, creators, fresh = creators) => ({
  updatedAt:new Date(stamp).toISOString(),
  creators,
  freshObservations:Object.fromEntries(fresh.map(c => [c.channelId, {count:c.subscribers, at:c.fetchedAt}]))
});
const blank = previous => ({version:1, baseline:observations(previous), events:{}});
const sample = (subs, mins = 0) => {
  const t = time + mins * 60_000;
  return snapshot(t + 2000, [creator(subs,t)]);
};

test('50K cutoff, inclusive crossings and all tier transitions', () => {
  assert.deepEqual(crossings(0,49_999),[]);
  assert.deepEqual(crossings(null,50_000),[]);
  assert.deepEqual(crossings(49_900,50_000),[50_000]);
  assert.deepEqual(crossings(50_000,100_000),[75_000,100_000]);
  assert.deepEqual(crossings(999_000,1_250_000),[1_000_000,1_250_000]);
  assert.deepEqual(crossings(4_999_000,5_500_000),[5_000_000,5_500_000]);
  assert.deepEqual(crossings(9_980_000,11_000_000),[10_000_000,11_000_000]);
});
test('new channel baselines without old announcements; detects a later milestone', () => {
  const state = blank(snapshot(time, []));
  assert.equal(detect(state,sample(50_000)),0);
  assert.equal(detect(state,sample(75_000,15)),1);
  assert.equal(eligible(state,sample(75_000,15))[0].event.milestone,75_000);
});
test('same-day manual crossing and retry; no repeat on fall and recross', () => {
  const state = blank(sample(49_900));
  assert.equal(detect(state,sample(50_000,15)),1);
  assert.equal(detect(state,sample(50_000,15)),0);
  assert.equal(detect(state,sample(49_900,20)),0);
  assert.deepEqual(eligible(state,sample(49_900,20)),[]);
  assert.equal(detect(state,sample(50_000,25)),0);
  assert.equal(eligible(state,sample(50_000,25)).length,1);
});
test('missing subscriber data never updates the baseline or permits an old queue item to post', () => {
  const state = blank(sample(49_900));
  assert.equal(detect(state,snapshot(time+2000,[creator(50_000,time)],[])),0);
  assert.equal(state.baseline[id].count,49_900);
  assert.equal(detect(state,sample(50_000,15)),1);
  assert.deepEqual(eligible(state,snapshot(time+2000,[creator(50_000,time)],[])),[]);
});
test('leaderboard rank uses subscribers, then views, then numeric tracker ID', () => {
  const s = snapshot(time,[creator(50_000,time,{totalViews:7}),creator(50_000,time,{id:2, channelId:id2,totalViews:10})]);
  assert.equal(rankCreators(s).get(id).rank,2);
});
test('an uncertain send stays held across runs, and failed durable claims never call X', async () => {
  const event = {status:'queued'};
  const persisted = [];
  await assert.rejects(publishOnce({event,prepare:async()=> 'm', persist:async()=> {persisted.push(event.status);},
    post:async()=> { throw Error('timeout'); }}), /timeout/);
  assert.deepEqual(persisted,['attempting']);
  await assert.rejects(publishOnce({event,prepare:async()=> 'm', post:()=>assert.fail('duplicate'), persist:()=>{}}), /Only queued/);
  await assert.rejects(publishOnce({event:{status:'queued'},prepare:async()=> 'm',
    persist:async()=> {throw Error('push failed');}, post:()=>assert.fail('unclaimed post')}), /push failed/);
});
test('records the real post ID before considering the job complete', async () => {
  const event = {status:'queued'};
  const snapshots = [];
  await publishOnce({event,prepare:async()=> 'media', post:async m=>{assert.equal(m,'media');return '123';},
    persist:async()=> snapshots.push({...event}) });
  assert.equal(snapshots[0].status,'attempting');
  assert.equal(snapshots[1].postId,'123');
  assert.equal(event.status,'posted');
});
test('square PNG renders avatar-specific colours and escapes hostile display names', async () => {
  const c = creator(50_000,time,{rank:4, name:'A & <B>', avatar:'example'});
  const avatar = color => sharp({create:{width:300,height:300,channels:3,background:color}}).png().toBuffer();
  const e = {milestone:50_000};
  const green = await render(c,e,()=>avatar('green'));
  const blue = await render(c,e,()=>avatar('blue'));
  const meta = await sharp(blue).metadata();
  assert.deepEqual([meta.width,meta.height,meta.format],[1200,1200,'png']);
  assert.notDeepEqual(blue,green);
});
