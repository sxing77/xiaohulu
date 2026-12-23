const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const bundled = require('esbuild').buildSync({
  entryPoints:[path.resolve(__dirname, '../ui/src/components/travel/route.ts')],
  bundle:true, platform:'node', format:'cjs', write:false
});
const exportsForTest = {exports:{}};
new Function('module', bundled.outputFiles[0].text)(exportsForTest);
const { adjacentPatch, cost } = exportsForTest.exports;

function day(ids) {
  return {stops:ids.map((id, i)=>({
    id, name:id, done:false, costEstimate:10,
    transitToNext:ids[i+1] && id+'-'+ids[i+1],
  }))};
}
const fixture = () => ({days:[day(['a','b','c','d']),day(['e','f'])],wishlist:[]});

test('跨天移动只清除受影响路段，保留打卡、费用和其他行程',()=>{
  const trip=fixture();
  trip.days[0].stops[1].done=true;
  const updated=adjacentPatch(trip, trip.days[0].stops[1],0,1,1,'13:40');
  assert.deepEqual(updated.days[0].stops.map(s=>s.id),['a','c','d']);
  assert.deepEqual(updated.days[1].stops.map(s=>s.id),['e','b','f']);
  assert.equal(updated.days[1].stops[1].time,'13:40');
  assert.equal(updated.days[1].stops[1].done,true);
  assert.equal(cost(updated.days[0].stops),30);
  assert.deepEqual(updated.days.flatMap(d=>d.stops).map(s=>s.transitToNext).filter(Boolean),['c-d']);
  assert.equal(trip.days[0].stops.length,4);
});

test('同天调整时间与次序，保持相邻地点之间的说明',()=>{
  const trip=fixture();
  const b=trip.days[0].stops[1];
  const edited=adjacentPatch(trip,b,0,0,1,'上午');
  assert.equal(edited.days[0].stops[1].time,'上午');
  assert.equal(edited.days[0].stops[1].transitToNext,'b-c');
  const reordered=adjacentPatch(trip,b,0,0,0,'');
  assert.equal(reordered.days[0].stops[0].time,'待定');
  assert.equal(reordered.days[0].stops[0].transitToNext,undefined);
  assert.equal(reordered.days[0].stops[2].transitToNext,'c-d');
});

test('最后一站移回心愿单后，能重新安排到空白的一天',()=>{
  const trip={days:[day(['a'])],wishlist:[]};
  const empty=adjacentPatch(trip,trip.days[0].stops[0],0,-1,0,'');
  assert.deepEqual(empty.days[0].stops,[]);
  assert.equal(empty.wishlist.length,1);
  const back=adjacentPatch(empty,empty.wishlist[0],-1,0,0,'10:00');
  assert.equal(back.days[0].stops[0].id,'a');
  assert.equal(back.wishlist.length,0);
});
