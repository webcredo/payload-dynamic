'use client'

import {
  ArrayField,
  Button,
  CodeField,
  FieldDescription,
  FieldLabel,
  GroupField,
  RadioGroupField,
  RenderFields,
  SelectInput,
  ShimmerEffect,
  Tabs,
  TextareaField,
  TextField,
  useConfig,
  useEditDepth,
  useField,
  useFieldPath,
  useForm,
  useFormFields,
  useRowLabel,
} from '@payloadcms/ui'
import type {
  ArrayFieldClientProps,
  ClientField,
  FieldDescriptionClientProps,
  RichTextFieldLabelClientProps,
  TextareaFieldClientProps,
  TextFieldClientProps,
} from 'payload'
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { CollectionBreadcrumb } from './CollectionBreadcrumb'
import type { DefinitionField } from './definitions'
import {
  defaultValue,
  hasStoredValue,
  reconcileSiblingRowKeys,
  referenceID,
  valueColumn,
} from './entry-values'
import {
  decodePayloadDynamicDefinitionFields,
  decodePayloadDynamicEntryValues,
  defaultNestingDepth,
  nestingAliases,
  storageValueColumn,
} from './nesting-layout'

type Definition = { fields: DefinitionField[]; title: string }
type LoadResult = ({ id: string } & Definition) | { id: string; error: true }
type StoredValueRow = {
  fieldKey: string
  fieldLabel: string
  fieldType: DefinitionField['fieldType']
  fieldMany?: boolean
}

const EntryFieldDefinition = createContext<
  { field: DefinitionField; inTab: boolean; readOnly?: boolean } | undefined
>(undefined)
const NestedDefinition = createContext<
  | {
      field: DefinitionField
      fieldPath: string
      preserveValuePresence: boolean
      maxNestingDepth: number
    }
  | undefined
>(undefined)

export function useValueDefinition(fallbackPath: string) {
  const path = useFieldPath() ?? fallbackPath
  const context = useContext(EntryFieldDefinition)
  return { definition: context?.field, inTab: context?.inTab, path, readOnly: context?.readOnly }
}

function displayValueField<T extends ClientField>(field: T, definition: DefinitionField): T {
  return {
    ...field,
    label: definition.label,
    required: Boolean(definition.required),
    admin: { ...field.admin, description: definition.description ?? undefined },
  }
}

function addMissingValues({
  addFieldRow,
  fields,
  existing,
  path,
  prefix,
  preserveValuePresence,
  schemaPath,
}: {
  addFieldRow: ReturnType<typeof useForm>['addFieldRow']
  fields: DefinitionField[]
  existing: { fieldKey: string }[]
  path: string
  prefix?: string
  preserveValuePresence: boolean
  schemaPath: string
}) {
  const keys = new Set(existing.map(({ fieldKey }) => fieldKey))
  const missing = fields.filter(({ key }) => !keys.has(key))
  for (const [index, field] of missing.entries()) {
    const initial = defaultValue(field)
    addFieldRow({
      path,
      schemaPath,
      rowIndex: existing.length + index,
      subFieldState: {
        fieldKey: { value: field.key, valid: true },
        fieldLabel: { value: field.label, valid: true },
        fieldType: { value: field.fieldType, valid: true },
        fieldMany: { value: Boolean(field.hasMany), valid: true },
        ...(prefix ? { fieldPath: { value: `${prefix}.${field.key}`, valid: true } } : {}),
        ...(preserveValuePresence && initial == null
          ? { valuePresence: { value: 'absent', valid: true } }
          : {}),
        ...(initial == null ? {} : { [valueColumn(field)]: { value: initial, valid: true } }),
      },
    })
  }
}

export function ValueRowLabel() {
  const { data } = useRowLabel<{ fieldLabel?: string }>()
  return data?.fieldLabel || 'Field value'
}

export function RichTextValueLabel(props: RichTextFieldLabelClientProps) {
  const { definition, path } = useValueDefinition(props.path ?? '')
  const labelID = useId()
  if (!definition) return null
  return (
    <span
      id={labelID}
      ref={(label) => {
        // Lexical builds the outer editor's accessible name before the definition loads.
        const editor = label?.closest('[role="group"][data-field-path]')
        if (!editor) return
        editor.setAttribute('aria-labelledby', labelID)
        return () => {
          if (editor.getAttribute('aria-labelledby') === labelID) {
            editor.removeAttribute('aria-labelledby')
          }
        }
      }}
    >
      <FieldLabel
        as="span"
        label={definition.label}
        path={path}
        required={Boolean(definition.required)}
      />
    </span>
  )
}

export function RichTextValueDescription(props: FieldDescriptionClientProps) {
  const { definition, path } = useValueDefinition(props.path)
  return <FieldDescription description={definition?.description ?? undefined} path={path} />
}

export function ChoiceField(props: TextFieldClientProps) {
  const { field } = props
  const { definition, path, readOnly: readOnlyFromEntry } = useValueDefinition(props.path)
  const readOnly = props.readOnly || readOnlyFromEntry
  const { disabled, setValue, showError, value } = useField<string | null>({
    potentiallyStalePath: path,
  })
  if (definition?.fieldType !== 'select' && definition?.fieldType !== 'radio') return null

  const options = definition.options ?? []
  const visibleOptions =
    value && !options.some((option) => option.value === value)
      ? [...options, { label: value, value }]
      : options
  if (definition.fieldType === 'radio') {
    return (
      <div>
        <RadioGroupField
          field={{
            ...field,
            admin: { description: definition.description ?? undefined },
            label: definition.label,
            options: visibleOptions,
            required: Boolean(definition.required),
            type: 'radio',
          }}
          path={path}
          readOnly={readOnly || disabled}
        />
        {!definition.required && value && !readOnly && !disabled && (
          <Button buttonStyle="ghost" onClick={() => setValue(null)}>
            Clear selection
          </Button>
        )}
      </div>
    )
  }
  return (
    <SelectInput
      description={definition?.description ?? undefined}
      isClearable={!definition?.required}
      label={definition.label}
      name={field.name}
      onChange={(option) => setValue(option && !Array.isArray(option) ? option.value : null)}
      options={visibleOptions}
      path={path}
      readOnly={readOnly || disabled}
      required={Boolean(definition?.required)}
      showError={showError}
      value={value ?? undefined}
    />
  )
}

export function CodeValueField(props: TextareaFieldClientProps) {
  const { definition, path, readOnly: readOnlyFromEntry } = useValueDefinition(props.path)
  if (!definition) return null
  const readOnly = props.readOnly || readOnlyFromEntry
  const field = {
    ...props.field,
    label: definition.label,
    required: Boolean(definition.required),
    admin: { ...props.field.admin, description: definition.description ?? undefined },
  }
  if (definition.fieldType !== 'code') {
    return <TextareaField {...props} field={field} path={path} readOnly={readOnly} />
  }

  return (
    <CodeField
      field={{ ...field, type: 'code' }}
      path={path}
      permissions={props.permissions}
      readOnly={readOnly}
    />
  )
}

export function TextValueField(props: TextFieldClientProps) {
  const { definition, path, readOnly } = useValueDefinition(props.path)
  if (!definition) return null
  return (
    <TextField
      {...props}
      path={path}
      readOnly={props.readOnly || readOnly}
      field={{
        ...props.field,
        label: definition.label,
        required: Boolean(definition.required),
        admin: {
          ...props.field.admin,
          description:
            definition.description ??
            (definition.fieldType === 'slug' ? 'Formatted as a slug on save.' : undefined),
        },
      }}
    />
  )
}

export function BlockTypeField(props: TextFieldClientProps) {
  const { field, readOnly } = props
  const path = useFieldPath() ?? props.path
  const nested = useContext(NestedDefinition)
  const { disabled, setValue, showError, value } = useField<string>({ potentiallyStalePath: path })
  if (nested?.field.fieldType !== 'blocks' || value) return null

  return (
    <SelectInput
      label="Block type"
      name={field.name}
      onChange={(option) => {
        if (option && !Array.isArray(option)) setValue(option.value)
      }}
      options={(nested.field.fields ?? []).map(({ key, label }) => ({ label, value: key }))}
      path={path}
      readOnly={readOnly || disabled}
      required
      showError={showError}
      value={value}
    />
  )
}

export function NestedEntryRowLabel() {
  const nested = useContext(NestedDefinition)
  const { data, rowNumber } = useRowLabel<{ blockKey?: string }>()
  const block = nested?.field.fields?.find(({ key }) => key === data?.blockKey)
  const number = String((rowNumber ?? 0) + 1).padStart(2, '0')
  return block?.label || `${nested?.field.fieldType === 'blocks' ? 'Block' : 'Row'} ${number}`
}

export function NestedValueField({
  maxNestingDepth = defaultNestingDepth,
  preserveValuePresence = false,
  stableRowKeys = false,
  ...props
}: ArrayFieldClientProps & {
  preserveValuePresence?: boolean
  stableRowKeys?: boolean
  maxNestingDepth?: number
}) {
  const { definition, inTab, path, readOnly: readOnlyFromEntry } = useValueDefinition(props.path)
  const rowPath = path.slice(0, path.lastIndexOf('.'))
  const storedFieldPath = useFormFields(([state]) => state[`${rowPath}.fieldPath`]?.value)
  const { addFieldRow, dispatchFields, getDataByPath, removeFieldRow } = useForm()
  const { disabled, rows } = useField({ hasRows: true, potentiallyStalePath: path })
  const type = definition?.fieldType
  const isFixed = type === 'group' || type === 'tabs'
  const { schemaPath = path } = props
  const readOnly = props.readOnly || readOnlyFromEntry
  const firstRow = rows?.[0]
  const canEditFixed = preserveValuePresence && !readOnly && !disabled
  const rowKeyOwners = useRef(new Map<string, string>())
  const siblingKeys = useFormFields(([state]) =>
    stableRowKeys
      ? JSON.stringify(
          (state[path]?.rows ?? []).map((_, index) => {
            const value = state[`${path}.${index}.rowKey`]?.value
            return typeof value === 'string' ? value : null
          }),
        )
      : '[]',
  )

  useEffect(() => {
    if (isFixed && !preserveValuePresence && !readOnly && !getDataByPath<unknown[]>(path)?.length) {
      addFieldRow({ path, schemaPath, rowIndex: 0 })
    }
  }, [addFieldRow, getDataByPath, isFixed, path, preserveValuePresence, readOnly, schemaPath])

  useEffect(() => {
    if (!stableRowKeys || isFixed || readOnly || disabled) return
    const values: (string | null)[] = JSON.parse(siblingKeys)
    const { updates, owners } = reconcileSiblingRowKeys(
      (rows ?? []).map(({ id }, index) => ({ id, key: values[index] })),
      rowKeyOwners.current,
    )
    rowKeyOwners.current = owners
    for (const [index, value] of updates) {
      dispatchFields({ type: 'UPDATE', path: `${path}.${index}.rowKey`, value, valid: true })
    }
  }, [disabled, dispatchFields, isFixed, path, readOnly, rows, siblingKeys, stableRowKeys])

  if (!definition || (!isFixed && type !== 'array' && type !== 'blocks')) return null
  const names = nestingAliases(maxNestingDepth)
  const fieldPath =
    typeof storedFieldPath === 'string' && storedFieldPath ? storedFieldPath : definition.key
  const items = props.field.fields.filter((field) => 'name' in field && field.name === names.items)
  const description = definition.description ?? undefined
  return (
    <NestedDefinition.Provider
      value={{ field: definition, fieldPath, preserveValuePresence, maxNestingDepth }}
    >
      {isFixed ? (
        <>
          {firstRow &&
            !firstRow.isLoading &&
            (type === 'group' && !inTab ? (
              <GroupField
                field={{
                  type: 'group',
                  name: props.field.name,
                  label: definition.label,
                  admin: { description, hideGutter: false },
                  fields: items,
                }}
                forceRender={props.forceRender}
                indexPath=""
                parentPath={`${path}.0`}
                parentSchemaPath={schemaPath}
                path={`${path}.0`}
                permissions={props.permissions}
                readOnly={readOnly || disabled}
                schemaPath={schemaPath}
              />
            ) : (
              <>
                <FieldDescription description={description} path={path} />
                <RenderFields
                  fields={items}
                  forceRender={props.forceRender}
                  parentIndexPath=""
                  parentPath={`${path}.0`}
                  parentSchemaPath={schemaPath}
                  permissions={
                    props.permissions === true ? true : (props.permissions?.fields ?? {})
                  }
                  readOnly={readOnly || disabled}
                />
              </>
            ))}
          {canEditFixed && firstRow && !firstRow.isLoading && !definition.required && (
            <Button
              buttonStyle="ghost"
              onClick={() => {
                removeFieldRow({ path, rowIndex: 0 })
                dispatchFields({
                  type: 'UPDATE',
                  path: `${rowPath}.valuePresence`,
                  value: 'null',
                  valid: true,
                })
              }}
            >
              Clear {definition.label}
            </Button>
          )}
          {canEditFixed && !firstRow && (
            <Button
              buttonStyle="ghost"
              onClick={() => addFieldRow({ path, schemaPath, rowIndex: 0 })}
            >
              Add {definition.label}
            </Button>
          )}
        </>
      ) : (
        <ArrayField
          {...props}
          path={path}
          readOnly={readOnly}
          field={{
            ...props.field,
            label: definition.label,
            labels:
              type === 'blocks'
                ? { singular: 'Block', plural: 'Blocks' }
                : { singular: 'Row', plural: 'Rows' },
            minRows: definition.minRows ?? undefined,
            maxRows: definition.maxRows ?? props.field.maxRows,
            required: Boolean(definition.required),
            admin: {
              ...props.field.admin,
              description: definition.description ?? undefined,
              initCollapsed: props.field.admin?.initCollapsed,
              isSortable: props.field.admin?.isSortable,
            },
          }}
        />
      )}
    </NestedDefinition.Provider>
  )
}

export function EntryValueArray(props: ArrayFieldClientProps) {
  const nested = useContext(NestedDefinition)
  const { addFieldRow, getDataByPath } = useForm()
  const path = useFieldPath() ?? props.path
  const { readOnly, schemaPath = path } = props
  const rowPath = path.slice(0, path.lastIndexOf('.'))
  const blockKey = useFormFields(([state]) => state[`${rowPath}.blockKey`]?.value)
  const { disabled } = useField({ hasRows: true, potentiallyStalePath: path })
  const isBlocks = nested?.field.fieldType === 'blocks'
  const isTabs = nested?.field.fieldType === 'tabs'
  const block = isBlocks ? nested.field.fields?.find(({ key }) => key === blockKey) : undefined
  const fields = isBlocks ? block?.fields : nested?.field.fields
  const prefix = block ? `${nested?.fieldPath}.${block.key}` : nested?.fieldPath
  const preserveValuePresence = nested?.preserveValuePresence ?? false
  const [activeTab, setActiveTab] = useState<string>()
  const tab = fields?.find(({ key }) => key === activeTab) ?? fields?.[0]
  const tabsID = useId()

  useEffect(() => {
    if (!fields || !prefix || readOnly || disabled) return
    addMissingValues({
      addFieldRow,
      fields,
      existing: getDataByPath(path) ?? [],
      path,
      prefix,
      preserveValuePresence,
      schemaPath,
    })
  }, [
    addFieldRow,
    disabled,
    fields,
    getDataByPath,
    path,
    prefix,
    preserveValuePresence,
    readOnly,
    schemaPath,
  ])

  if (!fields) return null
  return (
    <>
      {isTabs && tab && (
        <Tabs
          onChange={setActiveTab}
          tabs={fields.map(({ key, label }) => ({
            id: `${tabsID}-tab-${key}`,
            label,
            panelID: `${tabsID}-panel-${key}`,
            value: key,
          }))}
          value={tab.key}
        />
      )}
      <EntryValueFields
        array={props}
        definitions={fields}
        maxNestingDepth={nested?.maxNestingDepth ?? defaultNestingDepth}
        path={path}
        readOnly={readOnly || disabled}
        tab={isTabs && tab ? { activeKey: tab.key, id: tabsID } : undefined}
      />
    </>
  )
}

function EntryValueFields({
  array,
  definitions,
  maxNestingDepth,
  path,
  readOnly,
  tab,
}: {
  array: ArrayFieldClientProps
  definitions: DefinitionField[]
  maxNestingDepth: number
  path: string
  readOnly?: boolean
  tab?: { activeKey: string; id: string }
}) {
  const rows = useFormFields(([state]) =>
    JSON.stringify(
      state[path]?.rows?.map((row, index) =>
        row.isLoading ? null : state[`${path}.${index}.fieldKey`]?.value,
      ) ?? [],
    ),
  )
  const byKey = useMemo(
    () => new Map((JSON.parse(rows) as (string | null)[]).map((key, index) => [key, index])),
    [rows],
  )
  const names = nestingAliases(maxNestingDepth)
  const permissions = array.permissions === true ? true : (array.permissions?.fields ?? {})

  const inputs = definitions.map((definition) => {
    const index = byKey.get(definition.key)
    if (index === undefined) return null
    const column = storageValueColumn(valueColumn(definition), names)
    const field = array.field.fields.find((field) => 'name' in field && field.name === column)
    if (!field) return null

    const input = (
      <RenderFields
        fields={[displayValueField(field, definition)]}
        forceRender={array.forceRender}
        parentIndexPath=""
        parentPath={`${path}.${index}`}
        parentSchemaPath={array.schemaPath ?? path}
        permissions={permissions}
        readOnly={readOnly}
      />
    )
    return (
      <EntryFieldDefinition.Provider
        key={definition.key}
        value={{ field: definition, inTab: Boolean(tab), readOnly }}
      >
        {tab ? (
          <div
            aria-labelledby={`${tab.id}-tab-${definition.key}`}
            hidden={tab.activeKey !== definition.key}
            id={`${tab.id}-panel-${definition.key}`}
            role="tabpanel"
          >
            {input}
          </div>
        ) : (
          input
        )}
      </EntryFieldDefinition.Provider>
    )
  })
  // Follow Payload's field spacing when each field has its own stored row path.
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-field)' }}>
      {inputs}
    </div>
  )
}

export function EntryFields({
  definitionSlug,
  entrySlug,
  maxNestingDepth = defaultNestingDepth,
  preserveValuePresence = false,
  ...array
}: ArrayFieldClientProps & {
  definitionSlug: string
  entrySlug: string
  maxNestingDepth?: number
  preserveValuePresence?: boolean
}) {
  const { config } = useConfig()
  const editDepth = useEditDepth()
  const { addFieldRow, dispatchFields, getDataByPath, removeFieldRow, setModified } = useForm()
  const definition = useFormFields(([state]) => referenceID(state.definition?.value))
  const id = definition === undefined ? undefined : String(definition)
  const selected = useRef<string | undefined>(undefined)
  const [result, setResult] = useState<LoadResult>()
  const [attempt, setAttempt] = useState(0)
  const { path, readOnly, schemaPath = path } = array
  const { disabled } = useField({ hasRows: true, potentiallyStalePath: path })
  const api = config.routes.api

  useEffect(() => {
    if (selected.current !== undefined && selected.current !== id && !readOnly) {
      const rows: unknown[] = getDataByPath(path) ?? []
      for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex--) {
        removeFieldRow({ path, rowIndex })
      }
    }
    selected.current = id
    if (id === undefined) return

    const controller = new AbortController()
    async function load(current: string) {
      try {
        const response = await fetch(
          `${api}/${definitionSlug}/${encodeURIComponent(current)}?depth=0`,
          {
            cache: attempt ? 'reload' : 'default',
            signal: controller.signal,
          },
        )
        if (!response.ok) throw new Error('Collection definition could not be loaded.')
        const stored: Definition = await response.json()
        const schema = {
          ...stored,
          fields: decodePayloadDynamicDefinitionFields(
            stored.fields,
            maxNestingDepth,
          ) as DefinitionField[],
        }
        const currentID = referenceID(getDataByPath('definition'))
        if (controller.signal.aborted || currentID === undefined || current !== String(currentID))
          return

        if (!readOnly) {
          const existing = decodePayloadDynamicEntryValues(
            getDataByPath(path) ?? [],
            maxNestingDepth,
          ) as Array<{ fieldKey: string } & Record<string, unknown>>
          const byKey = new Map(schema.fields.map((field) => [field.key, field]))
          for (let rowIndex = existing.length - 1; rowIndex >= 0; rowIndex--) {
            const row = existing[rowIndex]
            if (!byKey.has(row.fieldKey) && !hasStoredValue(row)) {
              removeFieldRow({ path, rowIndex })
            }
          }
          const retained = existing.filter((row) => byKey.has(row.fieldKey) || hasStoredValue(row))
          let metadataChanged = false
          for (const [index, row] of retained.entries()) {
            const field = byKey.get(row.fieldKey)
            if (!field || hasStoredValue(row)) continue
            // Empty rows survive a type change in SQL. Refresh their metadata so
            // native input conditions render the new type when opening the form.
            for (const [name, value] of Object.entries({
              fieldType: field.fieldType,
              fieldLabel: field.label,
              fieldMany: Boolean(field.hasMany),
            })) {
              if (row[name] === value) continue
              metadataChanged = true
              dispatchFields({
                type: 'UPDATE',
                path: `${path}.${index}.${name}`,
                value,
                valid: true,
              })
            }
          }
          if (metadataChanged) setModified(true)
          addMissingValues({
            addFieldRow,
            fields: schema.fields,
            existing: retained,
            path,
            preserveValuePresence,
            schemaPath,
          })
        }
        setResult({ id: current, fields: schema.fields, title: schema.title })
      } catch {
        if (!controller.signal.aborted) setResult({ id: current, error: true })
      }
    }
    void load(id)
    return () => controller.abort()
  }, [
    addFieldRow,
    api,
    attempt,
    definitionSlug,
    dispatchFields,
    getDataByPath,
    id,
    maxNestingDepth,
    path,
    preserveValuePresence,
    readOnly,
    removeFieldRow,
    schemaPath,
    setModified,
  ])

  const current = result?.id === id ? result : undefined
  if (id === undefined) return null
  const failed = current && 'error' in current
  const fields = failed
    ? getDataByPath<StoredValueRow[]>(path)?.flatMap(
        ({ fieldKey, fieldLabel, fieldType, fieldMany }) => {
          const field = { key: fieldKey, label: fieldLabel, fieldType, hasMany: fieldMany }
          if (!fieldLabel || valueColumn(field) === 'rows') return []
          // The server-rendered Lexical control takes its read-only state from the document.
          return fieldType === 'richText' && !readOnly ? [] : [field]
        },
      )
    : current?.fields
  return (
    <>
      {editDepth <= 1 && (
        <CollectionBreadcrumb
          definitionID={id}
          entrySlug={entrySlug}
          title={current && 'title' in current ? current.title : undefined}
        />
      )}
      {failed && (
        <div role="status">
          Could not load the collection fields.
          <Button buttonStyle="secondary" onClick={() => setAttempt((value) => value + 1)}>
            Retry
          </Button>
        </div>
      )}
      {!current && <ShimmerEffect aria-label="Loading collection fields" role="status" />}
      {fields && (
        <EntryValueFields
          array={array}
          definitions={fields}
          maxNestingDepth={maxNestingDepth}
          path={path}
          readOnly={readOnly || disabled || failed}
        />
      )}
    </>
  )
}
