import { useState, useMemo, useCallback } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type Cell,
  type SortingState,
  type ColumnDef,
  type VisibilityState,
} from '@tanstack/react-table'
import type { LapHandle } from '~/utils/dom-model'
import {
  formatDistance,
  formatDuration,
  formatPace,
  formatAvgSpeed,
  formatSpeed,
} from '~/utils/gpx-parser'
import type { ColumnDefinition, ActivityColumn, ColumnValue } from '~/utils/custom-columns'
import {
  evaluateFormula,
  formatComputedValue,
  buildValueLookup,
  getSortedActivityColumns,
  getManualValuesForLap,
} from '~/utils/custom-columns'
import { planPaste, type ColumnValueEdit } from '~/utils/manual-cells'
import {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
} from '~/components/ui/table'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { ManualCell } from './manual-cell'
import { SplitDialog } from './split-dialog'
import {
  MoreHorizontal,
  Pencil,
  Scissors,
  Merge,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from 'lucide-react'
import { toast } from 'sonner'
import * as m from '~/paraglide/messages.js'

export interface CustomColumnConfig {
  definitions: ColumnDefinition[]
  activityColumns: ActivityColumn[]
  values: ColumnValue[]
  onSetValues: (edits: ColumnValueEdit[]) => Promise<unknown>
}

interface LapTableProps {
  laps: LapHandle[]
  sourceFormat: 'gpx' | 'tcx'
  usePace: boolean
  onSplit: (lapId: string, pointIndices: number[]) => void
  onMerge: (lapIds: [string, string]) => void
  onRename: (lapId: string, newName: string) => void
  hoveredLapId?: string | null
  onHoverLap?: (lapId: string | null) => void
  customColumns?: CustomColumnConfig
  builtinVisibilityOverride?: Record<string, boolean>
}

function SortableHeader({
  label,
  column,
}: {
  label: string
  column: { getIsSorted: () => false | 'asc' | 'desc'; toggleSorting: (desc?: boolean) => void }
}) {
  const sorted = column.getIsSorted()
  return (
    <button
      className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors text-xs uppercase tracking-wider font-medium"
      onClick={() => column.toggleSorting()}
    >
      {label}
      {sorted === 'asc' ? (
        <ArrowUp className="size-3" />
      ) : sorted === 'desc' ? (
        <ArrowDown className="size-3" />
      ) : (
        <ArrowUpDown className="size-3 opacity-30" />
      )}
    </button>
  )
}

/**
 * Calls the cell renderer instead of mounting it as a component, as flexRender
 * does. The renderers are rebuilt on every value change, and a new component
 * type would remount the cell and drop the focus while the user is typing.
 */
function renderCell(cell: Cell<LapHandle, unknown>) {
  const { cell: render } = cell.column.columnDef
  return typeof render === 'function' ? render(cell.getContext()) : render
}

export function LapTable({
  laps,
  sourceFormat,
  usePace,
  onSplit,
  onMerge,
  onRename,
  hoveredLapId,
  onHoverLap,
  customColumns,
  builtinVisibilityOverride,
}: LapTableProps) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [editingLapId, setEditingLapId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [splitLap, setSplitLap] = useState<LapHandle | null>(null)
  const [selectedLapIds, setSelectedLapIds] = useState<Set<string>>(new Set())

  const toggleLapSelection = useCallback((lapId: string) => {
    setSelectedLapIds((prev) => {
      const next = new Set(prev)
      if (next.has(lapId)) {
        next.delete(lapId)
      } else {
        next.add(lapId)
      }
      return next
    })
  }, [])

  const startEditing = useCallback((lap: LapHandle) => {
    setEditName(lap.name)
    setEditingLapId(lap.id)
  }, [])

  const commitRename = useCallback(
    (lapId: string) => {
      if (editName.trim()) {
        onRename(lapId, editName.trim())
      }
      setEditingLapId(null)
    },
    [editName, onRename],
  )

  const cancelEditing = useCallback(() => {
    setEditingLapId(null)
  }, [])

  const columnVisibility = useMemo<VisibilityState>(() => {
    const has = (key: keyof LapHandle['stats']) => laps.some((l) => l.stats[key] != null)
    const auto: VisibilityState = {
      avgHr: has('avgHr'),
      maxHr: has('maxHr'),
      avgCadence: has('avgCadence'),
      avgPower: has('avgPower'),
      maxSpeed: has('maxSpeed'),
      calories: has('calories'),
      elevationGain: has('elevationGain'),
      elevationLoss: has('elevationLoss'),
    }
    // Apply user overrides (only if explicitly set)
    if (builtinVisibilityOverride) {
      for (const [key, val] of Object.entries(builtinVisibilityOverride)) {
        auto[key] = val
      }
    }
    return auto
  }, [laps, builtinVisibilityOverride])

  const valueLookup = useMemo(
    () =>
      customColumns
        ? buildValueLookup(customColumns.values)
        : new Map<string, Map<string, number>>(),
    [customColumns],
  )

  const sortedCustomCols = useMemo(
    () =>
      customColumns
        ? getSortedActivityColumns(customColumns.activityColumns, customColumns.definitions)
        : [],
    [customColumns],
  )

  const manualColumnIds = useMemo(
    () => sortedCustomCols.filter(({ def }) => def.type === 'manual').map(({ def }) => def._id),
    [sortedCustomCols],
  )

  const pasteValues = useCallback(
    async (block: string[][], lapIds: string[], columnIds: typeof manualColumnIds) => {
      if (!customColumns) return
      const { edits, skipped } = planPaste(block, lapIds, columnIds)
      if (edits.length === 0) {
        toast.error(m.table_paste_nothing())
        return
      }
      const previous = edits.map((edit) => ({
        ...edit,
        value: valueLookup.get(edit.columnId)?.get(edit.lapId) ?? null,
      }))
      const write = async (values: ColumnValueEdit[]) => {
        try {
          await customColumns.onSetValues(values)
          return true
        } catch {
          toast.error(m.table_value_save_failed())
          return false
        }
      }
      if (!(await write(edits))) return
      toast.success(m.table_values_pasted({ count: String(edits.length) }), {
        description: skipped > 0 ? m.table_paste_skipped({ count: String(skipped) }) : undefined,
        action: { label: m.columns_undo(), onClick: () => void write(previous) },
      })
    },
    [customColumns, valueLookup],
  )

  // Column definitions use plain objects (not createColumnHelper) to avoid
  // deep generic inference that causes exponential type expansion with TanStack Start.
  const columns = useMemo(
    (): ColumnDef<LapHandle>[] => [
      {
        id: 'index',
        header: '#',
        cell: (info) => (
          <span className="text-muted-foreground tabular-nums text-xs">{info.row.index + 1}</span>
        ),
        meta: { align: 'center' },
      },
      {
        accessorKey: 'name',
        header: ({ column }) => <SortableHeader label={m.table_name()} column={column} />,
        cell: (info) => {
          const lap = info.row.original
          if (editingLapId === lap.id) {
            return (
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename(lap.id)
                  if (e.key === 'Escape') cancelEditing()
                }}
                onBlur={() => commitRename(lap.id)}
                className="h-7 text-sm w-40"
                autoFocus
              />
            )
          }
          return <span className="font-medium truncate max-w-48 block">{lap.name}</span>
        },
        meta: { align: 'left', sticky: true },
      },
      {
        id: 'distance',
        accessorFn: (row: LapHandle): number => row.stats.distance,
        header: ({ column }) => <SortableHeader label={m.stat_distance()} column={column} />,
        cell: (info) => (
          <span className="tabular-nums">{formatDistance(info.getValue<number>())}</span>
        ),
        meta: { align: 'right' },
      },
      {
        id: 'duration',
        accessorFn: (row: LapHandle): number => row.stats.duration,
        header: ({ column }) => <SortableHeader label={m.stat_duration()} column={column} />,
        cell: (info) => (
          <span className="tabular-nums">{formatDuration(info.getValue<number>())}</span>
        ),
        meta: { align: 'right' },
      },
      {
        id: 'pace',
        accessorFn: (row: LapHandle): number =>
          row.stats.duration > 0 && row.stats.distance > 0
            ? usePace
              ? row.stats.duration / (row.stats.distance / 1000)
              : row.stats.distance / row.stats.duration
            : usePace
              ? Infinity
              : 0,
        header: ({ column }) => (
          <SortableHeader label={usePace ? m.stat_pace() : m.stat_avg_speed()} column={column} />
        ),
        cell: (info) => {
          const lap = info.row.original
          return (
            <span className="tabular-nums">
              {usePace
                ? formatPace(lap.stats.distance, lap.stats.duration)
                : formatAvgSpeed(lap.stats.distance, lap.stats.duration)}
            </span>
          )
        },
        meta: { align: 'right' },
      },
      {
        id: 'avgHr',
        accessorFn: (row: LapHandle): number | undefined => row.stats.avgHr,
        header: ({ column }) => <SortableHeader label={m.stat_avg_hr()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${Math.round(v)}` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'maxHr',
        accessorFn: (row: LapHandle): number | undefined => row.stats.maxHr,
        header: ({ column }) => <SortableHeader label={m.stat_max_hr()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'avgCadence',
        accessorFn: (row: LapHandle): number | undefined => row.stats.avgCadence,
        header: ({ column }) => <SortableHeader label={m.stat_cadence()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'avgPower',
        accessorFn: (row: LapHandle): number | undefined => row.stats.avgPower,
        header: ({ column }) => <SortableHeader label={m.stat_power()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}W` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'maxSpeed',
        accessorFn: (row: LapHandle): number | undefined => row.stats.maxSpeed,
        header: ({ column }) => <SortableHeader label={m.stat_max_spd()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? formatSpeed(v) : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'calories',
        accessorFn: (row: LapHandle): number | undefined => row.stats.calories,
        header: ({ column }) => <SortableHeader label={m.stat_cal()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'elevationGain',
        accessorFn: (row: LapHandle): number | undefined => row.stats.elevationGain,
        header: ({ column }) => <SortableHeader label={m.stat_elev_gain()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}m` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        id: 'elevationLoss',
        accessorFn: (row: LapHandle): number | undefined => row.stats.elevationLoss,
        header: ({ column }) => <SortableHeader label={m.stat_elev_loss()} column={column} />,
        cell: (info) => {
          const v = info.getValue<number | undefined>()
          return <span className="tabular-nums">{v != null ? `${v}m` : '-'}</span>
        },
        meta: { align: 'right' },
      },
      {
        accessorKey: 'pointCount',
        header: ({ column }) => <SortableHeader label={m.stat_pts()} column={column} />,
        cell: (info) => (
          <span className="tabular-nums text-muted-foreground">{info.getValue<number>()}</span>
        ),
        meta: { align: 'right' },
      },
      // Custom columns injected here
      ...sortedCustomCols.map(
        ({ def }): ColumnDef<LapHandle> => ({
          id: `custom_${def._id}`,
          header: def.name,
          cell: (info) => {
            const lap = info.row.original
            if (def.type === 'manual') {
              const { rows } = info.table.getRowModel()
              // By id: sorting clones the rows, so the object itself is not in there.
              const row = rows.findIndex((r) => r.id === info.row.id)
              const col = manualColumnIds.indexOf(def._id)
              return (
                <ManualCell
                  key={lap.id}
                  value={valueLookup.get(def._id)?.get(lap.id)}
                  row={row}
                  col={col}
                  label={`${def.name}, ${lap.name}`}
                  onSave={async (value) =>
                    customColumns?.onSetValues([{ columnId: def._id, lapId: lap.id, value }])
                  }
                  onPasteBlock={(block) =>
                    void pasteValues(
                      block,
                      rows.slice(row).map((r) => r.original.id),
                      manualColumnIds.slice(col),
                    )
                  }
                />
              )
            }
            // Computed
            if (!def.formula) return <span className="text-muted-foreground">-</span>
            const result = evaluateFormula(
              def.formula,
              lap.stats,
              getManualValuesForLap(valueLookup, lap.id),
            )
            return <span className="tabular-nums">{formatComputedValue(result)}</span>
          },
          meta: { align: 'right' },
        }),
      ),
      {
        id: 'actions',
        header: '',
        cell: (info) => {
          const lap = info.row.original
          const index = info.row.index
          const isLast = index === laps.length - 1
          return (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" />}>
                <MoreHorizontal className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => startEditing(lap)}>
                  <Pencil className="size-3.5" />
                  {m.table_rename()}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setSplitLap(lap)} disabled={lap.pointCount < 3}>
                  <Scissors className="size-3.5" />
                  {m.table_split()}
                </DropdownMenuItem>
                {!isLast && (
                  <DropdownMenuItem onClick={() => onMerge([lap.id, laps[index + 1].id])}>
                    <Merge className="size-3.5" />
                    {m.table_merge_next()}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        },
        meta: { align: 'center' },
      },
    ],
    [
      laps,
      usePace,
      editingLapId,
      editName,
      startEditing,
      commitRename,
      cancelEditing,
      onMerge,
      sortedCustomCols,
      manualColumnIds,
      pasteValues,
      valueLookup,
      customColumns,
    ],
  )

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: laps,
    columns,
    state: {
      sorting,
      columnVisibility,
    },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  // Footer aggregates
  const totals = useMemo(() => {
    const totalDistance = laps.reduce((sum, l) => sum + l.stats.distance, 0)
    const totalDuration = laps.reduce((sum, l) => sum + l.stats.duration, 0)
    const totalPoints = laps.reduce((sum, l) => sum + l.pointCount, 0)

    // Weighted averages for optional stats
    const avgHr = weightedAvg(
      laps,
      (l) => l.stats.avgHr,
      (l) => l.stats.duration,
    )
    const maxHr = laps.reduce<number | undefined>((max, l) => {
      if (l.stats.maxHr == null) return max
      return max == null ? l.stats.maxHr : Math.max(max, l.stats.maxHr)
    }, undefined)
    const avgCadence = weightedAvg(
      laps,
      (l) => l.stats.avgCadence,
      (l) => l.stats.duration,
    )
    const avgPower = weightedAvg(
      laps,
      (l) => l.stats.avgPower,
      (l) => l.stats.duration,
    )
    const maxSpeed = laps.reduce<number | undefined>((max, l) => {
      if (l.stats.maxSpeed == null) return max
      return max == null ? l.stats.maxSpeed : Math.max(max, l.stats.maxSpeed)
    }, undefined)
    const totalCalories = laps.reduce<number | undefined>((sum, l) => {
      if (l.stats.calories == null) return sum
      return (sum ?? 0) + l.stats.calories
    }, undefined)
    const totalElevGain = laps.reduce<number | undefined>((sum, l) => {
      if (l.stats.elevationGain == null) return sum
      return (sum ?? 0) + l.stats.elevationGain
    }, undefined)
    const totalElevLoss = laps.reduce<number | undefined>((sum, l) => {
      if (l.stats.elevationLoss == null) return sum
      return (sum ?? 0) + l.stats.elevationLoss
    }, undefined)

    return {
      totalDistance,
      totalDuration,
      totalPoints,
      avgHr,
      maxHr,
      avgCadence,
      avgPower,
      maxSpeed,
      totalCalories,
      totalElevGain,
      totalElevLoss,
    }
  }, [laps])

  return (
    <>
      <div className="rounded-xl border border-border/60 bg-card/80 overflow-x-auto">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="border-border/60 hover:bg-transparent">
                {headerGroup.headers.map((header) => {
                  const align =
                    (header.column.columnDef.meta as { align?: string })?.align ?? 'left'
                  const stickyClass =
                    header.column.id === 'index'
                      ? 'sticky left-0 z-10 bg-card'
                      : header.column.id === 'actions'
                        ? 'sticky right-0 bg-card'
                        : ''
                  return (
                    <TableHead
                      key={header.id}
                      className={`text-xs uppercase tracking-wider text-muted-foreground font-medium ${align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''} ${stickyClass}`}
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => {
              const isHovered = hoveredLapId === row.original.id
              const isSelected = selectedLapIds.has(row.original.id)
              return (
                <TableRow
                  key={row.id}
                  className={`group border-border/40 transition-colors cursor-pointer ${isSelected ? 'bg-primary/10 dark:bg-primary/15' : isHovered ? 'bg-primary/5 dark:bg-primary/10' : 'hover:bg-warm-50/50 dark:hover:bg-warm-800/20'}`}
                  onMouseEnter={() => onHoverLap?.(row.original.id)}
                  onMouseLeave={() => onHoverLap?.(null)}
                  onClick={(e) => {
                    const target = e.target as HTMLElement
                    if (
                      target.closest(
                        'button, input, [role="menu"], [data-radix-popper-content-wrapper]',
                      )
                    )
                      return
                    toggleLapSelection(row.original.id)
                  }}
                >
                  {row.getVisibleCells().map((cell) => {
                    const align =
                      (cell.column.columnDef.meta as { align?: string })?.align ?? 'left'
                    const stickyBg = isSelected
                      ? 'bg-primary/10 dark:bg-primary/15'
                      : 'bg-card group-hover:bg-warm-50/50 dark:group-hover:bg-warm-800/20'
                    const stickyClass =
                      cell.column.id === 'index'
                        ? `sticky left-0 z-10 ${stickyBg} transition-colors`
                        : cell.column.id === 'actions'
                          ? `sticky right-0 ${stickyBg} transition-colors`
                          : ''
                    return (
                      <TableCell
                        key={cell.id}
                        className={`text-sm ${align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''} ${stickyClass}`}
                      >
                        {renderCell(cell)}
                      </TableCell>
                    )
                  })}
                </TableRow>
              )
            })}
          </TableBody>
          <TableFooter>
            <TableRow className="bg-warm-50/50 dark:bg-warm-800/10 hover:bg-warm-50/50 dark:hover:bg-warm-800/10">
              {table.getVisibleFlatColumns().map((col) => {
                const align = (col.columnDef.meta as { align?: string })?.align ?? 'left'
                const cls = `text-sm font-medium ${align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''}`
                let content: string | null = null

                switch (col.id) {
                  case 'index':
                    content = ''
                    break
                  case 'name':
                    content = m.table_laps_count({ count: String(laps.length) })
                    break
                  case 'distance':
                    content = formatDistance(totals.totalDistance)
                    break
                  case 'duration':
                    content = formatDuration(totals.totalDuration)
                    break
                  case 'pace':
                    content = usePace
                      ? formatPace(totals.totalDistance, totals.totalDuration)
                      : formatAvgSpeed(totals.totalDistance, totals.totalDuration)
                    break
                  case 'avgHr':
                    content = totals.avgHr != null ? `${Math.round(totals.avgHr)}` : ''
                    break
                  case 'maxHr':
                    content = totals.maxHr != null ? `${totals.maxHr}` : ''
                    break
                  case 'avgCadence':
                    content = totals.avgCadence != null ? `${Math.round(totals.avgCadence)}` : ''
                    break
                  case 'avgPower':
                    content = totals.avgPower != null ? `${Math.round(totals.avgPower)}W` : ''
                    break
                  case 'maxSpeed':
                    content = totals.maxSpeed != null ? formatSpeed(totals.maxSpeed) : ''
                    break
                  case 'calories':
                    content = totals.totalCalories != null ? `${totals.totalCalories}` : ''
                    break
                  case 'elevationGain':
                    content = totals.totalElevGain != null ? `${totals.totalElevGain}m` : ''
                    break
                  case 'elevationLoss':
                    content = totals.totalElevLoss != null ? `${totals.totalElevLoss}m` : ''
                    break
                  case 'pointCount':
                    content = `${totals.totalPoints}`
                    break
                  case 'actions':
                    content = ''
                    break
                  default:
                    // Custom columns: show sum for manual, empty for computed
                    if (col.id.startsWith('custom_')) {
                      const colId = col.id.replace('custom_', '')
                      const lapMap = valueLookup.get(colId)
                      if (lapMap) {
                        let sum = 0
                        let hasAny = false
                        for (const lap of laps) {
                          const v = lapMap.get(lap.id)
                          if (v != null) {
                            sum += v
                            hasAny = true
                          }
                        }
                        content = hasAny ? formatComputedValue(sum) : ''
                      } else {
                        content = ''
                      }
                    }
                    break
                }

                return (
                  <TableCell key={col.id} className={cls}>
                    <span className="tabular-nums">{content}</span>
                  </TableCell>
                )
              })}
            </TableRow>
          </TableFooter>
        </Table>
      </div>

      {/* Split dialog */}
      {splitLap && (
        <SplitDialog
          lap={splitLap}
          sourceFormat={sourceFormat}
          onSplit={(pointIndices) => {
            onSplit(splitLap.id, pointIndices)
            setSplitLap(null)
          }}
          onClose={() => setSplitLap(null)}
        />
      )}
    </>
  )
}

function weightedAvg(
  laps: LapHandle[],
  getValue: (l: LapHandle) => number | undefined,
  getWeight: (l: LapHandle) => number,
): number | undefined {
  let totalValue = 0
  let totalWeight = 0
  for (const l of laps) {
    const v = getValue(l)
    if (v == null) continue
    const w = getWeight(l)
    totalValue += v * w
    totalWeight += w
  }
  return totalWeight > 0 ? totalValue / totalWeight : undefined
}
