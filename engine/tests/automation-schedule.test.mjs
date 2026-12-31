import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MINUTE, DAY, MAX_TIME, parseSchedule, decodeSchedule, firstAt, nextAt,
  occurrence, isOccurrence, utcIso
} from '../dist/automation/schedule.js';
const t=s=>Date.parse(s);
const day=t('2026-12-28T00:00:00.000Z');

test('strict one-shot UTC instant parsing, leap day and invalid normalization',()=>{
  assert.equal(parseSchedule('once:2028-02-29T10:15:00Z',day).at,t('2028-02-29T10:15:00Z'));
  assert.equal(parseSchedule('once:2028-02-29T10:15:00.123Z',day).at,t('2028-02-29T10:15:00.123Z'));
  for(const s of ['once:2027-02-29T00:00:00Z','once:2026-01-01T24:00:00Z','once:2026-12-31T23:59:60Z',
    'once:2026-12-28T00:00:00-03:00','once:2026-12-28T00:00Z','once:2026-12-28T00:00:00',
    'once:2026-12-28T00:00:00.1Z','once:2026-13-01T00:00:00Z','once:1999-01-01T00:00:00Z'])
    assert.throws(()=>parseSchedule(s,day),s);
});
test('reject unsafe or ambiguous schedules',()=>{
  for(const s of ['* * * * *','every:0m','every:-1m','every:525601m','every:1.5m','every:01m','daily:9:00','daily:09:60',
    'daily:24:00','weekly:mon,mon@09:00','weekly:fri,xxx@09:00','weekly:MON@09:00','daily:09:00 America/Sao_Paulo','weekly:@00:00'])
    assert.throws(()=>parseSchedule(s,day),s);
});
test('one-shot is due once even if in the past',()=>{
  const s=parseSchedule('once:2026-12-28T00:00:00Z',day+DAY);
  assert.equal(firstAt(s,day+DAY),day);
  assert.deepEqual(occurrence(s,day,day+DAY),{at:day,next:null,missed:0});
  assert.equal(occurrence(s,day,day-1),null);
  assert.equal(nextAt(s,day),null);
});
test('interval anchored prospectively and coalesced in constant-time math',()=>{
  const s=parseSchedule('every:15m',day+43);
  const first=day+43+15*MINUTE;
  assert.equal(firstAt(s,day+43),first);
  assert.equal(occurrence(s,first,first-1),null);
  assert.deepEqual(occurrence(s,first,first+45*MINUTE+50),{at:first+45*MINUTE,next:first+60*MINUTE,missed:3});
  const far=first+15*MINUTE*1_000_000;
  assert.deepEqual(occurrence(s,first,far),{at:far,next:far+15*MINUTE,missed:1_000_000});
  assert.throws(()=>occurrence(s,first+1,far),/off schedule|not on schedule/);
});
test('daily UTC exact boundary and no DST drift',()=>{
  const s=parseSchedule('daily:09:30',day),first=day+570*MINUTE;
  assert.equal(firstAt(s,day),first);
  assert.equal(nextAt(s,first),first+DAY);
  assert.deepEqual(occurrence(s,first,first+9*DAY-1),{at:first+8*DAY,next:first+9*DAY,missed:8});
  const spring=t('2027-03-13T09:30:00.000Z');
  assert.equal(nextAt(s,spring)-spring,DAY);
});
test('weekly multiple weekdays: deterministic independent of weekday ordering',()=>{
  const s=parseSchedule('weekly:fri,mon,wed@09:00',day);
  assert.deepEqual(s.days,[1,3,5]);
  const first=day+540*MINUTE,latest=first+11*DAY;
  assert.equal(firstAt(s,day),first);
  assert.equal(nextAt(s,first),first+2*DAY);
  assert.deepEqual(occurrence(s,first,latest),{at:latest,next:first+14*DAY,missed:5});
});
test('weekly arithmetic agrees with independent brute force for many dates',()=>{
  for(let mask=1;mask<128;mask++){
    const days=['sun','mon','tue','wed','thu','fri','sat'].filter((_,i)=>mask&(1<<i));
    const s=parseSchedule('weekly:'+days.join(',')+'@06:04',day);
    const first=firstAt(s,day);
    for(const count of [0,1,6,7,12,21,49,365,1000]){
      const now=first+count*DAY+3*MINUTE;
      let at=first,missed=0;
      for(let next=at+DAY;next<=now;next+=DAY){
        if(s.days.includes(new Date(next).getUTCDay())){at=next;missed++;}
      }
      const actual=occurrence(s,first,now);
      assert.equal(actual.at,at);assert.equal(actual.missed,missed);
      assert.ok(actual.next>at&&isOccurrence(s,actual.next));
    }
  }
});
test('schedule decoder rejects malformed and unknown shapes',()=>{
  for(const v of [null,{},[],{kind:'once',at:NaN},{kind:'once',at:day,extra:true},
    {kind:'interval',anchor:day,minutes:0},{kind:'daily',minute:1440},
    {kind:'weekly',minute:0,days:[1,1]},{kind:'weekly',minute:0,days:[3,2]},
    {kind:'weekly',minute:0,days:[7]},{kind:'weekly',minute:0,days:[1,'2']}])
    assert.throws(()=>decodeSchedule(v));
  assert.deepEqual(decodeSchedule({kind:'weekly',minute:0,days:[1,2]}),{kind:'weekly',minute:0,days:[1,2]});
});
test('supported upper UTC bound does not wrap year',()=>{
  const s=parseSchedule('daily:23:59',day);
  const cursor=t('9999-12-31T23:59:00.000Z');
  assert.equal(nextAt(s,cursor),null);
  assert.deepEqual(occurrence(s,cursor,MAX_TIME),{at:cursor,next:null,missed:0});
  assert.equal(utcIso(MAX_TIME),'9999-12-31T23:59:59.999Z');
});
