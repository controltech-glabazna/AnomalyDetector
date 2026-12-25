// Kontrola povelů z webu. Pustí jen známé tagy, správný typ a povolený rozsah.
import { STATE_TAGS, FAULT_MODE_MANUAL } from './tags.js';

const TAGS_BY_KEY = Object.fromEntries(STATE_TAGS.map((tag) => [tag.key, tag]));

/**
 * @param {unknown} message povel z webu: { tag: 'speedSetpoint', value: 1500 }
 * @param {object} state aktuální stav ovládání (kvůli FaultType jen v režimu ručně)
 * @returns {{ok: true, tag: object, value: boolean|number} | {ok: false, error: string}}
 */
export function validateCommand(message, state) {
  const tag = TAGS_BY_KEY[message?.tag];
  if (!tag) return { ok: false, error: 'Neznámý povel' };
  const value = message.value;

  if (tag.kind === 'boolean') {
    if (typeof value !== 'boolean') return { ok: false, error: 'Hodnota musí být ano/ne' };
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, error: 'Hodnota musí být číslo' };
    if (tag.kind === 'int' && !Number.isInteger(value)) return { ok: false, error: 'Hodnota musí být celé číslo' };
    if (value < tag.min || value > tag.max) return { ok: false, error: `Hodnota musí být od ${tag.min} do ${tag.max}` };
  }

  if (tag.key === 'faultType' && state.faultMode !== FAULT_MODE_MANUAL) {
    return { ok: false, error: 'Typ poruchy jde zvolit jen v režimu Ručně' };
  }
  return { ok: true, tag, value };
}
