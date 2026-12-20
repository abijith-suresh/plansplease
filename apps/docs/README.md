# plansplease documentation

An independent Astro and Starlight site with no imports from another application
workspace. Search, fonts, and page assets are served from the built site.

## Develop and verify

With mise active in your shell, run these commands from the repository root.

```sh
mise install
npm ci
npm run dev --workspace @plansplease/docs
npm run typecheck --workspace @plansplease/docs
npm test --workspace @plansplease/docs
npm run build --workspace @plansplease/docs
npm run preview --workspace @plansplease/docs
```

The tests validate URL configuration, generated links, and search artifacts.

## URLs and deployment

Public URLs are build-time settings. Copy `.env.example` to `.env.local` to
override them. The site and docs default to local ports 4321 and 4322. For a
public build, set both URLs in the build environment of each site.

| Setting | Purpose |
| --- | --- |
| `PUBLIC_DOCS_URL` | Canonical docs origin and optional path prefix |
| `PUBLIC_SITE_URL` | Marketing links in docs |

The marketing site's `/docs/` and `/cli/` pages link to the docs root and
`/guides/cli/`, so keep those routes.
