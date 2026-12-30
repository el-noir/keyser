// A small JSON Schema checker: only the words the files in schemas/ use. A word it does not know is an error,
// so a schema cannot grow a rule that no test applies.
type Schema = Record<string, unknown>;

const KNOWN = new Set(["$schema", "$id", "title", "description", "examples", "type", "enum", "pattern", "minLength", "properties", "additionalProperties", "propertyNames", "required", "items", "oneOf", "not"]);

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Every way `value` breaks `schema`, as "path: reason". Empty means it fits. */
export function problems(schema: Schema, value: unknown, path = "$"): string[] {
  const out: string[] = [];
  for (const word of Object.keys(schema)) if (!KNOWN.has(word)) out.push(`${path}: the checker does not know the schema word "${word}"`);
  if (typeof schema.type === "string" && typeOf(value) !== schema.type) return [...out, `${path}: must be ${schema.type}, is ${typeOf(value)}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) out.push(`${path}: must be one of ${schema.enum.join(", ")}`);
  if (typeof value === "string") {
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) out.push(`${path}: does not match ${schema.pattern}`);
    if (typeof schema.minLength === "number" && value.length < schema.minLength) out.push(`${path}: is too short`);
  }
  if (Array.isArray(value) && schema.items) value.forEach((item, i) => out.push(...problems(schema.items as Schema, item, `${path}[${i}]`)));
  if (typeOf(value) === "object") {
    const object = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const name of (schema.required ?? []) as string[]) if (!(name in object)) out.push(`${path}: "${name}" is missing`);
    for (const [name, item] of Object.entries(object)) {
      const names = schema.propertyNames as Schema | undefined;
      if (names && problems(names, name).length) out.push(`${path}: "${name}" is not an allowed name`);
      if (props[name]) out.push(...problems(props[name], item, `${path}.${name}`));
      else if (schema.additionalProperties === false) out.push(`${path}: unknown key "${name}"`);
      else if (typeof schema.additionalProperties === "object") out.push(...problems(schema.additionalProperties as Schema, item, `${path}.${name}`));
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const fits = (schema.oneOf as Schema[]).filter((s) => problems(s, value, path).length === 0).length;
    if (fits !== 1) out.push(`${path}: must fit exactly one of ${schema.oneOf.length} shapes, fits ${fits}`);
  }
  if (schema.not && problems(schema.not as Schema, value, path).length === 0) out.push(`${path}: has a shape that is not allowed`);
  return out;
}
