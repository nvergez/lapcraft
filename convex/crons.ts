import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

// Deleted custom columns stay restorable for 30 days, then are removed for good.
crons.interval(
  'purge deleted custom columns',
  { hours: 24 },
  internal.columns.purgeDeletedDefinitions,
  {},
)

export default crons
