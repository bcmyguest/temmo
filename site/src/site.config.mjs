// Single source of truth for branding and URLs. Plain .mjs so build scripts,
// the Astro config, and pages all read the same values.
//
// SITE_URL and BASE_PATH override siteUrl and basePath at build time. Use
// BASE_PATH=/ for a custom domain at the root.

export const site = {
  name: 'Temmo',
  tagline: 'Ship all night with the safe agent factory.',
  description: 'A team of coding agents, sandboxed on your own machine, turns your backlog into pull requests.',
  repoUrl: 'https://github.com/bcmyguest/temmo',
  /** Branch that source links in the docs point at. */
  branch: 'main',
  siteUrl: 'https://bcmyguest.github.io',
  basePath: '/temmo/',
};
