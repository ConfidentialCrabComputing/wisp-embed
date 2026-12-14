# Wisp Embed docs site

The Organization documentation as a Docusaurus site. The pages are not here: the site reads them from `docs/organizations/`, so they stay readable on GitHub and next to the code they describe. Each page's `description` in its front matter is its summary in `llms.txt` and under its title in the Markdown copy. Keep it under 150 characters: the plugin cuts a longer one, and the test fails.

A new page needs three entries: the sidebar (`sidebars.ts`), and the reading order in `docusaurus.config.ts` and in `tests/site.test.mjs`. The code in the guides comes from files type-checked with the repository: `packages/server/examples/` and `packages/react/examples/`.

```sh
pnpm --filter @wisp-embed/docs start   # local preview with reload
pnpm --filter @wisp-embed/docs test    # production build, then checks on the output
```

The build writes, next to the HTML pages, what language models read:

- `llms.txt`: every page's Markdown copy with its summary, the overview first and the agent guide next.
- `llms-full.txt`: every page in one file.
- `<page>.md`: each page as Markdown.

These three kinds of file repeat the HTML pages, so `vercel.json` answers them with `X-Robots-Tag: noindex`: search engines keep only the HTML pages, and agents still read the files. To check it on the deployed site: `curl -sI https://docs.embed.usewisp.io/quick-start.md | grep -i x-robots-tag`.

The site's address is `url` in `docusaurus.config.ts`; the build bakes it into canonical links and `llms.txt`, and `tests/site.test.mjs` checks it. To host on Vercel, set the project's root directory to `packages/docs`; the build command is `pnpm build` and the output directory `build`.
