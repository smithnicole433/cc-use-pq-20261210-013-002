import { callback } from '../intake/service.js';

export function plan(lane) {
  return callback[lane] ?? null;
}

export function taken(state,at) {
  return Object.values(state.calls).filter(row => row.appointment?.at === at).length;
}
