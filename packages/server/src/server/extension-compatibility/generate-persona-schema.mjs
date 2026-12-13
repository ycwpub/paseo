// Mechanical projection of Persona's MIT wire schemas; no protocol transformations.
// Standalone build-time generator, never loaded by the daemon.
/* eslint-disable paseo/no-sync-io */
import fs from "node:fs";
import path from "node:path";
const source = process.argv[2];
if (!source) throw new Error("Pass the reviewed Persona sdk/go/wire/schema directory");
const documents = {};
function load(name) {
  if (documents[name]) return;
  const schema = JSON.parse(fs.readFileSync(path.join(source, `${name}.schema.json`), "utf8"));
  documents[name] = schema;
  function refs(value) {
    if (!value || typeof value !== "object") return;
    if (value.$ref && !value.$ref.startsWith("#")) load(value.$ref.split(".schema.json")[0]);
    Object.values(value).forEach(refs);
  }
  refs(schema);
}
load("view");
load("manifest");
load("protocol");
load("offload");
load("cloud");
load("code_intelligence");
const identifier = (doc, def) => `Persona${doc[0].toUpperCase()}${doc.slice(1)}${def}`;
function refParts(doc, ref) {
  const [file, pointer] = ref.split("#");
  if (!pointer?.startsWith("/$defs/")) throw new Error(`Unsupported reference ${ref}`);
  return [file ? file.split(".schema.json")[0] : doc, pointer.slice(7)];
}
function type(doc, s) {
  if (s.$ref) return identifier(...refParts(doc, s.$ref));
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if ((s.oneOf || s.anyOf) && !s.properties && !s.type)
    return (s.oneOf ?? s.anyOf).map((v) => `(${type(doc, v)})`).join(" | ");
  if (Array.isArray(s.type)) return s.type.map((t) => type(doc, { ...s, type: t })).join(" | ");
  if (s.type === "array") return `Array<${type(doc, s.items ?? {})}>`;
  if (s.type === "object" || s.properties) {
    const fields = Object.entries(s.properties ?? {})
      .map(([k, v]) => `${JSON.stringify(k)}${s.required?.includes(k) ? "" : "?"}: ${type(doc, v)}`)
      .join("; ");
    const record =
      s.additionalProperties && typeof s.additionalProperties === "object"
        ? `Record<string, ${type(doc, s.additionalProperties)}>`
        : "Record<string, unknown>";
    return fields ? `{ ${fields} }${s.additionalProperties ? ` & ${record}` : ""}` : record;
  }
  return (
    { string: "string", integer: "number", number: "number", boolean: "boolean", null: "null" }[
      s.type
    ] ?? "unknown"
  );
}
const types = Object.entries(documents)
  .flatMap(([doc, s]) =>
    Object.entries(s.$defs).map(
      ([name, v]) => `export type ${identifier(doc, name)} = ${type(doc, v)};`,
    ),
  )
  .join("\n");
// One branch per JSON Schema construct keeps the projection auditable against source.
// eslint-disable-next-line complexity
function emit(doc, s) {
  if (s === false) return "z.never()";
  if (s === true) return "z.unknown()";
  if (s.$ref) {
    const { $ref, ...siblings } = s;
    const reference = `z.lazy(() => ${identifier(...refParts(doc, $ref))}Schema)`;
    const constraints = emit(doc, siblings);
    return constraints === "z.unknown()" ? reference : `${reference}.and(${constraints})`;
  }
  let expression;
  if (s.const !== undefined) expression = `z.literal(${JSON.stringify(s.const)})`;
  else if (s.enum)
    expression = `z.union([${s.enum.map((v) => `z.literal(${JSON.stringify(v)})`).join(",")}])`;
  else if (Array.isArray(s.type))
    expression = `z.union([${s.type.map((t) => emit(doc, { ...s, type: t })).join(",")}])`;
  else if (s.type === "string") {
    expression = "z.string()";
    for (const [key, method] of [
      ["minLength", "min"],
      ["maxLength", "max"],
    ])
      if (s[key] !== undefined) expression += `.${method}(${s[key]})`;
    if (s.pattern) expression += `.regex(new RegExp(${JSON.stringify(s.pattern)}))`;
  } else if (s.type === "number" || s.type === "integer") {
    expression = "z.number()" + (s.type === "integer" ? ".int()" : "");
    for (const [key, method] of [
      ["minimum", "min"],
      ["maximum", "max"],
      ["exclusiveMinimum", "gt"],
      ["exclusiveMaximum", "lt"],
      ["multipleOf", "multipleOf"],
    ])
      if (s[key] !== undefined) expression += `.${method}(${s[key]})`;
  } else if (s.type === "array") {
    expression = `z.array(${emit(doc, s.items ?? {})})`;
    if (s.minItems !== undefined) expression += `.min(${s.minItems})`;
    if (s.maxItems !== undefined) expression += `.max(${s.maxItems})`;
    if (s.uniqueItems)
      expression += ".refine(v => new Set(v.map(x => JSON.stringify(x))).size === v.length)";
  } else if (s.type === "object" || s.properties || s.required) {
    const fields = new Set([...Object.keys(s.properties ?? {}), ...(s.required ?? [])]);
    expression = `z.object({${[...fields].map((k) => `${JSON.stringify(k)}: ${emit(doc, s.properties?.[k] ?? {})}${s.required?.includes(k) ? "" : ".optional()"}`).join(",")}})`;
    if (s.additionalProperties === false) expression += ".strict()";
    else if (typeof s.additionalProperties === "object")
      expression += `.catchall(${emit(doc, s.additionalProperties)})`;
    else expression += ".passthrough()";
    if (s.required?.some((k) => !s.properties?.[k]))
      expression += `.refine(v => ${JSON.stringify(s.required)}.every(k=>Object.hasOwn(v,k)))`;
    if (s.minProperties !== undefined)
      expression += `.refine(v=>Object.keys(v).length>=${s.minProperties})`;
    if (s.maxProperties !== undefined)
      expression += `.refine(v=>Object.keys(v).length<=${s.maxProperties})`;
    if (s.propertyNames)
      expression += `.refine(v=>Object.keys(v).every(k=>${emit(doc, s.propertyNames)}.safeParse(k).success))`;
  } else
    expression =
      { boolean: "z.boolean()", null: "z.null()" }[s.type] ??
      (s.pattern
        ? `z.unknown().refine(v=>typeof v!=="string" || new RegExp(${JSON.stringify(s.pattern)}).test(v))`
        : "z.unknown()");
  if (s.oneOf || s.anyOf) {
    const choices = s.oneOf ?? s.anyOf;
    const union = `z.union([${choices.map((v) => emit(doc, v)).join(",")}])`;
    expression = expression === "z.unknown()" ? union : `${expression}.and(${union})`;
    if (s.oneOf)
      expression += `.refine(v=>[${choices.map((v) => emit(doc, v)).join(",")}].filter(s=>s.safeParse(v).success).length===1)`;
  }
  for (const child of s.allOf ?? []) expression += `.and(${emit(doc, child)})`;
  if (s.not) expression += `.refine(v=>!${emit(doc, s.not)}.safeParse(v).success)`;
  return expression;
}
const target = path.resolve(
  import.meta.dirname,
  "../../../../protocol/src/extension-compatibility.ts",
);
const marker = "// BEGIN GENERATED PERSONA WIRE";
const current = fs.readFileSync(target, "utf8").split(marker)[0];
const schemas = Object.entries(documents)
  .flatMap(([doc, s]) =>
    Object.entries(s.$defs).map(
      ([name, v]) =>
        `export const ${identifier(doc, name)}Schema: z.ZodType<${identifier(doc, name)}> = ${emit(doc, v)} as z.ZodType<${identifier(doc, name)}>;`,
    ),
  )
  .join("\n");
const generated =
  `${marker}\n// Persona sdk/go/wire/schema, MIT (nwverse 2026). Regenerate with generate-persona-schema.mjs.\n/* eslint-disable typescript/consistent-type-definitions, no-shadow, max-nested-callbacks, no-control-regex */\n${types}\n${schemas}\n` +
  [
    ["PersonaManifestSchema", "PersonaManifestManifest"],
    ["PersonaViewSchema", "PersonaViewView"],
    ["PersonaUIParamsSchema", "PersonaProtocolUIParams"],
    ["PersonaShortcutRunSchema", "PersonaProtocolShortcutRunParams"],
    ["PersonaShortcutResultSchema", "PersonaProtocolShortcutResult"],
  ]
    .map(([name, ref]) => `export const ${name} = ${ref}Schema;`)
    .join("\n") +
  "\n/* eslint-enable typescript/consistent-type-definitions, no-shadow, max-nested-callbacks, no-control-regex */\n";
fs.writeFileSync(target, current + generated);
