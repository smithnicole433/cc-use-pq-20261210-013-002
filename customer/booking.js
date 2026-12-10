import { button,make,minute,stateText,table } from './ui.js';
import { qs,read } from './http-client.js';

export async function openSlots(target,{ id,proof,send,signal }) {
  const { view }=await read('booking?'+qs({ id }),{ signal,headers:{ 'X-Service-Proof':proof } });
  if (signal.aborted || !target.isConnected) return;
  const rows=view.slots.map(slot => {
    const pick=button('约此时段');
    pick.disabled=slot.left < 1;
    pick.addEventListener('click',() => {
      pick.disabled=true;
      send({ action:'book',id,revision:view.revision,minute:view.minute,slot:slot.at });
    });
    return [minute(slot.at),slot.capacity+' 个',slot.left > 0 ? '余 '+slot.left : '已满',pick];
  });
  target.replaceChildren(make('h3',{},'回电时段 · '+view.lane),
    rows.length ? table('可约回电时段',['回电时点','名额','剩余','约定'],rows)
      : stateText('当前没有可约的回电时段。'));
}
