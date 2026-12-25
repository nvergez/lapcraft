import type { Id } from '../../convex/_generated/dataModel'

/** One write to a manual column. `null` empties the cell. */
export interface ColumnValueEdit {
  columnId: Id<'columnDefinitions'>
  lapId: string
  value: number | null
}

const NUMBER = /^[-+]?(\d+[.,]?\d*|[.,]\d+)$/

/** `null` for an empty cell, `undefined` when the text is not a number. Accepts "1,5" and "1.5". */
export function parseCell(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = NUMBER.test(trimmed) ? Number(trimmed.replace(',', '.')) : NaN
  return Number.isFinite(value) ? value : undefined
}

/** Rows and columns of pasted text (tab-separated, as spreadsheets copy it). */
export function parseClipboard(text: string): string[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((line) => line.split('\t'))
}

/**
 * Lay a pasted block over the cells right of and below its first cell.
 * Blank pasted cells leave the lap as it is, so a gap in a list keeps the rest
 * aligned. `skipped` counts what is not a number or falls outside the table.
 */
export function planPaste(
  block: string[][],
  lapIds: string[],
  columnIds: Id<'columnDefinitions'>[],
): { edits: ColumnValueEdit[]; skipped: number } {
  const edits: ColumnValueEdit[] = []
  let skipped = 0
  block.forEach((line, r) =>
    line.forEach((text, c) => {
      const value = parseCell(text)
      if (value === null) return
      const lapId = lapIds[r]
      const columnId = columnIds[c]
      if (value === undefined || !lapId || !columnId) skipped++
      else edits.push({ columnId, lapId, value })
    }),
  )
  return { edits, skipped }
}
