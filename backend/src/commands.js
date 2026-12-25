// Checks commands from the web. Lets through only known tags, the right type and the allowed range.
import { STATE_TAGS, FAULT_MODE_MANUAL } from './tags.js';

const TAGS_BY_KEY = Object.fromEntries(STATE_TAGS.map((tag) => [tag.key, tag]));

/**
 * @param {unknown} message command from the web: { tag: 'speedSetpoint', value: 1500 }
 * @param {object} state current state of the controls (because FaultType works only in manual mode)
 * @returns {{ok: true, tag: object, value: boolean|number} | {ok: false, error: string}}
 */
export function validateCommand(message, state) {
  const tag = TAGS_BY_KEY[message?.tag];
  if (!tag) return { ok: false, error: 'Unknown command' };
  const value = message.value;

  if (tag.kind === 'boolean') {
    if (typeof value !== 'boolean') return { ok: false, error: 'The value must be true or false' };
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, error: 'The value must be a number' };
    if (tag.kind === 'int' && !Number.isInteger(value)) return { ok: false, error: 'The value must be an integer' };
    if (value < tag.min || value > tag.max) return { ok: false, error: `The value must be between ${tag.min} and ${tag.max}` };
  }

  if (tag.key === 'faultType' && state.faultMode !== FAULT_MODE_MANUAL) {
    return { ok: false, error: 'The fault type can be selected only in Manual mode' };
  }
  return { ok: true, tag, value };
}
