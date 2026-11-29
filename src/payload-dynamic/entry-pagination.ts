import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { Execute } from '@payloadcms/drizzle'
import {
  type CollectionSlug,
  executeAccess,
  hasDraftsEnabled,
  NotFound,
  type PayloadRequest,
  type Where,
} from 'payload'
import type { DefinitionField, FieldType } from './definitions'
import { type ID, referenceID, valueColumn } from './entry-values'
import type { StorageNames } from './storage'

type SQL = NonNullable<Parameters<Execute<unknown>>[0]['sql']>
type SQLTag = typeof import('@payloadcms/db-postgres').sql

type Scalar = { kind: 'text' | 'number' | 'date' | 'checkbox' | 'id'; value: SQL }
const scalarKinds: Partial<Record<FieldType, Scalar['kind']>> = {
  text: 'text',
  textarea: 'text',
  code: 'text',
  slug: 'text',
  email: 'text',
  select: 'text',
  radio: 'text',
  number: 'number',
  date: 'date',
  checkbox: 'checkbox',
}

export type EntryPaginationConfig = {
  definitionSlug: CollectionSlug
  storage: StorageNames
  scoped: boolean
  preserveValuePresence: boolean
}

export type PayloadDynamicEntryPage = {
  ids: ID[]
  totalDocs: number
}

export type PayloadDynamicEntryPageOptions = {
  req: PayloadRequest
  /** The configured Dynamic entries slug. Defaults to 'entries'. */
  collection?: CollectionSlug
  definitionID: ID
  /** Require this workspace to own the definition. */
  workspaceID?: ID
  draft?: boolean
  /** Text equals/in predicates on entry metadata or direct definition field keys. */
  where?: Where
  /** Field keys or entry metadata. Prefix a key with values. to disambiguate it. */
  sort?: string | readonly string[]
  limit: number
  offset?: number
  /** Enable only after authorizing the operation in trusted server code. */
  overrideAccess?: boolean
  /** Trusted server-only SQL to order by a host's ID. Receives the physical entry ID. */
  entryIDOrder?: (physicalID: SQL) => SQL
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function workspaceReadConstraint(result: unknown, workspaceID: ID) {
  if (!isRecord(result) || Object.keys(result).length !== 1) return undefined
  const scope = result['definition.workspace']
  if (!isRecord(scope) || Object.keys(scope).length !== 1 || !Array.isArray(scope.in)) {
    return undefined
  }
  return scope.in.some((id) => String(id) === String(workspaceID))
}

function textPredicates(
  sql: SQLTag,
  where: unknown,
  getField: (path: string) => Scalar | undefined,
  depth = 0,
): SQL | undefined {
  if (!isRecord(where) || depth > 16) return undefined
  const clauses: SQL[] = []
  for (const [path, condition] of Object.entries(where)) {
    if ((path === 'and' || path === 'or') && Array.isArray(condition) && condition.length) {
      const children: SQL[] = []
      for (const child of condition) {
        const clause = textPredicates(sql, child, getField, depth + 1)
        if (!clause) return undefined
        children.push(clause)
      }
      clauses.push(sql`(${sql.join(children, path === 'and' ? sql` AND ` : sql` OR `)})`)
      continue
    }

    const field = getField(path)
    if (field?.kind !== 'text' || !isRecord(condition) || !Object.keys(condition).length) {
      return undefined
    }
    const { value } = field
    for (const [operator, input] of Object.entries(condition)) {
      const operands = operator === 'equals' ? [input] : operator === 'in' ? input : undefined
      if (!Array.isArray(operands)) return undefined
      const strings: string[] = []
      for (const operand of operands) {
        if (operand === null) continue
        if (typeof operand !== 'string' || /[\0\p{Surrogate}]/u.test(operand)) return undefined
        strings.push(operand)
      }
      const matches = strings.length
        ? sql`${value} COLLATE "C" = ANY(${sql.param(strings)}::text[])`
        : sql`false`
      clauses.push(operands.includes(null) ? sql`(${value} IS NULL OR ${matches})` : matches)
    }
  }
  return clauses.length ? sql`(${sql.join(clauses, sql` AND `)})` : sql`true`
}

/**
 * Read a PostgreSQL ID page without hydrating entries. Returns undefined for
 * unsupported queries or entry read policies that require a native Payload find.
 */
export async function readPayloadDynamicEntryPage({
  req,
  collection = 'entries',
  definitionID,
  workspaceID,
  draft = false,
  where = {},
  sort = 'id',
  limit,
  offset = 0,
  overrideAccess = false,
  entryIDOrder,
}: PayloadDynamicEntryPageOptions): Promise<PayloadDynamicEntryPage | undefined> {
  const { payload } = req
  const collectionConfig = payload.collections[collection]?.config
  const options: EntryPaginationConfig | undefined = collectionConfig?.custom?.payloadDynamicEntry
  if (!options || payload.db.name !== 'postgres' || collectionConfig.trash) return undefined
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(
      'Dynamic entry pagination requires a positive limit and a nonnegative offset.',
    )
  }

  const access = overrideAccess
    ? true
    : await executeAccess({ req, slug: collection }, collectionConfig.access.read)
  const { definitionSlug, scoped, preserveValuePresence, storage } = options
  const definition = await payload.findByID({
    collection: definitionSlug,
    id: definitionID,
    req,
    depth: 0,
    overrideAccess,
    disableErrors: true,
    select: {
      id: true,
      fields: { key: true, fieldType: true, hasMany: true },
      ...(scoped && { workspace: true }),
    },
  })
  const owner =
    definition && 'workspace' in definition ? referenceID(definition.workspace) : undefined
  if (
    !definition ||
    (scoped && owner === undefined) ||
    (workspaceID !== undefined && String(owner) !== String(workspaceID))
  ) {
    throw new NotFound(req.t)
  }
  if (access !== true) {
    const allowed = owner === undefined ? undefined : workspaceReadConstraint(access, owner)
    if (allowed === false) throw new NotFound(req.t)
    if (allowed === undefined) return undefined
  }

  const adapter = payload.db as unknown as PostgresAdapter
  const transactionID = await req.transactionID
  const db =
    transactionID == null
      ? (adapter.primaryDrizzle ?? adapter.drizzle)
      : adapter.sessions[String(transactionID)]?.db
  if (!db) throw new Error('No database connection for Dynamic entry pagination.')

  const { sql } = await import('@payloadcms/db-postgres')
  const draftsEnabled = hasDraftsEnabled(collectionConfig)
  const latest = draft && draftsEnabled
  const headTable = latest
    ? `_${storage.entries}${adapter.versionsSuffix ?? '_v'}`
    : storage.entries
  const valueTable = `${headTable}_${latest ? 'version_' : ''}values`
  const column = (name: string) => sql`head.${sql.identifier(latest ? `version_${name}` : name)}`
  const id = latest ? sql`head.parent_id` : sql`head.id`
  const metadata = new Map<string, Scalar>([
    ['id', { kind: 'id', value: id }],
    ['title', { kind: 'text', value: column('title') }],
    ['createdAt', { kind: 'date', value: column('created_at') }],
    ['updatedAt', { kind: 'date', value: column('updated_at') }],
  ])
  if (adapter.rawTables[headTable].columns[latest ? 'version__status' : '_status']) {
    metadata.set('_status', { kind: 'text', value: sql`${column('_status')}::text` })
  }

  const fields = new Map<string, Scalar>()
  if ('fields' in definition && Array.isArray(definition.fields)) {
    for (const field of definition.fields as DefinitionField[]) {
      const kind = scalarKinds[field.fieldType]
      if (field.hasMany || !kind) continue
      const storageColumn = adapter.rawTables[valueTable].columns[valueColumn(field)].name
      const value = sql`field.${sql.identifier(storageColumn)}`
      const scalar = kind === 'number' ? sql`${value}::double precision` : value
      const stored = preserveValuePresence
        ? sql`CASE WHEN field.value_presence IN ('null', 'absent') THEN NULL ELSE ${scalar} END`
        : scalar
      fields.set(field.key, {
        kind,
        value: sql`(
          SELECT ${stored} FROM ${adapter.tables[valueTable]} AS field
          WHERE field._parent_id = head.id AND field.field_key = ${field.key}
        )`,
      })
    }
  }

  const getField = (path: string) =>
    path.startsWith('values.')
      ? fields.get(path.slice(7))
      : (metadata.get(path) ?? fields.get(path))
  const predicates = textPredicates(sql, where, getField)
  if (!predicates) return undefined
  const criteria = typeof sort === 'string' ? [sort] : sort
  if (!Array.isArray(criteria)) return undefined
  const order: SQL[] = []
  for (const criterion of criteria) {
    if (typeof criterion !== 'string') return undefined
    const descending = criterion.startsWith('-')
    const field = getField(descending ? criterion.slice(1) : criterion)
    if (!field) return undefined
    const value = field.kind === 'id' && entryIDOrder ? entryIDOrder(id) : field.value
    order.push(sql`${value} ${descending ? sql`DESC` : sql`ASC`}`)
  }
  if (entryIDOrder && !criteria.some((criterion) => criterion === 'id' || criterion === '-id')) {
    order.push(entryIDOrder(id))
  }
  order.push(id)

  const scope = sql`
    FROM ${adapter.tables[headTable]} AS head
    JOIN ${adapter.tables[storage.definitions]} AS definition
      ON definition.id = ${column('definition_id')}
    WHERE definition.id = ${definition.id}
      ${owner !== undefined ? sql`AND definition.workspace_id = ${owner}` : sql``}
      ${latest ? sql`AND head.latest = true AND head.parent_id IS NOT NULL` : sql``}
  `
  const matching = sql`${scope} AND ${predicates}`
  // Native Payload hydration can return both versions when latest markers tie.
  // Check the scoped versions before applying any caller predicates.
  const ambiguous = latest
    ? sql`EXISTS(SELECT 1 ${scope} GROUP BY ${id} HAVING count(*) > 1)`
    : sql`false`
  // Count independently so a page beyond the results still returns its total.
  const { rows } = await db.execute<{ ids: ID[]; total: string; ambiguous: boolean }>(sql`
    SELECT ARRAY(
      SELECT ${id} ${matching} ORDER BY ${sql.join(order, sql`, `)} LIMIT ${limit} OFFSET ${offset}
    ) AS ids, count(*)::text AS total, ${ambiguous} AS ambiguous
    ${matching}
  `)
  const page = rows[0]
  const totalDocs = Number(page?.total)
  if (!page || !Number.isSafeInteger(totalDocs)) {
    throw new Error('Invalid Dynamic entry pagination result.')
  }
  if (page.ambiguous) throw new Error('Multiple latest Dynamic entry versions share a parent.')
  return { ids: page.ids, totalDocs }
}
