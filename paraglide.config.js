// Paraglide compiler options, shared by the Vite plugin (vite.config.ts) and
// scripts/compile-i18n.mjs so both always produce the same src/paraglide/.
/** @type {import('@inlang/paraglide-js').CompilerOptions} */
export const paraglideOptions = {
  project: './project.inlang',
  outdir: './src/paraglide',
  outputStructure: 'message-modules',
  cookieName: 'PARAGLIDE_LOCALE',
  strategy: ['url', 'cookie', 'preferredLanguage', 'baseLocale'],
  urlPatterns: [
    {
      pattern: '/',
      localized: [
        ['en', '/en'],
        ['fr', '/fr'],
      ],
    },
    {
      pattern: '/activities/:slug',
      localized: [
        ['en', '/en/activities/:slug'],
        ['fr', '/fr/activities/:slug'],
      ],
    },
    {
      pattern: '/:path(.*)?',
      localized: [
        ['en', '/en/:path(.*)?'],
        ['fr', '/fr/:path(.*)?'],
      ],
    },
  ],
}
