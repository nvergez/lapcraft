import { useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { Input } from '~/components/ui/input'
import { parseCell, parseClipboard } from '~/utils/manual-cells'
import * as m from '~/paraglide/messages.js'

/**
 * An always-editable number in the lap table. Leaving the cell saves it, so
 * Enter and the arrows only have to move the focus. `row` and `col` are the
 * position among the manual cells as displayed.
 */
export function ManualCell({
  value,
  row,
  col,
  label,
  onSave,
  onPasteBlock,
}: {
  value: number | undefined
  row: number
  col: number
  label: string
  onSave: (value: number | null) => Promise<unknown>
  onPasteBlock: (block: string[][]) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  async function save() {
    if (draft === null) return
    const next = parseCell(draft)
    setDraft(null)
    setFailed(false)
    if (next === undefined) {
      toast.error(m.table_value_not_a_number({ value: draft }))
      return
    }
    if (next === (value ?? null)) return
    try {
      await onSave(next)
    } catch {
      // Keep what was typed, unless the user is already typing something else.
      setDraft((current) => current ?? draft)
      setFailed(true)
      toast.error(m.table_value_save_failed())
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const input = e.currentTarget
    if (e.key === 'Escape') {
      setDraft(null)
      setFailed(false)
      return
    }
    const down = e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey)
    const up = e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)
    if (!down && !up) return
    e.preventDefault()
    const column = (c: number) => [
      ...(input
        .closest('table')
        ?.querySelectorAll<HTMLInputElement>(`[data-manual-cell$=":${c}"]`) ?? []),
    ]
    const wrapped = down ? column(col + 1).at(0) : column(col - 1).at(-1)
    const target = column(col)[row + (down ? 1 : -1)] ?? (e.key === 'Enter' ? wrapped : undefined)
    if (target) target.focus()
    else if (e.key === 'Enter') input.blur()
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const block = parseClipboard(e.clipboardData.getData('text/plain'))
    if (block.length === 1 && block[0].length === 1) return
    e.preventDefault()
    setDraft(null)
    setFailed(false)
    onPasteBlock(block)
  }

  return (
    <Input
      data-manual-cell={`${row}:${col}`}
      inputMode="decimal"
      enterKeyHint="next"
      autoComplete="off"
      aria-label={label}
      aria-invalid={failed || undefined}
      placeholder="—"
      value={draft ?? value ?? ''}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={save}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      className="ml-auto h-7 w-20 rounded-md px-1.5 text-right tabular-nums placeholder:text-muted-foreground/40"
    />
  )
}
