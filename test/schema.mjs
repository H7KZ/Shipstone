// The few JSON Schema keywords the extracted specs use. Unknown fields count as violations.
import { readFileSync } from 'node:fs'

export const spec = (name) => JSON.parse(readFileSync(new URL(`./specs/${name}.json`, import.meta.url), 'utf8'))

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)

export function violations(schema, value, at = '$') {
    const out = []
    const types = [schema.type ?? []].flat()
    const type = typeOf(value)
    if (types.length && !types.includes(type) && !(type === 'integer' && types.includes('number'))) return [`${at}: ${type}, expected ${types}`]
    if (schema.enum && !schema.enum.includes(value)) out.push(`${at}: "${value}" is not one of ${schema.enum}`)
    if (type === 'string') {
        if (schema.minLength > value.length) out.push(`${at}: too short`)
        if (schema.maxLength < value.length) out.push(`${at}: too long`)
        if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${at}: does not match ${schema.pattern}`)
    }
    if (type === 'array') {
        if (schema.minItems > value.length) out.push(`${at}: too few items`)
        if (schema.maxItems < value.length) out.push(`${at}: too many items`)
        if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) out.push(`${at}: repeated items`)
        value.forEach((v, i) => out.push(...violations(schema.items ?? {}, v, `${at}[${i}]`)))
    }
    if (type === 'object') {
        for (const key of schema.required ?? []) if (!(key in value)) out.push(`${at}: ${key} is missing`)
        for (const [key, v] of Object.entries(value)) {
            const child = schema.properties?.[key] ?? schema.additionalProperties
            if (child) out.push(...violations(child, v, `${at}.${key}`))
            else if (schema.properties) out.push(`${at}: unknown field ${key}`)
        }
    }
    return out
}
