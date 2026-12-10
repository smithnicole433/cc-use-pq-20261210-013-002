import { createHash } from 'node:crypto';
import { classify, guide, neededAfter } from '../intake/decision.js';
import { events,seats,services } from '../intake/service.js';
import { plan,taken } from './booking.js';
import { entry,integer,requestId,requireWhen,text } from './rules.js';
import { selectable } from './queue.js';

export function initial() {
  return { minute:0,revision:0,next:1,calls:{},trail:[] };
}

export const digest = value => createHash('sha256').update(value).digest('hex');

export function authenticate(state,id,proof) {
  const call=entry(state.calls,id,'服务凭证');
  requireWhen(typeof proof === 'string' && digest(proof) === call.proof,'proof','服务凭证不匹配',403);
  return call;
}

function recordMessage(call,actor,minute,body) {
  call.messages.push({ serial:call.messages.length+1,actor,minute,body });
}
function route(call,minute,reason) {
  call.queued=minute;
  call.phase='queued';
  call.reason=reason;
}
function expect(call,phase) {
  requireWhen(call.phase === phase,'phase','这笔服务已经推进，请刷新',409,{ current:call.phase });
}

function start(state,raw) {
  entry(services,raw.category,'服务类别');
  requireWhen(['ordinary','urgent','dispute'].includes(raw.need),'need','请选择咨询情形');
  requestId(raw.proof);
  const serial=state.next++;
  const id='R'+String(serial).padStart(5,'0');
  const choice=classify(raw.category,raw.need);
  const call={ id,serial,proof:digest(raw.proof),category:raw.category,lane:choice.lane,rank:choice.rank,
    phase:'self',created:raw.minute,queued:null,claimed:null,closed:null,seat:null,reason:null,
    attempts:0, messages:[],result:null,appointment:null };
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'咨询说明'));
  if (choice.queue) route(call,raw.minute,choice.reason);
  else {
    call.attempts=1;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  state.calls[id]=call;
  return call;
}

function retry(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'补充说明'));
  if (neededAfter(call.attempts)) route(call,raw.minute,'自助两次未解决');
  else {
    call.attempts++;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  return call;
}

function request(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  route(call,raw.minute,'顾客选择人工');
  return call;
}

function closeSelf(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  call.phase='resolved';
  call.closed=raw.minute;
  call.result='自助问题已解决';
  return call;
}

function abandon(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  call.phase='left';
  call.closed=raw.minute;
  call.result='访客主动离队';
  return call;
}

function claim(state,raw) {
  const call=selectable(state,raw.seat);
  requireWhen(call.id === raw.id,'changed','队首已更新，请重新读取',409,{ next:call.id });
  call.phase='active';
  call.seat=raw.seat;
  call.claimed=raw.minute;
  return call;
}

function book(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  const planRows=plan(call.lane);
  requireWhen(planRows,'lane','此队列暂未开放回电时段',422);
  const at=integer(raw.slot,'回电时段',0,1440);
  const target=planRows.find(row => row.at === at);
  requireWhen(target,'slot','此时段不在回电计划内',404);
  requireWhen(at > raw.minute,'slot','回电时段需要晚于当前时点',422);
  requireWhen(taken(state,at) < target.capacity,'full','此时段回电名额已满',409,{ at });
  call.phase='booked';
  call.appointment={ at,booked:raw.minute,fulfilled:null };
  return call;
}

function attend(state,raw) {
  const who=entry(seats,raw.seat,'坐席');
  const call=entry(state.calls,raw.id,'接待项');
  expect(call,'booked');
  requireWhen(who.lanes.includes(call.lane),'lane','本坐席不接待此队列',403);
  const busy=Object.values(state.calls).some(row => row.seat === raw.seat && row.phase === 'active');
  requireWhen(!busy,'busy','当前接待尚未办结',409);
  requireWhen(raw.minute >= call.appointment.at,'early','未到回电时点',409,{ at:call.appointment.at });
  call.phase='active';
  call.seat=raw.seat;
  call.claimed=raw.minute;
  call.appointment.fulfilled=raw.minute;
  return call;
}

function requeue(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'booked');
  requireWhen(raw.minute > call.appointment.at,'early','预约尚未到期，暂不能回到队列',409,{ at:call.appointment.at });
  call.phase='queued';
  call.appointment=null;
  return call;
}

function byAgent(state,raw) {
  const call=entry(state.calls,raw.id,'接待项');
  expect(call,'active');
  requireWhen(call.seat === raw.seat,'seat','本服务由另一坐席接待',403);
  return call;
}
function reply(state,raw) {
  const call=byAgent(state,raw);
  recordMessage(call,'agent',raw.minute,text(raw.summary,'接待回复'));
  return call;
}
function resolve(state,raw) {
  const call=byAgent(state,raw);
  requireWhen(call.messages.some(row => row.actor === 'agent'),'reply','需要先记录一次人工答复',409);
  call.result=text(raw.summary,'处理结果');
  call.phase='resolved';
  call.closed=raw.minute;
  return call;
}

const work={ start,retry,request,closeSelf,abandon,book,attend,requeue,claim,reply,resolve };
export function execute(before,raw) {
  requireWhen(raw.revision === before.revision,'stale','办理状态有更新，请读取最新结果',409,{ revision:before.revision });
  integer(raw.minute,'现场分钟',before.minute,1440);
  const command=entry(work,raw.action,'办理入口');
  const state=structuredClone(before);
  const call=command(state,raw);
  state.minute=raw.minute;
  const seq=++state.revision;
  state.trail.push({ seq,id:call.id,minute:state.minute,action:raw.action,label:events[raw.action],
    lane:call.lane,phase:call.phase,seat:call.seat,queued:call.queued });
  return { state, receipt:{ revision:seq,id:call.id,phase:call.phase,minute:raw.minute } };
}
