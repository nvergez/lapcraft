import { ConvexError, v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation, query } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { PLAN_LIMITS } from './credits'

/** Deleted columns stay restorable for this long before the purge removes them. */
export const DELETED_COLUMN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const formulaValidator = v.object({
  operator: v.union(
    v.literal('divide'),
    v.literal('multiply'),
    v.literal('add'),
    v.literal('subtract'),
    v.literal('divideby'),
  ),
  left: v.string(),
  right: v.string(),
})

// ─── Helpers ───

async function requireIdentity(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) throw new Error('Not authenticated')
  return identity
}

/** Column definitions that have not been deleted. */
async function listActiveDefinitions(ctx: QueryCtx | MutationCtx, tokenIdentifier: string) {
  return await ctx.db
    .query('columnDefinitions')
    .withIndex('by_tokenIdentifier_and_deletedAt', (q) =>
      q.eq('tokenIdentifier', tokenIdentifier).eq('deletedAt', undefined),
    )
    .take(200)
}

/** Deleted column definitions still within the retention window. */
async function listTrashedDefinitions(ctx: QueryCtx | MutationCtx, tokenIdentifier: string) {
  return await ctx.db
    .query('columnDefinitions')
    .withIndex('by_tokenIdentifier_and_deletedAt', (q) =>
      q.eq('tokenIdentifier', tokenIdentifier).gt('deletedAt', 0),
    )
    .take(200)
}

/**
 * Links of an activity whose column still exists. A deleted column keeps its
 * links (so it can be restored as it was), but they must not show up or count
 * toward the plan limit.
 */
async function listVisibleLinks(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  activityId: Id<'activities'>,
) {
  const links = await ctx.db
    .query('activityColumns')
    .withIndex('by_tokenIdentifier_and_activityId', (q) =>
      q.eq('tokenIdentifier', tokenIdentifier).eq('activityId', activityId),
    )
    .take(200)
  const defs = await Promise.all(links.map((link) => ctx.db.get(link.columnId)))
  return links.filter((_, i) => {
    const def = defs[i]
    return def !== null && def.deletedAt === undefined
  })
}

async function getColumnLimit(ctx: QueryCtx | MutationCtx, tokenIdentifier: string) {
  const profile = await ctx.db
    .query('userProfiles')
    .withIndex('by_tokenIdentifier', (q) => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
  return PLAN_LIMITS[profile?.plan ?? 'free'].maxCustomColumnsPerActivity
}

/**
 * Show a column on an activity, enforcing the plan limit. Returns the existing
 * link when the column is already shown. The caller has checked ownership.
 */
async function linkColumn(
  ctx: MutationCtx,
  tokenIdentifier: string,
  activityId: Id<'activities'>,
  columnId: Id<'columnDefinitions'>,
  order?: number,
) {
  const existing = await listVisibleLinks(ctx, tokenIdentifier, activityId)
  const already = existing.find((link) => link.columnId === columnId)
  if (already) return already._id

  const limit = await getColumnLimit(ctx, tokenIdentifier)
  if (limit !== null && existing.length >= limit) {
    // ConvexError: plain Error messages are redacted on production deployments.
    throw new ConvexError({ code: 'COLUMN_LIMIT_REACHED' as const, limit })
  }

  return await ctx.db.insert('activityColumns', {
    tokenIdentifier,
    activityId,
    columnId,
    order: order ?? existing.reduce((max, link) => Math.max(max, link.order), 0) + 1,
  })
}

async function requireOwnedActivity(
  ctx: MutationCtx,
  tokenIdentifier: string,
  activityId: Id<'activities'>,
) {
  const activity = await ctx.db.get(activityId)
  if (!activity || activity.tokenIdentifier !== tokenIdentifier) {
    throw new Error('Activity not found')
  }
  return activity
}

function dependsOn(def: Doc<'columnDefinitions'>, columnId: Id<'columnDefinitions'>) {
  return (
    def.type === 'computed' &&
    def.formula !== undefined &&
    (def.formula.left === columnId || def.formula.right === columnId)
  )
}

/**
 * Attach the user's default columns to a freshly created activity, within the
 * plan limit. Manual columns go first so computed ones follow their sources.
 */
export async function linkDefaultColumns(
  ctx: MutationCtx,
  tokenIdentifier: string,
  activityId: Id<'activities'>,
) {
  const limit = await getColumnLimit(ctx, tokenIdentifier)
  const defaults = (await listActiveDefinitions(ctx, tokenIdentifier))
    .filter((def) => def.isDefault === true)
    .sort((a, b) =>
      a.type === b.type ? a._creationTime - b._creationTime : a.type === 'manual' ? -1 : 1,
    )
  const toLink = limit === null ? defaults : defaults.slice(0, limit)
  for (const [i, def] of toLink.entries()) {
    await ctx.db.insert('activityColumns', {
      tokenIdentifier,
      activityId,
      columnId: def._id,
      order: i + 1,
    })
  }
}

// ─── Column Definitions ───

export const listDefinitions = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return []
    return await listActiveDefinitions(ctx, identity.tokenIdentifier)
  },
})

/** Deleted columns the user can still restore, most recently deleted first. */
export const listDeletedDefinitions = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return []
    const trashed = await listTrashedDefinitions(ctx, identity.tokenIdentifier)
    return trashed
      .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
      .map((def) => ({
        _id: def._id,
        name: def.name,
        type: def.type,
        deletedAt: def.deletedAt ?? 0,
        purgeAt: (def.deletedAt ?? 0) + DELETED_COLUMN_RETENTION_MS,
      }))
  },
})

/**
 * How much each column is used: number of activities it is shown on and number
 * of values typed in. Drives the library tab and the delete confirmation.
 */
export const getDefinitionUsage = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { usage: [], truncated: false }

    const LINK_SCAN_LIMIT = 4000
    const VALUE_SCAN_LIMIT = 10000
    const [links, values] = await Promise.all([
      ctx.db
        .query('activityColumns')
        .withIndex('by_tokenIdentifier_and_activityId', (q) =>
          q.eq('tokenIdentifier', identity.tokenIdentifier),
        )
        .take(LINK_SCAN_LIMIT),
      ctx.db
        .query('columnValues')
        .withIndex('by_tokenIdentifier_and_activityId_and_columnId', (q) =>
          q.eq('tokenIdentifier', identity.tokenIdentifier),
        )
        .take(VALUE_SCAN_LIMIT),
    ])

    const byColumn = new Map<Id<'columnDefinitions'>, { activities: number; values: number }>()
    const entry = (columnId: Id<'columnDefinitions'>) => {
      let e = byColumn.get(columnId)
      if (!e) {
        e = { activities: 0, values: 0 }
        byColumn.set(columnId, e)
      }
      return e
    }
    for (const link of links) entry(link.columnId).activities++
    for (const value of values) entry(value.columnId).values++

    return {
      usage: [...byColumn].map(([columnId, e]) => ({
        columnId,
        activityCount: e.activities,
        valueCount: e.values,
      })),
      truncated: links.length === LINK_SCAN_LIMIT || values.length === VALUE_SCAN_LIMIT,
    }
  },
})

/**
 * Exact usage of one column, read through its own index so it stays correct for
 * users whose data exceeds the `getDefinitionUsage` scan. Drives the delete
 * confirmation. A count equal to its cap means "at least that many".
 */
export const getDefinitionImpact = query({
  args: { id: v.id('columnDefinitions') },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return null
    const col = await ctx.db.get(args.id)
    if (!col || col.tokenIdentifier !== identity.tokenIdentifier) return null

    const ACTIVITY_CAP = 2000
    const VALUE_CAP = 8000
    const [links, values] = await Promise.all([
      ctx.db
        .query('activityColumns')
        .withIndex('by_columnId', (q) => q.eq('columnId', args.id))
        .take(ACTIVITY_CAP),
      ctx.db
        .query('columnValues')
        .withIndex('by_columnId', (q) => q.eq('columnId', args.id))
        .take(VALUE_CAP),
    ])
    return {
      activityCount: links.length,
      activityCountCapped: links.length === ACTIVITY_CAP,
      valueCount: values.length,
      valueCountCapped: values.length === VALUE_CAP,
    }
  },
})

export const createDefinition = mutation({
  args: {
    name: v.string(),
    type: v.union(v.literal('manual'), v.literal('computed')),
    formula: v.optional(formulaValidator),
    /**
     * Also show the new column on this activity. Done in the same transaction
     * so hitting the plan limit leaves no stray column in the library.
     */
    activityId: v.optional(v.id('activities')),
    /** @deprecated ignored: every column is reusable across activities. */
    isShared: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    const name = args.name.trim()
    if (!name) throw new Error('Column name is required')
    if (args.activityId) {
      await requireOwnedActivity(ctx, identity.tokenIdentifier, args.activityId)
    }
    const columnId = await ctx.db.insert('columnDefinitions', {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      type: args.type,
      formula: args.formula,
      isShared: true,
    })
    if (args.activityId) {
      await linkColumn(ctx, identity.tokenIdentifier, args.activityId, columnId)
    }
    return columnId
  },
})

export const updateDefinition = mutation({
  args: {
    id: v.id('columnDefinitions'),
    name: v.optional(v.string()),
    formula: v.optional(formulaValidator),
    isDefault: v.optional(v.boolean()),
    /** @deprecated ignored: every column is reusable across activities. */
    isShared: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    const col = await ctx.db.get(args.id)
    if (!col || col.deletedAt !== undefined || col.tokenIdentifier !== identity.tokenIdentifier) {
      throw new Error('Column not found')
    }
    const patch: Partial<Pick<Doc<'columnDefinitions'>, 'name' | 'formula' | 'isDefault'>> = {}
    if (args.name !== undefined) {
      const name = args.name.trim()
      if (!name) throw new Error('Column name is required')
      patch.name = name
    }
    if (args.formula !== undefined) patch.formula = args.formula
    if (args.isDefault !== undefined) patch.isDefault = args.isDefault
    await ctx.db.patch(args.id, patch)
  },
})

/**
 * Delete a column everywhere. This is a soft delete: the column, the computed
 * columns built on it, their links and their values are kept for
 * DELETED_COLUMN_RETENTION_MS so `restoreDefinition` can bring them back.
 */
export const deleteDefinition = mutation({
  args: { id: v.id('columnDefinitions') },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    const col = await ctx.db.get(args.id)
    if (!col || col.deletedAt !== undefined || col.tokenIdentifier !== identity.tokenIdentifier) {
      throw new Error('Column not found')
    }

    // Dependents share the same timestamp so a restore brings them back together.
    const deletedAt = Date.now()
    if (col.type === 'manual') {
      const active = await listActiveDefinitions(ctx, identity.tokenIdentifier)
      for (const dep of active) {
        if (dependsOn(dep, args.id)) await ctx.db.patch(dep._id, { deletedAt })
      }
    }
    await ctx.db.patch(args.id, { deletedAt })
    return null
  },
})

/** Undo `deleteDefinition` while the column is still within the retention window. */
export const restoreDefinition = mutation({
  args: { id: v.id('columnDefinitions') },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    const col = await ctx.db.get(args.id)
    if (!col || col.deletedAt === undefined || col.tokenIdentifier !== identity.tokenIdentifier) {
      throw new Error('Column not found')
    }

    const trashed = await listTrashedDefinitions(ctx, identity.tokenIdentifier)
    const trashedIds = new Set<string>(trashed.map((def) => def._id))
    const toRestore = new Set<Id<'columnDefinitions'>>([col._id])
    if (col.type === 'manual') {
      // Bring back the computed columns that were deleted along with it, unless
      // their other source is still deleted: those stay in the trash, where
      // restoring them restores their sources too.
      for (const dep of trashed) {
        if (dep.deletedAt !== col.deletedAt || !dependsOn(dep, col._id) || !dep.formula) continue
        const sourcesAvailable = [dep.formula.left, dep.formula.right].every(
          (operand) => operand === col._id || !trashedIds.has(operand),
        )
        if (sourcesAvailable) toRestore.add(dep._id)
      }
    } else if (col.formula) {
      // A computed column is useless without its sources: restore them too.
      for (const source of trashed) {
        if (source.type === 'manual' && dependsOn(col, source._id)) toRestore.add(source._id)
      }
    }
    // Past the retention window the purge may already have removed part of a
    // column's links and values: restoring it then would bring back a husk.
    const cutoff = Date.now() - DELETED_COLUMN_RETENTION_MS
    const expired = (def: Doc<'columnDefinitions'>) =>
      def.deletedAt !== undefined && def.deletedAt < cutoff
    if (expired(col) || trashed.some((def) => toRestore.has(def._id) && expired(def))) {
      throw new Error('Column not found')
    }

    for (const id of toRestore) await ctx.db.patch(id, { deletedAt: undefined })

    // Other columns may have taken the place of the restored ones while they
    // were deleted. Where an activity is now over the plan limit, the restored
    // column goes back to the library only (its values are kept).
    const limit = await getColumnLimit(ctx, identity.tokenIdentifier)
    if (limit !== null) {
      for (const id of toRestore) {
        const links = await ctx.db
          .query('activityColumns')
          .withIndex('by_columnId', (q) => q.eq('columnId', id))
          .take(500)
        for (const link of links) {
          const visible = await listVisibleLinks(ctx, identity.tokenIdentifier, link.activityId)
          if (visible.length > limit) await ctx.db.delete(link._id)
        }
      }
    }
    return null
  },
})

/** Permanently remove columns deleted more than DELETED_COLUMN_RETENTION_MS ago. */
export const purgeDeletedDefinitions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const DEFS_PER_RUN = 3
    const VALUES_PER_DEF = 1500
    const LINKS_PER_DEF = 500
    const cutoff = Date.now() - DELETED_COLUMN_RETENTION_MS
    const expired = await ctx.db
      .query('columnDefinitions')
      .withIndex('by_deletedAt', (q) => q.gt('deletedAt', 0).lt('deletedAt', cutoff))
      .take(DEFS_PER_RUN)

    let more = expired.length === DEFS_PER_RUN
    for (const def of expired) {
      const values = await ctx.db
        .query('columnValues')
        .withIndex('by_columnId', (q) => q.eq('columnId', def._id))
        .take(VALUES_PER_DEF)
      for (const value of values) await ctx.db.delete(value._id)
      const links = await ctx.db
        .query('activityColumns')
        .withIndex('by_columnId', (q) => q.eq('columnId', def._id))
        .take(LINKS_PER_DEF)
      for (const link of links) await ctx.db.delete(link._id)

      if (values.length === VALUES_PER_DEF || links.length === LINKS_PER_DEF) {
        // More rows than fit in one transaction: keep the definition for the next run.
        more = true
      } else {
        await ctx.db.delete(def._id)
      }
    }
    if (more) await ctx.scheduler.runAfter(0, internal.columns.purgeDeletedDefinitions, {})
    return null
  },
})

// ─── Activity Columns (junction) ───

export const listActivityColumns = query({
  args: { activityId: v.id('activities') },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return []
    return await listVisibleLinks(ctx, identity.tokenIdentifier, args.activityId)
  },
})

export const addColumnToActivity = mutation({
  args: {
    activityId: v.id('activities'),
    columnId: v.id('columnDefinitions'),
    order: v.number(),
  },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    await requireOwnedActivity(ctx, identity.tokenIdentifier, args.activityId)
    const col = await ctx.db.get(args.columnId)
    if (!col || col.deletedAt !== undefined || col.tokenIdentifier !== identity.tokenIdentifier) {
      throw new Error('Column not found')
    }
    return await linkColumn(
      ctx,
      identity.tokenIdentifier,
      args.activityId,
      args.columnId,
      args.order,
    )
  },
})

/**
 * Hide a column on one activity. Values typed on that activity are kept, so
 * showing the column again brings them back.
 */
export const removeColumnFromActivity = mutation({
  args: { id: v.id('activityColumns') },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx)
    const link = await ctx.db.get(args.id)
    if (!link || link.tokenIdentifier !== identity.tokenIdentifier) {
      throw new Error('Not found')
    }
    await ctx.db.delete(args.id)
    return null
  },
})

// ─── Column Values ───

export const listValues = query({
  args: { activityId: v.id('activities') },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return []
    return await ctx.db
      .query('columnValues')
      .withIndex('by_tokenIdentifier_and_activityId_and_columnId', (q) =>
        q.eq('tokenIdentifier', identity.tokenIdentifier).eq('activityId', args.activityId),
      )
      .take(5000)
  },
})

const columnValueEdit = v.object({
  columnId: v.id('columnDefinitions'),
  lapId: v.string(),
  value: v.union(v.number(), v.null()),
})

async function writeValues(
  ctx: MutationCtx,
  activityId: Id<'activities'>,
  edits: Infer<typeof columnValueEdit>[],
) {
  const { tokenIdentifier } = await requireIdentity(ctx)
  await requireOwnedActivity(ctx, tokenIdentifier, activityId)

  // A deleted column keeps its values as they were for a possible restore,
  // and a purged one must not get new values nobody would ever clean up.
  for (const columnId of new Set(edits.map((edit) => edit.columnId))) {
    const col = await ctx.db.get(columnId)
    if (!col || col.deletedAt !== undefined || col.tokenIdentifier !== tokenIdentifier) {
      throw new Error('Column not found')
    }
  }

  for (const { columnId, lapId, value } of edits) {
    const match = await ctx.db
      .query('columnValues')
      .withIndex('by_tokenIdentifier_and_activityId_and_columnId_and_lapId', (q) =>
        q
          .eq('tokenIdentifier', tokenIdentifier)
          .eq('activityId', activityId)
          .eq('columnId', columnId)
          .eq('lapId', lapId),
      )
      .first()

    if (value === null) {
      if (match) await ctx.db.delete(match._id)
    } else if (match) {
      await ctx.db.patch(match._id, { value })
    } else {
      await ctx.db.insert('columnValues', {
        tokenIdentifier,
        activityId,
        columnId,
        lapId,
        value,
      })
    }
  }
}

/** Write manual values, `null` emptying the cell. All edits apply, or none. */
export const setValues = mutation({
  args: { activityId: v.id('activities'), edits: v.array(columnValueEdit) },
  handler: async (ctx, { activityId, edits }) => {
    await writeValues(ctx, activityId, edits)
    return null
  },
})

/** @deprecated Kept for tabs opened before `setValues` shipped. Remove in the next release. */
export const setValue = mutation({
  args: {
    activityId: v.id('activities'),
    columnId: v.id('columnDefinitions'),
    lapId: v.string(),
    value: v.number(),
  },
  handler: async (ctx, { activityId, ...edit }) => {
    await writeValues(ctx, activityId, [edit])
    return null
  },
})

/** @deprecated Kept for tabs opened before `setValues` shipped. Remove in the next release. */
export const clearValue = mutation({
  args: {
    activityId: v.id('activities'),
    columnId: v.id('columnDefinitions'),
    lapId: v.string(),
  },
  handler: async (ctx, { activityId, ...cell }) => {
    await writeValues(ctx, activityId, [{ ...cell, value: null }])
    return null
  },
})

/** Check whether the current user can add more custom columns to a given activity. */
export const checkColumnLimit = query({
  args: { activityId: v.id('activities') },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return null

    const max = await getColumnLimit(ctx, identity.tokenIdentifier)
    if (max === null) return { allowed: true, current: 0, max: null }

    const existing = await listVisibleLinks(ctx, identity.tokenIdentifier, args.activityId)
    return { allowed: existing.length < max, current: existing.length, max }
  },
})
