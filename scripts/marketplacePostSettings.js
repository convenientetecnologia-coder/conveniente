'use strict';

const DEFAULTS = Object.freeze({
  pruneZeroClicks: Object.freeze({ enabled: true, chancePercent: 65, minItems: 2, maxItems: 6 }),
  renewEngaged: Object.freeze({ enabled: true, chancePercent: 65, minItems: 1, maxItems: 4 })
});

function settings(kind, value) {
  const defaults = DEFAULTS[kind];
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const chance = Number(input.chancePercent);
  const min = Number(input.minItems), max = Number(input.maxItems);
  const minItems = Number.isSafeInteger(min) && min >= 1 ? min : defaults.minItems;
  const maxItems = Number.isSafeInteger(max) && max >= 1 ? max : defaults.maxItems;
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : defaults.enabled,
    chancePercent: input.chancePercent != null && Number.isFinite(chance) && chance >= 0 && chance <= 100 ? chance : defaults.chancePercent,
    minItems: Math.min(minItems, maxItems), maxItems: Math.max(minItems, maxItems)
  };
}

function validationErrors(kind, value, existing = {}) {
  const prefix = `robe.${kind}`;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${prefix}_invalido`];
  const errors = [];
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') errors.push(`${prefix}.enabled_invalido`);
  if (value.chancePercent !== undefined && (typeof value.chancePercent !== 'number' ||
      !Number.isFinite(value.chancePercent) || value.chancePercent < 0 || value.chancePercent > 100)) {
    errors.push(`${prefix}.chancePercent_invalido`);
  }
  for (const field of ['minItems', 'maxItems']) {
    if (value[field] !== undefined && (!Number.isSafeInteger(value[field]) || value[field] < 1)) errors.push(`${prefix}.${field}_invalido`);
  }
  const merged = { ...DEFAULTS[kind], ...existing, ...value };
  if (merged.minItems > merged.maxItems) errors.push(`${prefix}.intervalo_invalido`);
  return errors;
}

module.exports = { DEFAULTS, settings, validationErrors };
