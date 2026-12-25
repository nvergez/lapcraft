// Generates src/paraglide/ before `vite dev` starts. In dev, Nitro loads src/server.ts
// (which imports src/paraglide/server.js) before the Paraglide Vite plugin has compiled,
// and then keeps serving that failed load as a 500 until restart. On a fresh clone the
// directory does not exist yet, so the first `pnpm dev` would be broken without this.
import { compile } from '@inlang/paraglide-js'
import { paraglideOptions } from '../paraglide.config.js'

await compile(paraglideOptions)
