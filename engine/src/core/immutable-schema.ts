import type {ToolSchema} from "./types.js";

/** Only Vell's own schema trees may opt into the identity cache. A shallow
 * Object.freeze by a caller is insufficient: nested parameter edits would
 * otherwise make context accounting stale. No external schema is trusted by
 * object identity. The weak set retains no extra project/model data. */
const canonical = new WeakSet<ToolSchema>();

export function freezeCanonicalSchema<T extends ToolSchema>(schema:T):T {
  const seen=new WeakSet<object>();
  const freeze=(value:unknown):void=>{
    if(value===null||typeof value!=="object"||seen.has(value))return;
    seen.add(value);
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);
  };
  freeze(schema);canonical.add(schema);return schema;
}
export function canCacheSchema(schema:ToolSchema):boolean {
  return canonical.has(schema);
}
