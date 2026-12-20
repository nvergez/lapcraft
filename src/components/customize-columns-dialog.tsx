import { useState, useMemo, useCallback } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { Link } from '@tanstack/react-router'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type {
  ColumnDefinition,
  ActivityColumn,
  Formula,
  FormulaOperator,
} from '~/utils/custom-columns'
import {
  BUILTIN_OPERANDS,
  FORMULA_OPERATORS,
  getOperandChoices,
  normalizeColumnName,
} from '~/utils/custom-columns'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { Skeleton } from '~/components/ui/skeleton'
import { Switch } from '~/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'
import {
  Plus,
  Trash2,
  Calculator,
  PenLine,
  Pencil,
  Check,
  X,
  Lock,
  Undo2,
  TriangleAlert,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '~/lib/utils'
import * as m from '~/paraglide/messages.js'

interface CustomizeColumnsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  activityId: Id<'activities'>
  usePace: boolean
  /** All column definitions owned by user */
  allDefinitions: ColumnDefinition[]
  /** Columns currently attached to this activity */
  activityColumns: ActivityColumn[]
  /** Built-in column visibility state */
  builtinVisibility: Record<string, boolean>
  onBuiltinVisibilityChange: (key: string, visible: boolean) => void
}

type CreateMode = 'manual' | 'computed' | null
type TabId = 'activity' | 'library'

const DAY_MS = 24 * 60 * 60 * 1000
const RETENTION_DAYS = 30

function getBuiltinColumns(usePace: boolean) {
  return [
    { key: 'distance', label: m.stat_distance() },
    { key: 'duration', label: m.stat_duration() },
    { key: 'pace', label: usePace ? m.stat_pace() : m.stat_avg_speed() },
    { key: 'avgHr', label: m.stat_avg_hr() },
    { key: 'maxHr', label: m.stat_max_hr() },
    { key: 'avgCadence', label: m.stat_cadence() },
    { key: 'avgPower', label: m.stat_power() },
    { key: 'maxSpeed', label: m.stat_max_speed() },
    { key: 'calories', label: m.stat_calories() },
    { key: 'elevationGain', label: m.stat_elev_gain() },
    { key: 'elevationLoss', label: m.stat_elev_loss() },
    { key: 'pointCount', label: m.stat_points() },
  ] as const
}

const plural = (count: number, one: string, other: string) => (count === 1 ? one : other)

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
      {children}
    </p>
  )
}

function ColumnTypeIcon({ type }: { type: 'manual' | 'computed' }) {
  const Icon = type === 'manual' ? PenLine : Calculator
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" />
}

/** The three selects of a computed column formula: A, operator, B. */
function FormulaFields({
  operandChoices,
  left,
  operator,
  right,
  onLeftChange,
  onOperatorChange,
  onRightChange,
}: {
  operandChoices: { value: string; label: string }[]
  left: string
  operator: FormulaOperator
  right: string
  onLeftChange: (value: string) => void
  onOperatorChange: (value: FormulaOperator) => void
  onRightChange: (value: string) => void
}) {
  const operandSelect = (value: string, onChange: (value: string) => void, placeholder: string) => (
    <Select value={value} onValueChange={(v) => onChange(v as string)}>
      <SelectTrigger size="sm" className="flex-1">
        <SelectValue placeholder={placeholder}>
          {operandChoices.find((c) => c.value === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {operandChoices.map((c) => (
          <SelectItem key={c.value} value={c.value}>
            {c.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
  return (
    <div className="flex items-center gap-1.5">
      {operandSelect(left, onLeftChange, 'A')}
      <Select value={operator} onValueChange={(v) => onOperatorChange(v as FormulaOperator)}>
        <SelectTrigger size="sm" className="w-20">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {FORMULA_OPERATORS.map((op) => (
            <SelectItem key={op.value} value={op.value}>
              {op.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {operandSelect(right, onRightChange, 'B')}
    </div>
  )
}

export function CustomizeColumnsDialog({
  open,
  onOpenChange,
  activityId,
  usePace,
  allDefinitions,
  activityColumns,
  builtinVisibility,
  onBuiltinVisibilityChange,
}: CustomizeColumnsDialogProps) {
  const [tab, setTab] = useState<TabId>('activity')
  // Reference time for "days left" in the trash; a day-level figure, so mount time is enough.
  const [now, setNow] = useState(() => Date.now())

  const [createMode, setCreateMode] = useState<CreateMode>(null)
  const [newName, setNewName] = useState('')
  const [newOperator, setNewOperator] = useState<FormulaOperator>('divide')
  const [newLeft, setNewLeft] = useState('')
  const [newRight, setNewRight] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ColumnDefinition | null>(null)

  // Edit state for an existing column
  const [editingId, setEditingId] = useState<Id<'columnDefinitions'> | null>(null)
  const [editName, setEditName] = useState('')
  const [editOperator, setEditOperator] = useState<FormulaOperator>('divide')
  const [editLeft, setEditLeft] = useState('')
  const [editRight, setEditRight] = useState('')

  const libraryOpen = open && tab === 'library'
  const columnLimit = useQuery(api.columns.checkColumnLimit, { activityId })
  const usageResult = useQuery(api.columns.getDefinitionUsage, libraryOpen ? {} : 'skip')
  const deletedDefinitions = useQuery(api.columns.listDeletedDefinitions, libraryOpen ? {} : 'skip')
  const deleteTargetImpact = useQuery(
    api.columns.getDefinitionImpact,
    deleteTarget ? { id: deleteTarget._id } : 'skip',
  )

  const createDefinition = useMutation(api.columns.createDefinition)
  const deleteDefinition = useMutation(api.columns.deleteDefinition)
  const restoreDefinition = useMutation(api.columns.restoreDefinition)
  const updateDefinition = useMutation(api.columns.updateDefinition)
  const addToActivity = useMutation(api.columns.addColumnToActivity)
  const removeFromActivity = useMutation(api.columns.removeColumnFromActivity)

  const atColumnLimit = columnLimit !== null && columnLimit !== undefined && !columnLimit.allowed

  /** Link of each column shown on this activity, by column id. */
  const linkByColumn = useMemo(
    () => new Map(activityColumns.map((ac) => [ac.columnId, ac])),
    [activityColumns],
  )

  /** Columns shown on this activity first (in table order), then the others by name. */
  const sortedDefinitions = useMemo(
    () =>
      [...allDefinitions].sort((a, b) => {
        const la = linkByColumn.get(a._id)
        const lb = linkByColumn.get(b._id)
        if (la && lb) return la.order - lb.order
        if (la) return -1
        if (lb) return 1
        return a.name.localeCompare(b.name) || a._creationTime - b._creationTime
      }),
    [allDefinitions, linkByColumn],
  )

  const usageByColumn = useMemo(
    () => new Map((usageResult?.usage ?? []).map((u) => [u.columnId, u])),
    [usageResult],
  )

  const operandChoices = useMemo(() => getOperandChoices(allDefinitions), [allDefinitions])

  /** An existing column whose name is (nearly) the one being typed in the create form. */
  const duplicate = useMemo(() => {
    const wanted = normalizeColumnName(newName)
    if (!createMode || !wanted) return undefined
    return allDefinitions.find(
      (d) => d.type === createMode && normalizeColumnName(d.name) === wanted,
    )
  }, [allDefinitions, createMode, newName])

  const nextOrder = () => activityColumns.reduce((max, ac) => Math.max(max, ac.order), 0) + 1

  function reportError(err: unknown) {
    const data: unknown = err instanceof ConvexError ? err.data : null
    const limit =
      typeof data === 'object' &&
      data !== null &&
      'code' in data &&
      data.code === 'COLUMN_LIMIT_REACHED' &&
      'limit' in data
        ? String(data.limit)
        : null
    toast.error(limit ? m.limit_columns_reached({ max: limit }) : m.columns_error())
  }

  function resetCreateForm() {
    setCreateMode(null)
    setNewName('')
    setNewLeft('')
    setNewRight('')
    setNewOperator('divide')
  }

  async function handleCreate() {
    const name = newName.trim()
    if (!name || !createMode) return

    const formula: Formula | undefined =
      createMode === 'computed' && newLeft && newRight
        ? { operator: newOperator, left: newLeft, right: newRight }
        : undefined

    if (createMode === 'computed' && !formula) {
      toast.error(m.columns_formula_error())
      return
    }

    try {
      // Shown on this activity right away when the plan allows it; created and
      // linked in one mutation so a refused link leaves nothing behind.
      await createDefinition({
        name,
        type: createMode,
        formula,
        activityId: atColumnLimit ? undefined : activityId,
      })
      resetCreateForm()
      toast.success(m.columns_created({ name }))
    } catch (err) {
      reportError(err)
    }
  }

  async function handleUseExisting(def: ColumnDefinition) {
    try {
      if (!linkByColumn.has(def._id)) {
        await addToActivity({ activityId, columnId: def._id, order: nextOrder() })
      }
      resetCreateForm()
    } catch (err) {
      reportError(err)
    }
  }

  async function handleToggleColumn(def: ColumnDefinition, show: boolean) {
    try {
      const link = linkByColumn.get(def._id)
      if (show && !link) {
        await addToActivity({ activityId, columnId: def._id, order: nextOrder() })
      } else if (!show && link) {
        await removeFromActivity({ id: link._id })
      }
    } catch (err) {
      reportError(err)
    }
  }

  async function handleRestore(id: Id<'columnDefinitions'>, name: string) {
    try {
      await restoreDefinition({ id })
      toast.success(m.columns_restored({ name }))
    } catch (err) {
      reportError(err)
    }
  }

  async function handleDeleteColumn(def: ColumnDefinition) {
    try {
      await deleteDefinition({ id: def._id })
      setDeleteTarget(null)
      if (editingId === def._id) setEditingId(null)
      toast.success(m.columns_deleted({ name: def.name }), {
        action: { label: m.columns_undo(), onClick: () => handleRestore(def._id, def.name) },
      })
    } catch (err) {
      reportError(err)
    }
  }

  async function handleHideInsteadOfDelete(def: ColumnDefinition) {
    await handleToggleColumn(def, false)
    setDeleteTarget(null)
  }

  async function handleToggleDefault(def: ColumnDefinition) {
    try {
      await updateDefinition({ id: def._id, isDefault: !def.isDefault })
    } catch (err) {
      reportError(err)
    }
  }

  function startEditing(def: ColumnDefinition) {
    setEditingId(def._id)
    setEditName(def.name)
    if (def.type === 'computed' && def.formula) {
      setEditOperator(def.formula.operator)
      setEditLeft(def.formula.left)
      setEditRight(def.formula.right)
    }
  }

  async function saveEditing(def: ColumnDefinition) {
    const name = editName.trim()
    if (!name) return
    const patch: {
      id: Id<'columnDefinitions'>
      name?: string
      formula?: Formula
    } = { id: def._id }

    if (name !== def.name) patch.name = name
    if (def.type === 'computed' && editLeft && editRight) {
      const newFormula: Formula = { operator: editOperator, left: editLeft, right: editRight }
      if (
        !def.formula ||
        def.formula.operator !== newFormula.operator ||
        def.formula.left !== newFormula.left ||
        def.formula.right !== newFormula.right
      ) {
        patch.formula = newFormula
      }
    }
    try {
      if (patch.name !== undefined || patch.formula !== undefined) {
        await updateDefinition(patch)
        toast.success(m.columns_updated({ name }))
      }
      setEditingId(null)
    } catch (err) {
      reportError(err)
    }
  }

  /** Human-readable formula summary, e.g. "Distance / Duration" */
  const formulaSummary = useCallback(
    (formula: Formula): string => {
      const resolveLabel = (operand: string) => {
        const builtin = BUILTIN_OPERANDS.find((o) => o.key === operand)
        if (builtin) return builtin.label
        return allDefinitions.find((d) => d._id === operand)?.name ?? '?'
      }
      const op = FORMULA_OPERATORS.find((o) => o.value === formula.operator)
      const a = resolveLabel(formula.left)
      const b = resolveLabel(formula.right)
      if (formula.operator === 'divideby') return `${b} / ${a}`
      return `${a} ${op?.symbol ?? '?'} ${b}`
    },
    [allDefinitions],
  )

  const activitiesLabel = (count: number) =>
    plural(
      count,
      m.columns_usage_activities_one({ count }),
      m.columns_usage_activities_other({ count }),
    )

  /** Second line of a library row: where the column is used and what it holds. */
  function usageSummary(def: ColumnDefinition): string {
    const parts: string[] = []
    const usage = usageByColumn.get(def._id)
    if (usageResult && !usageResult.truncated) {
      const activities = usage?.activityCount ?? 0
      parts.push(activities === 0 ? m.columns_usage_unused() : activitiesLabel(activities))
      const values = usage?.valueCount ?? 0
      if (def.type === 'manual' && values > 0) {
        parts.push(
          plural(
            values,
            m.columns_usage_values_one({ count: values }),
            m.columns_usage_values_other({ count: values }),
          ),
        )
      }
    }
    if (def.type === 'computed' && def.formula) parts.push(formulaSummary(def.formula))
    return parts.join(' · ')
  }

  /**
   * What deleting `deleteTarget` will cost. Counts come from a per-column query
   * and are null while it loads; a capped count is shown as "N+".
   */
  const deleteImpact = useMemo(() => {
    if (!deleteTarget) return null
    const counts = deleteTargetImpact
      ? {
          activities: deleteTargetImpact.activityCount,
          activitiesLabel: `${deleteTargetImpact.activityCount}${deleteTargetImpact.activityCountCapped ? '+' : ''}`,
          values: deleteTarget.type === 'manual' ? deleteTargetImpact.valueCount : 0,
          valuesLabel: `${deleteTargetImpact.valueCount}${deleteTargetImpact.valueCountCapped ? '+' : ''}`,
        }
      : null
    return {
      counts,
      dependents: allDefinitions
        .filter(
          (d) =>
            d.type === 'computed' &&
            d.formula &&
            (d.formula.left === deleteTarget._id || d.formula.right === deleteTarget._id),
        )
        .map((d) => d.name),
      shownHere: linkByColumn.has(deleteTarget._id),
    }
  }, [deleteTarget, deleteTargetImpact, allDefinitions, linkByColumn])

  const limitBanner = atColumnLimit && (
    <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2">
      <Lock className="size-3.5 shrink-0 text-muted-foreground" />
      <p className="flex-1 text-xs text-muted-foreground">
        {m.limit_columns_reached({ max: String(columnLimit.max) })}
      </p>
      <Link to="/pricing" className="shrink-0 text-xs font-medium text-primary hover:underline">
        {m.limit_upgrade()}
      </Link>
    </div>
  )

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{m.columns_title()}</DialogTitle>
            <DialogDescription>
              {tab === 'activity' ? m.columns_activity_desc() : m.columns_library_desc()}
            </DialogDescription>
          </DialogHeader>

          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(value as TabId)
              setNow(Date.now())
            }}
          >
            <TabsList>
              <TabsTrigger value="activity">{m.columns_tab_activity()}</TabsTrigger>
              <TabsTrigger value="library">{m.columns_tab_library()}</TabsTrigger>
            </TabsList>

            {/* ─── This activity: show / hide only, nothing destructive ─── */}
            <TabsContent value="activity" className="space-y-3">
              <div className="space-y-1">
                <SectionTitle>{m.columns_builtin()}</SectionTitle>
                {getBuiltinColumns(usePace).map((col) => (
                  <label
                    key={col.key}
                    className="flex cursor-pointer items-center justify-between rounded-md px-1 py-1.5 hover:bg-muted/50"
                  >
                    <span className="text-sm">{col.label}</span>
                    <Switch
                      size="sm"
                      checked={builtinVisibility[col.key] !== false}
                      onCheckedChange={(checked) => onBuiltinVisibilityChange(col.key, !!checked)}
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-1 border-t border-border/60 pt-3">
                <SectionTitle>{m.columns_tab_library()}</SectionTitle>
                {sortedDefinitions.length === 0 ? (
                  <div className="flex items-center justify-between gap-2 px-1 py-1.5">
                    <p className="text-sm text-muted-foreground">{m.columns_empty()}</p>
                    <Button size="sm" variant="outline" onClick={() => setTab('library')}>
                      <Plus className="size-3.5" />
                      {m.columns_empty_cta()}
                    </Button>
                  </div>
                ) : (
                  <>
                    {sortedDefinitions.map((def) => {
                      const shown = linkByColumn.has(def._id)
                      return (
                        <label
                          key={def._id}
                          className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 hover:bg-muted/50"
                        >
                          <ColumnTypeIcon type={def.type} />
                          <div className="min-w-0 flex-1">
                            <span
                              className={cn(
                                'block truncate text-sm',
                                !shown && 'text-muted-foreground',
                              )}
                            >
                              {def.name}
                            </span>
                            {def.type === 'computed' && def.formula && (
                              <span className="block truncate text-xs text-muted-foreground">
                                {formulaSummary(def.formula)}
                              </span>
                            )}
                          </div>
                          <Switch
                            size="sm"
                            aria-label={m.columns_show({ name: def.name })}
                            checked={shown}
                            disabled={!shown && atColumnLimit}
                            onCheckedChange={(checked) => handleToggleColumn(def, !!checked)}
                          />
                        </label>
                      )
                    })}
                    <p className="px-1 pt-1 text-xs text-muted-foreground">
                      {m.columns_keep_values_hint()}
                    </p>
                  </>
                )}
              </div>

              {limitBanner}
            </TabsContent>

            {/* ─── My columns: the library, where editing and deleting live ─── */}
            <TabsContent value="library" className="space-y-3">
              {sortedDefinitions.length > 0 && (
                <div className="space-y-1">
                  {sortedDefinitions.map((def) => {
                    const isEditing = editingId === def._id
                    const summary = usageSummary(def)
                    return (
                      <div
                        key={def._id}
                        className={cn(
                          'rounded-lg transition-colors',
                          isEditing ? 'bg-muted/60 p-2' : 'px-1 hover:bg-muted/50',
                        )}
                      >
                        <div className="flex items-center gap-2 py-1.5">
                          <ColumnTypeIcon type={def.type} />
                          <div className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{def.name}</span>
                            {summary && !isEditing && (
                              <span className="block truncate text-xs text-muted-foreground">
                                {summary}
                              </span>
                            )}
                          </div>
                          {!isEditing && (
                            <>
                              <button
                                type="button"
                                aria-pressed={def.isDefault === true}
                                onClick={() => handleToggleDefault(def)}
                                title={
                                  def.isDefault
                                    ? m.columns_default_on_hint()
                                    : m.columns_default_off_hint()
                                }
                                className={cn(
                                  'shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                                  def.isDefault
                                    ? 'border-primary bg-primary/10 text-primary'
                                    : 'border-dashed border-border text-muted-foreground hover:border-solid hover:text-foreground',
                                )}
                              >
                                {m.columns_default()}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditing(def)}
                                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                title={m.columns_edit()}
                                aria-label={`${m.columns_edit()} — ${def.name}`}
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(def)}
                                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                                title={m.columns_delete({ name: def.name })}
                                aria-label={m.columns_delete({ name: def.name })}
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </>
                          )}
                        </div>

                        {isEditing && (
                          <div className="space-y-2.5 pt-1.5 pb-1">
                            <div className="space-y-1">
                              <Label htmlFor={`edit-name-${def._id}`} className="text-xs">
                                {m.common_name()}
                              </Label>
                              <Input
                                id={`edit-name-${def._id}`}
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="h-7 text-sm"
                                autoFocus
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') saveEditing(def)
                                  if (e.key === 'Escape') {
                                    e.stopPropagation()
                                    setEditingId(null)
                                  }
                                }}
                              />
                            </div>

                            {def.type === 'computed' && (
                              <div className="space-y-1">
                                <Label className="text-xs">{m.columns_formula()}</Label>
                                <FormulaFields
                                  operandChoices={operandChoices}
                                  left={editLeft}
                                  operator={editOperator}
                                  right={editRight}
                                  onLeftChange={setEditLeft}
                                  onOperatorChange={setEditOperator}
                                  onRightChange={setEditRight}
                                />
                              </div>
                            )}

                            <div className="flex justify-end gap-1.5">
                              <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                                <X className="size-3.5" />
                                {m.common_cancel()}
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => saveEditing(def)}
                                disabled={!editName.trim()}
                              >
                                <Check className="size-3.5" />
                                {m.common_save()}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Create new column */}
              {createMode === null ? (
                <div
                  className={cn(
                    'flex gap-2',
                    sortedDefinitions.length > 0 && 'border-t border-border/60 pt-3',
                  )}
                >
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    onClick={() => setCreateMode('manual')}
                  >
                    <PenLine className="size-3.5" />
                    {m.columns_manual()}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    onClick={() => setCreateMode('computed')}
                  >
                    <Calculator className="size-3.5" />
                    {m.columns_computed()}
                  </Button>
                </div>
              ) : (
                <div
                  className={cn(
                    'space-y-3',
                    sortedDefinitions.length > 0 && 'border-t border-border/60 pt-3',
                  )}
                >
                  <SectionTitle>
                    {createMode === 'manual' ? m.columns_new_manual() : m.columns_new_computed()}
                  </SectionTitle>
                  <div className="space-y-1.5">
                    <Label htmlFor="col-name">{m.common_name()}</Label>
                    <Input
                      id="col-name"
                      placeholder={
                        createMode === 'manual'
                          ? m.columns_manual_placeholder()
                          : m.columns_computed_placeholder()
                      }
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      className="h-8"
                      autoFocus
                    />
                  </div>

                  {duplicate && (
                    <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2">
                      <TriangleAlert className="size-3.5 shrink-0 text-muted-foreground" />
                      <p className="flex-1 text-xs text-muted-foreground">
                        {m.columns_duplicate_warning({ name: duplicate.name })}
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleUseExisting(duplicate)}
                      >
                        {m.columns_duplicate_use()}
                      </Button>
                    </div>
                  )}

                  {createMode === 'computed' && (
                    <div className="space-y-2">
                      <Label>{m.columns_formula()}</Label>
                      <FormulaFields
                        operandChoices={operandChoices}
                        left={newLeft}
                        operator={newOperator}
                        right={newRight}
                        onLeftChange={setNewLeft}
                        onOperatorChange={setNewOperator}
                        onRightChange={setNewRight}
                      />
                    </div>
                  )}

                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={resetCreateForm}>
                      {m.common_cancel()}
                    </Button>
                    <Button
                      size="sm"
                      variant={duplicate ? 'outline' : 'default'}
                      onClick={handleCreate}
                      disabled={!newName.trim()}
                    >
                      {duplicate ? m.columns_create_anyway() : m.common_create()}
                    </Button>
                  </div>
                </div>
              )}

              {limitBanner}

              {/* Recently deleted columns, restorable until the purge */}
              {deletedDefinitions && deletedDefinitions.length > 0 && (
                <div className="space-y-1 border-t border-border/60 pt-3">
                  <SectionTitle>{m.columns_trash_title()}</SectionTitle>
                  {deletedDefinitions.map((def) => {
                    const daysLeft = Math.min(
                      RETENTION_DAYS,
                      Math.max(1, Math.ceil((def.purgeAt - now) / DAY_MS)),
                    )
                    return (
                      <div key={def._id} className="flex items-center gap-2 px-1 py-1.5">
                        <ColumnTypeIcon type={def.type} />
                        <div className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-muted-foreground">
                            {def.name}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {plural(
                              daysLeft,
                              m.columns_trash_days_left_one({ count: daysLeft }),
                              m.columns_trash_days_left_other({ count: daysLeft }),
                            )}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleRestore(def._id, def.name)}
                        >
                          <Undo2 className="size-3.5" />
                          {m.columns_restore()}
                        </Button>
                      </div>
                    )
                  })}
                </div>
              )}
            </TabsContent>
          </Tabs>

          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>

      {/* Deleting a column everywhere always asks, with what it will cost */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {m.columns_delete_title({ name: deleteTarget?.name ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{m.columns_delete_desc()}</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteImpact && (
            <div className="space-y-2">
              <ul className="list-disc space-y-1 rounded-md border border-destructive/20 bg-destructive/5 py-2.5 pr-3 pl-7 text-sm">
                {deleteImpact.counts === null ? (
                  <li aria-busy="true">
                    <Skeleton className="my-1 h-3.5 w-48" />
                  </li>
                ) : (
                  <>
                    <li>
                      {deleteImpact.counts.activities === 0
                        ? m.columns_delete_impact_unused()
                        : plural(
                            deleteImpact.counts.activities,
                            m.columns_delete_impact_activities_one({
                              count: deleteImpact.counts.activitiesLabel,
                            }),
                            m.columns_delete_impact_activities_other({
                              count: deleteImpact.counts.activitiesLabel,
                            }),
                          )}
                    </li>
                    {deleteImpact.counts.values > 0 && (
                      <li>
                        {plural(
                          deleteImpact.counts.values,
                          m.columns_delete_impact_values_one({
                            count: deleteImpact.counts.valuesLabel,
                          }),
                          m.columns_delete_impact_values_other({
                            count: deleteImpact.counts.valuesLabel,
                          }),
                        )}
                      </li>
                    )}
                  </>
                )}
                {deleteImpact.dependents.length > 0 && (
                  <li>
                    {m.columns_delete_impact_deps({ deps: deleteImpact.dependents.join(', ') })}
                  </li>
                )}
              </ul>
              <p className="text-xs text-muted-foreground">
                {m.columns_delete_restore_hint({ days: RETENTION_DAYS })}
              </p>
            </div>
          )}
          <AlertDialogFooter className="sm:flex-wrap">
            <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
            {deleteImpact?.shownHere && (
              <AlertDialogAction
                variant="outline"
                onClick={() => deleteTarget && handleHideInsteadOfDelete(deleteTarget)}
              >
                {m.columns_hide_here()}
              </AlertDialogAction>
            )}
            <AlertDialogAction
              variant="destructive"
              disabled={!deleteImpact?.counts}
              onClick={() => deleteTarget && handleDeleteColumn(deleteTarget)}
            >
              {m.columns_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
