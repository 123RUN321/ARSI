import {
  OperationRejectedError,
  type JsonObject,
  type JsonSchema,
} from '../../contracts/index.js';
import type { ReflectionParameterBounds } from '../../contracts/runtime-evolution.js';
import { visitConfigValues } from '../../shared/config-fields.js';
import { errorText } from '../../shared/errors.js';
import { canonical, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { safeId } from '../storage/index.js';
import { assignPointer } from './resources.js';

export function parameterPath(binding: string): string {
  return 'parameters/' + safeId(binding) + '.json';
}

export function revisionParameterPaths(
  record: JsonObject,
  bindings?: ReadonlySet<string>,
): string[] {
  return Object.entries(object(record.targetRules ?? {}))
    .filter(
      ([binding, target]) =>
        (!bindings || bindings.has(binding)) &&
        object(target).parameters !== undefined,
    )
    .map(([binding]) => parameterPath(binding));
}

export interface SelectedParameters {
  configSchema: JsonSchema;
  fields: JsonObject;
  values: JsonObject;
}

/** The plugin declares the type, while the Reflection configuration may narrow its range. */
export function selectParameters(
  schema: JsonSchema,
  config: JsonObject,
  bounds: ReflectionParameterBounds,
): SelectedParameters {
  const fields: JsonObject = {},
    values: JsonObject = {};
  visitConfigValues(schema, config, (pointer, value, shape) => {
    const range = bounds[pointer];
    if (
      !range ||
      shape['x-rsi-tunable'] !== true ||
      (shape.type !== 'number' && shape.type !== 'integer')
    )
      return;
    const { minimum, maximum } = range;
    if (
      !Number.isFinite(minimum) ||
      !Number.isFinite(maximum) ||
      minimum > maximum ||
      (typeof shape.minimum === 'number' && minimum < shape.minimum) ||
      (typeof shape.maximum === 'number' && maximum > shape.maximum)
    )
      throw new Error(
        'Reflection parameter bounds must be ordered and within the plugin Schema: ' +
          pointer,
      );
    const field = { type: shape.type, minimum, maximum };
    validate(field, value, 'Current parameter ' + pointer);
    fields[pointer] = field;
    values[pointer] = value;
  });
  for (const pointer of Object.keys(bounds))
    if (!Object.hasOwn(fields, pointer))
      throw new Error(
        'Expected a configured numeric x-rsi-tunable field: ' + pointer,
      );
  return { configSchema: schema, fields, values };
}

/** Apply edits to the caller's draft. A rejected draft must be discarded. */
export function applyParameterEdits(
  content: string,
  selected: SelectedParameters,
  config: JsonObject,
): boolean {
  try {
    const values = object(JSON.parse(content), 'parameter values');
    validate(
      {
        type: 'object',
        required: Object.keys(selected.fields),
        additionalProperties: false,
        properties: selected.fields,
      },
      values,
      'Reflection parameters',
    );
    if (canonical(values) === canonical(selected.values)) return false;
    for (const [pointer, value] of Object.entries(values))
      assignPointer(config, pointer, value);
    validate(selected.configSchema, config, 'Revised binding config');
    return true;
  } catch (cause) {
    throw new OperationRejectedError(
      'Invalid Reflection parameter edit: ' + errorText(cause),
      { cause },
    );
  }
}
