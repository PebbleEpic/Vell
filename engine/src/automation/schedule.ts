/**
 * UTC-only recurrence math. All values are integral epoch milliseconds.
 * No cron-shell expansion, locale parsing, timezone aliases or DST guessing.
 */
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const WEEK = 7 * DAY;
export const MIN_TIME = Date.UTC(2000, 0, 1);
export const MAX_TIME = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const DAYS = ["sun","mon","tue","wed","thu","fri","sat"] as const;
export type Schedule =
  | {kind:"once"; at:number}
  | {kind:"interval"; minutes:number; anchor:number}
  | {kind:"daily"; minute:number}
  | {kind:"weekly"; minute:number; days:number[]};
export type Occurrence = {at:number; next:number|null; missed:number};

export function timestamp(n:unknown):number {
  if(typeof n!=="number"||!Number.isSafeInteger(n)||n<MIN_TIME||n>MAX_TIME)
    throw Error("Timestamp outside supported 2000–9999 UTC range");
  return n;
}
export function utcIso(n:number):string { return new Date(timestamp(n)).toISOString(); }
function optionalTime(n:number):number|null { return n>MAX_TIME?null:timestamp(n); }
function minuteOfDay(s:string):number {
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/u.test(s))throw Error("Expected HH:MM in UTC");
  const [h,m]=s.split(":").map(Number);return h!*60+m!;
}
function parseInstant(s:string):number {
  // Canonical ISO UTC syntax avoids Date.parse's rollover and locale tolerance.
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(s))
    throw Error("Use an explicit UTC instant: YYYY-MM-DDTHH:MM:SSZ");
  const n=timestamp(Date.parse(s));
  const canonical=s.includes(".")?s:s.slice(0,-1)+".000Z";
  if(utcIso(n)!==canonical)throw Error("Invalid calendar instant");
  return n;
}
export function parseSchedule(input:string,now:number):Schedule {
  timestamp(now);
  if(typeof input!=="string"||input.length>128)throw Error("Invalid schedule");
  if(input.startsWith("once:"))return {kind:"once",at:parseInstant(input.slice(5))};
  const every=/^every:([1-9]\d{0,5})m$/u.exec(input);
  if(every){
    const minutes=Number(every[1]);
    if(minutes<1||minutes>525_600)throw Error("Interval must be 1–525600 minutes");
    const anchor=timestamp(now+minutes*MINUTE);
    return {kind:"interval",minutes,anchor};
  }
  if(input.startsWith("daily:"))return {kind:"daily",minute:minuteOfDay(input.slice(6))};
  const weekly=/^weekly:([a-z,]+)@(.+)$/u.exec(input);
  if(weekly){
    const days=weekly[1]!.split(",").map(d=>DAYS.indexOf(d as typeof DAYS[number]));
    if(!days.length||days.some(d=>d<0)||new Set(days).size!==days.length)throw Error("Use unique weekdays sun,mon,tue,wed,thu,fri,sat");
    return {kind:"weekly",minute:minuteOfDay(weekly[2]!),days:days.sort((a,b)=>a-b)};
  }
  throw Error("Expected once:ISO-Z, every:Nm, daily:HH:MM or weekly:mon,wed@HH:MM");
}
function integer(n:unknown,min:number,max:number):n is number {
  return typeof n==="number"&&Number.isSafeInteger(n)&&n>=min&&n<=max;
}
function object(v:unknown):Record<string,unknown> {
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid stored schedule");
  return v as Record<string,unknown>;
}
function exact(o:Record<string,unknown>,keys:string[]):void {
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error("Unexpected stored schedule fields");
}
export function decodeSchedule(value:unknown):Schedule {
  const o=object(value);
  if(o.kind==="once"){exact(o,["kind","at"]);return {kind:"once",at:timestamp(o.at)};}
  if(o.kind==="interval"){
    exact(o,["kind","minutes","anchor"]);
    if(!integer(o.minutes,1,525_600))throw Error("Invalid interval");
    return {kind:o.kind,minutes:o.minutes,anchor:timestamp(o.anchor)};
  }
  if(o.kind==="daily"||o.kind==="weekly"){
    exact(o,o.kind==="daily"?["kind","minute"]:["kind","minute","days"]);
    if(!integer(o.minute,0,1439))throw Error("Invalid UTC minute");
    if(o.kind==="daily")return {kind:"daily",minute:o.minute};
    const days=o.days;
    if(!Array.isArray(days)||!days.length||days.length>7||days.some((x,i)=>!integer(x,0,6)||(i>0&&x<=days[i-1])))throw Error("Invalid weekdays");
    return {kind:"weekly",minute:o.minute,days:[...days]};
  }
  throw Error("Unknown schedule type");
}
function hhmm(m:number){return String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");}
export function describeSchedule(s:Schedule):string {
  switch(s.kind){
    case "once":return "once:"+utcIso(s.at);
    case "interval":return "every:"+s.minutes+"m (UTC anchor "+utcIso(s.anchor)+")";
    case "daily":return "daily:"+hhmm(s.minute)+" UTC";
    case "weekly":return "weekly:"+s.days.map(d=>DAYS[d]).join(",")+"@"+hhmm(s.minute)+" UTC";
  }
}
function dayStart(at:number){return Math.floor(at/DAY)*DAY;}
function weekday(at:number){return new Date(at).getUTCDay();}
function calendarMatch(s:Extract<Schedule,{kind:"weekly"|"daily"}>,at:number){
  return s.kind==="daily"||s.days.includes(weekday(at));
}
export function nextAt(s:Schedule,after:number):number|null {
  timestamp(after);
  if(s.kind==="once")return s.at>after?s.at:null;
  if(s.kind==="interval"){
    if(after<s.anchor)return s.anchor;
    const period=s.minutes*MINUTE;
    return optionalTime(s.anchor+(Math.floor((after-s.anchor)/period)+1)*period);
  }
  const first=dayStart(after)+s.minute*MINUTE;
  for(let i=0;i<=7;i++){
    const candidate=first+i*DAY;
    if(candidate>MAX_TIME)return null;
    if(candidate>after&&calendarMatch(s,candidate))return candidate;
  }
  throw Error("No calendar occurrence");
}
export function firstAt(s:Schedule,now:number):number {
  timestamp(now);
  // A past one-shot is immediately due. Recurring schedules start prospectively.
  if(s.kind==="once")return s.at;
  const next=nextAt(s,now);
  if(next===null)throw Error("No future occurrence within supported range");
  return next;
}
export function isOccurrence(s:Schedule,at:number):boolean {
  timestamp(at);
  switch(s.kind){
    case "once":return at===s.at;
    case "interval":return at>=s.anchor&&(at-s.anchor)%(s.minutes*MINUTE)===0;
    case "daily":
    case "weekly":return at-dayStart(at)===s.minute*MINUTE&&calendarMatch(s,at);
  }
}
function countWeekly(s:Extract<Schedule,{kind:"weekly"}>,first:number,last:number):number{
  const days=Math.floor((last-first)/DAY)+1;
  const weeks=Math.floor(days/7);
  let count=weeks*s.days.length;
  for(let i=0;i<days%7;i++)if(calendarMatch(s,first+i*DAY))count++;
  return count;
}
/** Coalesce a backlog to its latest due occurrence; never loop across months.
 * The missed count excludes the selected occurrence itself.
 */
export function occurrence(s:Schedule,cursor:number,now:number):Occurrence|null{
  timestamp(now);timestamp(cursor);
  if(!isOccurrence(s,cursor))throw Error("Stored cursor is not on schedule");
  if(cursor>now)return null;
  if(s.kind==="once")return {at:cursor,next:null,missed:0};
  if(s.kind==="interval"){
    const period=s.minutes*MINUTE,missed=Math.floor((now-cursor)/period),at=cursor+missed*period;
    return {at,next:nextAt(s,at),missed};
  }
  const base=dayStart(now)+s.minute*MINUTE;
  let latest=base;
  for(let i=0;i<=7;i++){
    const candidate=base-i*DAY;
    if(candidate<=now&&calendarMatch(s,candidate)){latest=candidate;break;}
  }
  if(latest<cursor)throw Error("Invalid calendar cursor");
  const missed=s.kind==="daily"?Math.floor((latest-cursor)/DAY):countWeekly(s,cursor,latest)-1;
  return {at:latest,next:nextAt(s,latest),missed};
}
