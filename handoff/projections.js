import { lanes, phases, services } from '../intake/service.js';
import { guide } from '../intake/decision.js';
import { authenticate } from './actions.js';
import { plan,taken } from './booking.js';
import { ordered,placement,taskLane } from './queue.js';
import { entry,integer,requireWhen } from './rules.js';

function title(call) {
  return services[call.category].name;
}

export function customer(state,id,proof) {
  const call=authenticate(state,id,proof);
  return {
    revision:state.revision,minute:state.minute,id,
    category:title(call),status:phases[call.phase],phase:call.phase,lane:lanes[call.lane],
    reason:call.reason, position:placement(state,call), created:call.created, queued:call.queued,
    claimed:call.claimed,closed:call.closed,result:call.result,attempts:call.attempts,
    booking:Boolean(plan(call.lane)),
    appointment:call.appointment && { ...call.appointment,
      expired:call.phase === 'booked' && state.minute > call.appointment.at },
    article:call.phase === 'self' ? guide(call.category).article : null,
    latest:call.messages.at(-1),
  };
}

export function slots(state,id,proof) {
  const call=authenticate(state,id,proof);
  requireWhen(call.phase === 'queued','phase','这笔服务已经推进，请刷新',409,{ current:call.phase });
  const planRows=plan(call.lane);
  requireWhen(planRows,'lane','此队列暂未开放回电时段',422);
  return {
    revision:state.revision,minute:state.minute,id,lane:lanes[call.lane],
    slots:planRows.filter(row => row.at > state.minute).map(row => ({
      at:row.at,capacity:row.capacity,taken:taken(state,row.at),left:row.capacity-taken(state,row.at),
    })),
  };
}

export function desk(state,seat) {
  const { active,waiting,who }=taskLane(state,seat);
  const appointments=Object.values(state.calls)
    .filter(row => row.phase === 'booked' && who.lanes.includes(row.lane))
    .sort((a,b) => a.appointment.at-b.appointment.at || a.serial-b.serial)
    .map(row => ({ id:row.id,category:title(row),at:row.appointment.at,booked:row.appointment.booked,
      due:state.minute >= row.appointment.at }));
  return {
    revision:state.revision,minute:state.minute,seat,name:who.name,next:waiting[0]?.id ?? null,
    active:active && {
      id:active.id, category:title(active),reason:active.reason,claimed:active.claimed,
      waited:active.claimed-active.queued,messages:active.messages,
    },
    appointments,
    waiting:waiting.map(call => ({
      id:call.id,category:title(call),queued:call.queued,priority:call.rank === 0,waited:state.minute-call.queued,
    })),
  };
}

function stats(calls,now) {
  const queued=calls.filter(row => row.queued !== null);
  const attended=queued.filter(row => row.claimed !== null);
  const waits=attended.map(row => row.claimed-row.queued).sort((a,b) => a-b);
  return {
    total:calls.length,everQueued:queued.length,waiting:calls.filter(row => row.phase === 'queued').length,
    booked:calls.filter(row => row.phase === 'booked').length,
    inService:calls.filter(row => row.phase === 'active').length,
    resolved:calls.filter(row => row.phase === 'resolved').length,
    selfClosed:calls.filter(row => row.phase === 'resolved' && row.queued === null).length,
    left:calls.filter(row => row.phase === 'left').length,attended:attended.length,
    p90:waits.length ? waits[Math.ceil(waits.length*.9)-1] : null,
    longestOpen:queued.reduce((max,row) => row.phase === 'queued' ? Math.max(max,now-row.queued) : max,0),
  };
}
export function supervision(state) {
  const calls=Object.values(state.calls);
  const summary=stats(calls,state.minute);
  const boards=Object.entries(lanes).map(([id,name]) => ({
    id,name,...stats(calls.filter(row => row.lane === id),state.minute),
    queued:ordered(state,id).map(row => row.id),
  }));
  return { revision:state.revision,minute:state.minute,summary,boards };
}

export function archive(state,id) {
  const call=entry(state.calls,id,'服务');
  const { proof,messages,...document }=call;
  const trail=state.trail.filter(row => row.id === id);
  return { ...document, title:title(call), status:phases[call.phase],
    firstWait:call.claimed === null ? null : call.claimed-call.queued,
    closeWait:call.closed === null || call.queued === null ? null : call.closed-call.queued,
    trail, revision:state.revision };
}

export function pageFrom(state,params) {
  const version=integer(params.version ?? state.revision,'证据版本',0,state.revision);
  const after=integer(params.after ?? 0,'证据起点',0,version);
  const size=integer(params.size ?? 16,'页长',1,60);
  if (params.id) entry(state.calls,params.id,'服务');
  const select=state.trail.filter(row => row.seq > after && row.seq <= version
    && (!params.id || row.id === params.id));
  const items=select.slice(0,size);
  return { items,version,id:params.id ?? null,next:select.length > size ? items.at(-1).seq : null };
}
